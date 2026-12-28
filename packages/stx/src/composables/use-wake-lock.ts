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

interface CraftDisplayBridge {
  craft?: {
    display?: {
      keepAwake?: (enabled: boolean) => Promise<boolean> | boolean
    }
  }
}

interface BrowserWakeLockSentinel {
  released: boolean
  release: () => Promise<void>
  addEventListener?: (type: 'release', listener: () => void) => void
}

/**
 * Cross-platform Screen Wake Lock composable for STX web and native Craft screens.
 * Calls `globalThis.craft.display.keepAwake` on Craft iOS/Android hosts and
 * `navigator.wakeLock.request('screen')` on supporting browsers.
 */
export function useWakeLock(): WakeLockControls {
  let held = false
  let sentinel: BrowserWakeLockSentinel | null = null

  const craftDisplay = () => (globalThis as unknown as CraftDisplayBridge).craft?.display
  const browserWakeLock = () =>
    typeof navigator !== 'undefined'
      ? (navigator as unknown as { wakeLock?: { request?: (type: 'screen') => Promise<BrowserWakeLockSentinel> } }).wakeLock
      : undefined

  async function request(): Promise<boolean> {
    const native = craftDisplay()
    if (native?.keepAwake) {
      try {
        const ok = await native.keepAwake(true)
        held = ok !== false
        return held
      }
      catch {
        held = false
        return false
      }
    }

    const wl = browserWakeLock()
    if (wl?.request) {
      try {
        if (sentinel && !sentinel.released) return true
        sentinel = await wl.request('screen')
        held = true
        sentinel.addEventListener?.('release', () => { held = false })
        return true
      }
      catch {
        held = false
        return false
      }
    }
    return false
  }

  async function release(): Promise<void> {
    const native = craftDisplay()
    if (native?.keepAwake) {
      try { await native.keepAwake(false) }
      catch { /* ignore */ }
      held = false
      return
    }

    if (sentinel && !sentinel.released) {
      try { await sentinel.release() }
      catch { /* ignore */ }
    }
    sentinel = null
    held = false
  }

  return {
    get supported(): boolean {
      return !!(craftDisplay()?.keepAwake || browserWakeLock()?.request)
    },
    get active(): boolean {
      return held
    },
    request,
    release,
  }
}
