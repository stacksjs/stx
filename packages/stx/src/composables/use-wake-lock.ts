/**
 * Wake Lock Composables
 *
 * Keep the display awake on the web (Screen Wake Lock API) and on native Craft
 * hosts (`craft.display.keepAwake`).
 */

export interface WakeLockState {
  isSupported: boolean
  isActive: boolean
  type: 'screen' | null
  error: Error | null
}

export interface WakeLockControls {
  /** Whether a native Craft keepAwake bridge or browser Screen Wake Lock API is available. */
  readonly supported: boolean
  /** Whether a screen wake lock is currently held. */
  readonly active: boolean
  /** Request that the display remain awake (ideal during active matches or video/replay playback). */
  request: () => Promise<boolean>
  /** Release the active screen wake lock. */
  release: () => Promise<void>
}

export interface WakeLockRef extends WakeLockControls {
  get: () => WakeLockState
  subscribe: (fn: (state: WakeLockState) => void) => () => void
  toggle: () => Promise<boolean>
  isSupported: () => boolean
  isActive: () => boolean
}

interface CraftDisplayBridge {
  craft?: {
    display?: {
      keepAwake?: (enabled: boolean) => Promise<boolean> | boolean
    }
  }
}

interface BrowserWakeLockSentinel {
  released?: boolean
  release: () => Promise<void>
  addEventListener?: (type: 'release', listener: () => void) => void
}

interface BrowserWakeLock {
  request?: (type: 'screen') => Promise<BrowserWakeLockSentinel>
}

function craftDisplay() {
  return (globalThis as unknown as CraftDisplayBridge).craft?.display
}

function browserWakeLock(): BrowserWakeLock | undefined {
  return typeof navigator === 'undefined'
    ? undefined
    : (navigator as unknown as { wakeLock?: BrowserWakeLock }).wakeLock
}

/**
 * Check if the display can be kept awake, by a Craft host or by the browser
 */
export function isWakeLockSupported(): boolean {
  return !!(craftDisplay()?.keepAwake || browserWakeLock()?.request)
}

/**
 * Create a reactive wake lock controller
 *
 * Prevents the screen from dimming or locking while your application is
 * active. Useful for video players, presentation apps, or any application
 * where the user needs to see the screen without interacting with it.
 * Calls `craft.display.keepAwake` on Craft iOS/Android hosts and
 * `navigator.wakeLock.request('screen')` on supporting browsers.
 *
 * @example
 * ```ts
 * const wakeLock = useWakeLock()
 *
 * // Request wake lock
 * await wakeLock.request()
 *
 * // Read it directly, or subscribe to state changes
 * console.log(wakeLock.supported, wakeLock.active)
 * wakeLock.subscribe((state) => {
 *   console.log('Wake lock active:', state.isActive)
 * })
 *
 * // Release when done
 * await wakeLock.release()
 *
 * // Or toggle
 * await wakeLock.toggle()
 * ```
 */
export function useWakeLock(): WakeLockRef {
  const subscribers = new Set<(state: WakeLockState) => void>()

  let state: WakeLockState = {
    isSupported: isWakeLockSupported(),
    isActive: false,
    type: null,
    error: null,
  }

  let sentinel: BrowserWakeLockSentinel | null = null

  function setState(isActive: boolean, error: Error | null) {
    state = { isSupported: isWakeLockSupported(), isActive, type: isActive ? 'screen' : null, error }
    subscribers.forEach(fn => fn(state))
  }

  async function request(): Promise<boolean> {
    const native = craftDisplay()
    const browser = browserWakeLock()

    try {
      if (native?.keepAwake) {
        if (await native.keepAwake(true) === false)
          throw new Error('The host refused to keep the display awake')
      }
      else if (browser?.request) {
        if (sentinel && !sentinel.released)
          return true

        const lock = await browser.request('screen')
        sentinel = lock
        lock.addEventListener?.('release', () => {
          // A lock that was already replaced says nothing about the current one
          if (sentinel !== lock)
            return
          sentinel = null
          setState(false, state.error)
        })
      }
      else {
        throw new Error('Wake Lock API not supported')
      }
    }
    catch (error) {
      setState(false, error instanceof Error ? error : new Error(String(error)))
      return false
    }

    setState(true, null)
    return true
  }

  async function release(): Promise<void> {
    const native = craftDisplay()
    const lock = sentinel
    sentinel = null

    try {
      if (native?.keepAwake)
        await native.keepAwake(false)
      if (lock && !lock.released)
        await lock.release()
    }
    catch { /* a lock that cannot be released is already gone */ }

    setState(false, state.error)
  }

  async function toggle(): Promise<boolean> {
    if (state.isActive) {
      await release()
      return false
    }
    return request()
  }

  return {
    get supported(): boolean {
      return isWakeLockSupported()
    },
    get active(): boolean {
      return state.isActive
    },
    get: () => state,
    subscribe: (fn) => {
      subscribers.add(fn)
      fn(state)
      return () => {
        subscribers.delete(fn)
        if (subscribers.size === 0)
          release()
      }
    },
    request,
    release,
    toggle,
    isSupported: isWakeLockSupported,
    isActive: () => state.isActive,
  }
}

/**
 * Auto-acquire wake lock while component is mounted
 *
 * @example
 * ```ts
 * // In a video player component
 * const wakeLock = useAutoWakeLock()
 *
 * wakeLock.subscribe((state) => {
 *   console.log('Screen wake lock:', state.isActive ? 'on' : 'off')
 * })
 * ```
 */
export function useAutoWakeLock(): WakeLockRef {
  const wakeLock = useWakeLock()

  // Auto-request on creation
  if (wakeLock.supported) {
    wakeLock.request()
  }

  // Auto-re-acquire on visibility change
  if (typeof document !== 'undefined') {
    const handleVisibility = async () => {
      if (document.visibilityState === 'visible' && !wakeLock.active) {
        await wakeLock.request()
      }
    }

    document.addEventListener('visibilitychange', handleVisibility)

    // Assigned rather than spread into a copy, which would freeze the getters
    const originalSubscribe = wakeLock.subscribe
    wakeLock.subscribe = (fn) => {
      const unsub = originalSubscribe(fn)
      return () => {
        unsub()
        document.removeEventListener('visibilitychange', handleVisibility)
        wakeLock.release()
      }
    }
  }

  return wakeLock
}

/**
 * Wake lock that only activates while a condition is true
 *
 * @example
 * ```ts
 * const isPlaying = { value: false }
 *
 * const wakeLock = useConditionalWakeLock(() => isPlaying.value)
 *
 * // When video starts playing
 * isPlaying.value = true
 * wakeLock.check() // Acquires wake lock
 *
 * // When video pauses
 * isPlaying.value = false
 * wakeLock.check() // Releases wake lock
 * ```
 */
export function useConditionalWakeLock(condition: () => boolean): WakeLockRef & { check: () => Promise<void> } {
  const wakeLock = useWakeLock()

  async function check() {
    const shouldBeActive = condition()

    if (shouldBeActive && !wakeLock.active) {
      await wakeLock.request()
    }
    else if (!shouldBeActive && wakeLock.active) {
      await wakeLock.release()
    }
  }

  return Object.assign(wakeLock, { check })
}
