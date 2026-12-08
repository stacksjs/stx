/** Browser-global aliases used by the generated client runtime. */
export function signalsGlobalsRuntime(include?: ReadonlySet<string>): string {
  const has = (name: string): boolean => !include || include.has(name)
  const assign = (name: string, target = name): string => has(name) ? `  window.${name} = ${target};\n` : ''
  return `  // Also expose globally for convenience
  window.state = state;
  window.derived = derived;
  window.memo = memo;
  window.effect = effect;
  window.batch = batch;
  window.onMount = onMount;
  window.onDestroy = onDestroy;
${assign('useFetch')}${assign('useAsyncData')}${assign('clearServerData')}${assign('useRef')}${assign('navigate')}${assign('goBack')}${assign('goForward')}${assign('useRoute')}${assign('useSearchParams')}${assign('useQuery')}${assign('useMutation')}${assign('provide')}${assign('$computed')}${assign('$watch')}${assign('useDebounce')}${assign('useDebouncedValue')}${assign('useThrottle')}${assign('useInterval')}${assign('useTimeout')}${assign('useToggle')}${assign('useCounter')}${assign('useClickOutside')}${assign('useFocus')}${assign('nextTick')}${assign('useAsync')}${assign('useLocalStorage')}${assign('useSessionStorage')}${assign('usePreferences')}${assign('keptState')}${assign('forgetKeptState')}${assign('setKeptScope')}${assign('flushKeptState')}${assign('cachedQuery')}${assign('sharedRequest')}${assign('useEventListener')}${assign('useWebSocket')}${assign('useStream')}${assign('useEventSource')}${assign('useColorMode')}${assign('useDark')}${assign('useHead')}${assign('useSeoMeta')}${assign('toast')}${assign('useToast')}${assign('modal')}${assign('drawer')}${assign('stxAlert')}${assign('stxConfirm')}${has('stores') ? '  window.defineStore = window.stx.defineStore;\n  window.useStore = window.stx.useStore;\n' : ''}  window.ref = state;
${assign('reactive')}  window.computed = derived;
${assign('watch')}${has('watchEffect') ? '  window.watchEffect = function(fn) { return effect(fn); };\n' : ''}
  // Note: SPA Router and View Transitions CSS are provided by the canonical
  // router script (packages/router/src/client.ts) which is injected alongside
  // the signals runtime or via the @stxRouter directive.
`
}

export const SIGNALS_GLOBALS_RUNTIME = signalsGlobalsRuntime()
