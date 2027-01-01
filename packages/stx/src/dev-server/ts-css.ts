// @ts-nocheck - Skip type checking due to Css type version differences
/**
 * Css CSS Generation Module
 * Provides on-the-fly Tailwind CSS generation using Css
 */

import { headCloseIndex, insertBeforeHeadClose } from '../document-tags'
import { scanHtmlTags } from '../html-masking'
import fs from 'node:fs'
import path from 'node:path'
import { hasLocalConfig } from 'bunfig'
import { getServeModuleBundle } from '../caching'
import { mergeCssConfig, renderFontCSS } from '../ts-css-config'
import { stateDir } from '../state-dir'
import { stripDeferredFragmentBodies } from '../static-fragments'
import { dedupeScopedStyles, findDuplicateScopedStyleRanges } from '../style-scoping'
import { dedupeAndHoistDocumentStyles, hoistDocumentStyles, placeHeadVendorStylesLast, planHoistDocumentStyles } from '../document-styles'
import { colors } from './terminal-colors'
import { nameSetFormat, persistedMemo } from '../persisted-memo'
import { renderMemo } from '../render-memo'
import { clearCssServeAssets, registerCssServeAsset } from './serve-css-assets'
import { normalizeGeneratedKeyframes } from '../generated-css-keyframes'

export { getCssServeAsset } from './serve-css-assets'

// Type for Css module
interface CssModule {
  CSSGenerator: new (config: CssConfig) => CSSGenerator
  config: CssConfig
  build?: (config: CssConfig) => Promise<CssBuildResult>
  defaultConfig?: CssConfig
  /**
   * Css's own extractor. Preferred over the local fallback below —
   * it is the authority on what counts as a class candidate, and it keeps
   * up with syntax this package would otherwise have to mirror by hand.
   */
  extractClasses?: (content: string) => Set<string>
}

interface CssConfig {
  content?: string[]
  output?: string
  preflight?: boolean
  minify?: boolean
  preflights?: unknown[]
  safelist?: string[]
  [key: string]: unknown
}

interface CssBuildResult {
  css: string
  classes: Set<string>
  duration: number
}

interface CSSGenerator {
  generate(className: string): void
  toCSS(preflight: boolean, minify: boolean): string
}

// Css lazy loading cache
let cssModule: CssModule | null = null
/**
 * Which engine compiled the cached CSS: the release of an installed one, or
 * the path and modification time of one run from its own source.
 * The disk cache outlives the process, and an upgraded ts-css compiles the
 * same classes differently, so a stylesheet cached by the previous version
 * was served until the class set changed.
 *
 * An installed release is named by its version and its entry's bytes rather
 * than by where and when it was installed, so an app can ship the stylesheets
 * its build generated.
 */
let cssEngineStamp = ''

function installedEngine(file: string): string | null {
  const packages = `${path.sep}node_modules${path.sep}`
  // A workspace link resolves to its source, which changes between releases.
  const real = fs.realpathSync(file)
  if (!real.includes(packages)) return null
  for (let dir = path.dirname(real); dir.includes(packages); dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'package.json')
    if (!fs.existsSync(manifest)) continue
    const { name, version } = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { name?: string, version?: string }
    if (name && version) return `${name}@${version}#${shortHash(fs.readFileSync(real, 'utf8'))}`
  }
  return null
}

function engineStampOf(file: string): string {
  try {
    const resolved = file.startsWith('file:') ? new URL(file).pathname : file
    return installedEngine(resolved) ?? `${resolved}@${Math.trunc(fs.statSync(resolved).mtimeMs)}`
  }
  catch {
    return file
  }
}

function stampEngine(file: string): void {
  cssEngineStamp = engineStampOf(file)
}

/** The engine a load would find, by the directory it was looked up from. */
const engineStamps = new Map<string, string>()

/**
 * Which engine compiles this project's CSS, without loading it. What was
 * compiled before can then be checked, and used, by a server that has no
 * new classes to compile. Empty when there is no engine.
 */
export function getCssEngineStamp(): string {
  if (cssEngineStamp) return cssEngineStamp
  const from = `${process.env.CROSSWIND_SRC ?? ''}\0${process.cwd()}`
  let stamp = engineStamps.get(from)
  if (stamp === undefined) {
    const candidates = process.env.CROSSWIND_SRC ? [path.resolve(process.env.CROSSWIND_SRC)] : findProjectCssPaths()
    const file = candidates.find(candidate => fs.existsSync(candidate)) ?? resolveOwnEngine()
      ?? findDevCssPaths().find(candidate => fs.existsSync(candidate))
    engineStamps.set(from, stamp = file ? engineStampOf(file) : '')
  }
  return stamp
}

/** The engine stx itself depends on, for a project that installs none. */
function resolveOwnEngine(): string | undefined {
  for (const specifier of ENGINE_SPECIFIERS) {
    try { return import.meta.resolve(specifier) }
    catch { /* not installed under this name */ }
  }
  return undefined
}

// The one load of the engine, shared by every caller. It used to be a flag
// set before the first await, so a second page rendered while the engine was
// still importing saw the flag, got `null` back, and compiled to no utility
// or icon CSS at all. A server that warms its render cache at boot renders
// many pages at once, and kept that empty page until the next restart.
let cssLoadPromise: Promise<CssModule | null> | null = null

// Cached config and CSS for dev server
let cachedConfig: CssConfig | null = null
let cachedCSS: string = ''
let isBuilding = false

// Memoize generateCss output by sorted class-set string.
//
// In-memory: a Map keyed on the sorted class set, capped at MAX_CACHE
// entries with LRU eviction (Map iteration order is insertion order,
// so we delete + re-set on hit to refresh recency).
//
// On-disk: each (class set, config-fingerprint) pair gets a deterministic
// hash → `<state-dir>/cache/cw-<hash>.css`. Persisting the result means
// the cache survives `bun --watch` restarts, fresh `git pull`s, and
// CI builds — turning the cold-start CSS regeneration penalty (~50KB
// of utilities, ~30-60ms) into a single file read.
//
// Eviction: 256 entries × ~50KB each ≈ 12MB upper bound. Plenty for a
// real app's distinct page shapes; trims unbounded growth in long-lived
// dev sessions where every navigation adds a new class signature.
const MAX_CACHE = 256
/** How generation is ordered. Part of every cache key, so a change to the order reads no older entry. */
const CSS_ORDER = 'sorted-keyframes-v1'
const cssByClassSet = new Map<string, string>()
let diskCacheRoot: string | null = null
let configFingerprint: string | null = null

/**
 * The user's css config per app root, with its fingerprint.
 *
 * This was one module-level slot filled from whichever root generated CSS
 * first, so every later root - a second app served by the same process, a
 * build for another package, another test - silently got the first one's
 * shortcuts and theme, and its cache keys too.
 */
const configByRoot = new Map<string, { config: CssConfig | null, fingerprint: string }>()
/** Roots already warned about role names stx does not know, so each says so once. */
const warnedRoleRoots = new Set<string>()
/** Cached icon package resolution root per app resolveRoot to avoid repeated fs.existsSync walks. */
const iconRootByResolveRoot = new Map<string, string>()

const CLASS_ATTR_RE = /class\s*=\s*["']([^"']+)["']/gi
const DYNAMIC_CLASS_ATTR_RE = /(?:x-class|:class)\s*=\s*"([^"]+)"/gi
const LINKED_MODULE_BUNDLE_RE = /\/_stx\/modules\.([0-9a-f]{16})\.js/g
const ICON_CLASS_RE = /(?:^|:)i-[a-z0-9-]+-[a-z0-9-]+/
const GENERATED_STYLE_RE = /(?:<style\b[^>]*\bdata-css=(?:"generated"|'generated')[^>]*>[\s\S]*?<\/style>|<link\b[^>]*\bdata-css=(?:"generated"|'generated')[^>]*>)/g
const BODY_OPEN_RE = /<body([^>]*)>/

/**
 * Compute a stable short hash of a string. Used as the cache file
 * name so different (classes, config) pairs don't collide.
 */
function shortHash(input: string): string {
  // Bun.hash is fast (xxHash64) and deterministic across runs.
  const h = Bun.hash(input).toString(16)
  return h.padStart(16, '0').slice(0, 16)
}

function setLruCache(key: string, value: string): void {
  if (cssByClassSet.has(key))
    cssByClassSet.delete(key)
  else if (cssByClassSet.size >= MAX_CACHE)
    cssByClassSet.delete(cssByClassSet.keys().next().value as string)
  cssByClassSet.set(key, value)
}

async function readDiskCache(key: string, root: string | null = diskCacheRoot): Promise<string | null> {
  if (!root) return null
  try {
    return await Bun.file(path.join(root, `cw-${shortHash(key)}.css`)).text()
  }
  catch {
    return null
  }
}

async function writeDiskCache(key: string, css: string, root: string | null = diskCacheRoot): Promise<void> {
  if (!root) return
  try {
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true })
    await Bun.write(path.join(root, `cw-${shortHash(key)}.css`), css)
  }
  catch {
    // Read-only FS, race, etc. — disk cache is opportunistic.
  }
}

/**
 * Try to dynamically import css from a given path
 */
async function tryImportCss(importPath: string): Promise<CssModule | null> {
  try {
    const pkg = await import(importPath)
    if (pkg && pkg.CSSGenerator) {
      return {
        CSSGenerator: pkg.CSSGenerator,
        config: pkg.config,
        build: pkg.build,
        defaultConfig: pkg.defaultConfig,
        // Named explicitly, like the rest — this adapter deliberately does not
        // spread the module, so anything not listed here is invisible to the
        // caller no matter what the package exports.
        extractClasses: pkg.extractClasses,
      }
    }
  }
  catch {
    // Silently fail, will try next path
  }
  return null
}

/**
 * Where the utility-CSS engine can be found inside a package store.
 *
 * The engine ships inside `@stacksjs/ts-css`, at its `engine` subpath. Both
 * layouts are probed so a source checkout works alongside an installed build.
 */
const ENGINE_PACKAGE_ENTRIES: string[][] = [
  ['@stacksjs', 'ts-css', 'dist', 'engine', 'index.js'],
  ['@stacksjs', 'ts-css', 'src', 'engine', 'index.ts'],
]

/** The same package as bare specifiers, for standard resolution. */
const ENGINE_SPECIFIERS = [
  '@stacksjs/ts-css/engine',
  '@stacksjs/ts-css/dist/engine/index.js',
]

/**
 * Css copies installed by the PROJECT being served, nearest first.
 *
 * These are tried before a bare-specifier import. `import('@stacksjs/ts-css/engine')`
 * resolves relative to this file, so it always finds the copy hoisted next to
 * stx itself and an app's own — usually newer — css was ignored. The
 * engine version decides what CSS a class compiles to, so serving an app with
 * a different version than it declares produced output the app could not
 * reproduce: arbitrary filter values like `blur-[50px]` compiled to
 * `blur(50pxpx)` and `backdrop-saturate-[180%]` to `saturate(NaN)`, both of
 * which a browser drops, so the utility silently did nothing.
 */
function findProjectCssPaths(): string[] {
  const paths: string[] = []

  // Search from current working directory up. Check pantry/ as well as
  // node_modules/ at each level — pantry is Stacks' vendored package
  // store and the only place css lives in pantry-managed projects
  // with no node_modules.
  let currentDir = process.cwd()
  while (currentDir !== path.dirname(currentDir)) {
    for (const store of ['node_modules', 'pantry']) {
      for (const entry of ENGINE_PACKAGE_ENTRIES)
        paths.push(path.join(currentDir, store, ...entry))
    }
    currentDir = path.dirname(currentDir)
  }

  return paths
}

/**
 * Last-resort locations: a ts-css checkout sitting somewhere on this
 * machine. Only reached when neither the project nor stx's own dependency
 * provides one, so a stray checkout can never shadow an installed version.
 */
function findDevCssPaths(): string[] {
  const paths: string[] = []
  const homeDir = process.env.HOME || process.env.USERPROFILE || ''

  // The engine lives under the toolkit package of the ts-css monorepo, whose
  // working-copy directory is still named after the project it grew out of.
  // The repository moved to stacksjs/ts-css; a working copy cloned before the
  // move still sits in a directory named after the project it grew out of, so
  // both spellings are probed.
  const checkouts = [
    homeDir && path.join(homeDir, 'Code', 'Tools', 'ts-css'),
    homeDir && path.join(homeDir, 'Code', 'Tools', 'crosswind'),
    homeDir && path.join(homeDir, 'repos', 'stacks-org', 'ts-css'),
    homeDir && path.join(homeDir, 'repos', 'stacks-org', 'crosswind'),
    path.join(process.cwd(), '..', 'ts-css'),
    path.join(process.cwd(), '..', 'crosswind'),
  ].filter(Boolean) as string[]

  for (const checkout of checkouts) {
    paths.push(path.join(checkout, 'packages', 'toolkit', 'dist', 'engine', 'index.js'))
    paths.push(path.join(checkout, 'packages', 'toolkit', 'src', 'engine', 'index.ts'))
  }

  // stx monorepo's own node_modules
  if (homeDir)
    paths.push(path.join(homeDir, 'Code', 'Tools', 'stx', 'node_modules', '@stacksjs', 'ts-css', 'dist', 'engine', 'index.js'))

  return paths
}

/**
 * Lazily load the Css module
 * Returns null if Css is not installed
 */
export function loadCssEngine(): Promise<CssModule | null> {
  cssLoadPromise ??= loadCssEngineOnce()
  return cssLoadPromise
}

async function loadCssEngineOnce(): Promise<CssModule | null> {
  try {
    const loadFrom = async (candidates: string[]): Promise<CssModule | null> => {
      for (const candidate of candidates) {
        if (!await Bun.file(candidate).exists())
          continue
        const result = await tryImportCss(candidate)
        if (result) {
          stampEngine(candidate)
          if (!process.env.STACKS_DEV_QUIET)
            console.log(`${colors.green}[ts-css]${colors.reset} CSS engine loaded from ${path.dirname(path.dirname(candidate))}`)
          return result
        }
      }
      return null
    }

    // Strategy 0: an explicit development checkout. This is opt-in so a
    // machine-local clone never shadows the version declared by an app.
    if (process.env.CROSSWIND_SRC) {
      const explicitPath = path.resolve(process.env.CROSSWIND_SRC)
      const explicitModule = await loadFrom([explicitPath])
      if (!explicitModule)
        throw new Error(`CROSSWIND_SRC did not resolve to a Css module: ${explicitPath}`)
      cssModule = explicitModule
      return cssModule
    }

    // Strategy 1: the css the PROJECT installed. This comes first
    // because a bare import resolves relative to stx, not to the app, so
    // stx's own copy used to win even when the app declared a newer one —
    // and the engine version decides what a class compiles to.
    const projectModule = await loadFrom(findProjectCssPaths())
    if (projectModule) {
      cssModule = projectModule
      return cssModule
    }

    // Strategy 2: stx's own dependency, via standard resolution.
    const importPaths = ENGINE_SPECIFIERS

    for (const importPath of importPaths) {
      const result = await tryImportCss(importPath)
      if (result) {
        cssModule = result
        try { stampEngine(import.meta.resolve(importPath)) }
        catch { cssEngineStamp = importPath }
        if (!process.env.STACKS_DEV_QUIET)
          console.log(`${colors.green}[ts-css]${colors.reset} CSS engine loaded`)
        return cssModule
      }
    }

    // Strategy 3: a checkout somewhere on this machine. Last, so a stray
    // clone can never shadow a version the project or stx actually declares.
    const devModule = await loadFrom(findDevCssPaths())
    if (devModule) {
      cssModule = devModule
      return cssModule
    }

    throw new Error('Css CSSGenerator not found in any location')
  }
  catch {
    console.warn(`${colors.yellow}[ts-css] CSS engine not available, Tailwind styles will not be generated${colors.reset}`)
    console.warn(`${colors.yellow}Run 'bun add @stacksjs/ts-css' to enable CSS generation${colors.reset}`)
    return null
  }
}

/**
 * Reset the Css module cache (useful for testing)
 */
export function resetCssCache(): void {
  cssByPage.clear()
  cssClassesByBundle.clear()
  cssModule = null
  cssLoadPromise = null
  cachedConfig = null
  cachedCSS = ''
  cssByClassSet.clear()
  clearCssServeAssets()
  // Don't blow away the on-disk cache here — tests reach for this
  // function to clear in-process state, and nuking the disk cache
  // every time would force every test to re-pay the regen cost. The
  // disk cache invalidates implicitly via configFingerprint in the
  // generator path.
  configFingerprint = null
  configByRoot.clear()
  iconRootByResolveRoot.clear()
}

/**
 * Load css config from the working directory.
 *
 * Uses `bunfig` for resolution so css configs compose the same way as
 * `stx.config.ts` and other stacks configs — a single source of truth for
 * config loading across the stack.
 *
 * Pre-check: bunfig's lightweight discovery entry point confirms a matching
 * project-local config exists before we load its full configuration pipeline. When
 * stx is run from a parent repo root (e.g. running an example from the
 * monorepo root, or a page rendered before the app dir is known) bunfig's
 * built-in search would span 250+ paths up the tree and, on miss, log a
 * large stack-style error dump. The file-existence pre-check keeps the
 * common "no config file" case silent and fast.
 */
/**
 * Load the user's css config via bunfig — our shared config loader.
 * `hasLocalConfig` uses the same filename, extension, alias, custom-directory,
 * and resolution-priority rules as bunfig's loader, so this integration never
 * maintains a parallel list of paths. Returns `null`
 * when no config file is present, so callers can fall through to defaults
 * without surfacing a "not found" warning to the user.
 */
/** Deprecation notice for the old config filename is worth saying once. */
let warnedLegacyConfigName = false

export async function loadCssEngineConfig(cwd: string): Promise<CssConfig | null> {
  try {
    // A missing config is the overwhelmingly common path. The discovery
    // subpath is deliberately lightweight, letting us avoid the full loader
    // and its fallback search without duplicating bunfig's resolution rules.
    //
    // `crosswind` is the name this config had before the engine moved into
    // @stacksjs/ts-css. It is still read, because the failure mode of dropping
    // it is silent: bunfig finds nothing, the app falls through to defaults,
    // and the site renders with its theme, fonts and safelist quietly gone.
    const name = hasLocalConfig({ name: 'css', cwd })
      ? 'css'
      : hasLocalConfig({ name: 'crosswind', cwd })
        ? 'crosswind'
        : null

    if (!name)
      return null

    if (name === 'crosswind' && !process.env.STACKS_DEV_QUIET && !warnedLegacyConfigName) {
      warnedLegacyConfigName = true
      console.warn(`${colors.yellow}[ts-css]${colors.reset} Reading the CSS config from a \`crosswind\` file. Rename it to \`css\` (e.g. config/css.ts) — the old name is deprecated.`)
    }

    const { loadConfigWithResult } = await import('bunfig')
    const result = await loadConfigWithResult<CssConfig>({
      name,
      cwd,
      defaultConfig: {} as CssConfig,
      checkEnv: false,
      verbose: false,
    })

    // bunfig returns the resolved file path on `result.path` when it found a
    // real file (vs. defaults). Treat a missing path or an empty config as
    // "no user config" — either way the caller falls through to defaults.
    if (!result?.path || !result.config || Object.keys(result.config).length === 0)
      return null

    const rel = path.relative(cwd, result.path)
    if (!process.env.STACKS_DEV_QUIET)
      console.log(`${colors.green}[ts-css]${colors.reset} Loaded config from ${rel || result.path}`)
    return result.config
  }
  catch (error) {
    // bunfig's strict-mode loader throws ConfigNotFoundError when the project
    // simply doesn't ship a `config/css.ts` (or any other matching name).
    // That is the normal case — the caller falls through to Css's
    // built-in defaults and there's nothing for the user to fix. Don't spam
    // the console with a "Failed to load" warning every time CSS regenerates.
    // Only surface the warning when something genuinely went wrong (syntax
    // error in the user's config, permission denied, etc.).
    if (error instanceof Error && error.name === 'ConfigNotFoundError')
      return null

    console.warn(`${colors.yellow}[ts-css]${colors.reset} Failed to load css config:`, error instanceof Error ? error.message : error)
    return null
  }
}

/**
 * Resolve the project's css config the way CSS generation does.
 *
 * Priority: the `css` field of `stx.config.ts` (a path, or an inline object
 * that may itself name a path), then auto-discovery of `css.config.ts`.
 *
 * Extracted so the SSG's cache key can be built from the same resolution the
 * stylesheet is. Two copies of this precedence would drift, and a cache key
 * computed from a *different* config than the CSS is worse than no key at all —
 * it would report freshness it has not checked.
 */
export async function resolveUserCssConfig(resolveRoot: string): Promise<CssConfig | null> {
  let stxCssConfig: CssConfig | null = null
  try {
    const { loadStxConfig } = await import('../config')
    const stxConfig = await loadStxConfig(resolveRoot)
    if (stxConfig.css) {
      if (typeof stxConfig.css === 'string') {
        // Path to css config file
        const configPath = path.isAbsolute(stxConfig.css) ? stxConfig.css : path.resolve(resolveRoot, stxConfig.css)
        if (await Bun.file(configPath).exists()) {
          const mod = await import(configPath)
          stxCssConfig = mod.default || mod
          console.log(`${colors.green}[ts-css]${colors.reset} Loaded config from stx.config.ts → ${stxConfig.css}`)
        }
      }
      else {
        // Inline CSS config object. Spread the whole object first so
        // fields like `theme`, `fonts`, `safelist`, and `shortcuts` survive
        // — previously only content/preflight/minify were carried through,
        // which silently dropped web fonts and theme overrides.
        stxCssConfig = {
          ...stxConfig.css,
          content: stxConfig.css.content || [],
          preflight: stxConfig.css.preflight ?? true,
          ...(typeof stxConfig.css.minify === 'boolean' ? { minify: stxConfig.css.minify } : {}),
        } as CssConfig
        if (stxConfig.css.config) {
          const configPath = path.isAbsolute(stxConfig.css.config) ? stxConfig.css.config : path.resolve(resolveRoot, stxConfig.css.config)
          if (await Bun.file(configPath).exists()) {
            const mod = await import(configPath)
            const extConfig = mod.default || mod
            stxCssConfig = { ...extConfig, ...stxCssConfig }
          }
        }
        console.log(`${colors.green}[ts-css]${colors.reset} Using inline CSS config from stx.config.ts`)
      }
    }
  }
  catch {}

  return stxCssConfig || await loadCssEngineConfig(resolveRoot)
}

/**
 * A short, stable digest of a resolved css config.
 *
 * Hashes the resolved OBJECT rather than a file, so it covers a config
 * assembled from several files, an inline `css` block in `stx.config.ts`, and a
 * preflight imported from somewhere else — all cases a path mtime would miss.
 *
 * Functions are hashed by source text. A preflight callback also contributes
 * its returned CSS because it can close over styles declared elsewhere.
 * Cycles are replaced so one cycle does not discard the rest of the digest.
 */
export function fingerprintConfig(config: unknown): string {
  try {
    const seen = new WeakSet<object>()
    const serialized = JSON.stringify(config ?? {}, (_key, value) => {
      if (typeof value === 'function')
        return `[fn]${String(value)}`
      if (typeof value === 'object' && value !== null) {
        if (seen.has(value))
          return '[circular]'
        seen.add(value)
      }
      return value
    }) ?? ''
    const preflights = (config as CssConfig | null)?.preflights
    const rendered = []
    if (Array.isArray(preflights)) {
      for (const entry of preflights) {
        if (!entry || typeof entry !== 'object' || !('getCSS' in entry) || typeof entry.getCSS !== 'function') continue
        try {
          const css = entry.getCSS()
          rendered.push(typeof css === 'string' ? css : null)
        }
        catch {
          // The generator still owns errors from an invalid preflight.
          rendered.push(null)
        }
      }
    }
    return shortHash(rendered.length ? `${serialized}\0${JSON.stringify(rendered)}` : serialized)
  }
  catch {
    return 'unhashable'
  }
}

async function loadRootCssConfig(resolveRoot: string): Promise<{ config: CssConfig | null, fingerprint: string }> {
  let rootConfig = configByRoot.get(resolveRoot)
  if (!rootConfig) {
    const loaded = await resolveUserCssConfig(resolveRoot)
    rootConfig = { config: loaded, fingerprint: fingerprintConfig(loaded) }
    configByRoot.set(resolveRoot, rootConfig)
    configFingerprint = rootConfig.fingerprint
  }
  return rootConfig
}

/**
 * Digest of the resolved CSS config for `appDir` (defaults to `process.cwd()`).
 *
 * Shares the per-root resolution cache with `generateCssUncached`, so callers
 * such as the persisted render cache fingerprint the exact resolved config
 * (including imported preflight/theme modules) without loading it twice (#2223).
 */
export async function getCssConfigFingerprint(appDir?: string): Promise<string> {
  return (await loadRootCssConfig(appDir ? path.resolve(appDir) : process.cwd())).fingerprint
}

/**
 * Build Css CSS using the build() API
 * This scans content files and generates CSS for all used classes
 */
export async function buildCss(cwd: string): Promise<string> {
  if (isBuilding) {
    return cachedCSS
  }
  isBuilding = true

  try {
    const hw = await loadCssEngine()
    if (!hw || !hw.build) {
      isBuilding = false
      return ''
    }

    // Load config if not cached
    if (!cachedConfig) {
      cachedConfig = await loadCssEngineConfig(cwd)
    }

    if (!cachedConfig) {
      // No config file, skip building
      isBuilding = false
      return ''
    }

    // Build with the config - deep merge theme to preserve defaults
    const defaultTheme = hw.defaultConfig?.theme || {}
    const userTheme = cachedConfig.theme || {}
    const config: CssConfig = {
      ...hw.defaultConfig,
      ...cachedConfig,
      theme: {
        ...defaultTheme,
        ...userTheme,
        // Deep merge extend if present
        extend: {
          ...(defaultTheme.extend || {}),
          ...(userTheme.extend || {}),
        },
      },
    }

    const start = performance.now()
    const result = await hw.build(config)
    const duration = performance.now() - start

    cachedCSS = result.css
    console.log(`${colors.cyan}[ts-css]${colors.reset} Built ${result.classes.size} classes in ${duration.toFixed(1)}ms`)

    // Write to output file if specified
    if (config.output) {
      const outputPath = path.isAbsolute(config.output)
        ? config.output
        : path.join(cwd, config.output)

      // Ensure directory exists
      const outputDir = path.dirname(outputPath)
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true })
      }

      await Bun.write(outputPath, result.css)
    }

    isBuilding = false
    return result.css
  }
  catch (error) {
    console.error(`${colors.red}[ts-css]${colors.reset} Build error:`, error)
    isBuilding = false
    return cachedCSS
  }
}

/**
 * Rebuild Css CSS (called on file changes)
 */
export async function rebuildCss(cwd: string): Promise<void> {
  // Clear cached config to reload it
  cachedConfig = null
  await buildCss(cwd)
}

/**
 * Get the cached CSS (for serving)
 */
export function getCachedCSS(): string {
  return cachedCSS
}

/**
 * Extract all CSS class names from HTML content.
 *
 * This is the FALLBACK. `generateCss` prefers Css's own
 * `extractClasses`, and the difference is not cosmetic: this function only
 * understands `class=""` and quoted literals inside `x-class` / `:class`, so
 * every class that lives in code — a helper returning a class string, an icon
 * keyed by status, anything inside a `<script client>` block — is invisible to
 * it. Those classes silently generate no CSS and the element renders unstyled,
 * which is what drove projects to pre-generate whole icon stylesheets and ship
 * them alongside the page.
 *
 * Keeping a second, weaker copy of Css's extraction rules in this package
 * is what let the two drift apart in the first place. It stays only for the
 * case where the installed Css predates the export.
 */
export function extractClassNames(htmlContent: string): Set<string> {
  const classes = new Set<string>()
  if (!htmlContent.includes('class') && !htmlContent.includes('CLASS'))
    return classes

  // Scan static class="" attributes
  CLASS_ATTR_RE.lastIndex = 0
  let match = CLASS_ATTR_RE.exec(htmlContent)
  while (match !== null) {
    for (const cls of match[1].split(/\s+/)) {
      if (cls) classes.add(cls)
    }
    match = CLASS_ATTR_RE.exec(htmlContent)
  }

  // Scan dynamic x-class / :class expressions — extract quoted string literals
  if (htmlContent.includes('x-class') || htmlContent.includes(':class')) {
    DYNAMIC_CLASS_ATTR_RE.lastIndex = 0
    let dynMatch = DYNAMIC_CLASS_ATTR_RE.exec(htmlContent)
    while (dynMatch !== null) {
      const strLiterals = dynMatch[1].match(/'([^']+)'/g)
      if (strLiterals) {
        for (const lit of strLiterals) {
          for (const cls of lit.slice(1, -1).split(/\s+/)) {
            if (cls) classes.add(cls)
          }
        }
      }
      dynMatch = DYNAMIC_CLASS_ATTR_RE.exec(htmlContent)
    }
  }

  return classes
}

/**
 * Extract utility classes from HTML content and generate CSS using Css
 */
/**
 * CSS by page bytes.
 *
 * The class-set cache below already makes generation itself a lookup, but
 * reaching it meant extracting classes from the whole page — with a component
 * bundle inlined, a few hundred KB — then sorting and joining the set into a
 * key, on every render (#1945). An unchanged page is answered before any of
 * that. Cleared with the other caches.
 */
const cssByPage = renderMemo<string>(64, {
  maxBytes: 4 * 1024 * 1024,
  sizeOf: css => css.length * 2,
})
const cssClassesByBundle = persistedMemo('css-classes', 64, nameSetFormat, {
  maxBytes: 2 * 1024 * 1024,
  sizeOf: (names) => {
    let bytes = 0
    for (const name of names) bytes += 32 + 2 * name.length
    return bytes
  },
})

function cssPageCacheKey(
  htmlContent: string,
  appDir: string | undefined,
  rootFingerprint: string | null,
  extraKey: string,
): string {
  return `${appDir ?? ''}\0${rootFingerprint ?? ''}\0${extraKey}\0${htmlContent.length}\0${Bun.hash(htmlContent)}`
}

/**
 * Synchronous lookup into the per-page generated CSS cache.
 *
 * Returns `''` when the markup provably needs no CSS extraction, the cached
 * CSS string on a cache hit, or `undefined` when an async `generateCss` call
 * is required.
 */
const extraClassesKeyCache = new WeakMap<readonly string[], string>()

function fingerprintExtraClasses(extraClasses?: readonly string[]): string {
  if (!extraClasses || extraClasses.length === 0)
    return ''
  let cached = extraClassesKeyCache.get(extraClasses)
  if (cached === undefined) {
    cached = `${extraClasses.length}:${shortHash(extraClasses.join('\0'))}`
    extraClassesKeyCache.set(extraClasses, cached)
  }
  return cached
}

const BINARY_CONTENT_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|heic|ico|bmp|tiff?|woff2?|ttf|otf|eot|pdf|zip|tar|gz|br|mp4|webm|mov|mp3|wav|ogg|m4a|wasm|bin|exe|dmg|dylib|so|dll)$/i
const MAX_CONTENT_SCAN_BYTES = 2 * 1024 * 1024

export interface CssContentScanResult {
  /** Candidate utility classes extracted from configured `content` globs, sorted. */
  classes: string[]
  /** Stable digest of the scanned class set for build cache invalidation. */
  fingerprint: string
  /** Number of unique files matched by the configured `content` globs. */
  files: number
}

export interface CssContentGlobIndex {
  /** Absolute paths matched by configured `content` globs, sorted. */
  files: string[]
  /** Fast membership set of matched absolute paths. */
  fileSet: Set<string>
  /** Extracted sorted unique utility classes per matched file. */
  classesByFile: Map<string, string[]>
  /** True when a path is excluded by a negation glob (`!...`) in `config/css.ts`. */
  isExcluded: (filePath: string) => boolean
  /** Read and cache extracted utility classes for a file (empty if excluded or unreadable). */
  scanFile: (filePath: string) => Promise<readonly string[]>
  /** Extract sorted unique utility classes directly from an already-filtered source string. */
  scanSource?: (source: string) => readonly string[]
  /** Stable digest over the extracted classes of the provided files (or all matched files). */
  fingerprintFiles: (files?: Iterable<string>) => string
}

function toPosixPath(value: string): string {
  return value.replaceAll('\\', '/')
}

function normalizeRelativeDir(root: string, dir: string): string | null {
  const rel = toPosixPath(path.relative(root, path.resolve(root, dir))).replace(/\/+$/, '')
  if (!rel || rel === '.' || rel.startsWith('../') || rel === '..')
    return null
  return rel
}

function splitAbsoluteGlob(pattern: string): { cwd: string, glob: string } {
  const normalized = toPosixPath(pattern)
  const metaIndex = normalized.search(/[*?[{]/)
  if (metaIndex === -1)
    return { cwd: path.dirname(pattern), glob: path.basename(pattern) }
  const slashBefore = normalized.lastIndexOf('/', metaIndex)
  const cwd = slashBefore <= 0 ? '/' : normalized.slice(0, slashBefore)
  const glob = normalized.slice(slashBefore + 1)
  return { cwd, glob }
}

/**
 * Index the project's configured Crosswind / ts-css `content` globs into a
 * per-file class map so static builds can scope class extraction to each page's
 * own dependency graph and `<meta name="stx-css-group">` boundary (#2381).
 */
export async function indexCssContentGlobs(
  appDir?: string,
  options?: { excludeDirs?: readonly string[] },
): Promise<CssContentGlobIndex | null> {
  const resolveRoot = appDir ? path.resolve(appDir) : process.cwd()
  const rootConfig = await loadRootCssConfig(resolveRoot)
  const rawPatterns = rootConfig.config?.content
  if (!Array.isArray(rawPatterns) || rawPatterns.length === 0)
    return null

  const hw = await loadCssEngine()
  if (!hw)
    return null

  const positive: string[] = []
  const negativeGlobs: InstanceType<typeof Bun.Glob>[] = []
  for (const entry of rawPatterns) {
    if (typeof entry !== 'string')
      continue
    const trimmed = entry.trim()
    if (!trimmed)
      continue
    if (trimmed.startsWith('!')) {
      const neg = toPosixPath(trimmed.slice(1)).replace(/^\.\//, '')
      if (neg)
        negativeGlobs.push(new Bun.Glob(neg))
    }
    else {
      positive.push(trimmed)
    }
  }
  if (positive.length === 0)
    return null

  const defaultExcluded = ['node_modules', '.git']
  for (const dir of options?.excludeDirs ?? []) {
    const rel = normalizeRelativeDir(resolveRoot, dir)
    if (rel && !defaultExcluded.includes(rel))
      defaultExcluded.push(rel)
  }

  const isExcluded = (filePath: string): boolean => {
    const abs = path.resolve(filePath)
    if (BINARY_CONTENT_EXT_RE.test(abs))
      return true
    const relFromRoot = toPosixPath(path.relative(resolveRoot, abs))
    if (relFromRoot.startsWith('../') || relFromRoot === '..')
      return false
    if (negativeGlobs.some(neg => neg.match(relFromRoot)))
      return true
    return false
  }

  const matchedFiles = new Set<string>()
  for (const raw of positive) {
    const isAbs = path.isAbsolute(raw)
    const cleanRel = isAbs ? '' : toPosixPath(raw).replace(/^\.\//, '')
    const directCandidate = isAbs ? raw : path.resolve(resolveRoot, cleanRel)
    try {
      if (fs.existsSync(directCandidate) && fs.statSync(directCandidate).isFile()) {
        if (!isExcluded(directCandidate))
          matchedFiles.add(path.resolve(directCandidate))
        continue
      }
    }
    catch {}

    const activeExcludes = isAbs
      ? defaultExcluded
      : defaultExcluded.filter(dir => cleanRel !== dir && !cleanRel.startsWith(`${dir}/`))

    try {
      const { cwd, glob } = isAbs ? splitAbsoluteGlob(raw) : { cwd: resolveRoot, glob: cleanRel }
      if (!glob || !fs.existsSync(cwd))
        continue
      for (const relMatch of new Bun.Glob(glob).scanSync({ cwd, onlyFiles: true })) {
        const full = path.resolve(cwd, relMatch)
        const relFromRoot = toPosixPath(path.relative(resolveRoot, full))
        if (activeExcludes.some(dir => relFromRoot === dir || relFromRoot.startsWith(`${dir}/`) || relFromRoot.includes(`/${dir}/`)))
          continue
        if (negativeGlobs.some(neg => neg.match(relFromRoot)))
          continue
        if (BINARY_CONTENT_EXT_RE.test(full))
          continue
        matchedFiles.add(full)
      }
    }
    catch {
      // Ignore invalid glob syntax or missing base directories cleanly.
    }
  }

  const extract = (source: string) => typeof hw.extractClasses === 'function'
    ? hw.extractClasses(source)
    : extractClassNames(source)

  const scanSource = (source: string): readonly string[] => {
    if (!source)
      return []
    return [...extractHtmlUtilityClasses(source, extract)].sort()
  }

  const classesByFile = new Map<string, string[]>()
  const scanFile = async (filePath: string): Promise<readonly string[]> => {
    const abs = path.resolve(filePath)
    const existing = classesByFile.get(abs)
    if (existing !== undefined)
      return existing
    if (isExcluded(abs)) {
      classesByFile.set(abs, [])
      return []
    }
    try {
      const stat = fs.statSync(abs)
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_CONTENT_SCAN_BYTES) {
        classesByFile.set(abs, [])
        return []
      }
      let source = await fs.promises.readFile(abs, 'utf8')
      const ext = path.extname(abs).toLowerCase()
      if ((ext === '.stx' || ext === '.html' || ext === '.htm') && source.includes('data-stx-defer-fragment'))
        source = stripDeferredFragmentBodies(source)
      const extracted = [...extractHtmlUtilityClasses(source, extract)].sort()
      classesByFile.set(abs, extracted)
      return extracted
    }
    catch {
      classesByFile.set(abs, [])
      return []
    }
  }

  const sortedFiles = [...matchedFiles].sort()
  for (const file of sortedFiles)
    await scanFile(file)

  const fingerprintFiles = (files?: Iterable<string>): string => {
    const list = files ? [...new Set([...files].map(file => path.resolve(file)))].sort() : sortedFiles
    if (list.length === 0)
      return ''
    const parts: string[] = []
    for (const file of list) {
      const classes = classesByFile.get(file)
      if (classes && classes.length > 0)
        parts.push(`${file}\0${classes.join(' ')}`)
    }
    if (parts.length === 0)
      return ''
    return shortHash(parts.join('\n'))
  }

  return {
    files: sortedFiles,
    fileSet: new Set(sortedFiles),
    classesByFile,
    isExcluded,
    scanFile,
    scanSource,
    fingerprintFiles,
  }
}

/**
 * Scan the project's configured Crosswind / ts-css `content` globs and return
 * the sorted union of utility classes found in those source files (#2369).
 */
export async function scanCssContentGlobs(
  appDir?: string,
  options?: { excludeDirs?: readonly string[] },
): Promise<CssContentScanResult | null> {
  const index = await indexCssContentGlobs(appDir, options)
  if (!index)
    return null

  const classSet = new Set<string>()
  for (const file of index.files) {
    for (const cls of index.classesByFile.get(file) ?? [])
      classSet.add(cls)
  }

  const classes = [...classSet].sort()
  return {
    classes,
    fingerprint: shortHash(classes.join('\0')),
    files: index.files.length,
  }
}

export function getCachedGeneratedCss(
  htmlContent: string,
  appDir?: string,
  extraSources?: readonly string[],
  extraClasses?: readonly string[],
): string | undefined {
  if (
    (!extraSources || extraSources.length === 0)
    && (!extraClasses || extraClasses.length === 0)
    && !htmlContent.includes('=')
    && !htmlContent.includes('class')
    && !htmlContent.includes('<script')
    && !htmlContent.includes('/_stx/')
  ) {
    return ''
  }
  const rootFingerprint = configByRoot.get(appDir ? path.resolve(appDir) : process.cwd())?.fingerprint ?? null
  const extraSourceKey = extraSources && extraSources.length > 0
    ? extraSources.map(source => `${source.length}:${Bun.hash(source)}`).join(',')
    : ''
  const extraClassKey = fingerprintExtraClasses(extraClasses)
  const extraKey = extraClassKey ? `${extraSourceKey}|${extraClassKey}` : extraSourceKey
  return cssByPage.get(cssPageCacheKey(htmlContent, appDir, rootFingerprint, extraKey))
}

export async function generateCss(
  htmlContent: string,
  appDir?: string,
  extraSources?: readonly string[],
  extraClasses?: readonly string[],
): Promise<string> {
  // Fast exit for plain text or attribute-free markup (no class, no attributes,
  // no scripts, no linked bundles, no extra sources) — avoids hashing and
  // scanning on every render since empty CSS is intentionally not memoized.
  if (
    (!extraSources || extraSources.length === 0)
    && (!extraClasses || extraClasses.length === 0)
    && !htmlContent.includes('=')
    && !htmlContent.includes('class')
    && !htmlContent.includes('<script')
    && !htmlContent.includes('/_stx/')
  ) {
    return ''
  }
  const resolvedAppDir = appDir ? path.resolve(appDir) : process.cwd()
  const initialFingerprint = configByRoot.get(resolvedAppDir)?.fingerprint ?? null
  const extraSourceKey = extraSources && extraSources.length > 0
    ? extraSources.map(source => `${source.length}:${Bun.hash(source)}`).join(',')
    : ''
  const extraClassKey = fingerprintExtraClasses(extraClasses)
  const extraKey = extraClassKey ? `${extraSourceKey}|${extraClassKey}` : extraSourceKey
  const initialKey = cssPageCacheKey(htmlContent, appDir, initialFingerprint, extraKey)
  const remembered = cssByPage.get(initialKey)
  if (remembered !== undefined)
    return remembered
  const css = await generateCssUncached(htmlContent, appDir, extraSources, extraClasses)
  // Cache every successful generation result (including valid `''` on pages
  // with zero matching utilities), while never caching `null` failures (engine
  // unavailable or generator threw) so transient errors still retry cleanly.
  //
  // Keyed on the fingerprint as known AFTER generating: the first render
  // learns it, so this is what the next render of the page will look up.
  if (css !== null) {
    const afterFingerprint = configByRoot.get(resolvedAppDir)?.fingerprint ?? null
    const storeKey = afterFingerprint === initialFingerprint
      ? initialKey
      : cssPageCacheKey(htmlContent, appDir, afterFingerprint, extraKey)
    cssByPage.set(storeKey, css)
    return css
  }
  return ''
}

/**
 * The page and the module bundles it links (`/_stx/modules.<hash>.js`).
 *
 * The stores, composables and module registry used to be inline, and the
 * extractor read the class names their code assigns at runtime (an icon class
 * a helper returns, a tone picked by status) straight out of the page. Served
 * as files they left the page's text, and every such class lost its CSS: the
 * phone's sport icons drew as empty boxes. The URL carries the bundle's hash,
 * so the page text still decides what is cached.
 */
function* linkedCssBundles(htmlContent: string): Generator<{ hash: string, code: string }> {
  if (!htmlContent.includes('/_stx/modules.'))
    return
  const seen = new Set<string>()
  for (const match of htmlContent.matchAll(LINKED_MODULE_BUNDLE_RE)) {
    // Repeated components and their script strings can reference one bundle
    // many times. Appending it for every reference can exceed the string limit.
    const hash = match[1]
    if (seen.has(hash)) continue
    seen.add(hash)
    const code = getServeModuleBundle(hash)
    if (code) yield { hash, code }
  }
}

/** Compatibility helper for callers that need the combined source text. */
export function withLinkedModuleBundles(htmlContent: string): string {
  return [htmlContent, ...Array.from(linkedCssBundles(htmlContent), bundle => bundle.code)].join('\n')
}

const INERT_FRAMEWORK_SCRIPT_ATTR = /\bdata-stx-(?:runtime|router|framework-composables|route-params)\b/i
const SCRIPT_TYPE_ATTR_RE = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
const EXECUTABLE_JS_SCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'text/ecmascript', 'application/ecmascript'])
const CSS_EXTRACT_SKIP_TAGS = new Set(['script', 'style'])

function isInertScriptForCssExtraction(attrs: string): boolean {
  if (INERT_FRAMEWORK_SCRIPT_ATTR.test(attrs))
    return true
  const typeMatch = SCRIPT_TYPE_ATTR_RE.exec(attrs)
  if (!typeMatch)
    return false
  const rawType = (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? '').split(';', 1)[0]!.trim().toLowerCase()
  return !EXECUTABLE_JS_SCRIPT_TYPES.has(rawType)
}

/**
 * Extract utility classes from rendered HTML while skipping STX's own inert
 * runtime/router/framework/route-params scripts, non-executable data scripts
 * (`application/json`, `application/ld+json`, `importmap`, etc.), and all
 * `<style>` blocks (#1945).
 *
 * The signals runtime (~197 KB), router (~84 KB), JSON data islands, and
 * component `<style>` blocks (~250 KB on component-dense pages) carry no
 * Tailwind utility classes, yet scanning them on every dynamic render burned
 * class extraction time, sliced hundreds of kilobytes of CSS/JSON, and could
 * pollute the class-set cache key with arbitrary tokens from JSON payloads.
 * User executable `<script>` blocks, stores, composables, and module registries
 * stay in the scan so runtime-computed classes keep their CSS.
 */
function extractHtmlUtilityClasses(
  htmlContent: string,
  extract: (source: string) => Set<string>,
): Set<string> {
  const skipRanges: Array<{ start: number, end: number }> = []
  if (htmlContent.includes('data-stx-') || htmlContent.includes('type=') || /<style\b/i.test(htmlContent)) {
    const tags = scanHtmlTags(htmlContent, CSS_EXTRACT_SKIP_TAGS, (h, s, e, name) => {
      if (name !== 'script')
        return false
      // Slice attributes only on potentially inert scripts (`data-stx-runtime`,
      // `data-stx-router`, `data-stx-framework-composables`, `data-stx-route-params`,
      // or explicit `type=` data scripts like `application/json`), skipping
      // ordinary component `<script data-stx-scoped>` tags (#1945).
      let idx = h.indexOf('data-stx-', s)
      while (idx !== -1 && idx < e) {
        const next = idx + 9 < e ? (h.charCodeAt(idx + 9) | 32) : 0
        if (next === 114 || next === 102) // 'r' (runtime|router|route-params) | 'f' (framework-composables)
          return true
        idx = h.indexOf('data-stx-', idx + 9)
      }
      const typeIdx = h.indexOf('type', s)
      if (typeIdx !== -1 && typeIdx < e)
        return true
      return false
    })
    for (let i = 0; i < tags.length; i++) {
      const tag = tags[i]!
      const close = tags[i + 1]
      if (tag.closing || !close || !close.closing)
        continue
      const name = tag.name.toLowerCase()
      if (name !== close.name.toLowerCase())
        continue
      if (name === 'style' || (name === 'script' && isInertScriptForCssExtraction(tag.attributes)))
        skipRanges.push({ start: tag.start, end: close.end })
      i++
    }
  }

  if (skipRanges.length === 0)
    return new Set(extract(htmlContent))

  const classes = new Set<string>()
  let cursor = 0
  for (const range of skipRanges) {
    if (range.start > cursor) {
      for (const className of extract(htmlContent.slice(cursor, range.start)))
        classes.add(className)
    }
    if (range.end > cursor)
      cursor = range.end
  }
  if (cursor < htmlContent.length) {
    for (const className of extract(htmlContent.slice(cursor)))
      classes.add(className)
  }
  return classes
}

async function generateCssUncached(
  htmlContent: string,
  appDir?: string,
  extraSources?: readonly string[],
  extraClasses?: readonly string[],
): Promise<string | null> {
  try {
    // Load css module
    const hw = await loadCssEngine()
    if (!hw) {
      return null
    }

    // Css's extractor when the installed version exports it, ours only
    // as a fallback. See `extractClassNames` for why the difference matters.
    // Scan one source at a time. Joining every linked bundle first duplicates
    // all of their code in one allocation, which can exhaust the string heap
    // even when each source individually fits. Only class names need a union.
    const extract = (source: string) => typeof hw.extractClasses === 'function'
      ? hw.extractClasses(source)
      : extractClassNames(source)
    const classes = extractHtmlUtilityClasses(htmlContent, extract)
    const seenBundles = new Set<string>()
    const scanLinkedBundles = (source: string) => {
      for (const { hash, code } of linkedCssBundles(source)) {
        if (seenBundles.has(hash))
          continue
        seenBundles.add(hash)
        // Its content-addressed URL is stable across pages, even when those
        // pages' rendered markup and class sets differ.
        const key = `${cssEngineStamp}\0${hash}`
        let candidates = cssClassesByBundle.get(key)
        if (!candidates) {
          candidates = extract(code)
          cssClassesByBundle.set(key, candidates)
        }
        for (const className of candidates) classes.add(className)
      }
    }
    scanLinkedBundles(htmlContent)
    if (extraSources) {
      for (const extra of extraSources) {
        if (!extra)
          continue
        for (const className of extractHtmlUtilityClasses(extra, extract))
          classes.add(className)
        scanLinkedBundles(extra)
      }
    }
    if (extraClasses) {
      for (const className of extraClasses) {
        if (className)
          classes.add(className)
      }
    }

    if (classes.size === 0) {
      return ''
    }

    // Resolve config search root — prefer the caller-supplied app dir so
    // `stx <app-dir>` from outside the app still finds its css.config.
    // Fallback: `process.cwd()` (legacy behaviour).
    const resolveRoot = appDir ? path.resolve(appDir) : process.cwd()

    // The on-disk cache lives in this app's state directory (`cache/`, next
    // to the stx page cache, under the same .gitignore conventions). Per
    // root: a process serving two apps must not read one's CSS for the other.
    const appDiskCache = stateDir(resolveRoot, 'cache')
    if (!diskCacheRoot)
      diskCacheRoot = appDiskCache

    // Load the project's css config, once per app root.
    // Priority: 1) stx.config.ts css field, 2) css.config.ts auto-discovery
    const rootConfig = await loadRootCssConfig(resolveRoot)

    // Cache lookup — keyed on the sorted class set + a fingerprint of
    // the loaded css config. Different config (theme tokens,
    // safelist, shortcuts) needs a different cache slot even with the
    // same class set, otherwise a stale CSS file outlives the config
    // edit that produced it.
    //
    // The sorted list is also the order the classes are generated in below.
    // The engine keeps rules of equal weight in generation order, so a key
    // that ignores order has to stand for one order only: generated in the
    // page's own order, moving a class between elements changed a fresh
    // build's stylesheet while every cached one kept the order of whichever
    // page wrote the entry first. `CSS_ORDER` retires the entries written
    // before that held.
    const orderedClasses = [...classes].sort()
    const classSetKey = orderedClasses.join(' ')
    const isProduction = process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production'
    const effectiveMinify = typeof (rootConfig.config as any)?.minify === 'boolean'
      ? Boolean((rootConfig.config as any).minify)
      : isProduction
    const cacheKey = `${CSS_ORDER}::${cssEngineStamp}::${effectiveMinify ? 'min' : 'raw'}::${rootConfig.fingerprint || 'default'}::${classSetKey}`
    const cached = cssByClassSet.get(cacheKey)
    if (cached !== undefined) {
      // LRU bump — re-insert to mark as most-recently-used.
      setLruCache(cacheKey, cached)
      return cached
    }
    const onDisk = await readDiskCache(cacheKey, appDiskCache)
    if (onDisk !== null) {
      setLruCache(cacheKey, onDisk)
      return onDisk
    }

    const baseConfig = hw.defaultConfig || hw.config
    const userConfig = rootConfig.config || {}

    // One merge, shared with bun-plugin's serve path (#1867). This used to read
    // only `theme.extend` and pin the result after the user spread, so a
    // project writing `theme: { colors: { … } }` without `extend` lost its
    // whole theme silently — while serve.ts, merging the same key a different
    // way, let it clobber the stock palette instead. `content`/`output` are
    // still stx-owned and still pinned last (#1822); `preflight`/`minify` are
    // still honoured rather than ignored twice over.
    const merged = mergeCssConfig(baseConfig as Record<string, any>, userConfig as Record<string, any>)
    const { safelist, includePreflight, minify, tokenCSS } = merged
    if (merged.unknownRoles.length > 0 && !warnedRoleRoots.has(resolveRoot)) {
      warnedRoleRoots.add(resolveRoot)
      console.warn(`${colors.yellow}[ts-css]${colors.reset} No stx role for ${merged.unknownRoles.join(', ')} - these keep the stock value. Role names: semanticTokenNames() in @stacksjs/stx/theme-tokens.`)
    }
    const cssConfig = merged.config as CssConfig

    // Generate CSS using Css's CSSGenerator
    const generator = new hw.CSSGenerator(cssConfig)

    /*
     * Shortcuts are the BASE and utilities override them (stacksjs/stx#2000).
     *
     * Two things were wrong, and both made a utility beside a shortcut dead.
     *
     * stx re-derived a grouped `.name { … }` rule by scraping declarations out
     * of the already-generated stylesheet and APPENDED it — while the engine
     * had emitted a complete, correct one all along. So every shortcut appeared
     * twice: pretty-printed from the engine, then single-line at the very end.
     * Both are single-class selectors, so specificity ties and source order
     * decides, and the appended copy came after every utility. That is why
     * `class="text-xs btn-primary"` AND `class="btn-primary text-xs"` both
     * rendered at text-sm: the third copy always won.
     *
     * And even with one copy the order was wrong. The engine emits in
     * generation order, which is class-discovery order, so whether a utility
     * applied depended on where it sat in the attribute.
     *
     * Shortcuts now go through their own generator and are concatenated FIRST,
     * which is the @apply semantics every call site was written assuming. The
     * scraping is gone, and with it two bugs nobody had filed: it only knew how
     * to handle `dark:` among variants, and it emitted
     * `@media (prefers-color-scheme: dark) { .dark .name { … } }` — needing the
     * media query AND the class to match, where the rest of stx keys dark mode
     * on the class alone. The engine resolves every variant properly:
     * `.btn:hover`, `.dark .btn`, `.btn:focus`.
     *
     * Preflight stays with the utilities even though it is emitted after the
     * shortcuts, because it is wrapped in `@layer tc-base` — a layered rule
     * loses to every unlayered one regardless of order.
     */
    const shortcuts = (cssConfig.shortcuts || (userConfig as any).shortcuts || {}) as Record<string, string>
    const shortcutKeys = Object.keys(shortcuts)
    let shortcutSet: Set<string> | null = null
    let usedShortcuts: string[] = []
    if (shortcutKeys.length > 0) {
      shortcutSet = new Set(shortcutKeys)
      const safelistSet = safelist.length > 0 ? new Set(safelist) : null
      usedShortcuts = shortcutKeys.filter(name => classes.has(name) || (safelistSet !== null && safelistSet.has(name)))
    }

    const originalCwd = process.cwd()
    let iconRoot = originalCwd
    let hasIconClass = false
    for (let i = 0; i < orderedClasses.length; i++) {
      const c = orderedClasses[i]!
      if (c.includes('i-') && ICON_CLASS_RE.test(c)) {
        hasIconClass = true
        break
      }
    }
    if (hasIconClass) {
      const cachedIconRoot = iconRootByResolveRoot.get(resolveRoot)
      if (cachedIconRoot !== undefined) {
        iconRoot = cachedIconRoot || originalCwd
      }
      else {
        let foundRoot = ''
        let dir = resolveRoot
        while (true) {
          if (fs.existsSync(path.join(dir, 'node_modules', '@iconify-json'))
            || fs.existsSync(path.join(dir, 'node_modules', '@iconify', 'json'))) {
            foundRoot = dir
            break
          }
          const parent = path.dirname(dir)
          if (parent === dir) break
          dir = parent
        }
        iconRootByResolveRoot.set(resolveRoot, foundRoot)
        if (foundRoot)
          iconRoot = foundRoot
      }
    }

    const chdirForIcons = iconRoot !== originalCwd
    if (chdirForIcons)
      process.chdir(iconRoot)
    try {
      // Generate safelist classes
      for (const cls of safelist) {
        if (!shortcutSet || !shortcutSet.has(cls))
          generator.generate(cls)
      }

      for (const className of orderedClasses) {
        if (!shortcutSet || !shortcutSet.has(className))
          generator.generate(className)
      }
    }
    finally {
      if (chdirForIcons)
        process.chdir(originalCwd)
    }

    let shortcutCSS = ''
    if (usedShortcuts.length > 0) {
      const shortcutGenerator = new hw.CSSGenerator(cssConfig)
      for (const name of usedShortcuts) shortcutGenerator.generate(name)
      // No preflight: it belongs to the sheet once, with the utilities below.
      shortcutCSS = shortcutGenerator.toCSS(false, minify)
      if (shortcutCSS && !shortcutCSS.endsWith('\n'))
        shortcutCSS += '\n'
    }

    let css = normalizeGeneratedKeyframes(shortcutCSS + generator.toCSS(includePreflight, minify))

    // Role-token values first, so the utilities below resolve against them and
    // an app's own stylesheet — which comes after — can still override (#1930).
    // Web fonts ahead of even those, once: an `@import` after any rule is void.
    css = renderFontCSS(hw.CSSGenerator, merged) + tokenCSS + css
    if (minify)
      css = minifyCssText(css)

    setLruCache(cacheKey, css)
    // Best-effort persistence so the next request after a server
    // restart (or the next CI build) skips the regeneration cost.
    void writeDiskCache(cacheKey, css, appDiskCache)
    return css
  }
  catch (error) {
    console.warn('Failed to generate Css CSS:', error)
    return null
  }
}

function isCssSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

function isCssStripBefore(code: number): boolean {
  return code === 123 || code === 125 || code === 59 || code === 44 || code === 41
}

function isCssStripAfter(code: number): boolean {
  return code === 123 || code === 125 || code === 59 || code === 44 || code === 58 || code === 40
}

function extractSvgDataUrlToken(value: string): string | null {
  const lower = value.toLowerCase()
  const idx = lower.indexOf('url(')
  if (idx === -1)
    return null
  let depth = 0
  for (let i = idx + 3; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code === 34 || code === 39) {
      const quote = code
      i++
      while (i < value.length) {
        const qCode = value.charCodeAt(i)
        if (qCode === 92) {
          i += 2
          continue
        }
        if (qCode === quote)
          break
        i++
      }
      continue
    }
    if (code === 40) {
      depth++
    }
    else if (code === 41) {
      depth--
      if (depth === 0) {
        const token = value.slice(idx, i + 1)
        return token.toLowerCase().includes('data:image/svg+xml') ? token : null
      }
    }
  }
  return null
}

function splitCssDeclarations(blockBody: string): string[] {
  const decls: string[] = []
  let start = 0
  let parenDepth = 0
  for (let i = 0; i < blockBody.length; i++) {
    const code = blockBody.charCodeAt(i)
    if (code === 47 && i + 1 < blockBody.length && blockBody.charCodeAt(i + 1) === 42) {
      const end = blockBody.indexOf('*/', i + 2)
      i = end === -1 ? blockBody.length - 1 : end + 1
      continue
    }
    if (code === 34 || code === 39) {
      const quote = code
      i++
      while (i < blockBody.length) {
        const qCode = blockBody.charCodeAt(i)
        if (qCode === 92) {
          i += 2
          continue
        }
        if (qCode === quote)
          break
        i++
      }
      continue
    }
    if (code === 40) {
      parenDepth++
    }
    else if (code === 41) {
      if (parenDepth > 0)
        parenDepth--
    }
    else if (code === 59 && parenDepth === 0) {
      decls.push(blockBody.slice(start, i))
      start = i + 1
    }
  }
  if (start < blockBody.length)
    decls.push(blockBody.slice(start))
  return decls
}

function optimizeIconSvgDataUrl(urlToken: string): string {
  if (!urlToken.includes('data:image/svg+xml') || !urlToken.includes('viewBox='))
    return urlToken

  let svgStart = urlToken.indexOf('%3Csvg')
  let closeToken = '%3E'
  if (svgStart === -1) {
    svgStart = urlToken.indexOf('<svg')
    closeToken = '>'
  }
  if (svgStart === -1)
    return urlToken

  const svgEnd = urlToken.indexOf(closeToken, svgStart)
  if (svgEnd === -1)
    return urlToken

  const openTag = urlToken.slice(svgStart, svgEnd)
  const vbMatch = /\bviewBox=(['"]|%27|%22)(?:\s|%20)*(-?\d+(?:\.\d+)?)(?:\s|%20)+(-?\d+(?:\.\d+)?)(?:\s|%20)+(\d+(?:\.\d+)?)(?:\s|%20)+(\d+(?:\.\d+)?)(?:\s|%20)*\1/.exec(openTag)
  if (!vbMatch)
    return urlToken

  const vbWidth = Number(vbMatch[4])
  const vbHeight = Number(vbMatch[5])
  const widthPattern = /(?:\s|%20)+width=(['"]|%27|%22)(\d+(?:\.\d+)?)\1/
  const heightPattern = /(?:\s|%20)+height=(['"]|%27|%22)(\d+(?:\.\d+)?)\1/
  const wMatch = widthPattern.exec(openTag)
  const hMatch = heightPattern.exec(openTag)
  if (!wMatch || !hMatch)
    return urlToken
  if (Number(wMatch[2]) !== vbWidth || Number(hMatch[2]) !== vbHeight)
    return urlToken

  const cleanedTag = openTag.replace(widthPattern, '').replace(heightPattern, '')
  return `${urlToken.slice(0, svgStart)}${cleanedTag}${urlToken.slice(svgEnd)}`
}

function stripLeadingCssCommentsAndSpace(css: string, start: number, limit: number): number {
  let i = start
  while (i < limit) {
    const code = css.charCodeAt(i)
    if (isCssSpace(code)) {
      i++
      continue
    }
    if (code === 47 && i + 1 < limit && css.charCodeAt(i + 1) === 42) {
      const end = css.indexOf('*/', i + 2)
      i = end === -1 || end + 2 > limit ? limit : end + 2
      continue
    }
    break
  }
  return i
}

function normalizeCssFragment(raw: string): string {
  const out: string[] = []
  let pendingSpace = false
  let hasOutput = false
  const len = raw.length
  for (let i = 0; i < len; i++) {
    const code = raw.charCodeAt(i)
    if (code === 47 && i + 1 < len && raw.charCodeAt(i + 1) === 42) {
      const end = raw.indexOf('*/', i + 2)
      i = end === -1 ? len - 1 : end + 1
      pendingSpace = true
      continue
    }
    if (code === 34 || code === 39) {
      if (pendingSpace && hasOutput)
        out.push(' ')
      pendingSpace = false
      const qStart = i
      const quote = code
      i++
      while (i < len) {
        const qCode = raw.charCodeAt(i)
        if (qCode === 92) {
          i += 2
          continue
        }
        if (qCode === quote)
          break
        i++
      }
      out.push(raw.slice(qStart, i < len ? i + 1 : len))
      hasOutput = true
      continue
    }
    if (isCssSpace(code)) {
      pendingSpace = true
      continue
    }
    if (pendingSpace && hasOutput)
      out.push(' ')
    pendingSpace = false
    out.push(raw[i]!)
    hasOutput = true
  }
  return out.join('')
}

function normalizeMaskVarSpacing(value: string): string {
  return value.replace(/var\(--stx-icon\)(?=[a-zA-Z0-9_-])/g, 'var(--stx-icon) ')
}

function normalizeBaseKeyValue(value: string): string {
  return normalizeMaskVarSpacing(value).replace(/(^|[\s:(,-])0(\.\d)/g, '$1$2')
}

function computeIconBaseKey(entries: ReadonlyArray<{ prop: string, val: string }>): string {
  const seen = new Set<string>()
  let allUnique = true
  for (const entry of entries) {
    if (seen.has(entry.prop)) {
      allUnique = false
      break
    }
    seen.add(entry.prop)
  }
  const keyParts = entries.map(entry => `${entry.prop}:${normalizeBaseKeyValue(entry.val)}`)
  if (!allUnique)
    return keyParts.join(';')

  const propIndex = new Map<string, number>()
  for (let i = 0; i < entries.length; i++)
    propIndex.set(entries[i]!.prop, i)

  const orderFlags: string[] = []
  const wm = propIndex.get('-webkit-mask')
  const wms = propIndex.get('-webkit-mask-size')
  if (wm !== undefined && wms !== undefined)
    orderFlags.push(wm < wms ? 'wm<wms' : 'wms<wm')
  const m = propIndex.get('mask')
  const ms = propIndex.get('mask-size')
  if (m !== undefined && ms !== undefined)
    orderFlags.push(m < ms ? 'm<ms' : 'ms<m')

  keyParts.sort()
  return orderFlags.length > 0 ? `${keyParts.join(';')}|${orderFlags.join(',')}` : keyParts.join(';')
}

function parsePureWhereSelector(rawSelector: string): string[] | null {
  const trimmed = normalizeCssFragment(rawSelector)
  if (!trimmed.startsWith(':where(') || !trimmed.endsWith(')'))
    return null

  const selectors: string[] = []
  let parenDepth = 1
  let bracketDepth = 0
  let partStart = 7
  for (let i = 7; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code === 92) {
      i++
      continue
    }
    if (code === 34 || code === 39) {
      const quote = code
      i++
      while (i < trimmed.length) {
        const qCode = trimmed.charCodeAt(i)
        if (qCode === 92) {
          i += 2
          continue
        }
        if (qCode === quote)
          break
        i++
      }
      continue
    }
    if (code === 91) {
      bracketDepth++
    }
    else if (code === 93) {
      if (bracketDepth > 0)
        bracketDepth--
    }
    else if (code === 40) {
      parenDepth++
    }
    else if (code === 41) {
      parenDepth--
      if (parenDepth === 0) {
        if (i !== trimmed.length - 1)
          return null
        const part = trimmed.slice(partStart, i).trim()
        if (part)
          selectors.push(part)
        return selectors.length > 0 ? selectors : null
      }
    }
    else if (code === 44 && parenDepth === 1 && bracketDepth === 0) {
      const part = trimmed.slice(partStart, i).trim()
      if (!part)
        return null
      selectors.push(part)
      partStart = i + 1
    }
  }
  return null
}

const PLAIN_ICON_SELECTOR_RE = /^\.i-[A-Za-z0-9_-]+$/

function isPlainIconSelector(selector: string): boolean {
  return PLAIN_ICON_SELECTOR_RE.test(selector)
}

interface ParsedCssDecl {
  index: number
  raw: string
  prop: string
  colonOffset: number
  rawVal: string
  normVal: string
  url: string | null
}

type IconMaskBlockAnalysis
  = | { kind: 'combined', iconUrl: string, baseKey: string, baseCss: string, dedupedBody: string }
    | { kind: 'hoisted-base', baseKey: string, baseCss: string }
    | { kind: 'hoisted-var', iconUrl: string }

const ICON_MASK_PROP_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['-webkit-mask', 'mask'],
  ['-webkit-mask-image', 'mask-image'],
]

function analyzeIconMaskBlock(blockBody: string): IconMaskBlockAnalysis | null {
  const hasWebkitMask = blockBody.includes('-webkit-mask')
  const hasIconVar = blockBody.includes('--stx-icon')
  if (!hasWebkitMask && !hasIconVar)
    return null

  const decls = splitCssDeclarations(blockBody)
  const parsed: ParsedCssDecl[] = []
  for (let i = 0; i < decls.length; i++) {
    const raw = decls[i]!
    const p = stripLeadingCssCommentsAndSpace(raw, 0, raw.length)
    const colon = raw.indexOf(':', p)
    if (colon === -1)
      continue
    const prop = raw.slice(p, colon).trim().toLowerCase()
    if (!prop)
      continue
    const rawVal = raw.slice(colon + 1)
    const normVal = normalizeCssFragment(rawVal)
    const isMaskOrVar = prop === '--stx-icon'
      || prop === '-webkit-mask'
      || prop === 'mask'
      || prop === '-webkit-mask-image'
      || prop === 'mask-image'
    parsed.push({
      index: i,
      raw,
      prop,
      colonOffset: colon,
      rawVal,
      normVal,
      url: isMaskOrVar ? extractSvgDataUrlToken(rawVal) : null,
    })
  }

  if (parsed.length === 0)
    return null

  const varDecl = parsed.find(entry => entry.prop === '--stx-icon')

  // Hoisted var-only rule: `:where(.i-foo){--stx-icon:url("data:image/svg+xml;...")}`
  if (parsed.length === 1 && varDecl && varDecl.url !== null && varDecl.normVal === varDecl.url) {
    return {
      kind: 'hoisted-var',
      iconUrl: optimizeIconSvgDataUrl(varDecl.url),
    }
  }

  // Raw icon rule: matching (-webkit-mask, mask) or (-webkit-mask-image, mask-image) with identical SVG data URL
  if (!varDecl && hasWebkitMask && blockBody.includes('data:image/svg+xml')) {
    for (const [webkitProp, stdProp] of ICON_MASK_PROP_PAIRS) {
      const webkitDecl = parsed.find(entry => entry.prop === webkitProp && entry.url !== null)
      const stdDecl = parsed.find(entry => entry.prop === stdProp && entry.url !== null)
      if (!webkitDecl || !stdDecl || webkitDecl.url !== stdDecl.url)
        continue

      const sharedUrl = webkitDecl.url!
      const cleanUrl = optimizeIconSvgDataUrl(sharedUrl)
      const nextDecls = decls.slice()
      const rewrite = (entry: ParsedCssDecl): string => {
        const replacedVal = entry.rawVal.replace(sharedUrl, 'var(--stx-icon)')
        return `${entry.raw.slice(0, entry.colonOffset + 1)}${replacedVal}`
      }
      nextDecls[webkitDecl.index] = rewrite(webkitDecl)
      nextDecls[stdDecl.index] = rewrite(stdDecl)

      const insertAt = Math.min(webkitDecl.index, stdDecl.index)
      nextDecls.splice(insertAt, 0, `--stx-icon:${cleanUrl}`)

      const baseEntries: Array<{ prop: string, val: string }> = []
      for (const entry of parsed) {
        const val = entry === webkitDecl || entry === stdDecl
          ? normalizeMaskVarSpacing(entry.normVal.replace(sharedUrl, 'var(--stx-icon)'))
          : entry.normVal
        baseEntries.push({ prop: entry.prop, val })
      }

      return {
        kind: 'combined',
        iconUrl: cleanUrl,
        baseKey: computeIconBaseKey(baseEntries),
        baseCss: baseEntries.map(entry => `${entry.prop}:${entry.val}`).join(';'),
        dedupedBody: nextDecls.join(';'),
      }
    }
    return null
  }

  // Already-deduped combined rule OR already-hoisted base rule referencing `var(--stx-icon)`
  if (hasWebkitMask && blockBody.includes('var(--stx-icon)')) {
    let hasVarMaskPair = false
    for (const [webkitProp, stdProp] of ICON_MASK_PROP_PAIRS) {
      const webkitDecl = parsed.find(entry => entry.prop === webkitProp && entry.normVal.includes('var(--stx-icon)'))
      const stdDecl = parsed.find(entry => entry.prop === stdProp && entry.normVal.includes('var(--stx-icon)'))
      if (webkitDecl && stdDecl) {
        hasVarMaskPair = true
        break
      }
    }
    if (!hasVarMaskPair)
      return null

    const baseEntries: Array<{ prop: string, val: string }> = []
    for (const entry of parsed) {
      if (entry.prop === '--stx-icon')
        continue
      baseEntries.push({ prop: entry.prop, val: normalizeMaskVarSpacing(entry.normVal) })
    }
    const baseCss = baseEntries.map(entry => `${entry.prop}:${entry.val}`).join(';')
    const baseKey = computeIconBaseKey(baseEntries)

    if (!varDecl) {
      if (blockBody.includes('data:image/svg+xml'))
        return null
      return { kind: 'hoisted-base', baseKey, baseCss }
    }

    if (varDecl.url !== null && varDecl.normVal === varDecl.url) {
      const cleanUrl = optimizeIconSvgDataUrl(varDecl.url)
      let dedupedBody = blockBody
      if (cleanUrl !== varDecl.url) {
        const nextDecls = decls.slice()
        nextDecls[varDecl.index] = `${varDecl.raw.slice(0, varDecl.colonOffset + 1)}${varDecl.rawVal.replace(varDecl.url, cleanUrl)}`
        dedupedBody = nextDecls.join(';')
      }
      return {
        kind: 'combined',
        iconUrl: cleanUrl,
        baseKey,
        baseCss,
        dedupedBody,
      }
    }
  }

  return null
}

function orderIconSelectors(selectors: Iterable<string>): string[] {
  const plain: string[] = []
  const variants: string[] = []
  for (const sel of selectors) {
    if (isPlainIconSelector(sel))
      plain.push(sel)
    else
      variants.push(sel)
  }
  plain.sort()
  return [...plain, ...variants]
}

/**
 * Deduplicate identical inline SVG data URIs repeated across `-webkit-mask`
 * and `mask` (or `-webkit-mask-image` and `mask-image`) inside CSS rules via
 * `--stx-icon` (#2381), strip redundant SVG `width`/`height` attributes
 * matching `viewBox`, hoist the shared base rule across top-level `:where(...)`
 * icons, and group sorted `:where(.i-...)` `--stx-icon` rules at the tail of
 * the stylesheet for better gzip compression (#2403).
 */
export function dedupeIconMaskUrls(css: string): string {
  if (!css || (!css.includes('-webkit-mask') && !css.includes('--stx-icon')) || !css.includes('data:image/svg+xml'))
    return css

  interface Edit {
    start: number
    end: number
    replacement: string
  }
  interface TopLevelIconRule {
    selectorStart: number
    ruleEnd: number
    openBrace: number
    closeBrace: number
    whereSelectors: string[]
    analysis: IconMaskBlockAnalysis
    rawBody: string
  }

  const inPlaceEdits: Edit[] = []
  const topLevelIcons: TopLevelIconRule[] = []
  const stack: Array<{ openBrace: number, stmtStart: number, hasNested: boolean }> = []
  const len = css.length
  let stmtStart = 0
  let parenDepth = 0

  for (let i = 0; i < len; i++) {
    const code = css.charCodeAt(i)
    if (code === 47 && i + 1 < len && css.charCodeAt(i + 1) === 42) {
      const end = css.indexOf('*/', i + 2)
      i = end === -1 ? len - 1 : end + 1
      continue
    }
    if (code === 34 || code === 39) {
      const quote = code
      i++
      while (i < len) {
        const qCode = css.charCodeAt(i)
        if (qCode === 92) {
          i += 2
          continue
        }
        if (qCode === quote)
          break
        i++
      }
      continue
    }
    if (code === 40) {
      parenDepth++
    }
    else if (code === 41) {
      if (parenDepth > 0)
        parenDepth--
    }
    else if (code === 59 && stack.length === 0 && parenDepth === 0) {
      stmtStart = i + 1
    }
    else if (code === 123) {
      if (stack.length > 0)
        stack[stack.length - 1]!.hasNested = true
      stack.push({ openBrace: i, stmtStart, hasNested: false })
    }
    else if (code === 125 && stack.length > 0) {
      const frame = stack.pop()!
      if (stack.length === 0)
        stmtStart = i + 1
      if (!frame.hasNested) {
        const body = css.slice(frame.openBrace + 1, i)
        const analysis = analyzeIconMaskBlock(body)
        if (!analysis)
          continue

        if (stack.length === 0) {
          const selectorStart = stripLeadingCssCommentsAndSpace(css, frame.stmtStart, frame.openBrace)
          const whereSelectors = parsePureWhereSelector(css.slice(selectorStart, frame.openBrace))
          if (whereSelectors) {
            topLevelIcons.push({
              selectorStart,
              ruleEnd: i + 1,
              openBrace: frame.openBrace,
              closeBrace: i,
              whereSelectors,
              analysis,
              rawBody: body,
            })
            continue
          }
        }

        if (analysis.kind === 'combined' && analysis.dedupedBody !== body) {
          inPlaceEdits.push({
            start: frame.openBrace + 1,
            end: i,
            replacement: analysis.dedupedBody,
          })
        }
      }
    }
  }

  interface BaseGroup {
    baseCss: string
    selectors: Set<string>
    hasHoistedBase: boolean
    entries: TopLevelIconRule[]
  }

  const baseGroups = new Map<string, BaseGroup>()
  const hoistedVarEntries: TopLevelIconRule[] = []

  for (const entry of topLevelIcons) {
    if (entry.analysis.kind === 'hoisted-var') {
      hoistedVarEntries.push(entry)
      continue
    }
    const { baseKey, baseCss } = entry.analysis
    let group = baseGroups.get(baseKey)
    if (!group) {
      group = { baseCss, selectors: new Set<string>(), hasHoistedBase: false, entries: [] }
      baseGroups.set(baseKey, group)
    }
    if (entry.analysis.kind === 'hoisted-base')
      group.hasHoistedBase = true
    for (const sel of entry.whereSelectors)
      group.selectors.add(sel)
    group.entries.push(entry)
  }

  const hoistedBaseGroups: BaseGroup[] = []
  const removedEntries = new Set<TopLevelIconRule>()
  const plainVars = new Map<string, string>()
  const variantVars = new Map<string, string>()

  const recordVar = (selector: string, iconUrl: string): void => {
    if (isPlainIconSelector(selector)) {
      plainVars.set(selector, iconUrl)
    }
    else {
      // Preserve last-occurrence relative order for variant selectors (e.g. dark:, hover:)
      if (variantVars.has(selector))
        variantVars.delete(selector)
      variantVars.set(selector, iconUrl)
    }
  }

  for (const group of baseGroups.values()) {
    const shouldHoist = group.hasHoistedBase || group.selectors.size >= 2
    if (shouldHoist) {
      hoistedBaseGroups.push(group)
      for (const entry of group.entries) {
        removedEntries.add(entry)
        if (entry.analysis.kind === 'combined') {
          for (const sel of entry.whereSelectors)
            recordVar(sel, entry.analysis.iconUrl)
        }
      }
    }
    else {
      for (const entry of group.entries) {
        if (entry.analysis.kind === 'combined' && entry.analysis.dedupedBody !== entry.rawBody) {
          inPlaceEdits.push({
            start: entry.openBrace + 1,
            end: entry.closeBrace,
            replacement: entry.analysis.dedupedBody,
          })
        }
      }
    }
  }

  const shouldTailGroupVars = hoistedBaseGroups.length > 0 || hoistedVarEntries.length >= 2
  if (shouldTailGroupVars) {
    for (const entry of hoistedVarEntries) {
      removedEntries.add(entry)
      if (entry.analysis.kind === 'hoisted-var') {
        for (const sel of entry.whereSelectors)
          recordVar(sel, entry.analysis.iconUrl)
      }
    }
  }
  else {
    for (const entry of hoistedVarEntries) {
      if (entry.analysis.kind === 'hoisted-var') {
        const nextBody = `--stx-icon:${entry.analysis.iconUrl}`
        if (nextBody !== entry.rawBody) {
          inPlaceEdits.push({
            start: entry.openBrace + 1,
            end: entry.closeBrace,
            replacement: nextBody,
          })
        }
      }
    }
  }

  if (inPlaceEdits.length === 0 && removedEntries.size === 0)
    return css

  const allEdits: Edit[] = inPlaceEdits.slice()
  for (const entry of removedEntries) {
    let start = entry.selectorStart
    // Absorb leading spaces/tabs on the same line if nothing precedes the rule on that line
    let lineScan = start
    while (lineScan > 0 && (css.charCodeAt(lineScan - 1) === 32 || css.charCodeAt(lineScan - 1) === 9))
      lineScan--
    if (lineScan === 0 || css.charCodeAt(lineScan - 1) === 10 || css.charCodeAt(lineScan - 1) === 13)
      start = lineScan

    let end = entry.ruleEnd
    if (end < len && css.charCodeAt(end) === 13)
      end++
    if (end < len && css.charCodeAt(end) === 10)
      end++

    allEdits.push({ start, end, replacement: '' })
  }

  allEdits.sort((a, b) => a.start - b.start)

  const out: string[] = []
  let cursor = 0
  for (const edit of allEdits) {
    const start = Math.max(cursor, edit.start)
    if (start > cursor)
      out.push(css.slice(cursor, start))
    if (edit.replacement)
      out.push(edit.replacement)
    cursor = Math.max(cursor, edit.end)
  }
  if (cursor < len)
    out.push(css.slice(cursor))

  const remaining = out.join('')
  if (hoistedBaseGroups.length === 0 && plainVars.size === 0 && variantVars.size === 0)
    return remaining

  const tailRules: string[] = []
  for (const group of hoistedBaseGroups) {
    const ordered = orderIconSelectors(group.selectors)
    tailRules.push(`:where(${ordered.join(',')}){${group.baseCss}}`)
  }

  for (const sel of [...plainVars.keys()].sort())
    tailRules.push(`:where(${sel}){--stx-icon:${plainVars.get(sel)!}}`)

  for (const [sel, iconUrl] of variantVars)
    tailRules.push(`:where(${sel}){--stx-icon:${iconUrl}}`)

  const useNewlines = css.includes('\n')
  const joiner = useNewlines ? '\n' : ''
  const trimmedRemaining = remaining.trimEnd()
  const tailBlock = tailRules.join(joiner)
  return trimmedRemaining ? `${trimmedRemaining}${joiner}${tailBlock}` : tailBlock
}

/**
 * Safely minify generated CSS (including role token blocks and custom preflights).
 * Strips comments and redundant whitespace while preserving quoted strings,
 * calc()/clamp() operator spacing, descendant pseudo-selectors (`.a :hover`),
 * `@media (...)` spacing, and empty custom properties (`--tw-empty: ;`).
 * Also deduplicates repeated Iconify SVG data URIs via `--stx-icon`.
 */
export function minifyCssText(css: string): string {
  if (!css)
    return ''

  const source = dedupeIconMaskUrls(css)
  const out: string[] = []
  let pendingSpace = false
  let lastNonSpace = 0
  let hasOutput = false
  let runStart = -1
  const len = source.length

  for (let i = 0; i < len; i++) {
    const code = source.charCodeAt(i)

    // Quoted string literal
    if (code === 34 || code === 39) {
      if (runStart !== -1) {
        out.push(source.slice(runStart, i))
        runStart = -1
      }
      if (pendingSpace && hasOutput && !isCssStripAfter(lastNonSpace))
        out.push(' ')
      pendingSpace = false
      const qStart = i
      const quote = code
      i++
      while (i < len) {
        const qCode = source.charCodeAt(i)
        if (qCode === 92) { // '\\'
          i += 2
          continue
        }
        if (qCode === quote)
          break
        i++
      }
      const qEnd = i < len ? i + 1 : len
      out.push(source.slice(qStart, qEnd))
      hasOutput = true
      lastNonSpace = quote
      if (qEnd === len)
        break
      continue
    }

    // Block comment /* ... */
    if (code === 47 && i + 1 < len && source.charCodeAt(i + 1) === 42) {
      if (runStart !== -1) {
        out.push(source.slice(runStart, i))
        runStart = -1
      }
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? len - 1 : end + 1
      pendingSpace = true
      continue
    }

    // Whitespace
    if (isCssSpace(code)) {
      if (runStart !== -1) {
        out.push(source.slice(runStart, i))
        runStart = -1
      }
      pendingSpace = true
      continue
    }

    // Emit a single preserved space when required between previous and current token
    if (pendingSpace) {
      if (lastNonSpace === 58 && (code === 59 || code === 125)) {
        // Preserve empty custom property values like `--tw-empty: ;`
        out.push(' ')
      }
      else if (hasOutput && !isCssStripAfter(lastNonSpace) && !isCssStripBefore(code)) {
        out.push(' ')
      }
      pendingSpace = false
    }

    // Drop redundant trailing semicolon right before `}`
    if (code === 125 && hasOutput && lastNonSpace === 59) {
      if (runStart !== -1) {
        if (i - 1 > runStart)
          out.push(source.slice(runStart, i - 1))
        runStart = i
      }
      else if (out.length > 0) {
        const last = out[out.length - 1]!
        if (last.length === 1)
          out.pop()
        else
          out[out.length - 1] = last.slice(0, -1)
        runStart = i
      }
      lastNonSpace = 125
      continue
    }

    if (runStart === -1)
      runStart = i
    hasOutput = true
    lastNonSpace = code
  }

  if (runStart !== -1)
    out.push(source.slice(runStart))

  return out.join('').trim()
}

export interface InjectCssHoistOptions {
  deferFragments: boolean | 'named'
}

/**
 * Inject generated CSS into HTML content
 * Tries to inject before </head>, falls back to <body> or prepends
 */
const BODY_STYLE_TAG_RE = /<style\b/gi

function hasBodyStyleTagAfter(html: string, offset: number): boolean {
  BODY_STYLE_TAG_RE.lastIndex = offset
  return BODY_STYLE_TAG_RE.test(html)
}

/**
 * Synchronous counterpart to {@link injectCss} when CSS has already been
 * resolved (for example via {@link getCachedGeneratedCss}).
 */
export function injectCssWithPrecomputed(
  htmlContent: string,
  css: string,
  serveMode = false,
  dedupeRenderedScopedStyles = false,
  inlineGeneratedCssBytes = 0,
  hoistStyles?: InjectCssHoistOptions,
): string {
  if (!css) {
    // Nothing to emit (no classes, or css unavailable). Leave any existing
    // generated style in place rather than stripping it.
    if (hoistStyles)
      return dedupeAndHoistDocumentStyles(htmlContent, dedupeRenderedScopedStyles, hoistStyles.deferFragments)
    return dedupeRenderedScopedStyles ? dedupeScopedStyles(htmlContent) : htmlContent
  }

  const inline = inlineGeneratedCssBytes > 0 && Buffer.byteLength(css) <= inlineGeneratedCssBytes
  const serveHash = serveMode && !inline ? registerCssServeAsset(css) : undefined

  // Single-splice fast path for the common document shape: no pre-existing
  // generated style, no scoped styles to dedupe, and no body `<style>` after
  // `</head>` to hoist. Avoids double-scanning `</head>`, edit-list planning,
  // and intermediate multi-KB wrapper strings.
  if (
    !htmlContent.includes('data-css=')
    && (!dedupeRenderedScopedStyles || !htmlContent.includes('data-stx-scoped'))
  ) {
    const headClose = headCloseIndex(htmlContent)
    if (headClose !== -1 && (!hoistStyles || !hasBodyStyleTagAfter(htmlContent, headClose + 7))) {
      const injected = serveHash
        ? `${htmlContent.slice(0, headClose)}<link data-css="generated" rel="stylesheet" href="/_stx/css.${serveHash}.css">\n${htmlContent.slice(headClose)}`
        : `${htmlContent.slice(0, headClose)}<style data-css="generated">\n${css}\n</style>\n${htmlContent.slice(headClose)}`
      return placeHeadVendorStylesLast(injected)
    }
  }

  const assetTag = serveHash
    ? `<link data-css="generated" rel="stylesheet" href="/_stx/css.${serveHash}.css">`
    : `<style data-css="generated">\n${css}\n</style>`

  if (dedupeRenderedScopedStyles || hoistStyles)
    return placeHeadVendorStylesLast(injectCssAndDocumentStyles(htmlContent, assetTag, dedupeRenderedScopedStyles, hoistStyles))

  // If one or more generated styles already exist (e.g. from the composed
  // shell, or a recursive layout render), replace the first with the complete
  // one and drop any duplicates — keeping a single Preflight reset.
  if (htmlContent.includes('data-css=')) {
    let placed = false
    GENERATED_STYLE_RE.lastIndex = 0
    const replaced = htmlContent.replace(GENERATED_STYLE_RE, () => {
      if (placed)
        return ''
      placed = true
      return assetTag
    })
    if (placed)
      return placeHeadVendorStylesLast(replaced)
  }

  // Try to inject before </head>
  if (htmlContent.includes('</head>')) {
    return placeHeadVendorStylesLast(insertBeforeHeadClose(htmlContent, assetTag))
  }

  // Fallback: inject at the beginning of <body> or at the start
  if (htmlContent.includes('<body')) {
    return htmlContent.replace(BODY_OPEN_RE, `<body$1>\n${assetTag}`)
  }

  // Last resort: prepend to content
  return assetTag + htmlContent
}

export async function injectCss(
  htmlContent: string,
  appDir?: string,
  serveMode = false,
  dedupeRenderedScopedStyles = false,
  inlineGeneratedCssBytes = 0,
  hoistStyles?: InjectCssHoistOptions,
  extraClasses?: readonly string[],
): Promise<string> {
  // Generate CSS for ALL utility classes in the (possibly shell-composed)
  // content. We must NOT early-return just because a `data-css="generated"`
  // style already exists: when a page is composed into a pre-processed app shell,
  // the shell already carries a generated style covering the SHELL's classes
  // only (its nav/layout used e.g. `gap-4`). Early-returning there drops the
  // page's own utilities — `.grid` / `.grid-cols-*` never get emitted, so the
  // page lays out as `display:block`. Instead we regenerate from the full
  // content and REPLACE the existing style, so the single emitted stylesheet
  // covers the union of shell + page classes — with exactly one Preflight reset.
  // See stacksjs/stx#1749.
  const css = await generateCss(htmlContent, appDir, undefined, extraClasses)
  return injectCssWithPrecomputed(htmlContent, css, serveMode, dedupeRenderedScopedStyles, inlineGeneratedCssBytes, hoistStyles)
}

export interface HtmlEdit {
  start: number
  end: number
  replacement: string
}

export interface PlanCssAndDocumentStylesOptions {
  appDir?: string
  serveMode?: boolean
  dedupeScoped?: boolean
  inlineGeneratedCssBytes?: number
  hoistStyles?: InjectCssHoistOptions
  extraSources?: readonly string[]
  extraClasses?: readonly string[]
}

/**
 * Plan generated-CSS injection, duplicate scoped-style removal, and body-style
 * hoisting as non-overlapping edits against `html`, so callers that also splice
 * the deferred signals runtime and head injections can materialize the whole
 * document in one forward rebuild (#1945).
 *
 * Returns `null` when an edge case (such as a body-level generated stylesheet,
 * missing `</head>`, or overlapping malformed `<style>` blocks) requires the
 * sequential `injectCss` fallback.
 */
export async function planCssAndDocumentStylesEdits(
  html: string,
  options: PlanCssAndDocumentStylesOptions = {},
): Promise<HtmlEdit[] | null> {
  const {
    appDir,
    serveMode = false,
    dedupeScoped = false,
    inlineGeneratedCssBytes = 0,
    hoistStyles,
    extraSources,
    extraClasses,
  } = options

  const css = await generateCss(html, appDir, extraSources, extraClasses)
  if (!css) {
    const duplicateScoped = dedupeScoped ? findDuplicateScopedStyleRanges(html) : []
    const hoistPlan = hoistStyles
      ? planHoistDocumentStyles(html, hoistStyles.deferFragments, duplicateScoped)
      : null
    const edits: HtmlEdit[] = duplicateScoped.map(range => ({ ...range, replacement: '' }))
    if (hoistPlan !== null) {
      edits.push({ start: hoistPlan.headCloseStart, end: hoistPlan.headCloseStart, replacement: `${hoistPlan.styles}\n` })
      for (const range of hoistPlan.ranges)
        edits.push({ start: range.start, end: range.end, replacement: '' })
    }
    edits.sort((a, b) => a.start - b.start || a.end - b.end)
    for (let i = 1; i < edits.length; i++) {
      if (edits[i].start < edits[i - 1].end)
        return null
    }
    return edits
  }

  const inline = inlineGeneratedCssBytes > 0 && Buffer.byteLength(css) <= inlineGeneratedCssBytes
  const serveHash = serveMode && !inline ? registerCssServeAsset(css) : undefined
  const assetTag = serveHash
    ? `<link data-css="generated" rel="stylesheet" href="/_stx/css.${serveHash}.css">`
    : `<style data-css="generated">\n${css}\n</style>`

  return buildCssAndDocumentStylesEdits(html, assetTag, dedupeScoped, hoistStyles, true)
}

function buildCssAndDocumentStylesEdits(
  html: string,
  assetTag: string,
  dedupeScoped: boolean,
  hoistStyles?: InjectCssHoistOptions,
  requireHeadClose = false,
): HtmlEdit[] | null {
  const duplicateScoped = dedupeScoped && html.includes('data-stx-scoped')
    ? findDuplicateScopedStyleRanges(html)
    : []
  const hoistPlan = hoistStyles
    ? planHoistDocumentStyles(html, hoistStyles.deferFragments, duplicateScoped)
    : null

  const edits: HtmlEdit[] = duplicateScoped.map(range => ({ ...range, replacement: '' }))

  let existingMatch: RegExpExecArray | null = null
  if (html.includes('data-css=')) {
    GENERATED_STYLE_RE.lastIndex = 0
    existingMatch = GENERATED_STYLE_RE.exec(html)
  }
  if (existingMatch !== null) {
    const existingEdits: HtmlEdit[] = []
    let first = true
    let hasBodyGeneratedStyle = false
    while (existingMatch !== null) {
      if (hoistPlan !== null && existingMatch.index >= hoistPlan.headCloseStart)
        hasBodyGeneratedStyle = true
      existingEdits.push({
        start: existingMatch.index,
        end: existingMatch.index + existingMatch[0].length,
        replacement: first ? assetTag : '',
      })
      first = false
      existingMatch = GENERATED_STYLE_RE.exec(html)
    }
    if (hasBodyGeneratedStyle && hoistStyles)
      return null
    for (const edit of existingEdits)
      edits.push(edit)
    if (hoistPlan !== null) {
      edits.push({ start: hoistPlan.headCloseStart, end: hoistPlan.headCloseStart, replacement: `${hoistPlan.styles}\n` })
      for (const range of hoistPlan.ranges)
        edits.push({ start: range.start, end: range.end, replacement: '' })
    }
  }
  else {
    const headClose = hoistPlan ? hoistPlan.headCloseStart : headCloseIndex(html)
    if (headClose !== -1) {
      if (hoistPlan !== null) {
        edits.push({ start: headClose, end: headClose, replacement: `${assetTag}\n${hoistPlan.styles}\n` })
        for (const range of hoistPlan.ranges)
          edits.push({ start: range.start, end: range.end, replacement: '' })
      }
      else {
        edits.push({ start: headClose, end: headClose, replacement: `${assetTag}\n` })
      }
    }
    else {
      if (requireHeadClose)
        return null
      const bodyOpen = html.match(/<body([^>]*)>/)
      if (bodyOpen?.index !== undefined) {
        edits.push({
          start: bodyOpen.index,
          end: bodyOpen.index + bodyOpen[0].length,
          replacement: `${bodyOpen[0]}\n${assetTag}`,
        })
      }
      else {
        edits.push({ start: 0, end: 0, replacement: assetTag })
      }
    }
  }

  if (edits.length > 1) {
    edits.sort((a, b) => a.start - b.start || a.end - b.end)

    // A generated style carrying data-stx-scoped is malformed, but the old
    // sequential operations still had deterministic behaviour for it. Preserve
    // that edge case instead of applying overlapping edits.
    for (let i = 1; i < edits.length; i++) {
      if (edits[i].start < edits[i - 1].end)
        return null
    }
  }

  return edits
}

/**
 * Apply generated-CSS injection, repeated scoped-style removal, and body-style
 * hoisting in one forward rebuild. Component-dense pages need all three edits
 * on every render; doing them separately materialises the whole document
 * multiple times (#1945).
 */
function injectCssAndDocumentStyles(
  html: string,
  assetTag: string,
  dedupeScoped: boolean,
  hoistStyles?: InjectCssHoistOptions,
): string {
  const edits = buildCssAndDocumentStylesEdits(html, assetTag, dedupeScoped, hoistStyles)
  if (edits === null) {
    const base = dedupeScoped
      ? injectCssAndDocumentStyles(html, assetTag, true)
      : injectCssIntoHtml(html, assetTag)
    return hoistStyles ? hoistDocumentStyles(base, hoistStyles.deferFragments) : base
  }
  if (edits.length === 1) {
    const edit = edits[0]
    return html.slice(0, edit.start) + edit.replacement + html.slice(edit.end)
  }

  const chunks = new Array<string>(edits.length * 2 + 1)
  let cursor = 0
  let chunk = 0
  for (const edit of edits) {
    chunks[chunk++] = html.slice(cursor, edit.start)
    chunks[chunk++] = edit.replacement
    cursor = edit.end
  }
  chunks[chunk] = html.slice(cursor)
  return chunks.join('')
}

function injectCssIntoHtml(htmlContent: string, assetTag: string): string {
  if (htmlContent.includes('data-css=')) {
    let placed = false
    GENERATED_STYLE_RE.lastIndex = 0
    const replaced = htmlContent.replace(GENERATED_STYLE_RE, () => {
      if (placed)
        return ''
      placed = true
      return assetTag
    })
    if (placed)
      return replaced
  }

  if (htmlContent.includes('</head>'))
    return insertBeforeHeadClose(htmlContent, assetTag)

  if (htmlContent.includes('<body'))
    return htmlContent.replace(BODY_OPEN_RE, `<body$1>\n${assetTag}`)

  return assetTag + htmlContent
}
