/**
 * Runtime Globals
 *
 * The single source of truth for the stx APIs destructured off `window.stx` at
 * the top of every generated client script, so user code can write `state(...)`
 * or `onMount(...)` without importing anything.
 *
 * This list used to be hardcoded separately in three places — the `@include`
 * component wrapper, the page setup function, and the `<Component />` client
 * script wrapper. They drifted, so which APIs existed depended on which kind of
 * script you happened to be writing, and the failure was a bare `ReferenceError`
 * at runtime with nothing at build time: `nextTick()` resolved in a component
 * script but threw in a page, `onMounted()` resolved in a page but threw in an
 * `@include`d component. See #1785.
 *
 * Two entries were also phantoms - `inject` and `nextTick` were destructured by
 * one site but never defined on `window.stx` at all, so they silently evaluated
 * to `undefined` and threw "is not a function" when called. Both are now
 * implemented by the signals runtime (`inject` as of #1804).
 *
 * This list is also the source of `STX_AUTO_IMPORTS` (client-script.ts), which
 * used to be a fourth hand-maintained copy for the classic `<script client>`
 * path. It had drifted to 82 names against a runtime surface of 66, so 16 names
 * — `h`, `Fragment`, `createStore`, `useMeta`, `getCurrentInstance` and others —
 * were destructured off `window.stx` for every client script and silently bound
 * to `undefined`, failing at the call site as "undefined is not a function" with
 * nothing pointing at the missing name. One list, one guard (#1804).
 *
 * Adding a runtime global is now a one-line change here. `runtime-globals.test.ts`
 * asserts every name actually exists on `window.stx` and that all three call
 * sites emit the same set, which is what keeps this from drifting again.
 *
 * @module runtime-globals
 */

import { getRenderBlankCache, scanHtmlScriptElements } from './html-masking'
import { importsSignalDeclarations } from './imported-signals'
import { inlineEventHandlers, scriptAttributes, scriptContainsCode } from './script-attributes'

/**
 * Public stx APIs made available as bare identifiers inside client scripts.
 *
 * Sorted for a stable diff. Internal `window.stx` members (`_scopes`,
 * `_cleanupContainer`, …) are deliberately excluded — they are runtime
 * plumbing, not part of the authoring surface.
 */
export const STX_RUNTIME_GLOBALS: readonly string[] = [
  'batch', 'cachedQuery', 'clearServerData', 'computed', 'configureFetch', 'defineEmits', 'defineExpose', 'definePageMeta', 'defineProps',
  'defineSlots', 'defineStore', 'derived', 'effect', 'flushKeptState', 'forgetKeptState', 'goBack', 'goForward', 'inject',
  'invalidateRoute', 'isDerived', 'isSignal', 'keptState', 'memo', 'navigate',
  'nextTick', 'onBeforeMount', 'onBeforeUnmount', 'onDestroy', 'onMount', 'onMounted', 'onUnmounted',
  'peek', 'provide', 'reactive',
  'ref', 'refDebounced', 'refresh', 'registerStoresClient', 'setKeptScope', 'setRouteParams', 'sharedRequest', 'state', 'toRaw', 'untrack', 'useAsync', 'useAsyncData', 'useBroadcastStream', 'useClickOutside', 'useColorMode',
  'useCookie', 'useCounter', 'useDark', 'useDebounce', 'useDebounceFn', 'useDebouncedValue', 'useDocumentVisibility', 'useEventListener', 'useEventSource',
  'useFetch', 'useFocus', 'useHead', 'useId', 'useInterval', 'useLocalStorage', 'useMediaQuery',
  'useModel', 'useMutation', 'useNativeDesktop', 'useOptimistic', 'usePreferences', 'usePreferredContrast', 'usePreferredDark',
  'usePreferredLight', 'usePreferredReducedMotion', 'useQuery', 'useReactiveProp',
  'useRef', 'useRoute', 'useRouteParam', 'useRouteParams', 'useScrollLock', 'useSearchParams', 'useSeoMeta', 'useSessionStorage', 'useSlots', 'useStore', 'useStream',
  'useThrottle', 'useThrottleFn', 'useTimeout', 'useTimeoutFn', 'useToast', 'useToggle', 'useWebSocket', 'watch', 'watchEffect', 'watchMultiple', 'withDefaults',
]

/**
 * Names a call site declares itself and therefore must NOT also destructure.
 *
 * The `<Component />` wrapper defines scope-aware `onMount`/`onDestroy` that
 * push into that component's own callback arrays:
 *
 *   const onMount = (fn) => __scopeVars.__mountCallbacks.push(fn)
 *
 * Destructuring the same names first makes that a duplicate `const` — a
 * SyntaxError, which surfaces as the whole chunk silently failing to minify (and
 * failing to run). This omission is deliberate, unlike the accidental drift
 * #1785 fixed, so it is declared here rather than left implicit.
 */
export const COMPONENT_SCOPE_LOCAL_GLOBALS: readonly string[] = ['onMount', 'onDestroy']

/**
 * Build the destructuring statement that pulls {@link STX_RUNTIME_GLOBALS} into
 * a generated client script's scope.
 *
 * @param declaration `var` for scripts that reassign a binding (the `@include`
 * wrapper rebinds `onDestroy` to tee into its teardown channel — an assignment,
 * which `var` permits), `const` otherwise.
 * @param exclude names the generated wrapper or user script declares itself.
 * A local declaration is intentionally allowed to shadow a runtime convenience
 * global, just as an explicit import would. Omitting it from this destructure
 * prevents duplicate-binding syntax errors.
 * @param source optionally limits bindings to identifiers referenced by one
 * component script. Page-level callers omit it and retain the full authoring
 * surface.
 */
export function buildRuntimeGlobalsDestructure(
  declaration: 'const' | 'var' = 'const',
  exclude: readonly string[] = [],
  source?: string,
): string {
  let names = exclude.length
    ? STX_RUNTIME_GLOBALS.filter(name => !exclude.includes(name))
    : STX_RUNTIME_GLOBALS
  if (source !== undefined) {
    const used = new Set<string>()
    const identRe = /(?<![\w$])([A-Za-z_$][\w$]*)(?![\w$])/g
    let match: RegExpExecArray | null
    while ((match = identRe.exec(source)) !== null)
      used.add(match[1])
    names = names.filter(name => used.has(name))
  }
  return `${declaration} { ${names.join(', ')} } = window.stx;`
}

/**
 * Runtime globals that are COMPILE-TIME macros rather than reactive APIs.
 *
 * Calling one of these does not make a script reactive — they are consumed by
 * the compiler and produce no runtime subscription — so the auto-mount test
 * below must not treat them as evidence that a block needs mounting.
 */
export const COMPILE_TIME_ONLY_GLOBALS: readonly string[] = [
  'defineEmits', 'defineExpose', 'definePageMeta', 'defineProps', 'defineSlots', 'withDefaults',
]

/**
 * Public authoring primitives that are NOT reachable as a bare identifier in a
 * `<script client>` block, each tagged with WHY — so the client/server boundary
 * is discoverable in source instead of inferred from a `ReferenceError` at
 * runtime (stacksjs/stx#1846).
 *
 * Paired with the export-side guard in `authoring-surface.test.ts`: a newly
 * exported composable that is reachable by neither client path — a bare global
 * in {@link STX_RUNTIME_GLOBALS} (path 1), nor the demand-bundle allowlist
 * `SERVER_ONLY_COMPOSABLES` (path 2) — must be classified here, or the test
 * fails. Same "force a decision" contract that COMPILE_TIME_ONLY_GLOBALS and
 * DELIBERATELY_NOT_GLOBAL already apply in their own directions.
 *
 * `client-gap` is deliberately distinct from `server-only`: it marks a primitive
 * that SHOULD be callable from a client script but is not yet wired into either
 * client path — a tracked gap, not a boundary.
 *
 * `isomorphic-import` is distinct again: the primitive is pure and WOULD run in a
 * browser, but the project has decided it is not part of the auto-delivered
 * client surface — an app imports it explicitly. Not a gap to close; a boundary
 * drawn on purpose.
 */
export type NonClientCategory =
  | 'server-only'
  | 'builtin-component'
  | 'compile-time-directive'
  | 'browser-composable'
  | 'client-gap'
  | 'isomorphic-import'

export const NON_CLIENT_PRIMITIVES: Readonly<Record<string, { category: NonClientCategory, reason: string }>> = {
  useServerData: { category: 'server-only', reason: 'loads and serializes request-scoped data from <script server>; clients consume it through a keyed useFetch/useAsyncData.' },
  // Server-only: returns/needs a Response or build context. The client
  // equivalent of redirect() is navigate(), which IS a runtime global.
  redirect: { category: 'server-only', reason: 'returns an HTTP Response for <script server>/edge/build; use navigate() on the client.' },

  // Template surface, resolved at compile time — used as a tag, never called.
  Teleport: { category: 'compile-time-directive', reason: 'template tag resolved by processTeleportDirectives; not a script callable.' },
  StxModalBuiltin: { category: 'builtin-component', reason: 'builtin component used as a template tag; drive open/close from the modal store.' },
  StxToastBuiltin: { category: 'builtin-component', reason: 'builtin component used as a template tag; push toasts via the toast store.' },

  // The browser inlines these form composables on first reference (#1846).
  useForm: { category: 'browser-composable', reason: 'reactive form primitive; lives in src/composables/use-form.ts and is inlined on demand when a <script client> references it (#1846).' },
  defineForm: { category: 'browser-composable', reason: 'deprecated alias of useForm, kept for a minor (#1843). Same delivery path — inlined on demand from src/composables/use-form.ts.' },

  // isomorphic-import: pure validators that WOULD run in a browser, but are not
  // part of the auto-delivered client surface by decision — see the delivery-
  // surface exclusion in signals/client-api-delivery.test.ts, which groups these
  // with query/redirect/defaultFormClasses. An app that wants them client-side
  // imports them explicitly so the app bundler inlines them (#1846).
  validateFields: { category: 'isomorphic-import', reason: 'pure validation helper; import it directly, not auto-delivered to <script client> (per client-api-delivery.test.ts).' },
  validateField: { category: 'isomorphic-import', reason: 'singular pure validation helper; same explicit-import boundary as validateFields.' },
}

/**
 * Names whose presence in a client script means it needs the signals runtime
 * and an `stx.mount()` wrapper.
 *
 * DERIVED, not hand-maintained (stacksjs/stx#1819). This was a literal regex
 * alternation of 36 names against 71 runtime globals, so a block built out of
 * the newer reactive composables — `useStore`, `useQuery`, `useMutation`,
 * `useCookie`, `watchMultiple` and a dozen more — was classified as "not using
 * signals", skipped mounting, and fell through to the legacy IIFE path with no
 * reactivity at all.
 *
 * Exactly the drift #1804 removed for STX_AUTO_IMPORTS, one file away.
 */
export const REACTIVE_RUNTIME_GLOBALS: readonly string[] = STX_RUNTIME_GLOBALS
  .filter(name => !COMPILE_TIME_ONLY_GLOBALS.includes(name))

const REACTIVE_RUNTIME_CALL_RE = new RegExp(`\\b(?:${REACTIVE_RUNTIME_GLOBALS.join('|')})\\s*(?:<[^>]*>)?\\s*\\(`)

/**
 * Does this script call anything that needs the reactive runtime?
 *
 * Matches a CALL, not a mention: a bare word can be a property, a string or a
 * comment. Tolerates a generic argument list, since `state<Foo>(…)` is valid
 * TypeScript and common.
 */
export function usesReactiveRuntime(source: string): boolean {
  if (!source)
    return false
  return REACTIVE_RUNTIME_CALL_RE.test(source)
}

/**
 * Template syntax that establishes a REACTIVE CONTEXT: a signal, a bound
 * attribute, a reactive directive, or a client script scope.
 *
 * Deliberately excludes a bare `@event=` handler — see `HAS_EVENT_HANDLER`.
 */
const AT_REACTIVE_COMBINED = /@(?:(?:if|for|show|model|class|style)\s*=|bind:)/
const AT_REACTIVE_PATTERNS: readonly RegExp[] = [
  AT_REACTIVE_COMBINED,
]
const X_DATA_PATTERN = /\bx-data\s*=/
const COLON_REACTIVE_PATTERNS: readonly RegExp[] = [
  // ANY colon-bound attribute, not a fixed list of seven. Arbitrary attribute
  // binding (:value, :disabled, :href, :data-x) is the common case and none
  // of it used to count. The `.` exclusion keeps this off Vue-style
  // `:prop.sync` spellings that are not ours, and requiring a value keeps it
  // off bare `:` in text.
  /\s:[a-z][\w-]*\s*=\s*["']/i,
  /\s:(?:if|else-if|else|for|show|text|html|model)\s*=/, // colon-form reactive directives
]
const DATA_STX_AUTO_PATTERN = /data-stx(?:-auto)?(?![-\w])/
const DATA_STX_PATTERNS: readonly RegExp[] = [
  DATA_STX_AUTO_PATTERN, // data-stx or data-stx-auto (not data-stx-ref, data-stx-id, etc.)
  /data-stx-scoped/, // client scripts need the signals runtime
]

const TEMPLATE_REACTIVE_PATTERNS: readonly RegExp[] = [
  ...AT_REACTIVE_PATTERNS,
  X_DATA_PATTERN,
  ...COLON_REACTIVE_PATTERNS,
  ...DATA_STX_PATTERNS,
]

/**
 * A bare event handler: `@click="fn"`, `@submit.prevent="fn()"`.
 *
 * Needs the runtime (something must bind it) but does NOT by itself establish a
 * reactive context — which is exactly the distinction the two predicates below
 * turn on.
 */
const HAS_EVENT_HANDLER = /\s@[a-z][\w.:-]*\s*=/i

/**
 * Does this template have a reactive context — a signal, a bound attribute, a
 * reactive directive, or a client script — that will own its event handlers?
 *
 * This is the question `processEventDirectives` (events.ts) needs. It decides
 * whether to leave `@click` in the markup for the signals runtime to bind, or to
 * strip it and bind it imperatively through `__stx_runHandler`.
 *
 * It used to answer that with its own regex matching only `state`/`derived`/
 * `effect` plus four directives, so a client block built out of `useStore` (or
 * any of the other ~65 reactive globals) failed it. The handler was stripped and
 * rebound to code that resolves it through a `[data-stx-scope]` ancestor that
 * page-level client blocks never get, then fell back to evaluating the bare
 * name — which lives inside the setup closure and is not a global. Every handler
 * on the page died with a ReferenceError on click (#1824).
 *
 * Note this is NOT the same question as {@link templateNeedsRuntime}: a template
 * whose only client-side behaviour is `<button @click="doIt()">` needs the
 * runtime injected, but has no reactive scope to own the handler, so events.ts
 * must still bind it imperatively. Conflating the two makes that fallback
 * unreachable.
 */
const INERT_REGION_SCAN_RE = /<!--[\s\S]*?-->|<pre\b[^>]*>[\s\S]*?<\/pre>|<code\b[^>]*>[\s\S]*?<\/code>/gi
const SERVER_WORD_RE = /\bserver\b/i

function isWordCharCode(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95
}

/** Bounded SIMD scan for `/<script\b/i` stopping at `limit` (#1945). */
function findScriptOpen(html: string, from: number, limit: number): number {
  let pos = from
  while (pos < limit) {
    const lt = html.indexOf('<', pos)
    if (lt === -1 || lt >= limit)
      return -1
    if (
      lt + 7 <= html.length
      && (html.charCodeAt(lt + 1) | 0x20) === 115 // s
      && (html.charCodeAt(lt + 2) | 0x20) === 99 // c
      && (html.charCodeAt(lt + 3) | 0x20) === 114 // r
      && (html.charCodeAt(lt + 4) | 0x20) === 105 // i
      && (html.charCodeAt(lt + 5) | 0x20) === 112 // p
      && (html.charCodeAt(lt + 6) | 0x20) === 116 // t
      && (lt + 7 === html.length || !isWordCharCode(html.charCodeAt(lt + 7)))
    ) {
      return lt
    }
    pos = lt + 1
  }
  return -1
}

/** Bounded SIMD scan for `/<(?:pre|code)\b/i` stopping at `limit` (#1945). */
function findPreOrCodeOpen(html: string, limit: number): number {
  let pos = 0
  while (pos < limit) {
    const lt = html.indexOf('<', pos)
    if (lt === -1 || lt >= limit)
      return -1
    const c1 = html.charCodeAt(lt + 1) | 0x20
    if (c1 === 112) { // p -> pre\b
      if (
        lt + 4 <= html.length
        && (html.charCodeAt(lt + 2) | 0x20) === 114
        && (html.charCodeAt(lt + 3) | 0x20) === 101
        && (lt + 4 === html.length || !isWordCharCode(html.charCodeAt(lt + 4)))
      ) {
        return lt
      }
    }
    else if (c1 === 99) { // c -> code\b
      if (
        lt + 5 <= html.length
        && (html.charCodeAt(lt + 2) | 0x20) === 111
        && (html.charCodeAt(lt + 3) | 0x20) === 100
        && (html.charCodeAt(lt + 4) | 0x20) === 101
        && (lt + 5 === html.length || !isWordCharCode(html.charCodeAt(lt + 5)))
      ) {
        return lt
      }
    }
    pos = lt + 1
  }
  return -1
}

function findOpenTagEnd(html: string, start: number): number {
  let quote = 0
  for (let i = start; i < html.length; i++) {
    const c = html.charCodeAt(i)
    if (quote !== 0) {
      if (c === quote)
        quote = 0
      continue
    }
    if (c === 34 || c === 39) {
      quote = c
      continue
    }
    if (c === 62)
      return i
  }
  return -1
}

/**
 * Conservative check: returns `true` only when a pattern match at
 * `[start, end)` is provably outside every `<script server>`, HTML comment,
 * `<pre>`, and `<code>` region. A `false` return falls back to
 * `blankInertHtmlRegions` so edge cases (docs pages with code examples) keep
 * exact semantics while live reactive pages avoid copying the full HTML (#1945).
 */
function isOutsideInertRegions(html: string, start: number, end: number): boolean {
  let scriptIdx = findScriptOpen(html, 0, end)
  if (scriptIdx !== -1 && SERVER_WORD_RE.test(html)) {
    let hasServerScriptBeforeEnd = false
    while (scriptIdx !== -1 && scriptIdx < end) {
      const tagEnd = findOpenTagEnd(html, scriptIdx + 7)
      if (tagEnd === -1 || SERVER_WORD_RE.test(html.slice(scriptIdx + 7, tagEnd))) {
        hasServerScriptBeforeEnd = true
        break
      }
      scriptIdx = findScriptOpen(html, tagEnd + 1, end)
    }
    if (hasServerScriptBeforeEnd) {
      for (const script of scanHtmlScriptElements(html)) {
        if (script.start >= end)
          break
        if (script.end > start && scriptAttributes(script.attrs).has('server'))
          return false
      }
    }
  }
  const firstComment = html.indexOf('<!--')
  let hasInertBeforeEnd = firstComment !== -1 && firstComment < end
  if (!hasInertBeforeEnd) {
    hasInertBeforeEnd = findPreOrCodeOpen(html, end) !== -1
  }
  if (hasInertBeforeEnd) {
    INERT_REGION_SCAN_RE.lastIndex = 0
    let match = INERT_REGION_SCAN_RE.exec(html)
    while (match !== null) {
      if (match.index >= end)
        break
      if (match.index + match[0].length > start)
        return false
      match = INERT_REGION_SCAN_RE.exec(html)
    }
  }
  return true
}

function hasLivePatternInGroup(template: string, patterns: readonly RegExp[]): boolean {
  for (let i = 0; i < patterns.length; i++) {
    const match = patterns[i]!.exec(template)
    if (match && isOutsideInertRegions(template, match.index, match.index + match[0].length))
      return true
  }
  return false
}

function hasLiveReactivePatternFast(template: string, includeEventHandler: boolean): boolean {
  // Check `data-stx-scoped` / `data-stx` first: on reactive pages with bundled
  // client scripts, it usually hits near the start of the document via a single
  // SIMD `indexOf` instead of scanning the full page for absent `@`/`x-data` directives (#1945).
  if (template.includes('data-stx')) {
    const scopedIdx = template.indexOf('data-stx-scoped')
    if (scopedIdx !== -1 && isOutsideInertRegions(template, scopedIdx, scopedIdx + 15))
      return true
    const autoMatch = DATA_STX_AUTO_PATTERN.exec(template)
    if (autoMatch && isOutsideInertRegions(template, autoMatch.index, autoMatch.index + autoMatch[0].length))
      return true
  }
  const hasEq = template.includes('=')
  if (hasEq && template.includes(':') && hasLivePatternInGroup(template, COLON_REACTIVE_PATTERNS))
    return true
  if (template.includes('@')) {
    if (hasEq && includeEventHandler) {
      const match = HAS_EVENT_HANDLER.exec(template)
      if (match && isOutsideInertRegions(template, match.index, match.index + match[0].length))
        return true
    }
    if ((hasEq || template.includes('@bind:')) && hasLivePatternInGroup(template, AT_REACTIVE_PATTERNS))
      return true
  }
  if (hasEq && template.includes('x-data')) {
    const match = X_DATA_PATTERN.exec(template)
    if (match && isOutsideInertRegions(template, match.index, match.index + match[0].length))
      return true
  }
  return false
}

function hasReactivePatternTrigger(html: string): boolean {
  if (html.includes('data-stx'))
    return true
  if (html.includes('='))
    return html.includes('@') || html.includes(':') || html.includes('x-data')
  return html.includes('@bind:')
}

function hasScriptTagFast(html: string): boolean {
  return findScriptOpen(html, 0, html.length) !== -1
}

function hasAnyRuntimeTrigger(html: string): boolean {
  return hasReactivePatternTrigger(html)
    || html.includes('{{')
    || html.includes('{!!')
    || hasScriptTagFast(html)
    || (html.includes('=') && /\son[a-z][a-z0-9]*\s*=/i.test(html))
}

function hasInertRegionCandidate(html: string): boolean {
  if (html.includes('<!--'))
    return true
  if (!html.includes('<'))
    return false
  return hasScriptTagFast(html) || findPreOrCodeOpen(html, html.length) !== -1
}

export function templateHasReactiveContext(template: string, filePath?: string): boolean {
  if (!template || !hasAnyRuntimeTrigger(template))
    return false
  if (hasLiveReactivePatternFast(template, false))
    return true
  // Quoted syntax is not syntax: a docs page showing `:if="open"` inside a code
  // sample is text, and counting it shipped the runtime to pages that never
  // use it (#1835).
  const hasInertCandidate = hasInertRegionCandidate(template)
  const live = hasInertCandidate ? blankInertHtmlRegions(template) : template
  return liveTemplateHasReactiveContext(live, filePath, !hasInertCandidate)
}

/** Test a template whose inert text regions have already been blanked. */
function liveTemplateHasReactiveContext(live: string, filePath?: string, patternsAlreadyChecked = false): boolean {
  if (!patternsAlreadyChecked && hasReactivePatternTrigger(live) && TEMPLATE_REACTIVE_PATTERNS.some(pattern => pattern.test(live)))
    return true
  // API names in visible text do not make a template reactive. Scan only
  // script bodies, inline handlers and interpolation expressions for calls.
  if (hasScriptTagFast(live)) {
    for (const script of scanHtmlScriptElements(live)) {
      const attrs = scriptAttributes(script.attrs)
      if (attrs.has('src') || !scriptContainsCode(attrs)) continue
      const code = live.slice(script.bodyStart, script.bodyEnd)
      if (usesReactiveRuntime(code) || (filePath && importsSignalDeclarations(code, filePath)))
        return true
    }
  }
  if (live.includes('=')) {
    for (const handler of inlineEventHandlers(live)) {
      if (usesReactiveRuntime(handler))
        return true
    }
  }
  if (live.includes('{{') || live.includes('{!!')) {
    for (const expression of live.matchAll(/\{\{([\s\S]*?)\}\}|\{!!([\s\S]*?)!!\}/g)) {
      if (usesReactiveRuntime(expression[1] ?? expression[2]!))
        return true
    }
  }
  return false
}

/**
 * Will this template get the client signals runtime?
 *
 * A reactive context needs it, and so does a lone event handler — something has
 * to bind that, and the runtime is what binds it when a reactive scope exists.
 *
 * This had three independent implementations that disagreed, and every
 * disagreement was a bug: `hasSignalsSyntax` (signal-processing.ts) decides
 * whether to INJECT the runtime; the auto-mount test (client-script.ts) decides
 * whether to wrap a client block in `stx.mount()` — when it said yes and the
 * first said no, the page emitted `stx.mount(...)` with nothing to mount onto
 * (#1819, #1820); and events.ts asked the related-but-distinct question above
 * (#1824).
 *
 * They live here because events.ts is a leaf module and importing
 * signal-processing.ts would close a cycle through client-script.ts.
 */
export function templateNeedsRuntime(template: string, filePath?: string): boolean {
  if (!template || !hasAnyRuntimeTrigger(template))
    return false
  if (hasLiveReactivePatternFast(template, true))
    return true
  // Blanked for the same reason as above: `@click="go()"` inside a code sample
  // is documentation, not a handler (#1835). Share this copy with the reactive
  // context test instead of rebuilding the complete page a second time (#1945).
  const hasInertCandidate = hasInertRegionCandidate(template)
  const live = hasInertCandidate ? blankInertHtmlRegions(template) : template
  if (hasInertCandidate && live.includes('@') && live.includes('=') && HAS_EVENT_HANDLER.test(live))
    return true
  return liveTemplateHasReactiveContext(live, filePath, !hasInertCandidate)
}

/**
 * Colon attributes that are DIRECTIVES, not attribute bindings.
 *
 * `:href` and `:disabled` name a real HTML attribute and can be resolved to one.
 * `:if`, `:for` and `:text` do not — they are instructions to the conditional
 * processor, the loop runtime and the text binder, and the element carries no
 * attribute of that name at any point.
 *
 * The distinction had never been written down, so `processServerBindings`
 * evaluated every `:name="expr"` alike. It went unnoticed because its tag regex
 * required each attribute chunk to start with whitespace and be a single
 * character, so it never matched a real tag with a real attribute — the pass was
 * effectively dead. Fixing that regex (0.2.173) switched it on for everything at
 * once, and `<p :if="error">` started rendering as `<p if="Bad creds">`: the
 * attribute leaked into the markup AND the conditional stopped applying, so a
 * falsy condition no longer removed the element. Same for `:show`, `:text`,
 * `:html`, `:model` and `:key`.
 *
 * `:class` and `:style` are deliberately absent: they DO resolve to real
 * attributes, and `processServerBindings` has specific handling for them.
 */
export const RUNTIME_OWNED_COLON_ATTRS: readonly string[] = [
  'if', 'else-if', 'elseif', 'else', 'for', 'show', 'key', 'text', 'html', 'model', 'ref',
]

/** Is this colon attribute a directive rather than something to resolve? */
export function isRuntimeOwnedColonAttr(name: string): boolean {
  return RUNTIME_OWNED_COLON_ATTRS.includes(name.toLowerCase())
}

/**
 * `x-` attributes the signals runtime consumes itself.
 *
 * The runtime treats any unrecognised `x-foo` as a generic attribute binding
 * (`x-href`, `x-src`, `x-alt` all work that way), so the ones it handles
 * through their own code paths have to be excluded — that exclusion is what
 * this list is.
 *
 * It is also what decides whether a component may carry the attribute, which
 * is why it lives here rather than only inside the generated runtime. Those
 * were two hand-maintained lists, and they disagreed about exactly two names:
 * `x-tooltip` and `x-tooltip-position`, the most recently added pair (#1673).
 * Putting one on a COMPONENT rewrote it to `:tooltip="Settings"`, a signal
 * binding over an identifier that does not exist — so the tooltip silently
 * vanished AND the page reported a hydration invariant failure naming the
 * tooltip's text rather than the tooltip (#1830). The same attribute on a
 * plain element worked, which made it unguessable from the authoring side.
 */
export const RUNTIME_HANDLED_X_ATTRS: readonly string[] = [
  'x-text', 'x-html', 'x-model', 'x-show', 'x-if', 'x-for', 'x-cloak', 'x-no-cloak',
  'x-ref', 'x-data', 'x-bind', 'x-class', 'x-style',
  'x-tooltip', 'x-tooltip-position',
]

/**
 * `x-` attributes owned by the Alpine-style reactive bridge, not the signals
 * runtime. They never reach `X_HANDLED`, but must still survive on a component
 * for the bridge to find them on the rendered element.
 */
export const ALPINE_BRIDGE_X_ATTRS: readonly string[] = [
  'x-init', 'x-transition', 'x-effect', 'x-on',
]

/**
 * Every `x-` attribute that must reach the rendered DOM element untouched when
 * it is written on a component, rather than being captured as a prop binding.
 */
export const COMPONENT_PASSTHROUGH_X_ATTRS: readonly string[] = [
  ...RUNTIME_HANDLED_X_ATTRS,
  ...ALPINE_BRIDGE_X_ATTRS,
]

/** The `X_HANDLED` lookup the generated runtime embeds, as JS source. */
export function runtimeHandledXAttrsLiteral(): string {
  return `{${RUNTIME_HANDLED_X_ATTRS.map(n => `'${n}':1`).join(',')}}`
}

/**
 * The colon names that route to their own binder rather than to the generic
 * attribute binding: `:text` is a text binding, `:title` is an attribute.
 *
 * Shared for the same reason the `x-` table is. Anything that has to decide
 * what an attribute *means* -- the runtime's dispatch, and the compile-time
 * binding manifest that has to find every binding the runtime would -- needs
 * this list, and two copies of it disagree eventually.
 */
export const RUNTIME_DIRECTIVE_NAMES: readonly string[] = [
  'class', 'style', 'text', 'html', 'show', 'model', 'if', 'ref',
]

/** The `DIRECTIVE_NAMES` lookup the generated runtime embeds, as JS source. */
export function runtimeDirectiveNamesLiteral(): string {
  return `{${RUNTIME_DIRECTIVE_NAMES.map(n => (n === 'if' ? `'if':1` : `${n}:1`)).join(',')}}`
}

/**
 * Event names a bare `:name` or `@name` is read as a listener for.
 *
 * A dot starts event modifiers, so `click.stop` matches but `scroll-target`
 * remains an attribute binding.
 */
export const RUNTIME_EVENT_NAMES: readonly string[] = [
  'click', 'dblclick', 'mousedown', 'mouseup', 'mousemove', 'mouseenter', 'mouseleave',
  'keydown', 'keyup', 'keypress', 'input', 'change', 'submit', 'focus', 'blur',
  'scroll', 'resize', 'touchstart', 'touchend', 'touchmove', 'contextmenu', 'wheel',
  'pointerdown', 'pointerup', 'pointermove',
]

/** The `EVENT_RE` the generated runtime embeds, as JS source. */
export function runtimeEventRegexLiteral(): string {
  return `/^(${RUNTIME_EVENT_NAMES.join('|')})(?:\\.|$)/`
}

/** Does this name begin with an event the runtime binds as a listener? */
export function isRuntimeEventName(name: string): boolean {
  return RUNTIME_EVENT_NAMES.some(event => name === event || name.startsWith(`${event}.`))
}

/**
 * Blank the parts of an HTML template that cannot carry a live directive,
 * for DETECTION only — never for output.
 *
 * `hasSignalsSyntax` and friends scan raw template text, so a documentation
 * page quoting stx syntax inside a code sample counted as reactive and shipped
 * the whole ~159KB signals runtime for markup that is inert text
 * (stacksjs/stx#1835).
 *
 * Server scripts and HTML comments are blanked in full. Inside `<pre>` and
 * `<code>`, keep tags and their attributes because they can carry directives:
 *
 *   <pre><code>&lt;div :if="open"&gt;</code></pre>   -> blanked, it is text
 *   <pre><code><span>&lt;div :if="x"&gt;</span></pre> -> span kept, text blanked
 *   <pre><button @click="go()">run</button></pre>     -> kept, it is a real button
 *
 * Dropping whole regions instead would have been simpler and wrong in the
 * expensive direction: a page whose only reactive element sits inside a `<pre>`
 * would lose its runtime and break, which is worse than shipping bytes it does
 * not need.
 */
/**
 * Blanked results for the few large documents a render asks about repeatedly.
 *
 * `templateHasReactiveContext` and `templateNeedsRuntime` are asked once each
 * per pipeline pass, and on the #1945 fixture that is 24 calls per render
 * carrying the SAME 161,610-byte document — the pipeline re-enters over content
 * that has not changed. Each call rebuilt the blanked copy from scratch.
 *
 * Same trade, and same bound, as the stash cache in html-masking.ts: a couple of
 * documents held alive so they are not re-derived. Retention bought with
 * allocation, stated rather than hidden. Small inputs are not cached — they are
 * cheap to redo and caching them would make the retention unbounded.
 *
 * Keyed on the input string, not a hash: this decides whether a page ships the
 * signals runtime, and a collision would answer for the wrong document.
 */
const BLANK_CACHE_MIN_BYTES = 65536
const BLANK_CACHE_MAX_ENTRIES = 4
const blankCache = new Map<string, string>()

/**
 * Drop cached blanked documents.
 *
 * Nothing in the framework calls this, and nothing needs to. Entries are keyed
 * on the input document itself, so an edited template is a different key and
 * can never be answered with a stale result -- there is no invalidation to
 * perform. It exists for callers that want a cold cache, such as tests.
 */
export function clearBlankCache(): void {
  blankCache.clear()
  getRenderBlankCache()?.clear()
}

export function blankInertHtmlRegions(html: string): string {
  if (!html)
    return html
  const mayHaveServerScripts = hasScriptTagFast(html) && /\bserver\b/i.test(html)
  // Nothing inert to blank: the same string comes back, which costs nothing and
  // must not take a cache slot.
  if (!mayHaveServerScripts && !html.includes('<!--') && findPreOrCodeOpen(html, html.length) === -1)
    return html

  // Inside a render (`withHtmlMaskMemos`), store full-document blanked pairs
  // on the request-local memo so old input + blanked page copies are released
  // when the render completes instead of remaining pinned across requests (#1945).
  const cacheable = html.length >= BLANK_CACHE_MIN_BYTES
  const cache = cacheable ? getRenderBlankCache() ?? blankCache : undefined
  if (cache) {
    const hit = cache.get(html)
    if (hit !== undefined)
      return hit
  }

  const blankText = (segment: string): string =>
    segment.replace(/(<!--[\s\S]*?-->)|(<[^>]*>)|([^<]+)/g, (_match, comment: string | undefined, tag: string | undefined, text: string | undefined) =>
      comment !== undefined ? ' '.repeat(comment.length) : tag ?? ' '.repeat(text!.length))

  // Server APIs such as useHead are also available in the browser. Only calls
  // from a client script should influence whether the page loads the runtime.
  let clientHtml = html
  if (mayHaveServerScripts) {
    let cursor = 0
    let result = ''
    for (const script of scanHtmlScriptElements(html)) {
      if (!scriptAttributes(script.attrs).has('server')) continue
      result += html.slice(cursor, script.start) + ' '.repeat(script.end - script.start)
      cursor = script.end
    }
    if (cursor > 0) clientHtml = result + html.slice(cursor)
  }

  // Blank comments, <pre>, and <code> in a single pass instead of three
  // consecutive full-document `.replace()` rebuilds (#1945).
  const blanked = (clientHtml.includes('<!--') || findPreOrCodeOpen(clientHtml, clientHtml.length) !== -1)
    ? clientHtml.replace(
        /(<!--[\s\S]*?-->)|(<pre\b[^>]*>)([\s\S]*?)(<\/pre>)|(<code\b[^>]*>)([\s\S]*?)(<\/code>)/gi,
        (
          match,
          comment?: string,
          preOpen?: string,
          preBody?: string,
          preClose?: string,
          codeOpen?: string,
          codeBody?: string,
          codeClose?: string,
        ) => {
          if (comment !== undefined)
            return ' '.repeat(match.length)
          if (preOpen !== undefined)
            return preOpen + blankText(preBody!) + preClose!
          return codeOpen! + blankText(codeBody!) + codeClose!
        },
      )
    : clientHtml

  if (cache) {
    // Oldest out, not everything out: a wholesale clear evicts the entry about
    // to be reused, which made an earlier version of this cache miss every time.
    while (cache.size >= BLANK_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next()
      if (oldest.done)
        break
      cache.delete(oldest.value)
    }
    cache.set(html, blanked)
  }

  return blanked
}
