/**
 * Splash-screen preload orchestrator.
 *
 * Warms SPA routes, native tabs, secondary desktop windows (including
 * `<SettingsWindow>`), and custom async tasks while the splash screen is
 * displayed so navigation immediately after dismissal feels instant.
 *
 * Carries zero DOM or Node dependencies so the same runner executes on Craft
 * native hosts (`$native`), Craft WebViews, and browsers.
 */

export type SplashPreloadKind = 'route' | 'tab' | 'window' | 'task'
export type SplashPreloadStatus = 'ok' | 'skipped' | 'error' | 'aborted'

export interface SplashRoutePreloadObject {
  /** Route path or URL to prefetch (e.g. `'/inbox'`). */
  url: string
  /**
   * `'route'` (default) uses `stxRouter.prefetch()` so in-app SPA navigation
   * swaps from cache with zero round trips. `'document'` uses
   * `stxRouter.warmRoute()` to warm a full document (ideal for secondary windows).
   */
  mode?: 'route' | 'document'
  /** Optional status label surfaced in preload progress callbacks. */
  label?: string
}

export type SplashRoutePreload = string | SplashRoutePreloadObject

export interface SplashTabPreloadObject {
  /** Native tab identifier or screen name (e.g. `'inbox'`, `'Calendar'`). */
  id?: string
  /** Optional web/hybrid route URL associated with this tab (e.g. `'/inbox'`). */
  url?: string
  /** Optional native route name if distinct from `id`. */
  route?: string
  /** Optional status label surfaced in preload progress callbacks. */
  label?: string
  /** Optional per-tab data warmup callback run while the splash is showing. */
  prepare?: (signal: AbortSignal) => unknown
}

export type SplashTabPreload = string | SplashTabPreloadObject

export interface SplashWindowPreload {
  /** `'settings'` applies macOS System Settings window defaults (715x640, `/settings`). */
  kind?: 'window' | 'settings'
  /** Stable window identity (defaults to `'settings'` when `kind === 'settings'`). */
  name?: string
  /** Web or Craft WebView route URL to warm (e.g. `'/settings'`). */
  url?: string
  /** Native desktop route name to prewarm on Craft native hosts (e.g. `'Settings'`). */
  route?: string
  /** Window title passed to native/webview window preload hooks. */
  title?: string
  /** Optional `<SettingsWindow>` pane id to warm or open onto. */
  pane?: string
  /** Optional `<SettingsWindow storageKey="...">` matching the target window. */
  storageKey?: string
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
  titlebarHidden?: boolean
  webWindowMaterial?: boolean
  chromeControls?: boolean
  persistentStorage?: boolean
  /** Optional status label surfaced in preload progress callbacks. */
  label?: string
  /** Optional extra warmup hook (e.g. warming 41-palette desktop theme caches or panes). */
  prepare?: (signal: AbortSignal) => unknown
}

export type SplashSettingsWindowPreload = Omit<SplashWindowPreload, 'kind'>

export interface SplashPreloadTaskObject {
  id: string
  label?: string
  run: (signal: AbortSignal) => unknown
}

export type SplashPreloadTask = ((_signal: AbortSignal) => unknown) | SplashPreloadTaskObject

export interface SplashPreloadItemResult {
  id: string
  kind: SplashPreloadKind
  label: string
  status: SplashPreloadStatus
  durationMs: number
  error?: string
}

export interface SplashPreloadProgress {
  completed: number
  total: number
  /** Progress fraction in `[0, 1]`. Equals `1` when `total === 0`. */
  fraction: number
  activeLabel: string
  done: boolean
  timedOut: boolean
  results: readonly SplashPreloadItemResult[]
}

export interface SplashPreloadPlan {
  /** Routes to warm in the SPA router cache and HTTP cache. */
  routes?: readonly SplashRoutePreload[]
  /** Native tabs or tab-bar routes to warm before the user switches tabs. */
  tabs?: readonly SplashTabPreload[]
  /** Secondary desktop windows to prewarm (HTML/CSS/bundles + native host preload). */
  windows?: readonly SplashWindowPreload[]
  /**
   * Shorthand to prewarm the app's `<SettingsWindow>` during splash.
   * Pass `true` for standard `/settings` defaults or an options object to customize.
   */
  settingsWindow?: boolean | SplashSettingsWindowPreload
  /** Arbitrary async warmup tasks (stores, theme swatches, local queries, deferred panes). */
  tasks?: readonly SplashPreloadTask[]
  /** Optional desktop appearance helper whose `warm()` method is called before paint. */
  appearance?: { warm?: () => unknown } | null
  /** Maximum concurrent preload tasks. Default `4`. */
  concurrency?: number
  /**
   * Hard safety timeout in milliseconds before the returned readiness promise
   * resolves with `timedOut: true` so slow or offline resources never trap the splash.
   * Default `2500`.
   */
  timeoutMs?: number
  /**
   * When `true` (default), tasks still in flight after `timeoutMs` or early splash
   * dismissal finish quietly in the background. Set `false` to abort them.
   */
  continueAfterDismiss?: boolean
  /** Called as each preload item starts and settles. */
  onProgress?: (progress: SplashPreloadProgress) => void
}

export type SplashPreloadInput = SplashPreloadPlan | ((_signal: AbortSignal) => unknown) | null | undefined

export interface SplashPreloadRouterAdapter {
  prefetch?: (url: string) => unknown
  warmRoute?: (url: string) => unknown
}

export interface SplashPreloadHostAdapter {
  navigation?: {
    preloadTab?: (id: string) => unknown
    preload?: (route: string) => unknown
  }
  desktop?: {
    preloadWindow?: (options: Record<string, unknown>) => unknown
    preloadScreen?: (route: string) => unknown
  }
  window?: {
    preload?: (options: Record<string, unknown>) => unknown
  }
}

export interface SplashPreloadRuntime {
  router?: SplashPreloadRouterAdapter | null
  craft?: SplashPreloadHostAdapter | null
  fetch?: (input: string, init?: { signal?: AbortSignal, credentials?: 'same-origin' }) => Promise<unknown>
  /** Optional DOM lookup for tab links (`[data-stx-nav="tab"], [data-native-tab]`). */
  tabHrefs?: () => string[]
  origin?: string
  now?: () => number
}

export interface SplashPreloadHandle {
  /** Resolves when all preload tasks settle or `timeoutMs` elapses (never rejects). */
  promise: Promise<SplashPreloadProgress>
  /** Abort remaining tasks (if `continueAfterDismiss` is `false` or `force` is `true`). */
  cancel: (force?: boolean) => void
  /** Synchronous snapshot of current preload progress. */
  snapshot: () => SplashPreloadProgress
}

export const DEFAULT_SPLASH_PRELOAD_CONCURRENCY = 4
export const DEFAULT_SPLASH_PRELOAD_TIMEOUT_MS = 2500

interface NormalizedPreloadItem {
  id: string
  kind: SplashPreloadKind
  label: string
  run: (signal: AbortSignal) => Promise<SplashPreloadStatus>
}

interface SplashGlobalEnv {
  window?: {
    stxRouter?: SplashPreloadRouterAdapter | null
    craft?: SplashPreloadHostAdapter | null
    location?: { origin?: string }
    document?: { querySelectorAll?: (selector: string) => Iterable<{ getAttribute?: (name: string) => string | null }> }
  }
  stxRouter?: SplashPreloadRouterAdapter | null
  craft?: SplashPreloadHostAdapter | null
  document?: { querySelectorAll?: (selector: string) => Iterable<{ getAttribute?: (name: string) => string | null }> }
  fetch?: (input: string, init?: { signal?: AbortSignal, credentials?: 'same-origin' }) => Promise<unknown>
}

function defaultRuntime(): SplashPreloadRuntime {
  const g = globalThis as unknown as SplashGlobalEnv
  const win = g.window
  const router = win?.stxRouter ?? g.stxRouter ?? null
  const craft = win?.craft ?? g.craft ?? null
  const fetchFn = typeof g.fetch === 'function'
    ? (input: string, init?: { signal?: AbortSignal, credentials?: 'same-origin' }) => g.fetch!(input, init)
    : undefined
  const origin = typeof win?.location?.origin === 'string' && win.location.origin !== 'null'
    ? win.location.origin
    : undefined
  const tabHrefs = (): string[] => {
    const doc = win?.document ?? g.document
    if (!doc || typeof doc.querySelectorAll !== 'function')
      return []
    return Array.from(doc.querySelectorAll('[data-stx-nav="tab"], [data-native-tab]'))
      .map(el => el.getAttribute?.('href') || '')
      .filter(Boolean)
  }
  return {
    router,
    craft,
    fetch: fetchFn,
    tabHrefs,
    origin,
    now: () => Date.now(),
  }
}

function resolveUrl(raw: string, origin?: string): string {
  const trimmed = raw.trim()
  if (!trimmed)
    return ''
  if (trimmed.startsWith('/') && origin) {
    try {
      return new URL(trimmed, origin).toString()
    }
    catch {
      return trimmed
    }
  }
  return trimmed
}

function normalizeSettingsWindow(spec: boolean | SplashSettingsWindowPreload): SplashWindowPreload {
  const opts: SplashSettingsWindowPreload = typeof spec === 'object' && spec ? spec : {}
  return {
    kind: 'settings',
    name: opts.name ?? 'settings',
    title: opts.title ?? 'Settings',
    url: opts.url ?? '/settings',
    route: opts.route ?? 'Settings',
    pane: opts.pane,
    storageKey: opts.storageKey,
    width: opts.width ?? 715,
    height: opts.height ?? 640,
    minWidth: opts.minWidth ?? 660,
    minHeight: opts.minHeight ?? 460,
    titlebarHidden: opts.titlebarHidden ?? true,
    webWindowMaterial: opts.webWindowMaterial ?? true,
    chromeControls: opts.chromeControls ?? false,
    persistentStorage: opts.persistentStorage ?? true,
    label: opts.label ?? 'Settings window',
    prepare: opts.prepare,
  }
}

function normalizeWindow(spec: SplashWindowPreload): SplashWindowPreload {
  if (spec.kind === 'settings')
    return normalizeSettingsWindow(spec)
  return {
    ...spec,
    name: spec.name || spec.route || spec.url || 'window',
    label: spec.label || spec.title || spec.name || spec.route || spec.url || 'Window',
  }
}

async function warmUrl(
  url: string,
  mode: 'route' | 'document',
  runtime: SplashPreloadRuntime,
  signal: AbortSignal,
): Promise<SplashPreloadStatus> {
  if (!url)
    return 'skipped'
  if (signal.aborted)
    return 'aborted'
  if (mode === 'document' && typeof runtime.router?.warmRoute === 'function') {
    await Promise.resolve(runtime.router.warmRoute(url))
    return signal.aborted ? 'aborted' : 'ok'
  }
  if (mode === 'route' && typeof runtime.router?.prefetch === 'function') {
    await Promise.resolve(runtime.router.prefetch(url))
    return signal.aborted ? 'aborted' : 'ok'
  }
  if (typeof runtime.router?.warmRoute === 'function') {
    await Promise.resolve(runtime.router.warmRoute(url))
    return signal.aborted ? 'aborted' : 'ok'
  }
  if (typeof runtime.fetch === 'function') {
    await runtime.fetch(resolveUrl(url, runtime.origin), { signal, credentials: 'same-origin' })
    return signal.aborted ? 'aborted' : 'ok'
  }
  return 'skipped'
}

/** Merge flat `<SplashScreen>` preload props and a structured `preload` plan into one plan. */
export function buildSplashPreloadPlan(options: {
  preload?: SplashPreloadInput
  routes?: readonly SplashRoutePreload[]
  tabs?: readonly SplashTabPreload[]
  windows?: readonly SplashWindowPreload[]
  settingsWindow?: boolean | SplashSettingsWindowPreload
  timeoutMs?: number
  continueAfterDismiss?: boolean
  onProgress?: (progress: SplashPreloadProgress) => void
}): SplashPreloadPlan | null {
  const basePlan: SplashPreloadPlan = typeof options.preload === 'function'
    ? { tasks: [{ id: 'preload', label: 'Preloading app', run: options.preload }] }
    : (options.preload && typeof options.preload === 'object' ? { ...options.preload } : {})

  const routes = [...(basePlan.routes ?? []), ...(options.routes ?? [])]
  const tabs = [...(basePlan.tabs ?? []), ...(options.tabs ?? [])]
  const windows = [...(basePlan.windows ?? []), ...(options.windows ?? [])]
  const settingsWindow = options.settingsWindow ?? basePlan.settingsWindow
  const tasks = [...(basePlan.tasks ?? [])]
  const appearance = basePlan.appearance ?? null

  if (
    routes.length === 0
      && tabs.length === 0
      && windows.length === 0
      && !settingsWindow
      && tasks.length === 0
      && !appearance
  ) {
    return null
  }

  return {
    ...basePlan,
    routes,
    tabs,
    windows,
    settingsWindow,
    tasks,
    appearance,
    timeoutMs: options.timeoutMs ?? basePlan.timeoutMs,
    continueAfterDismiss: options.continueAfterDismiss ?? basePlan.continueAfterDismiss,
    onProgress: (progress) => {
      basePlan.onProgress?.(progress)
      options.onProgress?.(progress)
    },
  }
}

function collectPreloadItems(plan: SplashPreloadPlan, runtime: SplashPreloadRuntime): NormalizedPreloadItem[] {
  const items: NormalizedPreloadItem[] = []
  const seen = new Set<string>()

  const pushUnique = (item: NormalizedPreloadItem) => {
    if (seen.has(item.id))
      return
    seen.add(item.id)
    items.push(item)
  }

  if (plan.appearance && typeof plan.appearance.warm === 'function') {
    pushUnique({
      id: 'task:appearance-warm',
      kind: 'task',
      label: 'Desktop theme catalog',
      run: async (signal) => {
        if (signal.aborted)
          return 'aborted'
        await Promise.resolve(plan.appearance!.warm!())
        return signal.aborted ? 'aborted' : 'ok'
      },
    })
  }

  for (const entry of plan.routes ?? []) {
    const spec: SplashRoutePreloadObject = typeof entry === 'string' ? { url: entry } : entry
    const url = (spec.url || '').trim()
    if (!url)
      continue
    const mode = spec.mode === 'document' ? 'document' : 'route'
    pushUnique({
      id: `route:${mode}:${url}`,
      kind: 'route',
      label: spec.label || url,
      run: signal => warmUrl(url, mode, runtime, signal),
    })
  }

  const domTabs = plan.tabs && plan.tabs.length > 0 ? (runtime.tabHrefs?.() ?? []) : []

  for (const entry of plan.tabs ?? []) {
    const spec: SplashTabPreloadObject = typeof entry === 'string'
      ? (entry.startsWith('/') ? { id: entry, url: entry } : { id: entry })
      : entry
    const tabId = (spec.id || spec.route || spec.url || '').trim()
    if (!tabId)
      continue
    const matchedHref = !spec.url && domTabs.length > 0
      ? domTabs.find(href => href === tabId || href === `/${tabId}` || href.endsWith(`/${tabId}`))
      : undefined
    const targetUrl = (spec.url || matchedHref || '').trim()
    const targetRoute = (spec.route || spec.id || '').trim()

    pushUnique({
      id: `tab:${tabId}`,
      kind: 'tab',
      label: spec.label || tabId,
      run: async (signal) => {
        if (signal.aborted)
          return 'aborted'
        let performed = false
        if (targetRoute && typeof runtime.craft?.navigation?.preloadTab === 'function') {
          await Promise.resolve(runtime.craft.navigation.preloadTab(targetRoute))
          performed = true
        }
        else if (targetRoute && typeof runtime.craft?.navigation?.preload === 'function') {
          await Promise.resolve(runtime.craft.navigation.preload(targetRoute))
          performed = true
        }
        else if (targetRoute && typeof runtime.craft?.desktop?.preloadScreen === 'function') {
          await Promise.resolve(runtime.craft.desktop.preloadScreen(targetRoute))
          performed = true
        }
        if (targetUrl) {
          const urlStatus = await warmUrl(targetUrl, 'route', runtime, signal)
          if (urlStatus === 'aborted')
            return 'aborted'
          if (urlStatus === 'ok')
            performed = true
        }
        if (typeof spec.prepare === 'function') {
          await Promise.resolve(spec.prepare(signal))
          performed = true
        }
        return signal.aborted ? 'aborted' : (performed ? 'ok' : 'skipped')
      },
    })
  }

  const allWindows: SplashWindowPreload[] = [...(plan.windows ?? [])]
  if (plan.settingsWindow)
    allWindows.push(normalizeSettingsWindow(plan.settingsWindow))

  for (const rawSpec of allWindows) {
    const spec = normalizeWindow(rawSpec)
    const winName = (spec.name || 'window').trim()
    pushUnique({
      id: `window:${winName}`,
      kind: 'window',
      label: spec.label || spec.title || winName,
      run: async (signal) => {
        if (signal.aborted)
          return 'aborted'
        let performed = false
        const targetUrl = spec.url
          ? (() => {
          if (!spec.pane)
            return spec.url
          try {
            const parsed = new URL(spec.url, runtime.origin || 'http://127.0.0.1')
            parsed.searchParams.set('pane', spec.pane)
            return spec.url.startsWith('/') ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString()
          }
          catch {
            return spec.url
          }
        })()
          : ''

        if (typeof runtime.craft?.desktop?.preloadWindow === 'function' && spec.route) {
          await Promise.resolve(runtime.craft.desktop.preloadWindow({
            name: winName,
            route: spec.route,
            title: spec.title ?? winName,
            width: spec.width,
            height: spec.height,
            minWidth: spec.minWidth,
            minHeight: spec.minHeight,
            ...(spec.pane ? { params: { pane: spec.pane } } : {}),
          }))
          performed = true
        }
        else if (typeof runtime.craft?.desktop?.preloadScreen === 'function' && spec.route) {
          await Promise.resolve(runtime.craft.desktop.preloadScreen(spec.route))
          performed = true
        }

        if (targetUrl) {
          const urlStatus = await warmUrl(targetUrl, 'document', runtime, signal)
          if (urlStatus === 'aborted')
            return 'aborted'
          if (urlStatus === 'ok')
            performed = true
        }

        if (typeof runtime.craft?.window?.preload === 'function' && targetUrl) {
          await Promise.resolve(runtime.craft.window.preload({
            name: winName,
            title: spec.title ?? winName,
            url: resolveUrl(targetUrl, runtime.origin),
            width: spec.width,
            height: spec.height,
            minWidth: spec.minWidth,
            minHeight: spec.minHeight,
            titlebarHidden: spec.titlebarHidden,
            webWindowMaterial: spec.webWindowMaterial,
            chromeControls: spec.chromeControls,
            persistentStorage: spec.persistentStorage,
          }))
          performed = true
        }

        if (typeof spec.prepare === 'function') {
          await Promise.resolve(spec.prepare(signal))
          performed = true
        }
        return signal.aborted ? 'aborted' : (performed ? 'ok' : 'skipped')
      },
    })
  }

  let taskIndex = 0
  for (const entry of plan.tasks ?? []) {
    taskIndex++
    const spec: SplashPreloadTaskObject = typeof entry === 'function'
      ? { id: `task-${taskIndex}`, label: `Task ${taskIndex}`, run: entry }
      : entry
    const id = (spec.id || `task-${taskIndex}`).trim()
    pushUnique({
      id: `task:${id}`,
      kind: 'task',
      label: spec.label || id,
      run: async (signal) => {
        if (signal.aborted)
          return 'aborted'
        await Promise.resolve(spec.run(signal))
        return signal.aborted ? 'aborted' : 'ok'
      },
    })
  }

  return items
}

/**
 * Run a splash-screen preload plan with bounded concurrency, per-item error
 * isolation, live progress reporting, and a hard timeout cap.
 */
export function runSplashPreload(
  plan: SplashPreloadPlan,
  overrides: SplashPreloadRuntime = {},
): SplashPreloadHandle {
  const defaults = defaultRuntime()
  const runtime: SplashPreloadRuntime = {
    router: overrides.router !== undefined ? overrides.router : defaults.router,
    craft: overrides.craft !== undefined ? overrides.craft : defaults.craft,
    fetch: overrides.fetch !== undefined ? overrides.fetch : defaults.fetch,
    tabHrefs: overrides.tabHrefs !== undefined ? overrides.tabHrefs : defaults.tabHrefs,
    origin: overrides.origin !== undefined ? overrides.origin : defaults.origin,
    now: overrides.now ?? defaults.now ?? (() => Date.now()),
  }

  const items = collectPreloadItems(plan, runtime)
  const total = items.length
  const concurrency = Math.max(1, Math.min(16, Math.round(plan.concurrency ?? DEFAULT_SPLASH_PRELOAD_CONCURRENCY)))
  const timeoutMs = typeof plan.timeoutMs === 'number' && Number.isFinite(plan.timeoutMs) && plan.timeoutMs > 0
    ? Math.round(plan.timeoutMs)
    : DEFAULT_SPLASH_PRELOAD_TIMEOUT_MS
  const continueAfterDismiss = plan.continueAfterDismiss !== false

  const controller = new AbortController()
  const results: SplashPreloadItemResult[] = []
  let completed = 0
  let activeLabel = items[0]?.label ?? ''
  let done = total === 0
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let settledReady = false

  const snapshot = (): SplashPreloadProgress => ({
    completed,
    total,
    fraction: total === 0 ? 1 : Math.min(1, completed / total),
    activeLabel,
    done,
    timedOut,
    results: results.slice(),
  })

  const notify = () => {
    try {
      plan.onProgress?.(snapshot())
    }
    catch {}
  }

  if (total === 0) {
    notify()
    return {
      promise: Promise.resolve(snapshot()),
      cancel: () => {},
      snapshot,
    }
  }

  let resolveReady!: (value: SplashPreloadProgress) => void
  const promise = new Promise<SplashPreloadProgress>((resolve) => {
    resolveReady = resolve
  })

  const settleReady = (wasTimeout: boolean) => {
    if (settledReady)
      return
    settledReady = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (wasTimeout && !done) {
      timedOut = true
      if (!continueAfterDismiss)
        controller.abort()
      notify()
    }
    resolveReady(snapshot())
  }

  timer = setTimeout(() => settleReady(true), timeoutMs)

  let cursor = 0
  const runNext = async (): Promise<void> => {
    while (cursor < items.length) {
      if (controller.signal.aborted)
        return
      const item = items[cursor++]!
      activeLabel = item.label
      notify()
      const started = runtime.now!()
      let status: SplashPreloadStatus = 'ok'
      let errorText: string | undefined
      try {
        status = await item.run(controller.signal)
      }
      catch (err) {
        status = controller.signal.aborted ? 'aborted' : 'error'
        errorText = err instanceof Error ? err.message : String(err)
      }
      results.push({
        id: item.id,
        kind: item.kind,
        label: item.label,
        status,
        durationMs: Math.max(0, runtime.now!() - started),
        ...(errorText ? { error: errorText } : {}),
      })
      completed++
      notify()
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runNext())
  Promise.all(workers).then(() => {
    done = true
    activeLabel = ''
    notify()
    settleReady(false)
  })

  return {
    promise,
    cancel: (force = false) => {
      if (force || !continueAfterDismiss) {
        controller.abort()
        settleReady(false)
      }
    },
    snapshot,
  }
}
