/**
 * System Notifications
 *
 * Send banner notifications and update the dock badge. When running
 * inside a Craft native window, uses UNUserNotificationCenter (macOS)
 * / D-Bus org.freedesktop.Notifications (Linux) / Toast (Windows).
 * In a browser, falls back to the standard `Notification` web API.
 *
 * **NOT** the same as `alerts.ts` — that module displays in-app toasts
 * (DOM overlays). This module dispatches to the OS notification center,
 * which persists in Notification Center / Action Center / etc.
 */
import { hasBridge, onCraftEvent } from './_bridge'
import { focus } from './focus'

export interface NotificationAttachment {
  /** Stable id within the notification. Optional — UNNotificationAttachment auto-generates one when omitted. */
  id?: string
  /** Local file URL or absolute path. UNNotificationAttachment requires a file URL. */
  url: string
  /**
   * MIME-ish hint. UNNotificationAttachment infers from the file
   * extension when absent; pass when the extension is missing or
   * ambiguous.
   */
  type?: 'image' | 'audio' | 'video' | string
}

export interface NotificationAction {
  /** Stable id sent back via `onActionClicked`. */
  id: string
  /** Visible label on the action button. */
  title: string
  /**
   * UNNotificationActionOptions — `'destructive'` shows the action in
   * red (delete-style), `'foreground'` brings the app to the foreground
   * after handling. Default is the standard non-destructive background
   * action.
   */
  style?: 'default' | 'destructive' | 'foreground'
  /** When present, hide the action behind FaceID / Touch ID before firing. */
  authenticationRequired?: boolean
}

export interface NotificationOptions {
  /** Required title shown in bold at the top. */
  title: string
  /** Body text — may wrap. */
  body?: string
  /** Subtitle (macOS only — second line above body). */
  subtitle?: string
  /** Stable identifier so callers can `cancel(id)` later. */
  id?: string
  /** ISO timestamp / Date / epoch ms. Defaults to "now". */
  triggerAt?: string | number | Date
  /** Sound to play. `'default'` plays the system sound. */
  sound?: 'default' | 'silent' | string
  /** Icon URL (web fallback only — native uses the app icon). */
  icon?: string
  /** Number badge to display on the app icon. */
  badge?: number
  /** Custom data passed back to your `onClick` handler. */
  data?: unknown
  /**
   * App route to open when the user clicks the notification banner (e.g.
   * `'/app/junk'`). Forwarded natively in Craft's `userInfo` and remembered
   * client-side so `notifications.onClick` delivers `event.route`.
   */
  route?: string
  /**
   * Image / audio / video attachments shown alongside the notification
   * (UNNotificationAttachment on macOS, image-payload on Linux/Windows
   * where supported). Each entry needs a file URL or absolute path that
   * the OS can read.
   */
  attachments?: NotificationAttachment[]
  /**
   * Custom buttons added to the notification. macOS lets you ship up to
   * four; users see "More" if more are present. The `id` you set here
   * comes back via `onActionClicked` when the user taps the action.
   */
  actions?: NotificationAction[]
  /**
   * Inline reply text-field (macOS only). When set, the notification
   * shows a reply field; the user's text comes back via `onReply`.
   */
  reply?: {
    /** Placeholder text inside the reply box. */
    placeholder?: string
    /** Submit button label. Defaults to the system's "Send". */
    sendButtonTitle?: string
  }
  /**
   * Category identifier — pre-registered via UNUserNotificationCenter
   * before sending. When present, the notification reuses the actions
   * registered against that category instead of repeating them inline.
   */
  categoryId?: string
  /**
   * Replace any earlier notifications with the same thread id (groups
   * them in macOS's notification center; behaves as a "bucket" elsewhere).
   */
  threadId?: string
}

export interface NotificationActionEvent {
  /** Notification id (`options.id`). */
  notificationId?: string
  /** Action id (matches `NotificationAction.id`). */
  actionId: string
  /** When `actionId` is the system-supplied "default" tap action. */
  isDefault?: boolean
  /** Deep-link route originally passed on `show()` / `schedule()`, if any. */
  route?: string
  /** Custom data originally passed on `show()` / `schedule()`, if any. */
  data?: unknown
}

export interface NotificationReplyEvent {
  notificationId?: string
  /** Text the user typed into the inline reply field. */
  text: string
}

export interface NotificationCategory {
  /** Stable id referenced via `NotificationOptions.categoryId`. */
  id: string
  /** Default actions attached to every notification of this category. */
  actions: NotificationAction[]
}

export interface NotificationClickEvent {
  notificationId: string
  id: string
  /** Deep-link route originally passed on `show()` / `schedule()`, if any. */
  route?: string
  /** Custom data originally passed on `show()` / `schedule()`, if any. */
  data?: unknown
}

export type NotificationPermissionStatus = 'granted' | 'denied' | 'provisional' | 'default' | 'unknown'

export interface NotifyIfAwayOptions extends NotificationOptions {
  /** Duration of the finished task in milliseconds (used with `minElapsedMs`). */
  elapsedMs?: number
  /** Skip notification for quick tasks shorter than this threshold. Default: `4000`. */
  minElapsedMs?: number
  /** Skip when macOS Focus / Do Not Disturb is active. Default: `true`. */
  respectFocusMode?: boolean
  /** Send even if the window currently has focus. Default: `false`. */
  force?: boolean
}

export interface SystemNotifications {
  /** Show a notification immediately. */
  show: (options: NotificationOptions) => Promise<void>
  /**
   * Show a notification only when the user isn't actively looking at the window
   * (hidden or unfocused), respecting `minElapsedMs` and macOS Focus / DND.
   * Returns `true` if a notification was sent, `false` if suppressed.
   */
  notifyIfAway: (options: NotifyIfAwayOptions) => Promise<boolean>
  /** Schedule a future notification. Use `triggerAt` to set the time. */
  schedule: (options: NotificationOptions) => Promise<void>
  /** Cancel a scheduled or visible notification by id. */
  cancel: (id: string) => Promise<void>
  /** Cancel everything we've scheduled or shown. */
  cancelAll: () => Promise<void>
  /** Set the dock/taskbar badge count. */
  setBadge: (n: number) => Promise<void>
  /** Clear the dock/taskbar badge. */
  clearBadge: () => Promise<void>
  /**
   * Ask the user for notification permission.
   * Returns `true` if granted (or already granted).
   */
  requestPermission: () => Promise<boolean>
  /** Read the current OS notification permission status without prompting. */
  getPermissionStatus: () => Promise<NotificationPermissionStatus>
  /**
   * Pre-register a category — same shape as `actions` on a single
   * notification, but reusable across many. Apps generally do this once
   * at boot so the notification center has the actions ready before any
   * notification fires.
   */
  registerCategories: (categories: NotificationCategory[]) => Promise<void>
  /**
   * Subscribe to user taps on actions (including the default tap on the
   * notification body — `event.isDefault === true` for that case).
   */
  onActionClicked: (cb: (event: NotificationActionEvent) => void) => () => void
  /**
   * Subscribe to clicks on a notification banner (`craft:notification:click`).
   */
  onClick: (cb: (event: NotificationClickEvent) => void) => () => void
  /**
   * Subscribe to Craft desktop notification button/dismiss events (`craft:notification:action`).
   */
  onAction: (cb: (event: NotificationActionEvent) => void) => () => void
  /**
   * Subscribe to inline-reply submissions. Only fires for notifications
   * that opted into `reply`.
   */
  onReply: (cb: (event: NotificationReplyEvent) => void) => () => void
}

const ROUTE_STORAGE_KEY = 'stx:notification-routes'
const MAX_STORED_ROUTES = 64
const memoryRoutes = new Map<string, string>()
let pendingPermission: Promise<boolean> | null = null

function rememberNotificationRoute(id: string, route?: string): void {
  if (!id || !route) return
  memoryRoutes.set(id, route)
  while (memoryRoutes.size > MAX_STORED_ROUTES) {
    const firstKey = memoryRoutes.keys().next().value
    if (firstKey === undefined) break
    memoryRoutes.delete(firstKey)
  }
  try {
    if (typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(ROUTE_STORAGE_KEY)
    const entries: Array<[string, string]> = raw ? JSON.parse(raw) : []
    const filtered = Array.isArray(entries) ? entries.filter(([k]) => k !== id) : []
    filtered.push([id, route])
    const trimmed = filtered.slice(-MAX_STORED_ROUTES)
    localStorage.setItem(ROUTE_STORAGE_KEY, JSON.stringify(trimmed))
  }
  catch { /* storage unavailable */ }
}

function lookupNotificationRoute(id: string): string | undefined {
  if (memoryRoutes.has(id)) return memoryRoutes.get(id)
  try {
    if (typeof localStorage === 'undefined') return undefined
    const raw = localStorage.getItem(ROUTE_STORAGE_KEY)
    if (!raw) return undefined
    const entries: unknown = JSON.parse(raw)
    if (!Array.isArray(entries)) return undefined
    for (let i = entries.length - 1; i >= 0; i--) {
      const pair = entries[i]
      if (Array.isArray(pair) && pair[0] === id && typeof pair[1] === 'string') {
        memoryRoutes.set(id, pair[1])
        return pair[1]
      }
    }
  }
  catch { /* storage unavailable */ }
  return undefined
}

function normalizeNotificationOptions(options: NotificationOptions): NotificationOptions {
  if (!options.route) return options
  const id = options.id || `stx-n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  rememberNotificationRoute(id, options.route)
  return id === options.id ? options : { ...options, id }
}

export const notifications: SystemNotifications = {
  async show(options: NotificationOptions): Promise<void> {
    if (!options.title) throw new Error('notification title is required')
    const normalized = normalizeNotificationOptions(options)
    if (hasBridge('notifications')) {
      await window.craft!.notifications.show(normalized)
      return
    }
    // Web fallback: standard Notification API.
    if (typeof window !== 'undefined' && 'Notification' in window) {
      const N = (window as any).Notification
      if (N.permission === 'granted') {
        new N(normalized.title, { body: normalized.body, icon: normalized.icon })
      }
      else if (N.permission === 'default') {
        const granted = (await N.requestPermission()) === 'granted'
        if (granted) new N(normalized.title, { body: normalized.body, icon: normalized.icon })
      }
    }
  },

  async notifyIfAway(options: NotifyIfAwayOptions): Promise<boolean> {
    if (!options.force && typeof document !== 'undefined') {
      const visible = !document.hidden
      const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : false
      if (visible && focused) return false
    }
    const minElapsed = typeof options.minElapsedMs === 'number' ? options.minElapsedMs : 4000
    if (typeof options.elapsedMs === 'number' && options.elapsedMs < minElapsed) {
      return false
    }
    if (options.respectFocusMode !== false) {
      try {
        const status = await focus.getStatus()
        if (status?.isFocused === true) return false
      }
      catch { /* focus bridge optional */ }
    }
    await this.show(options)
    return true
  },

  async schedule(options: NotificationOptions): Promise<void> {
    const normalized = normalizeNotificationOptions(options)
    if (hasBridge('notifications')) {
      // The native side accepts a flat object. Normalize trigger to ISO so
      // the parser on the Zig side doesn't have to deal with Date objects.
      const o = { ...normalized }
      if (o.triggerAt instanceof Date) o.triggerAt = o.triggerAt.toISOString()
      await window.craft!.notifications.schedule(o)
      return
    }
    // Web has no scheduling primitive — fall back to setTimeout.
    const fireAt = toEpochMs(normalized.triggerAt)
    const delay = Math.max(0, fireAt - Date.now())
    setTimeout(() => { this.show(normalized).catch(() => {}) }, delay)
  },

  async cancel(id: string): Promise<void> {
    if (hasBridge('notifications')) {
      await window.craft!.notifications.cancel(id)
    }
    // Web has no per-id cancellation; nothing to do.
  },

  async cancelAll(): Promise<void> {
    if (hasBridge('notifications')) {
      await window.craft!.notifications.cancelAll()
    }
  },

  async setBadge(n: number): Promise<void> {
    // Negative counts cause native-side display glitches (Apple
    // documents non-negative). Clamp at the JS boundary so apps don't
    // have to remember the constraint, and round so a fractional value
    // (e.g. from a divide) doesn't render as "5.5".
    const safe = Math.max(0, Math.round(Number.isFinite(n) ? n : 0))
    if (hasBridge('notifications')) {
      await window.craft!.notifications.setBadge(safe)
      return
    }
    // Some browsers expose navigator.setAppBadge (PWA Badging API).
    if (typeof navigator !== 'undefined' && (navigator as any).setAppBadge) {
      try { await (navigator as any).setAppBadge(safe) } catch { /* ignore */ }
    }
  },

  async clearBadge(): Promise<void> {
    if (hasBridge('notifications')) {
      await window.craft!.notifications.clearBadge()
      return
    }
    if (typeof navigator !== 'undefined' && (navigator as any).clearAppBadge) {
      try { await (navigator as any).clearAppBadge() } catch { /* ignore */ }
    }
  },

  requestPermission(): Promise<boolean> {
    if (pendingPermission) return pendingPermission
    let run: Promise<boolean> | null = null
    run = (async (): Promise<boolean> => {
      try {
        if (hasBridge('notifications')) {
          return await window.craft!.notifications.requestPermission()
        }
        if (typeof window !== 'undefined' && 'Notification' in window) {
          const N = (window as any).Notification
          if (N.permission === 'granted') return true
          if (N.permission === 'denied') return false
          const result = await N.requestPermission()
          return result === 'granted'
        }
        return false
      }
      finally {
        if (pendingPermission === run) pendingPermission = null
      }
    })()
    pendingPermission = run
    return run
  },

  async getPermissionStatus(): Promise<NotificationPermissionStatus> {
    if (hasBridge('notifications')) {
      const fn = (window.craft!.notifications as unknown as { getPermissionStatus?: () => Promise<string> }).getPermissionStatus
      if (typeof fn === 'function') {
        try {
          const raw = String(await fn()).trim().toLowerCase()
          if (raw === 'granted' || raw === 'authorized') return 'granted'
          if (raw === 'denied') return 'denied'
          if (raw === 'provisional') return 'provisional'
          if (raw === 'notdetermined' || raw === 'prompt' || raw === 'default') return 'default'
        }
        catch {}
      }
    }
    if (typeof window !== 'undefined' && 'Notification' in window) {
      const p = String((window as any).Notification?.permission || '').toLowerCase()
      if (p === 'granted' || p === 'denied' || p === 'default') return p
    }
    return 'unknown'
  },

  async registerCategories(categories) {
    if (!Array.isArray(categories) || categories.length === 0) return
    if (hasBridge('notifications')) {
      const fn = window.craft!.notifications.registerCategories
      if (typeof fn === 'function') await fn(categories)
    }
    // No web fallback — the standard Notification API has no equivalent.
  },

  onActionClicked(cb) { return onCraftEvent<NotificationActionEvent>('craft:notification:actionClicked', cb) },
  onClick(cb) {
    return onCraftEvent<{ notificationId?: string, id?: string, route?: string, data?: unknown }>('craft:notification:click', (detail) => {
      const id = detail?.notificationId || detail?.id
      if (typeof id !== 'string' || !id) return
      const route = typeof detail?.route === 'string' && detail.route ? detail.route : lookupNotificationRoute(id)
      const event: NotificationClickEvent = { notificationId: id, id }
      if (route) event.route = route
      if (detail && 'data' in detail && detail.data !== undefined) event.data = detail.data
      cb(event)
    })
  },
  onAction(cb) {
    return onCraftEvent<{ notificationId?: string, id?: string, actionId?: string, route?: string, data?: unknown }>('craft:notification:action', (detail) => {
      const id = detail?.notificationId || detail?.id
      const actionId = detail?.actionId
      if (typeof actionId !== 'string' || !actionId) return
      const route = typeof detail?.route === 'string' && detail.route
        ? detail.route
        : (typeof id === 'string' && id ? lookupNotificationRoute(id) : undefined)
      const event: NotificationActionEvent = {
        notificationId: id,
        actionId,
        ...(route ? { route } : {}),
        ...(detail && 'data' in detail && detail.data !== undefined ? { data: detail.data } : {}),
      }
      cb(event)
    })
  },
  onReply(cb) { return onCraftEvent<NotificationReplyEvent>('craft:notification:reply', cb) },
}

function toEpochMs(t: string | number | Date | undefined): number {
  if (t == null) return Date.now()
  if (t instanceof Date) return t.getTime()
  if (typeof t === 'number') return t
  const parsed = Date.parse(t)
  return Number.isNaN(parsed) ? Date.now() : parsed
}
