import type { NativeAnimationKeyframe, NativeAnimationTimeline } from './runtime/craft'
import { usePreferredReducedMotion } from '../composables/use-media-query'
import { state as moduleState } from '../signals-api'

export type LaunchSplashPhase = 'full' | 'collapse' | 'icon' | 'fade' | 'done'

export interface LaunchSplashFrame {
  phase: LaunchSplashPhase
  /** 0 = atomic `[AppIcon] Wordmark` lockup, 1 = dead-center `AppIcon` only. */
  collapse: number
  /** 1 = opaque splash canvas, 0 = fully dissolved into the live app. */
  opacity: number
  /** 0 = resting dead-center icon size, 1 = expanded symmetric exit zoom-dissolve. */
  exit: number
}

export interface LaunchSplashGlyph {
  char: string
  /** Base crisp sRGB color `[r, g, b]` when fully visible. */
  base: readonly [number, number, number]
  /** Muted tint sRGB color `[r, g, b]` during the velvety sweep fade. */
  muted: readonly [number, number, number]
  /** Exact CoreText left offset (pt) inside the wordmark container. */
  x: number
  /** Exact CoreText horizontal center (pt) inside the wordmark container. */
  cx: number
}

export interface NativeSplashWindowPreload {
  kind?: 'window' | 'settings'
  name?: string
  route?: string
  url?: string
  title?: string
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
  pane?: string
  params?: Record<string, unknown>
  prepare?: () => unknown
}

export interface NativeSplashPreloadProgress {
  completed: number
  total: number
  fraction: number
  done: boolean
  timedOut: boolean
}

export interface NativeSplashPreloadPlan {
  /** Native route names or web paths to warm while the splash is showing. */
  routes?: ReadonlyArray<string | { path: string, prepare?: () => unknown }>
  /** Native tab IDs (or tab routes) to prewarm before first tab switch. */
  tabs?: ReadonlyArray<string | { id: string, route?: string, prepare?: () => unknown }>
  /** Secondary desktop windows to prewarm off-screen (including Settings). */
  windows?: ReadonlyArray<NativeSplashWindowPreload>
  /** Shorthand to prewarm the native Settings window during splash. */
  settingsWindow?: boolean | Omit<NativeSplashWindowPreload, 'kind'>
  /** Optional `createDesktopAppearance(...)` instance whose theme/swatch caches should warm. */
  appearance?: { warm?: () => unknown } | null
  /** Arbitrary async warmup tasks (stores, local DB, initial queries). */
  tasks?: ReadonlyArray<() => unknown>
  /** Max concurrent preload tasks. Default `4`. */
  concurrency?: number
  /** Hard safety timeout (ms) before preload readiness resolves. Default `2200`. */
  timeoutMs?: number
  onProgress?: (progress: NativeSplashPreloadProgress) => void
}

export interface PlayLaunchSplashOptions {
  /** Prefetch promise to wait for (capped by `maxDurationMs`) before exiting. */
  ready?: Promise<unknown> | null
  /**
   * Declarative routes, native tabs, secondary desktop windows, desktop
   * appearance catalogs, and tasks to warm while the splash plays.
   */
  preload?: NativeSplashPreloadPlan | null
  /** Duration of the atomic frame-0 lockup hold (ms). Default `750`. */
  holdFullMs?: number
  /** Duration of the 60fps sliding-icon sweep into the centered AppIcon (ms). Default `660`. */
  collapseMs?: number
  /** Minimum total splash duration before exit zoom-dissolve starts (ms). Default `1800`. */
  minDurationMs?: number
  /** Hard safety cap so slow/offline networks never trap the user (ms). Default `2600`. */
  maxDurationMs?: number
  /** Duration of the symmetric exit zoom-dissolve (ms). Default `390`. */
  fadeMs?: number
}

interface NativeSplashHost {
  navigation?: {
    preload?: (path: string) => unknown
    preloadTab?: (id: string) => unknown
  }
  desktop?: {
    preloadWindow?: (options: Record<string, unknown>) => unknown
    preloadScreen?: (route: string) => unknown
  }
  window?: {
    preload?: (options: Record<string, unknown>) => unknown
  }
}

/**
 * Warm routes, native tabs, secondary desktop windows (such as Settings),
 * desktop theme catalogs, and custom tasks during the native launch splash.
 * Never rejects; bounded by `timeoutMs` so offline or slow tasks never stall boot.
 */
export function preloadNativeSplash(
  plan: NativeSplashPreloadPlan | null | undefined,
  overrides?: {
    craft?: NativeSplashHost | null
    router?: { prefetch?: (url: string) => unknown, warmRoute?: (url: string) => unknown } | null
  },
): Promise<NativeSplashPreloadProgress> {
  if (!plan)
    return Promise.resolve({ completed: 0, total: 0, fraction: 1, done: true, timedOut: false })

  const g = globalThis as unknown as {
    craft?: NativeSplashHost
    window?: { craft?: NativeSplashHost, stxRouter?: { prefetch?: (url: string) => unknown, warmRoute?: (url: string) => unknown } }
    stxRouter?: { prefetch?: (url: string) => unknown, warmRoute?: (url: string) => unknown }
  }
  const host = overrides?.craft !== undefined ? overrides.craft : (g.window?.craft ?? g.craft ?? null)
  const router = overrides?.router !== undefined ? overrides.router : (g.window?.stxRouter ?? g.stxRouter ?? null)

  const jobs: Array<() => Promise<void>> = []
  const seen = new Set<string>()
  const addJob = (key: string, fn: () => Promise<void>) => {
    if (seen.has(key))
      return
    seen.add(key)
    jobs.push(fn)
  }

  if (plan.appearance && typeof plan.appearance.warm === 'function') {
    addJob('appearance:warm', async () => {
      await Promise.resolve(plan.appearance!.warm!())
    })
  }

  for (const entry of plan.routes ?? []) {
    const spec = typeof entry === 'string' ? { path: entry } : entry
    const routePath = (spec.path || '').trim()
    if (!routePath)
      continue
    addJob(`route:${routePath}`, async () => {
      if (typeof host?.navigation?.preload === 'function')
        await Promise.resolve(host.navigation.preload(routePath))
      else if (typeof host?.desktop?.preloadScreen === 'function')
        await Promise.resolve(host.desktop.preloadScreen(routePath))
      else if (typeof router?.prefetch === 'function')
        await Promise.resolve(router.prefetch(routePath))
      if (typeof spec.prepare === 'function')
        await Promise.resolve(spec.prepare())
    })
  }

  for (const entry of plan.tabs ?? []) {
    const spec = typeof entry === 'string' ? { id: entry } : entry
    const id = (spec.id || spec.route || '').trim()
    if (!id)
      continue
    const target = (spec.route || id).trim()
    addJob(`tab:${id}`, async () => {
      if (typeof host?.navigation?.preloadTab === 'function')
        await Promise.resolve(host.navigation.preloadTab(target))
      else if (typeof host?.navigation?.preload === 'function')
        await Promise.resolve(host.navigation.preload(target))
      else if (typeof host?.desktop?.preloadScreen === 'function')
        await Promise.resolve(host.desktop.preloadScreen(target))
      else if (target.startsWith('/') && typeof router?.prefetch === 'function')
        await Promise.resolve(router.prefetch(target))
      if (typeof spec.prepare === 'function')
        await Promise.resolve(spec.prepare())
    })
  }

  const windows: NativeSplashWindowPreload[] = [...(plan.windows ?? [])]
  if (plan.settingsWindow) {
    const s = plan.settingsWindow === true ? {} : plan.settingsWindow
    windows.push({
      kind: 'settings',
      name: s.name ?? 'settings',
      route: s.route ?? 'Settings',
      url: s.url ?? '/settings',
      title: s.title ?? 'Settings',
      width: s.width ?? 715,
      height: s.height ?? 640,
      minWidth: s.minWidth ?? 660,
      minHeight: s.minHeight ?? 460,
      pane: s.pane,
      params: s.params,
      prepare: s.prepare,
    })
  }

  for (const win of windows) {
    const isSettings = win.kind === 'settings'
    const name = (win.name || (isSettings ? 'settings' : win.route || win.url || 'window')).trim()
    const route = (win.route || (isSettings ? 'Settings' : '')).trim()
    const url = (win.url || (isSettings ? '/settings' : '')).trim()
    addJob(`window:${name}`, async () => {
      if (route && typeof host?.desktop?.preloadWindow === 'function') {
        await Promise.resolve(host.desktop.preloadWindow({
          name,
          route,
          title: win.title ?? (isSettings ? 'Settings' : name),
          width: win.width ?? (isSettings ? 715 : undefined),
          height: win.height ?? (isSettings ? 640 : undefined),
          minWidth: win.minWidth ?? (isSettings ? 660 : undefined),
          minHeight: win.minHeight ?? (isSettings ? 460 : undefined),
          ...(win.params || win.pane ? { params: { ...(win.params ?? {}), ...(win.pane ? { pane: win.pane } : {}) } } : {}),
        }))
      }
      else if (route && typeof host?.desktop?.preloadScreen === 'function') {
        await Promise.resolve(host.desktop.preloadScreen(route))
      }
      if (url && typeof router?.warmRoute === 'function')
        await Promise.resolve(router.warmRoute(url))
      if (url && typeof host?.window?.preload === 'function') {
        await Promise.resolve(host.window.preload({
          name,
          title: win.title ?? (isSettings ? 'Settings' : name),
          url,
          width: win.width ?? (isSettings ? 715 : undefined),
          height: win.height ?? (isSettings ? 640 : undefined),
          minWidth: win.minWidth ?? (isSettings ? 660 : undefined),
          minHeight: win.minHeight ?? (isSettings ? 460 : undefined),
          hidden: true,
        }))
      }
      if (typeof win.prepare === 'function')
        await Promise.resolve(win.prepare())
    })
  }

  let taskIdx = 0
  for (const task of plan.tasks ?? []) {
    taskIdx++
    addJob(`task:${taskIdx}`, async () => {
      await Promise.resolve(task())
    })
  }

  const total = jobs.length
  if (total === 0) {
    const empty: NativeSplashPreloadProgress = { completed: 0, total: 0, fraction: 1, done: true, timedOut: false }
    plan.onProgress?.(empty)
    return Promise.resolve(empty)
  }

  const concurrency = Math.max(1, Math.min(16, Math.round(plan.concurrency ?? 4)))
  const timeoutMs = typeof plan.timeoutMs === 'number' && Number.isFinite(plan.timeoutMs) && plan.timeoutMs > 0
    ? Math.round(plan.timeoutMs)
    : 2200

  let completed = 0
  let done = false
  let timedOut = false
  let settled = false

  const emitProgress = () => {
    try {
      plan.onProgress?.({
        completed,
        total,
        fraction: Math.min(1, completed / total),
        done,
        timedOut,
      })
    }
    catch {}
  }

  return new Promise<NativeSplashPreloadProgress>((resolve) => {
    const finish = (isTimeout: boolean) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      if (isTimeout && !done) {
        timedOut = true
        emitProgress()
      }
      resolve({
        completed,
        total,
        fraction: Math.min(1, completed / total),
        done,
        timedOut,
      })
    }

    const timer = setTimeout(() => finish(true), timeoutMs)
    let cursor = 0
    const worker = async () => {
      while (cursor < jobs.length) {
        const job = jobs[cursor++]!
        try {
          await job()
        }
        catch {}
        completed++
        emitProgress()
      }
    }
    Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker())).then(() => {
      done = true
      emitProgress()
      finish(false)
    })
  })
}

// Keep the claim in the running bundle so the splash runs once per process, never on tab switches.
let launchClaimed = false

export function takeLaunchSplash(): boolean {
  if (launchClaimed)
    return false
  launchClaimed = true
  return true
}

export function resetLaunchSplashClaimForTests(): void {
  launchClaimed = false
  stage = null
}

/** The mounted `<NativeLaunchSplash>`, when the system plays its motion. */
export interface LaunchSplashStage {
  visuals: () => LaunchSplashVisualState
  /** The system could not play it: draw the frames `playLaunchSplash` sends instead. */
  release: () => void
}

let stage: LaunchSplashStage | null = null

type PlayTimeline = (timeline: NativeAnimationTimeline) => Promise<boolean>

function timelinePlayer(): PlayTimeline | null {
  const { craft } = globalThis as unknown as { craft?: { animation?: { play?: PlayTimeline } } }
  return craft?.animation?.play ?? null
}

/** AppKit's labels draw their text this far inside their own box. UIKit's and Android's do not. */
const APPKIT_LABEL_INSET = 2

function labelInset(): number {
  const { craft } = globalThis as unknown as { craft?: { capabilities?: { desktop?: boolean } } }
  return craft?.capabilities?.desktop ? APPKIT_LABEL_INSET : 0
}

function prefersReducedMotion(): boolean {
  return Boolean(usePreferredReducedMotion()?.matches)
}

/** Whether the system will play the splash, and `candidate` should hold still for it. */
function takeLaunchSplashStage(candidate: LaunchSplashStage): boolean {
  if (!timelinePlayer() || prefersReducedMotion())
    return false
  stage = candidate
  return true
}

function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t))
  return x < 0.5 ? 4 * x * x * x : 1 - ((-2 * x + 2) ** 3) / 2
}

function easeOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t))
  return 1 - ((1 - x) ** 3)
}

export function launchSmoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(0.0001, edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

export function launchMixHex(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): string {
  const u = Math.max(0, Math.min(1, t))
  const r = Math.round(a[0] + (b[0] - a[0]) * u)
  const g = Math.round(a[1] + (b[1] - a[1]) * u)
  const bl = Math.round(a[2] + (b[2] - a[2]) * u)
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bl.toString(16).padStart(2, '0')}`
}

export function parseLaunchHexRgb(hex: string, fallback: [number, number, number] = [25, 16, 18]): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim())
  if (!m)
    return fallback
  return [
    Number.parseInt(m[1]!.slice(0, 2), 16),
    Number.parseInt(m[1]!.slice(2, 4), 16),
    Number.parseInt(m[1]!.slice(4, 6), 16),
  ]
}

/**
 * Play the Polymarket-style native launch splash choreography:
 *   1. `full`     (0 -> holdFullMs):      Atomic `bundle://launch-lockup.png` dead center.
 *   2. `collapse` (holdFullMs -> +660ms): AppIcon sweeps right across CoreText-aligned glyphs
 *                                         with velvety mist dissolve & left-to-right gradient.
 *   3. `icon`     (-> minDurationMs):     Dead-center AppIcon holds while prefetch settles.
 *   4. `fade`     (+390ms):               Symmetric 4-sided zoom-dissolve darkening into theme bg.
 *
 * Where the host plays timelines (`craft.animation.play`) and `<NativeLaunchSplash>` is mounted, the
 * system draws 2 and 4 and `update` hears only the phases, so an app busy starting up cannot make it
 * stutter. Elsewhere `update` hears a frame every 16ms.
 */
export function playLaunchSplash(
  update: (frame: LaunchSplashFrame) => void,
  options: PlayLaunchSplashOptions = {},
): () => void {
  const reduced = prefersReducedMotion()
  const holdFullMs = options.holdFullMs ?? 750
  const collapseMs = options.collapseMs ?? 660
  const minMs = Math.max(holdFullMs + collapseMs + 180, options.minDurationMs ?? 1800)
  const maxMs = Math.max(minMs, options.maxDurationMs ?? 2600)
  const fadeMs = reduced ? 140 : (options.fadeMs ?? 390)
  const startedAt = Date.now()
  let cancelled = false
  let fading = false
  const timers: Array<ReturnType<typeof setTimeout>> = []
  const intervals: Array<ReturnType<typeof setInterval>> = []

  const emit = (frame: LaunchSplashFrame) => {
    if (!cancelled)
      update(frame)
  }

  const schedule = (fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      if (!cancelled)
        fn()
    }, Math.max(0, ms))
    timers.push(id)
    return id
  }

  /** Has the system draw one part of the splash; `false` when it could not. */
  const playPart = async (part: LaunchSplashPart): Promise<boolean> => {
    const playing = stage
    const play = timelinePlayer()
    if (!playing || !play)
      return false
    // onMount runs before the first render is sent, and a timeline needs its views there.
    await Promise.resolve()
    const played = await play(playing.visuals().timeline(part, { holdFullMs, collapseMs, fadeMs })).catch(() => false)
    if (!played && stage === playing) {
      stage = null
      playing.release()
    }
    return played
  }

  const runTween = (durationMs: number, onTick: (t: number) => void, onDone: () => void) => {
    const t0 = Date.now()
    const id = setInterval(() => {
      if (cancelled) {
        clearInterval(id)
        return
      }
      const p = Math.min(1, (Date.now() - t0) / Math.max(1, durationMs))
      onTick(p)
      if (p >= 1) {
        clearInterval(id)
        onDone()
      }
    }, 16)
    intervals.push(id)
  }

  const beginFade = () => {
    if (cancelled || fading)
      return
    fading = true
    // A slow first render starts the collapse late, and the time limit then begins the fade while it
    // still runs. Left running, its last frame came after `done` and put the splash back for good.
    for (const id of intervals.splice(0))
      clearInterval(id)
    emit({ phase: 'fade', collapse: 1, opacity: 1, exit: 0 })
    let ended = false
    const finish = () => {
      if (ended)
        return
      ended = true
      emit({ phase: 'done', collapse: 1, opacity: 0, exit: 1 })
    }
    const drawFade = () => runTween(
      fadeMs,
      (p) => {
        const eased = easeOutCubic(p)
        emit({ phase: 'fade', collapse: 1, opacity: 1 - eased, exit: eased })
      },
      finish,
    )
    if (!stage)
      return drawFade()
    // The answer may be slow to come back. What it answers for is over by then.
    schedule(finish, fadeMs + 250)
    playPart('outro').then((played) => {
      if (cancelled || ended)
        return
      if (played)
        finish()
      else
        drawFade()
    })
  }

  let collapseDone = false
  let minElapsed = false
  const preloadPromise = options.preload
    ? preloadNativeSplash({ ...options.preload, timeoutMs: options.preload.timeoutMs ?? Math.min(2200, maxMs) })
    : null
  const combinedReady = options.ready && preloadPromise
    ? Promise.all([Promise.resolve(options.ready).catch(() => undefined), preloadPromise])
    : (options.ready ?? preloadPromise)
  let dataReady = !combinedReady

  const maybeFinish = () => {
    if (collapseDone && minElapsed && dataReady)
      beginFade()
  }

  if (reduced) {
    collapseDone = true
    emit({ phase: 'icon', collapse: 1, opacity: 1, exit: 0 })
  }
  else {
    const collapsed = (restMs = 0) => {
      if (!fading)
        emit({ phase: 'icon', collapse: 1, opacity: 1, exit: 0 })
      const rested = () => {
        collapseDone = true
        maybeFinish()
      }
      if (restMs > 0)
        schedule(rested, restMs)
      else
        rested()
    }
    const drawCollapse = () => schedule(() => {
      if (fading)
        return
      emit({ phase: 'collapse', collapse: 0, opacity: 1, exit: 0 })
      runTween(collapseMs, p => emit({ phase: 'collapse', collapse: easeInOutCubic(p), opacity: 1, exit: 0 }), () => collapsed())
    }, holdFullMs)
    emit({ phase: 'full', collapse: 0, opacity: 1, exit: 0 })
    if (stage) {
      playPart('intro').then((played) => {
        if (cancelled || fading)
          return
        // The icon rests as long as ever, however late the sweep began: the page behind it draws for the
        // first time then, which would hold up the first frames of the dissolve.
        if (played)
          collapsed(minMs - holdFullMs - collapseMs)
        else
          drawCollapse()
      })
    }
    else {
      drawCollapse()
    }
  }

  schedule(() => {
    minElapsed = true
    maybeFinish()
  }, minMs)

  if (combinedReady) {
    Promise.resolve(combinedReady).then(
      () => {
        dataReady = true
        maybeFinish()
      },
      () => {
        dataReady = true
        maybeFinish()
      },
    )
  }

  schedule(() => {
    dataReady = true
    minElapsed = true
    // Started late, the system's sweep may still be moving: it is let finish, though not waited for forever.
    if (stage && !collapseDone)
      schedule(beginFade, minMs)
    else
      beginFade()
    maybeFinish()
  }, Math.max(0, maxMs - (Date.now() - startedAt)))

  return () => {
    cancelled = true
    stage = null
    for (const id of timers)
      clearTimeout(id)
    for (const id of intervals)
      clearInterval(id)
  }
}

export interface LaunchSplashVisualInput {
  phase: LaunchSplashPhase
  collapse: number
  opacity: number
  exit: number
  scheme: 'light' | 'dark'
  backgroundHex: string
  cursorHex?: string
  /** Brand splash color in dark mode `[r, g, b]`. */
  darkStartRgb: readonly [number, number, number]
  /** Brand splash color in light mode `[r, g, b]`. Default deep neutral brand tint. */
  lightStartRgb?: readonly [number, number, number]
  /** Exact CoreText glyph positions & colors for the app wordmark. */
  glyphs: ReadonlyArray<LaunchSplashGlyph>
  iconSize?: number
  stageWidth?: number
  wordmarkStartX?: number
  wordmarkDriftX?: number
  /** Extra px the icon grows symmetrically on exit zoom-dissolve. Default `44`. */
  exitGrowPx?: number
}

/** `intro`: the lockup, then the sweep to the icon. `outro`: the dissolve into the app. */
export type LaunchSplashPart = 'intro' | 'outro'

export interface LaunchSplashTiming {
  holdFullMs: number
  collapseMs: number
  fadeMs: number
}

/** The views at rest, before the system moves them. */
export interface LaunchSplashStill {
  overlayStyle: Record<string, unknown>
  lockupStyle: Record<string, unknown>
  sweepStyle: Record<string, unknown>
  exitLayerStyle: Record<string, unknown>
  wordmarkLeft: number
  shieldStyle: Record<string, unknown>
  iconExitSize: number
  iconExitRadius: number
  glyphStyles: Array<{ color: string, opacity: number }>
  mutedGlyphStyles: Array<{ color: string }>
}

export interface LaunchSplashVisualState {
  visible: boolean
  phase: LaunchSplashPhase
  bgColor: string
  opacity: number
  stageWidth: number
  wordmarkWidth: number
  iconLeft: number
  wordmarkLeft: number
  iconExitSize: number
  iconExitRadius: number
  lockupStyle: Record<string, unknown>
  sweepStyle: Record<string, unknown>
  exitLayerStyle: Record<string, unknown>
  overlayStyle: Record<string, unknown>
  shieldStyle: Record<string, unknown>
  glyphStyles: Array<{ color: string, opacity: number }>
  /** Where the views rest while the system plays `timeline`. */
  still: LaunchSplashStill
  /** One part of the motion, for the views `<NativeLaunchSplash>` names. */
  timeline: (part: LaunchSplashPart, timing: LaunchSplashTiming) => NativeAnimationTimeline
  /** Offers the mounted views; `true` when the system will move them. */
  takeStage: (candidate: LaunchSplashStage) => boolean
  glyphSlotStyle: (index: number) => Record<string, unknown>
  glyphChar: (index: number) => string
  dashboardStyle: (baseStyle: Record<string, unknown>) => Record<string, unknown>
}

interface LaunchSplashMotion {
  iconX: number
  wordmarkX: number
  background: string
  exitSize: number
  exitOpacity: number
  /** How far each glyph is towards its muted colour, and how visible it is. */
  glyphs: Array<{ tint: number, opacity: number }>
}

function launchLayout(input: LaunchSplashVisualInput) {
  const iconSize = input.iconSize ?? 72
  const stageWidth = input.stageWidth ?? 248
  const wordmarkStartX = input.wordmarkStartX ?? 86
  return {
    iconSize,
    stageWidth,
    wordmarkStartX,
    wordmarkWidth: Math.max(120, stageWidth - wordmarkStartX),
    exitGrowPx: input.exitGrowPx ?? 44,
  }
}

function launchBackground(input: LaunchSplashVisualInput, e: number): string {
  const appBg = parseLaunchHexRgb(input.backgroundHex)
  const start = input.scheme === 'dark' ? input.darkStartRgb : (input.lightStartRgb ?? input.darkStartRgb)
  if (e <= 0.001)
    return launchMixHex(start, appBg, 0)
  if (input.scheme === 'dark')
    return launchMixHex(start, appBg, launchSmoothstep(0, 0.85, e))
  const deeper: [number, number, number] = [
    Math.max(0, Math.round(start[0] * 0.42)),
    Math.max(0, Math.round(start[1] * 0.42)),
    Math.max(0, Math.round(start[2] * 0.45)),
  ]
  return e < 0.4
    ? launchMixHex(start, deeper, launchSmoothstep(0, 0.4, e))
    : launchMixHex(deeper, appBg, launchSmoothstep(0.4, 1, e))
}

/** Where everything is at collapse `p` and exit `e`, unrounded: the one description both ways of drawing share. */
function launchMotion(input: LaunchSplashVisualInput, p: number, e: number, place: (x: number) => number = x => x): LaunchSplashMotion {
  const { iconSize, stageWidth, wordmarkStartX, wordmarkWidth, exitGrowPx } = launchLayout(input)
  const iconX = place((stageWidth - iconSize) / 2 * p)
  const wordmarkX = place(wordmarkStartX - (input.wordmarkDriftX ?? 76) * p)
  const iconCenter = iconX + iconSize / 2
  const sweepRamp = launchSmoothstep(0.0, 0.22, p)
  const finalCutoff = 1 - launchSmoothstep(0.76, 0.98, p)
  const globalMist = 1 - launchSmoothstep(0.10, 0.85, p) * 0.56
  const wakeGlobalFade = 1 - launchSmoothstep(0.42, 0.85, p)
  const span = Math.max(96, wordmarkWidth - 40)
  return {
    iconX,
    wordmarkX,
    background: launchBackground(input, e),
    exitSize: iconSize + exitGrowPx * e,
    exitOpacity: Math.max(0, Math.min(1, (1 - e) ** 1.35)),
    glyphs: input.glyphs.map((g) => {
      if (p <= 0.001)
        return { tint: 0, opacity: 1 }
      if (p >= 0.999)
        return { tint: 1, opacity: 0 }
      const delta = wordmarkX + g.cx - iconCenter
      if (delta < 0) {
        const wake = Math.max(0, 0.20 * (1 + delta / 52)) * wakeGlobalFade
        return { tint: 0.88 * sweepRamp, opacity: Math.max(0, wake * finalCutoff) }
      }
      const rightProgress = Math.max(0, Math.min(1, delta / span))
      const tintAmt = (0.28 + (1 - launchSmoothstep(0.05, 0.90, rightProgress)) * 0.62) * sweepRamp
      const gradOpacity = (1 - (1 - (0.30 + 0.70 * rightProgress)) * sweepRamp) * globalMist
      return { tint: tintAmt * 0.82, opacity: Math.max(0, Math.min(1, gradOpacity * finalCutoff)) }
    }),
  }
}

/** A keyframe for each frame of a 120Hz display. */
function launchFrames(ms: number): number[] {
  const count = Math.max(1, Math.min(200, Math.ceil(ms * 120 / 1000)))
  return Array.from({ length: count + 1 }, (_, index) => index / count)
}

/**
 * The same motion as the frames `computeLaunchSplashVisuals` draws, for the system to play. A glyph's
 * change of colour is its muted copy fading in over it: the two together are the mixed colour.
 */
function launchTimeline(input: LaunchSplashVisualInput, part: LaunchSplashPart, timing: LaunchSplashTiming): NativeAnimationTimeline {
  const rest = (target: string, opacity: number) => ({ target, keyframes: [{ offset: 0, opacity }, { offset: 1, opacity }] })
  if (part === 'outro') {
    const { iconSize, exitGrowPx } = launchLayout(input)
    const frames = launchFrames(timing.fadeMs).map(offset => ({ offset, exit: easeOutCubic(offset) }))
      .map(({ offset, exit }) => ({ offset, exit, look: launchMotion(input, 1, exit) }))
    return {
      duration: timing.fadeMs / 1000,
      tracks: [
        rest('launch-lockup', 0),
        rest('launch-sweep', 0),
        { target: 'launch-intro', keyframes: frames.map(({ offset, exit, look }) => ({ offset, opacity: 1 - exit, backgroundColor: look.background })) },
        { target: 'launch-exit', keyframes: frames.map(({ offset, look }) => ({ offset, opacity: look.exitOpacity })) },
        { target: 'launch-exit-icon', keyframes: frames.map(({ offset, look }) => ({ offset, scale: look.exitSize / (iconSize + exitGrowPx) })) },
      ],
    }
  }
  const total = Math.max(1, timing.holdFullMs + timing.collapseMs)
  const handoff = timing.holdFullMs / total
  const frames = launchFrames(timing.collapseMs)
    .map(t => ({ offset: handoff + (1 - handoff) * t, look: launchMotion(input, easeInOutCubic(t), 0) }))
  const start = frames[0]!.look
  return {
    duration: total / 1000,
    tracks: [
      { target: 'launch-lockup', keyframes: [{ offset: handoff, opacity: 1 }, { offset: handoff, opacity: 0 }] },
      { target: 'launch-sweep', keyframes: [{ offset: handoff, opacity: 0 }, { offset: handoff, opacity: 1 }] },
      { target: 'launch-mark', keyframes: frames.map(({ offset, look }) => ({ offset, translateX: look.iconX - start.iconX })) },
      { target: 'launch-wordmark', keyframes: frames.map(({ offset, look }) => ({ offset, translateX: look.wordmarkX - start.wordmarkX })) },
      ...input.glyphs.flatMap((_, index) => {
        const base: NativeAnimationKeyframe[] = []
        const muted: NativeAnimationKeyframe[] = []
        for (const { offset, look } of frames) {
          const { tint, opacity } = look.glyphs[index]!
          const over = tint * opacity
          base.push({ offset, opacity: over < 1 ? opacity * (1 - tint) / (1 - over) : 0 })
          muted.push({ offset, opacity: over })
        }
        return [
          { target: `launch-glyph-${index}`, keyframes: base },
          { target: `launch-glyph-${index}-muted`, keyframes: muted },
        ]
      }),
    ],
  }
}

/**
 * Pure frame computation for `<NativeLaunchSplash>` and custom native hosts.
 * Guarantees:
 *   - Frame-0 shows ONLY the atomic `bundle://launch-lockup.png` image.
 *   - Sweep & exit layers report `display: 'none', opacity: 0` when inactive.
 *   - Dashboard stays hidden during `full`/`collapse` (zero pre-splash flash).
 *   - Background smoothly darkens/converges into `backgroundHex` during exit.
 *   - Exit icon expands symmetrically on all 4 sides via pure flex centering.
 */
export function computeLaunchSplashVisuals(input: LaunchSplashVisualInput): LaunchSplashVisualState {
  const { iconSize, stageWidth, wordmarkStartX, wordmarkWidth, exitGrowPx } = launchLayout(input)
  const p = input.collapse
  const e = input.exit
  const look = launchMotion(input, p, e, Math.round)
  const iconLeft = look.iconX
  const wordmarkLeft = look.wordmarkX
  const bgColor = look.background
  const glyphStyles = input.glyphs.map((g, index) => {
    const { tint, opacity } = look.glyphs[index]!
    return { color: launchMixHex(g.base, g.muted, tint), opacity: Math.round(opacity * 100) / 100 }
  })
  const iconExitSize = Math.round(look.exitSize)
  const iconExitRadius = Math.round(iconExitSize * 0.222)
  const iconExitOpacity = look.exitOpacity
  const stillBackground = launchBackground(input, 0)
  const layer = { display: 'flex', width: stageWidth, height: 84 }
  const showLockup = p === 0
  const showSweep = p > 0 && e === 0
  const showExit = e > 0

  return {
    visible: input.phase !== 'done',
    phase: input.phase,
    bgColor,
    opacity: input.opacity,
    stageWidth,
    wordmarkWidth,
    iconLeft,
    wordmarkLeft,
    iconExitSize,
    iconExitRadius,
    lockupStyle: {
      display: showLockup ? 'flex' : 'none',
      opacity: showLockup ? 1 : 0,
      width: stageWidth,
      height: 84,
    },
    sweepStyle: {
      display: showSweep ? 'flex' : 'none',
      opacity: showSweep ? 1 : 0,
      width: stageWidth,
      height: 84,
    },
    exitLayerStyle: {
      display: showExit ? 'flex' : 'none',
      opacity: showExit ? iconExitOpacity : 0,
    },
    overlayStyle: {
      backgroundColor: bgColor,
      opacity: input.opacity,
      zIndex: 9999,
    },
    shieldStyle: {
      left: iconLeft - 4,
      top: 2,
      zIndex: 2,
      backgroundColor: bgColor,
    },
    glyphStyles,
    still: {
      overlayStyle: { backgroundColor: stillBackground, opacity: 1, zIndex: 9999 },
      lockupStyle: { ...layer, opacity: 1 },
      sweepStyle: { ...layer, opacity: 0 },
      exitLayerStyle: { display: 'flex', opacity: 0 },
      wordmarkLeft: wordmarkStartX,
      shieldStyle: { left: -4, top: 2, zIndex: 2, backgroundColor: stillBackground },
      // Laid out at its largest and scaled down, so it is sharp throughout.
      iconExitSize: iconSize + exitGrowPx,
      iconExitRadius: Math.round((iconSize + exitGrowPx) * 0.222),
      glyphStyles: input.glyphs.map(g => ({ color: launchMixHex(g.base, g.muted, 0), opacity: 1 })),
      mutedGlyphStyles: input.glyphs.map(g => ({ color: launchMixHex(g.base, g.muted, 1) })),
    },
    timeline: (part, timing) => launchTimeline(input, part, timing),
    takeStage: takeLaunchSplashStage,
    glyphSlotStyle(index: number) {
      const g = input.glyphs[index]
      if (!g)
        return { display: 'none', opacity: 0, left: 0 }
      // Where the picture has it, so nothing hops as the moving copy takes over.
      return { display: 'flex', left: g.x - labelInset() }
    },
    glyphChar(index: number) {
      return input.glyphs[index]?.char ?? ''
    },
    dashboardStyle(baseStyle: Record<string, unknown> | string) {
      const hidden = input.phase === 'full' || input.phase === 'collapse'
      if (typeof baseStyle === 'string') {
        const bgMatch = /background-color\s*:\s*([^;]+)/i.exec(baseStyle)
        return {
          ...(bgMatch ? { backgroundColor: bgMatch[1]!.trim() } : {}),
          opacity: hidden ? 0 : 1,
        }
      }
      return {
        ...baseStyle,
        opacity: hidden ? 0 : 1,
      }
    },
  }
}

/** What a brand's splash looks like now. Read inside a derived, so it follows the theme. */
export type LaunchSplashLook = Omit<LaunchSplashVisualInput, 'phase' | 'collapse' | 'opacity' | 'exit'>

export interface LaunchSplashController {
  /** Whether the splash is still on screen. */
  playing: () => boolean
  /** For `<NativeLaunchSplash :splash>`, and the `dashboardStyle` of the page behind it. */
  visuals: () => LaunchSplashVisualState
  /** Call from `onMount`, returning what it returns. Does nothing once this launch has played it. */
  play: (options?: PlayLaunchSplashOptions) => () => void
}

/**
 * The whole launch transition of an app: only the look and what to wait for are the app's.
 *
 * ```ts
 * const launch = useLaunchSplash(() => ({ scheme: scheme(), backgroundHex: theme().backgroundHex, ...BRAND }))
 * const splash = derived(() => launch.visuals())
 * onMount(() => launch.play({ ready: prefetch() }))
 * ```
 */
export function useLaunchSplash(look: () => LaunchSplashLook): LaunchSplashController {
  // A signal of the screen's own runtime: the module's would not redraw it.
  const runtime = globalThis as unknown as { stx?: { state?: typeof moduleState }, window?: { stx?: { state?: typeof moduleState } } }
  const createState = runtime.window?.stx?.state ?? runtime.stx?.state ?? moduleState
  const frame = createState<LaunchSplashFrame>(takeLaunchSplash()
    ? { phase: 'full', collapse: 0, opacity: 1, exit: 0 }
    : { phase: 'done', collapse: 1, opacity: 0, exit: 1 })
  const playing = () => frame().phase !== 'done'
  return {
    playing,
    visuals: () => computeLaunchSplashVisuals({ ...look(), ...frame() }),
    play: options => playing() ? playLaunchSplash(next => frame.set(next), options) : () => {},
  }
}

/**
 * Timezone-safe relative sync timestamp for Craft AppKit / zig-js runtimes,
 * avoiding raw `GMT+0000 (Coordinated Universal Time)` output from `toLocaleTimeString()`.
 */
export function formatRelativeSyncTime(input?: Date | number | string | null): string {
  if (input == null || input === '')
    return 'Just now'
  const ts = input instanceof Date
    ? input.getTime()
    : typeof input === 'number'
      ? input
      : Date.parse(String(input))
  if (!Number.isFinite(ts))
    return 'Just now'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 45)
    return 'Just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60)
    return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24)
    return `${diffHr}h ago`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d ago`
}
