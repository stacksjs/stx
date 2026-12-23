/**
 * STX Signals - Reactive State Management
 * =========================================
 *
 * This module re-exports the build-time signals API from signals-api.ts
 * and provides the client runtime string generators.
 *
 * @module signals
 */

import { state, derived, effect, batch, onMount, onDestroy, isSignal, isDerived, untrack, peek } from './signals-api'
import { escapeScriptBody } from './script-emit'
import { downlevelJsToEs2019, isLegacyEs2019Target, type BrowserJsTarget } from './legacy-js-target'
import { runtimeDirectiveNamesLiteral, runtimeEventRegexLiteral, runtimeHandledXAttrsLiteral } from './runtime-globals'
import { createModelSignal } from './component-model'
import { createAsyncData, readHydratedData, clearServerData } from './composables/use-fetch'
import { createKeptStore, indexedDbBackend } from './offline/kept-store'
import { createQueryCache, queryTargetMatches } from './offline/query-cache'
import { sharedRequest } from './shared-request'
import { useBroadcastStream } from './composables/use-broadcast-stream'
import { signalsAppearanceRuntime, SIGNALS_APPEARANCE_RUNTIME } from './client/signals-appearance-runtime'
import { signalsAuthoringRuntime } from './client/signals-authoring-runtime'
import { SIGNALS_BINDING_UTILS_RUNTIME } from './client/signals-binding-utils-runtime'
import { SIGNALS_CLOAK_RUNTIME, SIGNALS_PREAMBLE_RUNTIME } from './client/signals-bootstrap-runtime'
import { SIGNALS_CLASS_RUNTIME } from './client/signals-class-runtime'
import { signalsContextRuntime, SIGNALS_CONTEXT_RUNTIME } from './client/signals-context-runtime'
import { SIGNALS_COMPONENT_PROPS_RUNTIME } from './client/signals-component-props-runtime'
import { SIGNALS_COMPONENT_HYDRATION_RUNTIME } from './client/signals-component-hydration-runtime'
import { SIGNALS_COMPONENT_API_RUNTIME } from './client/signals-component-api-runtime'
import { SIGNALS_CONDITIONAL_CHAIN_RUNTIME } from './client/signals-conditional-chain-runtime'
import { SIGNALS_CONDITIONAL_COMPONENT_RUNTIME } from './client/signals-conditional-component-runtime'
import { SIGNALS_CONTAINER_CLEANUP_RUNTIME } from './client/signals-container-cleanup-runtime'
import { SIGNALS_COOKIE_RUNTIME } from './client/signals-cookie-runtime'
import { signalsDialogRuntime, SIGNALS_DIALOG_RUNTIME } from './client/signals-dialog-runtime'
import { SIGNALS_DEVTOOLS_RUNTIME } from './client/signals-devtools-runtime'
import { signalsDomReadyRuntime, SIGNALS_DOM_READY_RUNTIME } from './client/signals-dom-ready-runtime'
import { SIGNALS_DRAWER_RUNTIME } from './client/signals-drawer-runtime'
import { SIGNALS_EFFECT_RUNTIME, signalsEffectRuntime } from './client/signals-effect-runtime'
import { SIGNALS_EVENT_SHORTHAND_RUNTIME } from './client/signals-event-shorthand-runtime'
import { SIGNALS_EXPRESSION_COMPILER_RUNTIME } from './client/signals-expression-compiler-runtime'
import { signalsExpressionRuntime, SIGNALS_EXPRESSION_RUNTIME } from './client/signals-expression-runtime'
import { signalsFetchTransportRuntime, SIGNALS_FETCH_TRANSPORT_RUNTIME } from './client/signals-fetch-transport-runtime'
import { signalsFetchRuntime } from './client/signals-fetch-runtime'
import { signalsForRuntime, SIGNALS_FOR_RUNTIME } from './client/signals-for-runtime'
import { SIGNALS_NATIVE_ROW_RUNTIME } from './client/signals-native-row-runtime'
import { signalsGlobalsRuntime, SIGNALS_GLOBALS_RUNTIME } from './client/signals-globals-runtime'
import { SIGNALS_HANDLER_RUNTIME } from './client/signals-handler-runtime'
import { signalsHeadRuntime, SIGNALS_HEAD_RUNTIME } from './client/signals-head-runtime'
import { signalsHelpersRuntime, SIGNALS_HELPERS_RUNTIME } from './client/signals-helpers-runtime'
import { signalsHostRuntime, SIGNALS_HOST_RUNTIME } from './client/signals-host-runtime'
import { SIGNALS_HYDRATION_RUNTIME } from './client/signals-hydration-runtime'
import { signalsHydrationAuditRuntime, SIGNALS_HYDRATION_AUDIT_RUNTIME } from './client/signals-hydration-audit-runtime'
import { signalsIfChainRuntime, SIGNALS_IF_CHAIN_RUNTIME } from './client/signals-if-chain-runtime'
import { signalsIfRuntime, SIGNALS_IF_RUNTIME } from './client/signals-if-runtime'
import { signalsKeptRuntime } from './client/signals-kept-runtime'
import { SIGNALS_LAZY_HYDRATION_RUNTIME } from './client/signals-lazy-hydration-runtime'
import { SIGNALS_LIFECYCLE_RUNTIME } from './client/signals-lifecycle-runtime'
import { SIGNALS_LOOP_COMPONENT_REMAP_RUNTIME } from './client/signals-loop-component-remap-runtime'
import { SIGNALS_LOOP_CONDITIONAL_RUNTIME, signalsLoopConditionalRuntime } from './client/signals-loop-conditional-runtime'
import { SIGNALS_LOOP_ROW_RUNTIME } from './client/signals-loop-row-runtime'
import { SIGNALS_MANIFEST_HYDRATION_RUNTIME } from './client/signals-manifest-hydration-runtime'
import { SIGNALS_MODEL_RUNTIME } from './client/signals-model-runtime'
import { SIGNALS_MOUNT_RUNTIME } from './client/signals-mount-runtime'
import { signalsNavigationRuntime, SIGNALS_NAVIGATION_RUNTIME } from './client/signals-navigation-runtime'
import { SIGNALS_OPTIMISTIC_RUNTIME } from './client/signals-optimistic-runtime'
import { signalsOverlayRuntime, SIGNALS_OVERLAY_RUNTIME } from './client/signals-overlay-runtime'
import { SIGNALS_QUERY_RUNTIME } from './client/signals-query-runtime'
import { signalsReactiveCoreBootstrapRuntime } from './client/signals-reactive-core-bootstrap-runtime'
import { SIGNALS_REACTIVE_RUNTIME } from './client/signals-reactive-runtime'
import { SIGNALS_PIPE_RUNTIME } from './client/signals-pipe-runtime'
import { signalsProcessElementRuntime } from './client/signals-process-element-runtime'
import { SIGNALS_PROXY_RUNTIME } from './client/signals-proxy-runtime'
import { signalsPublicApiRuntime } from './client/signals-public-api-runtime'
import { SIGNALS_REF_RUNTIME } from './client/signals-ref-runtime'
import { SIGNALS_SCOPE_DISPOSAL_RUNTIME } from './client/signals-scope-disposal-runtime'
import { SIGNALS_SCOPE_TRAVERSAL_RUNTIME } from './client/signals-scope-traversal-runtime'
import { SIGNALS_SHOW_RUNTIME } from './client/signals-show-runtime'
import { SIGNALS_SPA_LOAD_CONTROL_RUNTIME } from './client/signals-spa-load-control-runtime'
import { signalsSpaLoadRuntime, SIGNALS_SPA_LOAD_RUNTIME } from './client/signals-spa-load-runtime'
import { signalsStateRuntime, SIGNALS_STATE_RUNTIME } from './client/signals-state-runtime'
import { signalsStoreRegistryRuntime, SIGNALS_STORE_REGISTRY_RUNTIME } from './client/signals-store-registry-runtime'
import { signalsStorageRuntime, SIGNALS_STORAGE_RUNTIME } from './client/signals-storage-runtime'
import { SIGNALS_STYLE_RUNTIME } from './client/signals-style-runtime'
import { SIGNALS_SUSPENSE_RUNTIME } from './client/signals-suspense-runtime'
import { signalsTimerRuntime, SIGNALS_TIMER_RUNTIME } from './client/signals-timer-runtime'
import { SIGNALS_TOOLTIP_RUNTIME } from './client/signals-tooltip-runtime'
import { SIGNALS_RESOLVE_DARK_RUNTIME, SIGNALS_TOAST_RUNTIME } from './client/signals-toast-runtime'
import { SIGNALS_TRANSITION_GROUP_RUNTIME } from './client/signals-transition-group-runtime'
import { SIGNALS_STREAM_RUNTIME } from './client/signals-stream-runtime'
import { SIGNALS_WEBSOCKET_RUNTIME } from './client/signals-websocket-runtime'

export * from './signals-api'

// =============================================================================
// Client Runtime Generator
// =============================================================================

/**
 * Generates the browser runtime for STX signals.
 *
 * This runtime is automatically injected into pages that use signals.
 * It provides the full reactivity system and template binding.
 *
 * @returns Minified JavaScript runtime code
 */
export interface SignalsRuntimeFeatures {
  devtools?: boolean
  hydrationAudit?: boolean
  hmr?: boolean
  query?: boolean
  fetch?: boolean
  fetchTransport?: boolean
  kept?: boolean
  cachedQuery?: boolean
  outbox?: boolean
  stream?: boolean
  broadcast?: boolean
  websocket?: boolean
  optimistic?: boolean
  stores?: boolean
  toast?: boolean
  overlays?: boolean | { stack?: boolean, modal?: boolean }
  dialog?: boolean | { alert?: boolean, confirm?: boolean }
  drawer?: boolean
  tooltip?: boolean
  suspense?: boolean
  transitionGroup?: boolean
  lazyHydration?: boolean
  manifest?: boolean
  reactive?: boolean
  ref?: boolean
  model?: boolean | { directive?: boolean, composable?: boolean }
  styleBinding?: boolean
  pipes?: boolean
  helpers?: boolean
  context?: boolean | readonly string[]
  timers?: boolean | readonly string[]
  appearance?: boolean | readonly string[]
  storage?: boolean | readonly string[]
  cookie?: boolean
  head?: boolean | { head?: boolean, seoMeta?: boolean }
  authoring?: boolean | readonly string[]
  navigation?: boolean | readonly string[]
  xdata?: boolean
  forExtras?: { loadingEmpty?: boolean, slotScope?: boolean }
  ifTransition?: boolean
}

export interface SignalsRuntimeOptions {
  /** A native screen's runtime: adds what only a native host uses (loop row plans). */
  native?: boolean
  /** Production feature flags used to tree-shake unused modules and composables. */
  features?: SignalsRuntimeFeatures
  /** Browser JavaScript syntax target (`'esnext'`, `'es2019'`, or `'chrome74'`). */
  target?: BrowserJsTarget
}

export function generateSignalsRuntime(options: SignalsRuntimeOptions = {}): string {
  // Strip `console.log(...)` calls before minification. They're useful in dev
  // (and the dev build keeps them via generateSignalsRuntimeDev), but in prod
  // they're noise — every nav fires ~15 log lines and they show up in
  // consumer DevTools. `console.warn` / `console.error` are preserved so
  // real problems still surface. See stacksjs/stx#1668 bug 8.
  //
  // Stripping happens OUTSIDE the try on purpose. It used to sit inside, with a
  // catch that returned generateSignalsRuntimeDev() — the raw, *unstripped*
  // source. So any failure in Bun.Transpiler silently shipped all ~40 log sites
  // to production, and the only symptom was a console full of `[stx] signal.set:`
  // in a consumer's DevTools with nothing to explain it. Minification is the
  // optional part; removing the logs is not. See #1873.
  const legacy = isLegacyEs2019Target(options.target)
  const raw = stripConsoleLog(buildSignalsRuntime(options, false))
  const stripped = legacy ? downlevelJsToEs2019(raw, { sourceType: 'script' }) : raw

  // Use Bun.Transpiler for minification, then fix ASI edge cases. Bun.Transpiler
  // strips newlines but doesn't always insert semicolons at statement boundaries
  // like `}var` or `}let`. While Bun's parser handles these, browsers in strict
  // mode may reject them.
  try {
    // Bun supports the same minifier settings as Bun.build here, although the
    // TranspilerOptions declaration only lists whitespace.
    const transpiler = new Bun.Transpiler(options.native
      ? { loader: 'js', minifyWhitespace: true }
      : { loader: 'js', minify: { whitespace: true, identifiers: true, syntax: !legacy } } as ConstructorParameters<typeof Bun.Transpiler>[0])
    let minified = transpiler.transformSync(stripped)
    // Insert semicolons at `}keyword` boundaries where ASI would have applied
    // with a newline but doesn't on a single line
    minified = minified.replace(/\}(var |let |const |function )/g, '};$1')
    return escapeScriptBody(minified)
  }
  catch {
    // Fallback: unminified but still stripped — larger, correct, and quiet.
    return stripped
  }
}

/**
 * Strips every `console.log(...)` call site from the source, replacing each
 * with `0` (a valid no-op expression statement). Preserves `console.warn` and
 * `console.error` — those signal real problems and should still reach the
 * consumer's DevTools. String contents are respected so a literal `(` or `)`
 * inside a logged message doesn't confuse the paren matcher.
 */
function stripConsoleLog(src: string): string {
  const out: string[] = []
  let i = 0
  const needle = 'console.log('
  while (i < src.length) {
    const hit = src.indexOf(needle, i)
    if (hit === -1) {
      out.push(src.slice(i))
      break
    }
    out.push(src.slice(i, hit))
    // Walk past the call, respecting nested parens and string literals.
    let depth = 1
    let j = hit + needle.length
    while (j < src.length && depth > 0) {
      const c = src[j]
      if (c === '"' || c === '\'' || c === '`') {
        const quote = c
        j++
        while (j < src.length && src[j] !== quote) {
          if (src[j] === '\\')
            j++ // skip escaped char
          j++
        }
        j++ // skip closing quote
        continue
      }
      if (c === '(') depth++
      else if (c === ')') depth--
      j++
    }
    out.push('0')
    i = j
  }
  return out.join('')
}

/**
 * Generates readable (non-minified) runtime for development.
 *
 * @returns Human-readable JavaScript runtime code
 */
export function generateSignalsRuntimeDev(options: SignalsRuntimeOptions = {}): string {
  const dev = buildSignalsRuntime(options, true)
  return isLegacyEs2019Target(options.target) ? downlevelJsToEs2019(dev, { sourceType: 'script' }) : dev
}

function toFeatureSet(value: boolean | readonly string[] | undefined, allNames: readonly string[]): Set<string> | undefined {
  if (value === undefined || value === true) return undefined
  if (value === false) return new Set()
  return new Set(value.filter(name => allNames.includes(name)))
}

const CONTEXT_NAMES = ['$computed', '$watch', 'watch', 'watchEffect', 'provide', 'inject'] as const
const TIMER_NAMES = ['useNativeDesktop', 'useDebounce', 'useDebounceFn', 'useDebouncedValue', 'refDebounced', 'useThrottle', 'useThrottleFn', 'useInterval', 'useTimeout', 'useTimeoutFn', 'useToggle', 'useCounter', 'useClickOutside', 'useFocus', 'nextTick', 'watchMultiple', 'useAsync'] as const
const APPEARANCE_NAMES = ['useColorMode', 'useDark', 'useMediaQuery', 'useDocumentVisibility', 'useScrollLock', 'usePreferredDark', 'usePreferredLight', 'usePreferredReducedMotion', 'usePreferredContrast'] as const
const STORAGE_NAMES = ['useLocalStorage', 'useSessionStorage', 'usePreferences'] as const
const AUTHORING_NAMES = ['useId', 'useModel', 'useReactiveProp', 'useEventListener'] as const
const NAVIGATION_NAMES = ['navigate', 'refresh', 'invalidateRoute', 'goBack', 'goForward', 'useRoute', 'useRouteParams', 'useRouteParam', 'setRouteParams', 'useSearchParams'] as const

function buildSignalsRuntime(options: SignalsRuntimeOptions, development: boolean): string {
  const f = development ? undefined : options.features
  const hasDevtools = f ? (f.devtools ?? false) : development
  const hasAudit = f ? (f.hydrationAudit ?? false) : development
  const hasHmr = f ? (f.hmr ?? false) : development
  const hasQuery = f?.query ?? true
  const hasFetch = f?.fetch ?? true
  const hasStream = f?.stream ?? true
  const hasFetchTransport = f?.fetchTransport ?? (hasQuery || hasFetch || hasStream)
  const hasBroadcast = f?.broadcast ?? true
  const hasWebsocket = f?.websocket ?? true
  const hasOptimistic = f?.optimistic ?? true
  const hasStores = f?.stores ?? true
  const hasToast = f?.toast ?? true
  const hasDrawer = f?.drawer ?? true
  const dialogCfg = f?.dialog
  const hasAlert = dialogCfg === undefined || dialogCfg === true ? true : (dialogCfg === false ? false : (dialogCfg.alert ?? true))
  const hasConfirm = dialogCfg === undefined || dialogCfg === true ? true : (dialogCfg === false ? false : (dialogCfg.confirm ?? true))
  const overlayCfg = f?.overlays
  const hasModal = overlayCfg === undefined || overlayCfg === true ? true : (overlayCfg === false ? false : (overlayCfg.modal ?? true))
  const hasOverlays = (overlayCfg === undefined || overlayCfg === true ? true : (overlayCfg === false ? false : (overlayCfg.stack ?? true))) || hasModal || hasDrawer || hasAlert || hasConfirm
  const hasTooltip = f?.tooltip ?? true
  const hasSuspense = f?.suspense ?? true
  const hasTransitionGroup = f?.transitionGroup ?? true
  const hasIfTransition = f?.ifTransition ?? true
  const hasLazyHydration = f?.lazyHydration ?? true
  const hasManifest = f?.manifest ?? true
  const hasReactive = f?.reactive ?? true
  const hasRef = f?.ref ?? true
  const modelCfg = f?.model
  const hasModelDirective = modelCfg === undefined || modelCfg === true ? true : (modelCfg === false ? false : (modelCfg.directive ?? true))
  const hasModelComposable = modelCfg === undefined || modelCfg === true ? true : (modelCfg === false ? false : (modelCfg.composable ?? true))
  const hasStyleBinding = (f?.styleBinding ?? true) || Boolean(options.native)
  const hasPipes = f?.pipes ?? true
  const hasHelpers = (f?.helpers ?? true) || hasPipes
  const hasKept = f?.kept ?? true
  const hasCachedQuery = f?.cachedQuery ?? true
  const hasOutbox = f?.outbox ?? true
  const hasCookie = (f?.cookie ?? true) || hasStores
  const headCfg = f?.head
  const hasSeoMeta = headCfg === undefined || headCfg === true ? true : (headCfg === false ? false : (headCfg.seoMeta ?? true))
  const hasHead = (headCfg === undefined || headCfg === true ? true : (headCfg === false ? false : (headCfg.head ?? true))) || hasSeoMeta
  const hasXData = f?.xdata ?? true

  const contextSet = f ? toFeatureSet(f.context, CONTEXT_NAMES) : undefined
  const rawTimerSet = f ? toFeatureSet(f.timers, TIMER_NAMES) : undefined
  const needsNextTickForWatch = !!rawTimerSet && (contextSet === undefined || contextSet.has('watch')) && !rawTimerSet.has('nextTick')
  const timerSet = needsNextTickForWatch ? new Set([...rawTimerSet, 'nextTick']) : rawTimerSet
  const appearanceSet = f ? toFeatureSet(f.appearance, APPEARANCE_NAMES) : undefined
  const storageSet = f ? toFeatureSet(f.storage, STORAGE_NAMES) : undefined
  const navSet = f ? toFeatureSet(f.navigation, NAVIGATION_NAMES) : undefined
  const authoringBaseSet = f ? toFeatureSet(f.authoring, AUTHORING_NAMES) : undefined
  const authoringSet = authoringBaseSet
    ? (hasModelComposable ? authoringBaseSet : new Set([...authoringBaseSet].filter(n => n !== 'useModel')))
    : (hasModelComposable ? undefined : new Set(AUTHORING_NAMES.filter(n => n !== 'useModel')))

  // Build exact API export allowlist only when tree-shaking features are provided.
  let exportedApis: Set<string> | undefined
  if (f) {
    exportedApis = new Set<string>()
    const add = (name: string) => exportedApis!.add(name)
    const addSet = (set: Set<string> | undefined, names: readonly string[]) => {
      for (const n of (set ?? names)) add(n)
    }
    addSet(contextSet, CONTEXT_NAMES)
    if (exportedApis.has('watch')) add('watchEffect')
    addSet(timerSet, TIMER_NAMES)
    if (exportedApis.has('useDebounce')) add('useDebounceFn')
    if (exportedApis.has('useDebouncedValue')) add('refDebounced')
    if (exportedApis.has('useThrottle')) add('useThrottleFn')
    if (exportedApis.has('useTimeout')) add('useTimeoutFn')
    if (exportedApis.has('watch')) add('nextTick')
    addSet(appearanceSet, APPEARANCE_NAMES)
    if (exportedApis.has('useDark')) add('useColorMode')
    if (exportedApis.has('usePreferredDark') || exportedApis.has('usePreferredLight') || exportedApis.has('usePreferredReducedMotion') || exportedApis.has('usePreferredContrast')) add('useMediaQuery')
    addSet(storageSet, STORAGE_NAMES)
    if (exportedApis.has('usePreferences')) add('useLocalStorage')
    addSet(authoringSet, AUTHORING_NAMES)
    if (exportedApis.has('useModel')) add('useReactiveProp')
    addSet(navSet, NAVIGATION_NAMES)
    if (hasQuery) { add('useQuery'); add('useMutation') }
    if (hasFetch) { add('useFetch'); add('useAsyncData'); add('clearServerData') }
    if (hasFetchTransport) add('configureFetch')
    if (hasStream) { add('useStream'); add('useEventSource') }
    if (hasBroadcast) add('useBroadcastStream')
    if (hasWebsocket) add('useWebSocket')
    if (hasOptimistic) add('useOptimistic')
    if (hasToast) { add('toast'); add('useToast') }
    if (hasOverlays) add('overlays')
    if (hasModal) add('modal')
    if (hasDrawer) add('drawer')
    if (hasAlert) add('stxAlert')
    if (hasConfirm) add('stxConfirm')
    if (hasStores) add('stores')
    if (hasSuspense) add('suspense')
    if (hasTransitionGroup) add('transitionGroup')
    if (hasReactive) { add('reactive'); add('toRaw') }
    if (hasRef) add('useRef')
    if (hasCookie) add('useCookie')
    if (hasHead) add('useHead')
    if (hasSeoMeta) add('useSeoMeta')
    if (hasKept) { add('keptState'); add('forgetKeptState'); add('setKeptScope'); add('flushKeptState') }
    if (hasCachedQuery) { add('cachedQuery'); add('sharedRequest'); add('setKeptScope') }
  }

  // Pre-assemble conditional fragments outside the returned template literal so
  // static backtick hygiene checks never see nested unescaped backticks.
  const fetchBlock = hasFetch
    ? [
        signalsFetchRuntime(readHydratedData.toString(), clearServerData.toString()),
        '  var __stxAsyncDataCache = { keyed: new Map(), loaders: new WeakMap() };',
        '  var createAsyncData = ' + createAsyncData.toString() + ';',
        '  function useAsyncData(sourceOrFetcher, optionsOrFetcher, options) {',
        '    var hasSource = typeof optionsOrFetcher === \'function\';',
        '    var stateful = createAsyncData(',
        '      hasSource ? optionsOrFetcher : sourceOrFetcher,',
        '      (hasSource ? options : optionsOrFetcher) || {},',
        '      state, batch, effect, peek, readHydratedData, __stxAsyncDataCache,',
        '      hasSource ? sourceOrFetcher : undefined, trackAsyncDataRead',
        '    );',
        '    onDestroy(stateful.pause);',
        '    if (currentLifecycleScope()) onMount(stateful.resume);',
        '    return stateful.resource;',
        '  }',
      ].join('\n')
    : (hasQuery ? '  var readHydratedData = ' + readHydratedData.toString() + ';' : '')
  const suspenseBlock = hasSuspense
    ? SIGNALS_SUSPENSE_RUNTIME
    : '  function trackAsyncDataRead(s) { return s; }\n  function registerSuspense() {}\n  function bindUnclaimedSuspense() {}'
  const broadcastBlock = hasBroadcast
    ? 'var useBroadcastStream = ' + useBroadcastStream.toString() + ';'
    : ''
  const manifestStub = '  function hydrateHost() {}\n  function processFromManifest() { return false; }'
  const reactiveAliasesStub = '  var ref = state, computed = derived, watchEffect = function(fn) { return effect(fn); };'
  const toastOrResolveDarkBlock = hasToast
    ? SIGNALS_TOAST_RUNTIME
    : (hasAlert || hasConfirm ? SIGNALS_RESOLVE_DARK_RUNTIME : '')

  return `${SIGNALS_PREAMBLE_RUNTIME}${hasStyleBinding ? SIGNALS_HOST_RUNTIME : signalsHostRuntime({ replaceStyle: false })}
${signalsReactiveCoreBootstrapRuntime(
  SIGNALS_CLOAK_RUNTIME,
  SIGNALS_EXPRESSION_COMPILER_RUNTIME,
  hasFetchTransport ? (hasDevtools ? SIGNALS_FETCH_TRANSPORT_RUNTIME : signalsFetchTransportRuntime(false)) : '',
  hasDevtools,
)}

${f ? signalsHelpersRuntime(hasHelpers) : SIGNALS_HELPERS_RUNTIME}
${SIGNALS_PROXY_RUNTIME}
${hasPipes ? SIGNALS_PIPE_RUNTIME : ''}
${hasDevtools && hasSuspense ? SIGNALS_STATE_RUNTIME : signalsStateRuntime(hasDevtools, hasSuspense)}
${development && hasSuspense ? SIGNALS_EFFECT_RUNTIME : signalsEffectRuntime(development, hasSuspense)}
${SIGNALS_LIFECYCLE_RUNTIME}
${hasWebsocket ? SIGNALS_WEBSOCKET_RUNTIME : ''}
${hasStream ? SIGNALS_STREAM_RUNTIME : ''}
${fetchBlock}
${hasRef ? SIGNALS_REF_RUNTIME : '  var activeHostSetupRefs = null;'}
${f ? signalsNavigationRuntime(navSet) : SIGNALS_NAVIGATION_RUNTIME}
${hasQuery ? SIGNALS_QUERY_RUNTIME : ''}
${hasOptimistic ? SIGNALS_OPTIMISTIC_RUNTIME : ''}
  // ==========================================================================
  // Template Binding
  // ==========================================================================

${hasPipes ? SIGNALS_EXPRESSION_RUNTIME : signalsExpressionRuntime(false)}
${SIGNALS_EVENT_SHORTHAND_RUNTIME}
${SIGNALS_HANDLER_RUNTIME}
${hasLazyHydration ? SIGNALS_LAZY_HYDRATION_RUNTIME : '  function insideDeferredIsland() { return false; }'}
${SIGNALS_BINDING_UTILS_RUNTIME}
${SIGNALS_COMPONENT_PROPS_RUNTIME}
${SIGNALS_CONDITIONAL_COMPONENT_RUNTIME}
${hasManifest ? SIGNALS_MANIFEST_HYDRATION_RUNTIME : manifestStub}
${signalsProcessElementRuntime(
  runtimeDirectiveNamesLiteral(),
  runtimeEventRegexLiteral(),
  runtimeHandledXAttrsLiteral(),
  f ? { lazyHydration: hasLazyHydration, suspense: hasSuspense, xdata: hasXData, pipes: hasPipes, styleBinding: hasStyleBinding, native: Boolean(options.native) || development } : {},
)}

${suspenseBlock}
${SIGNALS_SHOW_RUNTIME}
${hasModelDirective ? SIGNALS_MODEL_RUNTIME : '  function bindModel() {}'}
${SIGNALS_CLASS_RUNTIME}
${hasStyleBinding ? SIGNALS_STYLE_RUNTIME : ''}
${(hasTransitionGroup || hasIfTransition) ? SIGNALS_TRANSITION_GROUP_RUNTIME : ''}
${SIGNALS_LOOP_COMPONENT_REMAP_RUNTIME}
${SIGNALS_COMPONENT_HYDRATION_RUNTIME}
${SIGNALS_LOOP_ROW_RUNTIME}
${development && !f ? SIGNALS_FOR_RUNTIME : signalsForRuntime(development, { loadingEmpty: f?.forExtras?.loadingEmpty ?? true, slotScope: f?.forExtras?.slotScope ?? true, transitionGroup: hasTransitionGroup, native: !!options.native || (development && !f) })}
${options.native ? SIGNALS_NATIVE_ROW_RUNTIME : ''}
${f && !options.native && !development ? signalsLoopConditionalRuntime(false) : SIGNALS_LOOP_CONDITIONAL_RUNTIME}
${SIGNALS_CONDITIONAL_CHAIN_RUNTIME}
${hasDevtools ? SIGNALS_IF_CHAIN_RUNTIME : signalsIfChainRuntime(false)}
${development && !f ? SIGNALS_IF_RUNTIME : signalsIfRuntime({ transition: hasIfTransition, native: !!options.native || development })}
${f ? signalsContextRuntime(contextSet) : SIGNALS_CONTEXT_RUNTIME}
${f ? signalsTimerRuntime(timerSet) : SIGNALS_TIMER_RUNTIME}
${f ? signalsAppearanceRuntime(appearanceSet) : SIGNALS_APPEARANCE_RUNTIME}
${hasReactive ? SIGNALS_REACTIVE_RUNTIME : reactiveAliasesStub}

${f ? signalsStorageRuntime(storageSet) : SIGNALS_STORAGE_RUNTIME}

${broadcastBlock}

${signalsKeptRuntime(createKeptStore.toString(), indexedDbBackend.toString(), createQueryCache.toString(), queryTargetMatches.toString(), sharedRequest.toString(), { kept: hasKept, cachedQuery: hasCachedQuery, canReuse: hasKept || hasCachedQuery || hasQuery, queryCore: hasKept || hasCachedQuery || hasQuery, outbox: hasOutbox })}
${hasCookie ? SIGNALS_COOKIE_RUNTIME : ''}
${signalsAuthoringRuntime(createModelSignal.toString(), authoringSet)}
${f ? signalsHeadRuntime({ head: hasHead, seoMeta: hasSeoMeta }) : SIGNALS_HEAD_RUNTIME}
${toastOrResolveDarkBlock}

${hasOverlays ? (hasModal && !f ? SIGNALS_OVERLAY_RUNTIME : signalsOverlayRuntime(hasModal, !f || Boolean(options.native) || development)) : ''}
${f ? signalsDialogRuntime({ alert: hasAlert, confirm: hasConfirm }) : SIGNALS_DIALOG_RUNTIME}
${hasDrawer ? SIGNALS_DRAWER_RUNTIME : ''}
${hasTooltip ? SIGNALS_TOOLTIP_RUNTIME : ''}
${SIGNALS_HYDRATION_RUNTIME}
${signalsPublicApiRuntime(SIGNALS_COMPONENT_API_RUNTIME, exportedApis)}

${hasStores ? (hasHmr ? SIGNALS_STORE_REGISTRY_RUNTIME : signalsStoreRegistryRuntime(false)) : ''}

${SIGNALS_MOUNT_RUNTIME}
  });

${f ? signalsGlobalsRuntime(exportedApis) : SIGNALS_GLOBALS_RUNTIME}
${hasDevtools ? SIGNALS_DEVTOOLS_RUNTIME : ''}
${development ? '  window.__stxDevtools.diagnostics = function() { return effectDiagnostics.map(function(d) { return { ...d }; }); };' : ''}
${hasXData ? SIGNALS_DOM_READY_RUNTIME : signalsDomReadyRuntime({ xdata: false })}
${SIGNALS_SCOPE_DISPOSAL_RUNTIME}
${hasAudit ? SIGNALS_HYDRATION_AUDIT_RUNTIME : signalsHydrationAuditRuntime(false)}
${SIGNALS_CONTAINER_CLEANUP_RUNTIME}
${SIGNALS_SPA_LOAD_CONTROL_RUNTIME}
${hasXData ? SIGNALS_SPA_LOAD_RUNTIME : signalsSpaLoadRuntime({ xdata: false })}
${SIGNALS_SCOPE_TRAVERSAL_RUNTIME}
})();
`
}

export type SignalsRuntimeExtensionKind = 'data' | 'overlays'

/**
 * Whether `features` enables any API belonging to the optional `data` or
 * `overlays` runtime extension group (#2316).
 */
export function hasRuntimeExtensionFeatures(
  features: SignalsRuntimeFeatures | undefined,
  kind: SignalsRuntimeExtensionKind,
): boolean {
  if (!features) return true
  if (kind === 'overlays') {
    const overlayCfg = features.overlays
    const dialogCfg = features.dialog
    const hasOverlays = overlayCfg === undefined || overlayCfg === true
      ? true
      : (overlayCfg === false ? false : Boolean(overlayCfg.stack || overlayCfg.modal))
    const hasDialog = dialogCfg === undefined || dialogCfg === true
      ? true
      : (dialogCfg === false ? false : Boolean(dialogCfg.alert || dialogCfg.confirm))
    return Boolean(
      (features.toast ?? true)
      || (features.drawer ?? true)
      || (features.tooltip ?? true)
      || hasOverlays
      || hasDialog,
    )
  }
  return Boolean(
    (features.query ?? true)
    || (features.fetch ?? true)
    || (features.fetchTransport ?? true)
    || (features.stream ?? true)
    || (features.broadcast ?? true)
    || (features.websocket ?? true)
    || (features.optimistic ?? true)
    || (features.kept ?? true)
    || (features.cachedQuery ?? true)
    || (features.outbox ?? true),
  )
}

/**
 * Return a copy of `features` with the specified optional extension groups
 * disabled so they are omitted from the initial base runtime bundle (#2316).
 */
export function withoutOptionalRuntimeExtensions(
  features: SignalsRuntimeFeatures,
  splitKinds: readonly SignalsRuntimeExtensionKind[],
): SignalsRuntimeFeatures {
  const next: SignalsRuntimeFeatures = { ...features }
  if (splitKinds.includes('data')) {
    next.query = false
    next.fetch = false
    next.fetchTransport = false
    next.stream = false
    next.broadcast = false
    next.websocket = false
    next.optimistic = false
    next.kept = false
    next.cachedQuery = false
    next.outbox = false
  }
  if (splitKinds.includes('overlays')) {
    next.toast = false
    next.overlays = false
    next.dialog = false
    next.drawer = false
    next.tooltip = false
  }
  return next
}

function minifyRuntimeScript(source: string, native = false, target?: BrowserJsTarget): string {
  const legacy = isLegacyEs2019Target(target)
  const raw = stripConsoleLog(source)
  const stripped = legacy ? downlevelJsToEs2019(raw, { sourceType: 'script' }) : raw
  try {
    const transpiler = new Bun.Transpiler(native
      ? { loader: 'js', minifyWhitespace: true }
      : { loader: 'js', minify: { whitespace: true, identifiers: true, syntax: !legacy } } as ConstructorParameters<typeof Bun.Transpiler>[0])
    let minified = transpiler.transformSync(stripped)
    minified = minified.replace(/\}(var |let |const |function )/g, '};$1')
    return escapeScriptBody(minified)
  }
  catch {
    return stripped
  }
}

/**
 * Generate a standalone, idempotent extension script for optional `data` or
 * `overlays` runtime APIs (#2316).
 *
 * When executed after the core signals runtime, the extension attaches the
 * exact same synchronous browser APIs onto `window.stx` and `window` without
 * re-evaluating the core runtime. Loading the same extension more than once is
 * a no-op via `window.stx._extLoaded`.
 */
export function generateSignalsRuntimeExtension(
  kind: SignalsRuntimeExtensionKind,
  options: SignalsRuntimeOptions = {},
): string {
  const f = options.features
  if (!hasRuntimeExtensionFeatures(f, kind))
    return ''

  if (kind === 'overlays') {
    const hasToast = f?.toast ?? true
    const hasDrawer = f?.drawer ?? true
    const dialogCfg = f?.dialog
    const hasAlert = dialogCfg === undefined || dialogCfg === true ? true : (dialogCfg === false ? false : (dialogCfg.alert ?? true))
    const hasConfirm = dialogCfg === undefined || dialogCfg === true ? true : (dialogCfg === false ? false : (dialogCfg.confirm ?? true))
    const overlayCfg = f?.overlays
    const hasModal = overlayCfg === undefined || overlayCfg === true ? true : (overlayCfg === false ? false : (overlayCfg.modal ?? true))
    const hasOverlays = (overlayCfg === undefined || overlayCfg === true ? true : (overlayCfg === false ? false : (overlayCfg.stack ?? true))) || hasModal || hasDrawer || hasAlert || hasConfirm
    const hasTooltip = f?.tooltip ?? true
    const toastOrResolveDarkBlock = hasToast
      ? SIGNALS_TOAST_RUNTIME
      : (hasAlert || hasConfirm ? SIGNALS_RESOLVE_DARK_RUNTIME : '')

    const attachStx: string[] = []
    const attachWin: string[] = []
    if (hasToast) {
      attachStx.push('toast: toast', 'useToast: useToast')
      attachWin.push('window.toast = toast;', 'window.useToast = useToast;')
    }
    if (hasOverlays) {
      attachStx.push('overlays: overlays')
      attachWin.push('window.overlays = overlays;')
    }
    if (hasModal) {
      attachStx.push('modal: modal')
      attachWin.push('window.modal = modal;')
    }
    if (hasDrawer) {
      attachStx.push('drawer: drawer')
      attachWin.push('window.drawer = drawer;')
    }
    if (hasAlert) {
      attachStx.push('alert: stxAlert')
      attachWin.push('window.stxAlert = stxAlert;')
    }
    if (hasConfirm) {
      attachStx.push('confirm: stxConfirm')
      attachWin.push('window.stxConfirm = stxConfirm;')
    }

    const raw = `(function() {
  var stx = window.stx;
  if (!stx) return;
  stx._extLoaded = stx._extLoaded || {};
  if (stx._extLoaded.overlays) return;
  stx._extLoaded.overlays = true;
  var stxHost = stx._host || { isNative: false };
${toastOrResolveDarkBlock}
${hasOverlays ? signalsOverlayRuntime(hasModal, Boolean(options.native)) : ''}
${signalsDialogRuntime({ alert: hasAlert, confirm: hasConfirm })}
${hasDrawer ? SIGNALS_DRAWER_RUNTIME : ''}
${hasTooltip ? SIGNALS_TOOLTIP_RUNTIME : ''}
${attachStx.length ? `  Object.assign(stx, { ${attachStx.join(', ')} });` : ''}
${attachWin.map(l => `  ${l}`).join('\n')}
})();
`
    return minifyRuntimeScript(raw, Boolean(options.native), options.target)
  }

  const hasQuery = f?.query ?? true
  const hasFetch = f?.fetch ?? true
  const hasStream = f?.stream ?? true
  const hasFetchTransport = f?.fetchTransport ?? (hasQuery || hasFetch || hasStream)
  const hasBroadcast = f?.broadcast ?? true
  const hasWebsocket = f?.websocket ?? true
  const hasOptimistic = f?.optimistic ?? true
  const hasKept = f?.kept ?? true
  const hasCachedQuery = f?.cachedQuery ?? true
  const hasOutbox = f?.outbox ?? true

  const fetchBlock = hasFetch
    ? [
        signalsFetchRuntime(readHydratedData.toString(), clearServerData.toString()),
        '  var __stxAsyncDataCache = { keyed: new Map(), loaders: new WeakMap() };',
        '  var createAsyncData = ' + createAsyncData.toString() + ';',
        '  function useAsyncData(sourceOrFetcher, optionsOrFetcher, options) {',
        '    var hasSource = typeof optionsOrFetcher === \'function\';',
        '    var stateful = createAsyncData(',
        '      hasSource ? optionsOrFetcher : sourceOrFetcher,',
        '      (hasSource ? options : optionsOrFetcher) || {},',
        '      state, batch, effect, peek, readHydratedData, __stxAsyncDataCache,',
        '      hasSource ? sourceOrFetcher : undefined, trackAsyncDataRead',
        '    );',
        '    onDestroy(stateful.pause);',
        '    if (currentLifecycleScope()) onMount(stateful.resume);',
        '    return stateful.resource;',
        '  }',
      ].join('\n')
    : (hasQuery ? '  var readHydratedData = ' + readHydratedData.toString() + ';' : '')
  const broadcastBlock = hasBroadcast
    ? '  var useBroadcastStream = ' + useBroadcastStream.toString() + ';'
    : ''

  const attachStx: string[] = []
  const attachWin: string[] = []
  const addBoth = (name: string) => {
    attachStx.push(`${name}: ${name}`)
    attachWin.push(`window.${name} = ${name};`)
  }
  if (hasFetchTransport) attachStx.push('configureFetch: configureFetch')
  if (hasFetch) { addBoth('useFetch'); addBoth('useAsyncData'); addBoth('clearServerData') }
  if (hasQuery) { addBoth('useQuery'); addBoth('useMutation') }
  if (hasStream) { addBoth('useStream'); addBoth('useEventSource') }
  if (hasBroadcast) attachStx.push('useBroadcastStream: useBroadcastStream')
  if (hasWebsocket) addBoth('useWebSocket')
  if (hasOptimistic) attachStx.push('useOptimistic: useOptimistic')
  if (hasKept) { addBoth('keptState'); addBoth('forgetKeptState'); addBoth('setKeptScope'); addBoth('flushKeptState') }
  if (hasCachedQuery) {
    addBoth('cachedQuery')
    addBoth('sharedRequest')
    if (!hasKept) addBoth('setKeptScope')
  }

  const raw = `(function() {
  var stx = window.stx;
  if (!stx) return;
  stx._extLoaded = stx._extLoaded || {};
  if (stx._extLoaded.data) return;
  stx._extLoaded.data = true;
  var state = stx.state, derived = stx.derived, effect = stx.effect, batch = stx.batch, peek = stx.peek, onMount = stx.onMount, onDestroy = stx.onDestroy;
  var _ext = stx._ext || {};
  var currentLifecycleScope = _ext.currentScope || function() { return null; };
  var registerSuspense = _ext.registerSuspense || function() {};
  var trackAsyncDataRead = _ext.trackAsyncDataRead || function(s) { return s; };
${hasFetchTransport ? signalsFetchTransportRuntime(false) : ''}
${hasWebsocket ? SIGNALS_WEBSOCKET_RUNTIME : ''}
${hasStream ? SIGNALS_STREAM_RUNTIME : ''}
${fetchBlock}
${signalsKeptRuntime(createKeptStore.toString(), indexedDbBackend.toString(), createQueryCache.toString(), queryTargetMatches.toString(), sharedRequest.toString(), { kept: hasKept, cachedQuery: hasCachedQuery, canReuse: hasKept || hasCachedQuery || hasQuery, queryCore: hasKept || hasCachedQuery || hasQuery, outbox: hasOutbox })}
${hasQuery ? SIGNALS_QUERY_RUNTIME : ''}
${hasOptimistic ? SIGNALS_OPTIMISTIC_RUNTIME : ''}
${broadcastBlock}
${attachStx.length ? `  Object.assign(stx, { ${attachStx.join(', ')} });` : ''}
${attachWin.map(l => `  ${l}`).join('\n')}
})();
`
  return minifyRuntimeScript(raw, Boolean(options.native), options.target)
}

// =============================================================================
// Default Export
// =============================================================================

export default {
  state,
  derived,
  effect,
  batch,
  onMount,
  onDestroy,
  isSignal,
  isDerived,
  untrack,
  peek,
  generateSignalsRuntime,
  generateSignalsRuntimeDev
}
