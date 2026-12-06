import { state as moduleState, type Signal } from '../signals-api'

export interface NativePullRefresh {
  /** Reactive signal tracking whether a pull-to-refresh load is currently in flight. */
  refreshing: Signal<boolean>
  /** Run `load()` unless a refresh is already in flight; always resets `refreshing` in `finally`. */
  onRefresh: () => Promise<void>
}

/**
 * Pull-to-refresh controller for native ScrollView and FlatList screens.
 *
 * Guards against overlapping refresh invocations (sharing the active promise
 * until it settles) and guarantees `refreshing` resets to `false` in `finally`
 * even when `load()` throws.
 */
export function useNativePullRefresh(load: () => Promise<void> | void): NativePullRefresh {
  const globalRuntime = globalThis as unknown as {
    stx?: { state?: typeof moduleState }
    window?: { stx?: { state?: typeof moduleState } }
  }
  const createState = globalRuntime.window?.stx?.state ?? globalRuntime.stx?.state ?? moduleState
  const refreshing = createState(false)
  let inFlight: Promise<void> | null = null

  function onRefresh(): Promise<void> {
    if (inFlight)
      return inFlight
    refreshing.set(true)
    const run = (async () => {
      try {
        await load()
      }
      finally {
        inFlight = null
        refreshing.set(false)
      }
    })()
    inFlight = run
    return run
  }

  return { refreshing, onRefresh }
}
