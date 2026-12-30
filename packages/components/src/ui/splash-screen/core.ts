/**
 * Pure splash screen state, timing, session gating, and frameless HTML helper.
 *
 * Shared across web views, native Craft hosts (macOS AppKit, iOS, Android),
 * and desktop launcher scripts. Carries zero DOM or Node dependencies so it
 * can be imported from `@stacksjs/components/splash-screen` anywhere.
 */

export type SplashTone = 'grey' | 'blue' | 'red' | 'orange' | 'yellow' | 'green' | 'indigo' | 'purple' | 'pink' | 'ink'

export const SPLASH_TONES: readonly SplashTone[] = [
  'grey',
  'blue',
  'red',
  'orange',
  'yellow',
  'green',
  'indigo',
  'purple',
  'pink',
  'ink',
] as const

export interface SplashTiming {
  enterDurationMs: number
  holdUntilMs: number
  exitDurationMs: number
  totalDurationMs: number
  reducedHoldUntilMs: number
  reducedExitDurationMs: number
  reducedTotalDurationMs: number
  frameStepMs: number
}

export const SPLASH_TIMING: Readonly<SplashTiming> = {
  enterDurationMs: 260,
  holdUntilMs: 680,
  exitDurationMs: 280,
  totalDurationMs: 960,
  reducedHoldUntilMs: 360,
  reducedExitDurationMs: 180,
  reducedTotalDurationMs: 540,
  frameStepMs: 32,
}

export type SplashStage = 'initial' | 'enter' | 'hold' | 'exit-soft' | 'exit-mid' | 'exit-end' | 'done'
export type SplashDismissReason = 'complete' | 'interaction' | 'suppressed'

export interface SplashStageClasses {
  stage: SplashStage
  overlay: string
  mark: string
  wordmark: string
}

const playedHosts = new WeakSet<object>()
let fallbackNativePlayed = false

/** Resolve a valid splash tone, falling back to `blue`. */
export function resolveSplashTone(value: unknown): SplashTone {
  return typeof value === 'string' && (SPLASH_TONES as readonly string[]).includes(value)
    ? value as SplashTone
    : 'blue'
}

/** Build a sessionStorage key matching the `stx:*` namespace convention. */
export function splashStorageName(key: string): string {
  const clean = String(key || 'app').trim().replace(/^stx:splash:/, '') || 'app'
  return `stx:splash:${clean}`
}

/**
 * Derive a complete timing table when a caller overrides `duration` (ms).
 * Keeps enter/exit transitions snappy while adjusting the hold window.
 */
export function resolveSplashTiming(durationMs?: number): SplashTiming {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0)
    return { ...SPLASH_TIMING }

  const total = Math.max(360, Math.round(durationMs))
  const exit = Math.min(SPLASH_TIMING.exitDurationMs, Math.round(total * 0.3))
  const enter = Math.min(SPLASH_TIMING.enterDurationMs, Math.round((total - exit) * 0.45))
  const holdUntil = Math.max(enter, total - exit)
  const reducedTotal = Math.max(240, Math.min(SPLASH_TIMING.reducedTotalDurationMs, Math.round(total * 0.6)))
  const reducedExit = Math.min(SPLASH_TIMING.reducedExitDurationMs, Math.round(reducedTotal * 0.35))
  const reducedHoldUntil = Math.max(120, reducedTotal - reducedExit)

  return {
    enterDurationMs: enter,
    holdUntilMs: holdUntil,
    exitDurationMs: exit,
    totalDurationMs: total,
    reducedHoldUntilMs: reducedHoldUntil,
    reducedExitDurationMs: reducedExit,
    reducedTotalDurationMs: reducedTotal,
    frameStepMs: SPLASH_TIMING.frameStepMs,
  }
}

export interface ConsumeFreshSplashOptions {
  /** True on a native Craft host (`$native`), false in a browser / WebView. */
  native?: boolean
  /** Craft host object on native runtimes (used as WeakSet identity). */
  host?: object | null
  /** Play only once per process (native) or session (web). Default `true`. */
  once?: boolean
  /** Force display even if already shown or under webdriver automation. */
  force?: boolean
  /** Suppress display completely (e.g. fixture / presentation mode). */
  suppressed?: boolean
  /** Session storage key on web/webview. */
  storageKey?: string
  /** Optional injected storage implementation (defaults to `globalThis.sessionStorage`). */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
  /** Optional URL search string (defaults to `globalThis.location?.search`). */
  search?: string
  /** Optional webdriver flag override (defaults to `globalThis.navigator?.webdriver`). */
  webdriver?: boolean
}

function searchForcesSplash(search?: string): boolean {
  const raw = search ?? (typeof globalThis.location?.search === 'string' ? globalThis.location.search : '')
  if (!raw)
    return false
  try {
    return new URLSearchParams(raw).get('splash') === '1'
  }
  catch {
    return /(?:^|[?&])splash=1(?:&|$)/.test(raw)
  }
}

/**
 * Decide whether the fresh-open splash intro should run and record that it was
 * claimed for the current process (native) or session (web).
 */
export function consumeFreshSplash(options: ConsumeFreshSplashOptions = {}): boolean {
  const forced = options.force === true || (!options.native && searchForcesSplash(options.search))
  if (options.suppressed && !forced)
    return false

  const once = options.once !== false

  if (options.native) {
    if (forced || !once)
      return true
    const host = options.host
    if (host && typeof host === 'object') {
      if (playedHosts.has(host))
        return false
      playedHosts.add(host)
      return true
    }
    if (fallbackNativePlayed)
      return false
    fallbackNativePlayed = true
    return true
  }

  const isWebdriver = options.webdriver ?? Boolean((globalThis.navigator as { webdriver?: boolean } | undefined)?.webdriver)
  if (isWebdriver && !forced)
    return false

  if (forced || !once)
    return true

  const key = splashStorageName(options.storageKey || 'app')
  const store = options.storage !== undefined
    ? options.storage
    : (typeof globalThis.sessionStorage !== 'undefined' ? globalThis.sessionStorage : null)

  if (!store)
    return true

  try {
    if (store.getItem(key) === '1')
      return false
    store.setItem(key, '1')
  }
  catch {
    // Private browsing or blocked storage falls back to showing once in-memory.
  }
  return true
}

/** Reset process-scoped native splash tracking for isolated unit tests. */
export function resetFreshSplashForTests(host?: object | null): void {
  fallbackNativePlayed = false
  if (host && typeof host === 'object')
    playedHosts.delete(host)
}

/** Detect reduced-motion preference on both Craft native hosts and browsers. */
export function prefersReducedSplashMotion(host?: Record<string, any> | null): boolean {
  if (host?.accessibility?.reduceMotion === true || host?.accessibility?.isReduceMotionEnabled === true)
    return true
  if (typeof globalThis.matchMedia === 'function') {
    try {
      return globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
    }
    catch {
      return false
    }
  }
  return false
}

/**
 * Compute deterministic utility classes for each stage of the splash intro on
 * native Craft hosts (iOS, Android, macOS AppKit).
 */
export function splashStageClasses(
  elapsedMs: number,
  reducedMotion = false,
  timing: SplashTiming = SPLASH_TIMING,
): SplashStageClasses {
  const t = Math.max(0, elapsedMs)

  if (reducedMotion) {
    if (t >= timing.reducedTotalDurationMs) {
      return {
        stage: 'done',
        overlay: 'opacity-0',
        mark: 'opacity-0',
        wordmark: 'opacity-0',
      }
    }
    if (t >= timing.reducedHoldUntilMs) {
      const progress = (t - timing.reducedHoldUntilMs) / Math.max(1, timing.reducedExitDurationMs)
      const stage: SplashStage = progress < 0.34 ? 'exit-soft' : progress < 0.67 ? 'exit-mid' : 'exit-end'
      const overlay = stage === 'exit-soft' ? 'opacity-70' : stage === 'exit-mid' ? 'opacity-35' : 'opacity-10'
      return {
        stage,
        overlay,
        mark: 'opacity-100',
        wordmark: 'opacity-100',
      }
    }
    return {
      stage: 'hold',
      overlay: 'opacity-100',
      mark: 'opacity-100',
      wordmark: 'opacity-100',
    }
  }

  if (t >= timing.totalDurationMs) {
    return {
      stage: 'done',
      overlay: 'opacity-0',
      mark: 'opacity-0 -translate-y-2',
      wordmark: 'opacity-0 -translate-y-1',
    }
  }

  if (t < Math.min(60, timing.enterDurationMs)) {
    return {
      stage: 'initial',
      overlay: 'opacity-100',
      mark: 'opacity-90 translate-y-1',
      wordmark: 'opacity-0 translate-y-3',
    }
  }

  if (t < timing.enterDurationMs) {
    return {
      stage: 'enter',
      overlay: 'opacity-100',
      mark: 'opacity-100 translate-y-0',
      wordmark: 'opacity-70 translate-y-1',
    }
  }

  if (t < timing.holdUntilMs) {
    return {
      stage: 'hold',
      overlay: 'opacity-100',
      mark: 'opacity-100 translate-y-0',
      wordmark: 'opacity-100 translate-y-0',
    }
  }

  const exitProgress = (t - timing.holdUntilMs) / Math.max(1, timing.exitDurationMs)
  if (exitProgress < 0.34) {
    return {
      stage: 'exit-soft',
      overlay: 'opacity-80',
      mark: 'opacity-95 -translate-y-0.5',
      wordmark: 'opacity-80 -translate-y-0.5',
    }
  }
  if (exitProgress < 0.67) {
    return {
      stage: 'exit-mid',
      overlay: 'opacity-40',
      mark: 'opacity-70 -translate-y-1',
      wordmark: 'opacity-45 -translate-y-1',
    }
  }
  return {
    stage: 'exit-end',
    overlay: 'opacity-10',
    mark: 'opacity-30 -translate-y-2',
    wordmark: 'opacity-15 -translate-y-1',
  }
}

export interface SplashTimelineOptions {
  reducedMotion?: boolean
  timing?: SplashTiming
  onStage: (classes: SplashStageClasses) => void
  onDone: () => void
  now?: () => number
}

/**
 * Drive the splash intro stage timeline and return a stop/cleanup callback.
 */
export function startSplashTimeline(options: SplashTimelineOptions): () => void {
  const reducedMotion = options.reducedMotion === true
  const timing = options.timing ?? SPLASH_TIMING
  const now = options.now ?? (() => Date.now())
  const startedAt = now()
  let stopped = false
  let lastStage: SplashStage | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const emitIfChanged = (elapsedMs: number): SplashStageClasses => {
    const next = splashStageClasses(elapsedMs, reducedMotion, timing)
    if (next.stage !== lastStage) {
      lastStage = next.stage
      options.onStage(next)
    }
    return next
  }

  const step = () => {
    if (stopped)
      return
    const next = emitIfChanged(now() - startedAt)
    if (next.stage === 'done') {
      stopped = true
      clear()
      options.onDone()
      return
    }
    timer = setTimeout(step, timing.frameStepMs)
  }

  emitIfChanged(0)
  timer = setTimeout(step, timing.frameStepMs)

  return () => {
    stopped = true
    clear()
  }
}

export interface FramelessSplashOptions {
  /** App name displayed beneath the icon. */
  title: string
  /** Optional subtitle or live boot status sentence. */
  subtitle?: string
  /** Optional version string rendered in a subtle pill (e.g. `1.3.0`). */
  version?: string
  /** Optional privacy or footer caption at the bottom. */
  caption?: string
  /** Named macOS tone for the brand tile and progress bar. Default `blue`. */
  tone?: SplashTone
  /** Optional custom gradient start hex for the brand tile and progress bar. */
  accentFrom?: string
  /** Optional custom gradient end hex for the brand tile and progress bar. */
  accentTo?: string
  /** Optional trusted inline SVG markup placed inside the brand squircle tile. */
  iconSvg?: string
  /** Show the animated indeterminate progress bar. Default `true`. */
  progress?: boolean
  /** Enable translucent macOS window-material background styling. Default `false`. */
  vibrant?: boolean
}

const FRAMELESS_TONE_GRADIENTS: Readonly<Record<SplashTone, readonly [string, string]>> = {
  grey: ['#98989d', '#636366'],
  blue: ['#2287f8', '#0058b8'],
  red: ['#ff453a', '#c9231a'],
  orange: ['#ff9f0a', '#d95d16'],
  yellow: ['#ffd60a', '#d49b00'],
  green: ['#34c759', '#1e7e38'],
  indigo: ['#5e5ce6', '#3d3ab8'],
  purple: ['#bf5af2', '#8932b8'],
  pink: ['#ff375f', '#c91b42'],
  ink: ['#3a3a3c', '#1c1c1e'],
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;')
}

/**
 * Render a self-contained HTML document for a Craft frameless desktop splash
 * window (`--frameless --html-file`). Contains zero external URLs or scripts
 * so first paint is immediate while a local agent or backend boots.
 */
export function renderFramelessSplashHtml(options: FramelessSplashOptions): string {
  const title = (options.title || 'App').trim()
  const subtitle = (options.subtitle ?? 'Starting...').trim()
  const version = (options.version ?? '').trim()
  const caption = (options.caption ?? '').trim()
  const tone = resolveSplashTone(options.tone)
  const [defaultFrom, defaultTo] = FRAMELESS_TONE_GRADIENTS[tone]
  const accentFrom = options.accentFrom || defaultFrom
  const accentTo = options.accentTo || defaultTo
  const showProgress = options.progress !== false
  const vibrantAttr = options.vibrant ? ' data-vibrant="true"' : ''

  const versionMarkup = version
    ? `<span class="version">v${escapeHtml(version.replace(/^v/i, ''))}</span>`
    : ''
  const subtitleMarkup = subtitle
    ? `<p class="status">${escapeHtml(subtitle)}</p>`
    : ''
  const progressMarkup = showProgress
    ? '<div class="progress-wrap" aria-hidden="true"><div class="progress-bar"></div></div>'
    : ''
  const captionMarkup = caption
    ? `<p class="caption">${escapeHtml(caption)}</p>`
    : ''

  const monogram = escapeHtml(title.slice(0, 1).toUpperCase() || 'A')
  const iconContent = options.iconSvg?.trim()
    ? options.iconSvg
    : `<span class="monogram">${monogram}</span>`

  return `<!DOCTYPE html>
<html lang="en"${vibrantAttr}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f6f7;
    --bg-vibrant: rgba(246, 246, 247, 0.72);
    --fg: rgba(0, 0, 0, 0.86);
    --fg-muted: rgba(0, 0, 0, 0.54);
    --fg-subtle: rgba(0, 0, 0, 0.42);
    --pill-bg: rgba(0, 0, 0, 0.06);
    --pill-fg: rgba(0, 0, 0, 0.62);
    --track: rgba(0, 0, 0, 0.09);
    --border: rgba(0, 0, 0, 0.08);
    --accent-a: ${escapeHtml(accentFrom)};
    --accent-b: ${escapeHtml(accentTo)};
    --icon-shadow: 0 12px 28px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0, 0, 0, 0.1);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #1e1e20;
      --bg-vibrant: rgba(30, 30, 32, 0.72);
      --fg: rgba(255, 255, 255, 0.88);
      --fg-muted: rgba(255, 255, 255, 0.58);
      --fg-subtle: rgba(255, 255, 255, 0.42);
      --pill-bg: rgba(255, 255, 255, 0.1);
      --pill-fg: rgba(255, 255, 255, 0.74);
      --track: rgba(255, 255, 255, 0.12);
      --border: rgba(255, 255, 255, 0.1);
      --icon-shadow: 0 14px 32px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.28);
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    user-select: none;
    -webkit-user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
    background: var(--bg);
    color: var(--fg);
  }
  :root[data-vibrant='true'][data-craft-native-sidebar] {
    background: transparent;
  }
  :root[data-vibrant='true'][data-craft-native-sidebar] body {
    background: var(--bg-vibrant);
  }
  .splash {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 28px 32px 24px;
    border-radius: 20px;
    border: 1px solid var(--border);
    -webkit-app-region: drag;
  }
  .brand-icon {
    width: 78px;
    height: 78px;
    border-radius: 19px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(155deg, var(--accent-a) 0%, var(--accent-b) 100%);
    box-shadow: var(--icon-shadow), inset 0 1px 0 rgba(255, 255, 255, 0.24);
    color: #ffffff;
    animation: splash-pop 380ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .monogram {
    font-size: 34px;
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1;
  }
  .title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 18px;
    animation: splash-rise 420ms 60ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .title {
    margin: 0;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.025em;
    line-height: 1.15;
  }
  .version {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    background: var(--pill-bg);
    color: var(--pill-fg);
  }
  .status {
    margin: 7px 0 0;
    font-size: 12.5px;
    color: var(--fg-muted);
    letter-spacing: -0.005em;
    animation: splash-rise 420ms 110ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .progress-wrap {
    margin-top: 20px;
    width: 176px;
    height: 4px;
    border-radius: 999px;
    background: var(--track);
    overflow: hidden;
    animation: splash-rise 420ms 140ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  .progress-bar {
    width: 44%;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--accent-a), var(--accent-b));
    animation: splash-sweep 1.35s cubic-bezier(0.45, 0.05, 0.55, 0.95) infinite;
  }
  .caption {
    margin: 16px 0 0;
    font-size: 11px;
    color: var(--fg-subtle);
    letter-spacing: 0.005em;
    animation: splash-rise 420ms 170ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  @keyframes splash-pop {
    from { opacity: 0; transform: scale(0.92) translateY(6px); }
    to { opacity: 1; transform: scale(1) translateY(0); }
  }
  @keyframes splash-rise {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @keyframes splash-sweep {
    0% { transform: translateX(-110%); }
    100% { transform: translateX(340%); }
  }
  @media (prefers-reduced-motion: reduce) {
    .brand-icon, .title-row, .status, .progress-wrap, .caption { animation: none; }
    .progress-bar { width: 65%; animation: none; }
  }
</style>
</head>
<body>
  <main class="splash" role="status" aria-live="polite" aria-label="${escapeHtml(title)} is starting">
    <div class="brand-icon" aria-hidden="true">${iconContent}</div>
    <div class="title-row">
      <h1 class="title">${escapeHtml(title)}</h1>
      ${versionMarkup}
    </div>
    ${subtitleMarkup}
    ${progressMarkup}
    ${captionMarkup}
  </main>
</body>
</html>`
}
