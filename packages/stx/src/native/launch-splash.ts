import { usePreferredReducedMotion } from '../composables/use-media-query'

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

export interface PlayLaunchSplashOptions {
  /** Prefetch promise to wait for (capped by `maxDurationMs`) before exiting. */
  ready?: Promise<unknown> | null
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
 * Play the Polymarket-style native launch splash choreography at ~60fps:
 *   1. `full`     (0 -> holdFullMs):      Atomic `bundle://launch-lockup.png` dead center.
 *   2. `collapse` (holdFullMs -> +660ms): AppIcon sweeps right across CoreText-aligned glyphs
 *                                         with velvety mist dissolve & left-to-right gradient.
 *   3. `icon`     (-> minDurationMs):     Dead-center AppIcon holds while prefetch settles.
 *   4. `fade`     (+390ms):               Symmetric 4-sided zoom-dissolve darkening into theme bg.
 */
export function playLaunchSplash(
  update: (frame: LaunchSplashFrame) => void,
  options: PlayLaunchSplashOptions = {},
): () => void {
  const reduced = Boolean(usePreferredReducedMotion()?.matches)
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
    runTween(
      fadeMs,
      (p) => {
        const eased = easeOutCubic(p)
        emit({ phase: 'fade', collapse: 1, opacity: 1 - eased, exit: eased })
      },
      () => emit({ phase: 'done', collapse: 1, opacity: 0, exit: 1 }),
    )
  }

  let collapseDone = false
  let minElapsed = false
  let dataReady = !options.ready

  const maybeFinish = () => {
    if (collapseDone && minElapsed && dataReady)
      beginFade()
  }

  if (reduced) {
    collapseDone = true
    emit({ phase: 'icon', collapse: 1, opacity: 1, exit: 0 })
  }
  else {
    emit({ phase: 'full', collapse: 0, opacity: 1, exit: 0 })
    schedule(() => {
      if (fading)
        return
      emit({ phase: 'collapse', collapse: 0, opacity: 1, exit: 0 })
      runTween(
        collapseMs,
        p => emit({ phase: 'collapse', collapse: easeInOutCubic(p), opacity: 1, exit: 0 }),
        () => {
          collapseDone = true
          if (!fading)
            emit({ phase: 'icon', collapse: 1, opacity: 1, exit: 0 })
          maybeFinish()
        },
      )
    }, holdFullMs)
  }

  schedule(() => {
    minElapsed = true
    maybeFinish()
  }, minMs)

  if (options.ready) {
    Promise.resolve(options.ready).then(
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
    collapseDone = true
    dataReady = true
    minElapsed = true
    beginFade()
  }, Math.max(0, maxMs - (Date.now() - startedAt)))

  return () => {
    cancelled = true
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
  glyphSlotStyle: (index: number) => Record<string, unknown>
  glyphChar: (index: number) => string
  dashboardStyle: (baseStyle: Record<string, unknown>) => Record<string, unknown>
}

export const LAUNCH_SPLASH_MAX_GLYPHS = 12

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
  const iconSize = input.iconSize ?? 72
  const stageWidth = input.stageWidth ?? 248
  const wordmarkStartX = input.wordmarkStartX ?? 86
  const wordmarkDriftX = input.wordmarkDriftX ?? 76
  const exitGrowPx = input.exitGrowPx ?? 44
  const wordmarkWidth = Math.max(120, stageWidth - wordmarkStartX)
  const iconEndX = (stageWidth - iconSize) / 2
  const p = input.collapse
  const e = input.exit

  const iconLeft = Math.round(iconEndX * p)
  const wordmarkLeft = Math.round(wordmarkStartX - wordmarkDriftX * p)
  const appBg = parseLaunchHexRgb(input.backgroundHex)
  const startRgb: readonly [number, number, number] = input.scheme === 'dark'
    ? input.darkStartRgb
    : (input.lightStartRgb ?? input.darkStartRgb)

  let bgColor: string
  if (e <= 0.001) {
    bgColor = launchMixHex(startRgb, appBg, 0)
  }
  else if (input.scheme === 'dark') {
    bgColor = launchMixHex(startRgb, appBg, launchSmoothstep(0, 0.85, e))
  }
  else if (e < 0.4) {
    const deeper: [number, number, number] = [
      Math.max(0, Math.round(startRgb[0] * 0.42)),
      Math.max(0, Math.round(startRgb[1] * 0.42)),
      Math.max(0, Math.round(startRgb[2] * 0.45)),
    ]
    bgColor = launchMixHex(startRgb, deeper, launchSmoothstep(0, 0.4, e))
  }
  else {
    const deeper: [number, number, number] = [
      Math.max(0, Math.round(startRgb[0] * 0.42)),
      Math.max(0, Math.round(startRgb[1] * 0.42)),
      Math.max(0, Math.round(startRgb[2] * 0.45)),
    ]
    bgColor = launchMixHex(deeper, appBg, launchSmoothstep(0.4, 1, e))
  }

  const iconCenter = iconLeft + iconSize / 2
  const sweepRamp = launchSmoothstep(0.0, 0.22, p)
  const finalCutoff = 1 - launchSmoothstep(0.76, 0.98, p)
  const globalMist = 1 - launchSmoothstep(0.10, 0.85, p) * 0.56
  const wakeGlobalFade = 1 - launchSmoothstep(0.42, 0.85, p)
  const span = Math.max(96, wordmarkWidth - 40)

  const glyphStyles = input.glyphs.map((g) => {
    if (p <= 0.001)
      return { color: launchMixHex(g.base, g.muted, 0), opacity: 1 }
    if (p >= 0.999)
      return { color: launchMixHex(g.muted, g.base, 0), opacity: 0 }
    const letterX = wordmarkLeft + g.cx
    const delta = letterX - iconCenter
    if (delta < 0) {
      const wake = Math.max(0, 0.20 * (1 + delta / 52)) * wakeGlobalFade
      return {
        color: launchMixHex(g.base, g.muted, 0.88 * sweepRamp),
        opacity: Math.round(Math.max(0, wake * finalCutoff) * 100) / 100,
      }
    }
    const rightProgress = Math.max(0, Math.min(1, delta / span))
    const tintAmt = (0.28 + (1 - launchSmoothstep(0.05, 0.90, rightProgress)) * 0.62) * sweepRamp
    const gradOpacity = (1 - (1 - (0.30 + 0.70 * rightProgress)) * sweepRamp) * globalMist
    return {
      color: launchMixHex(g.base, g.muted, tintAmt * 0.82),
      opacity: Math.round(Math.max(0, Math.min(1, gradOpacity * finalCutoff)) * 100) / 100,
    }
  })

  const iconExitSize = Math.round(iconSize + exitGrowPx * e)
  const iconExitRadius = Math.round(iconExitSize * 0.222)
  const iconExitOpacity = Math.max(0, Math.min(1, (1 - e) ** 1.35))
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
    glyphSlotStyle(index: number) {
      const g = input.glyphs[index]
      if (!g)
        return { display: 'none', opacity: 0, left: 0 }
      return { display: 'flex', left: g.x }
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
