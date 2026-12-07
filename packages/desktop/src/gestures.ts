/**
 * Native Trackpad Gestures (`craft.gestures`).
 *
 * Subscribes to AppKit two-finger horizontal swipe events and includes a
 * debounced Safari/Finder-style Back/Forward accumulator that ignores momentum
 * tails and fires at most once per gesture.
 */
import { hasBridge } from './_bridge'

export interface TrackpadSwipeEvent {
  axis?: 'horizontal' | 'vertical'
  phase?: 'began' | 'changed' | 'ended' | 'cancelled' | 'mayBegin' | ''
  deltaX?: number
  deltaY?: number
  velocityX?: number
  momentum?: boolean
}

export interface SwipeNavigatorOptions {
  /** Accumulated horizontal delta before triggering. Default: 110. */
  threshold?: number
  /** Cooldown in milliseconds between triggers. Default: 450. */
  cooldownMs?: number
  /** Clock override for deterministic testing. */
  now?: () => number
}

export interface HistorySwipeOptions extends SwipeNavigatorOptions {
  /** Return true to suppress navigation (e.g. while a modal is open). */
  shouldIgnore?: () => boolean
  /** Custom handler; defaults to `history.back()` / `history.forward()`. */
  onNavigate?: (direction: 'back' | 'forward') => void
}

interface CraftGesturesBridge {
  onSwipe?: (callback: (event: TrackpadSwipeEvent) => void) => (() => void) | void
}

function bridge(): CraftGesturesBridge | null {
  if (!hasBridge('gestures')) return null
  return (window.craft as unknown as { gestures: CraftGesturesBridge }).gestures
}

export function createSwipeNavigator(
  onNavigate: (direction: 'back' | 'forward') => void,
  options?: SwipeNavigatorOptions,
): (event: TrackpadSwipeEvent) => 'back' | 'forward' | null {
  const threshold = options?.threshold ?? 110
  const cooldownMs = options?.cooldownMs ?? 450
  const now = options?.now ?? (() => Date.now())
  let accumX = 0
  let triggered = false
  let lastFiredAt = 0

  return (event: TrackpadSwipeEvent) => {
    if (event.axis && event.axis !== 'horizontal') return null
    if (event.momentum) return null
    const phase = event.phase || ''
    if (phase === 'began' || phase === 'mayBegin' || phase === 'cancelled' || phase === 'ended') {
      accumX = 0
      triggered = false
      return null
    }
    if (triggered) return null
    const dx = typeof event.deltaX === 'number' && Number.isFinite(event.deltaX) ? event.deltaX : 0
    accumX += dx
    if (Math.abs(accumX) < threshold) return null
    const ts = now()
    if (ts - lastFiredAt < cooldownMs) return null
    triggered = true
    lastFiredAt = ts
    const direction: 'back' | 'forward' = accumX > 0 ? 'back' : 'forward'
    onNavigate(direction)
    return direction
  }
}

export interface GesturesAPI {
  readonly available: boolean
  onSwipe: (callback: (event: TrackpadSwipeEvent) => void) => () => void
  createSwipeNavigator: typeof createSwipeNavigator
  installHistorySwipe: (options?: HistorySwipeOptions) => () => void
}

export const gestures: GesturesAPI = {
  get available(): boolean {
    return typeof bridge()?.onSwipe === 'function'
  },
  onSwipe(callback): () => void {
    const subscribe = bridge()?.onSwipe
    if (typeof subscribe !== 'function') return () => {}
    try {
      const off = subscribe(callback)
      return typeof off === 'function' ? off : () => {}
    }
    catch {
      return () => {}
    }
  },
  createSwipeNavigator,
  installHistorySwipe(options?: HistorySwipeOptions): () => void {
    const handler = createSwipeNavigator((direction) => {
      if (options?.shouldIgnore?.()) return
      if (options?.onNavigate) {
        options.onNavigate(direction)
        return
      }
      if (typeof history !== 'undefined') {
        if (direction === 'back') history.back()
        else history.forward()
      }
    }, options)
    return gestures.onSwipe(handler)
  },
}
