/**
 * Controlling the window from inside it.
 *
 * `window-events.ts` is the other half of this — what the window tells the
 * page. This is what the page tells the window: close it, move it, pin its
 * appearance, or open a second one.
 *
 * Craft routes every one of these to *the window the call came from*, read off
 * the `WKScriptMessage` rather than asserted by the page, so a Settings window
 * closing itself closes itself and not the window behind it. That is what
 * makes `open` safe to hand to an app: the second window is a real window with
 * its own controls, not a page that has to be careful.
 *
 * Everything degrades in a browser, where the same page usually also renders:
 * the window controls resolve to no-ops, and `open` falls back to
 * `window.open`, which is the honest equivalent of a second window there.
 */
import { hasBridge } from './_bridge'

/** Which appearance the *window* resolves its native chrome against. */
export type WindowAppearance = 'light' | 'dark' | 'system'

/**
 * A second window, described the way Craft's CLI describes the first.
 *
 * `name` is the one that matters. It is the window's identity: opening the
 * same name twice brings the first window forward rather than stacking a
 * second one behind it, which is what Cmd+, does in every Mac app. Without it
 * an app has no way to say "the Settings window" — only "a window".
 */
export interface NativeWindowOptions {
  /** Stable identity, up to 64 bytes. Required. */
  name: string
  /** One of these two is required. */
  url?: string
  html?: string
  /** Window title. Defaults to `name`. */
  title?: string
  width?: number
  height?: number
  /** Screen position. Omitted, the window is centred. */
  x?: number
  y?: number
  /** A floor on the size a resize drag can reach. */
  minWidth?: number
  minHeight?: number
  resizable?: boolean
  closable?: boolean
  minimizable?: boolean
  alwaysOnTop?: boolean
  /** Full-size content view: the window buttons sit over the page. */
  titlebarHidden?: boolean
  /** Native sidebar material behind a leading strip of the web view. */
  webSidebarMaterial?: boolean
  /** How wide that strip is. */
  webSidebarWidth?: number
  /** Tint over that material, 0–1. */
  webSidebarMaterialOpacity?: number
  /** That material behind the whole web view instead. */
  webWindowMaterial?: boolean
  /**
   * Whether Craft draws its own sidebar toggle and history arrows beside the
   * window buttons. On by default for a window with a material behind it,
   * which otherwise has nothing up there at all; off for a page that draws its
   * own history row, so there is only one pair of arrows in the window.
   */
  chromeControls?: boolean
  /**
   * Whether the page's storage — `localStorage`, IndexedDB, cookies — survives
   * a quit and is shared with the app's other windows.
   *
   * Off by default, because the ephemeral store costs no disk I/O at startup.
   * A second window that keeps a preference must set it, or it writes where
   * the window that opened it cannot read — and both forget on quit.
   */
  persistentStorage?: boolean
  /** Web Inspector in this window. Off by default. */
  devTools?: boolean
  /**
   * Create the window off-screen so its WebView hydrates in the background and
   * opens immediately on a later `nativeWindow.open()` call.
   */
  hidden?: boolean
}

interface CraftWindowNamespace {
  open?: (options: NativeWindowOptions) => Promise<{ name?: string }>
  preload?: (options: NativeWindowOptions) => Promise<{ name?: string }>
  close?: () => Promise<void>
  show?: () => Promise<void>
  hide?: () => Promise<void>
  focus?: () => Promise<void>
  minimize?: () => Promise<void>
  maximize?: () => Promise<void>
  center?: () => Promise<void>
  startDrag?: () => Promise<void>
  setTitle?: (title: string) => Promise<void>
  setSize?: (width: number, height: number) => Promise<void>
  setAppearance?: (appearance: WindowAppearance) => Promise<void>
  setAlwaysOnTop?: (enabled: boolean) => Promise<void>
  isAlwaysOnTop?: () => Promise<boolean>
  setWebSidebarCollapsed?: (collapsed: boolean) => Promise<void>
}

function api(): CraftWindowNamespace | null {
  if (!hasBridge('window')) return null
  return (window.craft as unknown as { window: CraftWindowNamespace }).window
}

/**
 * Call a window action, and let a host that does not have it be a no-op.
 *
 * Optional chaining on every method rather than a version check: these arrive
 * one at a time across Craft releases, and an app that is only *mostly* able
 * to control its window should keep working rather than throw on load.
 */
function call(action: (ns: CraftWindowNamespace) => Promise<unknown> | undefined): Promise<void> {
  const ns = api()
  if (!ns) return Promise.resolve()
  try {
    return Promise.resolve(action(ns)).then(() => undefined, () => undefined)
  }
  catch {
    return Promise.resolve()
  }
}

export interface NativeWindow {
  /** True when this page is running inside a Craft window. */
  readonly available: boolean
  /**
   * Open a second window, or bring forward the one already open under this
   * name. Resolves with the name it settled on.
   *
   * Outside a Craft window this opens a browser window instead, keyed by the
   * same name so a second call reuses it — the same shape of promise, so call
   * sites do not branch.
   */
  open: (options: NativeWindowOptions) => Promise<{ name: string }>
  /**
   * Prewarm a secondary window's HTML, stylesheets, module bundles, and
   * (when supported by the Craft host) off-screen WebView so a later `open()`
   * renders immediately. Deduplicated by `options.name`.
   */
  preload: (options: NativeWindowOptions) => Promise<{ name: string, warmed: boolean }>
  /** Close the window this page is in. */
  close: () => Promise<void>
  /** Show the existing window, anchored to its status item for tray popovers. */
  show: () => Promise<void>
  /** Dismiss the window while retaining its page and background work. */
  hide: () => Promise<void>
  /** Bring the window this page is in to the front. */
  focus: () => Promise<void>
  minimize: () => Promise<void>
  /** Zoom, which is what a double-click on a titlebar does. */
  maximize: () => Promise<void>
  center: () => Promise<void>
  /**
   * Hand the current mouse press to AppKit and let it drag the window.
   *
   * The only way to move a window with a hidden titlebar: WebKit has never
   * implemented `-webkit-app-region: drag` and a WKWebView discards the
   * declaration, so a page that relies on it produces a window that cannot be
   * moved at all. Call this from a `mousedown` on whatever band is standing in
   * for the titlebar.
   */
  startDrag: () => Promise<void>
  setTitle: (title: string) => Promise<void>
  setSize: (width: number, height: number) => Promise<void>
  /**
   * Pin this window to light or dark, or hand it back to the system.
   *
   * Anything native around the page — a material backdrop, a vibrancy view,
   * the window buttons — resolves against the *window's* appearance, not the
   * page's. An app with its own light/dark control is the only thing that
   * knows which it picked, so it has to say, or the page and its window
   * disagree: a dark page washed over a light material, with light buttons.
   *
   * Per window. Two windows are told separately, because they can be told
   * separately.
   */
  setAppearance: (appearance: WindowAppearance) => Promise<void>
  /** Float this window above normal windows (or restore normal window level). */
  setAlwaysOnTop: (enabled: boolean) => Promise<void>
  /** True when this window is floating above normal windows. */
  isAlwaysOnTop: () => Promise<boolean>
  /** Tell Craft's native sidebar material whether the web sidebar is collapsed. */
  setWebSidebarCollapsed: (collapsed: boolean) => Promise<void>
  /**
   * Wire declarative drag/zoom regions (`[data-craft-drag-region]` /
   * `[data-craft-drag]`) for older Craft runtimes without built-in support.
   * Returns a cleanup function.
   */
  enableDragRegions: (options?: {
    selector?: string
    zoomSelector?: string
    ignoreSelector?: string
  }) => () => void
}

const preloadedWindows = new Map<string, Promise<{ name: string, warmed: boolean }>>()

function resolveWindowUrl(url: string | undefined): string | undefined {
  if (typeof url === 'string' && url.startsWith('/') && typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    try {
      return new URL(url, window.location.origin).toString()
    }
    catch { /* keep original */ }
  }
  return url
}

export const nativeWindow: NativeWindow = {
  get available(): boolean {
    return api() !== null
  },

  open(options: NativeWindowOptions): Promise<{ name: string }> {
    const resolvedUrl = resolveWindowUrl(options.url)
    const resolvedOptions = resolvedUrl !== options.url ? { ...options, url: resolvedUrl } : options

    // A Craft older than `window.open`, or one whose bridge rejects. A tab is
    // still better than the gesture doing nothing at all. Named rather than
    // inlined into `.catch()` because both paths below want it.
    const openInTabInstead = (): { name: string } => {
      if (typeof window !== 'undefined' && resolvedOptions.url)
        window.open(resolvedOptions.url, resolvedOptions.name)
      return { name: resolvedOptions.name }
    }

    const ns = api()
    if (!ns?.open)
      return Promise.resolve(openInTabInstead())

    return ns.open(resolvedOptions)
      .then(result => ({ name: result?.name || resolvedOptions.name }))
      .catch(openInTabInstead)
  },

  preload(options: NativeWindowOptions): Promise<{ name: string, warmed: boolean }> {
    const key = options.name
    const existing = preloadedWindows.get(key)
    if (existing)
      return existing

    const resolvedUrl = resolveWindowUrl(options.url)
    const resolvedOptions: NativeWindowOptions = {
      ...options,
      ...(resolvedUrl !== undefined ? { url: resolvedUrl } : {}),
      hidden: true,
    }

    const work = (async (): Promise<{ name: string, warmed: boolean }> => {
      let warmed = false
      const routeTarget = options.url || resolvedUrl
      const router = typeof window !== 'undefined'
        ? (window as unknown as { stxRouter?: { warmRoute?: (url: string) => Promise<unknown> } }).stxRouter
        : undefined

      if (routeTarget && typeof router?.warmRoute === 'function') {
        try {
          await router.warmRoute(routeTarget)
          warmed = true
        }
        catch {}
      }
      else if (resolvedUrl && typeof fetch === 'function') {
        try {
          await fetch(resolvedUrl, { credentials: 'same-origin' })
          warmed = true
        }
        catch {}
      }

      const ns = api()
      if (ns?.preload) {
        try {
          const result = await ns.preload(resolvedOptions)
          return { name: result?.name || key, warmed: true }
        }
        catch {}
      }
      return { name: key, warmed }
    })()

    preloadedWindows.set(key, work)
    work.then((result) => {
      if (!result.warmed && preloadedWindows.get(key) === work)
        preloadedWindows.delete(key)
    }, () => {
      if (preloadedWindows.get(key) === work)
        preloadedWindows.delete(key)
    })
    return work
  },

  close: () => call(ns => ns.close?.()),
  show: () => call(ns => ns.show?.()),
  hide: () => call(ns => ns.hide?.()),
  focus: () => call(ns => ns.focus?.()),
  minimize: () => call(ns => ns.minimize?.()),
  maximize: () => call(ns => ns.maximize?.()),
  center: () => call(ns => ns.center?.()),
  startDrag: () => call(ns => ns.startDrag?.()),
  setTitle: (title: string) => call(ns => ns.setTitle?.(title)),
  setSize: (width: number, height: number) => call(ns => ns.setSize?.(width, height)),
  setAppearance: (appearance: WindowAppearance) => call(ns => ns.setAppearance?.(appearance)),
  setAlwaysOnTop: (enabled: boolean) => call(ns => ns.setAlwaysOnTop?.(enabled)),
  async isAlwaysOnTop(): Promise<boolean> {
    const fn = api()?.isAlwaysOnTop
    if (typeof fn !== 'function') return false
    try { return Boolean(await fn()) }
    catch { return false }
  },
  setWebSidebarCollapsed: (collapsed: boolean) => call(ns => ns.setWebSidebarCollapsed?.(collapsed)),
  enableDragRegions(options = {}): () => void {
    if (typeof document === 'undefined') return () => {}
    const dragSel = options.selector ?? '[data-craft-drag-region], [data-craft-drag], [data-app-region="drag"]'
    const zoomSel = options.zoomSelector ?? dragSel
    const ignoreSel = options.ignoreSelector ?? 'a, button, summary, input, select, textarea, label, option, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="switch"], [contenteditable], [data-craft-no-drag], [data-app-region="no-drag"]'
    const isSurface = (target: EventTarget | null, sel: string): boolean => {
      if (!(target instanceof Element)) return false
      if (!target.closest(sel)) return false
      if (target.closest(ignoreSel)) return false
      return true
    }
    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0 || event.defaultPrevented || !isSurface(event.target, dragSel)) return
      void nativeWindow.startDrag()
    }
    const onDblClick = (event: MouseEvent): void => {
      if (event.defaultPrevented || !isSurface(event.target, zoomSel)) return
      if (event.target instanceof Element && event.target.closest('[data-craft-no-zoom]')) return
      void nativeWindow.maximize()
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('dblclick', onDblClick)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('dblclick', onDblClick)
    }
  },
}

export interface SettingsWindowOptions {
  /** Route or URL of the standalone Settings page. Defaults to `'/settings'`. */
  url?: string
  /** Optional pane id to select immediately (passed via `?pane=` and BroadcastChannel). */
  pane?: string
  /** Window name Craft keys on so repeated Cmd+, brings the window forward. Defaults to `'settings'`. */
  name?: string
  /** Window title. Defaults to `'Settings'`. */
  title?: string
  /** Matches `<SettingsWindow storageKey="...">` so an already-open window switches panes live. */
  storageKey?: string
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
}

function settingsWindowSpec(options: SettingsWindowOptions = {}): NativeWindowOptions {
  const origin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
    ? window.location.origin
    : 'http://127.0.0.1'
  const resolved = new URL(options.url ?? '/settings', origin)
  if (options.pane)
    resolved.searchParams.set('pane', options.pane)

  return {
    name: options.name ?? 'settings',
    title: options.title ?? 'Settings',
    url: resolved.toString(),
    width: options.width ?? 715,
    height: options.height ?? 640,
    minWidth: options.minWidth ?? 660,
    minHeight: options.minHeight ?? 460,
    titlebarHidden: true,
    webWindowMaterial: true,
    chromeControls: false,
    persistentStorage: true,
  }
}

/**
 * Open Settings as its own macOS System Settings window (or bring the existing
 * one forward). Uses Apple System Settings proportions (715x640, min 660x460),
 * hidden titlebar, vibrant window material, and shared persistent storage.
 *
 * When a `pane` is given and the window is already open, notifies it over
 * `BroadcastChannel('stx:settings-window:<storageKey>')` so `<SettingsWindow>`
 * switches straight to that pane without reloading.
 */
export function openSettingsWindow(options: SettingsWindowOptions = {}): Promise<{ name: string }> {
  return nativeWindow.open(settingsWindowSpec(options)).then((opened) => {
    if (options.pane && typeof BroadcastChannel === 'function') {
      try {
        const channel = new BroadcastChannel(`stx:settings-window:${options.storageKey || 'settings'}`)
        channel.postMessage({ pane: options.pane })
        channel.close()
      }
      catch {}
    }
    return opened
  })
}

/**
 * Prewarm the Settings window during splash or idle so `Cmd+,` opens
 * immediately without cold HTML/CSS/bundle fetch or WebView boot lag.
 */
export function preloadSettingsWindow(options: SettingsWindowOptions = {}): Promise<{ name: string, warmed: boolean }> {
  return nativeWindow.preload(settingsWindowSpec(options))
}

/** Reset cached window preload entries (for isolated unit tests). */
export function resetPreloadedWindowsForTests(): void {
  preloadedWindows.clear()
}
