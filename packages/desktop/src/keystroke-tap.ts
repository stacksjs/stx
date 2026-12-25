/**
 * Global Keystroke Tap (opt-in passive macOS direct-download CGEventTap)
 *
 * Wraps Craft's native `window.craft.keystrokeTap` bridge and `craft:keystroke`
 * event stream for low-latency inline text expansion in direct-download macOS
 * builds. Unavailable in App Sandbox builds and on non-macOS hosts.
 *
 * Security and privacy guarantees (enforced natively by Craft):
 *   - Opt-in only: never starts automatically; requires an explicit `start()`.
 *   - Direct-download only: refuses when `APP_SANDBOX_CONTAINER_ID` is set.
 *   - Passive listener: uses `kCGEventTapOptionListenOnly` and never alters input.
 *   - Secure Event Input redaction: while macOS Secure Event Input is active,
 *     emits only `{ key: '', synthetic: false, secureInput: true, timestamp }`.
 *   - Strictly in-memory, zero logging: keystrokes are never logged or persisted.
 */
import { hasBridge, onCraftEvent } from './_bridge'

export interface KeystrokeModifiers {
  cmd?: boolean
  ctrl?: boolean
  alt?: boolean
  shift?: boolean
}

export interface KeystrokeEvent {
  /** Single printable character, special key name (`Backspace`, `Enter`, `Tab`, `Escape`, `Arrow*`), or `''` during Secure Event Input. */
  key: string
  /** macOS virtual key code (`CGKeyCode`), omitted while Secure Event Input is active. */
  keyCode?: number
  /** Active modifier keys, omitted while Secure Event Input is active. */
  modifiers?: KeystrokeModifiers
  /** True when the event was synthetically injected rather than typed on hardware HID input. */
  synthetic?: boolean
  /** True when macOS Carbon Secure Event Input is active; typed text is strictly omitted. */
  secureInput?: boolean
  /** Epoch milliseconds when the native callback observed the keystroke. */
  timestamp?: number
}

/** Alias matching Craft's SDK and Scout consumer type name. */
export type NativeKeystrokeEvent = KeystrokeEvent

export interface KeystrokeTapStartResult {
  ok: boolean
  active?: boolean
  reason?: string
}

export interface KeystrokeTapStatus {
  active: boolean
  available?: boolean
  sandboxed?: boolean
  accessibilityGranted?: boolean
  inputMonitoringGranted?: boolean
  secureInput?: boolean
}

export interface KeystrokeTap {
  /** True when `window.craft.keystrokeTap` is exposed by the current host runtime. */
  isAvailable: () => boolean
  /** Start the passive macOS `CGEventTap` listener (opt-in, direct-download only). */
  start: () => Promise<KeystrokeTapStartResult>
  /** Stop the active `CGEventTap` listener and release CoreFoundation resources. */
  stop: () => Promise<void>
  /** Query tap activity, sandbox state, permission preflights, and Secure Event Input state. */
  status: () => Promise<KeystrokeTapStatus>
  /** Subscribe to volatile in-memory `craft:keystroke` events. Returns an unsubscribe function. */
  onKeystroke: (cb: (event: KeystrokeEvent) => void) => () => void
}

interface KeystrokeTapBridge {
  start: () => Promise<KeystrokeTapStartResult>
  stop: () => Promise<void>
  status: () => Promise<KeystrokeTapStatus>
}

const UNAVAILABLE_REASON = 'Global keystroke tap is unavailable outside Craft macOS direct-download builds.'

const UNAVAILABLE_STATUS: KeystrokeTapStatus = {
  active: false,
  available: false,
  sandboxed: false,
  accessibilityGranted: false,
  inputMonitoringGranted: false,
  secureInput: false,
}

/** Only called behind `hasBridge('keystrokeTap')`. */
function keystrokeTapBridge(): KeystrokeTapBridge {
  return (window.craft as Record<string, unknown>).keystrokeTap as KeystrokeTapBridge
}

export const keystrokeTap: KeystrokeTap = {
  isAvailable() {
    return hasBridge('keystrokeTap')
  },
  async start() {
    if (!hasBridge('keystrokeTap')) {
      return { ok: false, active: false, reason: UNAVAILABLE_REASON }
    }
    const result = await keystrokeTapBridge().start()
    if (result && typeof result === 'object') {
      return result
    }
    return { ok: false, active: false, reason: UNAVAILABLE_REASON }
  },
  async stop() {
    if (!hasBridge('keystrokeTap')) return
    await keystrokeTapBridge().stop()
  },
  async status() {
    if (!hasBridge('keystrokeTap')) {
      return { ...UNAVAILABLE_STATUS }
    }
    const result = await keystrokeTapBridge().status()
    if (result && typeof result === 'object') {
      return result
    }
    return { ...UNAVAILABLE_STATUS }
  },
  onKeystroke(cb) {
    return onCraftEvent('craft:keystroke', cb)
  },
}
