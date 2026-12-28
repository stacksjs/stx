/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Utility functions for the stx compiler
 *
 * This module provides core utilities for template processing.
 * Some functionality has been extracted to dedicated modules:
 *
 * - validator.ts - Template validation utilities
 * - variable-extractor.ts - Script variable extraction
 *
 * @module utils
 */

import type { StxOptions } from './types'
import { extractExports as scopeExports, scopePropertyDescriptor } from './client-scope-bindings'
import { packageComponentDirs, pascalToKebab } from './component-resolution'
import { layoutBase, nearestLayoutsDir } from './layout-paths'
import { usesSharedImageApi } from './component-image-usage'
import fs from 'node:fs'
import path from 'node:path'

// Import from expressions
import { collectServerDataBindings, extractAndStripCssImports, extractBridgeData, injectBrowserCoreAutoImports, processClientScript, renderBundledCssTags, renderVendorStyleTags, serverDataBridge } from './client-script'
import {
  COMPONENT_CLIENT_FACTORIES_CONTEXT_KEY,
  componentClientFactoriesRegisteredSince,
  registerComponentClientFactory,
  replayComponentClientFactories,
  snapshotComponentClientFactoryCounts,
  type RegisteredClientFactory,
  type SharedFactoryForm,
} from './component-client-factories'
import {
  canShareClientCode,
  SHARED_CLIENT_SCRIPTS_CONTEXT_KEY,
  type SharedClientScript,
  sharedClientScripts,
} from './shared-client-scripts'
import { evaluateExpression, interpolateScriptExpressions, processExpressions, scriptValueLiteral, usesSignalsInScript } from './expressions'
import { COMPONENT_SCOPE_LOCAL_GLOBALS, buildRuntimeGlobalsDestructure } from './runtime-globals'
import type { DepSnapshot } from './render-memo'
import { contentKey, depsUnchanged, renderMemo, snapshotDeps } from './render-memo'
import { transformStoreImports } from './store-imports'
import { LRUCache } from './performance-utils'
import { getPublicEnvDefine } from './public-env'
import { freeIdentifiers, isUsableParamName } from './safe-evaluator'
import { processScopedStyles } from './style-scoping'
import { readComponentStyles } from './component-styles'
import { findSfcTemplateBlock } from './sfc-template'
import { importOnce } from './lazy-module'
import { scanAtElementPosition, scanHtmlScriptElements, skipLeadingHtmlTrivia, stripRawTextElements } from './html-masking'
import { hasReactiveDirectives } from './reactive'
import { markProjectedRefs, markProjectedSlotRoots } from './misc-directives'
import { clientScriptNames, collectBlockDeclarations } from './stx-virtual-ts'
import { CLIENT_LOOP_NAMES_KEY, inheritedClientLoopNames } from './loop-binding'
import { isFallthroughAttribute } from './builtins/attrs'
import { StxValidationError } from './errors/types'
import { validateClientScript } from './script-validation'
import { escapeScriptBody, LIFTED_SCRIPT_VALUES } from './script-emit'
import { literalValue, parsePropsDeclaration } from './props-declaration'
import { scriptAttributes, scriptContainsCode } from './script-attributes'
import { normalizeVueSetupScripts } from './vue-template'
import { stripCommentsAndLiterals } from './strip-literals'

/** Resolve external resource attributes after every server block has run. */
function renderExternalComponentScript(script: string, context: Record<string, unknown>, filePath: string): string | null {
  const opening = /^<script\b([^>]*)>/i.exec(script)
  if (!opening || !/(?:^|\s)src\s*=/i.test(opening[1] ?? '')) return null
  return processExpressions(opening[0], context, filePath) + script.slice(opening[0].length)
}

// Re-export from extracted modules for backward compatibility
export {
  extractDirectiveNames,
  getPositionInfo,
  hasDirectives,
  validateDirective,
  validateTemplate,
} from './validator'
export type {
  TemplateValidationError,
  TemplateValidationResult,
} from './validator'
export {
  convertToCommonJS,
  extractScriptFromTemplate,
  extractVariables,
  hasVariables,
} from './variable-extractor'

// Cache for components to avoid repeated file reads (LRU with max 500 entries)
const componentsCache = new LRUCache<string, string>(500)
/** `size:mtimeMs` of each cached component file as it was read. */
const componentStamps = new Map<string, string>()
function fileStamp(filePath: string): string {
  try {
    const stat = fs.statSync(filePath)
    return `${stat.size}:${stat.mtimeMs}`
  }
  catch {
    return ''
  }
}
// Resolving a nested component can walk every configured component tree.
// Keep successful resolutions for the dev-server lifetime; clearDevCaches()
// invalidates this alongside component contents on every watched source edit.
interface ComponentSourceMeta {
  contentHash: string
  cacheableServerComponent: boolean
  hasImports: boolean
  usesSignals: boolean
  scriptMatches: Array<{ attrs: string, content: string }>
  propChecks: Map<string, { declared: boolean, consumed: boolean }>
}

const COMPONENT_INTERNAL_KEYS_TO_PRESERVE = new Set([
  '__originalFilePath',
  '__importedComponents',
  COMPONENT_CLIENT_FACTORIES_CONTEXT_KEY,
  SHARED_CLIENT_SCRIPTS_CONTEXT_KEY,
  '__stx_client_signal_names',
  '__stx_client_declared_names',
  '__stx_runtime_config',
  '__stxServeContext',
  '__stx_scope_seq',
])

const componentSourceMetaCache = renderMemo<ComponentSourceMeta>(256)
const validatedComponentScripts = renderMemo<true>(512)

function getComponentSourceMeta(componentContent: string): ComponentSourceMeta {
  const hash = contentKey(componentContent)
  const hit = componentSourceMetaCache.get(hash)
  if (hit)
    return hit
  const scriptMatches: Array<{ attrs: string, content: string }> = []
  let cacheableServerComponent = false
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let match = scriptRegex.exec(componentContent)
  while (match !== null) {
    const attrs = match[1] || ''
    const content = match[2] || ''
    scriptMatches.push({ attrs, content })
    if (!cacheableServerComponent) {
      const parsed = scriptAttributes(attrs)
      if (parsed.has('server') && parsed.has('cache'))
        cacheableServerComponent = true
    }
    match = scriptRegex.exec(componentContent)
  }
  const meta: ComponentSourceMeta = {
    contentHash: hash,
    cacheableServerComponent,
    hasImports: /import\s/.test(componentContent),
    usesSignals: usesSignalsInScript(componentContent),
    scriptMatches,
    propChecks: new Map(),
  }
  componentSourceMetaCache.set(hash, meta)
  return meta
}

function validateComponentClientScripts(
  meta: ComponentSourceMeta,
  componentFilePath: string,
  strict?: StxOptions['strict'],
): void {
  // The rules are advice for whoever can edit the file. An installed package is
  // checked in its own repository, and an app could only read about it.
  if (/[\\/]node_modules[\\/]/.test(componentFilePath))
    return
  const strictKey = typeof strict === 'object' && strict !== null ? JSON.stringify(strict) : (strict ? '1' : '0')
  const validationKey = `${meta.contentHash}\0${componentFilePath}\0${strictKey}`
  if (validatedComponentScripts.get(validationKey))
    return
  for (const { attrs, content } of meta.scriptMatches) {
    if (!/\bserver\b|\bsrc\s*=|\btype\s*=\s*["'](?!(?:text\/javascript|application\/javascript|module)["'])[^"']*["']/i.test(attrs))
      validateClientScript(content, componentFilePath, strict)
  }
  validatedComponentScripts.set(validationKey, true)
}

const componentResolutionCache = new LRUCache<string, string>(1000)
/** Whether an app names a converged component itself; see renderComponentWithSlot. */
const convergedOverrideCache = new Map<string, boolean>()
// userComponentFileExists answers and the real paths it compares by, kept and
// cleared the same way.
const userComponentFileCache = new LRUCache<string, boolean>(2000)
const realDirCache = new LRUCache<string, string>(500)
interface ComponentRenderCacheEntry {
  output: string
  dependencies: string[]
  /** Registrations to replay, so `instances` matches a full render (#1945). */
  clientFactories: RegisteredClientFactory[]
  /** Partials' setups in it that a shared file may hold (shared-client-scripts.ts). */
  sharedScripts: Array<[string, SharedClientScript]>
  /**
   * Scope ids the skipped subtree drew, so the sequence advances the same.
   *
   * Defensive, and honestly so: the sequence is shared by the whole document,
   * and a subtree that is not rendered cannot draw from it, so a hit that did
   * not account for what it skipped would number every later component
   * differently from the render it claims to repeat. No page shape tried so far
   * makes that observable -- the entries measured all report zero -- so this is
   * reasoned from the sequence's contract rather than pinned by a test, and is
   * kept because being wrong here is silent and the accounting is two lines.
   */
  uidsConsumed: number
  /** Expressions the skipped render handed back up to the caller. */
  preservedClientExpressions: string[]
}
// Components that explicitly declare `<script server cache>` promise that
// their rendered fragment is a pure function of props and slots. Memoizing
// those fragments avoids recompiling large repeated lists on every request.
//
// Returning a cached string skips everything the render would also have DONE,
// not only the string it produced, so an entry carries those effects and
// replays them -- see the fields above, and the hit below for why each is
// load-bearing. That is what lets a component with a client script opt in
// (#1945); before, only all-server components could.
/**
 * What the rendered-fragment cache may retain (stacksjs/stx#1945).
 *
 * The count on its own stopped describing this cache when cd2672ec5e let a
 * component carrying a client island opt in: an all-server fragment is a row
 * or a section, while an island-bearing component's output runs to tens of
 * kilobytes, so 2000 entries went from a few megabytes to something an
 * OOM-sensitive host cannot predict. #1945 is a memory report, and answering
 * it with a cache whose footprint is unbounded in bytes would be answering it
 * with a bigger version of the same problem. The count still applies -- both
 * bounds hold at once, whichever binds first.
 */
const COMPONENT_RENDER_CACHE_BYTES = 32 * 1024 * 1024

/**
 * The budget currently applied, so a config that never changes costs one
 * number comparison per component render rather than an eviction sweep.
 */
let appliedComponentRenderCacheBytes = COMPONENT_RENDER_CACHE_BYTES

/**
 * Point the fragment cache at the host's budget (`componentRenderCacheBytes`).
 *
 * Read here rather than plumbed from config load because the cache is module
 * state that exists before any config does, and because `serve()`, the dev
 * server, SSG and a direct `renderView` all arrive with their own resolved
 * options -- there is no single earlier place they share.
 */
function applyComponentRenderCacheBudget(options: StxOptions): void {
  const configured = (options as { componentRenderCacheBytes?: number }).componentRenderCacheBytes
  if (typeof configured !== 'number' || configured < 0 || configured === appliedComponentRenderCacheBytes)
    return

  appliedComponentRenderCacheBytes = configured
  componentRenderCache.setMaxBytes(configured)
}
const componentRenderCache = new LRUCache<string, ComponentRenderCacheEntry>(2000, {
  maxBytes: COMPONENT_RENDER_CACHE_BYTES,
  sizeOf: (entry) => {
    let chars = entry.output.length
    for (const factory of entry.clientFactories)
      chars += factory.body.length + (factory.shared?.code.length ?? 0)
    for (const [text, { factories, call }] of entry.sharedScripts)
      chars += text.length + call.length + factories.reduce((total, { code }) => total + code.length, 0)
    for (const expr of entry.preservedClientExpressions)
      chars += expr.length
    // JSC stores JS strings in UTF-16 (2 bytes/char); count actual byte cost
    // so `componentRenderCacheBytes` bounds real WebKit Malloc retention (#1945).
    return chars * 2
  },
})

/** Diagnostic snapshot of the component render cache footprint (for tests and memory budgets). */
export function getComponentRenderCacheStats(): { entries: number, bytes: number, keyBytes: number } {
  let keyBytes = 0
  for (const key of componentRenderCache.keys())
    keyBytes += key.length
  return {
    entries: componentRenderCache.size,
    bytes: componentRenderCache.byteSize,
    keyBytes,
  }
}
let scopeIdCounter = 0

function serializeComponentRenderInput(value: unknown): string | null {
  const seen = new WeakSet<object>()

  try {
    const normalize = (input: unknown): unknown => {
      if (input === undefined) return { __stxType: 'undefined' }
      if (typeof input === 'bigint') return { __stxType: 'bigint', value: input.toString() }
      if (typeof input === 'function' || typeof input === 'symbol')
        throw new TypeError('Non-serializable component input')
      if (input === null || typeof input !== 'object') return input
      if (seen.has(input as object))
        throw new TypeError('Circular component input')

      seen.add(input as object)
      try {
        if (input instanceof Date)
          return { __stxType: 'date', value: input.toISOString() }
        if (Array.isArray(input))
          return input.map(normalize)

        const prototype = Object.getPrototypeOf(input)
        if (prototype !== Object.prototype && prototype !== null)
          throw new TypeError('Non-plain component input')

        const normalized: Record<string, unknown> = {}
        for (const key of Object.keys(input as Record<string, unknown>).sort())
          normalized[key] = normalize((input as Record<string, unknown>)[key])
        return normalized
      }
      finally {
        // Track the active recursion path, not every object ever visited.
        // `renderView` deliberately exposes the same prop both under `props`
        // and at top level; that is shared data, not a circular structure.
        seen.delete(input as object)
      }
    }

    return JSON.stringify(normalize(value))
  }
  catch {
    return null
  }
}

/**
 * Strips static `<style>` blocks (those without STX expressions/directives) and
 * already-compiled component instance `<script data-stx-owner|data-stx-instance>`
 * tags from projected slot markup before determining which caller context keys
 * the slot can still observe.
 */
const SLOT_COMPILED_INSTANCE_SCRIPT = /<script\b[^>]*\bdata-stx-(?:owner|instance)(?=[\s=/>])[^>]*>[\s\S]*?<\/script>/gi
const SLOT_STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
const SLOT_STYLE_DYNAMIC = /\{\{|\{!!|@(?:if|else|elseif|endif|foreach|for|while|switch|unless|isset|empty|include|partial|each|component|php|ts|js|json|env|auth|guest|can|cannot|csrf|route)\b/i
const SLOT_UNEXPANDED_COMPONENT_TAG = /<(?:[A-Z]|x-|stx-)/
const SLOT_WILDCARD_SCOPE_READER = /<script\b[^>]*\bserver\b|@(?:include|partial|includeIf|includeWhen|includeUnless|includeFirst|each|component|aware|inject|php|ts|js|json|auth|guest|can|cannot|csrf|route|env|production|local|staging|use)\b/i
const SLOT_ACTIVE_EXPRESSION = /\{\{([\s\S]*?)\}\}|\{!!([\s\S]*?)!!\}|\s(?:x-[\w.:-]+|v-[\w.:-]+|:[\w.-]+|@[a-zA-Z][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const SLOT_DIRECTIVE_CALL = /@[a-zA-Z_][\w]*\s*\(/g
const SLOT_IDENTIFIER = /[A-Za-z_$][\w$]*/g

function stripInertSlotMarkup(slot: string): string {
  let stripped = slot
  if (stripped.includes('data-stx-owner') || stripped.includes('data-stx-instance'))
    stripped = stripped.replace(SLOT_COMPILED_INSTANCE_SCRIPT, '')
  if (stripped.includes('<style') || stripped.includes('<STYLE'))
    stripped = stripped.replace(SLOT_STYLE_BLOCK, (full, body: string) => (SLOT_STYLE_DYNAMIC.test(body) ? full : ''))
  return stripped
}

function addIdentifiersFromExpression(expr: string, out: Set<string>): void {
  SLOT_IDENTIFIER.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SLOT_IDENTIFIER.exec(expr)) !== null)
    out.add(match[0])
}

function collectSlotObservedIdentifiers(slot: string): Set<string> | null {
  const stripped = stripInertSlotMarkup(slot)
  if (SLOT_UNEXPANDED_COMPONENT_TAG.test(stripped) || SLOT_WILDCARD_SCOPE_READER.test(stripped))
    return null

  const observed = new Set<string>()

  SLOT_ACTIVE_EXPRESSION.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SLOT_ACTIVE_EXPRESSION.exec(stripped)) !== null) {
    const expr = match[1] ?? match[2] ?? match[3] ?? match[4]
    if (expr)
      addIdentifiersFromExpression(expr, observed)
  }

  if (stripped.includes('@')) {
    SLOT_DIRECTIVE_CALL.lastIndex = 0
    while ((match = SLOT_DIRECTIVE_CALL.exec(stripped)) !== null) {
      const openIdx = SLOT_DIRECTIVE_CALL.lastIndex - 1
      let depth = 1
      let i = openIdx + 1
      let quote: string | null = null
      while (i < stripped.length && depth > 0) {
        const ch = stripped[i]
        if (quote) {
          if (ch === '\\')
            i += 2
          else {
            if (ch === quote)
              quote = null
            i++
          }
          continue
        }
        if (ch === '\'' || ch === '"' || ch === '`')
          quote = ch
        else if (ch === '(')
          depth++
        else if (ch === ')')
          depth--
        i++
      }
      addIdentifiersFromExpression(stripped.slice(openIdx + 1, Math.max(openIdx + 1, i - 1)), observed)
    }
  }

  return observed
}

/**
 * Caller values a projected slot can observe while it is rendered.
 *
 * The component cache used to key only the literal slot source. That made
 * `{{ account.name }}` identical for every request even though the slot is
 * evaluated in the caller's scope before it reaches the component. When the
 * slot has no wildcard scope reader (`<script server>`, `@include`, nested
 * component tags), narrow the key to the public caller keys whose identifier
 * appears in the slot's active expressions or directive bindings so unrelated
 * page state (e.g. a per-request revision or session list) does not thrash
 * cached wrapper components (#1945, #2055). A function, symbol or cycle in an
 * observed key still makes serialization return null and safely disables caching.
 */
function componentSlotCacheContext(context: Record<string, unknown>, slot?: string): Record<string, unknown> | undefined {
  const observedNames = slot !== undefined ? collectSlotObservedIdentifiers(slot) : null

  let result: Record<string, unknown> | undefined
  for (const [key, value] of Object.entries(context)) {
    if (key.startsWith('__') && key !== '__stxServeContext')
      continue
    if (observedNames !== null && !observedNames.has(key))
      continue
    result ??= {}
    result[key] = value
  }
  return result
}

/**
 * Whether projected slot markup can still observe the caller's scope inside
 * the component's nested directive pipeline (#2055, #1945).
 *
 * Plain text or static HTML slots (such as `<Button>Open</Button>` or
 * `<Badge>running</Badge>`) already have their rendered string in `slot` and
 * cannot read `filteredParentContext`. Skipping context serialization for
 * those avoids cloning the entire page context on every leaf component and
 * lets unchanged buttons/badges hit the cache across renders.
 */
export function slotCanObserveCallerContext(slot: string): boolean {
  if (!slot.trim())
    return false
  return slot.includes('{{')
    || slot.includes('{!!')
    || /@[a-z]/i.test(slot)
    || /<(?:[A-Z]|x-|stx-)/.test(slot)
    || /\s(?:x-|v-|:)[a-zA-Z]/.test(slot)
    || /<(?:script|slot)\b/i.test(slot)
}

/** Escape a string for safe use in an HTML attribute value */
function escapeAttr(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}


/**
 * The scope-id suffix for a render of `file`, the same in every copy of the
 * project. Scope ids are written into a page's client scripts, and those
 * scripts key the client bundle cache, so a suffix hashed from the absolute
 * path gave every deploy's new release directory different script bytes for
 * the same page: every bundle missed the cache the previous release had
 * filled. Hashed from the project-relative path (against `process.cwd()`, as
 * module registry ids are), a page keys alike wherever the project lives.
 */
export function scopeSequenceKey(file: string): string {
  const root = process.cwd()
  const cacheKey = `${root}\0${file}`
  let key = scopeSequenceKeys.get(cacheKey)
  if (key === undefined) {
    key = Bun.hash(projectRelative(file, root).split(path.sep).join('/')).toString(36).slice(0, 6)
    scopeSequenceKeys.set(cacheKey, key)
  }
  return key
}

const scopeSequenceKeys = new Map<string, string>()
const realpathMemo = new Map<string, string>()
const MAX_REALPATH_MEMO = 1024

function cachedRealpath(p: string): string {
  const hit = realpathMemo.get(p)
  if (hit !== undefined)
    return hit
  let resolved: string
  try {
    resolved = fs.realpathSync(p)
  }
  catch {
    resolved = p
  }
  if (realpathMemo.size >= MAX_REALPATH_MEMO)
    realpathMemo.clear()
  realpathMemo.set(p, resolved)
  return resolved
}

/**
 * `file` relative to `root`, through symlinks on either side: a project
 * reached through a link (macOS's /var -> /private/var, a deploy's `current`)
 * must not read as a different project.
 */
function projectRelative(file: string, root: string): string {
  if (!path.isAbsolute(file))
    return file
  return path.relative(cachedRealpath(root), cachedRealpath(file))
}
/**
 * Check if script should be treated as plain JavaScript (opt-out from TypeScript)
 * By default ALL scripts are TypeScript. Use <script js> or <script lang="js"> to opt-out.
 */
export function isJavaScriptScript(attrs: string): boolean {
  // Check for explicit JS opt-out: js attribute or lang="js"/lang="javascript"
  return /\bjs\b/.test(attrs) || /\blang\s*=\s*["']?(js|javascript)["']?/i.test(attrs)
}

/**
 * Check if script should be transpiled as TypeScript
 * Default: ALL scripts are TypeScript unless explicitly marked as JS
 */
export function shouldTranspileTypeScript(attrs: string): boolean {
  // Skip transpilation only if explicitly marked as JavaScript
  return !isJavaScriptScript(attrs)
}

/**
 * Transpilers, reused rather than built per call.
 *
 * A `Bun.Transpiler` owns a native arena that the JS heap does not account for.
 * Building one per script block therefore turns every render into an off-heap
 * allocation which shows up in RSS and is invisible to `heapStats()` — the JS
 * heap sits flat while the process grows. A production page carrying twenty
 * components was constructing about a hundred of them per request.
 *
 * Reuse is safe: `transformSync` keeps no state between calls, so the only
 * thing separating two transpilers is the options they were built with.
 */
const transpilerPool = new Map<string, Bun.Transpiler>()

export function getSharedTranspiler(options: ConstructorParameters<typeof Bun.Transpiler>[0]): Bun.Transpiler {
  let key: string
  try {
    key = JSON.stringify(options)
  }
  catch {
    // Unserialisable options are rare and not worth pooling on — hand back a
    // one-off rather than risk collapsing two genuinely different configs.
    return new Bun.Transpiler(options)
  }

  const pooled = transpilerPool.get(key)
  if (pooled)
    return pooled

  // `define` is env-derived and stable in practice, so this map settles at a
  // handful of entries. The cap is a backstop: a caller that varies its options
  // per call must not be able to grow the pool without bound — that would
  // reintroduce the very leak this exists to close.
  if (transpilerPool.size >= 16)
    transpilerPool.clear()

  const transpiler = new Bun.Transpiler(options)
  transpilerPool.set(key, transpiler)
  return transpiler
}

/**
 * Transpiled output per transpiler, keyed on the source.
 *
 * The same component scripts are transpiled on every render: one render of
 * form-examples calls this 74 times, and the native `transformSync` behind it
 * was the hottest self-time entry in a CPU profile of that page -- more than any
 * function stx itself defines.
 *
 * Keyed through the TRANSPILER rather than on the source alone, and that is what
 * makes it sound. The output depends on the source and on `define`, which bakes
 * `STX_PUBLIC_*` env values in. `getSharedTranspiler` already pools on the full
 * options, define included, so a changed env yields a different transpiler and
 * therefore a different -- empty -- result map. Nothing here has to know which
 * inputs matter.
 *
 * A WeakMap, so a transpiler dropped from the pool takes its results with it.
 * Failed transpiles are not cached: they return the input unchanged, which is
 * cheap to redo and keeps the error path exactly as it was.
 */
const transpileResults = new WeakMap<Bun.Transpiler, Map<string, string>>()
const TRANSPILE_RESULTS_MAX_ENTRIES = 256

/**
 * Transpile TypeScript code to JavaScript using Bun (sync version)
 */
/**
 * Replace each `{!! expr !!}`, `{{{ expr }}}` and `{{ expr }}` that stands in
 * CODE with `protect(match)`, leaving braces inside strings, template text and
 * comments alone. A `{{-- template comment --}}` in code is removed.
 *
 * A pattern over the whole text cannot tell the two apart: in
 * `'{{' + name + '}}'` it matched from the first quote's braces to the last,
 * swallowing the code between them into one "expression". A `${ }` inside a
 * template literal is code again, and is scanned as such.
 */
export function protectTemplateExpressions(code: string, protect: (match: string) => string): string {
  type State = 'code' | 'single' | 'double' | 'template' | 'line' | 'block'
  let state: State = 'code'
  // What each open `{` in code belongs to: a block, or a template's `${`.
  const braces: Array<'block' | 'template'> = []
  let out = ''
  let i = 0
  const take = (open: string, close: string): boolean => {
    if (!code.startsWith(open, i))
      return false
    const end = code.indexOf(close, i + open.length)
    if (end === -1)
      return false
    out += protect(code.slice(i, end + close.length))
    i = end + close.length
    return true
  }
  while (i < code.length) {
    const c = code[i]!
    if (state === 'code') {
      // A `{{-- comment --}}` holds no value: it is dropped, keeping its lines.
      const commentEnd = code.startsWith('{{--', i) ? code.indexOf('--}}', i + 4) : -1
      if (commentEnd !== -1) {
        out += ` ${code.slice(i, commentEnd).replace(/[^\n]/g, '')}`
        i = commentEnd + 4
        continue
      }
      if (take('{!!', '!!}') || take('{{{', '}}}') || take('{{', '}}'))
        continue
      if (c === '\'') state = 'single'
      else if (c === '"') state = 'double'
      else if (c === '`') state = 'template'
      else if (c === '/' && code[i + 1] === '/') state = 'line'
      else if (c === '/' && code[i + 1] === '*') state = 'block'
      else if (c === '{') braces.push('block')
      else if (c === '}' && braces.pop() === 'template') state = 'template'
      out += c
      i++
      continue
    }
    if (state === 'single' || state === 'double' || state === 'template') {
      if (c === '\\') {
        out += code.slice(i, i + 2)
        i += 2
        continue
      }
      if (state === 'template' && c === '$' && code[i + 1] === '{') {
        braces.push('template')
        out += '${'
        i += 2
        state = 'code'
        continue
      }
      if ((state === 'single' && c === '\'') || (state === 'double' && c === '"') || (state === 'template' && c === '`'))
        state = 'code'
      // An unterminated quote ends at the line, as the parser would complain.
      else if (c === '\n' && state !== 'template')
        state = 'code'
      out += c
      i++
      continue
    }
    if (state === 'line') {
      if (c === '\n') state = 'code'
      out += c
      i++
      continue
    }
    // Block comment.
    if (code.startsWith('*/', i)) {
      out += '*/'
      i += 2
      state = 'code'
      continue
    }
    out += c
    i++
  }
  return out
}

export function transpileTypeScript(code: string): string {
  try {
    const transpiler = getSharedTranspiler({
      loader: 'ts',
      target: 'browser',
      define: getPublicEnvDefine(),
    })
    let results = transpileResults.get(transpiler)
    if (!results) {
      results = new Map()
      transpileResults.set(transpiler, results)
    }
    const cached = results.get(code)
    if (cached !== undefined)
      return cached

    // Strip .stx component imports before transpiling - these are handled by STX component resolution
    let processedCode = code.replace(/^\s*import\s+\w+\s+from\s+['"][^'"]*\.stx['"]\s*;?\s*$/gm, '')
    // Also strip side-effect .stx imports
    processedCode = processedCode.replace(/^\s*import\s+['"][^'"]*\.stx['"]\s*;?\s*$/gm, '')

    // Protect STX template expressions from the TypeScript transpiler.
    // {!! expr !!}, {{{ expr }}}, and {{ expr }} are not valid JS/TS syntax
    // so we replace them with placeholders before transpilation and restore
    // them afterwards.
    //
    // The placeholder is an IDENTIFIER, never a string literal. The value it
    // stands for is not known yet, and a constant is folded: with a string,
    // `{{ renderedOnServer }} ? null : ''` came out as `null` and
    // `{{ theme }} === 'light'` as `false`, whatever the server later put
    // there. An identifier is an unknown the transpiler leaves alone, and it is
    // still plain text inside a string or template literal the author wrote.
    const placeholders: string[] = []
    const protect = (match: string): string => {
      placeholders.push(match)
      return `__STX_EXPR_${placeholders.length - 1}__`
    }
    processedCode = protectTemplateExpressions(processedCode, protect)

    let result = transpiler.transformSync(processedCode)

    // Restore STX template expressions.
    if (placeholders.length > 0)
      result = result.replace(/__STX_EXPR_(\d+)__/g, (text, index: string) => placeholders[Number(index)] ?? text)

    // Oldest first: a Map iterates in insertion order.
    if (results.size >= TRANSPILE_RESULTS_MAX_ENTRIES) {
      const oldest = results.keys().next()
      if (!oldest.done)
        results.delete(oldest.value)
    }
    results.set(code, result)
    return result
  }
  catch (e) {
    if (process.env.STX_DEBUG_TS) {
      console.warn('[STX] TypeScript transpilation error:', e)
    }
    return code // Return original on error
  }
}

/**
 * Extract variable names from JavaScript code for scope registration
 * Only extracts TOP-LEVEL declarations, not variables inside nested functions
 */
function extractVariableNames(code: string): string[] {
  const names: string[] = []
  const seen = new Set<string>()

  // Track brace depth to only capture top-level declarations
  let depth = 0
  let i = 0
  const len = code.length

  // Skip string literals and track brace depth
  const skipString = (quote: string): void => {
    i++ // Skip opening quote
    while (i < len) {
      if (code[i] === '\\') {
        i += 2 // Skip escaped character
        continue
      }
      if (code[i] === quote) {
        i++ // Skip closing quote
        return
      }
      i++
    }
  }

  // Skip template literals (backticks) with nested expressions
  const skipTemplateLiteral = (): void => {
    i++ // Skip opening backtick
    while (i < len) {
      if (code[i] === '\\') {
        i += 2
        continue
      }
      if (code[i] === '`') {
        i++
        return
      }
      if (code[i] === '$' && code[i + 1] === '{') {
        i += 2
        let templateDepth = 1
        while (i < len && templateDepth > 0) {
          if (code[i] === '{') { templateDepth++; i++ }
          else if (code[i] === '}') { templateDepth--; i++ }
          else if (code[i] === '\'' || code[i] === '"') skipString(code[i])
          else if (code[i] === '`') skipTemplateLiteral()
          else i++
        }
        continue
      }
      i++
    }
  }

  // Skip comments
  const skipComment = (): boolean => {
    if (code[i] === '/' && code[i + 1] === '/') {
      // Single-line comment
      while (i < len && code[i] !== '\n') i++
      return true
    }
    if (code[i] === '/' && code[i + 1] === '*') {
      // Multi-line comment
      i += 2
      while (i < len - 1 && !(code[i] === '*' && code[i + 1] === '/')) i++
      i += 2
      return true
    }
    return false
  }

  // A `/` that starts a regex literal rather than dividing. The token before
  // it decides, as it does for the JS parser: after an operator, an opening
  // bracket, a separator, the start of the code or a keyword such as
  // `return`, an expression is expected, so `/` begins a regex. After a name,
  // a number or a closing bracket it divides.
  const regexKeywords = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])
  const startsRegex = (): boolean => {
    let j = i - 1
    while (j >= 0 && /\s/.test(code[j]!)) j--
    if (j < 0)
      return true
    const previous = code[j]!
    if ('(,=:[!&|?{};+-*%<>~^'.includes(previous))
      return true
    if (!/[\w$]/.test(previous))
      return false
    let start = j
    while (start > 0 && /[\w$]/.test(code[start - 1]!)) start--
    return regexKeywords.has(code.slice(start, j + 1))
  }

  // Skip a regex literal. Its quotes are not strings, its braces are not
  // blocks, and a `/` inside a character class does not end it. Reading
  // `/['"]/g` as the start of a string skipped to the next quote in the file,
  // and every top-level declaration in between went unregistered.
  const skipRegex = (): void => {
    i++ // Skip opening slash
    let inClass = false
    while (i < len && code[i] !== '\n') {
      const char = code[i]
      if (char === '\\') {
        i += 2
        continue
      }
      if (char === '[')
        inClass = true
      else if (char === ']')
        inClass = false
      else if (char === '/' && !inClass) {
        i++ // Skip closing slash
        while (i < len && /[a-z]/i.test(code[i]!)) i++ // Flags
        return
      }
      i++
    }
  }

  const destructRe = /(const|let|var)\s*\{([^}]+)\}\s*=/y
  const declRe = /(const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=/y
  const funcRe = /function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/y
  const asyncFuncRe = /async\s+function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/y
  const identRe = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/

  // Check for variable declaration at current position (only at depth 0)
  const checkDeclaration = (ch: number): void => {
    if (ch === 99 || ch === 108 || ch === 118) { // 'c' | 'l' | 'v'
      // Check for destructuring declarations: const { a, b } =
      destructRe.lastIndex = i
      const destructMatch = destructRe.exec(code)
      if (destructMatch) {
        for (const v of destructMatch[2].split(',')) {
          const trimmed = v.trim()
          const colonIdx = trimmed.lastIndexOf(':')
          // For renamed destructuring like { siteId: _siteId }, the local binding is the LAST part
          const varName = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : trimmed
          if (varName && identRe.test(varName) && !seen.has(varName)) {
            names.push(varName)
            seen.add(varName)
          }
        }
        return
      }

      // Check for const/let/var declarations
      declRe.lastIndex = i
      const declMatch = declRe.exec(code)
      if (declMatch) {
        const varName = declMatch[2]
        if (!seen.has(varName)) {
          names.push(varName)
          seen.add(varName)
        }
      }
      return
    }

    // Check for function declarations
    if (ch === 102) { // 'f'
      funcRe.lastIndex = i
      const funcMatch = funcRe.exec(code)
      if (funcMatch) {
        const funcName = funcMatch[1]
        if (!seen.has(funcName)) {
          names.push(funcName)
          seen.add(funcName)
        }
      }
      return
    }

    // Check for async function declarations
    if (ch === 97) { // 'a'
      asyncFuncRe.lastIndex = i
      const asyncMatch = asyncFuncRe.exec(code)
      if (asyncMatch) {
        const funcName = asyncMatch[1]
        if (!seen.has(funcName)) {
          names.push(funcName)
          seen.add(funcName)
        }
      }
    }
  }

  while (i < len) {
    // Skip comments
    if (skipComment()) continue

    const ch = code.charCodeAt(i)
    // Skip string literals
    if (ch === 39 || ch === 34) { // '\'' | '"'
      skipString(code[i])
      continue
    }

    // Skip template literals
    if (ch === 96) { // '`'
      skipTemplateLiteral()
      continue
    }

    // Skip regex literals (comments were handled above)
    if (ch === 47 && startsRegex()) { // '/'
      skipRegex()
      continue
    }

    // Track brace depth
    if (ch === 123) { // '{'
      depth++
      i++
      continue
    }
    if (ch === 125) { // '}'
      depth--
      i++
      continue
    }

    // Check for declarations at word boundaries (only at depth 0)
    if (depth === 0 && (ch === 99 || ch === 108 || ch === 118 || ch === 102 || ch === 97)) {
      let boundary = i === 0
      if (!boundary) {
        const prev = code.charCodeAt(i - 1)
        boundary = prev === 32 || prev === 9 || prev === 10 || prev === 13 || prev === 12 || prev === 11
          || prev === 59 || prev === 123 || prev === 125 || prev === 40 || prev === 41
          || (prev > 127 && /\s/.test(code[i - 1]))
      }
      if (boundary) {
        checkDeclaration(ch)
      }
    }

    i++
  }

  return names
}

// =============================================================================
// Component Rendering
// =============================================================================

/** Project the public macro, never the body of a browser script, into SSR. */
function applyPublicProps(componentContent: string, ctx: Record<string, unknown>, supplied: Record<string, unknown>): void {
  if (!componentContent.includes('defineProps')) return

  for (const script of scanHtmlScriptElements(componentContent)) {
    const attrs = scriptAttributes(script.attrs)
    if (['server', 'src', 'component', 'stx:component'].some(name => attrs.has(name)) || !scriptContainsCode(attrs)) continue
    const declaration = parsePropsDeclaration(componentContent.slice(script.bodyStart, script.bodyEnd))
    if (!declaration) continue
    const props: Record<string, unknown> = Object.assign(Object.create(null), supplied)
    for (const [name, expression] of Object.entries(declaration.defaults)) {
      if (props[name] === undefined) props[name] = literalValue(expression)
    }
    for (const name of new Set([...declaration.propNames, ...Object.keys(declaration.defaults)])) {
      const local = declaration.localBindings[name] ?? (declaration.propBindings[name] ? undefined : name)
      if (local) Object.defineProperty(ctx, local, { value: props[name], writable: true, enumerable: true, configurable: true })
    }
    if (declaration.identifier) Object.defineProperty(ctx, declaration.identifier, { value: props, writable: true, enumerable: true, configurable: true })
  }
}

/**
 * Elements whose parent's content model rejects a `<div>`.
 *
 * A wrapper emitted here does not stay here: the HTML parser moves it out of
 * the table, list or select, taking the component's scope - and therefore its
 * client behaviour - somewhere else on the page.
 */
const WRAPPER_HOISTED_OUT_BY_PARSER: ReadonlySet<string> = new Set([
  'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'caption', 'colgroup', 'col',
  'option', 'optgroup',
  'li', 'dt', 'dd',
  // Inline components must remain inside a paragraph/heading instead of
  // forcing the parser to close that parent around a block wrapper.
  'span',
])

/**
 * Put `attrs` on the markup's own root element, or return null to say a
 * wrapper is fine.
 *
 * Returns null unless the markup is a single element of a kind whose parent
 * would reject a wrapper: leading comments and whitespace are skipped, the tag
 * name is checked against the set above, and the element has to be the only one
 * of its kind at the top level, closing at the end.
 */
const OPENING_TAG_NAME_RE = /<([a-zA-Z][a-zA-Z0-9-]*)/y
const INLINE_ROOT_RE = /<span(?=[\s/>])/iy
const LAYOUT_ROOT_RE = /<[^>]+\bdata-stx-layout-root(?:\s|=|>)/iy
const FILL_ROOT_RE = /<[^>]+\bdata-stx-fill-root(?:\s|=|>)/iy
const NON_WHITESPACE_RE = /\S/

export function scopeOnRootElement(html: string, attrs: string): string | null {
  const leadingLen = skipLeadingHtmlTrivia(html)
  OPENING_TAG_NAME_RE.lastIndex = leadingLen
  const opening = OPENING_TAG_NAME_RE.exec(html)
  if (!opening)
    return null

  const tag = opening[1].toLowerCase()
  if (!WRAPPER_HOISTED_OUT_BY_PARSER.has(tag))
    return null

  // Balance nested roots (notably spans) at actual element positions. The
  // scanner skips comments, raw script/style bodies and quoted attributes.
  const matcher = new RegExp(`<\\/?${tag}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'iy')
  const tokens = scanAtElementPosition(html, (source, index) => {
    matcher.lastIndex = index
    return matcher.exec(source)?.index === index ? matcher.lastIndex : -1
  })
  // A child component already owns this root; keep its scope intact.
  if (tag === 'span' && /\sdata-stx-scope\s*=/.test(tokens[0]?.token || '')) return null
  let depth = 0
  let complete = false
  for (const token of tokens) {
    depth += token.token.startsWith('</') ? -1 : 1
    if (depth < 0) return null
    if (depth === 0) {
      if (html.slice(token.end).trim()) return null
      complete = true
      break
    }
  }
  if (!complete) return null

  const insertAt = leadingLen + opening[0].length
  return html.slice(0, insertAt) + attrs + html.slice(insertAt)
}

/**
 * Does a project-authored component file exist for `componentPath`?
 *
 * Used to let a user component (e.g. `components/Icon.stx`) take precedence
 * over a built-in component of the same name (e.g. the Lucide `Icon`). It
 * mirrors the primary search directories used by `renderComponentWithSlot`
 * but deliberately EXCLUDES stx's own built-in components directory — a
 * built-in shipping its own `.stx` file must not count as a user override.
 */
/**
 * Whether `dir` is inside a framework's component root: one of the host's
 * `additionalComponentsDirs`, or its `fallbackComponentsDir`.
 *
 * A nested component resolves beside its parent first. When the parent is a
 * framework component, its siblings are framework files too, and they would
 * beat the app's copy of the same name - the override both options exist for
 * (stacksjs/stx#2130, stacksjs/stacks#3033). Such a parent searches the
 * configured root first instead; a parent in the app's own tree keeps its
 * siblings first.
 */
function isInsideFrameworkComponentsDir(dir: string | undefined, options: Pick<StxOptions, 'additionalComponentsDirs' | 'fallbackComponentsDir'>): boolean {
  if (!dir)
    return false
  const roots = [...(options.additionalComponentsDirs ?? []), ...(options.fallbackComponentsDir ? [options.fallbackComponentsDir] : [])]
  return roots.some((root) => {
    const relativeDir = path.relative(path.resolve(root), path.resolve(dir))
    return !relativeDir.startsWith('..') && !path.isAbsolute(relativeDir)
  })
}

export async function userComponentFileExists(
  componentPath: string,
  componentsDir: string,
  parentContext: Record<string, unknown>,
  parentFilePath: string,
  options: StxOptions,
): Promise<boolean> {
  const baseName = componentPath.endsWith('.stx') ? componentPath.slice(0, -4) : componentPath

  const kebabToPascal = (str: string) => str
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')

  // Explicit @import always wins and is unambiguously user-authored.
  const importedComponents = parentContext.__importedComponents as Map<string, string> | undefined
  if (importedComponents) {
    for (const name of [baseName, baseName.toLowerCase(), kebabToPascal(baseName), pascalToKebab(baseName)]) {
      if (importedComponents.has(name)) return true
    }
  }

  const variants = [...new Set([`${baseName}.stx`, `${kebabToPascal(baseName)}.stx`, `${pascalToKebab(baseName)}.stx`])]

  // Derive the project root from configuration and the rendered file — NEVER from
  // process.cwd(). Using the launch directory made builtin-vs-user resolution
  // non-deterministic: a builtin (e.g. <StxLink>) got shadowed merely because the
  // process was started in a directory that happened to contain a like-named
  // component file (stx's own src/components/StxLink.stx when tests run from
  // packages/stx), which then self-referenced into a "circular component" error.
  // The convention-based project dirs only apply within an explicitly configured root.
  const configuredRoot = typeof options.root === 'string' ? path.resolve(options.root) : undefined
  const resolveBase = configuredRoot ?? path.dirname(parentFilePath)
  const searchDirs: string[] = []
  const push = (dir?: string | null) => {
    if (dir && !searchDirs.includes(dir)) searchDirs.push(dir)
  }

  // A tag written INSIDE a package is that package's question before it is the
  // host's. Ranking the host first meant `<Avatar>` in @stacksjs/components
  // resolved to the app's Avatar and the package component rendered against
  // markup it was never written for (stacksjs/stx#2170). This adds nothing for
  // a file in the project itself, so an app component still wins the names it
  // shares with a package (stacksjs/stx#2927).
  for (const dir of packageComponentDirs(parentFilePath, configuredRoot)) push(dir)

  const originalFilePath = parentContext.__originalFilePath as string | undefined
  if (originalFilePath) push(path.join(path.dirname(originalFilePath), 'components'))
  if (isInsideFrameworkComponentsDir(componentsDir, options))
    push(options._rootComponentsDir)
  push(componentsDir)
  push(options._rootComponentsDir)
  push(path.join(path.dirname(parentFilePath), 'components'))
  push(options.componentsDir)
  for (const dir of options.additionalComponentsDirs ?? []) push(dir)
  // The render target's own components (the native primitives) rank above
  // the convention directories, as in `renderComponentWithSlot`.
  const targetIsFallback = options._targetComponentFallbackNames?.some(name => name.toLowerCase() === baseName.toLowerCase())
  if (!targetIsFallback)
    for (const dir of options._targetComponentDirs ?? []) push(dir)
  // Convention fallbacks — only within a configured project root, and never stx's
  // own `import.meta.dir/components` (where built-ins live).
  //
  // These come BEFORE plugin directories. A plugin supplies a DEFAULT; a file
  // the project actually wrote is not a fallback to it. With the order
  // reversed, a project that had its own `resources/components/AppShell.stx`
  // still rendered the plugin's copy, and the only visible symptom was the
  // plugin version's own relative includes failing against a directory the
  // author had never heard of.
  if (configuredRoot) {
    push(path.resolve(configuredRoot, 'resources/views/components'))
    push(path.resolve(configuredRoot, 'resources/components'))
    push(path.resolve(configuredRoot, 'src/components'))
    push(path.resolve(configuredRoot, 'components'))
  }
  for (const dir of options._layerComponentDirs ?? []) push(dir)
  const pluginDirs = (options as any)._pluginComponentDirs
  if (Array.isArray(pluginDirs)) {
    for (const dir of pluginDirs) push(typeof dir === 'string' ? dir : null)
  }
  // Framework defaults, searched last: the app overrides by name, and anything
  // it does not define falls back here. Mirrors `fallbackLayoutsDir`.
  push(options.fallbackComponentsDir)
  if (targetIsFallback)
    for (const dir of options._targetComponentDirs ?? []) push(dir)
  const primitives = options._nativePrimitivesFallback
  if (primitives && !primitives.except.some(name => name.toLowerCase() === baseName.toLowerCase())) push(primitives.dir)

  // Relative path components (./Foo, ../Foo) are always user-authored.
  if (baseName.startsWith('./') || baseName.startsWith('../')) {
    return fileExists(path.resolve(path.dirname(parentFilePath), `${baseName}.stx`))
  }

  // stx's own components directory is where built-ins keep their legacy .stx
  // files, and a built-in's own file is never a user override. The convention
  // directories above cannot guarantee that on their own: the default root is
  // '.', so with the process started inside packages/stx `src/components` IS
  // this directory, StxLink.stx counted as the user's, and its `<stx-link>`
  // resolved back to StxLink — "[Circular component reference: stx-link]" in
  // place of every link. Compared by real path, so a symlinked install is
  // recognised too.
  const ownComponentsDir = realDir(path.resolve(import.meta.dir, 'components'))

  // Asked for every component tag on every render: a page of a few hundred
  // tags made thousands of stat and realpath calls per request (~40ms on
  // hq.training's coach calendar) to learn what the last request learned.
  // Kept like componentResolutionCache, and cleared with it on every watched
  // edit, so a component file created under a dev server is seen.
  const resolvedDirs = searchDirs.map(dir => path.isAbsolute(dir) ? dir : path.resolve(resolveBase, dir))
  const key = `${variants.join('\0')}\0\0${resolvedDirs.join('\0')}`
  const known = userComponentFileCache.get(key)
  if (known !== undefined)
    return known

  let found = false
  search: for (const resolvedDir of resolvedDirs) {
    if (realDir(resolvedDir) === ownComponentsDir)
      continue
    for (const variant of variants) {
      if (await fileExists(path.join(resolvedDir, variant))) {
        found = true
        break search
      }
    }
  }
  userComponentFileCache.set(key, found)
  return found
}

/** The directory's real path, or the path as given when it does not exist. */
function realDir(dir: string): string {
  const known = realDirCache.get(dir)
  if (known !== undefined)
    return known
  let real = dir
  try {
    real = fs.realpathSync(dir)
  }
  catch {}
  realDirCache.set(dir, real)
  return real
}

/**
 * Whether a `client="..."` value is a deferring island trigger (#1746).
 * Mirrors the stx-hydrate runtime triggers; `load` (eager) is handled separately.
 */
export function isHydrateTrigger(trigger: string): boolean {
  return trigger === 'visible'
    || trigger === 'idle'
    || trigger === 'interaction'
    || trigger.startsWith('media:')
}

/**
 * Does this slot content carry template expressions?
 *
 * Slot content belongs to the caller, so `{{ ... }}` inside it names the
 * caller's variables. When any are present the component has to be treated as
 * signal-bearing, or the expression pipeline resolves them against the
 * component's context (where they do not exist) and renders them as empty.
 *
 * `<script>` and `<style>` regions are ignored: a regex or a CSS rule can
 * contain brace pairs that are not template expressions, and matching them
 * would flag components that have no slot expressions at all.
 */
export function slotContentHasExpressions(slotContent: string): boolean {
  if (!slotContent || (!slotContent.includes('{{') && !slotContent.includes('{!!')))
    return false

  const withoutScripts = slotContent.includes('<s') || slotContent.includes('<S')
    ? slotContent
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
    : slotContent

  return /\{\{[\s\S]*?\}\}|\{!![\s\S]*?!!\}/.test(withoutScripts)
}

/**
 * Resolve `{{ }}` and `{!! !!}` in a component's style block.
 *
 * The style element is lifted out of the component's source BEFORE expressions
 * run, and interpolation then works on a template that no longer contains it.
 * So a stylesheet built from server data shipped as the literal marker, which
 * the browser discards, and the page received an effectively empty
 * `<style>` - no error, nothing logged (stacksjs/stx#1990). <CodeBlock> is the
 * concrete loss: ts-syntax-highlighter hands back 2,777 bytes of token
 * colours that could not reach the page, so highlighted code rendered
 * correctly marked up and entirely monochrome.
 *
 * CSS rules, not HTML rules: the value is inserted raw, because escaping `>`
 * or `&` would break selectors and `content:` strings, and a style element's
 * contents are not parsed as HTML. The one sequence that matters is the
 * closing tag, which would end the element early and let the rest of the value
 * be parsed as markup - so a value containing it is refused rather than
 * escaped, since no real stylesheet contains one and quietly mangling CSS is
 * worse than dropping a value that cannot be right.
 */
function interpolateStyleExpressions(
  css: string,
  context: Record<string, unknown>,
  filePath?: string,
): string {
  if (!css.includes('{{') && !css.includes('{!!'))
    return css

  const insert = (expression: string, raw: string): string => {
    let value: unknown
    try {
      value = evaluateExpression(expression, context as Record<string, any>)
    }
    catch {
      return raw
    }
    if (value === undefined || value === null)
      return ''

    const text = String(value)
    if (/<\/style/i.test(text)) {
      console.warn(
        `[stx] a <style> expression in ${filePath ?? '<unknown>'} evaluated to CSS containing a closing style tag, `
        + `which would end the element early, so it was dropped rather than emitted.`,
      )
      return ''
    }
    return text
  }

  return css
    .replace(/\{!!([\s\S]*?)!!\}/g, (raw, expression) => insert(expression, raw))
    .replace(/\{\{([\s\S]*?)\}\}/g, (raw, expression) => insert(expression, raw))
}

/**
 * Component names already reported, so one missing component in a loop says so
 * once rather than once per row.
 */
const reportedUnresolvedComponents = new Set<string>()

/**
 * Say, on the server, that a component could not be resolved.
 *
 * This used to be the page's problem instead of the operator's: the renderer
 * returned the ENOENT message AND every absolute path it had searched as
 * visible text in the document. HTTP 200, nothing in the browser console,
 * nothing in the dev server output, build succeeded. So the page looked broken
 * to whoever was reading it, leaked the developer's directory layout to them,
 * and gave the developer no signal at all except by reading the rendered HTML
 * (stacksjs/stx#2004).
 *
 * The paths are genuinely useful - they are how you see that a name resolved
 * under `components/` but not under `views/components/` - so they are kept,
 * on the channel where the person who can act on them is looking.
 */
function reportUnresolvedComponent(
  componentPath: string,
  parentFilePath: string,
  triedPaths: string[],
  cause?: string,
): void {
  const key = `${componentPath}\u0000${parentFilePath}\u0000${cause ?? ''}`
  if (!process.env.STX_DEBUG && reportedUnresolvedComponents.has(key))
    return
  reportedUnresolvedComponents.add(key)

  const where = parentFilePath ? ` used in ${parentFilePath}` : ''
  const why = cause ? ` Cause: ${cause}.` : ''
  const searched = triedPaths.length > 0
    ? `\n  searched:\n${triedPaths.map(tried => `    - ${tried}`).join('\n')}`
    : ''

  console.error(
    `[stx] component <${componentPath}> could not be resolved${where}, so it rendered as nothing.${why}`
    + `${searched}`,
  )
}

/**
 * What an unresolved component leaves in the page.
 *
 * A comment, so a reader of the page sees nothing rather than a stack trace,
 * and a developer reading the HTML still finds the name. Never a path: the
 * document is the wrong place for the filesystem layout of the machine that
 * rendered it.
 */
function unresolvedComponentMarkup(componentPath: string): string {
  // The name is attribute-safe by construction (it matched a component tag),
  // but `--` would end the comment early, so it is neutralised.
  const safeName = componentPath.replace(/--+/g, '-')
  return `<!-- stx: component "${safeName}" could not be resolved; see the server log -->`
}

/**
 * Collect client variables whose initializer returns a signal-like value.
 *
 * Component scripts are removed before their template body reaches the
 * expression pipeline. Recording these names in the component context keeps
 * interpolations such as `{{ title() }}` client-owned even when a static prop
 * named `title` also exists in the server context.
 */
/** Props whose binding is the caller's business (structure, identity, styling), never the component's. */
const SNAPSHOT_PROP_EXEMPT = new Set(['for', 'if', 'show', 'key', 'ref', 'class', 'className', 'style'])
/** Each component and prop is warned about once a process. */
const snapshotPropWarnings = new Set<string>()

/**
 * Composables whose result is a signal the template reads (`{{ wide() }}`): a
 * script that only has one of these is still a client script, and the name it
 * declares is the client's, not the server's. Without them a screen whose only
 * reactive value was `useMediaQuery(...)` rendered its text at build time, where
 * the name is undefined, and showed nothing.
 */
const SIGNAL_COMPOSABLES = 'useMediaQuery|useDark|usePreferredDark|usePreferredLight|usePreferredReducedMotion|usePreferredContrast|useDocumentVisibility|useScrollLock'
export const SIGNAL_COMPOSABLE_CALL: RegExp = new RegExp(`\\b(?:${SIGNAL_COMPOSABLES})\\s*(?:<[^>]*>)?\\s*\\(`)
const signalFactories = new Set(`state|derived|computed|ref|reactive|signal|useModel|useReactiveProp|useLocalStorage|useSessionStorage|keptState|useCookie|useDebouncedValue|${SIGNAL_COMPOSABLES}`.split('|'))

export function componentClientSignalNames(scripts: string[]): string[] {
  const names = new Set<string>()
  const declaration = /\b(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=\s*([a-zA-Z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g

  for (const script of scripts) {
    const aliases = new Set<string>()
    const imports = [...script.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*(['"])(?:stx|@stacksjs\/stx|@stacksjs\/browser)\2/g)]
    if (imports.length > 0) {
      const code = stripCommentsAndLiterals(script)
      for (const entry of imports) {
        if (!code.startsWith('import', entry.index)) continue
        for (const specifier of entry[1].split(',')) {
          const alias = /^\s*([a-zA-Z_$][\w$]*)\s+as\s+([a-zA-Z_$][\w$]*)\s*$/.exec(specifier)
          if (alias && signalFactories.has(alias[1])) aliases.add(alias[2])
        }
      }
    }
    for (const [, name, factory] of script.matchAll(declaration)) {
      if (signalFactories.has(factory) || aliases.has(factory)) names.add(name)
    }
  }

  return [...names]
}

export async function renderComponentWithSlot(
  componentPath: string,
  props: Record<string, unknown>,
  slotContent: string,
  componentsDir: string,
  parentContext: Record<string, unknown>,
  parentFilePath: string,
  options: StxOptions,
  processedComponents: Set<string> | undefined = new Set<string>(),
  dependencies: Set<string>,
  /**
   * The client loop variables in scope where the tag stands: those of any
   * `:for` around it and of a `:for` on the tag itself. The slot is the
   * caller's markup inside that loop, but it is rendered here, away from the
   * loop, so the names have to be handed over. Defaults to the ones the
   * caller's context already carries.
   */
  clientLoopNames: readonly string[] = inheritedClientLoopNames(parentContext),
  renderMetadata?: { declaredProps: Set<string>, consumedProps?: Set<string>, reactiveProps?: string[], events?: string[] },
  /** Original tag spelling for case-sensitive file lookup; identity stays canonical. */
  lookupName: string = componentPath,
): Promise<string> {
  // Import locally to avoid circular dependency at module load time
  const { extractVariables } = await importOnce('stx/variable-extractor', () => import('./variable-extractor'))

  // Initialize processedComponents if it's undefined
  const components = processedComponents ?? new Set<string>()

  if (components.has(componentPath)) {
    // Avoid infinite recursion - only for actual self-referencing components
    // (e.g., a component that includes itself in its own template)
    return `[Circular component reference: ${componentPath}]`
  }

  // Clone the set so sibling usages of the same component are not blocked,
  // only nested (recursive) usages within this component's own subtree
  const branchComponents = new Set(components)
  branchComponents.add(componentPath)

  // Islands (#1746 Phase 1): a `client="visible|idle|interaction|media:<query>"`
  // attribute on the component tag DEFERS this component's hydration to that
  // trigger, reusing the stx-hydrate lazy-hydration runtime — its reactive
  // binding (processElement) is held back until the trigger fires instead of
  // running eagerly at page load. `client="load"` is the eager default (no-op).
  // The directive is consumed HERE: removed from props so it is neither passed
  // to the component (defineProps) nor serialized into data-stx-props.
  const clientAttr = typeof props.client === 'string' ? props.client.trim() : ''
  if ('client' in props)
    delete props.client
  const hydrateTrigger = (clientAttr && clientAttr !== 'load' && isHydrateTrigger(clientAttr)) ? clientAttr : ''

  try {
    // Helper: convert kebab-case to PascalCase
    const kebabToPascal = (str: string) => str
      .split('-')
      .map(part => part.charAt(0).toUpperCase() + part.slice(1))
      .join('')

    // Get base name without extension
    const baseName = lookupName.endsWith('.stx')
      ? lookupName.slice(0, -4)
      : lookupName

    // Find the component file
    let componentFilePath: string | null = null
    let verifiedFileStamp: string | null = null

    // First, check if this component was explicitly imported via @import
    const importedComponents = parentContext.__importedComponents as Map<string, string> | undefined
    if (importedComponents) {
      // Try various name formats
      const namesToTry = [
        baseName,
        baseName.toLowerCase(),
        kebabToPascal(baseName),
        pascalToKebab(baseName),
      ]
      for (const name of namesToTry) {
        if (importedComponents.has(name)) {
          componentFilePath = importedComponents.get(name)!
          break
        }
      }
    }

    // If not found via @import, use auto-discovery
    const triedPaths: string[] = []
    if (!componentFilePath) {
      // Generate all possible file names to try
      const fileVariants = [
        `${baseName}.stx`,
        `${kebabToPascal(baseName)}.stx`,
        `${pascalToKebab(baseName)}.stx`,
      ]
      // Remove duplicates
      const uniqueVariants = [...new Set(fileVariants)]

      // When processing a layout, search relative to the original page file FIRST
      // Page-specific components should take precedence over global componentsDir
      const originalFilePath = parentContext.__originalFilePath as string | undefined
      const searchDirs: string[] = []
      // A tag written INSIDE a package is that package's question before it is
      // the host's, exactly as in `userComponentFileExists` above (#2170).
      //
      // This resolver is the one that actually loads the file, and it was the
      // one path that never got that ranking: the ordering was added to the
      // existence check and to `componentFileCandidates`, so a package's own
      // `<Avatar>` and `<Button>` still resolved to the host application's
      // components of those names, and the package component rendered against
      // markup it was never written for (stacksjs/stx#2175). Resolution is
      // recursive below, so naming the declared roots is enough to reach
      // `src/ui/avatar/Avatar.stx`. An app component still wins the names it
      // shares with a package (stacksjs/stx#2927).
      //
      // Deliberately asked WITHOUT a project root, which restricts it to an
      // installed dependency. Passing one would also treat a file inside the
      // repository being built as "a package", and since this resolver picks
      // the file rather than only testing for one, stx's own conventional
      // roots would then outrank everything for its own sources: a native
      // fixture's `<Video>` resolved to `packages/stx/dist/native/primitives`
      // instead of the shared component, in 15 tests.
      for (const dir of packageComponentDirs(parentFilePath)) {
        if (!searchDirs.includes(dir)) searchDirs.push(dir)
      }
      // Where a converged shared component is spliced in, below. A tag inside
      // a package keeps its own package's component ahead of it: that is a
      // different question, asked by the file holding the tag.
      const packageDirCount = searchDirs.length
      // Named layer resources follow app-first precedence, even when a shared
      // page happens to have sibling components. Explicit imports stay local.
      for (const dir of options._layerComponentDirs ?? []) {
        if (!searchDirs.includes(dir)) searchDirs.push(dir)
      }

      if (originalFilePath) {
        const originalDir = path.join(path.dirname(originalFilePath), 'components')
        searchDirs.push(originalDir)
      }

      // Then search global componentsDir and parent-relative paths. A parent
      // in a framework root yields to the configured root first.
      const rootComponentsDir = options._rootComponentsDir
      if (typeof rootComponentsDir === 'string' && isInsideFrameworkComponentsDir(componentsDir, options) && !searchDirs.includes(rootComponentsDir))
        searchDirs.push(rootComponentsDir)
      if (componentsDir && !searchDirs.includes(componentsDir)) searchDirs.push(componentsDir)
      if (typeof rootComponentsDir === 'string' && !searchDirs.includes(rootComponentsDir))
        searchDirs.push(rootComponentsDir)
      const parentRelative = path.join(path.dirname(parentFilePath), 'components')
      if (!searchDirs.includes(parentRelative)) {
        searchDirs.push(parentRelative)
      }
      if (options.componentsDir && options.componentsDir !== componentsDir && !searchDirs.includes(options.componentsDir)) {
        searchDirs.push(options.componentsDir)
      }
      // A host's further component roots, in its order, ahead of every
      // convention, plugin and fallback directory (stacksjs/stx#2130).
      for (const dir of options.additionalComponentsDirs ?? []) {
        if (dir && !searchDirs.includes(dir))
          searchDirs.push(dir)
      }

      // The render target's own components: a native screen's `View`,
      // `Button` and the rest. They come after the directories the caller
      // named, so a screen can still replace one with its own, and before the
      // convention directories below, which hold a web app's components. A
      // Stacks app has a `resources/components/Button.stx`, and while the
      // primitives were searched after it, every native `<Button>` rendered
      // that web button: its markup, its classes, and none of the static
      // props the screen wrote (a bound `:testID` survived only because
      // bindings are forwarded onto whatever root a component renders).
      // Checkbox/Switch have two existing APIs. Select per invocation, never
      // from evaluated values: false checked still means the shared API.
      // Legacy value-change wins a mixed call; value alongside checked remains
      // a shared Checkbox's form submission value, not its checked state.
      // `@change` is the primitive's own alias for a value change too (see
      // event-names.ts), so `:value` with `@change` and no `checked` is the
      // primitive: reading it as the shared control turned every such
      // switch in two shipped apps into web markup that never fired.
      const checkedControl = options._nativeHostAttrs && /^(?:checkbox|switch)$/i.test(baseName)
      const eventNames = (renderMetadata?.events ?? []).map(name => name.replace(/^@/, '').split('.')[0].toLowerCase().replace(/-/g, ''))
      const usesChecked = Object.hasOwn(props, 'checked') || Boolean(renderMetadata?.reactiveProps?.includes('checked'))
      const usesValue = Object.hasOwn(props, 'value') || Boolean(renderMetadata?.reactiveProps?.includes('value'))
      const sharedCheckedUsage = !eventNames.includes('valuechange')
        && (usesChecked || (eventNames.includes('change') && !usesValue))
      // A value model (also expanded from v-model:value) is the shared field's
      // explicit API. An input listener is ambiguous: existing native callers
      // read $event.text, while shared callers receive a scalar. Keep those
      // calls primitive unless the author explicitly imports the shared file.
      const textInput = options._nativeHostAttrs && /^textinput$/i.test(baseName)
      const sharedTextInputUsage = eventNames.includes('update:value') && !eventNames.includes('input')
      // The shared Video API names its media URL `src`. Keep the primitive's
      // `source` API (including object payloads) and mixed calls unchanged.
      // Select from authored bindings, not their current value: an empty or
      // initially undefined src must not change the selected implementation.
      // The shared adapter emits web media names. Native-only aliases (for
      // example @progress instead of @timeupdate) keep their primitive path.
      const video = options._nativeHostAttrs && /^video$/i.test(baseName)
      const image = options._nativeHostAttrs && /^image$/i.test(baseName)
      const sharedImageUsage = usesSharedImageApi([...Object.keys(props), ...renderMetadata?.reactiveProps ?? []], renderMetadata?.events, props)
      const usesSrc = Object.hasOwn(props, 'src') || Boolean(renderMetadata?.reactiveProps?.includes('src'))
      const usesSource = Object.hasOwn(props, 'source') || Boolean(renderMetadata?.reactiveProps?.includes('source'))
      const sharedVideoUsage = video && (usesSrc || usesSource) && (renderMetadata?.events ?? []).every(event =>
        /^(?:play|pause|ended|timeupdate|loadedmetadata|loadstart|error)$/.test(event.replace(/^@/, '').split('.')[0]),
      )
      // Button's desktop API has converged (#2091): the shared component names
      // its words with `title` when neither a label nor slot content does, and
      // forwards `symbol` and `iconOnly` to the host, with the maintained iOS
      // gate asserting the words survive on a device
      // (SharedControlsUITests.testDesktopButtonApiKeepsItsWords). Those three
      // shapes used to keep the primitive because resolving them to the shared
      // label/slot API silently erased their words.
      //
      // A host-drawn VARIANT has not converged. The shared component implements
      // primary, secondary, outline, ghost and danger; `toolbar` is the host's
      // own control, so resolving it here would quietly draw a primary button
      // where the author asked for a toolbar one. Only a written-out variant is
      // read: a bound one is the shared component's own idiom, and the host
      // variant is a static design choice rather than something a signal picks.
      const sharedButtonVariants = new Set(['', 'primary', 'secondary', 'outline', 'ghost', 'danger'])
      const buttonVariant = typeof props.variant === 'string' ? props.variant.trim().toLowerCase() : ''
      const nativeButtonUsage = options._nativeHostAttrs && /^button$/i.test(baseName)
        && !sharedButtonVariants.has(buttonVariant)
      // Whether this name has a shared counterpart at all, separately from
      // which of the two this call selected: both answers are a decision about
      // the render target, and both have to reach the file.
      const nameHasSharedCounterpart = options._targetComponentFallbackNames?.some(name => name.toLowerCase() === baseName.toLowerCase()) ?? false
      const targetIsFallback = nameHasSharedCounterpart
        && (!checkedControl || sharedCheckedUsage)
        && (!textInput || sharedTextInputUsage)
        && (!video || sharedVideoUsage)
        && (!image || sharedImageUsage)
        && !nativeButtonUsage
      for (const dir of targetIsFallback ? [] : options._targetComponentDirs ?? []) {
        if (dir && !searchDirs.includes(dir))
          searchDirs.push(dir)
      }

      // Also search common project component directories as fallbacks. Root these
      // at the CONFIGURED project root (and the rendered file), never process.cwd()
      // — otherwise resolution depends on where the process was launched and can
      // disagree with userComponentFileExists() about which file a tag resolves to.
      // The convention dirs only apply within an explicitly configured root.
      const configuredRoot = typeof options.root === 'string' ? path.resolve(options.root) : undefined
      const resolveBase = configuredRoot ?? path.dirname(parentFilePath)
      const fallbackDirs: string[] = []
      if (configuredRoot) {
        // Canonical Stacks project components dir. Without this, a tag referenced
        // from a *nested* view (e.g. resources/views/products/index.stx) only
        // searched its own `<viewDir>/components` and the global componentsDir, so
        // project-level components in `resources/views/components` resolved for root
        // views but 404'd for any view in a subdirectory.
        fallbackDirs.push(path.resolve(configuredRoot, 'resources/views/components'))
        // Legacy scaffold location (pre-`resources/views/` move).
        fallbackDirs.push(path.resolve(configuredRoot, 'resources/components'))
        fallbackDirs.push(path.resolve(configuredRoot, 'src/components'))
        fallbackDirs.push(path.resolve(configuredRoot, 'components'))
      }
      // Built-in STX components (e.g., StxLink) — always available, cwd-independent.
      // Native primitives are searched last via `options._nativePrimitivesFallback`
      // (configured by loadStxConfig when nativePrimitives !== false) so app and
      // component-package files always take precedence.
      fallbackDirs.push(path.resolve(import.meta.dir, 'components'))
      for (const fallback of fallbackDirs) {
        if (!searchDirs.includes(fallback)) {
          searchDirs.push(fallback)
        }
      }
      // A target decision is RESOLVED by the predicates above, not merely
      // suggested by them (stacksjs/stx#2175).
      //
      // They read this call's own props and events and choose between the
      // shared component and the render target's own primitive. Re-entering
      // the ordinary name search afterwards let a third thing answer, because
      // both of those live below every project directory. An app whose web
      // dashboard had a `Dashboard/UI/Button.stx` got that on its native
      // screens: markup the native compiler cannot render, 71
      // unknown-class/unknown-icon diagnostics, and nothing naming the cause.
      // Before these shapes converged (#2091) they never reached the search at
      // all -- they were pinned to the primitive -- which is why the regression
      // arrived with the convergence rather than with any ordering change.
      //
      // Both answers are treated the same way, because the defect is the same
      // in both directions: a `variant="toolbar"` button is the host's own
      // control and selects the primitive, and that selection was being
      // intercepted by the identical nested file.
      //
      // An override is still an override: a file the app itself named
      // `Button.stx`, sitting in one of its component roots, wins as it always
      // did. What no longer wins is a file of that name reached by descending
      // into subdirectories, because a Dashboard's button is the Dashboard's
      // and reading it as the app's `<Button>` is the whole defect. An explicit
      // `@import` outranks all of this, and nothing here touches the web path
      // or any name outside `_targetComponentFallbackNames` -- a primitive with
      // no shared counterpart, `View` or `Text`, keeps the order it had.
      if (nameHasSharedCounterpart) {
        // The shared half resolves to the component LIBRARY's roots when they
        // are known, not to every plugin directory. A Stacks app lists the
        // framework's own `resources/components` ahead of the library on
        // purpose, and resolution walks subdirectories, so a nested
        // `Dashboard/UI/Button.stx` answered first and the app got web markup
        // on a native screen again (stacksjs/stx#2177). Falls back to the full
        // plugin list when no component package is registered, which is the
        // only case where that list IS the library.
        const componentPackageDirs = ((options as any)._componentPackageDirs as unknown[] | undefined ?? [])
          .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0)
        const selected = (targetIsFallback
          ? (componentPackageDirs.length ? componentPackageDirs : ((options as any)._pluginComponentDirs as unknown[] | undefined ?? []))
          : (options._targetComponentDirs ?? []))
          .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0)
        if (selected.length) {
          // The selected directories are not themselves an app override, and
          // the primitive one is already in the list by this point, so asking
          // whether the app names this component has to exclude them.
          const hostDirs = searchDirs.slice(packageDirCount)
            .map(dir => path.isAbsolute(dir) ? dir : path.resolve(resolveBase, dir))
            .filter(dir => !selected.includes(dir))
          const overrideKey = `${baseName}\0${hostDirs.join('\0')}`
          let overridden = convergedOverrideCache.get(overrideKey)
          if (overridden === undefined) {
            overridden = false
            for (const dir of hostDirs) {
              for (const variant of uniqueVariants) {
                if (await fileExists(path.join(dir, variant))) {
                  overridden = true
                  break
                }
              }
              if (overridden)
                break
            }
            convergedOverrideCache.set(overrideKey, overridden)
          }
          if (!overridden) {
            for (const dir of selected) {
              const at = searchDirs.indexOf(dir)
              if (at >= 0)
                searchDirs.splice(at, 1)
            }
            // When the predicates explicitly selected the native primitive
            // (`!targetIsFallback`), it must also win inside a component
            // package like `@stacksjs/components` (`app-frame/SidebarRow.stx`
            // rendering `<Image :src="..." />` without web `alt`), ahead of the
            // package's own `src/ui/` shared web components.
            searchDirs.splice(targetIsFallback ? packageDirCount : 0, 0, ...selected)
          }
        }
      }

      // Plugin-registered component directories (e.g. `@stacksjs/components`'s
      // `src/ui/` exposed by a stx plugin shim). Populated by config.ts when
      // each plugin is loaded; consume it here so `<Notification>` etc. resolve
      // out of installed packages without forcing the project to copy or
      // re-export them.
      //
      // Searched LAST, after every project location. A plugin supplies a
      // default; a component the project actually wrote must win over it.
      // While these were searched first, a project holding its own
      // `resources/components/AppShell.stx` still rendered the plugin's copy,
      // and the symptom was baffling: the plugin file's relative includes
      // failed against a directory the author had never written.
      const pluginDirs = (options as any)._pluginComponentDirs
      if (Array.isArray(pluginDirs)) {
        for (const dir of pluginDirs) {
          if (typeof dir === 'string' && !searchDirs.includes(dir))
            searchDirs.push(dir)
        }
      }

      // Framework defaults, searched last: the app overrides by name, and
      // anything it does not define falls back here. Mirrors
      // `fallbackLayoutsDir`.
      if (options.fallbackComponentsDir && !searchDirs.includes(options.fallbackComponentsDir))
        searchDirs.push(options.fallbackComponentsDir)

      // Shared implementations graduate one name at a time. Retain the target
      // primitive when no app/plugin/default component provides that name.
      if (targetIsFallback) {
        for (const dir of options._targetComponentDirs ?? []) {
          if (dir && !searchDirs.includes(dir)) searchDirs.push(dir)
        }
      }

      // The native primitives, as the web's components of last resort.
      const primitiveFallback = options._nativePrimitivesFallback
      if (primitiveFallback && !primitiveFallback.except.some(name => name.toLowerCase() === baseName.toLowerCase()) && !searchDirs.includes(primitiveFallback.dir))
        searchDirs.push(primitiveFallback.dir)

      const normalizedSearchDirs = [...new Set(searchDirs.map((dir) => {
        if (!dir)
          return dir

        return path.isAbsolute(dir)
          ? dir
          : path.resolve(resolveBase, dir)
      }))]
      searchDirs.length = 0
      searchDirs.push(...normalizedSearchDirs)

      const resolutionCacheKey = `${baseName}\0${parentFilePath}\0${normalizedSearchDirs.join('\0')}`
      const cachedResolution = componentResolutionCache.get(resolutionCacheKey)
      if (cachedResolution) {
        const stamp = fileStamp(cachedResolution)
        if (stamp) {
          componentFilePath = cachedResolution
          verifiedFileStamp = stamp
        }
        else {
          componentResolutionCache.delete(resolutionCacheKey)
        }
      }

      // If path starts with ./ or ../, resolve from current template directory
      if (!componentFilePath && (baseName.startsWith('./') || baseName.startsWith('../'))) {
        componentFilePath = path.resolve(path.dirname(parentFilePath), `${baseName}.stx`)
        triedPaths.push(componentFilePath)
      }
      else if (!componentFilePath) {
        // Search in all directories with all naming variants
        for (const dir of searchDirs) {
          if (!dir) continue
          for (const variant of uniqueVariants) {
            const tryPath = path.join(dir, variant)
            triedPaths.push(tryPath)
            if (await fileExists(tryPath)) {
              componentFilePath = tryPath
              break
            }
          }
          if (componentFilePath) break

          // Also search subdirectories recursively. Components routinely live
          // in nested folders (e.g. `components/Dashboard/UI/PageLayout.stx`),
          // and limiting the walk to a single level meant only direct children
          // of `componentsDir` could be auto-resolved by tag name. Walking the
          // tree (with a depth cap to keep pathological layouts from blowing
          // up startup time) lets `<PageLayout />` find the right file without
          // forcing every page to add an explicit import.
          if (!componentFilePath) {
            try {
              const fs = await import('node:fs')
              const dirStat = fs.statSync(dir, { throwIfNoEntry: false })
              if (!dirStat?.isDirectory()) continue

              const MAX_DEPTH = 8
              const stack: Array<{ path: string, depth: number }> = [{ path: dir, depth: 0 }]
              while (stack.length > 0 && !componentFilePath) {
                const current = stack.pop()!
                if (current.depth >= MAX_DEPTH) continue
                let entries: import('node:fs').Dirent[]
                try {
                  entries = fs.readdirSync(current.path, { withFileTypes: true })
                }
                catch {
                  continue
                }
                for (const entry of entries) {
                  if (!entry.isDirectory()) continue
                  // Skip dirs that are unlikely to hold STX components and that
                  // can be huge (node_modules) or hidden (dotdirs).
                  if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
                  const subDir = path.join(current.path, entry.name)
                  for (const variant of uniqueVariants) {
                    const tryPath = path.join(subDir, variant)
                    triedPaths.push(tryPath)
                    if (await fileExists(tryPath)) {
                      componentFilePath = tryPath
                      break
                    }
                  }
                  if (componentFilePath) break
                  stack.push({ path: subDir, depth: current.depth + 1 })
                }
              }
            }
            catch {
              // Ignore directory read errors
            }
          }
          if (componentFilePath) break
        }
      }

      if (componentFilePath)
        componentResolutionCache.set(resolutionCacheKey, componentFilePath)
    }

    // Check if component exists (skip redundant stat when resolution cache already verified stamp)
    if (!componentFilePath || (!verifiedFileStamp && !await fileExists(componentFilePath))) {
      reportUnresolvedComponent(componentPath, parentFilePath, triedPaths)
      return unresolvedComponentMarkup(componentPath)
    }

    // Track this component as a dependency
    dependencies.add(componentFilePath)

    // Check if the component is cached
    let componentContent: string
    const currentStamp = verifiedFileStamp ?? fileStamp(componentFilePath)
    // A cached component is trusted only while the file still has the size and
    // mtime it was read with. The dev watcher clears these caches on a change,
    // but a file written twice in quick succession (a stub, then the real
    // component) can be read between the two events, and then nothing was left
    // to say it had changed: the page kept rendering the stub until the file
    // was touched again.
    if (componentsCache.has(componentFilePath) && componentStamps.get(componentFilePath) === currentStamp) {
      componentContent = componentsCache.get(componentFilePath)!
    }
    else {
      // Read the file
      try {
        // Stamped BEFORE the read: a write that lands in between leaves a stale
        // stamp, so the next request reads again rather than trusting the content.
        const stamp = currentStamp || fileStamp(componentFilePath)
        componentContent = normalizeVueSetupScripts(await Bun.file(componentFilePath).text(), componentFilePath)
        // Cache for future use
        componentsCache.set(componentFilePath, componentContent)
        componentStamps.set(componentFilePath, stamp)
      }
      catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error)
        reportUnresolvedComponent(componentPath, parentFilePath, [componentFilePath], message)
        return unresolvedComponentMarkup(componentPath)
      }
    }

    const sourceMeta = getComponentSourceMeta(componentContent)

    // Keep the caller-side renderer aware of which attributes are the
    // component's API. This lets unknown DOM/data/ARIA attrs fall through
    // without leaking props such as `variant` onto the root element.
    if (renderMetadata) {
      for (const propName of new Set([...Object.keys(props), ...renderMetadata.reactiveProps ?? []])) {
        const normalized = propName.toLowerCase()
        const isAriaOrData = normalized.startsWith('aria-') || normalized.startsWith('data-')
        let check = sourceMeta.propChecks.get(propName)
        if (!check) {
          const escaped = propName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          const consumed = new RegExp(`\\$props\\s*(?:\\.\\s*${escaped}\\b|\\[\\s*['"]${escaped}['"]\\s*\\])`).test(componentContent)
            || new RegExp(`\\buseReactiveProp\\s*\\(\\s*['"]${escaped}['"]`).test(componentContent)
          check = {
            // aria-*/data-* fall through to the root by default even when the
            // template writes them on inner elements; only an explicit prop
            // read ($props['aria-...'] / useReactiveProp('aria-...')) claims
            // them as component-consumed API (#2358).
            declared: isAriaOrData ? consumed : new RegExp(`\\b${escaped}\\b`).test(componentContent),
            consumed,
          }
          sourceMeta.propChecks.set(propName, check)
        }
        if (check.declared)
          renderMetadata.declaredProps.add(propName)
        if (check.consumed)
          renderMetadata.consumedProps?.add(propName)
      }
    }

    // A prop the caller binds (`:label="row.title"`, a :for's row) lives on the
    // client, and defineProps() does not follow it: such a component rendered a
    // stale value or, on a native screen and in a loop, nothing, with no word
    // of why. Say so.
    if (renderMetadata?.reactiveProps?.length && /\bdefineProps\s*(?:<[^>]*>)?\s*\(/.test(componentContent)) {
      for (const propName of renderMetadata.reactiveProps) {
        if (SNAPSHOT_PROP_EXEMPT.has(propName) || renderMetadata.consumedProps?.has(propName)) continue
        if (new RegExp(`\\buse(?:ReactiveProp|Model)\\s*\\(\\s*['"]${propName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(componentContent)) continue
        const key = `${componentFilePath}\0${propName}`
        if (snapshotPropWarnings.has(key)) continue
        snapshotPropWarnings.add(key)
        console.warn(`[stx] ${path.basename(componentFilePath)} reads \`${propName}\` with defineProps(), which is not live, but ${path.basename(parentFilePath)} binds it (:${propName}): the value can arrive empty or stale (on a native screen, and for a :for's rows, it does not arrive at all). Read it with useReactiveProp('${propName}').`)
      }
    }

    // Lazily filter internal variables from parent context so static-slot
    // `componentRenderCache` hits avoid cloning the entire caller context (#1945).
    let filteredParentContextCache: Record<string, unknown> | null = null
    const getFilteredParentContext = (): Record<string, unknown> => {
      if (filteredParentContextCache)
        return filteredParentContextCache
      const filtered: Record<string, unknown> = {}
      for (const [key, val] of Object.entries(parentContext)) {
        if (!key.startsWith('__') || COMPONENT_INTERNAL_KEYS_TO_PRESERVE.has(key)) {
          filtered[key] = val
        }
      }
      filteredParentContextCache = filtered
      return filtered
    }
    /*
     * The caller's loop variables, for every caller-side pass below.
     *
     * `<Card :for="tile in tiles()"><Text :text="tile.label" /></Card>`: the
     * slot is inside the loop, but by the time it is rendered here the `:for`
     * is an attribute of a tag that no longer exists, so no pass can find it
     * by looking at the markup. Every pass then judged `tile` by the server
     * alone, and an app that auto-imports a global called `tile` -- or a page
     * whose context has one -- had the binding evaluated against that value
     * and dropped. Handed over in the context, the names shadow the server's
     * here exactly as a loop around ordinary markup does.
     */
    const callerLoopScope: Record<string, unknown> = clientLoopNames.length > 0
      ? { [CLIENT_LOOP_NAMES_KEY]: [...clientLoopNames] }
      : {}

    // A script authored by the caller belongs to the caller's reactive scope,
    // not to the component receiving its slot. Leaving it in `slotContent`
    // sends it through the component's nested `skipSignalsRuntime` pass, where
    // it can be stripped or registered against the component scope. The page
    // then renders bindings such as `{{ search }}` without the state that owns
    // them. Hoist executable caller scripts out of the slot and append them to
    // the expanded component so the parent page's final script pass compiles
    // them with the parent file path and scope.
    // An `@include` written by the caller belongs to the CALLER's file, the
    // same way the caller's `<script>` does.
    //
    // `processComponents` runs before `processIncludes` in the pipeline, so a
    // layout that writes
    //
    //     <AppShell>
    //       @include('../components/nav')
    //     </AppShell>
    //
    // handed the raw directive to the component, which then resolved
    // `../components/nav` against ITS OWN directory. Every such include failed
    // with an ENOENT naming a path the author never wrote — and because
    // include failures render in place, the page came back as a wall of error
    // banners where the navigation, header, and footer should have been.
    //
    // Expanding here, against `parentFilePath`, resolves the path the author
    // meant. Guarded on the directive actually being present so the common
    // case — slot content with no includes — costs one substring check.
    let callerSlotContent = slotContent
    if (slotContent.includes('@include')) {
      const { processIncludes } = await importOnce('stx/includes', () => import('./includes'))
      callerSlotContent = await processIncludes(
        slotContent,
        parentContext,
        parentFilePath,
        options,
        dependencies,
      )
    }

    /*
     * A component tag in slot content belongs to the CALLER's subtree too, and
     * that is what makes a component usable inside itself.
     *
     * `<Box><Box>deep</Box></Box>` rendered as
     * `[Circular component reference: box]`. The recursion guard is keyed by
     * name and cloned per branch, which blocks a component whose own template
     * references itself -- the thing it is for -- but slot content is not the
     * component's template. It is the caller's markup, handed over, so the
     * outer Box is not an ancestor of the inner one in any meaningful sense.
     *
     * The symptom was a text marker where the content should be, with no
     * error, and it hit the most ordinary layouts there are: a Card in a Card,
     * a list inside a list, a View inside a View. Found while giving the
     * native target the primitives it needs, where nesting a View is the first
     * thing anyone writes.
     *
     * Expanded here against the caller's set, which is the same decision
     * already made above for `@include` and below for `{{ }}`. The component's
     * own pass runs over the expanded output afterwards and finds no tags left
     * in the slot region, so nothing is done twice.
     */
    if (callerSlotContent.includes('<')) {
      const { hasPotentialComponentTag, processComponents } = await importOnce('stx/component-renderer', () => import('./component-renderer'))
      if (hasPotentialComponentTag(callerSlotContent)) {
        const slotComponentContext: Record<string, unknown> = { ...parentContext, __processedComponents: components, ...callerLoopScope }
        callerSlotContent = await processComponents(
          callerSlotContent,
          slotComponentContext,
          parentFilePath,
          options,
          dependencies,
        )
        // What those components left as `{{ }}` for the client was recorded on
        // this copy. Handed back, so the caller's pass below and every pass
        // after it leave them alone: otherwise a component inside another's
        // slot had its `{{ title() }}` evaluated in the caller's scope, where
        // the name is undefined, and rendered empty. On a native screen every
        // element is a component (View, Text), so that was every component's
        // text binding.
        const recorded = slotComponentContext.__stx_preserved_client_expressions
        if (Array.isArray(recorded) && recorded.length > 0) {
          parentContext.__stx_preserved_client_expressions = [...new Set([
            ...(Array.isArray(parentContext.__stx_preserved_client_expressions) ? parentContext.__stx_preserved_client_expressions as string[] : []),
            ...recorded as string[],
          ])]
        }
      }
    }

    /*
     * The caller's `{{ }}` belong to the CALLER's scope, the same way their
     * `<script>` and their `@include` above do (stacksjs/stx#2046).
     *
     * Slot content was substituted into the component and interpolated with
     * the COMPONENT's context, so every name the component happens to declare
     * shadowed the caller's. `<Button>` alone declares label, loading,
     * disabled, type, size, variant and className -- ordinary names for a page
     * to use -- and the collision is silent in both directions:
     *
     *   {{ label }}                 the component's '' instead of the caller's
     *   {{ loading() ? a : b }}     calls the component's BOOLEAN, throws, ''
     *
     * The second is the reported shape, and it is the worse one: the natural
     * spelling for a state-dependent button label rendered a button with no
     * text and no accessible name, while the same expression on a native
     * `<button>` in the same file worked. The difference was never the
     * expression; it was whose scope evaluated it.
     *
     * Resolved here against `parentContext`, so a caller's server value
     * resolves and a caller's signal is left as a literal `{{ }}` for the
     * runtime -- which is exactly what the native element does.
     */
    const callerPreservedExpressions: string[] = []
    if (slotContentHasExpressions(callerSlotContent)) {
      const { processExpressions: resolveCallerExpressions } = await importOnce('stx/expressions', () => import('./expressions'))
      /*
       * An unknown gate means PRESERVE, not evaluate.
       *
       * `__stx_signals_gate` is set by whoever rendered the caller's template.
       * A direct `renderComponentWithSlot` call -- the component tests, and any
       * embedder -- passes a bare context where it is undefined, and treating
       * that as "no signals here" would resolve `{{ total() }}` to nothing and
       * blank the slot, which is the very failure this change is removing.
       * Leaving an expression alone is always recoverable; evaluating one that
       * belonged to the client is not.
       */
      const callerExpressionContext = parentContext.__stx_signals_gate === undefined
        ? { ...parentContext, __stx_signals_gate: true, ...callerLoopScope }
        : clientLoopNames.length > 0 ? { ...parentContext, ...callerLoopScope } : parentContext
      callerSlotContent = resolveCallerExpressions(callerSlotContent, callerExpressionContext, parentFilePath)

      /*
       * What the caller's pass deliberately LEFT as `{{ }}` is a caller signal,
       * bound by the runtime. The component's own expression pass runs over the
       * expanded output next and would evaluate it a second time -- against the
       * component's context, where the name is a prop rather than a signal, so
       * `loading()` calls a boolean and throws. Naming them here is what stops
       * the second pass touching them; `processExpressions` honours this set
       * before anything else.
       */
      for (const match of callerSlotContent.matchAll(/\{\{([\s\S]*?)\}\}/g))
        callerPreservedExpressions.push(match[1].trim())
    }

    /*
     * The same for the caller's bound component props.
     *
     * Slot markup is placed into this component's template before its child
     * components are drawn, so a `<Field :value="title" />` the caller wrote
     * is resolved in this component's context, where `title` may be this
     * component's prop (a Modal's). When the caller's client script declares
     * `title`, the caller means that signal. Recorded here by expression, so
     * the component renderer leaves exactly these bindings for the browser
     * while the component's own template keeps its props.
     */
    const callerClientNames = new Set(Array.isArray(parentContext.__stx_client_declared_names)
      ? parentContext.__stx_client_declared_names as string[]
      : [])
    const callerClientBindings: string[] = []
    if (callerClientNames.size > 0 && callerSlotContent) {
      for (const tag of callerSlotContent.matchAll(/<[A-Z][\w.-]*\b([^>]*)>/g)) {
        for (const binding of tag[1].matchAll(/\s(?:v-model(?::[\w-]+)?|:[\w-]+)\s*=\s*"([^"]*)"/g)) {
          const expression = binding[1].trim()
          try {
            if (expression && freeIdentifiers(expression).some(name => callerClientNames.has(name)))
              callerClientBindings.push(expression)
          }
          catch {
            // An expression the scanner cannot read is left to the usual rules.
          }
        }
      }
    }

    const callerClientScripts: string[] = []
    let componentSlotContent = callerSlotContent
    if (callerSlotContent.includes('<script') || callerSlotContent.includes('<SCRIPT') || /<script\b/i.test(callerSlotContent)) {
      // Scan script boundaries zero-copy instead of stashing and restoring every
      // script with placeholders. Container slots filled with compiled child
      // components only carry `data-stx-owner`/`data-stx-instance` scripts and
      // hoist nothing, so skipping placeholder rewrite avoids copying hundreds
      // of KB of slot markup twice per render (#1945).
      const callerScripts = scanHtmlScriptElements(callerSlotContent)
      let removeRanges: Array<[number, number]> | null = null
      for (let i = 0; i < callerScripts.length; i++) {
        const s = callerScripts[i]!
        const attrs = s.attrs
        const type = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase()
        const executable = !type || ['module', 'text/javascript', 'application/javascript'].includes(type)
        /*
         * A component expanded in the slot above emits its own setup script,
         * stamped data-stx-owner (or data-stx-instance), right after its root.
         * That one is compiled already and binds its root by id, so it is not
         * the caller's to hoist, and it must stay where it is: inside a `:for`
         * row it is cloned with the row, and the runtime runs it for each
         * clone. Hoisted, it ended up after the slot host, every clone came up
         * with no setup, and a component in a loop inside a slot rendered its
         * raw `:class` and `{{ }}` once an `:if` mounted the host.
         */
        const instance = /\sdata-stx-(?:owner|instance)(?=[\s=/>])/i.test(` ${attrs}`)
        if (!scriptAttributes(attrs).has('server') && executable && !instance) {
          callerClientScripts.push(callerSlotContent.slice(s.start, s.end))
          if (removeRanges === null) removeRanges = []
          removeRanges.push([s.start, s.end])
        }
      }
      if (removeRanges !== null) {
        const parts = new Array<string>(removeRanges.length + 1)
        let cursor = 0
        for (let i = 0; i < removeRanges.length; i++) {
          const [start, end] = removeRanges[i]!
          parts[i] = callerSlotContent.slice(cursor, start)
          cursor = end
        }
        parts[removeRanges.length] = callerSlotContent.slice(cursor)
        componentSlotContent = parts.join('')
      }
    }

    const scopeSeq = (parentContext.__stx_scope_seq ??= {
      n: 0,
      key: scopeSequenceKey(String(parentContext.__filename ?? parentFilePath)),
    }) as { n: number, key: string }
    const componentName = projectRelative(componentPath, process.cwd())
    const identity = componentName.endsWith('.stx') ? componentName.slice(0, -4) : componentName
    const componentUid = `stx_${identity.replace(/[^a-zA-Z0-9]/g, '_')}_${++scopeSeq.n}_${scopeSeq.key}`

    // Check authored client code once per component source before a cache hit
    // can bypass the page-level validator.
    validateComponentClientScripts(sourceMeta, componentFilePath, options.strict)

    const cacheableServerComponent = sourceMeta.cacheableServerComponent
    let componentRenderCacheKey: string | null = null
    let dependencyBaseline: Set<string> | null = null
    let clientFactoryBaseline: Map<string, number> | null = null
    let sharedScriptBaseline: Set<string> | null = null
    let uidBaseline = 0
    let preservedExpressionBaseline: Set<string> | null = null

    applyComponentRenderCacheBudget(options)
    if (cacheableServerComponent && appliedComponentRenderCacheBytes > 0) {
      const serializedInput = serializeComponentRenderInput({
        props,
        slot: callerSlotContent,
        slotContext: slotCanObserveCallerContext(componentSlotContent)
          ? componentSlotCacheContext(getFilteredParentContext(), componentSlotContent)
          : undefined,
        buildMode: options.buildMode ?? '',
        shared: sharedClientScripts(parentContext) ? true : undefined,
        skipEventDirectives: options.skipEventDirectives === true,
        native: options._nativeHostAttrs === true,
        bound: [...new Set(renderMetadata?.reactiveProps ?? [])].sort(),
        clientLoopNames: [...clientLoopNames].sort(),
        layers: options._layerGraph?.layers.map(layer => layer.configFile),
        uid: componentUid,
      })
      if (serializedInput !== null) {
        const inputHash = new Bun.CryptoHasher('sha256').update(serializedInput).digest('hex')
        componentRenderCacheKey = `${componentFilePath}\0${sourceMeta.contentHash}\0${inputHash}:${serializedInput.length}`
        const cachedRender = componentRenderCache.get(componentRenderCacheKey)
        if (cachedRender) {
          for (const dependency of cachedRender.dependencies)
            dependencies.add(dependency)
          replayComponentClientFactories(parentContext, cachedRender.clientFactories)
          for (const [text, script] of cachedRender.sharedScripts)
            sharedClientScripts(parentContext)?.set(text, script)
          scopeSeq.n += cachedRender.uidsConsumed
          if (cachedRender.preservedClientExpressions.length > 0) {
            const preserved = new Set(
              Array.isArray(parentContext.__stx_preserved_client_expressions)
                ? parentContext.__stx_preserved_client_expressions as string[]
                : [],
            )
            for (const expression of cachedRender.preservedClientExpressions)
              preserved.add(expression)
            parentContext.__stx_preserved_client_expressions = [...preserved]
          }
          return cachedRender.output
        }
        dependencyBaseline = new Set(dependencies)
        clientFactoryBaseline = snapshotComponentClientFactoryCounts(parentContext)
        sharedScriptBaseline = new Set(sharedClientScripts(parentContext)?.keys())
        uidBaseline = scopeSeq.n
        preservedExpressionBaseline = new Set(
          Array.isArray(parentContext.__stx_preserved_client_expressions)
            ? parentContext.__stx_preserved_client_expressions as string[]
            : [],
        )
      }
    }

    // Parse slot content once — `$slots` lets component templates branch on
    // what the caller provided (e.g. `@if($slots.header)`), mirroring Vue.
    const { extractSlotContent } = await importOnce('stx/slots', () => import('./slots'))
    const parsedSlotContent = extractSlotContent(componentSlotContent)
    const $slots: Record<string, string> = {}
    if (parsedSlotContent.defaultSlot?.trim())
      $slots.default = parsedSlotContent.defaultSlot
    for (const [slotName, slotDef] of parsedSlotContent.namedSlots)
      $slots[slotName] = slotDef.content

    const componentContext: Record<string, unknown> = {
      ...getFilteredParentContext(),
      // Readable from the component's own `<script server>` and template.
      $uid: componentUid,
      $native: options._nativeHostAttrs === true,
      $bound: [...new Set(renderMetadata?.reactiveProps ?? [])]
        .filter(name => !['if', 'for', 'key', 'ref'].includes(name))
        .sort(),
      ...props,
      props, // Allow `props.foo` syntax in addition to just `foo`
      slot: componentSlotContent,
      $slots,
      __processedComponents: branchComponents,
      __sections: {},
      __stx_signals_gate: sourceMeta.usesSignals || slotContentHasExpressions(slotContent),
      __stx_preserved_client_expressions: [
        ...(Array.isArray(parentContext.__stx_preserved_client_expressions)
          ? parentContext.__stx_preserved_client_expressions as string[]
          : []),
        ...callerPreservedExpressions,
      ],
      __stx_caller_client_bindings: [
        ...(Array.isArray(parentContext.__stx_caller_client_bindings)
          ? parentContext.__stx_caller_client_bindings as string[]
          : []),
        ...callerClientBindings,
      ],
    }

    // Component scripts are stripped below, before their child tags are
    // processed. Register explicit component imports while the scripts are
    // still present, just as the page renderer does. Keep aliases local to
    // this component so an import cannot change a sibling's resolution.
    if (sourceMeta.hasImports) {
      componentContext.__importedComponents = new Map(componentContext.__importedComponents as Map<string, string> | undefined)
      const { processESImports } = await importOnce('stx/component-renderer', () => import('./component-renderer'))
      componentContent = await processESImports(componentContent, componentContext, componentFilePath, options, dependencies)
    }

    // The public macro supplies SSR data without running the browser script.
    // Read the instance's props, never inherited names from its caller's scope.
    applyPublicProps(componentContent, componentContext, props)

    // SFC Support: Extract <template>, <script>, and <style> sections
    let workingContent = componentContent

    // Extract the explicit Vue-style SFC wrapper, while preserving runtime
    // <template :for>, <template @if>, slot, and keyed template elements.
    const templateBlock = findSfcTemplateBlock(workingContent)
    if (templateBlock)
      workingContent = templateBlock.content.trim()

    // Reuse cached script matches when processESImports left componentContent unchanged.
    const scriptMatches = componentContent === componentsCache.get(componentFilePath)
      ? sourceMeta.scriptMatches.map(({ attrs, content }) => ['', attrs, content] as [string, string, string])
      : [...componentContent.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    const clientScripts: string[] = []
    const liftedClientScripts: Array<{ content: string, values: unknown[], authored: boolean }> = []
    /** Set when this component's own `<script server>` failed to extract. */
    let serverScriptFailure: string | null = null

    // Names this component's own `<script server>` declares; see the client
    // signal names below.
    const ownServerNames = new Set<string>()
    for (const match of scriptMatches) {
      const attrs = match[1] || ''
      let content = match[2] || ''

      const isServerScript = scriptAttributes(attrs).has('server')
      const shouldTranspile = shouldTranspileTypeScript(attrs)

      // Transpile TypeScript if needed
      if (shouldTranspile && NON_WHITESPACE_RE.test(content)) {
        content = transpileTypeScript(content)
      }

      // Extract variables ONLY from <script server> — all other scripts are client-side.
      // <script>, <script client>, <script type="module"> are all client.
      if (isServerScript && content) {
        for (const name of collectBlockDeclarations(content))
          ownServerNames.add(name)
        try {
          await extractVariables(content, componentContext, componentFilePath, {
            /*
             * Recorded so a surrounding `@errorBoundary` can show its fallback
             * instead of the empty component (stacksjs/stx#1991, ask 3).
             *
             * `extractVariables` warns and returns normally on purpose - one
             * failed script must not take the page down - so every variable in
             * the script is undefined and the component renders its markup with
             * nothing in it. That is the right default and a terrible only
             * option: the app cannot say what a failed component should look
             * like, because nothing downstream can tell a failed component from
             * an empty one.
             *
             * `unknown` is excluded for the same reason the dev boundary
             * excludes it: a server script reaching for `window`, or building
             * something browser-only, lands there, and it is the case the quiet
             * fallback exists for.
             */
            onFailure: (failure) => {
              if (failure.kind !== 'unknown')
                serverScriptFailure = failure.kind
              // A component that declared its failure fatal (an invalid input
              // it cannot render truthfully) fails the build that wrote the
              // page, as a page's own failed script does (#2035, #2324).
              if (failure.kind === 'build')
                options.onServerScriptError?.({ sourcePath: componentFilePath, kind: failure.kind, message: failure.message })
            },
          })
        }
        catch (e) {
          // Script may contain browser-only code, skip variable extraction
        }
      }

      // Preserve client scripts (non-server scripts)
      if (!isServerScript) {
        // Strip any existing signal destructuring - it will be added by the scope wrapper
        let cleanContent = content.replace(/^\s*const\s*\{[^}]+\}\s*=\s*window\.stx\s*;?\s*\n?/gm, '')
        // Interpolate `{{ name }}` references in the client script body against
        // the server-script's extracted exports. SFCs use this to bridge
        // server-side prop normalization into client code (e.g.
        // `const duration = {{ duration }}` in `<script client>`). Without
        // this substitution the literal `{{ ... }}` survives into the
        // emitted <script> tag and crashes with `Unexpected token '{'`.
        //
        // Must use the JS-aware interpolator, NOT processExpressions: this is a
        // script body, not HTML. processExpressions HTML-escapes its output, so
        // any interpolated value containing a quote emitted `&quot;` into the
        // JS — `const cls = &quot;foo&quot;;` — and the whole client bundle died
        // with `Unexpected token '&'`. That broke every @stacksjs/components
        // component that seeds a client signal from a server prop (Dialog,
        // Drawer, Tabs, Notification, …). interpolateScriptExpressions emits
        // JSON.stringify(value) for `{{ }}` (strings become valid JS literals),
        // raw String(value) for `{!! !!}`, and leaves unresolved expressions
        // alone for the client runtime — the same rules the page-level path in
        // process.ts already applies to non-component scripts. See #1757.
        // The gate must cover BOTH markers. Checking only `{{`/`}}` meant a
        // client script whose sole interpolation was `{!! expr !!}` skipped
        // interpolation entirely and emitted the raw marker into the JS —
        // `const e = {!! JSON.stringify(x) !!};` — another syntax error.
        const hasMustache = cleanContent.includes('{{') && cleanContent.includes('}}')
        const hasRawMarker = cleanContent.includes('{!!') && cleanContent.includes('!!}')
        const liftedValues: unknown[] = []
        let liftedContent = cleanContent
        let authored = true
        if (hasMustache || hasRawMarker) {
          liftedContent = interpolateScriptExpressions(cleanContent, componentContext, componentFilePath, liftedValues, () => { authored = false })
          cleanContent = interpolateScriptExpressions(cleanContent, componentContext, componentFilePath)
        }
        liftedClientScripts[clientScripts.length] = { content: liftedContent, values: liftedValues, authored }
        // Remove ts/lang attributes from output since it's now JavaScript
        const cleanAttrs = attrs.replace(/\s*\bts\b/g, '').replace(/\s*\blang\s*=\s*["']?(ts|typescript)["']?/gi, '')
        clientScripts.push(`<script${cleanAttrs}>${cleanContent}</script>`)
      }
    }

    // Extract <style> content if present.
    //
    // Searched with the component's scripts stashed out, because a style tag
    // NAMED inside a script - in a comment, or in a string - is not a style
    // element. Matched against the raw source, the name was read as the start
    // of the component's stylesheet and everything from there to the real
    // closing tag was hoisted: the template went with it, and the server
    // script's own source shipped into the page as visible text. Silent, and
    // triggered by nothing more than a comment explaining how style blocks
    // work. See stacksjs/stx#2005.
    const styles = await readComponentStyles(componentContent, componentFilePath, { dependencies, native: options._nativeHostAttrs })
    let preservedStyle = styles.map(({ attributes, css, shared }) => {
      const rendered = interpolateStyleExpressions(css, componentContext, componentFilePath)
      return `<style${attributes}${shared ? ' data-stx-shared-style' : ''}>${rendered.replace(/<(?=\/style\b)/gi, '\\3C ')}</style>`
    }).join('\n')
    const hasScopedStyle = styles.some(style => /\bscoped\b/i.test(style.attributes))

    // Remove the complete authored elements. A quoted closing-tag string in
    // an opening tag must not leave the rest of a script or style in the body.
    let templateContent = stripRawTextElements(workingContent, styles.length > 0 || options._nativeHostAttrs === true)

    // Absorb `@push('styles')...@endpush` blocks from the component body.
    // Components author CSS this way when they want it hoisted to the
    // page's <head>; the page-level @push processor (process.ts:495,
    // 747) does that hoisting at the top level. Component rendering
    // doesn't reach that pass — without this absorb step the inner
    // <style> gets stripped above but the bare `@push('styles')` /
    // `@endpush` markers leak through to the page as literal text.
    // Strip the markers; pull any `<style>` content out and merge it
    // into the component's preservedStyle so the rules still apply.
    {
      const pushStyleRe = /@push\s*\(\s*['"]styles['"]\s*\)([\s\S]*?)@endpush/gi
      const collectedStyles: string[] = []
      templateContent = templateContent.replace(pushStyleRe, (_full, inner) => {
        const styleInPush = (inner as string).match(/<style\b([^>]*)>([\s\S]*?)<\/style>/i)
        if (styleInPush)
          collectedStyles.push(`<style${styleInPush[1]}>${styleInPush[2]}</style>`)
        return ''
      })
      // Also strip any other `@push('<name>')...@endpush` blocks (e.g.
      // scripts) so their wrappers don't leak — content is dropped at
      // this level; if needed, plumb a `stacks` reference through
      // renderComponentWithSlot in a follow-up.
      templateContent = templateContent.replace(/@push\s*\(\s*['"][^'"]+['"]\s*\)[\s\S]*?@endpush/gi, '')
      if (collectedStyles.length > 0)
        preservedStyle = `${preservedStyle}${collectedStyles.join('\n')}`
    }

    // Find and replace any direct references to {{ text || slot }} with the actual value
    if (slotContent && templateContent.includes('{{ text || slot }}')) {
      // Use callback to avoid $-interpretation in slot content
      templateContent = templateContent.replace(/\{\{\s*text\s*\|\|\s*slot\s*\}\}/g, () => slotContent)
    }

    // Process slots using the new slots module (supports named and scoped slots)
    // (slot content was already parsed once for `$slots` above)
    const { applySlots } = await importOnce('stx/slots', () => import('./slots'))
    const { defaultSlot, namedSlots } = parsedSlotContent

    /*
     * Only signal components introduce a registered scope boundary.
     *
     * `onMount` and `onDestroy` count, which they did not before
     * stacksjs/stx#2036. A component whose client script uses nothing but a
     * lifecycle hook got no boundary at all, so its hooks went to the runtime's
     * GLOBAL mount queue -- a list with no link to any element -- and the
     * DOMContentLoaded handler ran them unconditionally. A component behind a
     * false `:if` therefore mounted with its markup absent, and nothing could
     * ever destroy it, so being mounted could not be used as an open state:
     * three gated modal shells each locked body scroll and claimed Escape
     * before anything was opened.
     *
     * The same two names are already in `SIGNAL_API_RE` (signal-processing.ts),
     * which decides the identical question for a page or layout script. The two
     * lists disagreeing is what made this reachable from a component and not
     * from a page.
     */
    /*
     * A native screen gives every component with a client script a boundary.
     * The other path, `stx.mount()`, finds its root by the script's place in
     * the DOM, and a native tree has no scripts in it: a component that only
     * read a store (`useStore('cart').count`) or held plain functions drew
     * its bindings empty and its buttons dead.
     */
    // A plain-script component can receive reactive caller handlers without
    // any mustache expressions (a confirmation panel with two buttons). Give
    // that component the maintained scope too: otherwise its static event
    // pass captures the caller's @click in the component's local script,
    // where the handler is undefined. Its own handlers still need that scope.
    const callerEvents = parentContext.__stx_signals_gate === true
      && /\s(?:@[\w:.-]+|x-on:[\w:.-]+)\s*=/.test(componentSlotContent)
    const clientSignalNames = componentClientSignalNames(clientScripts)
    const hasSignalScripts = clientSignalNames.length > 0 || (clientScripts.length > 0 && hasReactiveDirectives(templateContent)) || (options._nativeHostAttrs === true && clientScripts.length > 0) || (callerEvents && clientScripts.length > 0) || clientScripts.some(s =>
      /\b(?:state|derived|effect|ref|useRef|reactive|computed|watch|watchEffect|useModel|useReactiveProp|onMount|onDestroy|defineProps|withDefaults|defineEmits|defineExpose|defineSlots)\s*(?:<[^<>()]*>)?\s*\(/.test(s),
    )
    const projectRefs = (content: string) => hasSignalScripts ? markProjectedRefs(content, componentUid) : content
    // Apply slots to the template (handles named slots, scoped slots, and default slots)
    const projectedSlots = new Map([...namedSlots].map(([name, slot]) => [name, {
      ...slot,
      content: projectRefs(slot.content),
    }]))
    templateContent = await applySlots(templateContent, hasSignalScripts ? markProjectedSlotRoots(projectRefs(defaultSlot), componentUid) : defaultSlot, projectedSlots, componentContext, hasSignalScripts ? componentUid : '')

    // Entity decoding used to happen here, over every string in the component's
    // context, on the theory that a value which "looks like HTML" must have been
    // escaped on its way in. It undid escaping the application had done on
    // purpose: a component that rendered `&lt;script&gt;` - because it had
    // carefully escaped somebody's issue body, README or comment - had it turned
    // back into `<script>` before the page was written, and stx then wrapped the
    // resurrected tag in its scoped-script runtime and ran it. Any application
    // rendering user text through a component had a stored cross-site scripting
    // hole it could not close from its own code.
    //
    // The real need was narrower: a *static* attribute is HTML source, so
    // `<Card title="Tom &amp; Jerry" />` has to arrive as `Tom & Jerry`. That
    // decoding now happens where the attribute is parsed, on attribute values
    // only, and nothing decodes a value again afterwards.

    // Check if component has signal scripts - if so, skip event directive processing
    // because the runtime will handle @click, @keydown etc. via processElement()
    // Client names from the scopes around this one travel down so that slot
    // content keeps `{{ signal() }}` for the browser. They are not this
    // component's names, though: one its own server script declares is its
    // own, and its template means that value. Inherited unfiltered, a host's
    // client `title` (NativeSheet's) left a child's `{{ title }}` (Video's
    // aria-label) unrendered, and the browser, which has no such name in the
    // child's scope, showed the braces. A name the component redeclares on the
    // client still counts: that is the reactive-prop shadowing case.
    const inheritedClientSignalNames = (Array.isArray(componentContext.__stx_client_signal_names)
      ? componentContext.__stx_client_signal_names as string[]
      : []).filter(name => !ownServerNames.has(name))
    if (clientSignalNames.length > 0 || inheritedClientSignalNames.length > 0)
      componentContext.__stx_client_signal_names = [...new Set([...inheritedClientSignalNames, ...clientSignalNames])]
    else
      delete componentContext.__stx_client_signal_names

    // Every name this component's own client script declares is the client's
    // in its template, as a page's are in the page's (component-renderer.ts).
    // The scan there reads the template it is given, and this component's
    // scripts were taken out of it above, so it never saw them: SearchFilter's
    // `const query = state('')` bound as `<Input v-model:value="query" />` was
    // evaluated against the render context's `query` (the request's), and the
    // box showed "[object Object]". Names inherited from the caller stay for
    // its slot markup, minus the component's own props and server names,
    // which in this template mean the component's values.
    const ownClientNames = clientScriptNames(clientScripts.join('\n'))
    const inheritedClientNames = (Array.isArray(componentContext.__stx_client_declared_names)
      ? componentContext.__stx_client_declared_names as string[]
      : []).filter(name => !ownServerNames.has(name) && !(name in props))
    if (ownClientNames.size > 0 || inheritedClientNames.length > 0)
      componentContext.__stx_client_declared_names = [...new Set([...inheritedClientNames, ...ownClientNames])]
    else
      delete componentContext.__stx_client_declared_names

    // The caller's loop variables, for the slot markup this component's own
    // passes evaluate once it is placed (its plain elements' `:class`, `:title`
    // and the rest). A name the component binds itself -- a prop, or its own
    // server script -- is the component's in its own template, so it is not
    // handed down; the caller's `{{ }}` stay protected through the preserved
    // expressions above either way.
    const slotLoopNames = clientLoopNames.filter(name => !ownServerNames.has(name) && !(name in props))
    if (slotLoopNames.length > 0)
      componentContext[CLIENT_LOOP_NAMES_KEY] = slotLoopNames

    // First, process any nested components in this component
    const componentOptions = {
      ...options,
      // Nested components first resolve beside their parent, but they must retain
      // the configured component tree as a fallback. Without this root, a layout
      // in `components/Dashboard/UI` cannot render a sibling feature component in
      // `components/Dashboard/Analytics`.
      _rootComponentsDir: options._rootComponentsDir || options.componentsDir,
      componentsDir: path.dirname(componentFilePath),
      // Skip runtime injection for nested components - parent will inject it
      skipSignalsRuntime: true,
      // Signal components bind events through their scoped runtime. Components
      // with no client script must leave forwarded DOM events for the parent
      // page, since they have no local script in which to attach a handler.
      // A native compile keeps every event for its binding manifest
      // (native/compiler/render-screen.ts).
      skipEventDirectives: options._nativeHostAttrs === true || hasSignalScripts || clientScripts.length === 0,
      // Components must never get auto-layout wrapping — they are fragments, not pages
      defaultLayout: undefined,
    }

    // Mark as non-top-level so Css CSS isn't injected per-component
    // (only the top-level page call should inject Css)
    componentContext.__stxProcessingDepth = (parentContext.__stxProcessingDepth as number || 0) + 1

    // Recursive compilation is needed only when rendering a component. Keep
    // it behind the compiler boundary: eager loading closes the cycle from
    // config -> a11y -> expressions -> utils -> process -> config before the
    // built-in directives have initialized.
    const { processDirectives } = await importOnce('stx/process', () => import('./process'))
    // Process the component content recursively with the new context
    // eslint-disable-next-line ts/no-top-level-await
    const result = await processDirectives(templateContent, componentContext, componentFilePath, componentOptions, dependencies)

    // Component expansion happens before the caller's final expression pass.
    // Record any mustaches the component deliberately left unresolved so the
    // caller does not evaluate them against its unrelated scope and erase
    // client signal output such as `{{ title() }}`.
    const preservedExpressions = new Set<string>(
      Array.isArray(parentContext.__stx_preserved_client_expressions)
        ? parentContext.__stx_preserved_client_expressions as string[]
        : [],
    )
    for (const match of result.matchAll(/\{\{([\s\S]*?)\}\}/g))
      preservedExpressions.add(match[1].trim())
    if (preservedExpressions.size > 0)
      parentContext.__stx_preserved_client_expressions = [...preservedExpressions]

    /*
     * A scope id that is unique within a document, distinct between documents,
     * and identical between renders of the same one (stacksjs/stx#1945).
     *
     * It used to be `${++moduleCounter}_${Math.random()}`, so rendering one
     * template twice produced different bytes. That is what made the render
     * uncacheable: nothing downstream could tell two renders were the same
     * answer, so an unchanged view paid the full pipeline every time — measured
     * at ~5MB of native churn per render with the JS heap flat.
     *
     * Three requirements, and all three hold together only if the page's own
     * identity is part of the id:
     *
     *   - identical across renders   -> no counter that survives a render, and
     *                                   no randomness
     *   - unique within one document -> a per-render sequence, not a content
     *                                   hash: two instances of one component
     *                                   with identical props are still two
     *                                   instances, and one id would merge their
     *                                   signals into a single scope
     *   - distinct across documents  -> the page key. Without it every page
     *                                   starts at 1, so page A and page B both
     *                                   emit `stx_sidebar_1` and an SPA
     *                                   navigation puts two unrelated scopes on
     *                                   the same name
     *
     * The sequence is seeded lazily on the parent context — the page's own
     * object, fresh per render — so siblings share it, and the preserve-list
     * entry carries it into nested components by reference.
     */
    // Allocated once per component instance, above, where `$uid` needed it.
    // One id for the scope and for the component's own markup: they identify
    // the same instance, and two counters would be two things to keep in step.
    const scopeId = componentUid

    // Wrap component in a scope container if it has client scripts with signals
    // (hasSignalScripts already computed above for componentOptions)
    let output = result

    if (hasSignalScripts) {
      // Wrap the component output in a scoped container
      // Serialize props for client-side defineProps() access (Phase 4)
      let propsJson = ''
      /*
       * Props the component's own `<script server>` lists in `serverOnlyProps`
       * stay on the server. Every prop is otherwise written into the page for
       * the client's useReactiveProp/defineProps, which put an API key a
       * <SecretField> was meant to mask into the HTML in full (#2320).
       */
      const serverOnly = Array.isArray(componentContext.serverOnlyProps)
        ? new Set((componentContext.serverOnlyProps as unknown[]).map(String))
        : null
      const clientProps = serverOnly
        ? Object.fromEntries(Object.entries(props).filter(([name]) => !serverOnly.has(name)))
        : props
      if (Object.keys(clientProps).length > 0) {
        try {
          propsJson = ` data-stx-props="${escapeAttr(JSON.stringify(clientProps))}"`
        }
        catch {
          // Skip props serialization if circular references or other JSON errors
        }
      }
      const hydrateJson = hydrateTrigger ? ` stx-hydrate="${escapeAttr(hydrateTrigger)}"` : ''
      // Only presence crosses the boundary, not caller-authored slot HTML.
      // Keep it on the instance root so cached factories and loop clones do
      // not accidentally share another instance's slot availability.
      const slotPresence = Object.fromEntries(Object.entries($slots).map(([name, content]) => [name, Boolean(content)]))
      const slotsJson = Object.keys(slotPresence).length > 0 ? ` data-stx-slots="${escapeAttr(JSON.stringify(slotPresence))}"` : ''
      const scopeAttrs = ` data-stx-scope="${scopeId}"${propsJson}${slotsJson}${hydrateJson}`
      /*
       * The scope goes ON the component's root element when a wrapper would be
       * illegal there, and in a <div> around it otherwise.
       *
       * A <div> between <tr> and <th> is not permitted by the table content
       * model, so the HTML parser hoists it out of the table entirely - it
       * lands as an empty div before the <table>, in the parent element. The
       * <th> itself survives in the right place, so the markup looks correct;
       * what moved is the scope, and with it the component's client behaviour.
       * `<TableHeader sortable>` registered its @click on a wrapper that was no
       * longer anywhere near the cell a reader clicks, so sorting a table by
       * its header could not work, and nothing said why (stacksjs/stx#1980).
       *
       * Same content model problem for <option> inside <select>, <li> inside a
       * list, and <dt>/<dd> inside <dl>.
       *
       * A span in a paragraph/heading has the same constraint. Keep its scope
       * on that inline root, even when it contains nested inline components.
       * Only a component whose output is a SINGLE element of one of those kinds
       * takes this path. Several table-section siblings from one component
       * would need a scope per sibling rather than one moved attribute, and
       * nothing in the library does that.
       */
      const rootStart = skipLeadingHtmlTrivia(result)
      INLINE_ROOT_RE.lastIndex = rootStart
      const inlineRoot = INLINE_ROOT_RE.test(result)
      // Bounded layout components fill the parent's available viewport. Web
      // scopes can be transparent, but native hosts need a real flex item:
      // UIKit/Android do not implement display:contents. Keep the scope (and
      // separate parent/child event handlers) while giving its root a bound.
      LAYOUT_ROOT_RE.lastIndex = rootStart
      const layoutRoot = LAYOUT_ROOT_RE.test(result)
      // A percentage-sized component needs its scope to keep the containing
      // box too. An auto-height scope between Image and a definite parent
      // otherwise turns 100% into the decoded image's intrinsic height.
      FILL_ROOT_RE.lastIndex = rootStart
      const fillRoot = FILL_ROOT_RE.test(result)
      const wrapperTag = inlineRoot ? 'span' : 'div'
      const wrapperStyle = layoutRoot && options._nativeHostAttrs
        ? ' style="display:flex;flex-direction:column;flex:1;min-height:0;min-width:0"'
        : fillRoot && options._nativeHostAttrs ? ' style="width:100%;height:100%"'
        : inlineRoot || layoutRoot ? ' style="display:contents"' : ''
      output = scopeOnRootElement(result, scopeAttrs) ?? `<${wrapperTag}${scopeAttrs} data-stx-component-wrapper${wrapperStyle}>${result}</${wrapperTag}>`

      // Modify client scripts to register variables in this scope
      const scopedScripts = await Promise.all(clientScripts.map(async (script, scriptIndex) => {
        // Extract script content
        const scriptMatch = script.match(/<script([^>]*)>([\s\S]*)<\/script>/i)
        if (!scriptMatch) return script

        const [, attrs, bakedContent] = scriptMatch
        // The factory is built from the script with its values lifted out, so
        // it is the same for every instance; they are passed per call.
        const lifted = liftedClientScripts[scriptIndex]
        const rawContent = lifted ? lifted.content : bakedContent
        const values = lifted ? [...lifted.values] : []
        // An external module is a browser resource, not an empty component
        // setup island. Its server-resolved attributes must survive unchanged.
        const external = renderExternalComponentScript(script, componentContext, componentFilePath)
        if (external !== null) return external
        const island = await buildComponentIsland(
          rawContent,
          componentFilePath,
          options.buildMode === 'compile',
        )
        // The compiled island is shared by script source, never by server
        // values. Bridge after that memo lookup, inside EACH invocation, so
        // different instances/requests keep their own values and JSON objects.
        // The bridge's values are lifted the same way: a declaration per name,
        // reading this call's values, so the body stays the same.
        const bridged = collectServerDataBindings(island.clientCode, extractBridgeData(componentContext))
        const bridge = liftBridgeValues(serverDataBridge(bridged), values)
        // The bridged values join the component's scope before its body runs,
        // so a template expression can read them as it can the script's own
        // bindings. The body reuses the scope object it finds there.
        const exposeBridged = bridged.length > 0
          ? `var __stxBridgeScopes = window.stx._scopes = window.stx._scopes || {};\nvar __stxBridgeScope = __stxBridgeScopes[__scopeId] = __stxBridgeScopes[__scopeId] || {};\n${bridged.map(({ name }) => `Object.defineProperty(__stxBridgeScope, ${JSON.stringify(name)}, ${scopePropertyDescriptor(name)});`).join('\n')}\n`
          : ''
        const { vendorStyleTags } = island
        // Still `function(__scopeId) {`, the shape the native compiler shares
        // across screens (shared-scripts.ts): the values arrive as the second
        // argument rather than a second parameter.
        const prelude = values.length > 0 ? `var ${LIFTED_SCRIPT_VALUES} = arguments[1];\n` : ''
        const factoryOf = (prelude: string, bridge: string): string => bridge || prelude
          ? `function(__scopeId) {\n${prelude}${bridge}\n${exposeBridged}return (${island.factoryBody})(__scopeId);\n}`
          : island.factoryBody
        const factoryBody = factoryOf(prelude, bridge)
        let shared: SharedFactoryForm | undefined
        if (lifted?.authored && !hydrateTrigger && sharedClientScripts(parentContext) && canShareClientCode(factoryBody)) {
          // What could not be lifted above is a reference into the page's
          // data. It names that data, so a shared file has it passed in too.
          const references: string[] = []
          const sharedBridge = bridge.replace(/^ {2}var ([A-Za-z_$][\w$]*) = (?!__stxValues\[)(.*);$/gm, (_line, name: string, reference: string) => {
            references.push(reference)
            return `  var ${name} = ${LIFTED_SCRIPT_VALUES}[${values.length + references.length - 1}];`
          })
          shared = {
            code: references.length ? factoryOf(`var ${LIFTED_SCRIPT_VALUES} = arguments[1];\n`, sharedBridge) : factoryBody,
            file: componentFilePath,
            references,
          }
        }
        const factoryId = hydrateTrigger
          ? null
          : registerComponentClientFactory(parentContext, factoryBody, shared)
        // The marker names the values for the passes that read these calls
        // (component-client-factories.ts, native shared-scripts.ts).
        const valuesLiteral = values.length > 0 ? scriptValueLiteral(values) : undefined
        const callArgs = `${JSON.stringify(scopeId)}${valuesLiteral ? `, /*stx-values*/${valuesLiteral}` : ''}`
        const wrappedContent = factoryId
          ? `window.__stxComponentFactories[${JSON.stringify(factoryId)}](${callArgs});`
          : `(${factoryBody})(${callArgs});`
        // Islands (#1746): when this component is deferred via client="<trigger>",
        // emit the setup script as an INERT type="stx/island" so the browser does
        // NOT run it at parse — the runtime executes it (registering the scope +
        // running any side-effectful setup like fetches) only when the trigger
        // fires. Keep data-stx-scoped so the build passes don't reprocess it.
        if (hydrateTrigger) {
          // data-stx-owner as on the eager form below (#1958): outside the
          // container this is the layout's island, which a same-layout
          // navigation leaves in place, so fragments leave it out.
          return `${vendorStyleTags}<script type="stx/island" data-stx-island="${scopeId}" data-stx-scoped data-stx-owner="${scopeId}"${attrs}>${escapeScriptBody(wrappedContent)}</script>`
        }
        // run="always": this CALL is what registers window.stx._scopes[scopeId],
        // and disposeSubtreeScopes deletes that on the way out of every SPA
        // navigation, so it has to run again on arrival.
        //
        // It was the one scope registration the router's fallback could not
        // recognise (#1828). The shared factory PRELUDE is stamped always, but
        // the prelude only re-registers the factory — nothing invokes it. The
        // call itself begins `window.__stxComponentFactories[...]`, which is
        // neither of the shapes the sniff accepts, so from the first SPA return
        // it was hash-deduped and the component's scope was simply never put
        // back. _handleStxLoad then bails at `if (!scopeVars) return`, leaving
        // empty :text and inert @click with no error.
        //
        // Only the multi-instance form was affected: a component used once is
        // inlined as `(factoryBody)(scopeId)`, which the sniff accepts by its
        // leading paren. Two of the same component on one page took this path.
        //
        // data-stx-owner names the root this script binds (#1958), so the
        // router can tell a layout component that stayed on screen from one
        // that just arrived. It skips the script when that root is gone (a
        // different page gives the layout component a different id -- ids are
        // page-keyed on purpose) or is still here and already bound. Running
        // it anyway built a second instance: setup and its side effects on
        // every navigation, for markup still bound to the first.
        // Code that reads its own script element needs the original tag,
        // even when the factory definition is shared by several instances.
        const requiresScriptElement = factoryId && /\bcurrentScript\b/.test(factoryBody)
        const position = requiresScriptElement ? ' data-stx-script-position' : ''
        return `${vendorStyleTags}<script data-stx-scoped data-stx-run="always" data-stx-owner="${scopeId}"${position}${attrs}>${escapeScriptBody(wrappedContent)}</script>`
      }))

      // Emit setup immediately after its root. The browser still executes it
      // before DOMContentLoaded, while useReactiveProp can now read and observe
      // the root that already exists in the parsed DOM.
      output = output + '\n' + scopedScripts.join('\n')
      if (preservedStyle) {
        output += '\n' + preservedStyle
      }
    }
else {
      // No signals, transform and append style and scripts
      if (preservedStyle) {
        output += '\n' + preservedStyle
      }
      if (clientScripts.length > 0) {
        // Use event bindings collected during template processing (from @click, @input, etc.)
        const eventBindings = (componentContext.__stx_event_bindings || []) as any[]
        const serverData = extractBridgeData(componentContext as Record<string, unknown>)
        const transformedScripts = await Promise.all(clientScripts.map(async (fullScript: string) => {
          const external = renderExternalComponentScript(fullScript, componentContext, componentFilePath)
          if (external !== null) return external
          const contentMatch = fullScript.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)
          if (!contentMatch) return fullScript
          // No scope root for data-stx-owner to name, so the instance is
          // named on its own (#1958; see ClientScriptOptions.instanceId).
          return await processClientScript(contentMatch[1], { eventBindings, templateContent: output, filePath: componentFilePath, projectRoot: process.cwd(), serverData, instanceId: componentUid })
        }))
        output += '\n' + transformedScripts.join('\n')
        // Clear bindings after use
        componentContext.__stx_event_bindings = []
      }
    }

    // Process <style scoped> for this component (scopes CSS and adds data-v-hash to elements)
    if (hasScopedStyle) {
      const scopedStyleResult = processScopedStyles(output, componentFilePath)
      if (scopedStyleResult.hasScoped) {
        output = scopedStyleResult.html
      }
    }

    if (componentRenderCacheKey && dependencyBaseline) {
      const preservedNow = Array.isArray(parentContext.__stx_preserved_client_expressions)
        ? parentContext.__stx_preserved_client_expressions as string[]
        : []
      componentRenderCache.set(componentRenderCacheKey, {
        output,
        dependencies: [...dependencies].filter(dependency => !dependencyBaseline.has(dependency)),
        clientFactories: clientFactoryBaseline
          ? componentClientFactoriesRegisteredSince(parentContext, clientFactoryBaseline)
          : [],
        sharedScripts: [...sharedClientScripts(parentContext) ?? []].filter(([text]) => !sharedScriptBaseline?.has(text)),
        // The ids the SUBTREE drew. This component's own is not among them:
        // it is allocated above the cache check, so a hit has already drawn it
        // and only the skipped descendants are left to account for.
        uidsConsumed: scopeSeq.n - uidBaseline,
        preservedClientExpressions: preservedExpressionBaseline
          ? preservedNow.filter(expression => !preservedExpressionBaseline.has(expression))
          : [],
      })
    }

    /*
     * The marker rides with the output, including through the render cache -
     * same inputs, same failure - and is what lets a boundary further out tell
     * a failed component from an empty one. Stripped at the end of the pipeline
     * if no boundary claimed it, so it never reaches a browser.
     */
    if (serverScriptFailure)
      output = `<!--stx-render-failed:${serverScriptFailure}-->${output}`

    return callerClientScripts.length > 0
      ? `${output}\n${callerClientScripts.join('\n')}`
      : output
  }
  catch (error: unknown) {
    if (error instanceof StxValidationError)
      throw error
    const message = error instanceof Error ? error.message : String(error)
    return `[Error processing component: ${message}]`
  }
  finally {
    // Remove from processed set to allow future uses
    components.delete(componentPath)
  }
}

// =============================================================================
// File System Utilities
// =============================================================================

/**
 * Check if a file exists
 */
export async function fileExists(filePath: string): Promise<boolean> {
  return Bun.file(filePath).exists()
}

// =============================================================================
// Template Path Resolution
// =============================================================================

/**
 * Reject paths that would resolve outside the project root.
 *
 * Templates legitimately use `../partials/foo.stx`-style relative paths,
 * so we can't ban `..` outright — but the *resolved* path must stay
 * inside the project root. This is the cheapest defense against
 * `@layout('/etc/passwd')` or `@include('../../../../etc/passwd')`
 * from a template that interpolates user-controlled data into a
 * directive argument.
 *
 * Returns the resolved path on success, or null if the path escapes
 * the project. Callers treat null the same as "not found" so the
 * usual fallback chain still runs.
 */
function assertInsideRoot(resolvedAbsolute: string, root: string): string | null {
  const r = path.resolve(root)
  const p = path.resolve(resolvedAbsolute)
  // Add a trailing separator so /foo doesn't match /foo-bar
  const rWithSep = r.endsWith(path.sep) ? r : r + path.sep
  if (p === r || p.startsWith(rWithSep)) return p
  return null
}

/**
 * Look for one layout inside one layouts directory, with and without `.stx`.
 *
 * `@extends('layouts/default')` against a directory that already ends in
 * `layouts` would otherwise resolve to `.../layouts/layouts/default`, so a
 * redundant `layouts/` prefix on the reference is stripped first.
 */
async function findLayoutIn(
  layoutsDir: string,
  templatePath: string,
  dependencies?: Set<string>,
  debug?: boolean,
): Promise<string | null> {
  const base = layoutBase(layoutsDir, templatePath)

  for (const candidate of base.endsWith('.stx') ? [base] : [base, `${base}.stx`]) {
    if (await fileExists(candidate)) {
      if (debug)
        console.log(`Found layout in ${layoutsDir}: ${candidate}`)
      dependencies?.add(candidate)
      return candidate
    }
  }

  return null
}

/**
 * Resolve a template path based on the current file path
 */
export async function resolveTemplatePath(
  templatePath: string,
  currentFilePath: string,
  options: StxOptions,
  dependencies?: Set<string>,
): Promise<string | null> {
  const result = await resolveTemplatePathInner(templatePath, currentFilePath, options, dependencies)
  if (result === null) return null
  // Final guard: every path the resolver returns must stay inside a
  // trusted directory. Any escape (a malformed include path, an
  // interpolated user-controlled directive argument, ...) gets rejected
  // here so the caller treats it as "not found" rather than serving an
  // arbitrary file. The project root is the primary boundary, but
  // explicit `root`/`layoutsDir`/`componentsDir`/`partialsDir`/`pagesDir`
  // values are also trusted — they may legitimately point outside cwd
  // (e.g. tests using a fixture in another repo, monorepos pointing at
  // sibling packages). The guard is non-negotiable: if the path is
  // inside *none* of those, it gets rejected.
  const safeUnderCwd = assertInsideRoot(result, process.cwd())
  if (safeUnderCwd) return safeUnderCwd

  const trustedDirs = [options.root, options.layoutsDir, options.fallbackLayoutsDir, options.componentsDir, options.partialsDir, options.pagesDir, ...(options._layerLayoutDirs ?? [])]
    .filter((d): d is string => typeof d === 'string' && d.length > 0)
  for (const dir of trustedDirs) {
    const resolvedDir = path.isAbsolute(dir) ? dir : path.resolve(process.cwd(), dir)
    if (assertInsideRoot(result, resolvedDir)) return path.resolve(result)
  }
  console.warn(`[stx] rejected resolved template path that escapes project root: ${result} (template: ${templatePath}, from: ${currentFilePath})`)
  return null
}

async function resolveTemplatePathInner(
  templatePath: string,
  currentFilePath: string,
  options: StxOptions,
  dependencies?: Set<string>,
): Promise<string | null> {
  // Debug output for layout resolution
  if (options.debug) {
    console.log(`Resolving template path: ${templatePath} from ${currentFilePath}`)
  }

  // Try relative to current file
  const dirPath = path.dirname(currentFilePath)

  const projectRoot = process.cwd()

  // Handle common paths
  // 1. Absolute path (starts with /) — interpreted as project-rooted
  // (e.g. `/components/foo.stx`), NOT as a filesystem absolute path.
  // Reject any `..` escapes from the project root.
  if (templatePath.startsWith('/')) {
    const absolutePath = path.join(projectRoot, templatePath)
    const safe = assertInsideRoot(absolutePath, projectRoot)
    if (!safe) {
      console.warn(`[stx] rejected template path that escapes project root: ${templatePath} (from ${currentFilePath})`)
      return null
    }
    if (options.debug) {
      console.log(`Checking absolute path: ${safe}`)
    }
    // Track dependency if found
    if (await fileExists(safe) && dependencies) {
      dependencies.add(safe)
    }
    return safe
  }

  // A hit beside the page that lies inside `fallbackLayoutsDir` is the
  // framework's own layout, found from a framework page that sits next to it
  // (the Stacks dashboard's top-level pages do). The app's `layoutsDir` still
  // wins over it, as it does for every other page (stacksjs/stacks#3032).
  const preferAppLayout = async (hit: string): Promise<string> => {
    if (!options.layoutsDir || !options.fallbackLayoutsDir)
      return hit
    const insideFallback = path.relative(path.resolve(projectRoot, options.fallbackLayoutsDir), hit)
    if (insideFallback.startsWith('..') || path.isAbsolute(insideFallback))
      return hit
    return await findLayoutIn(path.resolve(projectRoot, options.layoutsDir), templatePath, dependencies, options.debug) ?? hit
  }

  // A reference never resolves to the file that makes it. A page named like
  // its layout (`styleguide/dashboard.stx` with `@extends('dashboard')`) found
  // itself beside itself, and the cycle check then failed the render instead
  // of the lookup moving on to `layoutsDir` (stacksjs/stx#2329).
  // Only when nothing else answers does it come back, so a layout that really
  // extends itself still ends in the cycle error that names it.
  const selfPath = path.resolve(currentFilePath)
  let sawSelf = false
  const isSelf = (candidate: string): boolean => {
    const self = path.resolve(candidate) === selfPath
    if (self && fs.existsSync(selfPath))
      sawSelf = true
    return self
  }

  // 2. Direct path relative to current file
  const directPath = path.join(dirPath, templatePath)
  if (!isSelf(directPath) && await fileExists(directPath)) {
    if (options.debug) {
      console.log(`Found direct path: ${directPath}`)
    }
    const resolved = await preferAppLayout(directPath)
    // Track dependency
    if (dependencies) {
      dependencies.add(resolved)
    }
    return resolved
  }

  // 3. Add .stx extension if not present, also try .jsx/.tsx
  if (!templatePath.endsWith('.stx') && !templatePath.endsWith('.jsx') && !templatePath.endsWith('.tsx')) {
    for (const ext of ['.stx', '.tsx', '.jsx']) {
      const pathWithExt = `${directPath}${ext}`
      if (!isSelf(pathWithExt) && await fileExists(pathWithExt)) {
        if (options.debug) {
          console.log(`Found direct path with extension: ${pathWithExt}`)
        }
        const resolved = await preferAppLayout(pathWithExt)
        if (dependencies) {
          dependencies.add(resolved)
        }
        return resolved
      }
    }
  }

  // A layout can come from two places: the directory the project configured as
  // `layoutsDir`, or the convention walk that looks for a directory literally
  // named `layouts` somewhere above the page. Configuration is checked FIRST.
  //
  // The walk used to run first, which meant any stray `layouts/` directory in a
  // page's ancestry silently shadowed the configured one. Nothing reports it —
  // both resolve to a real file and the page simply renders inside the wrong
  // layout, so the only symptom is markup that came from a template the author
  // never referenced. A monorepo with a `layouts/` at the root, or an app whose
  // pages sit under a directory that happens to contain one, hits this without
  // doing anything unusual.
  //
  // The walk still runs when the configured directory does not hold the layout,
  // which is what lets `pages/requests/[id].stx` find `pages/layouts/default.stx`
  // with no configuration at all.
  const layoutSearchDirs: string[] = []
  layoutSearchDirs.push(...(options._layerLayoutDirs ?? []))

  if (options.layoutsDir) {
    layoutSearchDirs.push(
      path.isAbsolute(options.layoutsDir)
        ? options.layoutsDir
        : path.resolve(process.cwd(), options.layoutsDir),
    )
  }

  // Walk up the page's directory tree looking for a `layouts/` directory.
  const nearest = nearestLayoutsDir(dirPath)
  if (nearest)
    layoutSearchDirs.push(nearest)

  for (const dir of layoutSearchDirs) {
    const found = await findLayoutIn(dir, templatePath, dependencies, options.debug)
    if (found && !isSelf(found))
      return found
  }

  // The app's layouts directory did not have it, so try the one the framework
  // ships. This is the override model the caller is expressing: `layoutsDir`
  // is the app and wins, `fallbackLayoutsDir` is the default set behind it.
  //
  // Checked AFTER `options.layoutsDir` on purpose - an app that defines a
  // layout of the same name must win, which is the whole point of shipping
  // defaults. Missing this step is not a 404 but a 200 with an empty body,
  // because a page whose layout does not resolve renders its sections into
  // nothing.
  if (options.fallbackLayoutsDir) {
    const resolvedFallback = path.isAbsolute(options.fallbackLayoutsDir)
      ? options.fallbackLayoutsDir
      : path.resolve(process.cwd(), options.fallbackLayoutsDir)

    const strippedPath = templatePath.startsWith('layouts/') ? templatePath.slice(8) : templatePath
    const candidates = [path.join(resolvedFallback, strippedPath)]
    if (!templatePath.endsWith('.stx'))
      candidates.push(`${candidates[0]}.stx`)

    for (const candidate of candidates) {
      if (await fileExists(candidate)) {
        if (options.debug)
          console.log(`Found in options.fallbackLayoutsDir: ${candidate}`)
        if (dependencies)
          dependencies.add(candidate)
        return candidate
      }
    }
  }

  // 4. Special case for layouts directory if specified in options or path looks like 'layouts/*'
  if (templatePath.startsWith('layouts/') || templatePath.includes('/layouts/')) {
    const parts = templatePath.split('layouts/')
    const layoutsPath = path.join(options.partialsDir || dirPath, 'layouts', parts[1])
    if (await fileExists(layoutsPath)) {
      if (options.debug) {
        console.log(`Found in layouts path: ${layoutsPath}`)
      }
      // Track dependency
      if (dependencies) {
        dependencies.add(layoutsPath)
      }
      return layoutsPath
    }

    // With extension
    if (!layoutsPath.endsWith('.stx')) {
      const layoutsPathWithExt = `${layoutsPath}.stx`
      if (await fileExists(layoutsPathWithExt)) {
        if (options.debug) {
          console.log(`Found in layouts path with extension: ${layoutsPathWithExt}`)
        }
        // Track dependency
        if (dependencies) {
          dependencies.add(layoutsPathWithExt)
        }
        return layoutsPathWithExt
      }
    }
  }

  // 5. Try from layouts directory under partialsDir if specified
  if (options.partialsDir) {
    const partialsLayoutsDir = path.join(options.partialsDir, 'layouts')
    if (await fileExists(partialsLayoutsDir)) {
      const fromPartialsLayouts = path.join(partialsLayoutsDir, templatePath)
      if (await fileExists(fromPartialsLayouts)) {
        if (options.debug) {
          console.log(`Found in partials layouts dir: ${fromPartialsLayouts}`)
        }
        // Track dependency
        if (dependencies) {
          dependencies.add(fromPartialsLayouts)
        }
        return fromPartialsLayouts
      }

      // With extension
      if (!templatePath.endsWith('.stx')) {
        const fromPartialsLayoutsWithExt = `${fromPartialsLayouts}.stx`
        if (await fileExists(fromPartialsLayoutsWithExt)) {
          if (options.debug) {
            console.log(`Found in partials layouts dir with extension: ${fromPartialsLayoutsWithExt}`)
          }
          // Track dependency
          if (dependencies) {
            dependencies.add(fromPartialsLayoutsWithExt)
          }
          return fromPartialsLayoutsWithExt
        }
      }
    }
  }

  // 6. Try from project root or view directory if configured
  const viewsPath = options.partialsDir || path.join(process.cwd(), 'views')
  const fromRoot = path.join(viewsPath, templatePath)
  if (await fileExists(fromRoot)) {
    if (options.debug) {
      console.log(`Found in views path: ${fromRoot}`)
    }
    // Track dependency
    if (dependencies) {
      dependencies.add(fromRoot)
    }
    return fromRoot
  }

  // 7. With extension from project root
  if (!templatePath.endsWith('.stx')) {
    const fromRootWithExt = `${fromRoot}.stx`
    if (await fileExists(fromRootWithExt)) {
      if (options.debug) {
        console.log(`Found in views path with extension: ${fromRootWithExt}`)
      }
      // Track dependency
      if (dependencies) {
        dependencies.add(fromRootWithExt)
      }
      return fromRootWithExt
    }
  }

  // If still not found and we're looking for a layout, try in the TEMP_DIR/layouts directory
  // This is a special case for the tests
  if (dirPath.includes('temp')) {
    const tempDirLayouts = path.join(path.dirname(dirPath), 'layouts', templatePath)
    if (await fileExists(tempDirLayouts)) {
      if (options.debug) {
        console.log(`Found in temp layouts dir: ${tempDirLayouts}`)
      }
      // Track dependency
      if (dependencies) {
        dependencies.add(tempDirLayouts)
      }
      return tempDirLayouts
    }

    // With extension
    if (!templatePath.endsWith('.stx')) {
      const tempDirLayoutsWithExt = `${tempDirLayouts}.stx`
      if (await fileExists(tempDirLayoutsWithExt)) {
        if (options.debug) {
          console.log(`Found in temp layouts dir with extension: ${tempDirLayoutsWithExt}`)
        }
        // Track dependency
        if (dependencies) {
          dependencies.add(tempDirLayoutsWithExt)
        }
        return tempDirLayoutsWithExt
      }
    }
  }

  // Only the referring file itself matched: hand it back, so the caller's
  // cycle check reports a layout that really does extend itself.
  if (sawSelf) {
    dependencies?.add(selfPath)
    return selfPath
  }

  // Not found
  if (options.debug) {
    console.warn(`Template not found after trying all paths: ${templatePath} (referenced from ${currentFilePath})`)
  }
  else {
    console.warn(`Template not found: ${templatePath} (referenced from ${currentFilePath})`)
  }
  return null
}

// =============================================================================
// Error Formatting
// =============================================================================

/**
 * Get source line number from an error in a template
 * This helps provide more precise error messages
 * @param template The full template string
 * @param errorPosition The character position of the error (if available)
 * @param errorPattern The pattern to locate in the template (fallback if position not available)
 * @returns Line number and context information
 */
export function getSourceLineInfo(
  template: string,
  errorPosition?: number,
  errorPattern?: string,
): { lineNumber: number, lineContent: string, context: string } {
  // Default values if we can't extract info
  let lineNumber = 0
  let lineContent = ''
  let context = ''

  try {
    // If we have a position, find the line containing that position
    if (typeof errorPosition === 'number' && errorPosition >= 0) {
      const lines = template.split('\n')
      let currentPos = 0

      for (let i = 0; i < lines.length; i++) {
        currentPos += lines[i].length + 1 // +1 for the newline character
        if (currentPos >= errorPosition) {
          lineNumber = i + 1 // Lines start at 1
          lineContent = lines[i].trim()

          // Get some context (preceding and following lines)
          const start = Math.max(0, i - 2)
          const end = Math.min(lines.length, i + 3)
          context = lines.slice(start, end).map((line, idx) => {
            const contextLineNum = start + idx + 1
            const marker = contextLineNum === lineNumber ? '> ' : '  '
            return `${marker}${contextLineNum}: ${line}`
          }).join('\n')

          break
        }
      }
    }
    // If no position but we have a pattern, find the line containing the pattern
    else if (errorPattern) {
      const patternPos = template.indexOf(errorPattern)
      if (patternPos >= 0) {
        return getSourceLineInfo(template, patternPos)
      }
    }
  }
  catch {
    // Fallback - at least return what we know about the error
  }

  return { lineNumber, lineContent, context }
}

// ANSI color codes for better error formatting
const colors = {
  reset: '\x1B[0m',
  bold: '\x1B[1m',
  dim: '\x1B[2m',
  red: '\x1B[31m',
  yellow: '\x1B[33m',
  blue: '\x1B[34m',
  cyan: '\x1B[36m',
  gray: '\x1B[90m',
  bgRed: '\x1B[41m',
  bgYellow: '\x1B[43m',
}

/**
 * Create a descriptive error message with line information
 * @param errorType Type of error (e.g., "Expression", "Directive")
 * @param errorMessage The base error message
 * @param filePath The file where the error occurred
 * @param template The template content
 * @param errorPosition The position of the error (if known)
 * @param errorPattern A pattern to locate the error (fallback)
 * @returns A formatted error message
 */
export function createDetailedErrorMessage(
  errorType: string,
  errorMessage: string,
  filePath: string,
  template: string,
  errorPosition?: number,
  errorPattern?: string,
): string {
  const { lineNumber, context } = getSourceLineInfo(template, errorPosition, errorPattern)
  const fileName = filePath.split('/').pop()

  // Compute column when we have an offset so the leading machine-parseable
  // "path:line:col:" prefix gives editors / log scrapers a clickable
  // jump target — matters more than the pretty box for actually fixing
  // the error.
  let column = 0
  if (typeof errorPosition === 'number' && errorPosition >= 0 && template) {
    const lastNl = template.lastIndexOf('\n', Math.max(0, errorPosition - 1))
    column = errorPosition - (lastNl + 1) + 1 // 1-based
  }

  // Machine-parseable prefix first (no colors): editors and most log
  // tooling expect `path:line:col:` at the start of the line.
  let detailedMessage = ''
  if (lineNumber > 0) {
    detailedMessage += `\n${filePath}:${lineNumber}${column > 0 ? `:${column}` : ''}: ${errorType.toLowerCase()} error: ${errorMessage}\n`
  }

  // Then the pretty banner for humans
  detailedMessage += `\n${colors.bold}${colors.red}╭──────────────────────────────────────────────────────────────╮${colors.reset}\n`
  detailedMessage += `${colors.bold}${colors.red}│${colors.reset} ${colors.bold}${colors.bgRed} ERROR ${colors.reset} ${colors.red}${errorType} Error${colors.reset}${' '.repeat(Math.max(0, 43 - errorType.length))}${colors.bold}${colors.red}│${colors.reset}\n`
  detailedMessage += `${colors.bold}${colors.red}╰──────────────────────────────────────────────────────────────╯${colors.reset}\n`

  // File and line information
  detailedMessage += `\n${colors.cyan}${colors.bold}File:${colors.reset} ${colors.dim}${fileName}${colors.reset}`

  if (lineNumber > 0) {
    detailedMessage += ` ${colors.gray}(line ${lineNumber}${column > 0 ? `, col ${column}` : ''})${colors.reset}`
  }

  // Error message
  detailedMessage += `\n${colors.yellow}${colors.bold}Message:${colors.reset} ${errorMessage}\n`

  // Add detailed context for debug mode
  if (context) {
    detailedMessage += `\n${colors.blue}${colors.bold}Context:${colors.reset}\n${colors.dim}${context}${colors.reset}\n`
  }

  return detailedMessage
}

// =============================================================================
// Miscellaneous Utilities
// =============================================================================

/**
 * Clear the component cache
 * Useful for development or testing
 */
export function clearComponentCache(): void {
  componentsCache.clear()
  componentStamps.clear()
  componentResolutionCache.clear()
  convergedOverrideCache.clear()
  userComponentFileCache.clear()
  realDirCache.clear()
  componentRenderCache.clear()
  realpathMemo.clear()
}

/**
 * Get component cache statistics
 */
export function getComponentCacheStats(): { size: number, maxSize: number } {
  return {
    size: componentsCache.size,
    maxSize: 500,
  }
}

// ── Component islands ───────────────────────────────────────────────────────

/** The compiled client artifact for one component script. */
interface ComponentIsland {
  /** `<style>` tags for the script's vendor CSS imports, emitted ahead of it. */
  vendorStyleTags: string
  /** `function(__scopeId) { … }` — the scope id is applied at the call site. */
  factoryBody: string
  /** Compiled bindings used to select referenced, non-shadowed server values. */
  clientCode: string
  /** Files the artifact was built from; re-stat'ed before a memo hit is served. */
  deps: DepSnapshot[]
}

/**
 * Islands by script source, component file and build mode (#1945).
 *
 * The artifact is a function of those three alone — the scope id is threaded
 * in as the factory's argument at the call site and the props ride on the root
 * element — so an unchanged component is string interpolation from here on.
 * Rendering one used to re-run the whole chain on its bundle every time:
 * CSS-import extraction, browser-helper injection, the bundler's cache read,
 * runtime-import stripping, store-import rewriting, the declaration scan and a
 * regex per runtime global to size the destructure, each making its own copy
 * of a ~190KB string.
 *
 * Bundle inputs and vendor CSS files are re-stat'ed on every hit, so an edit
 * to a helper under a dev server invalidates this the same way it invalidates
 * the bundle cache. A script the bundler gave back unbundled is not
 * remembered: whatever it warned about, it warns about on every render that
 * hits it, as before.
 */
const componentIslands = renderMemo<ComponentIsland>(128)

async function buildComponentIsland(rawContent: string, componentFilePath: string, minify: boolean): Promise<ComponentIsland> {
  const key = contentKey(rawContent, componentFilePath, minify)
  const remembered = componentIslands.get(key)
  if (remembered) {
    if (depsUnchanged(remembered.deps))
      return remembered
    componentIslands.delete(key)
  }

  const cssExtraction = extractAndStripCssImports(rawContent, {
    filePath: componentFilePath,
    projectRoot: process.cwd(),
  })
  let bundledContent = cssExtraction.code
  bundledContent = injectBrowserCoreAutoImports(bundledContent).code
  const { hasUserImports, bundleClientScript } = await importOnce('stx/client-script-bundler', () => import('./client-script-bundler'))
  // Filled by the bundler itself rather than read back from its host-keyed
  // map afterwards. A component's client blocks are bundled under one
  // Promise.all, so a second call's bookkeeping can land between this call's
  // await and the read — and the island would then be remembered against
  // another script's dependency list, which is exactly the staleness the
  // snapshot exists to prevent.
  const bundleInputs: string[] = []
  const bundledCss: string[] = []
  let bundleFellBack = false
  if (hasUserImports(bundledContent)) {
    const unbundled = bundledContent
    bundledContent = await bundleClientScript(unbundled, componentFilePath, {
      projectRoot: process.cwd(),
      minify,
      collectInputs: bundleInputs,
      collectCss: bundledCss,
    })
    // Every fallback path hands the source back as it was.
    bundleFellBack = bundledContent === unbundled
  }
  const vendorStyleTags = `${renderVendorStyleTags(cssExtraction.styles)}${renderBundledCssTags(bundledCss, path.basename(componentFilePath) || 'component')}`
  const { stripStxRuntimeImports } = await importOnce('stx/signal-processing', () => import('./signal-processing'))
  bundledContent = stripStxRuntimeImports(bundledContent)
  // Transform store imports before IIFE wrapping (import statements can't be inside functions)
  const content = transformStoreImports(bundledContent)
  const componentLocalNames = extractVariableNames(content)
  const mutableLocals = new Set(scopeExports(content, true).split(',').map(name => name.trim()))
  // Wrap script content to register in scope
  // Add data-stx-scoped attribute to prevent double-processing by processScriptSetup
  // Pull the full component-system API into scope, not just the
  // reactivity primitives. Components shipped from @stacksjs/components
  // (Notification, Dropdown, Tabs, Sidebar, Transition, …) call
  // `defineEmits()` / `defineExpose()` at the top of their
  // `<script client>` blocks; if those identifiers aren't bound here
  // the very first line throws `defineEmits is not defined`,
  // tearing down the whole inline IIFE before any reactive binding
  // gets a chance to wire up. Mirrors the destructure the page-level
  // setup uses in signal-processing.ts.
  const factoryBody = `function(__scopeId) {
  ${buildRuntimeGlobalsDestructure('const', [...COMPONENT_SCOPE_LOCAL_GLOBALS, ...componentLocalNames], content)}
  const __scope = window.stx._scopes = window.stx._scopes || {};
  const __scopeVars = __scope[__scopeId] = __scope[__scopeId] || {};
  __scopeVars.$refs = __scopeVars.$refs || {};
  const __previousCurrentElement = window.__STX_CURRENT_ELEMENT__;
  const __previousCurrentProps = window.__STX_CURRENT_PROPS__;
  // A clone the runtime is setting up may not be in the document yet (rows
  // a loop builds inside a closed :if), where a lookup cannot see it, so the
  // runtime hands its root over in __STX_SETUP_ROOT__ (signals.ts).
  const __setupRoot = window.__STX_SETUP_ROOT__;
  const __componentElement = (__setupRoot && __setupRoot.getAttribute('data-stx-scope') === __scopeId && __setupRoot) || document.querySelector('[data-stx-scope="' + __scopeId + '"]');
  __scopeVars.$slots = Object.create(null);
  if (__componentElement) {
    try { Object.assign(__scopeVars.$slots, JSON.parse(__componentElement.getAttribute('data-stx-slots') || '{}')); }
    catch {}
  }
  window.__STX_CURRENT_ELEMENT__ = __componentElement;
  let __componentProps = __componentElement && __componentElement.__stx_props;
  if (!__componentProps && __componentElement) {
    try { __componentProps = JSON.parse(__componentElement.getAttribute('data-stx-props') || '{}'); }
    catch { __componentProps = {}; }
  }
  window.__STX_CURRENT_PROPS__ = __componentProps && typeof __componentProps === 'object' && !Array.isArray(__componentProps) ? __componentProps : {};
  const __scopeProps = window.__STX_CURRENT_PROPS__;
  Object.defineProperty(__scopeVars, '$props', { configurable: true, enumerable: true, get: function() {
    return (__componentElement && __componentElement.__stx_props) || __scopeProps;
  } });

  // Scope-specific lifecycle callbacks. The queues drain as they run; the
  // hook lists keep what setup registered, because a component behind an :if
  // unmounts at each hide and mounts again at each show (signals.ts,
  // suspendSubtreeScopes).
  if (__scopeVars.__suspended && !__scopeVars.__mounted) {
    // Set up again after an :if hid it -- a <template :if> clones the
    // component afresh on every show, and the clone's script runs. This run's
    // hooks close over this run's state, so they replace the ones the hide
    // kept for a re-show rather than queueing beside them.
    __scopeVars.__mountCallbacks = [];
    __scopeVars.__destroyCallbacks = [];
    __scopeVars.__mountHooks = [];
    __scopeVars.__destroyHooks = [];
    // So do its effects: the last run's watched a clone that is gone.
    if (typeof __scopeVars.__disposeEffects === 'function') __scopeVars.__disposeEffects();
    __scopeVars.__disposeEffects = null;
  }
  __scopeVars.__mountCallbacks = __scopeVars.__mountCallbacks || [];
  __scopeVars.__destroyCallbacks = __scopeVars.__destroyCallbacks || [];
  __scopeVars.__mountHooks = __scopeVars.__mountHooks || [];
  __scopeVars.__destroyHooks = __scopeVars.__destroyHooks || [];
  let __registeringSetupHooks = true;
  const onMount = (fn) => { __scopeVars.__mountCallbacks.push(fn); __scopeVars.__mountHooks.push(fn); };
  const onDestroy = (fn) => {
    __scopeVars.__destroyCallbacks.push(fn);
    // A teardown registered inside onMount belongs to this mount alone.
    // Replaying it AND registering the next mount's teardown doubles cleanup.
    if (__registeringSetupHooks) __scopeVars.__destroyHooks.push(fn);
  };
  // The effects this setup makes (effect, watch) belong to the scope and are
  // disposed with it (disposeSubtreeScopes in the runtime), as its bindings
  // are. Untracked, one reading a store kept running for a component the
  // router had long swapped out.
  const __endEffects = window.stx._beginEffects ? window.stx._beginEffects() : null;

try {
${content}

  // Register all defined signals and functions in this scope
  const __localVars = {};
  try {
    ${componentLocalNames.map(v => mutableLocals.has(v)
      ? `Object.defineProperty(__localVars, '${v}', ${scopePropertyDescriptor(v)});`
      : `if (typeof ${v} !== 'undefined') __localVars['${v}'] = ${v};`).join('\n    ')}
  }
catch (e) {}
  Object.defineProperties(__scopeVars, Object.getOwnPropertyDescriptors(__localVars));
  if (typeof __stxLiveBindings !== 'undefined') Object.defineProperties(__scopeVars, Object.getOwnPropertyDescriptors(__stxLiveBindings));
}
finally {
  __registeringSetupHooks = false;
  if (__endEffects) {
    const __previousDispose = __scopeVars.__disposeEffects;
    const __disposeSetup = __endEffects();
    __scopeVars.__disposeEffects = typeof __previousDispose === 'function'
      ? function() { __previousDispose(); __disposeSetup(); }
      : __disposeSetup;
  }
  window.__STX_CURRENT_ELEMENT__ = __previousCurrentElement;
  window.__STX_CURRENT_PROPS__ = __previousCurrentProps;
}
}`

  const island: ComponentIsland = {
    vendorStyleTags,
    factoryBody,
    clientCode: content,
    deps: snapshotDeps([...bundleInputs, ...cssExtraction.styles.map(style => style.resolvedPath)]),
  }
  // Remember only a build that succeeded. Both failure modes produce a result
  // that LOOKS complete and carries nothing that could later invalidate it:
  //
  //   - the bundler's fallback hands back the unbundled source, and its
  //     warning is the only sign anything is wrong;
  //   - an unresolvable vendor CSS import is stripped and simply contributes
  //     no <style> tag, and the file it names is not on disk to be stat'ed.
  //
  // Either way the dependency snapshot is missing the very file whose
  // appearance should invalidate this, so caching it would outlive the fix:
  // create the stylesheet, or install the package, and the page would keep
  // rendering the broken build until the process restarted. Recomputing is
  // also what keeps the warning printing on every render, which is the only
  // thing pointing at the problem.
  if (!bundleFellBack && cssExtraction.unresolved.length === 0)
    componentIslands.set(key, island)
  return island
}

/**
 * A server data bridge (`  var name = <json>;` per line) with its values moved
 * into `values`, each line reading its own (#2219). The bridge is otherwise
 * written into the factory, which then differs for every instance whose
 * server values do.
 */
export function liftBridgeValues(bridge: string, values: unknown[]): string {
  if (!bridge)
    return bridge
  return bridge.replace(/^ {2}var ([A-Za-z_$][\w$]*) = (.*);$/gm, (line, name: string, json: string) => {
    let value: unknown
    try {
      value = JSON.parse(json)
    }
    catch {
      return line
    }
    values.push(value)
    return `  var ${name} = ${LIFTED_SCRIPT_VALUES}[${values.length - 1}];`
  })
}
