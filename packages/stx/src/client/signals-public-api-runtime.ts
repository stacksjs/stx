export function signalsPublicApiRuntime(
  componentApiRuntime: string,
  include?: ReadonlySet<string>,
): string {
  const has = (name: string): boolean => !include || include.has(name)
  const line = (name: string, prop = `${name},`): string => has(name) ? `    ${prop}\n` : ''
  return `  // Component mount system
  var mountQueue = [];

  // MERGE, never replace (#1804). Three client bundles assign window.stx and
  // the last one used to erase the others. Object.assign also preserves the
  // object IDENTITY, which matters because the generated store runtime captures
  // window.stx in a closure variable — replacing the object leaves that closure
  // calling a detached one.
  window.stx = Object.assign(window.stx || {}, {
    hydrate: hydrateSubtree,
    hydrateHost,
    state,
    derived,
    memo,
    effect,
    batch,
    isSignal,
    isDerived,
    untrack,
    peek,
${line('toRaw')}${line('inject')}${line('watchMultiple')}    onMount,
    onBeforeMount: onMount,
    onDestroy,
    onMounted: onMount,
    onBeforeUnmount: onDestroy,
    onUnmounted: onDestroy,
${line('useFetch')}${line('useAsyncData')}${line('clearServerData')}${line('useRef')}${line('navigate')}${line('refresh')}${line('invalidateRoute')}${line('goBack')}${line('goForward')}${line('useRoute')}${line('useRouteParams')}${line('useRouteParam')}${line('setRouteParams')}${line('useSearchParams')}${line('useQuery')}${line('useMutation')}${line('configureFetch')}${line('useOptimistic')}${line('provide')}${line('$computed')}${line('$watch')}    ref,
${line('reactive')}    computed,
${line('watch')}${line('watchEffect')}${line('useDebounce')}${line('useDebounceFn')}${line('useDebouncedValue')}${line('refDebounced')}${line('useThrottle')}${line('useThrottleFn')}${line('useInterval')}${line('useNativeDesktop')}${line('useTimeout')}${line('useTimeoutFn')}${line('useToggle')}${line('useCounter')}${line('useClickOutside')}${line('useFocus')}${line('nextTick')}${line('useAsync')}${line('useLocalStorage')}${line('useSessionStorage')}${line('usePreferences')}${line('keptState')}${line('forgetKeptState')}${line('setKeptScope')}${line('flushKeptState')}${line('cachedQuery')}${line('sharedRequest')}${line('useBroadcastStream')}${line('useCookie')}${line('useId')}${line('useReactiveProp')}${line('useModel')}${line('useEventListener')}${line('useWebSocket')}${line('useStream')}${line('useEventSource')}${line('useColorMode')}${line('useDark')}${line('useMediaQuery')}${line('useDocumentVisibility')}${line('useScrollLock')}${line('usePreferredDark')}${line('usePreferredLight')}${line('usePreferredReducedMotion')}${line('usePreferredContrast')}${line('useHead')}${line('useSeoMeta')}    // Client-side no-op for definePageMeta — the real implementation registers
    // page metadata (middleware / validate / etc.) at SSR/SSG time. Pages that
    // call it inside a bare <script> or <script client> would otherwise hit
    // ReferenceError on hydration; this shim lets shared client/server code
    // call it safely.
    definePageMeta: function() {},
${line('toast')}${line('useToast')}${line('modal')}${line('drawer')}${line('overlays')}${line('stxAlert', 'alert: stxAlert,')}${line('stxConfirm', 'confirm: stxConfirm,')}    helpers: globalHelpers,

${componentApiRuntime}

    _mountCallbacks: mountCallbacks,
    // Internal adapter for the shared component library, not a DOM facade.
    _host: stxHost,
    _destroyCallbacks: destroyCallbacks,
    _cleanupContainer: cleanupContainer,
    _flushLoad: flushStxLoad,
    _beginSwap: beginSwap,
    _beginEffects: beginEffects,  // A component setup collects its effects (utils.ts)
    _ext: { currentScope: currentLifecycleScope, registerSuspense: registerSuspense, trackAsyncDataRead: trackAsyncDataRead },
    _extLoaded: {${has('useQuery') || has('useFetch') ? ' data: true,' : ''}${has('overlays') || has('toast') ? ' overlays: true,' : ''} },
${has('suspense') ? '    _registerSuspense: registerSuspense,  // <Suspense> query registration (#1742)\n' : ''}${has('transitionGroup') ? '    _tg: { enter: tgEnter, leave: tgLeave, flip: tgFlip, snapshot: tgSnapshot },  // <TransitionGroup> helpers (#1742)\n' : ''}    _scopeForBinding: findElementBindingScope,  // Named binding ownership for the reactive bridge
    _scopes: {},  // Component-level scopes
    _scopeCounter: 0,  // Counter for generating unique scope IDs during SPA navigation
    _latestSetup: window.__stx_latestSetup || null,  // Latest SFC setup function (including scripts parsed before the runtime)
    _stores: new Map(),  // Global store registry — survives SPA navigation`
}

