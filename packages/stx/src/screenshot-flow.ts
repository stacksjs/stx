/**
 * Screenshot flows: one browser session walked through a user story.
 *
 * `captureScreenshot` answers "what does this URL look like". Most of an
 * application is not reachable that way: the screen worth documenting sits
 * behind a sign-in, a filled form, an open drawer. A flow is the list of things
 * a person does to get there (go, click, fill, wait) with a `shot` wherever the
 * screen is worth keeping, all in one `Bun.WebView` so cookies and storage
 * carry from step to step the way they do in a browser.
 *
 * A flow is strict by default. A step that cannot be performed (the button is
 * not there, the text never appears) fails the flow rather than photographing
 * whatever happens to be on screen, and anything the page itself reported while
 * the flow ran (an uncaught error, a rejected promise, a `console.error`, a
 * request answered 4xx/5xx) is returned with the shot it happened before. So
 * the same file that produces documentation screenshots is also a check that
 * the story still works.
 */

import { WebView } from 'bun'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'

/** WebView viewport dimensions are clamped to [1, 16384] by Bun. */
const MAX_DIMENSION = 16384

export interface FlowViewport {
  width: number
  height: number
}

interface StepBase {
  /** Override the flow's per-step timeout for this step, in ms. */
  timeoutMs?: number
}

/** Load a URL. Relative paths resolve against the flow's `baseUrl`. */
export interface GotoStep extends StepBase { goto: string }
/** Click the element matching a CSS selector, once it is actionable. */
export interface ClickStep extends StepBase { click: string }
/**
 * Replace a field's value by typing into it, so `input` handlers run exactly
 * as they would for a person. A `<select>` is set to the option whose value or
 * label matches.
 */
export interface FillStep extends StepBase { fill: string, value: string }
/** Press a key (`Enter`, `Escape`, `Tab`, ...) in the focused element. */
export interface PressStep extends StepBase { press: string }
/** Scroll the element matching a selector into view. */
export interface ScrollToStep extends StepBase { scrollTo: string }
/** Wait until an element matching the selector is rendered and visible. */
export interface WaitForStep extends StepBase { waitFor: string }
/** Wait until no element matching the selector is visible any more. */
export interface WaitForGoneStep extends StepBase { waitForGone: string }
/** Wait until the page's visible text contains this string. */
export interface WaitForTextStep extends StepBase { waitForText: string }
/** Wait until a JavaScript expression evaluated in the page is truthy. */
export interface WaitUntilStep extends StepBase { waitUntil: string }
/**
 * Wait until the page has gone quiet: no request in flight and no change to
 * the document for this many milliseconds (`true` means 500). This is the wait
 * for "the page has finished arriving" when there is no one element to name:
 * hydration has run, the lists it asked for have been drawn.
 */
export interface WaitForIdleStep extends StepBase { waitForIdle: true | number }
/** Wait a fixed number of milliseconds. Prefer the conditional waits. */
export interface WaitStep extends StepBase { wait: number }
/** Evaluate a JavaScript expression in the page (awaited if it is a promise). */
export interface EvaluateStep extends StepBase { evaluate: string }
/** Capture the screen. `shot` is the file name, without extension. */
export interface ShotStep extends StepBase {
  shot: string
  /** A human title for the screen, carried into the result and manifest. */
  title?: string
  /** A sentence about what the screen shows, carried into the result. */
  caption?: string
  /** Capture the whole scrollable page instead of the viewport. */
  fullPage?: boolean
}

export type FlowStep
  = | GotoStep
    | ClickStep
    | FillStep
    | PressStep
    | ScrollToStep
    | WaitForStep
    | WaitForGoneStep
    | WaitForTextStep
    | WaitUntilStep
    | WaitForIdleStep
    | WaitStep
    | EvaluateStep
    | ShotStep

export interface ScreenshotFlow {
  /** Identifies the flow; also the directory its shots are written to. */
  name: string
  /** A human title, carried into the result and manifest. */
  title?: string
  /** What this flow demonstrates, carried into the result and manifest. */
  description?: string
  /** Origin that relative `goto` paths resolve against. */
  baseUrl?: string
  /** Viewport for this flow. @default the options' viewport */
  viewport?: FlowViewport
  steps: FlowStep[]
}

export interface FlowOptions {
  /** Origin that relative `goto` paths resolve against. */
  baseUrl?: string
  /** Viewport in CSS px. @default { width: 1280, height: 800 } */
  viewport?: FlowViewport
  /** How long any one step may take, in ms. @default 15000 */
  timeoutMs?: number
  /** Extra quiet time before each shot, after the page has settled. @default 150 */
  settleMs?: number
  /** Image format. @default 'png' */
  format?: 'png' | 'jpeg' | 'webp'
  /** Encoder quality for `jpeg` and `webp`, 0 to 100. */
  quality?: number
  /**
   * WebView backend. macOS defaults to system WebKit; everywhere else to
   * 'chrome', as `Bun.WebView` does.
   *
   * The two differ in how much of a page they can watch. Chrome is observed
   * over the DevTools protocol from the first byte: every response, every
   * uncaught error, including the ones a page produces while it loads. WebKit
   * has no such channel, so problems are collected by a script installed once
   * the document has loaded, and whatever went wrong before that is not seen.
   * Use Chrome when the flow is a check and not only a camera.
   */
  backend?: FlowBackend
  /**
   * Emulate `prefers-color-scheme`. Chrome backend only; WebKit follows the
   * system appearance and the flow fails rather than capture the wrong theme.
   */
  colorScheme?: 'light' | 'dark'
  /**
   * Device pixel ratio of the captured image. Chrome backend only; WebKit
   * renders at the display's own ratio. @default the backend's own
   */
  scale?: number
  /**
   * Fail the flow when the page reports a problem (uncaught error, rejected
   * promise, `console.error`, a 4xx/5xx response). When false, problems are
   * still collected and returned. @default false
   */
  failOnProblems?: boolean
  /** Decide which reported problems count. Return false to drop one. */
  ignoreProblem?: (problem: FlowProblem) => boolean
  /** Called after each shot is written. */
  onShot?: (shot: FlowShot, flow: ScreenshotFlow) => void
}

export type FlowBackend
  = | 'webkit'
    | 'chrome'
    | { type: 'webkit' }
    | { type: 'chrome', path?: string, argv?: string[] }

export interface FlowProblem {
  kind: 'error' | 'rejection' | 'console' | 'http'
  message: string
  /** The page URL when the problem was reported. */
  url: string
}

export interface FlowShot {
  name: string
  title?: string
  caption?: string
  /** Where the image was written. */
  output: string
  bytes: number
  /** The page URL at the moment of capture. */
  url: string
  /** Viewport the image was captured at, in CSS px. */
  width: number
  height: number
  /** Problems the page reported since the previous shot. */
  problems: FlowProblem[]
}

export interface FlowResult {
  name: string
  title?: string
  description?: string
  viewport: FlowViewport
  shots: FlowShot[]
  /** Every problem reported during the flow, including after the last shot. */
  problems: FlowProblem[]
  durationMs: number
}

/** A step could not be performed, or the page reported problems in strict mode. */
export class FlowError extends Error {
  constructor(
    message: string,
    readonly flow: string,
    /** Zero-based index of the failing step, or -1 when not about one step. */
    readonly stepIndex: number,
    readonly problems: FlowProblem[] = [],
  ) {
    super(message)
    this.name = 'FlowError'
  }
}

/**
 * Chromium builds Bun's own detection does not look for. Returned only when
 * nothing has said where Chrome is, so `BUN_CHROME_PATH` and an explicit
 * `path` always win.
 */
const EXTRA_CHROME_PATHS = [
  '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
]
const STANDARD_CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]

/** The backend to hand `Bun.WebView`, and whether it speaks the DevTools protocol. */
export function resolveFlowBackend(backend: FlowBackend | undefined, env: Record<string, string | undefined> = process.env, platform: string = process.platform): { backend: unknown, chrome: boolean } {
  // Bun's default is system WebKit on macOS and Chrome everywhere else. That
  // Chrome is one browser per process whose views share a profile, so it has
  // to be known as Chrome here: otherwise a flow is never cleared and starts
  // signed in as whoever the previous flow in the process was.
  if (backend === undefined) {
    if (platform === 'darwin')
      return { backend: undefined, chrome: false }
    backend = 'chrome'
  }
  const type = typeof backend === 'string' ? backend : backend.type
  if (type !== 'chrome')
    return { backend, chrome: false }

  const given = typeof backend === 'string' ? {} : backend
  // A flow is unattended: never attach to a Chrome somebody is browsing with.
  const spawn: { type: 'chrome', url: false, path?: string, argv?: string[] } = { type: 'chrome', url: false, ...given }
  if (platform !== 'darwin' || spawn.path || env.BUN_CHROME_PATH || STANDARD_CHROME_PATHS.some(candidate => existsSync(candidate)))
    return { backend: spawn, chrome: true }
  const found = EXTRA_CHROME_PATHS.find(candidate => existsSync(candidate))
  return { backend: found ? { ...spawn, path: found } : spawn, chrome: true }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Installed in the page before every step. Idempotent, so a full page load
 * (which discards it) and a client-side navigation (which keeps it) both end
 * with exactly one copy.
 */
const PROBLEM_HOOK = `(() => {
  if (window.__stxFlow) return true
  const problems = []
  // activity counts every start and every finish, so a wait can tell a
  // request that came and went inside its quiet window from none at all.
  const state = { problems, inflight: 0, activity: 0 }
  window.__stxFlow = state
  const push = (kind, message) => problems.push({ kind, message: String(message).slice(0, 500), url: location.href })
  addEventListener('error', (event) => {
    const target = event.target
    if (target && target !== window && (target.src || target.href))
      push('http', 'failed to load ' + (target.src || target.href))
    else
      push('error', event.message || 'error')
  }, true)
  addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    push('rejection', (reason && (reason.stack || reason.message)) || reason)
  })
  const nativeFetch = window.fetch
  if (typeof nativeFetch === 'function') {
    window.fetch = async function (...args) {
      state.inflight++
      state.activity++
      try {
        const response = await nativeFetch.apply(this, args)
        if (response.status >= 400) {
          const input = args[0]
          const method = (args[1] && args[1].method) || (input && input.method) || 'GET'
          push('http', method + ' ' + ((input && input.url) || input) + ' answered ' + response.status)
        }
        return response
      }
      finally {
        state.inflight--
        state.activity++
      }
    }
  }
  return true
})()`

const DRAIN_PROBLEMS = `(() => {
  const flow = window.__stxFlow
  if (!flow) return '[]'
  return JSON.stringify(flow.problems.splice(0))
})()`

/** Fonts loaded, images in view decoded, and a frame painted since. */
const SETTLED = `(async () => {
  const frame = () => new Promise(resolve => {
    let done = false
    const finish = () => { if (!done) { done = true; resolve() } }
    requestAnimationFrame(() => requestAnimationFrame(finish))
    setTimeout(finish, 120)
  })
  if (document.fonts && document.fonts.status !== 'loaded')
    await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 3000))])
  const pending = [...document.images].filter((image) => {
    if (image.complete) return false
    const box = image.getBoundingClientRect()
    return box.width > 0 && box.bottom > 0 && box.top < innerHeight
  })
  await Promise.race([
    Promise.all(pending.map(image => new Promise((resolve) => {
      image.addEventListener('load', resolve, { once: true })
      image.addEventListener('error', resolve, { once: true })
    }))),
    new Promise(resolve => setTimeout(resolve, 5000)),
  ])
  await frame()
  return true
})()`

/** Resolves true once the document has not changed for `quietMs`. */
function domQuietExpression(quietMs: number): string {
  return `new Promise((resolve) => {
    let timer = setTimeout(done, ${quietMs})
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, ${quietMs}) })
    function done() { observer.disconnect(); resolve(true) }
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  })`
}

function visibleExpression(selector: string): string {
  return `(() => {
    for (const element of document.querySelectorAll(${JSON.stringify(selector)})) {
      const box = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      if (box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none')
        return true
    }
    return false
  })()`
}

/** Describe a step the way it was written, for error messages. */
export function describeStep(step: FlowStep): string {
  const [verb] = Object.keys(step).filter(key => key !== 'timeoutMs' && key !== 'value' && key !== 'title' && key !== 'caption' && key !== 'fullPage')
  const subject = (step as unknown as Record<string, unknown>)[verb as string]
  return `${verb} ${typeof subject === 'string' ? JSON.stringify(subject) : String(subject)}`
}

function resolveUrl(target: string, baseUrl: string | undefined): string {
  if (/^[a-z][a-z\d+.-]*:/i.test(target))
    return target
  if (!baseUrl)
    throw new Error(`"${target}" is a relative URL and the flow has no baseUrl`)
  return new URL(target, baseUrl).href
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not finish within ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  }
  finally {
    if (timer)
      clearTimeout(timer)
  }
}

/** Poll a page expression until it is truthy. Rejects at the deadline. */
async function waitUntil(view: any, expression: string, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      if (await view.evaluate(expression))
        return
      lastError = undefined
    }
    catch (error) {
      // The page may be between documents; keep polling until the deadline.
      lastError = error
    }
    await sleep(50)
  }
  const detail = lastError instanceof Error ? ` (${lastError.message})` : ''
  throw new Error(`${what} within ${timeoutMs}ms${detail}`)
}

async function fill(view: any, selector: string, value: string, timeoutMs: number): Promise<void> {
  await waitUntil(view, visibleExpression(selector), timeoutMs, `no visible element matched ${JSON.stringify(selector)}`)

  // A <select> has no text to type: choose the option and say so the way the
  // browser would.
  const selected = await view.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    if (!(element instanceof HTMLSelectElement)) return 'not-a-select'
    const wanted = ${JSON.stringify(value)}
    const option = [...element.options].find(o => o.value === wanted) || [...element.options].find(o => o.label.trim() === wanted)
    if (!option) return 'no-option'
    element.value = option.value
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
    return 'selected'
  })()`)
  if (selected === 'selected')
    return
  if (selected === 'no-option')
    throw new Error(`${JSON.stringify(selector)} has no option ${JSON.stringify(value)}`)

  await view.click(selector, { timeout: timeoutMs })
  const hadValue = await view.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    element.focus()
    if (typeof element.select === 'function') element.select()
    return String(element.value ?? '').length > 0
  })()`)
  if (hadValue)
    await view.press('Backspace')
  if (value)
    await view.type(value)
}

async function measureFullHeight(view: any): Promise<number> {
  const height = await view.evaluate(
    'Math.ceil(Math.max('
    + 'document.documentElement.scrollHeight, document.documentElement.offsetHeight, '
    + 'document.body ? document.body.scrollHeight : 0, document.body ? document.body.offsetHeight : 0))',
  )
  return typeof height === 'number' && Number.isFinite(height) && height > 0 ? Math.min(height, MAX_DIMENSION) : 0
}

/**
 * Walk one flow in a fresh browser session, writing each shot to
 * `<outDir>/<flow.name>/<shot>.<format>`.
 */
export async function captureFlow(flow: ScreenshotFlow, outDir: string, opts: FlowOptions = {}): Promise<FlowResult> {
  const viewport = flow.viewport ?? opts.viewport ?? { width: 1280, height: 800 }
  const width = Math.min(viewport.width, MAX_DIMENSION)
  const height = Math.min(viewport.height, MAX_DIMENSION)
  const baseUrl = flow.baseUrl ?? opts.baseUrl
  const defaultTimeout = opts.timeoutMs ?? 15000
  const settleMs = opts.settleMs ?? 150
  const format = opts.format ?? 'png'
  const started = Date.now()

  const counts = (problem: FlowProblem): boolean => opts.ignoreProblem ? opts.ignoreProblem(problem) !== false : true
  const consoleProblems: FlowProblem[] = []
  let currentUrl = ''

  const { backend, chrome } = resolveFlowBackend(opts.backend)
  if (!chrome && opts.colorScheme)
    throw new FlowError(`${flow.name}: colorScheme needs backend: 'chrome'; WebKit follows the system appearance`, flow.name, -1)
  if (!chrome && opts.scale !== undefined)
    throw new FlowError(`${flow.name}: scale needs backend: 'chrome'; WebKit renders at the display's own ratio`, flow.name, -1)

  const protocolProblems: FlowProblem[] = []
  /** Requests Chrome has sent and not yet finished, by protocol id. */
  const inflight = new Set<string>()
  const requestNames = new Map<string, string>()
  // Every request that started or finished, as the page-side hook counts them.
  let networkActivity = 0
  const settle = (id: string): void => {
    if (inflight.delete(id)) networkActivity++
  }
  /** Origins this flow has already been to. */
  const visited = new Set<string>()

  const view: any = new WebView({
    width,
    height,
    headless: true,
    ...(backend ? { backend } : {}),
    console: (type: string, ...args: unknown[]) => {
      if (type !== 'error')
        return
      const message = args.map(arg => typeof arg === 'string' ? arg : (() => {
        try {
          return JSON.stringify(arg)
        }
        catch {
          return String(arg)
        }
      })()).join(' ').slice(0, 500)
      consoleProblems.push({ kind: 'console', message, url: currentUrl })
    },
  } as any)

  const shots: FlowShot[] = []
  const all: FlowProblem[] = []
  const seenNames = new Set<string>()

  /** Everything reported since the last call, from the page and the console. */
  const drain = async (): Promise<FlowProblem[]> => {
    let fromPage: FlowProblem[] = []
    try {
      fromPage = JSON.parse(await view.evaluate(DRAIN_PROBLEMS) as string)
    }
    catch {
      // No document to ask yet.
    }
    const found = [...protocolProblems.splice(0), ...fromPage, ...consoleProblems.splice(0)].filter(counts)
    all.push(...found)
    return found
  }

  /** Size the viewport. An emulated pixel ratio owns the metrics, so it sets them. */
  const setSize = async (w: number, h: number): Promise<void> => {
    if (chrome && opts.scale !== undefined)
      await view.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: opts.scale, mobile: false })
    else
      await view.resize(w, h)
  }

  /** Requests started or finished so far: the protocol's count on Chrome, the page's own on WebKit. */
  const requestActivity = async (): Promise<number> =>
    chrome ? networkActivity : Number(await view.evaluate('window.__stxFlow ? window.__stxFlow.activity : 0'))

  /**
   * Watch the page over the DevTools protocol. Installed before the first
   * navigation, so nothing a page does while loading is missed.
   */
  const observe = async (): Promise<void> => {
    // The protocol has no session until the view has loaded something.
    await view.navigate('about:blank')
    const requests = requestNames
    view.addEventListener('Network.requestWillBeSent', (event: any) => {
      requests.set(event.data.requestId, `${event.data.request.method} ${event.data.request.url}`)
      // A stream is open for as long as the page is; it is never "in flight".
      // So is a blob: or data: URL, which is a worker or an inline asset being
      // read out of memory and never reports that it finished loading.
      if (event.data.type !== 'EventSource' && event.data.type !== 'WebSocket' && /^https?:/i.test(event.data.request.url)) {
        inflight.add(event.data.requestId)
        networkActivity++
      }
    })
    view.addEventListener('Network.loadingFinished', (event: any) => {
      settle(event.data.requestId)
    })
    view.addEventListener('Network.responseReceived', (event: any) => {
      const { status, url } = event.data.response
      // An error's body is often never read, and a request whose body is not
      // read never reports that it finished. The answer is in; it is done.
      // And an event stream read with fetch is open for as long as the page
      // is, like the EventSource it stands in for.
      if (status >= 400 || event.data.response.mimeType === 'text/event-stream')
        settle(event.data.requestId)
      if (status >= 400)
        protocolProblems.push({ kind: 'http', message: `${requests.get(event.data.requestId) ?? url} answered ${status}`, url: currentUrl })
    })
    view.addEventListener('Network.loadingFailed', (event: any) => {
      settle(event.data.requestId)
      // Cancelled is what leaving a page does to its requests, not a failure.
      if (event.data.canceled || event.data.errorText === 'net::ERR_ABORTED')
        return
      protocolProblems.push({ kind: 'http', message: `${requests.get(event.data.requestId) ?? 'a request'} failed: ${event.data.errorText}`, url: currentUrl })
    })
    view.addEventListener('Runtime.exceptionThrown', (event: any) => {
      const details = event.data.exceptionDetails ?? {}
      const description = String(details.exception?.description ?? details.text ?? 'error')
      const rejection = /in promise/i.test(String(details.text ?? ''))
      protocolProblems.push({ kind: rejection ? 'rejection' : 'error', message: description.slice(0, 500), url: currentUrl })
    })
    await view.cdp('Network.enable')
    await view.cdp('Runtime.enable')
    if (opts.colorScheme)
      await view.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: opts.colorScheme }] })
    if (opts.scale !== undefined)
      await setSize(width, height)
  }

  const hook = async (): Promise<void> => {
    // Chrome is watched over the protocol; a second observer would report twice.
    if (chrome)
      return
    try {
      await view.evaluate(PROBLEM_HOOK)
    }
    catch {
      // Nothing loaded yet; the next step installs it.
    }
  }

  try {
    if (chrome)
      await observe()

    for (const [index, step] of flow.steps.entries()) {
      const timeoutMs = step.timeoutMs ?? defaultTimeout
      try {
        await hook()

        if ('goto' in step) {
          // Leaving the document discards what it collected; take it first.
          await drain()
          inflight.clear()
          const url = resolveUrl(step.goto, baseUrl)
          // Bun runs one Chrome per process and every view shares its profile,
          // so without this a flow would start signed in as whoever the
          // previous flow was. A flow is a new visitor: the first time it
          // reaches an origin, that origin has no cookies and no storage.
          const origin = new URL(url).origin
          if (chrome && origin !== 'null' && !visited.has(origin)) {
            if (visited.size === 0)
              await view.cdp('Network.clearBrowserCookies')
            await view.cdp('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
          }
          visited.add(origin)
          await withTimeout(view.navigate(url), timeoutMs, `navigation to ${url}`)
          currentUrl = view.url || url
          await hook()
        }
        else if ('click' in step) {
          // A person scrolls to what they are about to click; an element
          // below the fold is otherwise never actionable.
          await view.scrollTo(step.click, { timeout: timeoutMs, block: 'center' })
          await view.click(step.click, { timeout: timeoutMs })
        }
        else if ('fill' in step) {
          await fill(view, step.fill, step.value, timeoutMs)
        }
        else if ('press' in step) {
          await view.press(step.press)
        }
        else if ('scrollTo' in step) {
          await view.scrollTo(step.scrollTo, { timeout: timeoutMs, block: 'start' })
        }
        else if ('waitFor' in step) {
          await waitUntil(view, visibleExpression(step.waitFor), timeoutMs, `no visible element matched ${JSON.stringify(step.waitFor)}`)
        }
        else if ('waitForGone' in step) {
          await waitUntil(view, `!${visibleExpression(step.waitForGone)}`, timeoutMs, `an element matching ${JSON.stringify(step.waitForGone)} was still visible`)
        }
        else if ('waitForText' in step) {
          await waitUntil(view, `document.body.innerText.includes(${JSON.stringify(step.waitForText)})`, timeoutMs, `the page never showed ${JSON.stringify(step.waitForText)}`)
        }
        else if ('waitUntil' in step) {
          await waitUntil(view, `(async () => !!(await (${step.waitUntil})))()`, timeoutMs, `${step.waitUntil} was never true`)
        }
        else if ('waitForIdle' in step) {
          const quietMs = step.waitForIdle === true ? 500 : step.waitForIdle
          const deadline = Date.now() + timeoutMs
          for (;;) {
            const left = deadline - Date.now()
            if (left <= 0)
              {
              const waitingOn = chrome ? [...inflight].map(id => requestNames.get(id) ?? id).slice(0, 5).join(', ') : ''
              throw new Error(`the page was still busy after ${timeoutMs}ms${waitingOn ? `, waiting on ${waitingOn}` : ''}`)
            }
            // Quiet means the DOM and the network over the same interval: a
            // request that finished inside the DOM's quiet window may still be
            // about to render its answer, so the window has to see no request
            // start or finish at all, not just none pending at its end (#2291).
            const before = await requestActivity()
            await withTimeout(view.evaluate(domQuietExpression(quietMs)), left + quietMs, 'waiting for the document to stop changing')
            const busy = chrome ? inflight.size : Number(await view.evaluate('window.__stxFlow ? window.__stxFlow.inflight : 0'))
            if (busy === 0 && await requestActivity() === before)
              break
            await sleep(50)
          }
        }
        else if ('wait' in step) {
          await sleep(step.wait)
        }
        else if ('evaluate' in step) {
          await withTimeout(view.evaluate(`(async () => { await (${step.evaluate}); return true })()`), timeoutMs, 'evaluate')
        }
        else if ('shot' in step) {
          if (seenNames.has(step.shot))
            throw new Error(`two shots are named ${JSON.stringify(step.shot)}`)
          seenNames.add(step.shot)

          await withTimeout(view.evaluate(SETTLED), timeoutMs, 'waiting for the page to settle')
          const quality = opts.quality !== undefined && format !== 'png' ? { quality: opts.quality } : {}
          const full = step.fullPage ? await measureFullHeight(view) : 0
          let shotHeight = height
          let image: unknown

          if (full > height && chrome) {
            // Chrome can photograph past the viewport without changing it, so
            // a layout sized in viewport units (a column that fills the
            // screen, a footer pinned below it) is captured as it is laid out
            // rather than stretched to the height of the image.
            shotHeight = full
            if (settleMs > 0)
              await sleep(settleMs)
            const captured = await view.cdp('Page.captureScreenshot', {
              format,
              ...quality,
              captureBeyondViewport: true,
              clip: { x: 0, y: 0, width, height: full, scale: 1 },
            }) as { data: string }
            image = Buffer.from(captured.data, 'base64')
          }
          else {
            // WebKit can only photograph the viewport, so the viewport grows
            // to the page. Anything sized in viewport units grows with it.
            if (full > height) {
              shotHeight = full
              await setSize(width, full)
              await withTimeout(view.evaluate(SETTLED), timeoutMs, 'waiting for the page to settle')
            }
            if (settleMs > 0)
              await sleep(settleMs)
            image = await view.screenshot({ encoding: 'buffer', format, ...quality } as any)
          }

          currentUrl = view.url || currentUrl
          const output = path.join(outDir, flow.name, `${step.shot}.${format}`)
          mkdirSync(path.dirname(path.resolve(output)), { recursive: true })
          await Bun.write(output, image as any)
          if (shotHeight !== height && !chrome)
            await setSize(width, height)

          const shot: FlowShot = {
            name: step.shot,
            ...(step.title ? { title: step.title } : {}),
            ...(step.caption ? { caption: step.caption } : {}),
            output,
            bytes: statSync(output).size,
            url: currentUrl,
            width,
            height: shotHeight,
            problems: await drain(),
          }
          shots.push(shot)
          opts.onShot?.(shot, flow)
        }
        else {
          throw new Error(`unknown step ${JSON.stringify(step)}`)
        }

        currentUrl = view.url || currentUrl
      }
      catch (error) {
        if (error instanceof FlowError)
          throw error
        const reason = error instanceof Error ? error.message : String(error)
        const reported = await drain().then(() => all, () => all)
        const said = reported.length ? `\n  the page reported: ${reported.map(problem => `[${problem.kind}] ${problem.message}`).join('\n  ')}` : ''
        throw new FlowError(`${flow.name}: step ${index + 1} (${describeStep(step)}) failed at ${currentUrl || 'about:blank'}: ${reason}${said}`, flow.name, index, reported)
      }
    }

    await hook()
    await drain()
  }
  finally {
    view.close()
  }

  if (opts.failOnProblems && all.length > 0) {
    const lines = all.map(problem => `  [${problem.kind}] ${problem.message} (${problem.url})`).join('\n')
    throw new FlowError(`${flow.name}: the page reported ${all.length} problem(s):\n${lines}`, flow.name, -1, all)
  }

  return {
    name: flow.name,
    ...(flow.title ? { title: flow.title } : {}),
    ...(flow.description ? { description: flow.description } : {}),
    viewport: { width, height },
    shots,
    problems: all,
    durationMs: Date.now() - started,
  }
}

export interface FlowsOptions extends FlowOptions {
  /**
   * Write `<outDir>/manifest.json` describing every flow and shot, with image
   * paths relative to `outDir`. @default true
   */
  manifest?: boolean
  /** Called when a flow finishes. */
  onFlow?: (result: FlowResult) => void
}

/**
 * Walk several flows, one browser session each, one at a time. Stops at the
 * first flow that fails.
 */
export async function captureFlows(flows: ScreenshotFlow[], outDir: string, opts: FlowsOptions = {}): Promise<FlowResult[]> {
  const names = new Set<string>()
  for (const flow of flows) {
    if (names.has(flow.name))
      throw new Error(`two flows are named ${JSON.stringify(flow.name)}`)
    names.add(flow.name)
  }

  mkdirSync(outDir, { recursive: true })
  const results: FlowResult[] = []
  for (const flow of flows) {
    // Sequential on purpose: one WebView at a time keeps memory and WebKit happy.
    const result = await captureFlow(flow, outDir, opts)
    results.push(result)
    opts.onFlow?.(result)
  }

  if (opts.manifest !== false) {
    const manifest = results.map(result => ({
      ...result,
      shots: result.shots.map(shot => ({ ...shot, output: path.relative(outDir, shot.output).split(path.sep).join('/') })),
    }))
    await Bun.write(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  }

  return results
}

/** Identity helper that types a flow where it is written. */
export function defineFlow(flow: ScreenshotFlow): ScreenshotFlow {
  return flow
}
