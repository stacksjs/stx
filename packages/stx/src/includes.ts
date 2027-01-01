/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Includes Module
 *
 * Processes include, partial, and stack directives for template composition.
 * This module enables building complex templates from reusable pieces.
 *
 * ## Include Directives
 *
 * | Directive | Description |
 * |-----------|-------------|
 * | `@include('path')` | Include a partial template |
 * | `@include('path', { vars })` | Include with local variables |
 * | `@partial('path')` | Alias for @include |
 * | `@includeIf('path')` | Include only if file exists |
 * | `@includeWhen(cond, 'path')` | Include if condition is true |
 * | `@includeUnless(cond, 'path')` | Include if condition is false |
 * | `@includeFirst(['a','b'])` | Include first existing file |
 * | `@once...@endonce` | Include content only once per request |
 *
 * ## Stack Directives
 *
 * | Directive | Description |
 * |-----------|-------------|
 * | `@push('name')...@endpush` | Add content to end of stack |
 * | `@prepend('name')...@endprepend` | Add content to start of stack |
 * | `@stack('name')` | Output stack contents |
 *
 * ## Path Resolution
 *
 * Paths are resolved in this order:
 * 1. If path starts with `./` or `../`: Relative to current template
 * 2. Otherwise: Relative to `partialsDir` (from config)
 *
 * Paths without `.stx` extension automatically get it appended.
 *
 * ## Security
 *
 * Path traversal attacks are blocked. Includes must resolve to:
 * - The configured partials directory, OR
 * - The directory containing the current template
 *
 * Uses safe evaluation for expression evaluation to prevent code injection.
 *
 * ## @once Directive
 *
 * The `@once` directive ensures content is only rendered once per request.
 * This is useful for including scripts or styles that should not be duplicated.
 *
 * **Important**: In server environments, use request-scoped tracking:
 *
 * ```typescript
 * // Option 1: Clear global store per request
 * app.use((req, res, next) => {
 *   clearOnceStore()
 *   next()
 * })
 *
 * // Option 2: Use request-scoped store (recommended)
 * const context = {
 *   __onceStore: new Set<string>(),
 *   ...otherData
 * }
 * ```
 *
 * @module includes
 */

import { scriptAttributes } from './script-attributes'
import { extractExports as scopeExports, scopePropertyDescriptor } from './client-scope-bindings'
import type { StxOptions } from './types'
import { StxValidationError } from './errors/types'
import { validateClientScript } from './script-validation'
import { findSfcTemplateBlock } from './sfc-template'
import type { collectServerDataBindings } from './client-script'
import { clientFactoryCall, partialClientFactory, sharedClientScripts } from './shared-client-scripts'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { processConditionals } from './conditionals'
import { isProduction, isTest } from './env'
import { findBodyOpenTag, replaceBodyOpenTag } from './find-body-tag'
import { scanHtmlScriptElements, skipLeadingHtmlTrivia } from './html-masking'
import { processExpressions, usesSignalsInScript } from './expressions'
import { buildRuntimeGlobalsDestructure } from './runtime-globals'
import { rendersAsElement } from './component-renderer'
import { LRUCache } from './performance-utils'
import { createSafeFunction, isExpressionSafe, safeEvaluate, safeEvaluateObject } from './safe-evaluator'
import { transformStoreImports } from './store-imports'
import { createDetailedErrorMessage, fileExists, shouldTranspileTypeScript, transpileTypeScript } from './utils'

// =============================================================================
// Balanced Parsing Helpers
// =============================================================================

/**
 * Find the end of a balanced brace expression starting at `{`.
 * Returns the index after the closing `}`, or -1 if unbalanced.
 */
function findBalancedBraces(str: string, start: number): number {
  if (str[start] !== '{') return -1
  let depth = 1
  let pos = start + 1
  while (pos < str.length && depth > 0) {
    if (str[pos] === '{') depth++
    else if (str[pos] === '}') depth--
    pos++
  }
  return depth === 0 ? pos : -1
}

/**
 * Find the next comma at the top level (not inside parens/brackets/braces),
 * starting from the given position within a parenthesized directive.
 */
function findTopLevelComma(str: string, start: number): number {
  let depth = 0
  for (let i = start; i < str.length; i++) {
    const ch = str[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth--
    else if (ch === ',' && depth === 0) return i
  }
  return -1
}

/**
 * Replace @directive(...) with @newName(...) using balanced paren matching.
 * This handles nested objects and expressions inside the parentheses.
 */
function replaceDirectiveBalanced(template: string, directive: string, newName: string): string {
  let result = template
  const pattern = new RegExp(`${directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'g')
  let match = pattern.exec(result)
  while (match) {
    const start = match.index
    const openParen = start + match[0].length - 1
    let depth = 1
    let pos = openParen + 1
    while (pos < result.length && depth > 0) {
      if (result[pos] === '(') depth++
      else if (result[pos] === ')') depth--
      pos++
    }
    if (depth !== 0) break
    const inner = result.substring(openParen + 1, pos - 1)
    const replacement = `${newName}(${inner})`
    result = result.substring(0, start) + replacement + result.substring(pos)
    pattern.lastIndex = start + replacement.length
    match = pattern.exec(result)
  }
  return result
}

// =============================================================================
// Signal Script Processing for Included Components
// =============================================================================

/**
 * Check if script content uses signal APIs (state, derived, effect)
 */
function hasSignalApis(scriptContent: string): boolean {
  return /\b(state|derived|effect)\s*(?:<[^<>()]*>)?\s*\(/.test(scriptContent)
}

/**
 * Extract top-level variable/function names from script for scope registration.
 * Only extracts TOP-LEVEL declarations, not variables inside nested functions.
 */
function extractExports(setupContent: string): string {
  const code = setupContent
  const names: string[] = []
  const seen = new Set<string>()

  let depth = 0
  let i = 0
  const len = code.length

  const skipString = (quote: string): void => {
    i++
    while (i < len) {
      if (code[i] === '\\') { i += 2; continue }
      if (code[i] === quote) { i++; return }
      i++
    }
  }

  const skipTemplateLiteral = (): void => {
    i++
    while (i < len) {
      if (code[i] === '\\') { i += 2; continue }
      if (code[i] === '`') { i++; return }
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

  const skipComment = (): boolean => {
    if (code[i] === '/' && code[i + 1] === '/') {
      while (i < len && code[i] !== '\n') i++
      return true
    }
    if (code[i] === '/' && code[i + 1] === '*') {
      i += 2
      while (i < len - 1 && !(code[i] === '*' && code[i + 1] === '/')) i++
      i += 2
      return true
    }
    return false
  }

  const declRe = /(const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=/y
  const funcRe = /function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/y
  const asyncFuncRe = /async\s+function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/y

  const checkDeclaration = (ch: number): void => {
    if (ch === 99 || ch === 108 || ch === 118) { // 'c' | 'l' | 'v'
      declRe.lastIndex = i
      const declMatch = declRe.exec(code)
      if (declMatch) {
        const varName = declMatch[2]
        if (!seen.has(varName)) { names.push(varName); seen.add(varName) }
      }
      return
    }
    if (ch === 102) { // 'f'
      funcRe.lastIndex = i
      const funcMatch = funcRe.exec(code)
      if (funcMatch) {
        const funcName = funcMatch[1]
        if (!seen.has(funcName)) { names.push(funcName); seen.add(funcName) }
      }
      return
    }
    if (ch === 97) { // 'a'
      asyncFuncRe.lastIndex = i
      const asyncMatch = asyncFuncRe.exec(code)
      if (asyncMatch) {
        const funcName = asyncMatch[1]
        if (!seen.has(funcName)) { names.push(funcName); seen.add(funcName) }
      }
    }
  }

  while (i < len) {
    if (skipComment()) continue
    const ch = code.charCodeAt(i)
    if (ch === 39 || ch === 34) { skipString(code[i]); continue }
    if (ch === 96) { skipTemplateLiteral(); continue }
    if (ch === 123) { depth++; i++; continue }
    if (ch === 125) { depth--; i++; continue }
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

  return names.join(', ')
}

/**
 * Transform a signal script into a scope-registering IIFE.
 * This allows the STX runtime to pick up component variables.
 */
/**
 * Wrap user client-script content in the standard stx IIFE shell:
 * destructure the stx runtime globals from `window.stx` (so user code
 * can write `useRef(...)` / `onMount(...)` without explicit imports),
 * stage a `__destroyHooks` channel so framework cleanup runs at
 * teardown, and isolate everything in an IIFE so multiple component
 * scripts on the same page don't collide on top-level identifiers.
 *
 * Returns the bare wrapper: `transformScopedScript` appends the scope
 * registration and runs it under `wrapScopedInclude`, for the signal and the
 * non-signal branch alike. Keeping the destructure list in one place means a
 * new global only needs to be added here, not in two parallel sites.
 */
function wrapClientScript(scriptContent: string, tail = ''): string {
  const localNames = extractExports(scriptContent).split(',').map(name => name.trim()).filter(Boolean)
  return `
(function() {
  ${buildRuntimeGlobalsDestructure('var', localNames)}
  var __destroyHooks = [];
  var __origOnDestroy = onDestroy;
  onDestroy = function(fn) { __origOnDestroy(fn); __destroyHooks.push(fn); };

${scriptContent}
${tail}})();
`
}

/**
 * Build the scope-registration tail appended to a component client script's IIFE.
 *
 * Registers every top-level declaration into `window.stx._scopes[scopeId]` so the
 * runtime can resolve template bindings (`x-class`, `:text`, `@click`, …) against
 * the component's own variables.
 *
 * Shared by BOTH client-script branches — signal scripts (`state`/`derived`/
 * `effect`) and non-signal ones (`useStore`-only, plain handler functions).
 * Keeping one builder is deliberate: the non-signal branch used to emit a
 * registration with no variables at all, on the assumption that a script
 * without signal APIs has nothing worth registering. It does — `const store =
 * useStore('confirm')` and plain `function submit()` are exactly the names
 * templates bind to — so every such binding resolved to `''` and every handler
 * was inert, silently (the runtime swallows the ReferenceError). See #1766.
 */
function buildScopeRegistrationTail(scriptContent: string, scopeId: string): string {
  const exports = extractExports(scriptContent)
  const exportNames = exports.split(',').map(s => s.trim()).filter(Boolean)

  // Build the scope assignment defensively. `extractExports` is a
  // heuristic walker — when client scripts include bundled third-party
  // sources (e.g. `ts-medium-editor` inlined via Bun.build) the depth
  // tracker can mis-identify inner-scope vars as top-level, putting
  // names like `message`, `parent`, `frag` into the export list. Doing
  // `{ message, ... }` then throws `ReferenceError: message is not
  // defined` at hydration and kills the whole scope's registration.
  // Wrap each property in a try/catch so a stray harvested name turns
  // into `undefined` instead of a fatal ReferenceError.
  const mutable = new Set(scopeExports(scriptContent, true).split(',').map(name => name.trim()))
  const scopeAssign = exportNames.map(name => mutable.has(name)
    ? `  try { ${name}; Object.defineProperty(__scopeRegistration, ${JSON.stringify(name)}, ${scopePropertyDescriptor(name)}); } catch (e) { /* not actually top-level */ }`
    : `  try { __scopeRegistration[${JSON.stringify(name)}] = ${name}; } catch (e) { /* not actually top-level */ }`,
  ).join('\n')

  // Use real window.stx APIs (signals runtime is injected in <head>, runs before this script).
  // No polyfill fallbacks — they create signals without ._isSignal which breaks auto-unwrap
  // and effect tracking in the signals runtime.
  //
  // The entry already exists when wrapScopedInclude found the root and
  // registered it ahead of the body, and it already holds the lifecycle hooks
  // the body queued on it. Replacing it here would drop them. The fallback is
  // the rootless shape, whose hooks went to the runtime's global queues and
  // are kept on __destroyHooks as well.
  return `
  // Register scope variables for STX runtime
  if (!window.stx._scopes) window.stx._scopes = {};
  var __scopeRegistration = window.stx._scopes['${scopeId}'] || { __destroyCallbacks: __destroyHooks };
${scopeAssign}
  // #1767: when the bundler renamed a component const that collided with an
  // inlined import (foo -> foo2), rebind the ORIGINAL template name to the
  // renamed declaration so it resolves to the component's value, not the
  // shadowing import. __stxScopeRenames is emitted by bundleClientScript.
  try { if (typeof __stxScopeRenames !== 'undefined' && __stxScopeRenames) { for (var __stxRK in __stxScopeRenames) __scopeRegistration[__stxRK] = __stxScopeRenames[__stxRK]; } } catch (e) { /* no renames */ }
  if (typeof __stxLiveBindings !== 'undefined') Object.defineProperties(__scopeRegistration, Object.getOwnPropertyDescriptors(__stxLiveBindings));
  window.stx._scopes['${scopeId}'] = __scopeRegistration;
`
}

/**
 * Drop the data-stx-owner stamp from every partial script except the one that
 * registers `ownerId`'s scope. Only the stamp as the emitters above write it,
 * right after data-stx-run in the opening tag, is touched.
 */
function keepOwnerStampOf(scripts: string, ownerId: string | null): string {
  return scripts.replace(
    /<script data-stx-scoped data-stx-run="always" data-stx-owner="([^"]*)"/g,
    (tag, id: string) => id === ownerId ? tag : '<script data-stx-scoped data-stx-run="always"',
  )
}

/**
 * The scope-registering IIFE a partial's `<script client>` ships as, for the
 * signal and the non-signal branch alike.
 */
function transformScopedScript(scriptContent: string, scopeId: string, resetScope = true): string {
  const tail = buildScopeRegistrationTail(scriptContent, scopeId)
  return wrapScopedInclude(wrapClientScript(scriptContent, tail), scopeId, resetScope)
}

/**
 * Run `body` with the partial's root as the current element, and with its
 * scope already registered.
 *
 * Set __STX_CURRENT_ELEMENT__ to this scope's root element while the body runs,
 * so element-aware primitives invoked at partial-scope time (useQuery/useFetch
 * with suspense registering with the nearest <Suspense> boundary,
 * defineProps/defineEmits) resolve against the right element (#1742). The
 * scope element is already in the DOM when this inline script executes. The
 * try/finally wraps the IIFE call so __STX_CURRENT_ELEMENT__ is always restored.
 *
 * The scope is registered BEFORE the body, not only by the tail after it
 * (#1958). The runtime's onMount and onDestroy attach a hook to the current
 * element's scope only when that scope is already registered, and fall back to
 * the global queues otherwise. With the entry written only by the tail, every
 * hook a partial registered went global, and the next stx:load drains the
 * global destroy queue wholesale: an in-container partial had its NEW
 * instance's onDestroy run before its onMount on every navigation, and a
 * partial whose root outlives the navigation lost its listeners at the first
 * one. The first client script of a partial resets the entry to empty so a
 * stale __mounted from an earlier instance cannot carry over; any subsequent
 * client script in the same partial reuses that entry and chains effect
 * disposal so every script shares the single scope id stamped on the root
 * element (#2390).
 */
function wrapScopedInclude(body: string, scopeId: string, resetScope = true): string {
  const initScope = resetScope
    ? `window.stx._scopes['${scopeId}'] = {};`
    : `window.stx._scopes['${scopeId}'] = window.stx._scopes['${scopeId}'] || {};`
  const head = `
(function() {
  var __stxScopeEl = (typeof document !== 'undefined') ? document.querySelector('[data-stx-scope="${scopeId}"]') : null;
  var __stxPrevEl = (typeof window !== 'undefined') ? window.__STX_CURRENT_ELEMENT__ : undefined;
  if (__stxScopeEl && typeof window !== 'undefined') window.__STX_CURRENT_ELEMENT__ = __stxScopeEl;
  if (__stxScopeEl && typeof window !== 'undefined' && window.stx) {
    if (!window.stx._scopes) window.stx._scopes = {};
    ${initScope}
  }
  var __stxEndEffects = (typeof window !== 'undefined' && window.stx && window.stx._beginEffects) ? window.stx._beginEffects() : null;
  try {`
  const foot = `
  } finally {
    // The body's effects end where its onDestroy callbacks run: with the scope
    // when the partial has a root, with the page when it has none.
    if (__stxEndEffects) {
      var __stxDisposeEffects = __stxEndEffects();
      var __stxRegistered = __stxScopeEl && window.stx._scopes && window.stx._scopes['${scopeId}'];
      if (__stxRegistered) {
        var __stxPrevDispose = __stxRegistered.__disposeEffects;
        __stxRegistered.__disposeEffects = typeof __stxPrevDispose === 'function'
          ? function() { __stxPrevDispose(); __stxDisposeEffects(); }
          : __stxDisposeEffects;
      }
      else if (window.stx._destroyCallbacks) window.stx._destroyCallbacks.push(__stxDisposeEffects);
    }
    if (typeof window !== 'undefined') window.__STX_CURRENT_ELEMENT__ = __stxPrevEl;
  }
})();`
  return head + body + foot
}

/**
 * Add data-stx-scope attribute to the first element in HTML content.
 *
 * `stamped: false` means the content had no element this could be attached to,
 * which the caller reports: an unstamped scope is registered by the emitted
 * script and then never found by `document.querySelector`, so every binding in
 * the partial stays inert with nothing logged.
 */
function addScopeToRootElement(html: string, scopeId: string): { html: string, mergedIntoExisting: string | null, stamped: boolean, root: string | null } {
  // A partial that carries the page skeleton opens with `<!DOCTYPE html>` and
  // `<html>`, neither of which is a scope root: the doctype is not an element
  // at all, and `<html>` is replaced wholesale when the document is assembled.
  // `<body>` is the element that actually survives into the page and contains
  // the partial's markup, so stamp that one.
  //
  // Before this, the leading `<!DOCTYPE` failed the first-element match
  // outright and the function returned the html untouched — the one shape
  // where a partial declaring signals silently hydrated nothing.
  // stacksjs/stacks#2394.
  if (findBodyOpenTag(html)) {
    const bodyTag = findBodyOpenTag(html)!
    const existingBodyScope = bodyTag.tag.match(/data-stx-scope="([^"]*)"/)
    if (existingBodyScope)
      return { html, mergedIntoExisting: existingBodyScope[1], stamped: true, root: 'body' }

    return {
      html: replaceBodyOpenTag(html, (_tag, attrs) => `<body${attrs} data-stx-scope="${scopeId}">`),
      mergedIntoExisting: null,
      stamped: true,
      root: 'body',
    }
  }

  // Skip comments (real <!-- --> and masked \x00STX_HTML_COMMENT_N\x00
  // placeholders from process.ts), whitespace, and find the first real element
  const leadingLen = skipLeadingHtmlTrivia(html)
  const elementMatch = html.slice(leadingLen).match(/^(<[a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*>|>)/s)
  if (elementMatch) {
    const rootTag = elementMatch[1] + elementMatch[2]
    const root = elementMatch[1].slice(1)
    // Check if root element already has data-stx-scope (from x-data reactive bridge)
    const existingScope = rootTag.match(/data-stx-scope="([^"]*)"/)
    if (existingScope) {
      // Don't add a duplicate — return the existing scope ID so the caller
      // can register signals under that scope instead
      return { html, mergedIntoExisting: existingScope[1], stamped: true, root }
    }
    const before = html.slice(0, leadingLen)
    const tagStart = elementMatch[1]
    const afterTag = elementMatch[2]
    return {
      html: `${before}${tagStart} data-stx-scope="${scopeId}"${afterTag}${html.slice(leadingLen + elementMatch[0].length)}`,
      mergedIntoExisting: null,
      stamped: true,
      root,
    }
  }
  return { html, mergedIntoExisting: null, stamped: false, root: null }
}

// Ids for a render that carries no scope sequence (a caller outside
// processDirectives). Unique, and nothing more: such a render was never the
// same bytes twice.
let scopeIdCounter = 0

/**
 * A scoped partial's id: unique within the document, distinct between pages,
 * and the same every time the page renders (#1945) -- the render's sequence
 * and page key, which components draw from too (see processDirectives). The
 * module counter it replaces made every render of a page with a scoped partial
 * unique, so nothing keyed on the page's bytes could ever be reused.
 */
function includeScopeId(includeFilePath: string, context: Record<string, any>): string {
  const name = path.basename(includeFilePath, '.stx').replace(/[^a-zA-Z0-9]/g, '_')
  const seq = context.__stx_scope_seq as { n: number, key: string } | undefined
  return seq ? `stx_scope_${name}_${++seq.n}_${seq.key}` : `stx_scope_${name}_${++scopeIdCounter}`
}

/**
 * Partials already warned about having signals and no root element.
 *
 * The condition is a property of the file, not of the render: a layout
 * partial is expanded on every request, and repeating the same sentence
 * per page view buries every other line in the log. Once per file per
 * process is enough to be read; editing the partial does not reset it,
 * but a restart does, and that is when a fix gets checked anyway.
 */
const warnedUnscopedSignalPartials = new Set<string>()

/** Partials already warned about for having more than one root. Once per file, as above. */
const warnedMultiRootSignalPartials = new Set<string>()

/** Forget which partials were warned about, for tests. */
export function resetUnscopedSignalWarnings(): void {
  warnedUnscopedSignalPartials.clear()
  warnedMultiRootSignalPartials.clear()
}

const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

/**
 * The tag names of a partial's top-level elements, in order.
 *
 * A partial's scope lives on ONE element, its first, and the runtime finds it
 * with `document.querySelector('[data-stx-scope="id"]')`. Markup after that
 * element at the top level is not inside it, so its bindings resolve against
 * whatever scope encloses the include instead — the layout's, or the page's —
 * where the partial's own signals do not exist. An `:if` on one of them reads
 * `undefined` and the branch never shows; a click handler that sets one runs
 * and changes nothing on screen. No error anywhere.
 *
 * Scripts and styles are left out: they carry no bindings, and a partial's
 * trailing `<style>` is ordinary. A coarse count, like the tag-balance check:
 * scripts, styles, comments and interpolations are blanked first so a `<` in
 * them is not read as markup.
 */
export function topLevelElements(html: string): string[] {
  const blank = (text: string) => text.replace(/[^\n]/g, ' ')
  const markup = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, blank)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    // eslint-disable-next-line no-control-regex
    .replace(/\x00STX_HTML_COMMENT_\d+\x00/g, blank)
    .replace(/\{\{[\s\S]*?\}\}/g, blank)
    .replace(/\{!![\s\S]*?!!\}/g, blank)

  const roots: string[] = []
  let depth = 0
  const tag = /<(\/?)([A-Za-z][\w-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*?(\/?)>/g
  let match: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((match = tag.exec(markup)) !== null) {
    const closing = match[1] === '/'
    const name = match[2]
    const opensNothing = match[3] === '/' || VOID_ELEMENTS.has(name.toLowerCase())
    if (closing) {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth === 0)
      roots.push(name)
    if (!opensNothing)
      depth++
  }
  return roots
}

// Cache for partials to avoid repeated file reads (LRU with max 500 entries)

/**
 * A script the browser treats as data rather than code: any `type` other than
 * the three that execute. Same rule the page pipeline applies in process.ts.
 */
function isDataBlockScript(attrs: string): boolean {
  return /\btype\s*=\s*["'](?!(?:text\/javascript|application\/javascript|module)["'])[^"']*["']/i.test(attrs)
}

export const partialsCache: LRUCache<string, string> = new LRUCache<string, string>(500)

// Global store to track what has been included via @once
// WARNING: This persists across requests in long-running servers!
// Use clearOnceStore() at the start of each request, or use request-scoped tracking via context.__onceStore
export const onceStore: Set<string> = new Set()

/**
 * Clear the @once store - useful for testing and resetting state
 *
 * IMPORTANT: In server environments, call this at the start of each request
 * to prevent @once content from being incorrectly skipped across requests.
 *
 * Alternatively, use request-scoped tracking by setting `context.__onceStore = new Set()`
 * before processing templates. The processor will use context.__onceStore if available.
 *
 * @example
 * ```typescript
 * // Option 1: Clear global store per request
 * app.use((req, res, next) => {
 *   clearOnceStore()
 *   next()
 * })
 *
 * // Option 2: Use request-scoped store (preferred)
 * const context = {
 *   __onceStore: new Set<string>(),
 *   ...otherData
 * }
 * await processDirectives(template, context, filePath, options)
 * ```
 */
export function clearOnceStore(): void {
  onceStore.clear()
}

/**
 * Get the @once store to use - prefers request-scoped if available
 */
function getOnceStore(context: Record<string, any>): Set<string> {
  // Prefer request-scoped store if available
  if (context.__onceStore instanceof Set) {
    return context.__onceStore
  }
  // Fall back to global store (with warning in debug mode)
  return onceStore
}

/**
 * Process @include, @partial, @includeIf, @includeWhen, @includeUnless,
 * @includeFirst, and @once directives.
 *
 * This is the main function for include processing. It handles all include
 * variants and the @once directive for deduplication.
 *
 * @param template - The template string to process
 * @param context - Template context with variables
 * @param filePath - Path to the current template file
 * @param options - STX processing options
 * @param dependencies - Set to track included file dependencies (for caching)
 * @returns The processed template with includes resolved
 *
 * @example
 * ```typescript
 * const deps = new Set<string>()
 * const result = await processIncludes(
 *   '@include("header") <main>Content</main> @include("footer")',
 *   { title: 'My Page' },
 *   '/app/views/home.stx',
 *   options,
 *   deps
 * )
 * // deps now contains paths to header.stx and footer.stx
 * ```
 */
export async function processIncludes(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
  includeStack: Set<string> = new Set(),
): Promise<string> {
  if (
    !template.includes('@include')
    && !template.includes('@partial')
    && !template.includes('@once')
    && !template.includes('@each')
  ) {
    return template
  }

  // Siblings share the same ancestors, but completing one branch must not
  // leave its paths in the chain used to detect cycles in the next branch.
  const ancestors = new Set(includeStack).add(path.resolve(filePath))

  // Get the partials directory and resolve to absolute path if needed
  let partialsDir = options.partialsDir || path.join(path.dirname(filePath), 'partials')

  // Resolve relative paths against the app cwd (not the stx package root).
  if (partialsDir && !path.isAbsolute(partialsDir)) {
    partialsDir = path.resolve(process.cwd(), partialsDir)
  }

  // First handle partial alias (replace @partial with @include) using balanced parsing
  let output = template.includes('@partial') ? replaceDirectiveBalanced(template, '@partial', '@include') : template

  // Process @once directive - content that should only be included once per request
  // Uses request-scoped store if available (context.__onceStore), otherwise falls back to global
  if (output.includes('@once')) {
    const activeOnceStore = getOnceStore(context)

    // eslint-disable-next-line pickier/no-unused-vars
    output = output.replace(/@once([\s\S]*?)@endonce/g, (match, content, _offset) => {
      // Create a unique key for this @once block based on content hash
      const contentHash = content.trim()
      const onceKey = `${filePath}:${contentHash}`

      if (activeOnceStore.has(onceKey)) {
        // Already included, return empty string
        return ''
      }

      // Mark as included and return the content
      activeOnceStore.add(onceKey)
      return content
    })
  }

  // Process special include directives first
  // Process @includeIf directive — rewrite to @include if file exists (balanced parsing)
  {
    const pat = /@includeIf\s*\(/g
    let m: RegExpExecArray | null
    while ((m = pat.exec(output)) !== null) {
      const start = m.index
      const oP = start + m[0].length - 1
      let d = 1, p = oP + 1
      while (p < output.length && d > 0) { if (output[p] === '(') d++; else if (output[p] === ')') d--; p++ }
      if (d !== 0) break
      const inner = output.substring(oP + 1, p - 1)
      const pm = inner.match(/^\s*['"]([^'"]+)['"]/)
      if (!pm) { pat.lastIndex = p; continue }
      const incPath = pm[1]
      const incFile = resolvePath(incPath, partialsDir, filePath)
      let replacement = ''
      if (incFile && await Bun.file(incFile).exists()) {
        dependencies.add(incFile)
        replacement = `@include(${inner})`
      }
      output = output.substring(0, start) + replacement + output.substring(p)
      pat.lastIndex = 0
    }
  }

  // Process @includeWhen/@includeUnless using balanced parsing
  // Handles conditions with commas (e.g., items.slice(0, 5).length > 0)
  for (const [directive, invert] of [['@includeWhen', false], ['@includeUnless', true]] as const) {
    const pat = new RegExp(`${directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'g')
    const emittedDirective = new RegExp(pat.source)
    const chunks: string[] = []
    let copiedThrough = 0
    let offset = 0
    let m: RegExpExecArray | null
    while ((m = pat.exec(output)) !== null) {
      const start = m.index
      const oP = start + m[0].length - 1
      // Find balanced closing paren
      let d = 1, p = oP + 1
      while (p < output.length && d > 0) { if (output[p] === '(') d++; else if (output[p] === ')') d--; p++ }
      if (d !== 0) break
      const inner = output.substring(oP + 1, p - 1)

      // Find the first top-level comma that separates condition from path
      const commaIdx = findTopLevelComma(inner, 0)
      if (commaIdx === -1) { pat.lastIndex = p; continue }

      const condition = inner.substring(0, commaIdx).trim()
      const rest = inner.substring(commaIdx + 1).trim()
      const pathMatch = rest.match(/^\s*['"]([^'"]+)['"]/)
      if (!pathMatch) { pat.lastIndex = p; continue }

      const includePath = pathMatch[1]
      const afterPath = rest.substring(pathMatch[0].length)
      let varsString: string | undefined
      const varsComma = findTopLevelComma(afterPath, 0)
      if (varsComma !== -1) {
        varsString = afterPath.substring(varsComma + 1).trim()
      }

      let replacement = ''
      try {
        const condExpr = `Boolean(${condition})`
        let condResult: boolean
        if (isExpressionSafe(condExpr)) {
          const condFn = createSafeFunction(condExpr, Object.keys(context))
          condResult = Boolean(condFn(...Object.values(context)))
        }
        else {
          condResult = Boolean(safeEvaluate(condExpr, context))
        }

        const shouldInclude = invert ? !condResult : condResult
        if (shouldInclude) {
          const incFile = resolvePath(includePath, partialsDir, filePath)
          if (incFile && await Bun.file(incFile).exists()) dependencies.add(incFile)
          replacement = `@include('${includePath}'${varsString ? `, ${varsString}` : ''})`
        }
      }
      catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        replacement = createDetailedErrorMessage('Include', `Error evaluating ${directive} condition: ${errorMessage}`, filePath, template, start + offset)
      }

      // Rewrite siblings together. Splicing and restarting after each one
      // rebuilds the whole page even when the replacement is empty.
      chunks.push(output.slice(copiedThrough, start), replacement)
      copiedThrough = p
      offset += replacement.length - (p - start)
      pat.lastIndex = p
      // Preserve rescanning when a replacement produces the current directive.
      if (emittedDirective.test(replacement)) {
        chunks.push(output.slice(copiedThrough))
        output = chunks.join('')
        chunks.length = 0
        copiedThrough = 0
        offset = 0
        pat.lastIndex = 0
      }
    }
    if (chunks.length) {
      chunks.push(output.slice(copiedThrough))
      output = chunks.join('')
    }
  }

  // Process @each directive: @each('partial', items, 'itemVar', 'emptyPartial')
  // Renders a partial for each item, or empty partial if array is empty
  {
    const eachPat = /@each\s*\(/g
    let eachMatch: RegExpExecArray | null
    while ((eachMatch = eachPat.exec(output)) !== null) {
      const eStart = eachMatch.index
      const openP = eStart + eachMatch[0].length - 1
      let d = 1, ep = openP + 1
      while (ep < output.length && d > 0) { if (output[ep] === '(') d++; else if (output[ep] === ')') { d--; if (d === 0) break } ep++ }
      if (d !== 0) break
      const innerArgs = output.substring(openP + 1, ep)
      const fullMatch = output.substring(eStart, ep + 1)

      // Parse args: 'partial', arrayExpr, 'itemVar', optional 'emptyPartial'
      const argsMatch = innerArgs.match(/^\s*['"]([^'"]+)['"]\s*,\s*([^,]+)\s*,\s*['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?\s*$/)
      if (!argsMatch) { eachPat.lastIndex = 0; output = output.replace(fullMatch, ''); continue }

      const [, partialName, arrayExpr, itemVar, emptyPartial] = argsMatch

      try {
        // Evaluate the array expression
        let array: unknown
        const trimmedExpr = arrayExpr.trim()
        if (isExpressionSafe(trimmedExpr)) {
          const fn = createSafeFunction(trimmedExpr, Object.keys(context))
          array = fn(...Object.values(context))
        }
else {
          array = safeEvaluate(trimmedExpr, context)
        }

        let replacement = ''
        if (Array.isArray(array) && array.length > 0) {
          for (const item of array) {
            const itemContext = { ...context, [itemVar]: item }
            const processed = await processIncludeHelper(partialName, itemContext, template, eStart)
            replacement += processed
          }
        }
else if (emptyPartial) {
          replacement = await processIncludeHelper(emptyPartial, {}, template, eStart)
        }

        output = output.substring(0, eStart) + replacement + output.substring(ep + 1)
        eachPat.lastIndex = 0
      }
catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        output = output.substring(0, eStart) + createDetailedErrorMessage('Each', `Error in @each: ${errorMessage}`, filePath, template, eStart) + output.substring(ep + 1)
        eachPat.lastIndex = 0
      }
    }
  }

  // Process @includeFirst directive with balanced parenthesis matching
  // This tries multiple includes and uses the first one that exists
  // Supports optional fallback: @includeFirst(['a', 'b'], {}, 'fallback content')
  {
  const includeFirstPat = /@includeFirst\s*\(/g
  let includeFirstMatch: RegExpExecArray | null

  while ((includeFirstMatch = includeFirstPat.exec(output)) !== null) {
    const matchOffset = includeFirstMatch.index
    const openP = matchOffset + includeFirstMatch[0].length - 1
    let d = 1, p = openP + 1
    while (p < output.length && d > 0) { if (output[p] === '(') d++; else if (output[p] === ')') { d--; if (d === 0) break } p++ }
    if (d !== 0) break
    const innerArgs = output.substring(openP + 1, p)
    const fullMatch = output.substring(matchOffset, p + 1)

    // Parse: arrayString, optional varsString, optional fallbackString
    const arrMatch = innerArgs.match(/^\s*(\[[^\]]+\])/)
    if (!arrMatch) { includeFirstPat.lastIndex = 0; output = output.replace(fullMatch, ''); continue }
    const pathArrayString = arrMatch[1]
    let remaining = innerArgs.slice(arrMatch[0].length)

    // Extract vars object using balanced braces
    let varsString: string | undefined
    const varsMatch = remaining.match(/^\s*,\s*\{/)
    if (varsMatch) {
      remaining = remaining.slice(varsMatch[0].length - 1) // keep the {
      let bd = 1, bi = 1
      while (bi < remaining.length && bd > 0) { if (remaining[bi] === '{') bd++; else if (remaining[bi] === '}') { bd--; if (bd === 0) break } bi++ }
      varsString = remaining.substring(0, bi + 1)
      remaining = remaining.slice(bi + 1)
    }

    // Extract fallback
    let fallbackContent: string | undefined
    const fbMatch = remaining.match(/^\s*,\s*['"]([^'"]*)['"]\s*$/)
    if (fbMatch) fallbackContent = fbMatch[1]

    try {
      // Parse the array of paths
      const pathArray = JSON.parse(pathArrayString.replace(/'/g, '"'))

      // Parse local variables if provided using safe evaluation
      let localVars: Record<string, unknown> = {}
      if (varsString) {
        try {
          localVars = safeEvaluateObject(varsString, context)
        }
        catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error)
          // In production, use fallback; in debug mode, show error
          if (options.debug) {
            const errMsg = createDetailedErrorMessage(
                'Include',
                `Error parsing includeFirst variables: ${errorMessage}`,
                filePath,
                template,
                matchOffset,
                fullMatch,
              )
            output = output.replace(fullMatch, () => errMsg)
          }
          else {
            output = output.replace(fullMatch, () => fallbackContent || '')
          }
          continue
        }
      }

      // Try each path in order
      let foundValidPath = false
      for (const includePath of pathArray) {
        // Get the actual file path
        const includeFilePath = resolvePath(includePath, partialsDir, filePath)
        if (!includeFilePath) {
          continue // Skip to next path
        }

        // Check if file exists
        if (await fileExists(includeFilePath)) {
          // Process the include with our helper function
          const processed = await processIncludeHelper(includePath, localVars, template, matchOffset)
          // Use callback to avoid $ pattern interpretation in replacement
          output = output.replace(fullMatch, () => processed)
          foundValidPath = true
          break
        }
      }

      // No valid include found - use fallback or show error based on debug mode
      if (!foundValidPath) {
        if (fallbackContent !== undefined) {
          // Use provided fallback content (callback to avoid $ pattern interpretation)
          output = output.replace(fullMatch, () => fallbackContent!)
        }
        else if (options.debug) {
          // Show detailed error in debug mode
          const debugMsg = createDetailedErrorMessage(
              'Include',
              `None of the includeFirst paths exist: ${pathArrayString}`,
              filePath,
              template,
              matchOffset,
              fullMatch,
            )
          output = output.replace(fullMatch, () => debugMsg)
        }
        else {
          // In production without fallback, silently remove the directive
          // to prevent breaking the page layout
          output = output.replace(fullMatch, '')
        }
      }
    }
    catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      const errMsg = createDetailedErrorMessage(
          'Include',
          `Error processing @includeFirst: ${errorMessage}`,
          filePath,
          template,
          matchOffset,
          fullMatch,
        )
      output = output.replace(fullMatch, () => errMsg)
    }

    // Reset regex to start from beginning since we've modified the string
    includeFirstPat.lastIndex = 0
  }
  }

  // Helper function to resolve paths with path traversal protection
  function resolvePath(includePath: string, partialsDir: string, filePath: string): string | null {
    try {
      // Determine the actual file path
      let includeFilePath = includePath

      // If it doesn't end with .stx, add the extension
      if (!includePath.endsWith('.stx')) {
        includeFilePath = `${includePath}.stx`
      }

      // Normalize the partials directory and template directory for comparison
      const normalizedPartialsDir = path.resolve(partialsDir)
      const templateDir = path.resolve(path.dirname(filePath))

      let resolvedPath: string

      // If it's a relative path without ./ or ../, assume it's in the partials directory
      if (!includeFilePath.startsWith('./') && !includeFilePath.startsWith('../')) {
        for (const directory of options._layerPartialDirs ?? []) {
          const candidate = path.resolve(directory, includeFilePath)
          if (candidate.startsWith(`${path.resolve(directory)}${path.sep}`) && existsSync(candidate))
            return candidate
        }
        resolvedPath = path.resolve(partialsDir, includeFilePath)
      }
      else {
        // Otherwise, resolve from the current template directory
        resolvedPath = path.resolve(templateDir, includeFilePath)
      }

      // Normalize the resolved path
      const normalizedResolvedPath = path.normalize(resolvedPath)

      // Security: Prevent path traversal attacks
      // The resolved path must be within:
      // 1. The partials directory, OR
      // 2. The template directory, OR
      // 3. Any sibling directory within 3 parent levels (for typical app structures)
      const isWithinPartialsDir = normalizedResolvedPath.startsWith(normalizedPartialsDir + path.sep)
        || normalizedResolvedPath === normalizedPartialsDir
      const isWithinTemplateDir = normalizedResolvedPath.startsWith(templateDir + path.sep)
        || normalizedResolvedPath === templateDir

      // Check if within sibling directories (up to 1 level up from template dir)
      // Tightened from 3 levels to prevent reaching project root (.env, configs, etc.)
      let isWithinProjectScope = false
      const projectDir = path.dirname(templateDir)
      if (normalizedResolvedPath.startsWith(projectDir + path.sep)) {
        // Additional safety: reject paths to dotfiles and common sensitive files
        const relPath = path.relative(projectDir, normalizedResolvedPath)
        const segments = relPath.split(path.sep)
        const hasDotSegment = segments.some(s => s.startsWith('.') && s !== '.' && s !== '..')
        if (!hasDotSegment) {
          isWithinProjectScope = true
        }
      }

      if (!isWithinPartialsDir && !isWithinTemplateDir && !isWithinProjectScope) {
        console.error(`Security: Path traversal attempt blocked for include path: ${includePath}`)
        console.error(`  Resolved to: ${normalizedResolvedPath}`)
        console.error(`  Allowed dirs: ${normalizedPartialsDir}, ${templateDir}`)
        return null
      }

      return normalizedResolvedPath
    }
    catch (error) {
      console.error(`Error resolving path ${includePath}: ${error}`)
      return null
    }
  }

  // Add current file to include stack for circular detection
  // Use resolved absolute path for accurate tracking across recursive calls
  /**
   * Render an include failure in place, and tell anyone who asked to be told.
   *
   * Rendering the error where the markup should have been is the right thing in
   * dev — you see it the moment you look at the page. In a BUILD it produces a
   * file nobody would knowingly deploy: one app shipped pre-rendered pages whose
   * header, footer, hero and CTA were all replaced by an ENOENT banner, ANSI
   * escape codes included, while the build printed `Success: 37, Failed: 0` and
   * exited 0. Fifteen failed includes on the home page alone, invisible for
   * three weeks, because nothing except reading the emitted HTML could see them
   * (stacksjs/stx#1921).
   *
   * So the output is unchanged and a callback carries the fact out. Every
   * failure path goes through here rather than calling
   * `createDetailedErrorMessage` directly, so a new one cannot be added that
   * reports nothing — which is how this stayed silent in the first place.
   */
  function includeFailure(includePath: string, message: string, templateStr: string, offsetPos: number): string {
    options.onIncludeError?.({ includePath, templatePath: filePath, message, partialsDir })
    return createDetailedErrorMessage('Include', message, filePath, templateStr, offsetPos)
  }

  // Define a helper function to process a single include
  async function processIncludeHelper(includePath: string, localVars: Record<string, any> = {}, templateStr: string, offsetPos: number): Promise<string> {
    // Get resolved path first to check for circular includes
    const includeFilePath = resolvePath(includePath, partialsDir, filePath)
    if (!includeFilePath) {
      return includeFailure(
        includePath,
        `Could not resolve path for include: ${includePath}`,
        templateStr,
        offsetPos,
      )
    }

    // Check for circular includes using resolved absolute path
    const resolvedIncludePath = path.resolve(includeFilePath)
    if (ancestors.has(resolvedIncludePath)) {
      // Build the include chain for a helpful error message
      const chain = [...ancestors, resolvedIncludePath].map(p => path.basename(p)).join(' -> ')
      return includeFailure(
        includePath,
        `Circular include detected: ${chain}`,
        templateStr,
        offsetPos,
      )
    }

    try {
      // Track dependency
      dependencies.add(includeFilePath)

      // Check if the partial is cached
      // Always read from disk in dev mode — partials may have changed
      // The LRU cache is only useful for production builds
      let partialContent = options._partialSources?.get(resolvedIncludePath)

      if (!partialContent) {
        try {
          partialContent = await Bun.file(includeFilePath).text()
        }
        catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error)
          return includeFailure(
            includePath,
            `Error loading include file ${includePath}: ${errorMessage}`,
            templateStr,
            offsetPos,
          )
        }
      }

      // Strip the partial's own stx comments before anything else looks at
      // it. `processDirectives` removes `{{-- --}}` once, near the top of
      // its pipeline, and only expands includes ~700 lines later — so a
      // comment written inside a partial arrived after the only pass that
      // would have removed it.
      //
      // It did not merely survive, it corrupted the output. `{{--` opens
      // what the expression processor reads as a mustache, so the comment
      // body was evaluated and swallowed and the trailing `--}}` rendered
      // into the page as literal text. Nesting a `{{ }}` inside the comment
      // made it worse: the inner `}}` closed the accidental expression
      // early and the remainder leaked too.
      //
      // Stripping here rather than in the caller keeps comments inert in
      // the one place it matters — their contents are never parsed, so a
      // commented-out `@if` or `{{ }}` stays commented out. `stx init`
      // scaffolds every component with a `{{-- Component: … --}}` header,
      // so this was the first thing a new component did wrong.
      if (partialContent)
        partialContent = partialContent.replace(/\{\{--[\s\S]*?--\}\}/g, '')

      // Streaming SSR (#1746): extract @stream boundaries from the RAW partial
      // before any of the partial's own processing (expressions, loops,
      // conditionals) runs — so each boundary's inner template is captured
      // un-evaluated and can be re-rendered later with $boundary data. Leaves a
      // data-suspense placeholder + fallback in the partial. No-op without @stream.
      if (partialContent && partialContent.includes('@stream')) {
        const { processStreamDirectives } = await import('./streaming')
        partialContent = processStreamDirectives(partialContent, context)
      }

      // #1769: dev-mode tag-balance heads-up on the RAW partial, before SFC
      // extraction / directive processing auto-closes anything. A dropped
      // </div> silently re-parents following siblings and blanks the page with
      // no error at any layer; a coarse per-tag open/close count catches it.
      // On by default in development; opt-in via `debug` elsewhere; off in prod
      // + the test runner. Pre-gated so the dynamic import is dev-only.
      if (partialContent && (options.debug || (!isProduction() && !isTest()))) {
        try {
          const { warnUnbalancedTags } = await import('./template-tag-balance')
          warnUnbalancedTags(partialContent, includeFilePath)
        }
        catch {}
      }

      // Register component tags imported by the partial's own <script> blocks
      // (e.g. `import { Dialog } from '@stacksjs/components'`). Without this
      // step, the import is later stripped during signal-script transformation
      // and the resolver never learns Dialog is a component — so a <Dialog>
      // tag in the partial body falls through to file lookup and errors with
      // `ENOENT: open 'dialog'`. Page-level imports already register via
      // processESImports in the first processComponents pass; this extends
      // that registration into @include'd partials so the second pass picks
      // up tags resolved from partial-scoped imports. See stacksjs/stx#1705.
      try {
        const { processESImports } = await import('./component-renderer')
        partialContent = await processESImports(partialContent, context, includeFilePath, options, dependencies)
      }
      catch (err) {
        if (options.debug)
          console.warn(`[stx] partial ES import extraction skipped for ${includeFilePath}:`, err instanceof Error ? err.message : err)
      }

      // Use the consumed source for both markup and client-script extraction.
      // Component imports register server-rendered tags; preserving the raw
      // import here would bundle the package's entire namespace on the client.
      let workingContent = partialContent

      // Extract the explicit wrapper, preserving client loop, conditional,
      // keyed, and slot templates.
      const templateBlock = findSfcTemplateBlock(workingContent)
      if (templateBlock)
        workingContent = templateBlock.content.trim()

      // Strip script blocks first using comment-aware scanning, then extract /
      // remove styles. The `<style>` extractor below uses a regex that doesn't
      // understand script-tag boundaries, so a literal `<style...>` substring
      // inside a `<script>` comment used to match as if it were a real opening
      // tag and slurp everything up to the next real `</style>`.
      const partialScripts = scanHtmlScriptElements(partialContent)
      let partialContentNoScripts = partialContent
      if (partialScripts.length > 0) {
        const chunks: string[] = []
        let cursor = 0
        for (const s of partialScripts) {
          chunks.push(partialContent.slice(cursor, s.start))
          cursor = s.end
        }
        chunks.push(partialContent.slice(cursor))
        partialContentNoScripts = chunks.join('')
      }

      // Extract <style> content
      const styleMatch = partialContentNoScripts.match(/<style\b([^>]*)>([\s\S]*?)<\/style>/i)
      let preservedStyle = ''
      if (styleMatch) {
        preservedStyle = `<style${styleMatch[1]}>${styleMatch[2]}</style>`
      }

      // Remove script and style tags from working content - except data
      // blocks. A `<script type="application/ld+json">` (or `application/json`,
      // `importmap`, `speculationrules`, ...) is not code: the browser never
      // runs it, and the page pipeline passes it through verbatim for that
      // reason. Here it used to be stripped and re-emitted through the
      // client-script branch below, wrapped in the scope IIFE, so every JSON-LD
      // block in a partial - the usual place for a shared <head> - shipped as
      // JavaScript that no search engine could parse. Left in the markup, its
      // `{!! !!}` and any `@if` around it resolve like the rest of the partial.
      //
      // It is parked behind a placeholder rather than left as-is, because its
      // body still needs `{{ }}` / `{!! !!}` resolving and template expressions
      // do not reach inside <script>. That has to wait until the loop below has
      // run the partial's own <script server>, so the placeholder goes back
      // after it; any @if around it is resolved later, like the rest.
      const dataBlocks: { attrs: string, body: string }[] = []
      const workingScripts = scanHtmlScriptElements(workingContent)
      if (workingScripts.length > 0) {
        const chunks: string[] = []
        let cursor = 0
        for (const s of workingScripts) {
          chunks.push(workingContent.slice(cursor, s.start))
          if (isDataBlockScript(s.attrs)) {
            dataBlocks.push({ attrs: s.attrs, body: workingContent.slice(s.bodyStart, s.bodyEnd) })
            chunks.push(`__STX_DATA_BLOCK_${dataBlocks.length - 1}__`)
          }
          cursor = s.end
        }
        chunks.push(workingContent.slice(cursor))
        workingContent = chunks.join('')
      }
      workingContent = workingContent.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')

      // Create a new context with local variables
      // Make sure parent variables are accessible in includes
      const includeContext = { ...context }
      // #1800: the partial's <script> was stripped above, so stamp the gate from
      // the PRE-strip source. Plain assignment, not a merge: the gate describes
      // THIS partial, and any parent-scoped override still ORs in separately
      // inside processExpressions.
      includeContext.__stx_signals_gate = usesSignalsInScript(partialContent, includeFilePath)

      // Add local variables to the context, ensuring array references are preserved
      for (const [key, value] of Object.entries(localVars)) {
        includeContext[key] = value
      }

      // Extract <script> content (look in original content) using the same
      // comment- and string-aware scanner so HTML-commented scripts never
      // allocate scope ids or emit stray setup blocks (#2390).
      // Complete the per-include server context before preparing any client
      // setup, regardless of the physical order of the SFC script blocks.
      // Stable sorting preserves the relative order within both groups.
      const scriptMatches = partialScripts
        .map(s => ({ attrs: s.attrs, body: partialContent.slice(s.bodyStart, s.bodyEnd) }))
        .sort((a, b) => {
          const aServer = scriptAttributes(a.attrs).has('server')
          const bServer = scriptAttributes(b.attrs).has('server')
          return Number(bServer) - Number(aServer)
        })
      let preservedScript = ''
      // Setups to serve from a file, as the exact text emitted below.
      const sharedScripts = sharedClientScripts(context)
      const shareable: { text: string, scopeId: string, bridge: string, bindings: ReturnType<typeof collectServerDataBindings> }[] = []
      let signalScopeId: string | null = null
      // Whether any script here actually uses the signal API. A plain script
      // gets a scope id too (so useRef and friends can bind), which is why
      // `signalScopeId` alone cannot answer this.
      let declaresSignals = false
      // Whether a plain (non-signal) script registers names for the template:
      // an import, a helper, a store handle (#1766). Those bind against the
      // partial's scope exactly as signals do, so the same element rules apply.
      let registersBindings = false

      for (const scriptMatch of scriptMatches) {
        const scriptAttrs = scriptMatch.attrs
        let scriptContent = scriptMatch.body

        // Data blocks stayed in `workingContent` above; nothing here applies.
        if (isDataBlockScript(scriptAttrs))
          continue

        const isServerScript = scriptAttributes(scriptAttrs).has('server')
        // External `<script src="...">` tags load remote/static code rather
        // than executing an inline body. Keep them verbatim so they neither
        // allocate a scope id nor get wrapped in a dead scope IIFE (#2390).
        if (!isServerScript && /\bsrc\s*=/i.test(scriptAttrs)) {
          preservedScript += `<script${scriptAttrs}>${scriptContent}</script>\n`
          continue
        }
        const shouldTranspile = shouldTranspileTypeScript(scriptAttrs)
        if (!isServerScript)
          validateClientScript(scriptContent, includeFilePath, options.strict)

        // Interpolate `{{ expr }}` / `{!! expr !!}` against the include's
        // context before anything tries to parse this as JavaScript.
        //
        // The page-level pass runs at the top of `processOtherDirectives`,
        // ~150 lines before `processIncludes` expands anything — so a
        // partial's `<script client>` was the one script body that never got
        // it. `const point = {!! vm.mapPoint !!}` reached the bundler as
        // literal text and failed with `Expected identifier but found "!"`,
        // or, when the script needed no bundling, was emitted verbatim as a
        // SyntaxError shipped to the browser. Neither looks like an include
        // problem from the outside, and the dev server disagreed with the
        // build because it interpolates the collected client scripts in a
        // separate pass after the template is fully resolved.
        //
        // Before the CSS extractor and the transpiler deliberately: both
        // parse the body, and a raw directive is not valid JavaScript.
        // stacksjs/stacks#2391.
        let authored = !isServerScript
        if (!isServerScript && scriptContent.trim()) {
          const { interpolateScriptExpressions } = await import('./expressions')
          const source = scriptContent
          scriptContent = interpolateScriptExpressions(scriptContent, includeContext, includePath)
          // A value written into the code is this request's, and keeps it in the page.
          authored = scriptContent === source
        }

        // Vendor CSS side-effect imports MUST be extracted BEFORE
        // `transpileTypeScript` runs — Bun.Transpiler tree-shakes
        // side-effect imports that have no JS bindings, so `import
        // 'foo.css'` would be dropped silently before we ever see it.
        // Pull them out first; the rest of the pipeline operates on the
        // stripped code. Shared with `processClientScript`'s top-level
        // `<script client>` flow via the same exported helpers.
        let vendorStyleTags = ''
        try {
          const { extractAndStripCssImports, renderVendorStyleTags } = await import('./client-script')
          const cssExtraction = extractAndStripCssImports(scriptContent, {
            filePath: includeFilePath,
            projectRoot: process.cwd(),
          })
          scriptContent = cssExtraction.code
          vendorStyleTags = renderVendorStyleTags(cssExtraction.styles)
        }
        catch (err) {
          if (options.debug)
            console.warn(`[stx] vendor-css extractor skipped for ${includeFilePath}:`, err instanceof Error ? err.message : err)
        }

        // Transpile TypeScript if needed
        if (shouldTranspile && scriptContent.trim()) {
          scriptContent = transpileTypeScript(scriptContent)
        }

        // Bundle user imports (`import x from '~/...' | '@/...' | npm packages`)
        // for ALL client-side scripts, not just signal-API ones. Without this
        // step, any bare-spec import surviving into the IIFE wrap crashes the
        // browser with "Cannot use import statement outside a module" — and
        // that's true whether the script uses `state()` or just `useRef()`,
        // since the scope-id hoisting that gates the signal branch isn't what
        // makes imports invalid inside `(function(){…})()`. Hoisted out of
        // the branch below for that reason.
        if (!isServerScript) {
          try {
            // Turn called browser helpers into real imports before asking
            // whether there is anything to bundle, exactly as the page path in
            // processClientScript and the component path in utils.ts already
            // do. This was the third client-script entry point and the only one
            // without it.
            //
            // An include that calls one — Dashboard/UI/Table.stx calls
            // useObjectUrl for its export link — got no import here, so the
            // later destructure pass bound the name off `window.StacksBrowser`
            // instead. Nothing populates that global, so the helper was
            // undefined for the life of the page and the auto-import guard
            // reported it on every navigation. Injecting the import both
            // supplies the helper and gives hasUserImports something to see,
            // which routes the script through the bundler that inlines it.
            const { injectBrowserCoreAutoImports, renderBundledCssTags } = await import('./client-script')
            scriptContent = injectBrowserCoreAutoImports(scriptContent).code
            const { hasUserImports, bundleClientScript } = await import('./client-script-bundler')
            if (hasUserImports(scriptContent)) {
              const bundledCss: string[] = []
              scriptContent = await bundleClientScript(scriptContent, includeFilePath, {
                projectRoot: process.cwd(),
                collectCss: bundledCss,
              })
              if (bundledCss.length > 0)
                vendorStyleTags += renderBundledCssTags(bundledCss, path.basename(includeFilePath) || 'include')
            }
          }
          catch (err) {
            if (options.debug)
              console.warn(`[stx] bundler skipped for ${includeFilePath}:`, err instanceof Error ? err.message : err)
          }

          // …and drop the runtime import the bundler itself just introduced.
          //
          // `stx` stays EXTERNAL through the bundle, so inlining a module that
          // imports from it hoists that module's `import { … } from 'stx'` to
          // the top of the output. The user's own script need never have
          // written one: importing a composable that does is enough, which is
          // why the bundling step above — added for user-authored bare-spec
          // imports — did not cover it.
          //
          // Both branches below wrap this content in a classic IIFE that
          // already destructures the runtime from `window.stx`, and an
          // `import` is a syntax error there. Left in place it threw
          // `SyntaxError: Cannot use import statement outside a module`, and
          // since the throw happens before the scope registers, the partial
          // silently failed to hydrate on every page that included it —
          // interpolations rendered empty and handlers were inert, with the
          // only clue a hydration-invariant warning naming the scope.
          //
          // Shared with the component renderer and the merged page setup so
          // the three wrapping paths cannot drift apart again.
          const { stripStxRuntimeImports } = await import('./signal-processing')
          scriptContent = stripStxRuntimeImports(scriptContent)
        }

        const isSignalScript = hasSignalApis(scriptContent)

        let bridge = ''
        let bindings: ReturnType<typeof collectServerDataBindings> = []
        if (!isServerScript) {
          // A partial's client script is already scoped when it reaches the
          // parent pass, so that pass cannot supply its server-data bridge.
          // Reuse the same referenced-value and client-binding rules as pages
          // and components, inside this include's own setup closure.
          const { collectServerDataBindings, extractBridgeData, serverDataBridge } = await import('./client-script')
          bindings = collectServerDataBindings(scriptContent, extractBridgeData(includeContext))
          bridge = serverDataBridge(bindings)
          if (bridge)
            scriptContent = `${bridge}\n${scriptContent}`
        }

        // Handle signal scripts - transform them for client-side reactivity
        if (isSignalScript && !isServerScript) {
          declaresSignals = true
          // Allocate one scope id per @include so every client script in this
          // partial targets the same root element (#2390).
          const isFirstScopeScript = signalScopeId === null
          signalScopeId ??= includeScopeId(includeFilePath, context)

          // Transform store imports after bundling (the bundler leaves @stores
          // imports external; this rewrites them to the runtime store accessor).
          const resolvedContent = transformStoreImports(scriptContent)
          // Transform the script to register scope variables
          // Add data-stx-scoped attribute to prevent re-processing by processScriptSetup
          const transformedScript = transformScopedScript(resolvedContent, signalScopeId, isFirstScopeScript)
          if (authored)
            shareable.push({ text: transformedScript, scopeId: signalScopeId, bridge, bindings })
          preservedScript += `${vendorStyleTags}<script data-stx-scoped data-stx-run="always" data-stx-owner="${signalScopeId}">${transformedScript}</script>\n`
          continue
        }

        if (isServerScript) {
          // Process server-side script to extract variables into includeContext
          // Only <script server> runs on the server — bare <script> is client-side
          try {
            const { extractVariables } = await import('./variable-extractor')
            await extractVariables(scriptContent, includeContext, includeFilePath)
          }
catch (e) {
            // Script may contain unsupported syntax, continue without extracted variables
            if (options.debug) {
              console.warn(`Warning: Could not extract variables from server script in ${includeFilePath}:`, e)
            }
          }
        }

        // Preserve client-side scripts (non-signal)
        // Bare <script> and <script client> are both client-side — only <script server> runs on server
        // Wrap with data-stx-scoped to prevent re-processing in the parent template's
        // client script pipeline, which would otherwise merge them with other scripts.
        // Same vendor-style prefix as the signal branch — the bundler step above
        // already stripped CSS imports; emit the resolved `<style>` blocks here too.
        if (!isServerScript && !isSignalScript) {
          const extraAttrs = scriptAttrs.replace(/\bclient\b/i, '').trim()
          // Reuse this partial's single scope id when an earlier client script
          // already allocated one so every script matches the stamped root (#2390).
          const isFirstScopeScript = signalScopeId === null
          signalScopeId ??= includeScopeId(includeFilePath, context)

          // Pass through transformStoreImports for parity: non-signal scripts
          // may still `import { x } from '@stores'`, which the bundler marks
          // external and this rewrites to the runtime store accessor.
          const resolvedContent = transformStoreImports(scriptContent)
          // Wrap in the same IIFE-with-stx-globals shell the signal branch
          // uses, registering top-level declarations (#1766) under the shared
          // scope root (#1958, #2390).
          const wrapped = transformScopedScript(resolvedContent, signalScopeId, isFirstScopeScript)
          if (authored)
            shareable.push({ text: wrapped, scopeId: signalScopeId, bridge, bindings })
          if (/__scopeRegistration\["(?!__stx)[^"]+"\]\s*=|Object\.defineProperty\(__scopeRegistration, "(?!__stx)/.test(wrapped))
            registersBindings = true
          preservedScript += `${vendorStyleTags}<script data-stx-scoped data-stx-run="always" data-stx-owner="${signalScopeId}"${extraAttrs ? ` ${extraAttrs}` : ''}>${wrapped}</script>\n`
        }
      }

      if (dataBlocks.length > 0) {
        const { interpolateScriptExpressions } = await import('./expressions')
        workingContent = workingContent.replace(/__STX_DATA_BLOCK_(\d+)__/g, (_token, index: string) => {
          const block = dataBlocks[Number(index)]!
          return `<script${block.attrs}>${interpolateScriptExpressions(block.body, includeContext, includePath)}</script>`
        })
      }

      // If we have a signal script, add data-stx-scope to the root element
      // If the root already has a scope (from x-data), merge into that scope ID
      if (signalScopeId) {
        const scopeResult = addScopeToRootElement(workingContent, signalScopeId)
        workingContent = scopeResult.html
        if (scopeResult.mergedIntoExisting) {
          // Root element already has a scope — update the script to register
          // signals under the existing scope ID instead of the new one.
          //
          // Every quoted occurrence, not only the first registration: the
          // script also looks its root up by id and registers the scope ahead
          // of the body (#1958), and a lookup left on the old id finds nothing,
          // so its hooks went to the global queues. Quoted, because the bare
          // id is a prefix of a longer one (stx_scope_x_1 of stx_scope_x_12).
          const from = signalScopeId
          const to = scopeResult.mergedIntoExisting
          const rename = (script: string): string => script
            .split(`'${from}'`)
            .join(`'${to}'`)
            .split(`"${from}"`)
            .join(`"${to}"`)
          preservedScript = rename(preservedScript)
          for (const script of shareable) {
            if (script.scopeId !== from) continue
            script.text = rename(script.text)
            script.scopeId = to
          }
          signalScopeId = to
        }
        else if (!scopeResult.stamped && declaresSignals && !warnedUnscopedSignalPartials.has(includeFilePath)) {
          // The script registers `window.stx._scopes[id]` and the runtime
          // resolves it with `document.querySelector('[data-stx-scope="id"]')`.
          // With nothing stamped, that query returns null and every binding in
          // the partial is inert — no error, no console output, a page that
          // renders its static half and looks like a data problem. Say so.
          //
          // Only when a script really declares signals. A partial that is
          // nothing but a plain <script> (an IntersectionObserver, a theme
          // toggle) has no bindings to lose, and warning about it on every
          // render of every page that includes it was pure noise. And only
          // once per file: see `warnedUnscopedSignalPartials`.
          warnedUnscopedSignalPartials.add(includeFilePath)
          console.warn(
            `[stx] ${path.relative(process.cwd(), includeFilePath)} declares signals but has no element to scope them to, `
            + `so nothing in it will hydrate. Wrap the partial's markup in a single root element.`,
          )
        }

        // Stamped, but on only the first of several top-level elements: the
        // rest render outside the scope and bind against the page's instead
        // (see topLevelElements). Silent the same way the unstamped case is,
        // so said the same way, once per file.
        //
        // Not only for signals: an import or a helper the partial's script
        // names is registered on the same scope, and a binding in a later
        // top-level element cannot see it either. hq.training's calendar grid
        // imported its compliance label helper and drew the grid in its third
        // top-level element, so on a full load every card's "91% of plan"
        // came out empty while a router swap (which merges scopes into the
        // page's) showed it.
        if (scopeResult.stamped && scopeResult.root !== 'body' && (declaresSignals || registersBindings) && !warnedMultiRootSignalPartials.has(includeFilePath)) {
          const roots = topLevelElements(workingContent)
          if (roots.length > 1) {
            warnedMultiRootSignalPartials.add(includeFilePath)
            console.warn(
              `[stx] ${path.relative(process.cwd(), includeFilePath)} declares ${declaresSignals ? 'signals' : 'bindings'} and has ${roots.length} top-level elements `
              + `(${roots.map(name => `<${name}>`).join(', ')}). Only the first is scoped, so bindings in the others cannot see what this partial's script declares. `
              + `Wrap the partial's markup in a single root element.`,
            )
          }
        }

        // Keep the data-stx-owner stamp on every client script belonging to
        // this partial's stamped root element (#1958, #2390). The router skips
        // owned scripts whose root stayed on the page, so a layout partial is
        // not re-initialized on every navigation. The merge rewrite above
        // already moved the stamp to the merged id when the root already
        // carried a scope.
        //
        // A root that is a component tag keeps no stamp either: the component
        // renders in its place without the id, so no element carries it, and
        // the router reads a missing root as one that stayed. The partial's
        // script would then run on a full load only, even inside the container.
        const ownsRoot = scopeResult.stamped && scopeResult.root !== null && rendersAsElement(scopeResult.root)
        preservedScript = keepOwnerStampOf(preservedScript, ownsRoot ? signalScopeId : null)
      }

      if (sharedScripts) {
        for (const { text, scopeId, bridge, bindings } of shareable) {
          const code = partialClientFactory(text, scopeId, bridge, bindings.map(({ name }) => name))
          if (code)
            sharedScripts.set(text, { factories: [{ code, file: includeFilePath }], call: clientFactoryCall(code, scopeId, bindings.map(({ json, reference }) => reference ?? json)) })
        }
      }

      // Process loops first to handle array iterations
      const { processLoops, reportDeferredLoopWarnings } = await import('./loops')
      let processedContent = processLoops(workingContent, includeContext, includeFilePath, options, true)

      // Process conditionals, then warn about the loops that survived them.
      processedContent = processConditionals(processedContent, includeContext, includeFilePath)
      processedContent = reportDeferredLoopWarnings(processedContent)

      // As at page level, expand nested includes after their enclosing loop
      // and condition resolve. Their arguments can read the iteration scope.
      if (processedContent.includes('@include') || processedContent.includes('@partial')) {
        processedContent = await processIncludes(processedContent, includeContext, includeFilePath, options, dependencies, ancestors)
      }

      // The SEO directives read variables, and a head partial is where those
      // are computed: the canonical URL, this page's preview card, structured
      // data. Left for the page-level pass they were evaluated against the
      // page's context, where the partial's own variables do not exist, and
      // every tag naming one was dropped without a word. Resolve them here,
      // in the partial's scope, like its expressions.
      const { processMetaDirectives, processSeoDirective, processStructuredData } = await import('./seo')
      processedContent = processMetaDirectives(processedContent, includeContext, includeFilePath, options)
      processedContent = processStructuredData(processedContent, includeContext, includeFilePath)
      processedContent = processSeoDirective(processedContent, includeContext, includeFilePath, options)

      // Process expressions.
      // The partial's <script> was stripped above (line ~925) so the style/script
      // extractors and the parent's client-script pipeline don't double-process it.
      // That also hides the partial's own state()/derived() from processExpressions'
      // usesSignalsInScript gate, which would then evaluate `{{ signalCall() }}`
      // server-side (undefined → emptied) and consume the marker, leaving nothing
      // for the runtime to bind — the partial renders permanently blank. Recover the
      // gate from the FULL partial content so a partial with a client signal script
      // preserves {{ }} just like a top-level page. See stacksjs/stx#1758.
      processedContent = processExpressions(processedContent, includeContext, includeFilePath)

      // Append preserved style and script for SFC support
      if (preservedStyle) {
        processedContent += '\n' + preservedStyle
      }
      if (preservedScript) {
        processedContent += '\n' + preservedScript
      }

      return processedContent
    }
    catch (error: unknown) {
      if (error instanceof StxValidationError)
        throw error
      const errorMessage = error instanceof Error ? error.message : String(error)
      return includeFailure(
        includePath,
        `Error processing include ${includePath}: ${errorMessage}`,
        templateStr,
        offsetPos,
      )
    }
  }

  // Find all includes using balanced parsing (handles nested objects in variables)
  const includePattern = /@include\s*\(/g
  const emittedInclude = /@include\s*\(/
  let includeMatch: RegExpExecArray | null
  const chunks: string[] = []
  let copiedThrough = 0

  while ((includeMatch = includePattern.exec(output)) !== null) {
    const matchStart = includeMatch.index
    const openParen = matchStart + includeMatch[0].length - 1

    // Find balanced closing paren
    let depth = 1
    let pos = openParen + 1
    while (pos < output.length && depth > 0) {
      if (output[pos] === '(') depth++
      else if (output[pos] === ')') depth--
      pos++
    }
    if (depth !== 0) break

    const inner = output.substring(openParen + 1, pos - 1)

    // Parse: 'path' or "path" optionally followed by , { vars }
    const pathMatch = inner.match(/^\s*['"]([^'"]+)['"]/)
    if (!pathMatch) {
      includePattern.lastIndex = pos
      continue
    }

    const includePath = pathMatch[1]
    let varsString: string | undefined

    // Check for comma + vars after path
    const afterPath = inner.substring(pathMatch[0].length)
    const commaIdx = findTopLevelComma(afterPath, 0)
    if (commaIdx !== -1) {
      varsString = afterPath.substring(commaIdx + 1).trim()
    }

    let localVars: Record<string, unknown> = {}
    let replacement: string | undefined
    if (varsString) {
      try {
        localVars = safeEvaluateObject(varsString, context)
      }
      catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        replacement = createDetailedErrorMessage(
          'Include',
          `Error parsing include variables for ${includePath}: ${errorMessage}`,
          filePath,
          template,
          matchStart,
        )
      }
    }

    replacement ??= await processIncludeHelper(includePath, localVars, template, matchStart)
    chunks.push(output.slice(copiedThrough, matchStart), replacement)
    copiedThrough = pos
    includePattern.lastIndex = pos
    // A partial normally expands its own includes. If its final output still
    // contains one, rescan as before. Ordinary siblings share one rebuild.
    if (emittedInclude.test(replacement)) {
      chunks.push(output.slice(copiedThrough))
      output = chunks.join('')
      chunks.length = 0
      copiedThrough = 0
      includePattern.lastIndex = 0
    }
  }

  if (chunks.length) {
    chunks.push(output.slice(copiedThrough))
    output = chunks.join('')
  }

  return output
}

// =============================================================================
// Stack Directives
// =============================================================================

/**
 * Process @push and @prepend directives to collect content into named stacks.
 *
 * This function extracts stack content and removes the directives from output.
 * The collected content is stored in the `stacks` object for later rendering.
 *
 * @param template - The template string to process
 * @param stacks - Object to collect stack content (mutated)
 * @returns Template with @push/@prepend directives removed
 *
 * @example
 * ```typescript
 * const stacks: Record<string, string[]> = {}
 * const result = processStackPushDirectives(`
 *   @push('scripts')
 *     <script src="app.js"></script>
 *   @endpush
 *   <div>Content</div>
 * `, stacks)
 * // result = '\n  <div>Content</div>\n'
 * // stacks = { scripts: ['<script src="app.js"></script>'] }
 * ```
 */
export function processStackPushDirectives(template: string, stacks: Record<string, string[]>): string {
  if (!template.includes('@push') && !template.includes('@prepend'))
    return template

  let result = template

  // Process @push / @prepend directives with balanced parsing (O(n) via global lastIndex)
  function processStackDirective(src: string, directive: string, endDirective: string, prepend: boolean): string {
    const openToken = `@${directive}`
    if (!src.includes(openToken))
      return src

    let out = src
    const pat = new RegExp(`@${directive}\\(['"]([^'"]+)['"]\\)`)
    const openRe = new RegExp(`@${directive}\\(`, 'g')
    const closeRe = new RegExp(`@${endDirective}(?![a-z])`, 'g')
    const endTokenLen = endDirective.length + 1

    while (true) {
      const m = pat.exec(out)
      if (!m) break
      const startPos = m.index
      const name = m[1]
      const contentStart = startPos + m[0].length

      // Find matching end tag using balanced depth without O(n^2) slicing
      let depth = 1
      let searchPos = contentStart
      let endPos = -1
      while (depth > 0 && searchPos < out.length) {
        openRe.lastIndex = searchPos
        closeRe.lastIndex = searchPos
        const nextOpenMatch = openRe.exec(out)
        const nextCloseMatch = closeRe.exec(out)
        const nextOpen = nextOpenMatch ? nextOpenMatch.index : Infinity
        const nextClose = nextCloseMatch ? nextCloseMatch.index : Infinity
        if (nextOpen < nextClose) {
          depth++
          searchPos = nextOpen + (nextOpenMatch![0].length || 1)
        }
        else if (nextClose < Infinity) {
          depth--
          if (depth === 0) {
            endPos = nextClose
            break
          }
          searchPos = nextClose + endTokenLen
        }
        else {
          break
        }
      }
      if (endPos === -1) break

      const content = out.slice(contentStart, endPos)
      if (!stacks[name]) stacks[name] = []
      if (prepend) stacks[name].unshift(content)
      else stacks[name].push(content)

      out = out.substring(0, startPos) + out.substring(endPos + endTokenLen)
    }
    return out
  }

  result = processStackDirective(result, 'push', 'endpush', false)
  result = processStackDirective(result, 'prepend', 'endprepend', true)

  return result
}

/**
 * Process @stack directives by replacing them with collected stack content.
 *
 * This should be called AFTER `processStackPushDirectives` has collected
 * all @push and @prepend content.
 *
 * @param template - The template string with @stack directives
 * @param stacks - Object containing collected stack content
 * @returns Template with @stack directives replaced by their content
 *
 * @example
 * ```typescript
 * const stacks = {
 *   scripts: ['<script src="a.js"></script>', '<script src="b.js"></script>'],
 *   styles: ['<link rel="stylesheet" href="app.css">']
 * }
 * const result = processStackReplacements(`
 *   <head>@stack('styles')</head>
 *   <body>...@stack('scripts')</body>
 * `, stacks)
 * ```
 */
export function processStackReplacements(template: string, stacks: Record<string, string[]>): string {
  if (!template.includes('@stack'))
    return template

  // Replace @stack directives with their content
  // eslint-disable-next-line pickier/no-unused-vars
  return template.replace(/@stack\(['"]([^'"]+)['"]\)/g, (match, name) => {
    // No content? Return empty string
    if (!stacks[name] || stacks[name].length === 0) {
      return ''
    }

    // Join all stack entries with newlines to preserve formatting
    return stacks[name].join('\n')
  })
}

// expandStxLinks and buildStxLinkAnchor removed — StxLink is now a builtin
// component handled by component-renderer.ts via the ComponentRegistry
