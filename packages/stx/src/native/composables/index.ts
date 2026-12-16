import type { NativeBonjourServiceInfo, NativeCraft, NativeDisplayInfo, NativeRemoteButton } from '../runtime/craft'

function getCraft(): NativeCraft | undefined {
  return (globalThis as unknown as { craft?: NativeCraft }).craft
}

export interface PlatformInfo {
  platform: 'ios' | 'android' | 'macos' | 'tvos' | 'web'
  isWeb: boolean
  isMac: boolean
  isIOS: boolean
  isTV: boolean
  isAndroid: boolean
  isNative: boolean
}

/** Detect the current host platform cleanly across Web, macOS AppKit, iOS, Android, and Apple TV tvOS. */
export function usePlatform(): PlatformInfo {
  const craft = getCraft()
  const raw = craft?.platform
  const platform: PlatformInfo['platform'] = raw === 'tvos'
    ? 'tvos'
    : raw === 'macos'
      ? 'macos'
      : raw === 'ios'
        ? 'ios'
        : raw === 'android'
          ? 'android'
          : 'web'
  return {
    platform,
    isWeb: platform === 'web',
    isMac: platform === 'macos',
    isIOS: platform === 'ios',
    isTV: platform === 'tvos',
    isAndroid: platform === 'android',
    isNative: platform !== 'web',
  }
}

export interface RemoteHandlers {
  onSelect?: () => void
  onMenu?: () => void
  onPlayPause?: () => void
  onDirection?: (direction: 'up' | 'down' | 'left' | 'right') => void
  onButton?: (button: NativeRemoteButton, phase: 'began' | 'ended' | 'longPress') => void
}

/** Subscribe to Apple TV Siri Remote presses natively (with keyboard arrow/Enter/Escape/Space fallback on Web). */
export function useRemote(handlers: RemoteHandlers): () => void {
  const craft = getCraft()
  if (craft?.tv?.onRemotePress) {
    return craft.tv.onRemotePress((event) => {
      handlers.onButton?.(event.button, event.phase)
      if (event.phase !== 'began') return
      if (event.button === 'select') handlers.onSelect?.()
      else if (event.button === 'menu') handlers.onMenu?.()
      else if (event.button === 'playPause') handlers.onPlayPause?.()
      else if (event.button === 'up' || event.button === 'down' || event.button === 'left' || event.button === 'right')
        handlers.onDirection?.(event.button)
    })
  }

  if (typeof globalThis.addEventListener === 'function') {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') handlers.onSelect?.()
      else if (event.key === 'Escape') handlers.onMenu?.()
      else if (event.key === ' ') handlers.onPlayPause?.()
      else if (event.key === 'ArrowUp') handlers.onDirection?.('up')
      else if (event.key === 'ArrowDown') handlers.onDirection?.('down')
      else if (event.key === 'ArrowLeft') handlers.onDirection?.('left')
      else if (event.key === 'ArrowRight') handlers.onDirection?.('right')
    }
    globalThis.addEventListener('keydown', onKeyDown as EventListener)
    return () => globalThis.removeEventListener('keydown', onKeyDown as EventListener)
  }

  return () => {}
}

/** Prevent display sleep on Apple TV (`isIdleTimerDisabled`), macOS (`IOPMAssertion`), or Web (`navigator.wakeLock`). */
export function useKeepAwake(enabled = true, reason = 'Wallboard display active'): () => void {
  const craft = getCraft()
  let wakeLock: { release?: () => Promise<void> } | null = null

  if (craft?.tv?.setKeepAwake) {
    void craft.tv.setKeepAwake(enabled)
    return () => { void craft.tv?.setKeepAwake(false) }
  }
  if (craft?.power?.setKeepAwake) {
    void craft.power.setKeepAwake(enabled, reason)
    return () => { void craft.power?.setKeepAwake(false) }
  }
  if (enabled && typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
    const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } }
    void nav.wakeLock?.request('screen').then((lock) => { wakeLock = lock }).catch(() => {})
    return () => { void wakeLock?.release?.().catch(() => {}) }
  }
  return () => {}
}

export interface LiveStreamOptions<T> {
  onMessage: (eventName: string, data: T) => void
  onStatusChange?: (status: 'connected' | 'reconnecting' | 'polling' | 'offline') => void
  pollUrl?: string
  pollIntervalMs?: number
  headers?: Record<string, string>
}

/**
 * Unified SSE (`EventSource`) + automatic exponential-backoff reconnect + polling fallback
 * working identically on Web, macOS AppKit, iOS UIKit, and Apple TV tvOS.
 */
export function useLiveStream<T = unknown>(url: string, options: LiveStreamOptions<T>): { close: () => void; reconnect: () => void } {
  let closed = false
  let source: EventSource | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let attempt = 0

  const stopPoll = () => {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  const startPoll = () => {
    if (!options.pollUrl || pollTimer || closed) return
    options.onStatusChange?.('polling')
    const interval = Math.max(5000, options.pollIntervalMs ?? 15000)
    pollTimer = setInterval(async () => {
      if (closed) return
      try {
        const res = await fetch(options.pollUrl!, { cache: 'no-store', headers: options.headers })
        if (res.ok) {
          const payload = await res.json() as T
          options.onMessage('poll', payload)
        }
      }
      catch {
        options.onStatusChange?.('offline')
      }
    }, interval)
  }

  const connect = () => {
    if (closed) return
    if (typeof EventSource === 'undefined') {
      startPoll()
      return
    }
    try {
      source?.close()
      source = new EventSource(url)
      source.onopen = () => {
        attempt = 0
        stopPoll()
        options.onStatusChange?.('connected')
      }
      source.onmessage = (event) => {
        try {
          options.onMessage('message', JSON.parse(event.data) as T)
        }
        catch {
          options.onMessage('message', event.data as unknown as T)
        }
      }
      for (const named of ['tile.updated', 'board.updated', 'theme.changed', 'tile.error']) {
        source.addEventListener(named, (event: Event) => {
          const raw = (event as MessageEvent).data
          try { options.onMessage(named, JSON.parse(raw) as T) }
          catch { options.onMessage(named, raw as unknown as T) }
        })
      }
      source.onerror = () => {
        source?.close()
        source = null
        if (closed) return
        attempt++
        options.onStatusChange?.('reconnecting')
        startPoll()
        const delay = Math.min(30000, 1000 * Math.pow(1.6, attempt))
        retryTimer = setTimeout(connect, delay)
      }
    }
    catch {
      startPoll()
    }
  }

  connect()

  return {
    close: () => {
      closed = true
      source?.close()
      source = null
      if (retryTimer) clearTimeout(retryTimer)
      stopPoll()
    },
    reconnect: () => {
      if (closed) return
      attempt = 0
      if (retryTimer) clearTimeout(retryTimer)
      connect()
    },
  }
}

/** Browse LAN mDNS/Bonjour services (tvOS / macOS). */
export function useBonjour(
  serviceType: string,
  onChange: (services: NativeBonjourServiceInfo[]) => void,
): () => void {
  const craft = getCraft()
  if (!craft?.bonjour?.browse) return () => {}
  return craft.bonjour.browse(serviceType, onChange)
}

/** Query connected macOS displays for multi-display wallboard mode. */
export async function useDisplays(): Promise<NativeDisplayInfo[]> {
  const craft = getCraft()
  if (!craft?.window?.screens) return []
  return craft.window.screens()
}
