/**
 * Runtime Injection Module
 *
 * Handles injecting the signals runtime, browser runtime, and SPA router
 * script into rendered HTML templates.
 *
 * @module runtime-injection
 */

import { bodyCloseIndex, headCloseIndex, insertBeforeHeadClose, routerDisabledForDocument } from './document-tags'
import { headInsertionPoint } from './head-injection'
import { routerFeaturesFromConfig } from './build-features'
import type { StxOptions } from './types'
import { BROWSER_CORE_IMPORTS } from './browser-core-imports'
import { getOwnedRouteMatchers } from './owned-routes'
import { injectPrefetchEndpoints } from './prefetch-discovery'
import { toScriptJson } from './script-json'
import { findBodyOpenTag, replaceBodyOpenTag } from './find-body-tag'
import { findFirstScriptTag } from './first-script-tag'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { inlineEventHandlers, scriptAttributes, scriptContainsCode } from './script-attributes'
// Static: `builtins/tooltip` exports one pure function and imports nothing, so
// there is no cycle and no cost to pulling it in here.
import { getTooltipRuntime } from './builtins/tooltip'

/**
 * Inject an @stacksjs/browser initialization input into a template that will
 * continue through STX client-script processing. The later bundling pass turns
 * this package specifier into browser-ready code.
 *
 * IMPORTANT: Only checks CLIENT scripts (not <script server>).
 * Server scripts should use the server ORM directly, not browser functions.
 */
export function injectBrowserRuntime(template: string): string {
  // Don't inject if the bootstrap is already there, or the page defines the
  // global itself.
  //
  // Deliberately NOT a bare `includes('window.StacksBrowser')`. The
  // client-script pass emits `var { useObjectUrl } = window.StacksBrowser || {}`
  // for exactly the templates that need this module, and it runs first — so
  // that test saw its own reason to inject and read it as proof the work was
  // already done. The module was then never loaded, and every auto-imported
  // name in that destructure resolved to undefined against a global nothing
  // had defined.
  //
  // A read of the global is what asks for the bootstrap; only an assignment to
  // it means someone else has supplied one. The `[^=]` keeps `===` from
  // counting as an assignment, and `|| {}` after the name is a read, so the
  // generated destructure no longer suppresses the thing it depends on.
  const alreadyBootstrapped = /import\s+['"]@stacksjs\/browser['"]/.test(template)
  const pageSuppliesGlobal = /\bStacksBrowser\s*=[^=]/.test(template)
  if (alreadyBootstrapped || pageSuppliesGlobal) {
    return template
  }

  // Extract only CLIENT script content (exclude <script server> blocks)
  // Client scripts are: <script>, <script client>, <script type="module">, etc.
  // Server scripts are: <script server>
  // eslint-disable-next-line no-super-linear-backtracking
  const clientScriptRegex = /<script\b(?![^>]*\bserver\b)[^>]*>([\s\S]*?)<\/script>/gi
  let clientCode = ''
  let match: RegExpExecArray | null

  while ((match = clientScriptRegex.exec(template)) !== null) {
    clientCode += match[1] + '\n'
  }

  // Also check template expressions ({{ }}) which execute on client
  const templateExprRegex = /\{\{([\s\S]*?)\}\}/g
  while ((match = templateExprRegex.exec(template)) !== null) {
    clientCode += match[1] + '\n'
  }

  // If no client code, no need for browser runtime
  if (!clientCode.trim()) {
    return template
  }

  // The names that make this template need @stacksjs/browser are exactly the
  // names the client-script pass will auto-import from it. This used to be a
  // second hand-maintained list, and it had drifted several names behind:
  // BrowserQueryError, browserAuth, getBrowserConfig, createBrowserDb,
  // isBrowser and useObjectUrl were both promised by the
  // auto-import manifest but did not count as a reason to load the module.
  //
  // A page whose client code used only those got the destructure without the
  // module: `var { useObjectUrl } = window.StacksBrowser || {}` against a
  // global nothing had defined. Every one of them came out undefined, and the
  // page reported it through the auto-import guard rather than by failing at
  // the call site — so it read as a packaging warning rather than as the
  // missing bootstrap it was.
  //
  // Reading the manifest directly is what keeps the two ends honest. That is
  // the reason browser-core-imports.ts is a leaf module importing nothing:
  // it already had two readers, and this is the third.
  const coreSymbols = BROWSER_CORE_IMPORTS

  // Check for core browser utilities in CLIENT code only
  const usesCoreSymbols = coreSymbols.some(sym => {
    const regex = new RegExp(`\\b${sym}\\b`)
    return regex.test(clientCode)
  })

  // Check for model usage in CLIENT code only (PascalCase + query methods)
  // Exclude JS built-ins that are PascalCase (Promise.all, Object.keys, Array.from, etc.)
  const jsBuiltins = new Set(['Promise', 'Object', 'Array', 'Map', 'Set', 'Date', 'Error', 'JSON', 'Math', 'Number', 'String', 'RegExp', 'Symbol', 'WeakMap', 'WeakSet', 'Proxy', 'Reflect', 'Intl', 'URL', 'URLSearchParams', 'FormData', 'Headers', 'Request', 'Response', 'AbortController', 'EventTarget', 'Element', 'Document', 'Node', 'Window', 'Console', 'Storage', 'Navigator', 'Blob', 'File', 'FileReader', 'HTMLElement', 'SVGElement', 'Event', 'CustomEvent', 'DOMParser', 'XMLSerializer', 'WebSocket', 'Worker', 'SharedWorker', 'IntersectionObserver', 'MutationObserver', 'ResizeObserver', 'PerformanceObserver', 'Notification', 'Bun', 'Buffer', 'Process'])
  const modelPattern = /\b([A-Z][a-zA-Z0-9]*)\s*\.\s*(all|find|first|get|where|orderBy|orderByDesc|limit|select|pluck|create|update|delete)\s*\(/g
  let modelMatch: RegExpExecArray | null
  let usesModels = false
  while ((modelMatch = modelPattern.exec(clientCode)) !== null) {
    if (!jsBuiltins.has(modelMatch[1])) {
      usesModels = true
      break
    }
  }

  if (!usesCoreSymbols && !usesModels) {
    return template
  }

  // Inject a module input that loads @stacksjs/browser. The regular client
  // script pass bundles it before the rendered document leaves the compiler.
  // The browser module auto-initializes and loads all app models dynamically
  // This must run before component scripts
  const browserScript = `<script type="module">
// STX: Auto-load @stacksjs/browser (auto-initializes API and loads models)
import '@stacksjs/browser'
</script>`

  // Inject before other scripts in <head>, or before </head>
  if (template.includes('</head>')) {
    const headEndPos = headCloseIndex(template)
    const headSection = template.slice(0, headEndPos)
    const firstScriptPos = headSection.indexOf('<script')

    if (firstScriptPos !== -1) {
      return template.slice(0, firstScriptPos) + browserScript + '\n' + template.slice(firstScriptPos)
    }
    return insertBeforeHeadClose(template, browserScript)
  }

  // Same reason as the setup wiring in process.ts: the first `<body` in the
  // document can be prose inside a style block or a comment, and injecting the
  // runtime there puts the script inside CSS, where it never executes.
  const bodyTag = findBodyOpenTag(template)
  if (bodyTag) {
    return replaceBodyOpenTag(template, tag => `${tag}\n${browserScript}`)
  }

  return browserScript + '\n' + template
}

/**
 * Does this rendered page ship the signals runtime?
 *
 * Answers the question the SPA router cannot: a fragment never carries the
 * runtime, so swapping one into a page that has none leaves it permanently
 * unhydrated. The router used to guess from markers in the fragment markup and
 * missed the shape that has no markers at all — reactive syntax with no setup
 * function, whose only stamp is `data-stx-auto` on `<body>`, which the fragment
 * excludes (stacksjs/stx#1827). The server knows, because it is the thing that
 * decided; it reports the answer in `X-STX-Runtime` on fragment responses.
 *
 * Deliberately keyed on the same marker `injectSignalsRuntime` writes and
 * checks below, so the two cannot disagree about what "has a runtime" means.
 * Pass the FULL page, before it is reduced to the container's inner content.
 */
export function pageShipsSignalsRuntime(fullPageHtml: string): boolean {
  return fullPageHtml.includes('data-stx-runtime')
}

export function scriptNeedsSignalsRuntime(body: string): boolean {
  const reach = /window\.stx\s*\.\s*[A-Za-z_$]|\}\s*=\s*window\.stx\s*;/g
  for (const match of body.matchAll(reach)) {
    const preceding = body.slice(Math.max(0, match.index - 80), match.index)
    if (!/if\s*\(\s*window\.stx\s*\)|window\.stx\s*&&/.test(preceding))
      return true
  }
  return false
}

/**
 * Does this rendered output contain a script that will THROW without the
 * signals runtime?
 *
 * The safety net for stacksjs/stx#1820. Two independent decisions used to be
 * made about the same page — `hasSignalsSyntax` decided whether to inject the
 * runtime, and the client-script pass separately decided to emit
 * `window.stx.mount(...)` — and nothing reconciled them. When they disagreed
 * the page died on its first client line with "Cannot read properties of
 * undefined (reading 'mount')", taking every handler defined in that block
 * with it.
 *
 * Widening the gate does not fix that; it only makes the disagreement rarer,
 * and it has already been widened twice. The gate is also evaluated against a
 * template `processEventDirectives` has already rewritten, so an `@event=`
 * page cannot match it however many patterns are added. This asks the opposite
 * question, of the finished output, where no ordering can hide the answer: did
 * we emit something that requires the runtime?
 *
 * Keyed on an UNGUARDED reach for `window.stx`, because that is precisely what
 * throws. The guarded spellings the compiler also emits are all safe and must
 * not trigger injection:
 *
 *   var { state } = window.stx || window;   // falls back
 *   var s = window.stx || {};               // falls back
 *   window.stx = window.stx || {};          // self-initializing
 *   if (window.stx) window.stx._latestSetup = null;   // guarded
 *
 * The appearance bootstrap is the reason this runs before that directive is
 * processed: it emits a self-contained `data-stx-scoped` script on pages with
 * no reactivity at all, so keying on the presence of a client script — the
 * obvious invariant, and the one the issue suggested — would pull the runtime
 * onto every static page that sets a theme.
 */
export function outputNeedsSignalsRuntime(html: string): boolean {
  // The built-in boundary owns initially hidden content even without a script.
  if (html.includes('data-stx-suspense') && scanHtmlTags(html).some(tag =>
    !tag.closing && /^\s+data-stx-suspense(?=\s|$)/.test(tag.attributes),
  )) return true

  if (!html.includes('window.stx'))
    return false

  // Only code can fail on an unguarded reach for window.stx. Inert island
  // setup also counts because it becomes executable when hydrated.
  for (const script of scanHtmlScriptElements(html)) {
    const attrs = scriptAttributes(script.attrs)
    const type = attrs.get('type')
    if (attrs.has('src') || (!scriptContainsCode(attrs) && type !== 'stx/island' && type !== 'application/stx-pending'))
      continue

    if (scriptNeedsSignalsRuntime(html.slice(script.bodyStart, script.bodyEnd)))
      return true
  }
  for (const handler of inlineEventHandlers(html)) {
    if (scriptNeedsSignalsRuntime(handler))
      return true
  }

  return false
}

/**
 * Place the runtime tag so it precedes anything that reaches for it, without
 * landing ahead of the doctype.
 *
 * The rule used to be "insert before the first `<script` in the entire
 * document", and the reason is real: a layout script can appear before `<head>`,
 * and the runtime has to come first or that script throws. What it never asked
 * was whether that offset is ahead of `<!DOCTYPE html>`.
 *
 * On a page using a full-document layout whose `<head>` contains no script of
 * its own, it is. The runtime — and the store block that anchors to it — then
 * get prepended above the doctype, and a start tag before the doctype puts the
 * document in QUIRKS MODE. Measured on a real app: `document.compatMode` was
 * `BackCompat` on the one page in that shape and `CSS1Compat` on every other
 * page of the same site. It serves 200, screenshots correctly and logs no
 * console error, so nothing short of `compatMode` catches it — the page just
 * quietly uses a different box model than the rest of the site.
 * See stacksjs/stx#1899.
 *
 * So the first-script rule still wins whenever it lands after the doctype,
 * which covers both the layout-script case it was written for and fragments,
 * which have no doctype at all. Only when it would jump the doctype do we fall
 * through to the head, which is both valid and still ahead of every script in
 * the document.
 */
export function computeRuntimeInsertionParts(
  template: string,
  runtimeScript: string,
  afterRuntime = '',
): { at: number, parts: string[] } {
  // Not `indexOf('<script')`: the first `<script` can be inert template
  // content, and a runtime placed beside it never runs (see first-script-tag).
  const firstScript = findFirstScriptTag(template)
  const doctype = template.search(/<!doctype\b/i)

  if (firstScript !== -1 && (doctype === -1 || firstScript > doctype))
    return { at: firstScript, parts: afterRuntime ? [runtimeScript, afterRuntime, '\n'] : [runtimeScript, '\n'] }

  // At the head opening rather than before `</head>`: the head can hold scripts
  // of its own, and the runtime has to precede them. `headInsertionPoint` puts
  // it after a leading `<meta charset>` -- the runtime is the entire client
  // library, so landing ahead of the encoding declaration pushes it far past
  // the 1024 bytes the spec allows, and the end-of-pipeline hoist that used to
  // repair that rebuilt the whole document to move three bytes (#1945).
  const headAt = headInsertionPoint(template)
  if (headAt !== null)
    return { at: headAt, parts: afterRuntime ? ['\n', runtimeScript, afterRuntime] : ['\n', runtimeScript] }

  if (template.includes('</head>')) {
    const idx = headCloseIndex(template)
    return { at: idx, parts: afterRuntime ? [runtimeScript, afterRuntime, '\n'] : [runtimeScript, '\n'] }
  }

  // Same reason as injectBrowserRuntime above: the first `<body` in the source
  // can be prose in a comment or a style block, so find the real tag.
  const bodyTag = findBodyOpenTag(template)
  if (bodyTag)
    return { at: bodyTag.index + bodyTag.tag.length, parts: afterRuntime ? ['\n', runtimeScript, afterRuntime] : ['\n', runtimeScript] }

  return { at: 0, parts: afterRuntime ? [runtimeScript, afterRuntime, '\n'] : [runtimeScript, '\n'] }
}

function computeRuntimeInsertion(template: string, runtimeScript: string): { at: number, text: string } {
  const { at, parts } = computeRuntimeInsertionParts(template, runtimeScript)
  return { at, text: parts.join('') }
}

export interface RuntimeDocumentEdit {
  start: number
  end: number
  text: string
}

export type RuntimeExtraInsertion = { at: number, text: string } | readonly RuntimeDocumentEdit[]

export function hasInjectedSignalsRuntime(template: string): boolean {
  return template.includes('data-stx-runtime') || template.includes('window.stx.state') || template.includes('STX Signals Runtime')
}

export function applyRuntimeEdits(template: string, edits: readonly RuntimeDocumentEdit[]): string {
  if (edits.length === 0)
    return template
  const ordered = edits
    .map((edit, order) => ({ start: edit.start, end: edit.end, text: edit.text, order }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.order - b.order)

  const chunks: string[] = []
  let cursor = 0
  for (const edit of ordered) {
    if (edit.start > cursor)
      chunks.push(template.slice(cursor, edit.start))
    if (edit.text)
      chunks.push(edit.text)
    cursor = edit.end
  }
  if (cursor < template.length)
    chunks.push(template.slice(cursor))
  return chunks.join('')
}

/**
 * Build the `<script data-stx-runtime>` tag for the active build mode without
 * splicing it into a document, so callers can combine runtime injection with
 * head injections and dependent page bundles in one rebuild (#1945).
 */
export async function buildSignalsRuntimeTag(options: StxOptions): Promise<string> {
  // Serve mode: reference the shared runtime instead of repeating it in every
  // rendered document, under a content-addressed URL the Bun serve adapter
  // answers immutably (see getServeClientAsset for why it is not a fixed one).
  if (options.buildMode === 'serve') {
    const { getServeClientAsset } = await import('./caching')
    const { url } = await getServeClientAsset('runtime', options.debug === true)
    return `<script data-stx-runtime src="${url}"></script>`
  }

  // Build mode: emit a placeholder reference instead of inlining the full runtime.
  // The production builder will replace this with a fingerprinted <script src> tag.
  if (options.buildMode === 'compile') {
    return `<script data-stx-runtime src="/__stx/runtime.__STX_HASH__.js"></script>`
  }

  // Use cached runtime (identical for every page, never changes during dev session)
  const { getCachedSignalsRuntime } = await import('./caching')
  const runtime = await getCachedSignalsRuntime(options.debug)
  return `<script data-stx-scoped data-stx-runtime>${runtime}</script>`
}

function placeRuntimeTag(
  template: string,
  runtimeScript: string,
  extraInsertion?: RuntimeExtraInsertion | null,
): string {
  const rt = computeRuntimeInsertion(template, runtimeScript)
  if (!extraInsertion)
    return template.slice(0, rt.at) + rt.text + template.slice(rt.at)
  if (Array.isArray(extraInsertion)) {
    if (extraInsertion.length === 0)
      return template.slice(0, rt.at) + rt.text + template.slice(rt.at)
    return applyRuntimeEdits(template, [{ start: rt.at, end: rt.at, text: rt.text }, ...extraInsertion])
  }
  // Splice both the signals runtime and page setup in one rebuild instead of
  // materializing the ~400KB+ document twice back-to-back (#1945).
  const single = extraInsertion as { at: number, text: string }
  if (rt.at <= single.at) {
    return template.slice(0, rt.at)
      + rt.text
      + template.slice(rt.at, single.at)
      + single.text
      + template.slice(single.at)
  }
  return template.slice(0, single.at)
    + single.text
    + template.slice(single.at, rt.at)
    + rt.text
    + template.slice(rt.at)
}

/**
 * Inject STX signals runtime into the template, optionally splicing additional
 * document edits (such as page setup code, script removal, and owner markers)
 * in the same rebuild.
 * The runtime provides client-side reactivity.
 */
export async function injectSignalsRuntime(
  template: string,
  options: StxOptions,
  extraInsertion?: RuntimeExtraInsertion | null,
): Promise<string> {
  // Don't inject if actual signals runtime is already present
  // Check for the runtime's unique signature (state, derived, effect assignment),
  // not just any 'window.stx =' which could be scope registration from includes
  if (hasInjectedSignalsRuntime(template)) {
    if (!extraInsertion)
      return template
    if (Array.isArray(extraInsertion))
      return applyRuntimeEdits(template, extraInsertion)
    const single = extraInsertion as { at: number, text: string }
    return template.slice(0, single.at) + single.text + template.slice(single.at)
  }

  // String concatenation throughout placeRuntimeTag, not String.replace(), so a
  // `$&` or `$1` inside the inlined runtime cannot be read as a replacement
  // pattern.
  const runtimeTag = await buildSignalsRuntimeTag(options)
  return placeRuntimeTag(template, runtimeTag, extraInsertion)
}

/**
 * Whether the finished page has an element carrying `x-tooltip`.
 *
 * Asked of the OUTPUT rather than the source, for the reason
 * `outputNeedsSignalsRuntime` is: both the attribute and every rewrite that
 * could have produced it have happened by then, so no processing order can hide
 * the answer.
 *
 * Anchored on `<` … so the name has to sit inside a tag: documentation prose
 * that merely names the attribute does not pull a runtime onto the page. The
 * attribute value is allowed to contain `>` — a tooltip reading `a > b` is
 * ordinary — so the scan walks to the quote rather than to the first `>`.
 */
export function outputNeedsTooltipRuntime(html: string): boolean {
  return /<[a-z][^>]*?\sx-tooltip\s*=/i.test(html)
}

/**
 * Ship the `x-tooltip` runtime on any page that uses the attribute.
 *
 * `getTooltipRuntime()` was written, exported from `builtins/index.ts`, and
 * called by nothing — two definitions and zero call sites, in stx and in
 * `bun-plugin-stx`. `registerBuiltins()` registers ten builtins and tooltip is
 * not one of them, so the attribute reached the DOM and nothing ever acted on
 * it. Hovering showed the native `title` tooltip, which would have shown anyway
 * (stacksjs/stx#1922).
 *
 * The dead export was not merely unused: the codemod's largest and only
 * auto-fixable rule rewrites `title=` into `x-tooltip=`, so every consuming
 * codebase was being pointed at an attribute that had never worked. It read as
 * an adoption problem — `codemod.d.ts` records `x-tooltip` as "delivered and
 * used zero times" — when the cause was that there was nothing to adopt.
 *
 * Not a registered builtin, because it is not a component: it is one delegated
 * listener pair on `document`, so it costs nothing when no element matches and
 * covers elements added later without per-element wiring. Injected only when the
 * attribute is present, and before the CSP pass so a nonce still reaches it.
 */
export function injectTooltipRuntime(html: string): string {
  if (html.includes('data-stx-tooltip-runtime') || !outputNeedsTooltipRuntime(html))
    return html

  const tag = `<script data-stx-scoped data-stx-tooltip-runtime>${getTooltipRuntime()}</script>`

  /*
   * `lastIndexOf`, never `.replace('</body>', …)`.
   *
   * The FIRST `</body>` in a document is routinely inside a script's string
   * content — the router runtime and the x-element runtime both contain one —
   * and replacing that occurrence injects this script into the middle of
   * another one, breaking the page. See CLAUDE.md item 24.
   */
  const bodyIdx = bodyCloseIndex(html)
  if (bodyIdx === -1)
    return `${html}\n${tag}`

  return `${html.slice(0, bodyIdx)}${tag}\n${html.slice(bodyIdx)}`
}

/**
 * Inject the SPA router script into the template.
 * The router is provided by the canonical router in packages/router/src/client.ts.
 * It guards against double-initialization so it's safe to inject alongside @stxRouter.
 */
/**
 * Matches the router's own `<script>` tag, and only that.
 *
 * Two things have to be true for a match, and the `includes('data-stx-router')`
 * this replaces checked neither: the attribute must sit inside a `<script>`
 * OPENING tag (`[^>]*` cannot cross the `>` into a script body), and the
 * attribute name must END where the name ends.
 *
 * The signals runtime is inlined into every reactive page well before this
 * runs, and it contains the selector `[data-stx-router-container]` — its own
 * container lookup. `data-stx-router` is a prefix of that attribute, so the old
 * guard read "already injected" for any page carrying the runtime and returned
 * the template untouched.
 *
 * The effect was invisible and exactly backwards: a static page got SPA
 * navigation, and the moment it grew an `x-data` it silently dropped back to
 * full document loads — re-rendering the nav, the sidebar and the head on every
 * click, with nothing logged and emitted HTML that looked deliberate. The more
 * interactive the app, the more certain it was to lose the router.
 */
const ROUTER_SCRIPT_TAG = /<script\b[^>]*\sdata-stx-router(?=[\s=>])/i

/** Whether `template` already carries the SPA router. */
export function hasRouterScript(template: string): boolean {
  return ROUTER_SCRIPT_TAG.test(template)
    || template.includes('__stxRouter)return')
    || template.includes('__stxRouter=true')
}

export async function injectRouterScript(template: string, options?: StxOptions): Promise<string> {
  if (options?.router?.enabled === false || routerDisabledForDocument(template)) return template

  // Only inject into full HTML pages (not template fragments or components)
  if (!template.includes('</body>')) {
    return template
  }

  // Don't inject if already present (check for the router's own guard, not config references)
  if (hasRouterScript(template)) {
    return template
  }

  // Inject router config from stx.config.ts (replaces manual window.STX_ROUTER_OPTIONS scripts)
  const routerConfig = options?.router
  let configScript = ''
  // The owned-route table as a linked file, in serve mode (see below).
  let ownedRoutesScript = ''
  {
    const configObj: Record<string, any> = {}
    if (routerConfig) {
      if (routerConfig.container) configObj.container = routerConfig.container
      if (routerConfig.interceptAllLinks !== undefined) configObj.interceptAllLinks = routerConfig.interceptAllLinks
      if (routerConfig.progress !== undefined) configObj.progress = routerConfig.progress
      if (routerConfig.viewTransitions !== undefined) configObj.viewTransitions = routerConfig.viewTransitions
      if (routerConfig.viewTransitionDuration !== undefined) configObj.viewTransitionDuration = routerConfig.viewTransitionDuration
      if (routerConfig.viewTransitionEasing !== undefined) configObj.viewTransitionEasing = routerConfig.viewTransitionEasing
      if (routerConfig.scrollToTop !== undefined) configObj.scrollToTop = routerConfig.scrollToTop
      if (routerConfig.scrollRestoration !== undefined) configObj.scrollRestoration = routerConfig.scrollRestoration
      if (routerConfig.prefetch !== undefined) configObj.prefetch = routerConfig.prefetch
      if (routerConfig.cache !== undefined) configObj.cache = routerConfig.cache
      if (routerConfig.progressColor !== undefined) configObj.progressColor = routerConfig.progressColor
      if (routerConfig.progressHeight !== undefined) configObj.progressHeight = routerConfig.progressHeight
      if (routerConfig.prefetchVisible !== undefined) configObj.prefetchVisible = routerConfig.prefetchVisible
      if (routerConfig.prefetchVisibleMax !== undefined) configObj.prefetchVisibleMax = routerConfig.prefetchVisibleMax
      if (routerConfig.prefetchBudgetBytes !== undefined) configObj.prefetchBudgetBytes = routerConfig.prefetchBudgetBytes
      if (routerConfig.prefetchData !== undefined) configObj.prefetchData = routerConfig.prefetchData
      if (routerConfig.prefetchDataFreshMs !== undefined) configObj.prefetchDataFreshMs = routerConfig.prefetchDataFreshMs
      if (routerConfig.prefetchDataTimeoutMs !== undefined) configObj.prefetchDataTimeoutMs = routerConfig.prefetchDataTimeoutMs
      if (routerConfig.prefetchDataIdle !== undefined) configObj.prefetchDataIdle = routerConfig.prefetchDataIdle
      if (routerConfig.keepOpening !== undefined) configObj.keepOpening = routerConfig.keepOpening
    }

    // The paths the router can actually render, so interception stops claiming
    // endpoints it cannot swap and hitting them twice (#1864). Omitted entirely
    // when discovery found nothing: the client treats absence as "unknown" and
    // keeps its old behaviour, where an empty list would read as "owns nothing"
    // and kill SPA navigation site-wide.
    try {
      const owned = await getOwnedRouteMatchers((options as any)?.pagesDir, (options as any)?.root)
      if (owned.length > 0) {
        // Served, the table is a file of its own. It is the same on every page
        // of an app and nearly all of the config - 25 KB of HQ's 25 KB, in
        // every document - so inlined, every page carried it and no browser
        // could cache it. As a script named by its content, linked between
        // the config and the router, it is fetched once and sets the same
        // `ownedRoutes` the router reads at boot. The rest of the config
        // stays inline: it is small, and its name is how the router
        // recognises an stx document (isStxDocument).
        if (options?.buildMode === 'serve') {
          const { registerServeModuleBundle } = await import('./caching')
          const url = registerServeModuleBundle(`(window.__stxRouterConfig=window.__stxRouterConfig||{}).ownedRoutes=${toScriptJson(owned)};\n`)
          ownedRoutesScript = `<script data-stx-owned-routes src="${url}"></script>\n`
        }
        else {
          configObj.ownedRoutes = owned
        }
      }
    }
    catch {
      // Undiscoverable — leave the key off.
    }

    if (Object.keys(configObj).length > 0) {
      // Escaped, not just stringified. This was the one `<script>` injection
      // site in the codebase with no escaping at all — the other five
      // (spa-shell, appearance-bootstrap, color-mode-boot, misc-directives,
      // bun-plugin/serve) all have it.
      //
      // Reachable via the `router` config block, whose string values are copied
      // in verbatim: a `container` selector containing `</script>` ends the
      // element and the rest lands in the document as markup. The `ownedRoutes`
      // table added here in #1864 turns out NOT to be a vector — the regex
      // compiler escapes `/` as `\/`, so a route path emits `<\/script>` — but
      // that is an accident of regex serialisation, not a guarantee worth
      // relying on. See #1849.
      configScript = `<script>window.__stxRouterConfig=${toScriptJson(configObj)};</script>\n`
    }
  }

  // Build mode: emit a placeholder reference instead of inlining the full router script.
  // Serve mode links the content-addressed router (see getServeClientAsset).
  const { getCachedRouterScript, getServeClientAsset } = await import('./caching')
  const routerFeatures = routerFeaturesFromConfig(routerConfig as Record<string, any> | undefined)
  const routerScript = options?.buildMode === 'compile'
    ? `<script data-stx-router src="/__stx/router.__STX_HASH__.js"></script>`
    : options?.buildMode === 'serve'
      ? `<script data-stx-router src="${(await getServeClientAsset('router', false, routerFeatures)).url}"></script>`
      : `<script data-stx-router>${await getCachedRouterScript(routerFeatures)}</script>`

  if (routerConfig?.prefetch !== false && routerConfig?.prefetchData !== false) {
    template = injectPrefetchEndpoints(template)
  }

  // Use string concatenation to avoid $-interpretation in .replace()
  const bodyCloseIdx = bodyCloseIndex(template)
  return template.slice(0, bodyCloseIdx) + configScript + ownedRoutesScript + routerScript + '\n</body>' + template.slice(bodyCloseIdx + 7)
}
