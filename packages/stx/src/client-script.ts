/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Client Script Processor
 *
 * Transforms <script client> blocks in SFC (.stx) components:
 * 1. Auto-imports from 'stx' and '@stacksjs/browser' (no import statements needed)
 * 2. Resolves `import { store } from '@stores'` to runtime store access
 * 3. Transpiles TypeScript to JavaScript (strips type annotations, interfaces, import type)
 * 4. Injects event binding code (from @click, @input, etc.) into the script scope
 * 5. Auto-wraps in a scoped IIFE for isolation
 *
 * This enables clean component authoring:
 * ```stx
 * <template>
 *   <button @click="handleClick()">Count: {{ count() }}</button>
 * </template>
 *
 * <script>
 * // No imports needed! state, onMount, Trail, etc. are auto-imported
 * const count = state(0)
 *
 * onMount(async () => {
 *   const trails = await Trail.all()
 *   console.log(trails)
 * })
 *
 * function handleClick() {
 *   count.set(count() + 1)
 * }
 * </script>
 * ```
 *
 * @module client-script
 */

import path from 'node:path'
import fs from 'node:fs'
import { clientPayloadReference, type ClientPayload } from './client-payload'
import { minifyClassicScript } from './env'
import type { ParsedEvent, EventModifiers } from './events'
import { asInvocableStatement, listensPassively } from './events'
import { transformStoreImports } from './store-imports'
import { clientDeclaredIdentifiers } from './client-declarations'
import { scopeObject } from './client-scope-bindings'
import { parameterAnalysis, unboundNames } from './client-parameter-bindings'
import { findInterpolationEnd } from './strip-literals'
// Re-exported from its old home. It moved to `strip-literals.ts` so the
// editor-facing extractor could share it without pulling the bundler in behind
// it, and the runtime bridge and `stx typecheck` MUST agree on what counts as a
// reference (#1868 ask 4). Anything importing it from here keeps working.
export { findInterpolationEnd, stripCommentsAndLiterals } from './strip-literals'
import { shouldTranspileTypeScript, transpileTypeScript } from './utils'
import { importOnce } from './lazy-module'
import { STX_RUNTIME_GLOBALS, usesReactiveRuntime } from './runtime-globals'
import { escapeScriptBody } from './script-emit'
import { namesFormat, persistedMemo } from './persisted-memo'
import { contentKey, renderMemo } from './render-memo'

// =============================================================================
// Vendor CSS Side-Effect Imports
// =============================================================================

// Matches side-effect imports targeting `.css` files. Trailing `;` and any
// `?query`/`#hash` suffix are tolerated so callers can disambiguate variants
// the same way they would with a bundler (`?inline`, `?raw`, etc. — the
// suffix doesn't change resolution, just round-trips into the emitted
// `data-stx-vendor` attribute for traceability). The space after `import` is
// optional: Bun's TypeScript transpiler, which runs on a `lang="ts"` or
// signal script before this, prints `import"./map.css";`.
const CSS_SIDE_EFFECT_IMPORT_REGEX = /^[ \t]*import\s*['"]([^'"]+?\.css)(\?[^'"]*)?['"]\s*;?\s*$/gm

export interface VendorCssImport {
  /** The original specifier as written in the import — kept verbatim for the data attribute. */
  source: string
  /** The resolved absolute filesystem path — used for dedupe and reads. */
  resolvedPath: string
  /** The CSS file contents at build time. */
  contents: string
}

/**
 * Split a bare specifier into `{ pkg, subpath }`. Handles scoped names
 * (`@scope/name/...`) and the no-subpath case (`pkg` alone).
 *
 * Returns null for relative/absolute paths — those don't need package
 * resolution and the caller handles them directly.
 */
function splitBareSpecifier(spec: string): { pkg: string, subpath: string } | null {
  if (spec.startsWith('.') || spec.startsWith('/'))
    return null
  if (spec.startsWith('@')) {
    const m = spec.match(/^(@[^/]+\/[^/]+)(\/.*)?$/)
    if (!m) return null
    return { pkg: m[1], subpath: m[2] || '' }
  }
  const m = spec.match(/^([^/]+)(\/.*)?$/)
  if (!m) return null
  return { pkg: m[1], subpath: m[2] || '' }
}

/**
 * Walk up from `fromDir` looking for `node_modules/<pkg>/package.json`.
 * Returns the package directory (the parent of `package.json`) or null.
 *
 * Stops at `/` and at filesystem roots that change device (cheap guard
 * against an infinite loop on weird mount setups).
 */
function findPackageDir(pkg: string, fromDir: string): string | null {
  let dir = fromDir
  while (true) {
    const candidate = path.join(dir, 'node_modules', pkg, 'package.json')
    if (fs.existsSync(candidate))
      return path.dirname(candidate)
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * Match a request against a package.json `exports` map and return the
 * relative target path, or null if nothing matched.
 *
 * Supports the subset Bun.resolveSync misses for CSS-style entries:
 *  - exact-string keys (`./css/medium-editor.css`)
 *  - single-star wildcards (`./css/*` → `./dist/css/*`)
 *  - conditional objects (picks the `import` / `default` condition; the
 *    `types` and `node` conditions are intentionally ignored here since
 *    this resolver is only called for CSS at build time).
 *
 * Doesn't try to be a complete Node ESM resolver — it covers the patterns
 * UI library authors actually ship for stylesheet entry points.
 */
function resolveExportsSubpath(exports: any, request: string): string | null {
  if (!exports || typeof exports !== 'object')
    return null

  const pickTarget = (target: any): string | null => {
    if (typeof target === 'string')
      return target
    if (target && typeof target === 'object') {
      if (typeof target.import === 'string') return target.import
      if (typeof target.default === 'string') return target.default
      if (typeof target.import === 'object') return pickTarget(target.import)
      if (typeof target.default === 'object') return pickTarget(target.default)
    }
    return null
  }

  // 1. Exact-string match
  if (Object.prototype.hasOwnProperty.call(exports, request)) {
    return pickTarget((exports as any)[request])
  }

  // 2. Wildcard match — longest pattern wins (Node's algorithm)
  let bestMatch: { pattern: string, prefix: string, suffix: string } | null = null
  for (const pattern of Object.keys(exports)) {
    const starIdx = pattern.indexOf('*')
    if (starIdx === -1) continue
    const prefix = pattern.slice(0, starIdx)
    const suffix = pattern.slice(starIdx + 1)
    if (!request.startsWith(prefix) || !request.endsWith(suffix)) continue
    if (request.length < prefix.length + suffix.length) continue
    if (!bestMatch || prefix.length > bestMatch.prefix.length)
      bestMatch = { pattern, prefix, suffix }
  }
  if (bestMatch) {
    const matchedInner = request.slice(bestMatch.prefix.length, request.length - bestMatch.suffix.length)
    const target = pickTarget((exports as any)[bestMatch.pattern])
    if (target) return target.replace('*', matchedInner)
  }

  return null
}

/**
 * Manual resolution for a bare specifier when `Bun.resolveSync` declines —
 * the typical case being package.json `exports` wildcard patterns like
 * `"./css/*": "./dist/css/*"`, which Bun's sync resolver doesn't always
 * expand at the time of writing. Reads the package's own `package.json`,
 * runs the exports request against it, and returns an absolute path.
 */
const pkgExportsCache = new Map<string, unknown>()

function resolveByPackageExports(spec: string, fromDir: string): string | null {
  const split = splitBareSpecifier(spec)
  if (!split || !split.subpath) return null

  const pkgDir = findPackageDir(split.pkg, fromDir)
  if (!pkgDir) return null

  let exportsField: unknown
  if (pkgExportsCache.has(pkgDir)) {
    exportsField = pkgExportsCache.get(pkgDir)
  }
  else {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
      exportsField = manifest.exports ?? null
    }
    catch {
      exportsField = null
    }
    if (pkgExportsCache.size >= 256) {
      const oldest = pkgExportsCache.keys().next().value
      if (oldest !== undefined) pkgExportsCache.delete(oldest)
    }
    pkgExportsCache.set(pkgDir, exportsField)
  }

  if (!exportsField) return null

  // Request is `./<subpath>` against the exports map
  const request = `.${split.subpath}`
  const target = resolveExportsSubpath(exportsField, request)
  if (!target) return null

  const abs = path.resolve(pkgDir, target)
  return fs.existsSync(abs) ? abs : null
}

/**
 * Strip side-effect `.css` imports from a `<script client>` body and read
 * their contents off disk.
 *
 * Bun.build doesn't know what to do with `import 'foo.css'` in a JS entry —
 * it either errors or returns the original code unchanged, which leaks the
 * unresolved import into the browser payload. So we intercept those imports
 * before bundling, resolve them ourselves (bare specifiers via Bun's resolver,
 * relative paths against the template's directory), and surface the file
 * contents to the caller so they can be emitted as `<style>` tags wrapped in
 * `@layer vendor { … }`.
 *
 * Missing or unresolvable files emit a single warn-level log and are left
 * out of the result; the original import is still stripped so the bundler
 * never sees it. The trade-off is a silent style miss vs. a broken JS bundle —
 * the former is recoverable, the latter takes the whole component down.
 *
 * Dedupe is by absolute resolved path, so two components importing the same
 * `medium-editor.css` only emit one `<style>` block per `processClientScript`
 * call. Cross-component dedupe still relies on the caller's HTML response
 * (CSS rules collapse harmlessly at the browser level either way).
 */
export function extractAndStripCssImports(
  code: string,
  options: { filePath?: string, projectRoot?: string },
): { code: string, styles: VendorCssImport[], unresolved: string[] } {
  const templateDir = options.filePath ? path.dirname(options.filePath) : (options.projectRoot || process.cwd())
  const projectRoot = options.projectRoot || process.cwd()
  const seen = new Set<string>()
  const styles: VendorCssImport[] = []
  /*
   * Specifiers that produced no stylesheet, so a caller can decline to REMEMBER
   * this result (stacksjs/stx#1945).
   *
   * A failure here is invisible in the return value — the import is stripped
   * either way and `styles` simply has one fewer entry — which is fine for a
   * caller that recomputes every time and fatal for one that caches. The file
   * that could not be resolved is not on disk to be stat'ed, so it cannot be
   * recorded as a dependency either: the artifact would be remembered with
   * nothing to invalidate it, and creating the missing file (or installing the
   * package) would never take effect.
   */
  const unresolved: string[] = []

  const stripped = code.replace(CSS_SIDE_EFFECT_IMPORT_REGEX, (_match, spec: string) => {
    let resolvedPath: string
    try {
      if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
        resolvedPath = spec.startsWith('/') ? spec : path.resolve(templateDir, spec)
        if (!fs.existsSync(resolvedPath))
          throw new Error(`file not found: ${resolvedPath}`)
      }
      else {
        // A package is looked up from the importing file outward, as Node
        // and the bundler do, then from the project root: a component in a
        // package or a nested app resolves against its own node_modules.
        let resolved: string | null = null
        for (const from of templateDir === projectRoot ? [projectRoot] : [templateDir, projectRoot]) {
          // Try Bun's resolver first — it covers the simple cases (main entry,
          // explicit subpath in `exports`) and respects the install layout.
          try {
            resolved = Bun.resolveSync(spec, from)
          }
          catch {
            // Bun.resolveSync currently misses wildcard `exports` patterns like
            // `"./css/*": "./dist/css/*"` — common in libraries that ship
            // multiple stylesheets. Fall back to a manual exports-aware walk
            // so consumers can use the documented public CSS entry points
            // without inlining the package's internal `dist/` path.
            resolved = resolveByPackageExports(spec, from)
          }
          if (resolved)
            break
        }
        if (!resolved)
          throw new Error(`could not resolve ${spec} (Bun.resolveSync + exports fallback both failed)`)
        resolvedPath = resolved
      }
    }
    catch (err: any) {
      console.warn(`[stx:vendor-css] could not resolve ${JSON.stringify(spec)} (from ${options.filePath || '<unknown>'}): ${err?.message || err}`)
      unresolved.push(spec)
      return ''
    }

    if (seen.has(resolvedPath))
      return ''
    seen.add(resolvedPath)

    try {
      const contents = fs.readFileSync(resolvedPath, 'utf8')
      styles.push({ source: spec, resolvedPath, contents })
    }
    catch (err: any) {
      console.warn(`[stx:vendor-css] could not read ${resolvedPath}: ${err?.message || err}`)
      unresolved.push(spec)
    }
    return ''
  })

  return { code: stripped, styles, unresolved }
}

/**
 * Escape a string for safe use inside an HTML double-quoted attribute value.
 * Kept narrow on purpose — the only callers feed it filesystem paths and
 * package specifiers, never user-controlled data.
 */
function escapeAttr(value: string): string {
  const len = value.length
  let out = ''
  let last = 0
  for (let i = 0; i < len; i++) {
    const ch = value.charCodeAt(i)
    let esc: string
    if (ch === 38) esc = '&amp;'
    else if (ch === 34) esc = '&quot;'
    else if (ch === 60) esc = '&lt;'
    else if (ch === 62) esc = '&gt;'
    else continue
    if (i > last) out += value.slice(last, i)
    out += esc
    last = i + 1
  }
  if (last === 0) return value
  return last < len ? out + value.slice(last) : out
}

/**
 * Render collected vendor CSS as one `<style>` tag per resolved source,
 * each wrapped in `@layer vendor { … }` so the styles can never out-specificity
 * utility classes (assuming the consuming app declares the layer order in
 * its global stylesheet, e.g. `@layer vendor, components, utilities;`).
 *
 * Wrapping in a layer at emit time means consumers get correct ordering even
 * if they forget to declare the layer order — anonymous layers still rank
 * below un-layered rules, so vendor styles default to lowest precedence.
 */
export function renderVendorStyleTags(styles: VendorCssImport[]): string {
  if (styles.length === 0)
    return ''
  return `${styles.map((s) => {
    return `<style data-stx-vendor="${escapeAttr(s.source)}" data-stx-layer="vendor">
@layer vendor {
${s.contents}
}
</style>`
  }).join('\n')}\n`
}

/**
 * Render transitive CSS artifacts emitted by Bun.build during client-script
 * or module-registry bundling as deduplicated `<style data-stx-vendor>` tags.
 */
export function renderBundledCssTags(cssBlocks: readonly string[], source = 'bundled'): string {
  if (cssBlocks.length === 0)
    return ''
  const seen = new Set<string>()
  const styles: VendorCssImport[] = []
  for (const block of cssBlocks) {
    const trimmed = block.trim()
    if (!trimmed || seen.has(trimmed))
      continue
    seen.add(trimmed)
    const hash = Bun.hash(trimmed).toString(16).slice(0, 8)
    styles.push({
      source: `${source}:${hash}`,
      resolvedPath: '',
      contents: trimmed,
    })
  }
  return renderVendorStyleTags(styles)
}

// =============================================================================
// Auto-Import Configuration
// =============================================================================

/**
 * Exports from 'stx' auto-imported into classic `<script>` / `<script client>`
 * blocks.
 *
 * Derived from {@link STX_RUNTIME_GLOBALS} rather than hand-maintained (#1804).
 * This was a separate 82-name literal, and it had drifted: 16 of those names
 * were not on `window.stx` at all. Because the generated prologue destructures
 * (`var { … } = window.stx`), a missing name is not an error — it binds
 * `undefined`, and the author sees "undefined is not a function" at the call
 * site with nothing naming the identifier or saying why. `provide` worked and
 * `inject` did not; `onMounted` worked and `onUpdated` did not.
 *
 * Five of the 16 (`isDerived`, `inject`, `useSlots`, `watchMultiple`,
 * `onBeforeMount`) are now implemented in the runtime and live in the shared
 * list. The remaining 11 are server- or compile-time only — `h` and `Fragment`
 * belong to the JSX runtime, `useMeta`/`getCurrentInstance`/`useAttrs`/
 * `onErrorCaptured`/`onBeforeUpdate`/`onUpdated`/`createStore`/`createSelector`
 * are module exports with no client counterpart, and `action` has no
 * implementation anywhere — so they are no longer offered. A `ReferenceError`
 * naming the identifier beats a silent `undefined`.
 */
export const STX_AUTO_IMPORTS: readonly string[] = STX_RUNTIME_GLOBALS


/**
 * Core exports from '@stacksjs/browser' that are auto-imported.
 * App-specific models are detected dynamically (PascalCase identifiers
 * used with query methods like .all(), .find(), .where(), etc.)
 */
export { BROWSER_CORE_IMPORTS } from './browser-core-imports'
import { BROWSER_CORE_IMPORTS } from './browser-core-imports'

export interface BrowserCoreAutoImportResult {
  code: string
  imports: string[]
  models: string[]
}

/**
 * Turn bare core browser helper usage into a real module import before the
 * client bundler runs.
 *
 * Inline signal scripts execute synchronously while the document is parsed.
 * Loading `window.StacksBrowser` from a later module script is therefore too
 * late. A real import lets Bun inline and tree-shake the selected browser
 * helpers together with the component, exactly like an explicit user import.
 */
/**
 * Remembered by the script's text, like transformAutoImports: a pure function
 * of the code, and every scoped partial and component on a page runs through
 * it on every render (~16ms a request on hq.training's coach calendar, most of
 * it blanking literals out of the same scripts again).
 */
// Bounded by bytes too: the scripts can be bundles of several MB each.
const browserCoreImportsByCode = renderMemo<BrowserCoreAutoImportResult>(256, {
  maxBytes: 64 * 1024 * 1024,
  sizeOf: value => value.code.length * 2,
})

export function injectBrowserCoreAutoImports(code: string): BrowserCoreAutoImportResult {
  const key = contentKey(code)
  let result = browserCoreImportsByCode.get(key)
  if (!result) {
    result = injectBrowserCoreAutoImportsUncached(code)
    browserCoreImportsByCode.set(key, result)
  }
  return { code: result.code, imports: [...result.imports], models: [...result.models] }
}

/** What a script uses of `@stacksjs/browser`: its helpers, and the app's models. */
const browserCoreUses = persistedMemo<{ imports: readonly string[], models: readonly string[] }>('browser-core-uses', 256, {
  write: ({ imports, models }) => [imports, models],
  read: (stored) => {
    if (!Array.isArray(stored)) return undefined
    const imports = namesFormat.read(stored[0])
    const models = namesFormat.read(stored[1])
    return imports && models && { imports, models }
  },
})

function findBrowserCoreUses(code: string): { imports: string[], models: string[] } {
  // Detection reads the code with comments and literals blanked out. A helper
  // name is only an import if it is actually called — matching the bare word
  // anywhere pulled packages in off prose, and the copy "Your Mac can sleep"
  // was enough to add an `@stacksjs/browser` import that a compiled binary
  // cannot resolve, taking the whole client bundle down with it.
  const analysis = parameterAnalysis(code)

  const explicitlyImported = new Set<string>()
  for (const match of code.matchAll(/^\s*import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"][^'"]+['"]\s*;?\s*$/gm)) {
    for (const specifier of match[1].split(',')) {
      const localName = specifier.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '').trim()
      if (localName)
        explicitlyImported.add(localName)
    }
  }

  const imports = BROWSER_CORE_IMPORTS.filter((symbol) => {
    if (explicitlyImported.has(symbol) || analysis.declares(symbol))
      return false
    // Followed by a `(` — a call, not a mention — and not a method on
    // something else (`timer.delay(…)`).
    return referencesAnalyzed(analysis, symbol, true)
  })

  const models = detectModelUsage(analysis).filter(model => !explicitlyImported.has(model))
  return { imports, models }
}

function injectBrowserCoreAutoImportsUncached(code: string): BrowserCoreAutoImportResult {
  const key = contentKey(code)
  let uses = browserCoreUses.get(key)
  if (!uses) {
    uses = findBrowserCoreUses(code)
    browserCoreUses.set(key, uses)
  }
  const imports = [...uses.imports]
  const models = [...uses.models]

  if (imports.length === 0 && models.length === 0)
    return { code, imports, models }

  const browserImports = [
    imports.length > 0
      ? `import { ${imports.join(', ')} } from '@stacksjs/browser'`
      : '',
    // App models are registered as a side effect of the package bootstrap,
    // then transformAutoImports binds the detected names from StacksBrowser.
    models.length > 0
      ? `import '@stacksjs/browser'`
      : '',
    models.length > 0
      ? `const { ${models.join(', ')} } = window.StacksBrowser || {}`
      : '',
  ].filter(Boolean).join('\n')

  return {
    code: `${browserImports}\n${code}`,
    imports,
    models,
  }
}

/**
 * Detect model usage in code.
 * Models are PascalCase identifiers used with query methods.
 * Returns array of detected model names.
 */
// JS built-ins that are PascalCase and could match model patterns
// e.g., Promise.all(), Object.keys(), Array.from(), Map.get(), Set.delete()
const JS_BUILTINS = new Set([
  'Promise', 'Object', 'Array', 'Map', 'Set', 'Date', 'Error', 'JSON', 'Math',
  'Number', 'String', 'RegExp', 'Symbol', 'WeakMap', 'WeakSet', 'Proxy', 'Reflect',
  'Intl', 'URL', 'URLSearchParams', 'FormData', 'Headers', 'Request', 'Response',
  'AbortController', 'EventTarget', 'Element', 'Document', 'Node', 'Window',
  'Console', 'Storage', 'Navigator', 'Blob', 'File', 'FileReader', 'HTMLElement',
  'SVGElement', 'Event', 'CustomEvent', 'DOMParser', 'XMLSerializer', 'WebSocket',
  'Worker', 'SharedWorker', 'IntersectionObserver', 'MutationObserver',
  'ResizeObserver', 'PerformanceObserver', 'Notification', 'Bun', 'Buffer', 'Process',
  'Modal', 'Intl',
])


function detectModelUsage(analysis: ReturnType<typeof parameterAnalysis>): string[] {
  const models: Set<string> = new Set()
  // Read with comments and literals blanked, and with parameter scopes known:
  // `(J) => J.get(key)` queries the parameter, not a model.
  // Pattern: PascalCase identifier followed by query method
  // e.g., Trail.all(), User.find(1), Activity.where('type', 'run')
  const modelPattern = /(?<![\w$.])([A-Z][a-zA-Z0-9]*)\s*\.\s*(all|find|first|get|where|orderBy|orderByDesc|limit|select|pluck|create|update|delete)\s*\(/g

  for (const match of analysis.code.matchAll(modelPattern)) {
    const name = match[1]
    // Skip JS built-ins that happen to have matching method names, and names
    // the script binds itself. A model is never one or two characters, which
    // is exactly what a minifier names a `new Map()` (`J.get(key)`).
    if (JS_BUILTINS.has(name) || analysis.declares(name) || name.length < 3)
      continue
    if (analysis.shadows(name, match.index ?? 0))
      continue
    models.add(name)
  }

  return Array.from(models)
}

// =============================================================================
// Types
// =============================================================================

export interface ClientScriptOptions {
  /** Event bindings collected from template @event attributes */
  eventBindings?: ParsedEvent[]
  /** Whether to enable auto-imports (default: true) */
  autoImports?: boolean
  /** Original script tag attributes (e.g., 'type="module"') */
  attrs?: string
  /** Whether the component template contains : prefix directives */
  hasColonDirectives?: boolean
  /** Template HTML content for auto-binding analysis (Phase 2: auto-detect which scripts need stx.mount()) */
  templateContent?: string
  /** File path of the template (for relative import resolution in bundler) */
  filePath?: string
  /** Project root directory (for @/ path resolution in bundler) */
  projectRoot?: string
  /** Whether this is a production build (enables minification in bundler) */
  production?: boolean
  /**
   * Server → client data bridge. Top-level `<script server>` variables (and
   * other template-context values) made available to `<script client>` code:
   * any JSON-serializable value referenced — but not redeclared — by the client
   * script is serialized into the client bundle, so reactive state can be seeded
   * from build-time data (e.g. `const items = state(serverItems)`) without a
   * round-trip fetch. Functions/non-serializable values are skipped.
   */
  serverData?: Record<string, unknown>
  /**
   * The component instance this script sets up, stamped on the emitted tag as
   * data-stx-instance (#1958). Passed only by the component renderer, for a
   * component with no scope root: a component with one names it in
   * data-stx-owner instead. A page's own script runs on every navigation, so
   * it is never stamped.
   *
   * Outside the router's container the stamp marks the script as part of the
   * layout's chrome, whose instance a same-layout navigation leaves running:
   * fragments leave it out, and the router's full-document path skips it.
   */
  instanceId?: string
}

// =============================================================================
// Auto-Import Transformation
// =============================================================================

interface AutoImportResult {
  code: string
  stxImports: string[]
  browserImports: string[]
}

/**
 * Transform auto-imports from 'stx' and '@stacksjs/browser'
 *
 * This detects usage of auto-importable symbols and generates the
 * necessary import statements if they're not already present.
 *
 * Users can write code without imports:
 * ```
 * const count = state(0)  // 'state' is auto-imported from 'stx'
 * const trails = await Trail.all()  // 'Trail' is auto-imported from '@stacksjs/browser'
 * ```
 */
/**
 * What a script auto-imports, by its text (stacksjs/stx#1945).
 *
 * A pure function of the code, and not a cheap one: every runtime global is
 * looked for with `referencesName`, which reads the script with comments and
 * literals blanked and its parameter scopes worked out. The module registry
 * and the shared bundles run through it on every render of the page, at a
 * few hundred KB each, so serving the same page again re-derived the same
 * answer (~35ms a request on hq.training's coach calendar). Copies are
 * handed out, so a caller cannot edit the remembered lists.
 */
// Bounded by bytes too: the scripts can be bundles of several MB each.
const autoImportsByCode = renderMemo<AutoImportResult>(128, {
  maxBytes: 64 * 1024 * 1024,
  sizeOf: value => value.code.length * 2,
})

export function transformAutoImports(code: string): AutoImportResult {
  const key = contentKey(code)
  let result = autoImportsByCode.get(key)
  if (!result) {
    result = transformAutoImportsUncached(code)
    autoImportsByCode.set(key, result)
  }
  return { code: result.code, stxImports: [...result.stxImports], browserImports: [...result.browserImports] }
}

function transformAutoImportsUncached(code: string): AutoImportResult {
  const usedStxImports: Set<string> = new Set()
  const usedBrowserImports: Set<string> = new Set()
  let transformedCode = code

  // Strip all `import type` statements from any source — these are type-only
  // and will be erased during TypeScript transpilation, but we strip them early
  // to prevent interference with auto-import detection and IIFE wrapping
  //
  // The whitespace around the statement is `[ \t]*`, not `\s*`: under /m, `\s`
  // also matches line breaks, so a match could take the newline before or
  // after it. Two rewrites either side of a blank line then shared one line,
  // and the `//` comment the first one left commented out the second —
  // `var state2 = state` vanished and the page threw on `state2(...)`.
  transformedCode = transformedCode.replace(
    /^[ \t]*import\s+type\s+\{[^}]*\}\s+from\s+['"][^'"]+['"][ \t]*;?[ \t]*$/gm,
    '// [type import stripped]',
  )

  // Track existing imports to avoid duplicates
  const existingImports = new Set<string>()

  // Pattern to match import statements from the stx runtime or browser
  // package. Both `stx` and its canonical package name resolve to the same
  // injected browser runtime. Surrounding whitespace is `[ \t]*` for the
  // reason given at the type-import strip above.
  const importRegex = /^[ \t]*import\s+(?:type\s+)?{\s*([^}]+)\s*}\s+from\s+['"](@stacksjs\/browser|@stacksjs\/stx|stx)['"][ \t]*;?[ \t]*$/gm

  let match
  while ((match = importRegex.exec(code)) !== null) {
    const imports = match[1]
    const source = match[2]

    // Skip type-only imports
    if (match[0].includes('import type')) {
      continue
    }

    // Parse imported names
    const aliases: string[] = []
    for (const rawSpecifier of imports.split(',')) {
      const specifier = rawSpecifier.trim()
      if (!specifier || specifier.startsWith('type '))
        continue

      const aliasMatch = specifier.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/)
      if (!aliasMatch)
        continue

      const importedName = aliasMatch[1]
      const localName = aliasMatch[2] || importedName
      existingImports.add(importedName)
      existingImports.add(localName)
      if (source === 'stx' || source === '@stacksjs/stx') {
        usedStxImports.add(importedName)
      }
      else {
        usedBrowserImports.add(importedName)
      }

      if (localName !== importedName)
        aliases.push(`${localName} = ${importedName}`)
    }

    // External imports produced by Bun can be renamed to avoid a collision
    // inside the bundle, for example `ref as ref91`. The generated bundle
    // calls the renamed binding, so stripping the whole import loses the
    // alias and crashes hydration. Bind aliases to the canonical runtime
    // symbol after the wrapper destructures it from window.stx.
    const replacement = aliases.length > 0
      ? `var ${aliases.join(', ')}; /* [auto-import processed] */`
      : '// [auto-import processed]'
    transformedCode = transformedCode.replace(match[0], () => replacement)
  }

  // A large bundled registry can exceed the global analysis-cache budget.
  // Keep this pass's analysis alive locally instead of re-tokenizing it for
  // every ambient symbol; the shared cache stays bounded for other renders.
  const sourceAnalysis = parameterAnalysis(transformedCode)

  // Detect usage of auto-importable symbols that weren't explicitly imported
  for (const symbol of STX_AUTO_IMPORTS) {
    if (existingImports.has(symbol) || sourceAnalysis.declares(symbol)) continue
    // Check if symbol is used in code (as identifier boundary).
    //
    // The `(?:<[^>]*>)?` segment lets a TypeScript-typed call count as a call.
    // This ran before transpilation, so `useQuery<Foo>('/api/x')` still carried
    // its type argument here and `name\s*\(` did not match — the name was left
    // out of the `window.stx` destructure while the body still called it, and
    // the page threw ReferenceError with no build error (stacksjs/stx#1880).
    //
    // Only bit a script that touches none of SIGNAL_API_RE's names, since one
    // of those triggers a blanket destructure that happens to rescue the rest.
    // runtime-globals.ts:162 and signal-processing.ts:1165 already spell it
    // this way; this was the third copy and the one that drifted.
    if (referencesAnalyzed(sourceAnalysis, symbol, true)) {
      usedStxImports.add(symbol)
    }
  }

  // Check core browser utilities.
  //
  // Read with comments and string literals blanked out, for the same reason
  // injectBrowserCoreAutoImports does it one screen down: a bare word match
  // over raw source counts prose. A component whose comment mentioned
  // useObjectUrl, or whose copy said "Your Mac can sleep", got that name added
  // to the destructure — and since nothing actually called it, neither the
  // real-import conversion nor the bootstrap ever supplied it. The page then
  // shipped `var { useObjectUrl } = window.StacksBrowser || {}` for a symbol it
  // never used, and reported it on every navigation through the auto-import
  // guard as a name the client runtime does not provide. True, and unfixable
  // from the other end: no export could satisfy a reference nothing needed.
  //
  // Still a bare word rather than a call, unlike the injector: these are not
  // all functions. BrowserQueryError is a class, reached through `instanceof`
  // and `new`, and requiring `(` would drop the legitimate uses along with the
  // prose.
  // Read the same lexical analysis for both sets of imports. Masking again
  // would hide the expression before a division slash.

  // Names imported from ANY module, not just the three the regex above matches.
  //
  // That regex only recognises `stx`, `@stacksjs/stx` and `@stacksjs/browser`,
  // so `existingImports` never learned about an import from anywhere else — and
  // several of these helpers are re-exported by more than one package.
  // `import { useObjectUrl } from '@stacksjs/composables'` followed by a real
  // call therefore left the import in place AND added the name here, so the
  // wrapper emitted `var { useObjectUrl } = window.StacksBrowser || {}` on top
  // of a working import. The var shadows the binding with undefined for the
  // life of the page, and the auto-import guard reports it on every navigation.
  //
  // injectBrowserCoreAutoImports gets this right one screen down, for the same
  // reason and with the same shape of set. A name the author already imported
  // is supplied by that import; auto-import has nothing to add.
  const importedFromAnywhere = new Set<string>()
  for (const importMatch of transformedCode.matchAll(/^\s*import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"][^'"]+['"]\s*;?\s*$/gm)) {
    for (const specifier of importMatch[1].split(',')) {
      // Both sides of an alias. The local name is what the body calls, and the
      // imported name still appears in the import statement itself — which the
      // bare-word scan below reads, since stripCommentsAndLiterals removes
      // comments and strings but not import syntax. Recording only the local
      // name left `import { useObjectUrl as objectUrl }` matching on the original
      // and auto-importing a name that is not even a binding here.
      const parts = specifier.trim().replace(/^type\s+/, '').split(/\s+as\s+/)
      for (const part of parts) {
        const name = part.trim()
        if (name)
          importedFromAnywhere.add(name)
      }
    }
  }

  for (const symbol of BROWSER_CORE_IMPORTS) {
    if (existingImports.has(symbol) || sourceAnalysis.declares(symbol) || importedFromAnywhere.has(symbol)) continue
    if (referencesAnalyzed(sourceAnalysis, symbol)) {
      usedBrowserImports.add(symbol)
    }
  }

  // Dynamically detect app-specific models (PascalCase with query methods)
  for (const model of detectModelUsage(sourceAnalysis)) {
    if (!existingImports.has(model)) {
      usedBrowserImports.add(model)
    }
  }

  return {
    code: transformedCode,
    stxImports: Array.from(usedStxImports),
    browserImports: Array.from(usedBrowserImports),
  }
}

/**
 * Whether `name` is used as a binding in `code`: not a property of something
 * else (`timer.delay`, `options?.delay`) and not an object key
 * (`{ ...rest, delay: wait }`). With `call`, only a call counts.
 *
 * A bare word match counted both. A bundled library that built
 * `{ delay: wait }` — Craft's notification helper, pulled in by
 * `@stacksjs/mobile` — had `delay` auto-imported from @stacksjs/browser,
 * which does not provide it, and every page reported it as a name the client
 * runtime is missing.
 */
export function referencesName(code: string, name: string, call = false): boolean {
  return referencesAnalyzed(parameterAnalysis(code), name, call)
}

const CALL_FOLLOW_RE = /\s*(?:<[^>]*>)?\s*\(/y

function isWordCharCode(code: number): boolean {
  return (code >= 48 && code <= 57) // 0-9
    || (code >= 65 && code <= 90) // A-Z
    || (code >= 97 && code <= 122) // a-z
    || code === 95 // _
}

function isSpaceCharCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11
}

const MEMBER_MODIFIER_RE = /\b(?:static|private|protected|public|readonly|declare|override|abstract|accessor)$/
const TAKES_AN_OPERAND_RE = /\b(?:case|typeof|await|yield|new|void|delete|in|of|instanceof|return|throw|else|do|extends|default)$/

/**
 * Whether the name is being declared as a class field or as a member of a
 * type: `name;`, `name = 1`, `static name`, `name: number`, `name?: number`.
 *
 * A bundled component whose class had a `debounce;` field got `debounce`
 * auto-imported, and every page reported it as missing. Outside a class the
 * same shapes are a label, an assignment or a statement that does nothing,
 * and none of those needs the import either.
 */
function declaresMember(code: string, start: number, before: number, after: number): boolean {
  const next = code[after] ?? ''
  if (next === '?')
    return /^\?\s*:/.test(code.slice(after, after + 40))
  const typed = next === ':'
  const given = next === '=' && code[after + 1] !== '=' && code[after + 1] !== '>'
  if (!typed && !given && next !== ';')
    return false
  const previous = code[before] ?? ''
  if (previous === '' || previous === ';' || previous === '{' || previous === '}')
    return true
  const leading = code.slice(Math.max(0, before - 12), before + 1)
  if (MEMBER_MODIFIER_RE.test(leading))
    return true
  // Without semicolons, a line that ends an expression ends the statement.
  // `>` closes a type, or is the end of an arrow or a comparison that goes on.
  return (/[\w$)\]]/.test(previous) || (typed && previous === '>')) && code.slice(before + 1, start).includes('\n') && !TAKES_AN_OPERAND_RE.test(leading)
}

function referencesAnalyzed(analysis: ReturnType<typeof parameterAnalysis>, name: string, call = false): boolean {
  const code = analysis.code
  if (!code.includes(name))
    return false
  const nameLen = name.length
  const codeLen = code.length
  // Preserve `\b` word-boundary semantics: `\b` checks word char `[A-Za-z0-9_]`
  // (note: `$` is not a `\w` char, so a leading/trailing `$` in `name` requires
  // checking boundary against the first/last char of `name` just like `\b`).
  const firstIsWord = isWordCharCode(name.charCodeAt(0))
  const lastIsWord = isWordCharCode(name.charCodeAt(nameLen - 1))
  let pos = 0

  while (pos <= codeLen - nameLen) {
    const start = code.indexOf(name, pos)
    if (start === -1)
      return false
    const end = start + nameLen
    pos = end

    if (firstIsWord && start > 0 && isWordCharCode(code.charCodeAt(start - 1)))
      continue
    if (!firstIsWord && (start === 0 || !isWordCharCode(code.charCodeAt(start - 1)))) {
      // `\b` before a non-word char (`$`) only matches if preceded by a word char — wait:
      // in JS regex `\b$` matches only after `\w`, so for `$`-prefixed names fall back to regex.
      break
    }
    if (lastIsWord && end < codeLen && isWordCharCode(code.charCodeAt(end)))
      continue

    if (analysis.shadows(name, start)) continue
    let before = start - 1
    while (before >= 0) {
      const c = code.charCodeAt(before)
      if (isSpaceCharCode(c) || (c > 127 && /\s/.test(code[before]!))) before--
      else break
    }
    const beforeCode = before >= 0 ? code.charCodeAt(before) : -1
    // `x.name`, `x?.name` — a property, not the binding. (A spread, `...name`,
    // is three dots and the binding itself.)
    if (beforeCode === 46 && !(before >= 2 && code.charCodeAt(before - 1) === 46 && code.charCodeAt(before - 2) === 46))
      continue
    let after = end
    while (after < codeLen) {
      const c = code.charCodeAt(after)
      if (isSpaceCharCode(c) || (c > 127 && /\s/.test(code[after]!))) after++
      else break
    }
    // `{ name: value }` / `, name: value` — a key. A ternary's `? name :` is not.
    if (after < codeLen && code.charCodeAt(after) === 58 && (after + 1 >= codeLen || code.charCodeAt(after + 1) !== 58)
      && (beforeCode === 123 || beforeCode === 44))
      continue
    if (declaresMember(code, start, before, after))
      continue
    if (call) {
      CALL_FOLLOW_RE.lastIndex = end
      if (!CALL_FOLLOW_RE.test(code))
        continue
    }
    // `name(a, b) {` -- a method of a class or object literal being defined,
    // not a call: bughq's `retry(e, t, r, s = false) {` in a bundled client
    // made every page that shipped it destructure `retry` off
    // window.StacksBrowser and report it missing on each navigation.
    if (definesMethod(code, end))
      continue
    return true
  }

  // Fallback for rare `$`-prefixed/suffixed names where `\b` semantics differ
  if (!firstIsWord || !lastIsWord) {
    const pattern = new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`, 'g')
    for (const match of code.matchAll(pattern)) {
      const start = match.index ?? 0
      if (analysis.shadows(name, start)) continue
      const end = start + nameLen
      let before = start - 1
      while (before >= 0 && /\s/.test(code[before]!)) before--
      if (code[before] === '.' && code.slice(Math.max(0, before - 2), before + 1) !== '...') continue
      let after = end
      while (after < codeLen && /\s/.test(code[after]!)) after++
      if (code[after] === ':' && code[after + 1] !== ':' && (code[before] === '{' || code[before] === ','))
        continue
      if (call) {
        CALL_FOLLOW_RE.lastIndex = end
        if (!CALL_FOLLOW_RE.test(code))
          continue
      }
      if (definesMethod(code, end))
        continue
      return true
    }
  }
  return false
}

/**
 * Whether the identifier ending at `end` names a method being defined:
 * its parameter list is followed, on the same line, by the body's `{`. A call
 * is never followed by a block on its own line (`f() {` does not parse), so
 * this cannot drop a real reference. Literals are blanked by the caller.
 */
function definesMethod(code: string, end: number): boolean {
  let i = end
  while (i < code.length && (code[i] === ' ' || code[i] === '\t')) i++
  if (code[i] !== '(')
    return false
  let depth = 0
  for (; i < code.length; i++) {
    const ch = code[i]
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0)
        break
    }
  }
  if (depth !== 0)
    return false
  i++
  while (i < code.length && (code[i] === ' ' || code[i] === '\t')) i++
  // Not `name(): Type {`: a ternary's `? name(x) : {}` reads the same, and
  // keeping a name that is not needed is harmless where dropping one is not.
  return code[i] === '{'
}

/**
 * Generate destructuring statements for auto-imported symbols
 * These access globals set up by the STX runtime and @stacksjs/browser
 */
export function generateAutoImportDestructuring(stxImports: string[], browserImports: string[]): string {
  const lines: string[] = []

  // STX symbols come from window.stx (set up by signals runtime)
  // They're also exposed directly on window (state, derived, effect, etc.)
  if (stxImports.length > 0) {
    lines.push(`  var { ${stxImports.join(', ')} } = window.stx || window;`)
  }

  // Browser symbols come from window.StacksBrowser (set up by @stacksjs/browser auto-init)
  if (browserImports.length > 0) {
    lines.push(`  var { ${browserImports.join(', ')} } = window.StacksBrowser || {};`)
  }

  if (lines.length > 0) {
    return `  // STX: auto-imported from stx and @stacksjs/browser\n${lines.join('\n')}\n${generateAutoImportGuard(stxImports, browserImports)}`
  }

  return ''
}

/**
 * Generate the browser-runtime bindings needed by a signal setup wrapper.
 *
 * Signal pages and Vue-like signal components use specialized scoped wrappers
 * instead of {@link processClientScript}. They already pull every STX runtime
 * global from `window.stx`, but still need the selected Stacks browser helpers
 * used by their script. Keeping detection here makes classic scripts, signal
 * pages, and signal components share the same browser auto-import contract.
 */
export function generateBrowserAutoImportDestructuring(
  code: string,
  exclude: readonly string[] = [],
): string {
  const { browserImports } = transformAutoImports(code)
  const excluded = new Set(exclude)
  return generateAutoImportDestructuring(
    [],
    browserImports.filter(name => !excluded.has(name)),
  )
}

/**
 * Report auto-imported symbols the client runtime never actually provided.
 *
 * Destructuring a name that is absent from `window.stx` or
 * `window.StacksBrowser` yields `undefined` in silence. The script then ships,
 * and the first call fails deep inside an event handler as
 * `x is not a function` - or, when the name is referenced bare, as
 * `x is not defined`. Neither says which import was wrong, so the message that
 * reaches the person using the page is a puzzle, and the one that reaches the
 * developer is barely better.
 *
 * The names are known at build time and their availability is knowable the
 * moment the script runs, so say it there: name the symbol, name where it was
 * expected to come from, and say what to do about it. Checking a handful of
 * bindings once per script is not a cost worth optimising away.
 */
function generateAutoImportGuard(stxImports: string[], browserImports: string[]): string {
  const entries = [
    ...stxImports.map(name => `['${name}', typeof ${name}, 'stx']`),
    ...browserImports.map(name => `['${name}', typeof ${name}, '@stacksjs/browser']`),
  ]

  if (entries.length === 0)
    return ''

  return `  // STX: report auto-imports the client runtime did not provide\n`
    + `  [${entries.join(', ')}].forEach(function (e) {\n`
    + `    if (e[1] !== 'undefined') return;\n`
    + `    console.error(\n`
    + `      '[stx] "' + e[0] + '" is used in this client script and auto-imported from ' + e[2] + ', '\n`
    + `      + 'but the client runtime does not provide it. Either it is not exported to the browser, '\n`
    + `      + 'or it should be imported from a relative path so the bundler includes it.'\n`
    + `    );\n`
    + `  });\n`
}

/**
 * Build the server → client bridge payload from a template context: the
 * top-level, JSON-serializable values (excluding internal `__`/`$` keys and
 * functions) that a `<script client>` may seed reactive state from. Pass the
 * result as {@link ClientScriptOptions.serverData}.
 */
export function extractBridgeData(context: Record<string, unknown>): Record<string, unknown> {
  // An explicit `defineClientPayload({ … })` in a server block wins outright.
  // The declared set is published in full and nothing else crosses, so a name
  // is either declared or absent — never "present because the client source
  // happened to mention it" (#1868). That determinism is the point: it is what
  // lets a client block drop its `typeof x === 'number' ? x : 0` guard.
  const declared = context.__stxClientPayload
  if (declared && typeof declared === 'object') {
    const picked: Record<string, unknown> = {}
    for (const key in declared as Record<string, unknown>) {
      const value = (declared as Record<string, unknown>)[key]
      if (typeof value === 'function')
        continue
      picked[key] = value
    }
    // Reserved marker so the emitter knows not to also require a textual
    // reference. It is `__`-prefixed, so the emitter's existing opt-out skips
    // it and it never reaches the page.
    picked.__stxDeclaredPayload = true
    picked.__stx_client_payload_pool = context.__stx_client_payload_pool
    return picked
  }

  const out: Record<string, unknown> = {}
  for (const key in context) {
    if (key.startsWith('__') || key.startsWith('$'))
      continue
    const value = context[key]
    if (typeof value === 'function')
      continue
    out[key] = value
  }
  return out
}

/**
 * Names that read like a credential. Bridging one is usually a mistake — the
 * value lands in the response body, where HAR exports, disk cache, "save page
 * as", session-replay tools and a screenshot of view-source all capture it,
 * none of which is true of the cookie it was probably read from.
 */
const CREDENTIAL_NAME = /token|secret|passw|apikey|api_key|privatekey|private_key|credential|webhook|bearer|jwt|signature/i

/** Warn once per name, so a dev server does not repeat it on every render. */
const warnedBridgeKeys = new Set<string>()

function warnAboutBridgedValue(name: string, json: string): void {
  const credential = CREDENTIAL_NAME.test(name)
  const oversized = json.length > 32_768
  if (!credential && !oversized)
    return
  if (warnedBridgeKeys.has(name))
    return
  warnedBridgeKeys.add(name)

  if (credential) {
    console.warn(
      `[stx] server→client bridge is publishing "${name}" into the page body. `
      + `If it holds a credential, rename it with a "__" prefix (never bridged) `
      + `and pass only what the template needs. See stacksjs/stx#1831.`,
    )
  }
  if (oversized) {
    console.warn(
      `[stx] server→client bridge is publishing ${(json.length / 1024).toFixed(1)}KB `
      + `under "${name}". Every byte ships in the HTML on each request; prefix the `
      + `binding with "__" and project just the fields the client reads.`,
    )
  }
}

/**
 * Generate the server → client data bridge: `var <name> = <json>;` for each
 * template-context value referenced — but NOT redeclared — by the client script.
 * Lets `<script client>` seed reactive state from `<script server>` data without
 * a fetch. Only JSON-serializable values cross the boundary; declared names are
 * skipped so client-owned variables are never clobbered.
 */
export function generateServerDataBridge(code: string, serverData?: Record<string, unknown>): string {
  return serverDataBridge(collectServerDataBindings(code, serverData))
}

/** The `var name = <json>;` declarations for bindings `collectServerDataBindings` chose. */
export function serverDataBridge(bindings: ReadonlyArray<ServerDataBinding>): string {
  if (!bindings.length)
    return ''
  return `  // stx: server -> client data bridge (seeded from server scope)\n${bindings.map(({ name, json, reference }) => `  var ${name} = ${reference ?? json};`).join('\n')}\n`
}

interface ServerDataBinding {
  name: string
  json: string
  reference?: string
}

/** Select and serialize the same payload for inline and served page setup. */
export function collectServerDataBindings(code: string, serverData?: Record<string, unknown>): ServerDataBinding[] {
  if (!serverData)
    return []
  // Reference detection reads the code with comments and string literals
  // blanked. Matching raw text meant a name only had to APPEAR somewhere to be
  // published — a word in a comment, a segment of a URL — and the value went
  // into the response body whether or not any client code could use it
  // (stacksjs/stx#1831).
  const declaredPayload = serverData.__stxDeclaredPayload === true
  const referenced = declaredPayload ? undefined : unboundNames(code, new Set(Object.keys(serverData)))
  let clientDeclarations: ReadonlySet<string> | undefined
  const pool = serverData.__stx_client_payload_pool as ClientPayload | undefined
  const bindings: ServerDataBinding[] = []
  // Props supplied explicitly and their equal defaults can arrive in a
  // different insertion order. Equal data must produce the same factory.
  const entries = Object.entries(serverData).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  for (const [name, value] of entries) {
    if (!/^[A-Za-z_$][\w$]*$/.test(name))
      continue
    // The documented opt-out, re-checked here. extractBridgeData already drops
    // these, but this is the function that decides what reaches the page, and
    // an author told to prefix a credential with `__` should get that guarantee
    // from whichever path assembles the bridge (#1831).
    if (name.startsWith('__') || name.startsWith('$'))
      continue
    // Only free identifiers cross. A same-named local in a callback, a
    // parameter, a property or an object key does not read the server value.
    //
    // Skipped when the page DECLARED its payload: the declaration is the
    // contract, so a declared name is published whether or not the client
    // mentions it. Requiring both would reintroduce exactly the uncertainty
    // the declaration exists to remove (#1868).
    if (referenced && !referenced.has(name))
      continue
    // …and does not itself declare it at the top level (never clobber a
    // client-owned name). A nested declaration only shadows, so it no longer
    // suppresses the value (#1953).
    if ((clientDeclarations ??= clientDeclaredIdentifiers(code)).has(name)) {
      // An explicitly declared payload name that the client also declares at
      // the top level is a contract the page cannot honour: it asked for the
      // value and then made it unreachable. Silence here is what cost a
      // production page every site switch, so say it out loud.
      if (declaredPayload) {
        console.warn(
          `[stx] defineClientPayload declares "${name}", but this client block also declares `
          + `"${name}" at the top level, so the server value is not published (emitting it would be a `
          + `duplicate binding). Rename the local, or drop "${name}" from defineClientPayload.`,
        )
      }
      continue
    }
    let json: string | undefined
    try {
      json = JSON.stringify(value)
    }
    catch (error) {
      if (declaredPayload)
        console.warn(`[stx] defineClientPayload cannot publish "${name}", so it is undefined in the browser: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (json === undefined) {
      // A declared name is a contract that it exists in the browser. JSON has
      // no undefined, and leaving the name out made the first line that read
      // an unset optional value throw, so the whole page never hydrated.
      if (declaredPayload)
        bindings.push({ name, json: 'undefined' })
      continue
    }
    warnAboutBridgedValue(name, json)
    // Escape `<` so a value containing markup (e.g. `</script>`) can't break out
    // of the surrounding tag, AND so the generated text never contains a literal
    // `<script…>` that a downstream tag scanner would treat as a real boundary.
    const reference = pool ? clientPayloadReference(pool, json) : undefined
    bindings.push({ name, json: json.replace(/</g, '\\u003c'), ...(reference && { reference }) })
  }
  return bindings
}

// =============================================================================
// Mouse button map (mirrors events.ts)
// =============================================================================

const MOUSE_BUTTONS: Record<string, number> = {
  left: 0,
  middle: 1,
  right: 2,
}

// =============================================================================
// Event Binding Code Generation
// =============================================================================

/**
 * Generate modifier checks for an event handler.
 * Produces guard statements like `if (!$event.ctrlKey) return`.
 */
function generateModifierChecks(modifiers: EventModifiers): string {
  const checks: string[] = []

  if (modifiers.self) {
    checks.push('if ($event.target !== $el) return')
  }

  for (const key of modifiers.systemKeys) {
    checks.push(`if (!$event.${key}Key) return`)
  }

  if (modifiers.keys.length > 0) {
    const keyChecks = modifiers.keys.map(k => `$event.key === '${k}'`).join(' || ')
    checks.push(`if (!(${keyChecks})) return`)
  }

  if (modifiers.mouse !== null) {
    const button = MOUSE_BUTTONS[modifiers.mouse]
    checks.push(`if ($event.button !== ${button}) return`)
  }

  if (modifiers.prevent) {
    checks.push('$event.preventDefault()')
  }
  if (modifiers.stop) {
    checks.push('$event.stopPropagation()')
  }

  return checks.join('; ')
}

/**
 * Generate inline event binding code for a single event.
 * This code lives inside the component's script scope,
 * so it can directly call functions defined in the script.
 */
// eslint-disable-next-line pickier/no-unused-vars
function generateSingleEventBinding(binding: ParsedEvent, index: number): string {
  const { elementId, event, modifiers } = binding
  // `@click="doThing"` names a function and must be invoked, matching what the
  // declarative runtime does (#1695). This path evaluated it as a bare
  // identifier, so the reference form silently did nothing here while working
  // on any page the runtime happened to bind (#1824).
  const handler = asInvocableStatement(binding.handler)
  const checks = generateModifierChecks(modifiers)

  const options: string[] = []
  if (modifiers.once) options.push('once: true')
  if (modifiers.capture) options.push('capture: true')
  if (listensPassively(event, modifiers)) options.push('passive: true')
  const optionsStr = options.length > 0 ? `, { ${options.join(', ')} }` : ''

  // Build the handler body
  let handlerBody = ''
  if (checks) {
    handlerBody += `${checks}; `
  }

  // Escape handler for use in string context (scope.__stx_execute calls)
  const escapedHandler = handler.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const emitHelper = `var $emit = function(name, detail) {
        $el.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true, cancelable: true }))
      };`

  // Helper: wrap handler to check for reactive scope (x-data) before bare execution
  function scopeAwareHandler(h: string): string {
    if (/\$emit\s*\(/.test(h)) {
      return `${emitHelper}
      ${h}`
    }

    return `var scope = $el.closest('[data-stx-scope]');
      if (scope && scope.__stx_execute) {
        scope.__stx_execute('${escapedHandler}', $event, $el);
      }
else {
        ${h}
      }`
  }

  // Wrap handler in debounce/throttle if specified
  if (modifiers.debounce !== null) {
    return `  ;(function() {
    // eslint-disable-next-line pickier/no-unused-vars
    var $el = document.getElementById('${elementId}')
    if (!$el) return
    var __timer
    $el.addEventListener('${event}', function($event) {
      ${checks ? checks + '; ' : ''}clearTimeout(__timer)
      __timer = setTimeout(function() { ${scopeAwareHandler(handler)} }, ${modifiers.debounce})
    }${optionsStr})
  })()`
  }

  if (modifiers.throttle !== null) {
    return `  ;(function() {
    // eslint-disable-next-line pickier/no-unused-vars
    var $el = document.getElementById('${elementId}')
    if (!$el) return
    var __last = 0
    $el.addEventListener('${event}', function($event) {
      ${checks ? checks + '; ' : ''}var __now = Date.now()
      if (__now - __last >= ${modifiers.throttle}) {
        __last = __now
        ${scopeAwareHandler(handler)}
      }
    }${optionsStr})
  })()`
  }

  // Standard event binding — check for reactive scope (x-data) first
  if (/\$emit\s*\(/.test(handler)) {
    return `  var $el = document.getElementById('${elementId}')
  if ($el) $el.addEventListener('${event}', function($event) {
    ${handlerBody}${emitHelper}
    ${handler}
  }${optionsStr})`
  }

  return `  var $el = document.getElementById('${elementId}')
  if ($el) $el.addEventListener('${event}', function($event) {
    ${handlerBody}var scope = $el.closest('[data-stx-scope]');
    if (scope && scope.__stx_execute) {
      scope.__stx_execute('${escapedHandler}', $event, $el);
    }
else {
      ${handler}
    }
  }${optionsStr})`
}

/**
 * Generate all inline event bindings for injection into the client script scope.
 */
function generateInlineEventBindings(bindings: ParsedEvent[]): string {
  if (bindings.length === 0) return ''

  const code = bindings.map((b, i) => generateSingleEventBinding(b, i)).join('\n')

  return `\n  // STX: auto-generated event bindings\n${code}`
}

// =============================================================================
// Top-Level Declaration Extraction (for stx.mount() return statement)
// =============================================================================

/**
 * Extract top-level variable/function declarations from script code.
 * Used to auto-generate the return statement for stx.mount() wrappers.
 */
function extractTopLevelDeclarations(code: string): string[] {
  const names: string[] = []
  const seen = new Set<string>()

  // Remove import lines (handled separately by transform)
  const cleaned = code.replace(/^\s*import\s+.*$/gm, '')

  // Track brace/paren depth to only capture top-level declarations
  let depth = 0
  const len = cleaned.length
  let i = 0
  const simpleDeclRe = /(?:const|let|var)\s+([a-zA-Z_$]\w*)\s*(?::[^=]*)?=/y
  const destructDeclRe = /(?:const|let|var)\s+\{([^}]+)\}\s*=/y
  const fnDeclRe = /(?:async\s+)?function\s+([a-zA-Z_$]\w*)/y
  const splitSpaceEqRe = /[\s=]/

  while (i < len) {
    const code = cleaned.charCodeAt(i)

    // Skip string literals
    if (code === 39 || code === 34 || code === 96) { // '\'' | '"' | '`'
      i++
      if (code === 96) {
        // Template literal with nested expressions
        let tplDepth = 0
        while (i < len) {
          const c = cleaned.charCodeAt(i)
          if (c === 92) { i += 2; continue } // '\\'
          if (c === 96 && tplDepth === 0) { i++; break } // '`'
          if (c === 36 && i + 1 < len && cleaned.charCodeAt(i + 1) === 123) { tplDepth++; i += 2; continue } // '${'
          if (c === 125 && tplDepth > 0) { tplDepth--; i++; continue } // '}'
          i++
        }
      }
      else {
        while (i < len) {
          const c = cleaned.charCodeAt(i)
          if (c === 92) { i += 2; continue }
          if (c === code) { i++; break }
          i++
        }
      }
      continue
    }

    // Skip comments
    if (code === 47 && i + 1 < len) { // '/'
      const next = cleaned.charCodeAt(i + 1)
      if (next === 47) { // '//'
        const nl = cleaned.indexOf('\n', i + 2)
        i = nl === -1 ? len : nl
        continue
      }
      if (next === 42) { // '/*'
        const endComment = cleaned.indexOf('*/', i + 2)
        i = endComment === -1 ? len : endComment + 2
        continue
      }
    }

    // Track brace depth
    if (code === 123) { depth++; i++; continue } // '{'
    if (code === 125) { depth--; i++; continue } // '}'

    // Only extract declarations at depth 0, dispatching on keyword start char
    // without slicing the remainder of the script on every character.
    if (depth === 0 && (code === 99 || code === 108 || code === 118 || code === 102 || code === 97)) {
      if (code === 99 || code === 108 || code === 118) { // 'c' | 'l' | 'v'
        // Simple declarations: const x = ..., let x = ..., var x = ...
        simpleDeclRe.lastIndex = i
        const simpleMatch = simpleDeclRe.exec(cleaned)
        if (simpleMatch) {
          const name = simpleMatch[1]
          if (!name.startsWith('_') && !seen.has(name)) { names.push(name); seen.add(name) }
          i += simpleMatch[0].length
          continue
        }

        // Destructured: const { a, b: alias } = ...
        destructDeclRe.lastIndex = i
        const destructMatch = destructDeclRe.exec(cleaned)
        if (destructMatch) {
          for (const s of destructMatch[1].split(',')) {
            const trimmed = s.trim()
            // Handle rename: "data: stats" -> use "stats", "loading" -> use "loading"
            const colonIdx = trimmed.indexOf(':')
            const name = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim().split(splitSpaceEqRe)[0] : trimmed.split(splitSpaceEqRe)[0]
            if (name && !name.startsWith('_') && !seen.has(name)) { names.push(name); seen.add(name) }
          }
          i += destructMatch[0].length
          continue
        }
      }
      else { // 'f' | 'a'
        // Function declarations: function x() { ... }
        fnDeclRe.lastIndex = i
        const fnMatch = fnDeclRe.exec(cleaned)
        if (fnMatch) {
          const name = fnMatch[1]
          if (!name.startsWith('_') && !seen.has(name)) { names.push(name); seen.add(name) }
          i += fnMatch[0].length
          continue
        }
      }
    }

    i++
  }

  return names
}

// =============================================================================
// Template Reference Analyzer (Phase 2: Auto-Binding)
// =============================================================================

/**
 * JS keywords and built-ins to exclude from template reference extraction.
 * These appear in expressions but are not user-defined identifiers.
 */
const JS_KEYWORDS = new Set([
  'if', 'else', 'true', 'false', 'null', 'undefined', 'typeof', 'instanceof',
  'in', 'of', 'new', 'this', 'return', 'void', 'delete', 'throw', 'switch',
  'case', 'break', 'continue', 'for', 'while', 'do', 'try', 'catch', 'finally',
  'const', 'let', 'var', 'function', 'class', 'import', 'export', 'default',
  'async', 'await', 'yield', 'with', 'debugger',
  // Common globals that aren't user declarations
  'console', 'window', 'document', 'Math', 'JSON', 'Date', 'Array', 'Object',
  'String', 'Number', 'Boolean', 'Symbol', 'Map', 'Set', 'Promise', 'Error',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
  'fetch', 'alert', 'confirm', 'prompt', 'event',
])

/**
 * Extract all identifiers referenced in template binding expressions.
 *
 * Scans for:
 * - {{ expression }} mustache expressions
 * - :attribute="expression" bindings (:class, :style, :if, :show, etc.)
 * - @event="handler" event handlers (@click, @input, etc.)
 * - @model="value" two-way bindings
 * - @for="item in items" loop directives (extracts the iterable)
 *
 * Returns a Set of identifier names (excluding JS keywords/built-ins).
 */
function extractTemplateReferences(templateHtml: string): Set<string> {
  const refs = new Set<string>()
  const identifierRegex = /[a-zA-Z_$][a-zA-Z0-9_$]*/g

  function addIdentifiers(expr: string) {
    let match
    while ((match = identifierRegex.exec(expr)) !== null) {
      const name = match[0]
      if (!JS_KEYWORDS.has(name)) {
        refs.add(name)
      }
    }
  }

  // {{ expression }}
  const mustacheRegex = /\{\{([\s\S]*?)\}\}/g
  let m
  while ((m = mustacheRegex.exec(templateHtml)) !== null) {
    addIdentifiers(m[1])
  }

  // :attribute="expression" (covers :class, :style, :if, :show, :bind, etc.)
  const colonBindRegex = /:[a-z][\w.-]*\s*=\s*"([^"]*)"/gi
  while ((m = colonBindRegex.exec(templateHtml)) !== null) {
    addIdentifiers(m[1])
  }
  const colonBindSingleRegex = /:[a-z][\w.-]*\s*=\s*'([^']*)'/gi
  while ((m = colonBindSingleRegex.exec(templateHtml)) !== null) {
    addIdentifiers(m[1])
  }

  // @event="handler" (covers @click, @input, @submit.prevent, etc.)
  const eventRegex = /@[a-z]+(?:\.[a-z]+)*\s*=\s*"([^"]*)"/gi
  while ((m = eventRegex.exec(templateHtml)) !== null) {
    addIdentifiers(m[1])
  }
  const eventSingleRegex = /@[a-z]+(?:\.[a-z]+)*\s*=\s*'([^']*)'/gi
  while ((m = eventSingleRegex.exec(templateHtml)) !== null) {
    addIdentifiers(m[1])
  }

  // @model="value"
  const modelRegex = /@model\s*=\s*["']([^"']*)["']/gi
  while ((m = modelRegex.exec(templateHtml)) !== null) {
    addIdentifiers(m[1])
  }

  // @for="item in items" — extract the iterable (right side of 'in')
  const forRegex = /@for\s*=\s*["'][^"']*\bin\s+([^"']+)["']/gi
  while ((m = forRegex.exec(templateHtml)) !== null) {
    addIdentifiers(m[1])
  }

  return refs
}

// =============================================================================
// Main Processing Function
// =============================================================================

/**
 * Transform a <script client> block's content into a fully processed <script> tag.
 *
 * - Auto-imports from 'stx' and '@stacksjs/browser' (no explicit imports needed)
 * - Resolves `import { x } from '@stores'` to runtime store access
 * - Appends event binding code inside the script scope
 * - Wraps everything in a scoped IIFE
 *
 * @param scriptContent - The raw content inside <script client>...</script>
 * @param options - Event bindings and other processing options
 * @returns A complete `<script>...</script>` tag ready for browser injection
 */
export async function processClientScript(
  scriptContent: string,
  options: ClientScriptOptions = {},
): Promise<string> {
  let code = scriptContent
  let autoImportCode = ''
  let wasBundled = false
  let bundledBrowserImports: string[] = []

  // 0a. Extract side-effect CSS imports BEFORE the bundler sees them.
  // Bun.build has no `.css` loader configured here and would either crash
  // or pass the import through unresolved into the browser payload. We
  // resolve, read, and surface them as `<style>` tags wrapped in
  // `@layer vendor { … }` — emitted alongside the transformed `<script>`.
  const cssExtraction = extractAndStripCssImports(code, {
    filePath: options.filePath,
    projectRoot: options.projectRoot,
  })
  code = cssExtraction.code

  // Browser helpers are bundle inputs so inline scripts can use them
  // synchronously without waiting for a global module bootstrap.
  const browserCoreImports = injectBrowserCoreAutoImports(code)
  code = browserCoreImports.code
  bundledBrowserImports = [...browserCoreImports.imports, ...browserCoreImports.models]

  // 0b. Bundle user imports via Bun.build (if any detected)
  const bundledCss: string[] = []
  const { hasUserImports, bundleClientScript } = await importOnce('stx/client-script-bundler', () => import('./client-script-bundler'))
  if (hasUserImports(code)) {
    code = await bundleClientScript(code, options.filePath || '', {
      projectRoot: options.projectRoot,
      minify: options.production,
      collectCss: bundledCss,
    })
    wasBundled = true
  }

  const vendorStyleTags = `${renderVendorStyleTags(cssExtraction.styles)}${renderBundledCssTags(bundledCss, options.filePath ? path.basename(options.filePath) : 'client-script')}`

  // 1. Transform auto-imports from 'stx' and '@stacksjs/browser'
  if (options.autoImports !== false) {
    const autoImportResult = transformAutoImports(code)
    code = autoImportResult.code
    autoImportCode = generateAutoImportDestructuring(
      autoImportResult.stxImports,
      autoImportResult.browserImports.filter(name => !bundledBrowserImports.includes(name)),
    )
  }

  // 1b. Server → client data bridge: seed client scope with referenced
  // <script server> values so reactive state can initialize from build-time
  // data. Runs after auto-imports so it can be detected against the user code.
  autoImportCode = `${generateServerDataBridge(code, options.serverData)}${autoImportCode}`

  // 2. Transform store imports
  code = transformStoreImports(code)

  // 3. Transpile TypeScript to JavaScript (strips type annotations, interfaces, etc.)
  // Skip if Bun.build already handled TS, or if attrs indicate plain JS
  if (!wasBundled && shouldTranspileTypeScript(options.attrs || '')) {
    code = transpileTypeScript(code)
  }

  // 4. Generate event binding code
  const eventCode = generateInlineEventBindings(options.eventBindings || [])

  // 5. Build the output script tag
  const attrs = (options.attrs || '').trim()
  const isModule = /\btype\s*=\s*["']module["']/i.test(attrs)
  const instance = options.instanceId ? ` data-stx-instance="${options.instanceId}"` : ''

  if (isModule) {
    // Module scripts: preserve type="module", no IIFE wrapping
    const extraAttrs = attrs.replace(/\btype\s*=\s*["']module["']/i, '').trim()
    const attrStr = `type="module" data-stx-scoped${instance}${extraAttrs ? ` ${extraAttrs}` : ''}`
    return `${vendorStyleTags}<script ${attrStr}>
${escapeScriptBody(`${autoImportCode}${code}\n${eventCode}`)}
</script>`
  }

  // 6. Determine wrapping strategy:
  //    - Explicit stx.mount()/stx.mountEl() → don't double-wrap (IIFE)
  //    - SFC __stx_setup_ wrapped → don't double-wrap (IIFE)
  //    - Uses signal APIs → auto-mount (existing behavior)
  //    - Has template-referenced declarations → auto-mount (Phase 2: auto-binding)
  //    - Otherwise → legacy IIFE
  // Derived from the runtime globals, not a hand-maintained alternation
  // (#1819). The literal listed 36 names against 71 globals, so a client block
  // built out of useStore/useQuery/useMutation/useCookie and friends was
  // classified as "not using signals", skipped the stx.mount() wrapper, and
  // fell through to the legacy IIFE path with no reactivity.
  const usesSignals = usesReactiveRuntime(scriptContent)
  const isSfcWrapped = /function __stx_setup_/.test(code)
  const alreadyMounts = /\bstx\.mount\s*\(|\bstx\.mountEl\s*\(/.test(scriptContent)

  // Helper: generate stx.mount() wrapper with auto-extracted return statement
  function wrapInMount(declarations: string[]): string {
    const returnStmt = declarations.length > 0
      ? `\n  return ${scopeObject(code, declarations)};`
      : ''
    const failureMessage = clientBlockFailureMessage(options.filePath)

    const rawBody = `window.stx.mount(function() {
  'use strict';
  try {
${autoImportCode}${code}\n${eventCode}${returnStmt}
  } catch (error) {
    console.error(${failureMessage}, error);
    return {};
  }
})`
    const emittedBody = options.production ? minifyClassicScript(rawBody) : rawBody
    return `${vendorStyleTags}<script data-stx-scoped data-stx-run="always"${instance}>
${escapeScriptBody(emittedBody)}</script>`
  }

  // Don't double-wrap scripts that already call mount or are SFC-wrapped
  if (!alreadyMounts && !isSfcWrapped) {
    // Scripts using signal APIs → always auto-mount
    if (usesSignals) {
      return wrapInMount(extractTopLevelDeclarations(scriptContent))
    }

    // Phase 2 auto-binding: non-signal scripts with template-referenced declarations
    if (options.templateContent) {
      const declarations = extractTopLevelDeclarations(scriptContent)
      if (declarations.length > 0) {
        const templateRefs = extractTemplateReferences(options.templateContent)
        const hasMatchingBindings = declarations.some(name => templateRefs.has(name))
        if (hasMatchingBindings) {
          return wrapInMount(declarations)
        }
      }
    }
  }

  // Fallback: legacy IIFE (no template bindings, or explicit mount, or SFC-wrapped)
  const rawIife = `;(function() {
  'use strict';
  try {
${autoImportCode}${code}\n${eventCode}
  } catch (error) {
    console.error(${clientBlockFailureMessage(options.filePath)}, error);
  }
})()`
  const emittedIife = options.production ? minifyClassicScript(rawIife) : rawIife
  return `${vendorStyleTags}<script data-stx-scoped data-stx-run="always"${instance}>
${escapeScriptBody(emittedIife)}</script>`
}

/**
 * The console message a client block logs when it throws, naming the source
 * file by its path inside the project.
 *
 * It named the absolute path, and the message is written into the built page,
 * so every production page carried the build machine's home directory
 * (`/Users/<name>/...`) for anyone to read in the source.
 */
export function clientBlockFailureMessage(filePath?: string, root: string = globalThis.process?.cwd?.() ?? ''): string {
  const shown = filePath ? projectRelativePath(filePath, root) : ''
  return JSON.stringify(`[stx] client block failed${shown ? ` (${shown})` : ''}; this block will not hydrate`)
}

function projectRelativePath(filePath: string, root: string): string {
  if (!path.isAbsolute(filePath)) return filePath
  const inside = path.relative(root, filePath)
  // Outside the project (a package in node_modules elsewhere, a temp file):
  // the file name alone, never the directories leading to it.
  return inside && !inside.startsWith('..') && !path.isAbsolute(inside) ? inside.split(path.sep).join('/') : path.basename(filePath)
}
