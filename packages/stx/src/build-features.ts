/**
 * Static site feature analyzer for production tree-shaking of the STX browser
 * signals runtime and SPA router (stacksjs/stx#2210).
 *
 * Inspects rendered HTML documents, static fragments (`_stx-fragments/*.json`),
 * externalized setup/module bundles (`_stx/*.js`), referenced local scripts, and
 * resolved router configuration so production builds only ship the browser APIs
 * and directives the site actually uses.
 *
 * @module build-features
 */

import fs from 'node:fs'
import path from 'node:path'
import type { RouterScriptFeatures } from 'stx-router'
import { resolveConventionalAssetRoot } from './asset-roots'
import { getServeModuleBundle } from './caching'
import { tagAttributes } from './document-tags'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import type { SignalsRuntimeFeatures } from './signals'

const CONTEXT_NAMES = ['$computed', '$watch', 'watch', 'watchEffect', 'provide', 'inject'] as const
const TIMER_NAMES = [
  'useNativeDesktop', 'useDebounce', 'useDebounceFn', 'useDebouncedValue', 'refDebounced',
  'useThrottle', 'useThrottleFn', 'useInterval', 'useTimeout', 'useTimeoutFn',
  'useToggle', 'useCounter', 'useClickOutside', 'useFocus', 'nextTick', 'watchMultiple', 'useAsync',
] as const
const APPEARANCE_NAMES = [
  'useColorMode', 'useDark', 'useMediaQuery', 'useDocumentVisibility', 'useScrollLock',
  'usePreferredDark', 'usePreferredLight', 'usePreferredReducedMotion', 'usePreferredContrast',
] as const
const STORAGE_NAMES = ['useLocalStorage', 'useSessionStorage', 'usePreferences'] as const
const AUTHORING_NAMES = ['useId', 'useModel', 'useReactiveProp', 'useEventListener'] as const
const NAVIGATION_NAMES = [
  'navigate', 'refresh', 'invalidateRoute', 'goBack', 'goForward',
  'useRoute', 'useRouteParams', 'useRouteParam', 'setRouteParams', 'useSearchParams',
] as const

const HELPER_CALL_NAMES = [
  'fmt', 'formatDate', 'timeAgo', 'debounce', 'throttle', 'capitalize',
  'truncate', 'json', 'pluralize', 'clamp', 'currency', 'percent',
  'bytes', 'formatBytes', 'shortPath', 'duration', 'number',
] as const

const SCRIPT_EXTENSIONS = ['', '.js', '.mjs', '.ts', '.mts', '/index.js', '/index.ts']
const EXTERNAL_URL_RE = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i
const RUNTIME_OR_ROUTER_FILE_RE = /(?:^|\/)(?:runtime(?:-(?:data|overlays))?|router)(?:\.[a-f\d]+)?\.js$/i
const SERVE_MODULE_BUNDLE_RE = /^\/_stx\/modules\.([0-9a-f]{16})\.js$/i
const RELATIVE_IMPORT_RE = /\b(?:import|export)\s+(?:[^'"]*?\bfrom\s+)?['"](\.[^'"]+)['"]|\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g
const PIPE_OPERATOR_RE = /(?:^|[^|])\|(?![|=])/
const HTML_TEMPLATE_BLOCK_RE = /<template\b[^>]*>([\s\S]*?)<\/template>/gi

export interface AnalyzedSiteFeatures {
  signals: SignalsRuntimeFeatures
  router: RouterScriptFeatures
  /** False when dynamic `window.stx[...]` or unresolved local scripts forced conservative defaults. */
  confident: boolean
  /** Reasons conservative fallback triggered, when any. */
  fallbackReasons: string[]
}

export interface AnalyzeBuiltSiteOptions {
  /** Built output directory containing `.html`, `_stx/`, and `_stx-fragments/`. */
  outDir?: string
  /**
   * Whether to walk `.html`, `_stx/`, and `_stx-fragments/` inside `outDir` (default: true).
   * Set to `false` when analyzing a single page or fragment via `htmlContents` while still
   * resolving its referenced `/_stx/...` scripts against `outDir`.
   */
  scanOutDir?: boolean
  /** In-memory HTML documents to include alongside any files in `outDir`. */
  htmlContents?: readonly string[]
  /** Extra client script files or directories to scan. */
  scriptFiles?: readonly string[]
  /** Project root used to resolve root-relative scripts not yet copied into `outDir`. */
  projectRoot?: string
  /** Configured public asset directory (e.g. `public`). */
  publicDir?: string
  /** Resolved router configuration from `stx.config.ts` / build options. */
  routerConfig?: Record<string, unknown>
  /** Explicit dev-only runtime flags (defaults to stripped in production). */
  features?: {
    devtools?: boolean
    hydrationAudit?: boolean
    hmr?: boolean
  }
}

interface SiteCorpus {
  code: string[]
  expressions: string[]
  attrsLower: Set<string>
  hasTabNav: boolean
  hasFormControlOptIn: boolean
  hasEagerPrefetch: boolean
  hasPrefetchDataAttr: boolean
  hasStxLink: boolean
  hasDataStxXData: boolean
  hasTooltip: boolean
  hasLazyHydration: boolean
  hasManifest: boolean
  hasModelDirective: boolean
  hasForLoadingEmpty: boolean
  hasSlotScope: boolean
  hasIfTransition: boolean
  hasTransitionGroup: boolean
  hasSuspense: boolean
  hasRefDirective: boolean
  hasStyleDirective: boolean
  hasCssGroup: boolean
  inlineRouterConfigs: Array<Record<string, unknown>>
  externalScriptRefs: Set<string>
}

interface SearchRoots {
  outDir?: string
  publicDir?: string
  conventionalAssets?: string
  projectRoot?: string
}

function createCorpus(): SiteCorpus {
  return {
    code: [],
    expressions: [],
    attrsLower: new Set(),
    hasTabNav: false,
    hasFormControlOptIn: false,
    hasEagerPrefetch: false,
    hasPrefetchDataAttr: false,
    hasStxLink: false,
    hasDataStxXData: false,
    hasTooltip: false,
    hasLazyHydration: false,
    hasManifest: false,
    hasModelDirective: false,
    hasForLoadingEmpty: false,
    hasSlotScope: false,
    hasIfTransition: false,
    hasTransitionGroup: false,
    hasSuspense: false,
    hasRefDirective: false,
    hasStyleDirective: false,
    hasCssGroup: false,
    inlineRouterConfigs: [],
    externalScriptRefs: new Set(),
  }
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function isGeneratedFrameworkScript(attrs: string, body: string): boolean {
  if (/\bdata-stx-(?:runtime|router|color-mode-boot|appearance-bootstrap|theme-guard|route-params)\b/i.test(attrs))
    return true
  if (body.includes('window.__stx_early_mounts') && body.includes('hydrateSubtree'))
    return true
  if (body.includes('window.__stxRouter') && body.includes('window.stxRouter='))
    return true
  return false
}

const EXCL_API_PREFIX_RE = /^(?:use[A-Z]|stx|kept|cached|sharedRequest|defineStore|registerStoresClient|configureFetch|clearServerData|invalidateRoute|setRouteParams|watchEffect|watchMultiple|nextTick|toRaw|\$computed|\$watch)/

/**
 * Strip JS string literals (preserving `\${...}` interpolations) and comments so
 * documentation prose inside UI strings never falsely activates composables.
 */
export function stripJsStringsAndComments(code: string): string {
  let out = ''
  let i = 0
  const n = code.length
  while (i < n) {
    const ch = code[i]!
    if (ch === '/' && code[i + 1] === '/') {
      while (i < n && code[i] !== '\n') i++
      out += ' '
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++
      i += 2
      out += ' '
      continue
    }
    if (ch === '"' || ch === '\'') {
      const q = ch
      i++
      while (i < n && code[i] !== q) {
        if (code[i] === '\\') i++
        i++
      }
      i++
      out += ' '
      continue
    }
    if (ch === '`') {
      i++
      while (i < n && code[i] !== '`') {
        if (code[i] === '\\') { i += 2; continue }
        if (code[i] === '$' && code[i + 1] === '{') {
          i += 2
          let depth = 1
          let inner = ''
          while (i < n && depth > 0) {
            if (code[i] === '{') depth++
            else if (code[i] === '}' && --depth === 0) break
            inner += code[i++]
          }
          i++
          out += ` ${stripJsStringsAndComments(inner)} `
          continue
        }
        i++
      }
      i++
      out += ' '
      continue
    }
    out += ch
    i++
  }
  return out
}

/**
 * Remove auto-emitted `{ a, b, ... } = window.stx` destructuring headers so
 * unused global names in the boilerplate list don't defeat tree-shaking.
 * Aliased keys (`{ toast: notify }` or minified `{ useReactiveProp: B }`)
 * only remain marked if their local alias binding is referenced afterwards.
 */
export function stripDestructuredRuntimeHeaders(source: string): string {
  const aliasedEntries: Array<[orig: string, alias: string]> = []
  const cleaned = source.replace(
    /(?:\b(?:const|let|var)\s*)?\{([^{}]*)\}\s*=\s*(?:window\s*\.\s*)?stx(?:\s*\|\|\s*\{\s*\})?/g,
    (_whole, inner: string) => {
      for (const part of inner.split(',')) {
        const match = /^\s*([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)\s*$/.exec(part)
        if (match && match[1] !== match[2])
          aliasedEntries.push([match[1]!, match[2]!])
      }
      return ' '
    },
  )
  if (!aliasedEntries.length) return cleaned
  const usedOrig: string[] = []
  for (const [orig, alias] of aliasedEntries) {
    const escaped = alias.replace(/[$()*+.?[\\\]^{|}-]/g, '\\$&')
    if (new RegExp(`(?:^|[^\\w$.])${escaped}(?![\\w$])`).test(cleaned))
      usedOrig.push(orig)
  }
  return usedOrig.length ? `${cleaned}\n${usedOrig.join(' ')}` : cleaned
}

const dynamicAccessRegexCache = new Map<string, { bracketRe: RegExp, inspectRe: RegExp }>()
const ROUTER_CONFIG_KEY_RES: Array<[string, RegExp]> = [
  'screens', 'progress', 'viewTransitions', 'prefetch', 'prefetchVisible',
  'prefetchData', 'prefetchDataIdle', 'interceptForms', 'interceptAllLinks', 'keepOpening',
].map(key => [key, new RegExp(`["']?${key}["']?\\s*:\\s*(true|false)`, 'i')])

function detectDynamicAccess(code: string, targetPattern: string): boolean {
  let pair = dynamicAccessRegexCache.get(targetPattern)
  if (!pair) {
    pair = {
      bracketRe: new RegExp(`\\b${targetPattern}\\s*\\[\\s*(?!['"][^'"]+['"]\\s*\\])`),
      inspectRe: new RegExp(`(?:\\.\\.\\.|\\bObject\\.(?:keys|values|entries|getOwnPropertyNames)\\s*\\(\\s*)${targetPattern}\\b`),
    }
    dynamicAccessRegexCache.set(targetPattern, pair)
  }
  return pair.bracketRe.test(code) || pair.inspectRe.test(code)
}

function parseRouterConfigLiteral(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null
  }
  catch {
    const out: Record<string, unknown> = {}
    let found = false
    for (let i = 0; i < ROUTER_CONFIG_KEY_RES.length; i++) {
      const [key, re] = ROUTER_CONFIG_KEY_RES[i]!
      const m = re.exec(raw)
      if (m) {
        out[key] = m[1]!.toLowerCase() === 'true'
        found = true
      }
    }
    return found ? out : null
  }
}

function extractBalancedObjectAt(source: string, openBraceIdx: number): string | null {
  if (source.charCodeAt(openBraceIdx) !== 123) return null // '{'
  let depth = 0
  let inStr = 0
  const len = source.length
  for (let i = openBraceIdx; i < len; i++) {
    const ch = source.charCodeAt(i)
    if (inStr !== 0) {
      if (ch === 92) { i++; continue } // '\\'
      if (ch === inStr) inStr = 0
      continue
    }
    if (ch === 34 || ch === 39 || ch === 96) { inStr = ch; continue } // '"' | '\'' | '`'
    if (ch === 123) depth++ // '{'
    else if (ch === 125 && --depth === 0) return source.slice(openBraceIdx, i + 1) // '}'
  }
  return null
}

function scanCodeSnippet(rawCode: string, acc: SiteCorpus): void {
  const withoutStrings = stripJsStringsAndComments(rawCode)
  const cleaned = stripDestructuredRuntimeHeaders(withoutStrings)
  acc.code.push(cleaned)

  // Detect dynamic DOM router markers constructed in strings (`data-stx-nav`, etc.)
  if (/\bdata-stx-nav\b[\s\S]{0,16}\btab\b|\bdata-native-tab\b/.test(rawCode))
    acc.hasTabNav = true
  if (/\bdata-stx-prefetch\b[\s\S]{0,16}\beager\b/.test(rawCode))
    acc.hasEagerPrefetch = true
  if (/(?:^|[\s<])(?:@style|:style|x-style|x-bind:style)\s*=|\bbindStyle\b/.test(rawCode))
    acc.hasStyleDirective = true
  if (/\bdata-stx-form\b/.test(rawCode))
    acc.hasFormControlOptIn = true
  if (/\bstx-prefetch-data\b/.test(rawCode))
    acc.hasPrefetchDataAttr = true

  const assignRe = /\b(?:window\s*\.\s*(?:__stxRouterConfig|STX_ROUTER_OPTIONS))\s*=\s*\{/g
  let m: RegExpExecArray | null
  while ((m = assignRe.exec(rawCode)) !== null) {
    const objLiteral = extractBalancedObjectAt(rawCode, m.index + m[0].length - 1)
    if (!objLiteral) continue
    const cfg = parseRouterConfigLiteral(objLiteral)
    if (cfg)
      acc.inlineRouterConfigs.push(cfg)
  }
}

function scanHtmlIntoCorpus(html: string, acc: SiteCorpus): void {
  if (!html) return

  for (const tag of scanHtmlTags(html)) {
    if (tag.closing) continue
    const name = tag.name.toLowerCase()
    const rawAttrs = tag.attributes
    if (!rawAttrs.trim()) continue
    const attrs = tagAttributes(rawAttrs)

    for (const [attrKey, attrVal] of Object.entries(attrs)) {
      const lower = attrKey.toLowerCase()
      acc.attrsLower.add(lower)

      if (lower === 'x-data' || lower === 'data-stx-xdata')
        acc.hasDataStxXData = true
      else if (lower === 'x-tooltip')
        acc.hasTooltip = true
      else if (lower === 'stx-hydrate' || lower === 'data-stx-island' || (name === 'script' && lower === 'type' && attrVal === 'stx/island'))
        acc.hasLazyHydration = true
      else if (lower === 'data-stx-manifest')
        acc.hasManifest = true
      else if (lower === ':model' || lower === '@model' || lower === 'x-model' || lower.startsWith(':model.') || lower.startsWith('@model.') || lower.startsWith('x-model.'))
        acc.hasModelDirective = true
      else if (lower === ':style' || lower === '@style' || lower === 'x-style' || lower === 'x-bind:style')
        acc.hasStyleDirective = true
      else if (lower === '@loading' || lower === '@empty' || lower === '@for-loading' || lower === '@for-empty')
        acc.hasForLoadingEmpty = true
      else if (lower === 'data-stx-slot-scope')
        acc.hasSlotScope = true
      else if (lower === 'data-stx-if-transition')
        acc.hasIfTransition = true
      else if (lower === 'data-stx-transition-group')
        acc.hasTransitionGroup = true
      else if (lower === 'data-stx-suspense')
        acc.hasSuspense = true
      else if (lower === 'x-ref' || lower === ':ref' || lower === '@ref')
        acc.hasRefDirective = true
      else if (lower === 'data-stx-link')
        acc.hasStxLink = true
      else if (lower === 'data-native-tab' || (lower === 'data-stx-nav' && attrVal === 'tab'))
        acc.hasTabNav = true
      else if (lower === 'data-stx-form' || (name === 'form' && 'data-stx-link' in attrs))
        acc.hasFormControlOptIn = true
      else if (lower === 'data-stx-css-group' || (lower === 'data-css' && attrVal === 'group'))
        acc.hasCssGroup = true
      else if (lower === 'data-stx-prefetch' && attrVal === 'eager')
        acc.hasEagerPrefetch = true
      else if (lower === 'data-stx-prefetch' && attrVal === 'idle')
        acc.hasPrefetchDataAttr = true

      if (attrVal && (
        lower.startsWith(':')
        || lower.startsWith('@')
        || lower.startsWith('x-')
        || lower === '__stx_bindings'
        || lower.startsWith('data-stx-')
      )) {
        const decoded = decodeBasicEntities(attrVal)
        acc.expressions.push(decoded)
        if (lower === '__stx_bindings' && decoded.includes('"model"'))
          acc.hasModelDirective = true
        if (lower === '__stx_bindings' && decoded.includes('"style"'))
          acc.hasStyleDirective = true
      }

      if (name === 'script' && (lower === 'src' || lower === 'data-stx-src' || lower === 'data-stx-lazy-src' || lower === 'data-stx-island-modules') && attrVal && !RUNTIME_OR_ROUTER_FILE_RE.test(attrVal) && !('data-stx-runtime-ext' in attrs))
        acc.externalScriptRefs.add(attrVal)
      if (name === 'link' && lower === 'href' && attrVal && attrs.rel === 'modulepreload' && !RUNTIME_OR_ROUTER_FILE_RE.test(attrVal))
        acc.externalScriptRefs.add(attrVal)
    }

    if (name === 'meta' && attrs.name === 'stx-prefetch-data')
      acc.hasPrefetchDataAttr = true
    if (name === 'link' && attrs.rel === 'prefetch' && attrs.as === 'fetch')
      acc.hasPrefetchDataAttr = true
  }

  // Extract reactive expressions preserved inside `<template>` clones (`:for` / `:if`)
  HTML_TEMPLATE_BLOCK_RE.lastIndex = 0
  let tmplMatch: RegExpExecArray | null
  while ((tmplMatch = HTML_TEMPLATE_BLOCK_RE.exec(html)) !== null) {
    const inner = tmplMatch[1] || ''
    for (const exprMatch of inner.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
      if (exprMatch[1]) acc.expressions.push(decodeBasicEntities(exprMatch[1]))
    }
  }

  for (const script of scanHtmlScriptElements(html)) {
    const body = html.slice(script.bodyStart, script.bodyEnd)
    const attrs = script.attrs
    if (!body.trim()) continue
    if (isGeneratedFrameworkScript(attrs, body)) continue
    const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    const scriptType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase()
    if (scriptType === 'application/json' || scriptType === 'application/ld+json' || scriptType === 'importmap')
      continue
    scanCodeSnippet(body, acc)
  }
}

function listFilesByExt(dir: string | undefined, extensions: readonly string[]): string[] {
  if (!dir || !fs.existsSync(dir))
    return []
  const found: string[] = []
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory())
        walk(full)
      else if (entry.isFile() && extensions.some(ext => entry.name.endsWith(ext)))
        found.push(full)
    }
  }
  walk(dir)
  return found
}

function tryResolveWithExtensions(basePath: string): string | null {
  for (const ext of SCRIPT_EXTENSIONS) {
    const candidate = `${basePath}${ext}`
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile())
        return candidate
    }
    catch {}
  }
  return null
}

function findStemMatchInDir(dir: string | undefined, stem: string): string[] {
  if (!dir || !fs.existsSync(dir)) return []
  return listFilesByExt(dir, ['.js', '.mjs', '.ts', '.mts']).filter((file) => {
    const base = path.basename(file).replace(/\.(?:js|mjs|ts|mts)$/, '')
    return base === stem
  })
}

function resolveLocalScriptRef(ref: string, roots: SearchRoots): string[] {
  const cleanRef = ref.split(/[?#]/)[0] || ''
  if (!cleanRef || EXTERNAL_URL_RE.test(cleanRef) || cleanRef.startsWith('data:'))
    return []

  const rel = cleanRef.replace(/^\/+/, '')
  const directCandidates: string[] = []
  if (roots.outDir) directCandidates.push(path.join(roots.outDir, rel))
  if (roots.publicDir) directCandidates.push(path.join(roots.publicDir, rel))
  if (roots.projectRoot) directCandidates.push(path.join(roots.projectRoot, rel))
  if (roots.conventionalAssets && rel.startsWith('assets/'))
    directCandidates.push(path.join(roots.conventionalAssets, rel.slice('assets/'.length)))

  for (const candidate of directCandidates) {
    const hit = tryResolveWithExtensions(candidate)
    if (hit) return [hit]
  }

  // Match client entrypoints bundled after static build (`assets/<name>.js` <- `resources/assets/scripts/<name>.ts`)
  const stem = path.basename(cleanRef).replace(/\.(?:(?:stx-)?[a-f\d]{6,16}\.)?(?:js|mjs|ts|mts)$/, '')
  if (stem) {
    const stemHits = [
      ...findStemMatchInDir(roots.conventionalAssets, stem),
      ...findStemMatchInDir(roots.publicDir, stem),
    ]
    if (stemHits.length) return stemHits
  }

  return []
}

function scanScriptFileTree(filePath: string, acc: SiteCorpus, scanned: Set<string>): void {
  const resolved = path.resolve(filePath)
  if (scanned.has(resolved) || !fs.existsSync(resolved))
    return
  scanned.add(resolved)

  let contents = ''
  try {
    if (!fs.statSync(resolved).isFile()) return
    contents = fs.readFileSync(resolved, 'utf8')
  }
  catch {
    return
  }

  if (!contents.trim() || RUNTIME_OR_ROUTER_FILE_RE.test(resolved))
    return

  scanCodeSnippet(contents, acc)

  const dir = path.dirname(resolved)
  RELATIVE_IMPORT_RE.lastIndex = 0
  let imp: RegExpExecArray | null
  while ((imp = RELATIVE_IMPORT_RE.exec(contents)) !== null) {
    const target = imp[1] || imp[2]
    if (!target) continue
    const nested = tryResolveWithExtensions(path.resolve(dir, target))
    if (nested) scanScriptFileTree(nested, acc, scanned)
  }
}

function isObjectPropertyKeyAt(text: string, identStart: number, identEnd: number): boolean {
  let prev = identStart - 1
  while (prev >= 0 && (text[prev] === ' ' || text[prev] === '\t' || text[prev] === '\n' || text[prev] === '\r'))
    prev--
  if (prev >= 0 && text[prev] !== '{' && text[prev] !== ',')
    return false
  let next = identEnd
  while (next < text.length && (text[next] === ' ' || text[next] === '\t' || text[next] === '\n' || text[next] === '\r'))
    next++
  return text[next] === ':' && text[next + 1] !== ':'
}

const apiIdentifierRegexCache = new Map<string, RegExp>()

function hasApiIdentifier(text: string, identifier: string): boolean {
  if (!text.includes(identifier))
    return false
  let re = apiIdentifierRegexCache.get(identifier)
  if (!re) {
    const escaped = identifier.replace(/[$()*+.?[\\\]^{|}-]/g, '\\$&')
    // Ambiguous names (`navigate`, `refresh`, `watch`, `toast`, etc.) must not
    // match unrelated object method calls like `query.refresh()` or `menu.navigate()`.
    re = EXCL_API_PREFIX_RE.test(identifier)
      ? new RegExp(`(?:^|[^\\w$])(${escaped})(?![\\w$])`, 'g')
      : new RegExp(`(?:^|[^\\w$.]|\\b(?:window\\s*\\.\\s*)?stx\\s*\\.\\s*)(${escaped})(?![\\w$])`, 'g')
    apiIdentifierRegexCache.set(identifier, re)
  }
  re.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const capture = match[1]!
    const identStart = match.index + match[0].length - capture.length
    const identEnd = identStart + capture.length
    if (!isObjectPropertyKeyAt(text, identStart, identEnd))
      return true
  }
  return false
}

function filterPresentNames<T extends readonly string[]>(names: T, text: string): string[] {
  return names.filter(name => hasApiIdentifier(text, name))
}

function hasAnyIdentifier(text: string, names: readonly string[]): boolean {
  return names.some(name => hasApiIdentifier(text, name))
}

/**
 * Analyze an emitted static site (HTML pages, fragments, `_stx/*.js`, and
 * referenced client scripts) to compute minimal, safe tree-shaking flags for
 * `generateSignalsRuntime` and `getRouterScript`.
 */
export function analyzeBuiltSiteFeatures(options: AnalyzeBuiltSiteOptions): AnalyzedSiteFeatures {
  const acc = createCorpus()
  const fallbackReasons: string[] = []
  const conventionalAssets = options.projectRoot
    ? resolveConventionalAssetRoot(options.projectRoot)
    : resolveConventionalAssetRoot()
  const roots: SearchRoots = {
    outDir: options.outDir,
    publicDir: options.publicDir
      ? (options.projectRoot && !path.isAbsolute(options.publicDir) ? path.join(options.projectRoot, options.publicDir) : options.publicDir)
      : (options.projectRoot ? path.join(options.projectRoot, 'public') : undefined),
    conventionalAssets: conventionalAssets ?? undefined,
    projectRoot: options.projectRoot,
  }

  if (options.htmlContents) {
    for (const html of options.htmlContents)
      scanHtmlIntoCorpus(html, acc)
  }

  const scannedScripts = new Set<string>()
  if (options.outDir && options.scanOutDir !== false && fs.existsSync(options.outDir)) {
    for (const htmlFile of listFilesByExt(options.outDir, ['.html']))
      scanHtmlIntoCorpus(fs.readFileSync(htmlFile, 'utf8'), acc)

    const fragDir = path.join(options.outDir, '_stx-fragments')
    for (const fragFile of listFilesByExt(fragDir, ['.json'])) {
      try {
        const data = JSON.parse(fs.readFileSync(fragFile, 'utf8')) as { html?: unknown }
        if (typeof data?.html === 'string')
          scanHtmlIntoCorpus(data.html, acc)
      }
      catch {}
    }

    const stxDir = path.join(options.outDir, '_stx')
    for (const jsFile of listFilesByExt(stxDir, ['.js', '.mjs'])) {
      if (RUNTIME_OR_ROUTER_FILE_RE.test(jsFile))
        continue
      scanScriptFileTree(jsFile, acc, scannedScripts)
    }
  }

  for (const extra of options.scriptFiles ?? [])
    scanScriptFileTree(extra, acc, scannedScripts)

  for (const ref of acc.externalScriptRefs) {
    const cleanRef = ref.split(/[?#]/)[0] || ''
    if (!cleanRef || EXTERNAL_URL_RE.test(cleanRef) || cleanRef.startsWith('data:'))
      continue
    const resolvedFiles = resolveLocalScriptRef(ref, roots)
    if (!resolvedFiles.length) {
      const serveBundle = SERVE_MODULE_BUNDLE_RE.exec(cleanRef)
      const servedCode = serveBundle ? getServeModuleBundle(serveBundle[1]!) : undefined
      if (servedCode !== undefined) {
        scanCodeSnippet(servedCode, acc)
        continue
      }
      if (!fallbackReasons.includes(`unresolved-script:${ref}`))
        fallbackReasons.push(`unresolved-script:${ref}`)
      continue
    }
    for (const file of resolvedFiles)
      scanScriptFileTree(file, acc, scannedScripts)
  }

  const jsCode = acc.code.join('\n')
  const exprText = acc.expressions.join('\n')
  const combinedExec = `${jsCode}\n${exprText}`

  if (detectDynamicAccess(jsCode, '(?:window\\s*\\.\\s*)?stx'))
    fallbackReasons.push('dynamic-stx-lookup')
  if (detectDynamicAccess(jsCode, '(?:window\\s*\\.\\s*)?(?:__stxRouter|stxRouter)'))
    fallbackReasons.push('dynamic-router-lookup')

  const baseDevFlags = {
    devtools: options.features?.devtools ?? false,
    hydrationAudit: options.features?.hydrationAudit ?? false,
    hmr: options.features?.hmr ?? false,
  }

  if (fallbackReasons.length > 0) {
    return {
      signals: { ...baseDevFlags },
      router: {},
      confident: false,
      fallbackReasons,
    }
  }

  const hasPipes = PIPE_OPERATOR_RE.test(exprText) || hasApiIdentifier(jsCode, 'applyPipe')
  const hasHelperCall = HELPER_CALL_NAMES.some((name) => {
    const escaped = name.replace(/[$()*+.?[\\\]^{|}-]/g, '\\$&')
    return new RegExp(`(?:^|[^\\w$.])${escaped}\\s*\\(`).test(combinedExec)
      || new RegExp(`\\bhelpers\\s*\\.\\s*${escaped}\\b`).test(combinedExec)
  }) || /\bstx\.helpers\b|\bglobalHelpers\b/.test(combinedExec)

  const hasAlert = /\bstxAlert\b|(?:window\.)?stx\s*\.\s*alert\b/.test(combinedExec)
  const hasConfirm = /\bstxConfirm\b|(?:window\.)?stx\s*\.\s*confirm\b/.test(combinedExec)
  const hasToast = /\buseToast\b|\bstxToast\b|(?:window\.)?stx\s*\.\s*toast\b|\btoast\s*\.\s*(?:success|error|warning|info|custom|dismiss|clear|loading|promise)\b/.test(combinedExec)
    || acc.attrsLower.has('data-stx-toast')
  const hasDrawer = /(?:window\.)?stx\s*\.\s*drawer\b|\bdrawer\s*\.\s*(?:open|close|toggle)\b/.test(combinedExec)
    || acc.attrsLower.has('data-stx-drawer')
  const hasModal = /(?:window\.)?stx\s*\.\s*modal\b|\bmodal\s*\.\s*(?:open|close|toggle|isOpen|hide|show|closeAll)\b/.test(combinedExec)
    || acc.attrsLower.has('data-stx-modal')
  const hasOverlaysStack = /(?:window\.)?stx\s*\.\s*overlays\b|(?:^|[^\w$.])overlays\b/.test(combinedExec)
    || acc.attrsLower.has('data-stx-overlay')
    || hasModal

  const hasStores = hasAnyIdentifier(combinedExec, ['defineStore', 'useStore', 'registerStoresClient'])
    || /(?:window\.)?stx\s*\.\s*stores\b|\b__stx_stores\b/.test(combinedExec)
    || acc.attrsLower.has('data-stx-store')

  const hasQuery = hasAnyIdentifier(combinedExec, ['useQuery', 'useMutation'])
  const hasFetch = hasAnyIdentifier(combinedExec, ['useFetch', 'useAsyncData', 'clearServerData'])
  const hasStream = hasAnyIdentifier(combinedExec, ['useStream', 'useEventSource'])
  const hasFetchTransport = hasQuery || hasFetch || hasStream || hasApiIdentifier(combinedExec, 'configureFetch')

  const contextMatches = filterPresentNames(CONTEXT_NAMES, combinedExec)
  const timerMatches = filterPresentNames(TIMER_NAMES, combinedExec)
  const appearanceMatches = filterPresentNames(APPEARANCE_NAMES, combinedExec)
  const storageMatches = filterPresentNames(STORAGE_NAMES, combinedExec)
  const authoringMatches = filterPresentNames(AUTHORING_NAMES, combinedExec)
  const navMatches = filterPresentNames(NAVIGATION_NAMES, combinedExec)

  const hasModelComposable = authoringMatches.includes('useModel') || authoringMatches.includes('useReactiveProp')

  const signals: SignalsRuntimeFeatures = {
    ...baseDevFlags,
    query: hasQuery,
    fetch: hasFetch,
    fetchTransport: hasFetchTransport,
    stream: hasStream,
    broadcast: hasApiIdentifier(combinedExec, 'useBroadcastStream'),
    websocket: hasApiIdentifier(combinedExec, 'useWebSocket'),
    optimistic: hasApiIdentifier(combinedExec, 'useOptimistic'),
    stores: hasStores,
    toast: hasToast,
    overlays: (hasOverlaysStack || hasModal) ? { stack: hasOverlaysStack, modal: hasModal } : false,
    dialog: (hasAlert || hasConfirm) ? { alert: hasAlert, confirm: hasConfirm } : false,
    drawer: hasDrawer,
    tooltip: acc.hasTooltip,
    suspense: acc.hasSuspense || hasApiIdentifier(combinedExec, 'suspense') || /\bsuspense\s*:/.test(jsCode),
    transitionGroup: acc.hasTransitionGroup || hasApiIdentifier(combinedExec, 'transitionGroup'),
    lazyHydration: acc.hasLazyHydration,
    manifest: acc.hasManifest || hasAnyIdentifier(combinedExec, ['hydrateHost', '__stxManifest']),
    reactive: hasAnyIdentifier(combinedExec, ['reactive', 'toRaw']),
    ref: acc.hasRefDirective || hasApiIdentifier(combinedExec, 'useRef'),
    model: { directive: acc.hasModelDirective, composable: hasModelComposable },
    styleBinding: acc.hasStyleDirective,
    pipes: hasPipes,
    helpers: hasPipes || hasHelperCall,
    context: contextMatches.length ? contextMatches : false,
    timers: timerMatches.length ? timerMatches : false,
    appearance: appearanceMatches.length ? appearanceMatches : false,
    storage: storageMatches.length ? storageMatches : false,
    cookie: hasStores || hasApiIdentifier(combinedExec, 'useCookie'),
    head: {
      head: hasApiIdentifier(combinedExec, 'useHead'),
      seoMeta: hasApiIdentifier(combinedExec, 'useSeoMeta'),
    },
    authoring: authoringMatches.length ? authoringMatches : false,
    navigation: navMatches.length ? navMatches : false,
    xdata: acc.hasDataStxXData,
    kept: hasAnyIdentifier(combinedExec, ['keptState', 'forgetKeptState', 'flushKeptState']),
    cachedQuery: hasAnyIdentifier(combinedExec, ['cachedQuery', 'sharedRequest', 'setKeptScope']),
    outbox: hasAnyIdentifier(combinedExec, ['useOutbox', 'useOptimistic', 'outbox']) || /\b__stx_outboxes\b|['"]stx:outbox['"]/.test(jsCode),
    forExtras: { loadingEmpty: acc.hasForLoadingEmpty, slotScope: acc.hasSlotScope },
    ifTransition: acc.hasIfTransition,
  }

  // Merge router configuration across stx.config.ts and inline script configs
  const mergedRouterCfgs = [...acc.inlineRouterConfigs, ...(options.routerConfig ? [options.routerConfig] : [])]
  const anyConfigTrue = (key: string): boolean => mergedRouterCfgs.some(c => c[key] === true)
  const anyConfigFalse = (key: string): boolean => mergedRouterCfgs.some(c => c[key] === false)

  const router: RouterScriptFeatures = {
    screens: acc.hasTabNav
      || anyConfigTrue('screens')
      || /\bselectTab\s*\(|\bstxRouter\s*\.\s*(?:selectTab|screens)\b/.test(jsCode),
    prefetchData: acc.hasPrefetchDataAttr
      || anyConfigTrue('prefetchDataIdle')
      || /\b__stxPrefetchData\b|\bprefetchData\b|\bwarmRoute\b|\binvalidateData\b/.test(jsCode),
    keepPages: acc.hasEagerPrefetch,
    interceptForms: acc.hasFormControlOptIn || anyConfigTrue('interceptForms'),
    cssGroup: acc.hasCssGroup,
    prefetchVisible: !(anyConfigFalse('prefetchVisible') || anyConfigFalse('prefetch')),
    progress: !(anyConfigFalse('progress') && !anyConfigTrue('progress')),
    viewTransitions: !(anyConfigFalse('viewTransitions') && !anyConfigTrue('viewTransitions')),
  }

  return {
    signals,
    router,
    confident: true,
    fallbackReasons: [],
  }
}

/** Derive explicit static router feature hints from `stx.config.ts` router options. */
export function routerFeaturesFromConfig(routerConfig?: Record<string, unknown>): RouterScriptFeatures | undefined {
  if (!routerConfig) return undefined
  const features: RouterScriptFeatures = {}
  let changed = false
  if (routerConfig.screens === false || routerConfig.screens === 'false') { features.screens = false; changed = true }
  if (routerConfig.prefetchData === false) { features.prefetchData = false; changed = true }
  if (routerConfig.interceptForms === false) { features.interceptForms = false; changed = true }
  if (routerConfig.prefetchVisible === false || routerConfig.prefetch === false) { features.prefetchVisible = false; changed = true }
  if (routerConfig.progress === false) { features.progress = false; changed = true }
  if (routerConfig.viewTransitions === false) { features.viewTransitions = false; changed = true }
  return changed ? features : undefined
}
