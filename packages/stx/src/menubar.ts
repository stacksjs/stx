/**
 * Menu Bar Apps
 *
 * A native macOS menu bar app is an stx template, a handful of JSON routes and
 * a tray menu. `createMenuBarApp` wires those three things to a Craft window so
 * an app is a single declarative call instead of a hand-rolled HTTP server.
 *
 * @example
 * ```typescript
 * import { createMenuBarApp } from '@stacksjs/stx/menubar'
 *
 * const app = createMenuBarApp({
 *   name: 'Barista',
 *   template: new URL('./app.stx', import.meta.url).pathname,
 *   preferences: { theme: 'dark' },
 *   context: prefs => ({ theme: prefs.get('theme') }),
 *   routes: {
 *     'POST /api/theme': async (request, prefs) => {
 *       const { theme } = await request.json()
 *       prefs.set('theme', theme)
 *       return prefs.getAll()
 *     },
 *   },
 *   menu: () => [{ label: 'Quit', action: 'quit' }],
 * })
 *
 * await app.start()
 * ```
 */
import type { Preferences, WindowInstance, WindowOptions } from '@stacksjs/desktop'
import { randomUUID } from 'node:crypto'
import { createPreferences, createWindow, setAutoLaunch } from '@stacksjs/desktop'
import { renderTemplate, renderTemplateString } from './render'

/**
 * What a route may hand back: a `Response` to take over the reply entirely,
 * `undefined` for a `204`, or any JSON-serializable value to send as JSON.
 * Typed as `unknown` so a handler can return a plain interface without the
 * value needing an index signature.
 */
export type RouteResult = Response | unknown

/** A route handler receives the request and the app's preference store. */
export type RouteHandler<T extends Record<string, unknown>> = (
  request: Request,
  preferences: Preferences<T>,
) => RouteResult | Promise<RouteResult>

/**
 * Routes keyed by `"<METHOD> <path>"`, e.g. `'POST /api/caffeinate/toggle'`.
 * The method may be omitted, in which case `GET` is assumed.
 */
export type Routes<T extends Record<string, unknown>> = Record<string, RouteHandler<T>>

/** A tray menu entry. Actions are plain strings the app interprets itself. */
export interface MenuBarMenuItem {
  label?: string
  type?: 'normal' | 'separator' | 'checkbox' | 'radio' | 'submenu'
  checked?: boolean
  enabled?: boolean
  icon?: string
  shortcut?: string
  action?: string
  submenu?: MenuBarMenuItem[]
}

export interface MenuBarAppOptions<T extends Record<string, unknown>> {
  /** App name. Also names the preferences file and the login item. */
  name: string
  /** Path to the `.stx` template rendered into the popup window. */
  template: string
  /**
   * Template source, when it cannot be read from `template` at runtime.
   *
   * An app compiled to a single binary has no `.stx` file on disk, so embed it
   * at build time and pass it here; `template` then only anchors relative
   * includes.
   *
   * ```typescript
   * import templateSource from './app.stx' with { type: 'text' }
   * ```
   */
  templateSource?: string
  /** Default preference values. The store is created and persisted for you. */
  preferences?: T
  /** Optional preference file for a named profile or isolated native tests. */
  preferencesPath?: string
  /**
   * Values handed to the template on every render. Startup prepares the first
   * document before opening the native host; later requests render current state.
   */
  context?: (preferences: Preferences<T>) => Record<string, unknown> | Promise<Record<string, unknown>>
  /** JSON API routes, on top of the built-in preference and menu endpoints. */
  routes?: Routes<T>
  /** Tray menu, rebuilt each time it is requested. */
  menu?: (preferences: Preferences<T>) => MenuBarMenuItem[]
  /**
   * Preference key holding the launch-at-login setting. The login item is kept
   * in sync with it, including when the user changes it at runtime.
   */
  launchAtLogin?: keyof T
  /** Craft owns the sandboxed main process and starts this inherited backend.
   * The backend prints an authenticated loopback session URL on stdout.
   * Login items belong to the native bridge, not a LaunchAgent file.
   */
  host?: 'application' | 'craft'
  /** Window overrides (or a factory reading persisted preferences). Menu bar defaults are applied first. */
  window?: WindowOptions | ((preferences: Preferences<T>) => WindowOptions)
  /** Port for the local server. Defaults to 0 — an arbitrary free port. */
  port?: number
  /** Release host resources when the native window exits or stop() is called. */
  onStop?: () => void
}

export interface MenuBarApp<T extends Record<string, unknown>> {
  /** The persisted preference store. */
  readonly preferences: Preferences<T>
  /** Local server URL. Only set once the app has started. */
  readonly url: string | null
  /** Start the server and open the menu bar window. */
  start: () => Promise<MenuBarApp<T>>
  /** Close the window and stop the server. */
  stop: () => void
}

/** Menu bar popups are small, borderless and float above other windows. */
const MENU_BAR_WINDOW: WindowOptions = {
  width: 320,
  height: 640,
  systemTray: true,
  headless: true,
  hideDockIcon: true,
  titlebarHidden: true,
  resizable: false,
  alwaysOnTop: true,
  darkMode: true,
}

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' }

/**
 * Normalize a route key to `"<METHOD> <path>"`. A key without a method is a
 * `GET`, so `'/api/status'` and `'GET /api/status'` are the same route.
 */
export function normalizeRouteKey(key: string): string {
  const [first, ...rest] = key.trim().split(/\s+/)
  return rest.length ? `${first.toUpperCase()} ${rest.join(' ')}` : `GET ${first}`
}

/**
 * Coerce a handler's return value into a `Response`. Handlers that return
 * nothing get `204 No Content`; a handler that built its own `Response` keeps it.
 */
export function toResponse(result: RouteResult): Response {
  if (result instanceof Response)
    return result
  if (result === undefined)
    return new Response(null, { status: 204 })
  return new Response(JSON.stringify(result), { headers: JSON_HEADERS })
}

/**
 * Apply an untrusted patch to a preference store, keeping only keys that exist
 * in the defaults so a stray request cannot write arbitrary fields into the
 * preferences file.
 */
export function applyPreferencePatch<T extends Record<string, unknown>>(
  preferences: Preferences<T>,
  patch: Record<string, unknown>,
): T {
  const known = preferences.getAll()
  for (const [key, value] of Object.entries(patch)) {
    if (key in known)
      preferences.set(key as keyof T, value as T[keyof T])
  }
  return preferences.getAll()
}

export function createMenuBarApp<T extends Record<string, unknown>>(
  options: MenuBarAppOptions<T>,
): MenuBarApp<T> {
  if (options.host === 'craft' && options.launchAtLogin)
    throw new Error('Craft-hosted apps must manage login items through the native autoLaunch API')
  const session = options.host === 'craft' ? randomUUID() : null
  const cookieName = 'stx-native-session'
  const preferences = createPreferences<T>({
    name: options.name.toLowerCase(),
    defaults: (options.preferences ?? {}) as T,
    path: options.preferencesPath,
  })

  const routes = new Map<string, RouteHandler<T>>(
    Object.entries(options.routes ?? {}).map(([key, handler]) => [normalizeRouteKey(key), handler]),
  )

  // Built-in endpoints every menu bar app needs. Registered first so an app can
  // override any of them by declaring the same route.
  const builtins: Routes<T> = {
    'GET /api/preferences': () => preferences.getAll(),
    'POST /api/preferences': async request => applyPreferencePatch(preferences, await request.json()),
    'GET /api/menu': () => options.menu?.(preferences) ?? [],
  }
  for (const [key, handler] of Object.entries(builtins)) {
    if (!routes.has(key))
      routes.set(key, handler)
  }

  let server: ReturnType<typeof Bun.serve> | null = null
  let window: WindowInstance | null = null
  let url: string | null = null
  let stopping = false
  let started = false
  let initialPopup: Response | null = null

  async function renderPopup(): Promise<Response> {
    const context = await options.context?.(preferences) ?? {}
    const renderOptions = { context, wrapInDocument: true, title: options.name }
    const html = options.templateSource
      ? await renderTemplateString(options.templateSource, options.template, renderOptions)
      : await renderTemplate(options.template, renderOptions)

    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  }

  function serve(): void {
    server = Bun.serve({
      port: options.port ?? 0,
      // The window is the only client, so there is no reason to listen beyond
      // the loopback interface.
      hostname: '127.0.0.1',
      async fetch(request) {
        const requestUrl = new URL(request.url)
        const { pathname } = requestUrl
        const initialSession = session && request.method === 'GET' && pathname === '/'
          && requestUrl.searchParams.get('session') === session
        if (session) {
          const cookie = request.headers.get('cookie')?.split(';').some(value => value.trim() === `${cookieName}=${session}`)
          if (!initialSession && !cookie)
            return new Response('Unauthorized', { status: 401 })
          const origin = request.headers.get('origin')
          if (origin && origin !== requestUrl.origin)
            return new Response('Forbidden', { status: 403 })
        }

        if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
          const response = initialPopup ?? await renderPopup()
          initialPopup = null
          if (initialSession)
            response.headers.set('Set-Cookie', `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/`)
          return response
        }

        const handler = routes.get(`${request.method} ${pathname}`)
        if (!handler)
          return new Response('Not Found', { status: 404 })

        return toResponse(await handler(request, preferences))
      },
    })
    url = `http://127.0.0.1:${server.port}${session ? `/?session=${session}` : ''}`
  }

  /** Keep the login item in sync with the preference that controls it. */
  function bindLaunchAtLogin(): void {
    const key = options.launchAtLogin
    if (!key)
      return

    const sync = (enabled: unknown) => {
      setAutoLaunch(Boolean(enabled), { appName: options.name, isHidden: true })
        .catch(() => {})
    }

    sync(preferences.get(key))
    preferences.onChange(key, sync)
  }

  return {
    preferences,

    get url() {
      return url
    },

    async start() {
      if (started) return this
      started = true
      try {
        // Compile the first document before publishing its URL or opening WebKit.
        // A cold render under resource pressure must not spend the native
        // navigation timeout with a blank window waiting for this server.
        initialPopup = await renderPopup()
      }
      catch (error) {
        started = false
        throw error
      }
      if (!server)
        serve()
      if (options.host === 'craft') {
        // Craft consumes exactly the first line, then drains normal app logs.
        process.stdout.write(`${url}\n`)
        process.stdin.resume()
        process.stdin.once('end', () => this.stop())
        return this
      }
      bindLaunchAtLogin()

      const resolvedWindow = typeof options.window === 'function'
        ? options.window(preferences)
        : options.window

      window = await createWindow(url!, {
        ...MENU_BAR_WINDOW,
        title: options.name,
        ...resolvedWindow,
      })

      if (!window) {
        this.stop()
        throw new Error(`Could not open ${options.name}'s native window`)
      }
      window.onClosed(() => this.stop())
      return this
    },

    stop() {
      if (stopping) return
      stopping = true
      options.onStop?.()
      window?.close()
      window = null
      server?.stop()
      server = null
      initialPopup = null
      url = null
      preferences.close()
    },
  }
}
