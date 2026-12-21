import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { captureFlow, captureFlows, defineFlow, describeStep, FlowError, resolveFlowBackend } from '../src/screenshot-flow'
import { createTempDir } from '../src/temp-dir'

/**
 * A two-page app with a sign-in: the form keeps its value in a handler that
 * only an `input` event updates, and the account page reads what the sign-in
 * stored. So the flow passes only if typing fires real events and storage
 * carries across a navigation.
 */
const SIGN_IN = `<!doctype html><html><body>
  <h1>Sign in</h1>
  <form id="form">
    <input id="email" type="email">
    <select id="role"><option value="guest">Guest</option><option value="cook">Cook</option></select>
    <button type="submit">Go</button>
  </form>
  <p id="late" style="display:none">late</p>
  <script>
    let typed = ''
    let role = 'guest'
    document.getElementById('email').addEventListener('input', event => { typed = event.target.value })
    document.getElementById('role').addEventListener('change', event => { role = event.target.value })
    document.getElementById('form').addEventListener('submit', (event) => {
      event.preventDefault()
      localStorage.setItem('who', typed + ' as ' + role)
      location.href = '/account'
    })
    setTimeout(() => { document.getElementById('late').style.display = 'block' }, 300)
  </script>
</body></html>`

const ACCOUNT = `<!doctype html><html><body>
  <h1 id="who"></h1>
  <div style="height:2400px;background:#0b1020"></div>
  <script>document.getElementById('who').textContent = 'Hello ' + (localStorage.getItem('who') || 'nobody')</script>
</body></html>`

const BROKEN = `<!doctype html><html><body><h1>Broken</h1><button id="load">Load</button><script>fetch('/early')</script>
  <script>
    document.getElementById('load')?.addEventListener('click', () => {
      fetch('/missing').then(() => { console.error('the list did not load') })
    })
  </script>
</body></html>`

// Opens an event stream it never closes, asks for its list after load, and
// draws it in two steps.
const SLOW = `<!doctype html><html><body><p id="list">loading</p>
  <script>
    addEventListener('load', () => setTimeout(async () => {
      fetch('/events')
      const text = await fetch('/rows').then(response => response.text())
      setTimeout(() => { document.getElementById('list').textContent = text }, 150)
    }, 50))
  </script>
</body></html>`

const FILLS = `<!doctype html><html><body style="margin:0">
  <main style="min-height:100vh;background:#0b1020"></main>
  <footer style="height:80px"><button id="deep" onclick="this.textContent = 'clicked'">Deep</button></footer>
</body></html>`

// A request that starts after the page has loaded and finishes inside the
// quiet window, then renders its answer a little after that window ends.
const LATE = `<!doctype html><html><body><p id="answer">loading</p><script>
  setTimeout(() => fetch('/quick').then(r => r.text()).then(text => setTimeout(() => { document.getElementById('answer').textContent = text }, 150)), 50)
</script></body></html>`

let server: ReturnType<typeof Bun.serve>
let baseUrl = ''
let dir = ''

const html = (body: string): Response => new Response(body, { headers: { 'content-type': 'text/html' } })

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === '/')
        return html(SIGN_IN)
      if (pathname === '/account')
        return html(ACCOUNT)
      if (pathname === '/fills')
        return html(FILLS)
      if (pathname === '/slow')
        return html(SLOW)
      if (pathname === '/late')
        return html(LATE)
      if (pathname === '/quick')
        return Bun.sleep(200).then(() => new Response('answered'))
      if (pathname === '/events')
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('data: hello\n\n')) } }), { headers: { 'content-type': 'text/event-stream' } })
      if (pathname === '/rows')
        return Bun.sleep(700).then(() => new Response('three rows'))
      if (pathname === '/broken')
        return html(BROKEN)
      // A browser asks for this on its own, and Chrome is watched closely
      // enough to see it: a real site has one, so the fixture does too.
      if (pathname === '/favicon.ico')
        return new Response(null, { status: 204 })
      return new Response('nope', { status: 404 })
    },
  })
  baseUrl = `http://localhost:${server.port}`
  dir = createTempDir('stx-flow-')
})

afterAll(() => {
  server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

const chromeBackend = resolveFlowBackend('chrome').backend as { path?: string }
const hasChrome = Boolean(chromeBackend.path || process.env.BUN_CHROME_PATH || existsSync('/Applications/Google Chrome.app'))

// WebKit is the system's own default on macOS and does not exist anywhere else,
// where the implicit default resolves to Chrome. Always exercise the implicit
// default backend on every platform, plus explicit Chrome on macOS.
const backends: Array<'webkit' | 'chrome' | undefined> = process.platform === 'darwin'
  ? [undefined, ...(hasChrome ? ['chrome' as const] : [])]
  : [undefined]

/** PNG height lives in bytes 20-23 (big-endian) of the IHDR chunk. */
function pngHeight(file: string): number {
  const bytes = readFileSync(file)
  return bytes.readUInt32BE(20)
}

const signIn = defineFlow({
  name: 'sign-in',
  title: 'Signing in',
  steps: [
    { goto: '/' },
    { waitFor: '#late' },
    { shot: 'form', title: 'The form' },
    { fill: '#email', value: 'first@example.test' },
    { fill: '#email', value: 'cook@example.test' },
    { fill: '#role', value: 'Cook' },
    { click: 'button[type=submit]' },
    { waitForText: 'Hello cook@example.test as cook' },
    { shot: 'account', caption: 'Signed in.' },
    { shot: 'account-full', fullPage: true },
  ],
})

describe('screenshot flows (Bun WebView)', () => {
  it('walks a signed-in story and writes each shot', async () => {
    const seen: string[] = []
    const result = await captureFlow(signIn, dir, { baseUrl, viewport: { width: 500, height: 400 }, onShot: shot => seen.push(shot.name) })

    expect(result.shots.map(shot => shot.name)).toEqual(['form', 'account', 'account-full'])
    expect(seen).toEqual(['form', 'account', 'account-full'])
    expect(result.problems).toEqual([])
    expect(result.shots[0].title).toBe('The form')
    expect(result.shots[1].caption).toBe('Signed in.')
    expect(result.shots[1].url).toBe(`${baseUrl}/account`)
    for (const shot of result.shots) {
      expect(shot.output).toBe(join(dir, 'sign-in', `${shot.name}.png`))
      expect(existsSync(shot.output)).toBe(true)
      expect(shot.bytes).toBeGreaterThan(500)
    }

    // The full-page shot covers the tall column; the viewport one does not.
    expect(result.shots[2].height).toBeGreaterThan(2400)
    expect(pngHeight(result.shots[2].output)).toBeGreaterThan(pngHeight(result.shots[1].output) * 3)
  }, 60_000)

  it('fails the flow at the step that cannot be performed', async () => {
    const flow = defineFlow({
      name: 'missing-text',
      steps: [{ goto: '/' }, { waitForText: 'This never appears', timeoutMs: 600 }, { shot: 'never' }],
    })

    let thrown: unknown
    try {
      await captureFlow(flow, dir, { baseUrl })
    }
    catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(FlowError)
    const failure = thrown as FlowError
    expect(failure.stepIndex).toBe(1)
    expect(failure.message).toContain('step 2 (waitForText "This never appears")')
    expect(existsSync(join(dir, 'missing-text', 'never.png'))).toBe(false)
  }, 60_000)

  it('returns what the page reported, and fails on it when asked to', async () => {
    const flow = defineFlow({
      name: 'broken',
      steps: [{ goto: '/broken' }, { click: '#load' }, { wait: 400 }, { shot: 'broken' }],
    })

    const result = await captureFlow(flow, dir, { baseUrl })
    const kinds = result.shots[0].problems.map(problem => problem.kind)
    expect(kinds).toContain('http')
    expect(kinds).toContain('console')
    // Chrome also sees the request the page made while loading (/early);
    // the click's request is the one both backends must report.
    expect(result.shots[0].problems.filter(problem => problem.kind === 'http').map(problem => problem.message).some(message => message.endsWith('/missing answered 404'))).toBe(true)

    const quiet = await captureFlow({ ...flow, name: 'broken-ignored' }, dir, { baseUrl, failOnProblems: true, ignoreProblem: () => false })
    expect(quiet.problems).toEqual([])

    await expect(captureFlow({ ...flow, name: 'broken-strict' }, dir, { baseUrl, failOnProblems: true })).rejects.toThrow('the page reported')
  }, 60_000)

  it('writes a manifest with paths relative to the output directory', async () => {
    const out = join(dir, 'many')
    const flow = defineFlow({ name: 'home', steps: [{ goto: '/' }, { shot: 'home' }] })
    const results = await captureFlows([flow, { ...flow, name: 'home-narrow', viewport: { width: 390, height: 700 } }], out, { baseUrl, format: 'jpeg', quality: 60 })

    expect(results.map(result => result.viewport.width)).toEqual([1280, 390])
    const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
    expect(manifest.map((entry: any) => entry.shots[0].output)).toEqual(['home/home.jpeg', 'home-narrow/home.jpeg'])
    // JPEG magic header.
    expect([...readFileSync(join(out, 'home', 'home.jpeg')).subarray(0, 2)]).toEqual([0xFF, 0xD8])

    await expect(captureFlows([flow, flow], out, { baseUrl })).rejects.toThrow('two flows are named "home"')
  }, 60_000)

  it('refuses options WebKit cannot honour instead of capturing the wrong thing', async () => {
    const flow = defineFlow({ name: 'themed', steps: [{ goto: '/' }, { shot: 'home' }] })
    await expect(captureFlow(flow, dir, { baseUrl, backend: 'webkit', colorScheme: 'dark' })).rejects.toThrow('colorScheme needs backend: \'chrome\'')
    await expect(captureFlow(flow, dir, { baseUrl, backend: 'webkit', scale: 1 })).rejects.toThrow('scale needs backend: \'chrome\'')
  })

  it('resolves a Chrome backend that always spawns its own browser', () => {
    expect(resolveFlowBackend(undefined, {}, 'darwin')).toEqual({ backend: undefined, chrome: false })
    // Bun's default elsewhere (Linux and Windows) is a Chrome whose views share
    // one profile, so the flow must know it is Chrome to start each one as a new visitor.
    expect(resolveFlowBackend(undefined, {}, 'linux')).toEqual({ backend: { type: 'chrome', url: false }, chrome: true })
    expect(resolveFlowBackend(undefined, {}, 'win32')).toEqual({ backend: { type: 'chrome', url: false }, chrome: true })
    expect(resolveFlowBackend(undefined, { BUN_CHROME_PATH: '/opt/chrome' }, 'linux')).toEqual({ backend: { type: 'chrome', url: false }, chrome: true })
    expect(resolveFlowBackend('webkit')).toEqual({ backend: 'webkit', chrome: false })
    expect(resolveFlowBackend({ type: 'chrome', path: '/opt/chrome' }, {})).toEqual({ backend: { type: 'chrome', url: false, path: '/opt/chrome' }, chrome: true })
    expect(resolveFlowBackend('chrome', { BUN_CHROME_PATH: '/opt/chrome' })).toEqual({ backend: { type: 'chrome', url: false }, chrome: true })
  })

  it.skipIf(!hasChrome)('watches a Chrome page from its first request, in the scheme and scale asked for', async () => {
    const flow = defineFlow({
      name: 'chrome',
      steps: [
        { goto: '/broken' },
        { waitUntil: 'matchMedia("(prefers-color-scheme: dark)").matches && devicePixelRatio === 1' },
        { shot: 'broken' },
        { goto: '/account' },
        { shot: 'account', fullPage: true },
      ],
    })

    const result = await captureFlow(flow, dir, { baseUrl, backend: 'chrome', colorScheme: 'dark', scale: 1, viewport: { width: 500, height: 400 } })
    // The request the page made while it was loading, which WebKit cannot see.
    expect(result.shots[0].problems.map(problem => problem.message)).toContain(`GET ${baseUrl}/early answered 404`)
    // One device pixel per CSS pixel, and the full page rather than the viewport.
    expect(pngHeight(result.shots[0].output)).toBe(400)
    expect(pngHeight(result.shots[1].output)).toBeGreaterThan(2400)
  }, 60_000)

  it.skipIf(!hasChrome)('captures a full page on Chrome without stretching what is sized to the viewport', async () => {
    // A column that fills the screen, then a footer: 300 + 80 at this
    // viewport. Growing the viewport to fit would grow the column with it.
    const flow = defineFlow({ name: 'fills-screen', steps: [{ goto: '/fills' }, { shot: 'page', fullPage: true }] })
    const result = await captureFlow(flow, dir, { baseUrl, backend: 'chrome', scale: 1, viewport: { width: 400, height: 300 } })
    expect(pngHeight(result.shots[0].output)).toBe(380)
  }, 60_000)

  it('clicks an element that starts below the fold', async () => {
    const flow = defineFlow({ name: 'below-fold', steps: [{ goto: '/fills' }, { click: '#deep' }, { waitForText: 'clicked' }, { shot: 'page' }] })
    const result = await captureFlow(flow, dir, { baseUrl, viewport: { width: 400, height: 300 } })
    expect(result.shots).toHaveLength(1)
  }, 60_000)

  it('starts every flow as a new visitor', async () => {
    // The sign-in flow left `who` in storage. A second flow in the same
    // process must not inherit it, on either backend.
    const flow = defineFlow({ name: 'fresh', steps: [{ goto: '/account' }, { waitForText: 'Hello nobody', timeoutMs: 3000 }, { shot: 'account' }] })
    for (const backend of backends) {
      await captureFlow({ ...signIn, name: `visitor-one-${backend ?? 'default'}` }, dir, { baseUrl, backend })
      const result = await captureFlow({ ...flow, name: `visitor-two-${backend ?? 'default'}` }, dir, { baseUrl, backend })
      expect(result.shots).toHaveLength(1)
    }
  }, 90_000)

  it('waits for a page to go quiet before the shot', async () => {
    const flow = defineFlow({
      name: 'idle',
      steps: [{ goto: '/slow' }, { waitForIdle: 300 }, { waitUntil: 'document.getElementById("list").textContent === "three rows"' , timeoutMs: 100 }, { shot: 'slow' }],
    })
    for (const backend of backends) {
      const result = await captureFlow({ ...flow, name: `idle-${backend ?? 'default'}` }, dir, { baseUrl, backend })
      expect(result.shots).toHaveLength(1)
    }
  }, 60_000)

  // The DOM was quiet for the whole window and nothing was pending at its end,
  // but a request had finished inside it and its answer was still about to
  // render: the shot caught "loading" (#2291).
  it('waits out a request that finishes inside the quiet window', async () => {
    const flow = defineFlow({
      name: 'late',
      steps: [{ goto: '/late' }, { waitForIdle: 300 }, { waitUntil: 'document.getElementById("answer").textContent === "answered"', timeoutMs: 100 }, { shot: 'late' }],
    })
    for (const backend of backends) {
      const result = await captureFlow({ ...flow, name: `late-${backend ?? 'default'}` }, dir, { baseUrl, backend })
      expect(result.shots).toHaveLength(1)
    }
  }, 60_000)

  it('describes a step the way it was written', () => {
    expect(describeStep({ fill: '#email', value: 'a@b.test' })).toBe('fill "#email"')
    expect(describeStep({ wait: 200 })).toBe('wait 200')
    expect(describeStep({ shot: 'home', fullPage: true, timeoutMs: 5 })).toBe('shot "home"')
  })
})
