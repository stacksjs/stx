/**
 * App Metadata + Process Controls
 *
 * Companion to `window.ts`. While that module is about the visible
 * window, this is about the *application* — bundle metadata, dock
 * badge, dock-icon bounce.
 *
 * Outside a Craft window, the metadata getters return best-effort
 * defaults (empty / "0.0.0") so call sites can render an About panel
 * without branching on environment.
 */
import { hasBridge, requireBridge } from './_bridge'

export interface AppInfo {
  /** Bundle name (e.g. "Photo Booth"). */
  name: string
  /** Whether native file access needs explicit user-granted directories. */
  sandboxed?: boolean
  /** CFBundleShortVersionString — the user-facing version. */
  version: string
  /** Bundle identifier (e.g. "com.example.app"). */
  bundleId?: string
  /** Absolute path to the .app bundle. */
  bundlePath?: string
  /** Path to the executable inside the bundle. */
  executablePath?: string
}

export interface AppNotifyOptions {
  title: string
  body?: string
  /** macOS UNNotificationSound name, or 'default'. */
  sound?: string
}

export interface AppAPI {
  /** True when running inside a Craft native window with `craft.app` available. */
  readonly available: boolean
  /** The actual macOS .app icon, encoded as a PNG data URL. */
  icon: (path: string) => Promise<string | null>
  /** Hide the dock icon (turn the app into a menubar-only / accessory app). */
  hideDockIcon: () => Promise<void>
  /** Restore the dock icon. */
  showDockIcon: () => Promise<void>
  /** Quit the application. */
  quit: () => Promise<void>
  /** Relaunch the application. Returns true when dispatched to Craft. */
  relaunch: () => Promise<boolean>
  /** Read bundle metadata. Resolves to defaults outside Craft. */
  getInfo: () => Promise<AppInfo>
  /** Post a system notification (alias for `notifications.show` with smaller surface). */
  notify: (options: AppNotifyOptions) => Promise<void>
  /** Set the dock-icon badge. Pass 0 to clear. */
  setBadge: (count: number) => Promise<void>
  /**
   * Bounce the dock icon to draw attention.
   * `'critical'` keeps bouncing until the user activates the app;
   * `'informational'` bounces once.
   */
  bounce: (type?: 'critical' | 'informational') => Promise<void>
}

const DEFAULT_INFO: AppInfo = { name: '', version: '0.0.0' }

export const app: AppAPI = {
  get available(): boolean {
    return hasBridge('app')
  },
  async icon(path) {
    if (!path.startsWith('/') || !path.endsWith('.app') || path.includes('\0')) throw new Error('Application icons require an absolute .app path.')
    const bridge = requireBridge<{ icon?: (path: string) => Promise<string | null> }>('app')
    if (!bridge.icon) throw new Error('This Craft runtime does not support native application icons.')
    return bridge.icon(path)
  },
  async hideDockIcon() { if (hasBridge('app')) await window.craft!.app.hideDockIcon() },
  async showDockIcon() { if (hasBridge('app')) await window.craft!.app.showDockIcon() },
  async quit() { if (hasBridge('app')) await window.craft!.app.quit() },
  async relaunch() {
    if (!hasBridge('app')) return false
    const fn = (window.craft!.app as unknown as { relaunch?: () => Promise<unknown> }).relaunch
    if (typeof fn !== 'function') return false
    await fn()
    return true
  },
  async getInfo() {
    if (!hasBridge('app')) return DEFAULT_INFO
    const r = await window.craft!.app.getInfo()
    return { ...DEFAULT_INFO, ...(r || {}) }
  },
  async notify(options) {
    if (!options.title) throw new Error('notify: title is required')
    if (hasBridge('app')) await window.craft!.app.notify(options)
  },
  async setBadge(count: number) {
    if (hasBridge('app')) await window.craft!.app.setBadge(count)
  },
  async bounce(type = 'informational') {
    if (hasBridge('app')) await window.craft!.app.bounce(type)
  },
}
