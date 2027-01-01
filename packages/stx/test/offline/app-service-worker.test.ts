import { describe, expect, it } from 'bun:test'
import { generateOfflineRegisterScript, generateOfflineWorker, OFFLINE_REGISTER_SCRIPT, offlineFallbackScope, offlineRoute } from '../../src/offline/app-service-worker'
import { processDirectives } from '../../src/process'

describe('the offline worker', () => {
  const worker = generateOfflineWorker({ enabled: true, pages: ['/m', '/m/calendar', 'not-a-path'], apiPrefix: '/api/', networkTimeoutMs: 2000 }, 'build123')

  it('is a script a browser can run', () => {
    // eslint-disable-next-line no-new-func
    expect(() => new Function('self', 'caches', 'fetch', worker)).not.toThrow()
  })

  it('keeps its regular expressions intact through the template', () => {
    // A backslash lost in the template string turned \\d into d and \\. into
    // "any character": seeking read the wrong bytes.
    expect(worker).toContain('/^bytes=(\\d*)-(\\d*)$/')
    expect(worker).toContain('/\\.(?:mp4|m4v|mov|webm|m3u8|mp3|m4a)$/i')
    expect(worker).toContain('/\\.(?:js|css|woff2?|png|jpe?g|webp|avif|svg|ico)$/')
    expect(worker).toContain('/\\/_stx\\/modules\\.[0-9a-f]{16}\\.js/g')
  })

  it('carries its build, its screens and its API prefix', () => {
    const settings = JSON.parse(worker.match(/var S = (\{.*\});/)![1]!)
    expect(settings.build).toBe('build123')
    expect(settings.pages).toEqual(['/m', '/m/calendar'])
    expect(settings.api).toBe('/api/')
    expect(settings.timeout).toBe(2000)
    expect(generateOfflineWorker({ enabled: true }, 'b')).toContain('"timeout":1500')
    expect(settings.fallback).toBe('/m')
    expect(settings.fallbackScope).toBe('/m')
    expect(settings.exclude).toContain('/_stx/hmr')
  })

  it.each([
    [undefined, 10000], [0, 10000], [-1, 10000], [Number.NaN, 10000],
    [Number.POSITIVE_INFINITY, 10000], [0.5, 1], [1500.9, 1500], [2 ** 32, 2147483647],
  ])('normalizes the background request budget %s to %s', (configured, expected) => {
    const generated = generateOfflineWorker({ enabled: true, precacheTimeoutMs: configured }, 'budget')
    const settings = JSON.parse(generated.match(/var S = (\{.*\});/)![1]!)
    expect(settings.precacheTimeout).toBe(expected)
  })

  it('keeps each build\'s screens apart and API answers per signed-in token', () => {
    expect(worker).toContain('\'stx-shell-\' + S.build')
    expect(worker).toContain('__stx_who')
    expect(worker).toContain('stx:clear-offline-data')
    expect(worker).not.toContain('response.ok')
  })

  it('keeps only full, same-origin answers that are not one person\'s', async () => {
    const answers: Record<string, { status?: number, type?: string, headers?: Record<string, string> }> = {
      '/api/public': {},
      '/api/partial': { status: 203 },
      '/api/elsewhere': { type: 'cors' },
      '/api/private': { headers: { 'Cache-Control': 'max-age=60, private' } },
      '/api/by-cookie': { headers: { Vary: 'Accept, Cookie' } },
    }
    const sw = runWorker({ enabled: true }, (url) => {
      const { status = 200, type, headers } = answers[new URL(url, 'http://app.test').pathname]!
      const response = new Response('{}', { status, headers: { 'Content-Type': 'application/json', ...headers } })
      if (type) Object.defineProperty(response, 'type', { value: type })
      return response
    })
    const kept = () => [...sw.stores.values()].flatMap(store => [...store.keys()]).filter(key => key.includes('/api/')).map(key => new URL(key).pathname)

    for (const path of Object.keys(answers)) await sw.request(`http://app.test${path}`)
    await sw.settle()
    expect(kept()).toEqual(['/api/public'])

    // A token names whose answer it is, so a private one can be kept for it.
    await sw.request('http://app.test/api/private', { Authorization: 'Bearer a' })
    await sw.settle()
    expect(kept()).toEqual(['/api/public', '/api/private'])
  })
})

describe('registering it', () => {
  const page = '<!DOCTYPE html><html><head><title>t</title></head><body><main>hi</main></body></html>'

  it('rides on every document when offline is on', async () => {
    const html = await processDirectives(page, {}, 'page.stx', { offline: { enabled: true } } as any, new Set())
    expect(html).toContain(OFFLINE_REGISTER_SCRIPT)
  })

  it('carries configured app entry paths through the real document renderer', async () => {
    const offline = { enabled: true, registerOn: ['/home', '/m'] }
    const script = generateOfflineRegisterScript(offline)
    const html = await processDirectives(page, {}, 'page.stx', { offline } as any, new Set())
    expect(html).toContain(script)
    expect(script).toContain('["/home","/m"]')
    // eslint-disable-next-line no-new-func
    expect(() => new Function(script.replace(/^<script[^>]*>|<\/script>$/g, ''))).not.toThrow()
  })

  it('is absent otherwise', async () => {
    const html = await processDirectives(page, {}, 'page.stx', {} as any, new Set())
    expect(html).not.toContain('data-stx-offline')
  })
})

interface FakeClient { visibilityState: 'visible' | 'hidden', messages: any[], postMessage: (message: unknown) => void }

/** A window client of the app, as the worker sees it. */
function client(visibilityState: 'visible' | 'hidden' = 'visible'): FakeClient {
  const messages: any[] = []
  return { visibilityState, messages, postMessage: (message: unknown) => { messages.push(message) } }
}

interface RequestOptions { method?: string, mode?: string, cache?: string }

/**
 * The worker run against an in-memory Cache API, enough to drive it. Answers
 * from `network` are same-origin (`type: 'basic'`) unless it says otherwise;
 * returning null is no network at all.
 */
function runWorker(config: Parameters<typeof generateOfflineWorker>[0], network: (url: string, request?: Request) => Response | null | Promise<Response | null>, pagePaths: string[] = []) {
  const stores = new Map<string, Map<string, Response>>()
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const store = stores.get(name)!
    const keyOf = (r: string | Request) => typeof r === 'string' ? new URL(r, 'http://app.test').toString() : r.url
    return {
      match: async (r: string | Request) => store.get(keyOf(r))?.clone(),
      put: async (r: string | Request, response: Response) => { store.set(keyOf(r), response) },
      delete: async (r: string | Request) => store.delete(keyOf(r)),
      keys: async () => [...store.keys()].map(url => new Request(url)),
    }
  }
  const listeners: Record<string, (event: any) => void> = {}
  const clients: FakeClient[] = []
  let skipped = 0
  const self: any = {
    location: { origin: 'http://app.test' },
    addEventListener: (type: string, fn: (event: any) => void) => { listeners[type] = fn },
    skipWaiting: async () => { skipped++ },
    clients: { claim: async () => {}, matchAll: async () => clients },
    registration: { waiting: null as null | { messages: any[], postMessage: (m: unknown) => void } },
  }
  const caches = { open, delete: async (name: string) => stores.delete(name), keys: async () => [...stores.keys()] }
  const fetched: string[] = []
  const fetch = async (input: string | Request, options?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url
    fetched.push(url)
    const request = typeof input === 'string'
      ? new Request(new URL(input, self.location.origin), options)
      : options ? new Request(input, options) : input
    const answer = await network(url, request)
    if (!answer) throw new TypeError('offline')
    if (answer.type === 'default') Object.defineProperty(answer, 'type', { value: 'basic' })
    return answer
  }
  // eslint-disable-next-line no-new-func
  new Function('self', 'caches', 'fetch', 'crypto', generateOfflineWorker(config, 'b1', pagePaths))(self, caches, fetch, crypto)
  let background: Promise<unknown>[] = []
  return {
    stores,
    clients,
    fetched,
    self,
    get skipped() { return skipped },
    async install(): Promise<void> {
      let waited: Promise<unknown> = Promise.resolve()
      listeners.install!({ waitUntil: (p: Promise<unknown>) => { waited = p } })
      await waited
    },
    async activate(): Promise<void> {
      let waited: Promise<unknown> = Promise.resolve()
      listeners.activate!({ waitUntil: (p: Promise<unknown>) => { waited = p } })
      await waited
    },
    async message(data: unknown): Promise<any> {
      let waited: Promise<unknown> = Promise.resolve()
      let replied: unknown
      listeners.message!({ data, ports: [{ postMessage: (value: unknown) => { replied = value } }], waitUntil: (p: Promise<unknown>) => { waited = p } })
      await waited
      return replied
    },
    async request(url: string, headers: Record<string, string> = {}, options: RequestOptions = {}): Promise<Response | null> {
      let answer: Promise<Response> | null = null
      const request = new Request(url, { headers, method: options.method || 'GET' })
      if (options.mode) Object.defineProperty(request, 'mode', { value: options.mode })
      if (options.cache) Object.defineProperty(request, 'cache', { value: options.cache })
      listeners.fetch!({
        request,
        respondWith: (p: Promise<Response>) => { answer = p },
        waitUntil: (p: Promise<unknown>) => { background.push(p) },
      })
      return answer ? await answer : null
    },
    /** Wait for what the worker does behind an answer: revalidating, keeping copies. */
    async settle(): Promise<void> {
      while (background.length) {
        const pending = background
        background = []
        await Promise.all(pending)
      }
    },
  }
}

describe('background precaching', () => {
  it('marks page, fragment and linked asset preloads as speculative while foreground reads stay ordinary', async () => {
    const requests: Request[] = []
    const sw = runWorker({ enabled: true, pages: ['/m'] }, (_url, request) => {
      requests.push(request!)
      return new Response('<main>Ready</main><script src="/_stx/modules.1234567890abcdef.js"></script>', { headers: { 'Content-Type': 'text/html' } })
    })
    await sw.install()
    expect(requests.filter(request => request.headers.get('Purpose') === 'prefetch').length).toBeGreaterThanOrEqual(3)
    expect(requests.every(request => request.headers.get('Purpose') === 'prefetch')).toBe(true)
    requests.length = 0
    await sw.request('http://app.test/api/foreground')
    expect(requests.map(request => request.headers.get('Purpose'))).toEqual([null])
  })

  it('leaves connection capacity for a foreground navigation during install', async () => {
    // Model an HTTP/1.1 origin's six connections. Held background responses
    // expose submitted work without depending on real network timings.
    let active = 0
    let outstanding = 0
    let peak = 0
    let released = false
    let foregroundStarted = false
    const waiting: Array<() => void> = []
    const held: Array<() => void> = []
    const sw = runWorker({ enabled: true, pages: Array.from({ length: 25 }, (_, i) => `/screen-${i}`) }, url => new Promise<Response>((resolve) => {
      const foreground = url.endsWith('/foreground')
      if (!foreground) peak = Math.max(peak, ++outstanding)
      const start = () => {
        active++
        const finish = () => {
          if (!foreground) outstanding--
          resolve(new Response('<html><main>ready</main></html>', { headers: { 'Content-Type': 'text/html' } }))
          active--
          waiting.shift()?.()
        }
        if (foreground) { foregroundStarted = true; finish() }
        else if (released) finish()
        else held.push(finish)
      }
      if (active < 6) start()
      else waiting.push(start)
    }))
    const installing = sw.install()
    await Bun.sleep(0)
    const foreground = sw.request('http://app.test/foreground', {}, { mode: 'navigate' })
    await Bun.sleep(0)
    try {
      expect(peak).toBeLessThanOrEqual(2)
      expect(foregroundStarted).toBe(true)
    }
    finally {
      released = true
      held.splice(0).forEach(finish => finish())
      await installing
      await foreground
      await sw.settle()
    }
  })

  it('bounds linked-asset work without holding the parent page slots', async () => {
    let active = 0
    let peak = 0
    let released = false
    const held: Array<() => void> = []
    let started!: () => void
    const startedBoth = new Promise<void>((resolve) => { started = resolve })
    const styles = Array.from({ length: 20 }, (_, i) => `<link href="/asset-${i}.css">`).join('')
    const sw = runWorker({ enabled: true, pages: ['/m'] }, url => {
      if (!url.endsWith('.css')) return new Response(`<html>${styles}</html>`)
      peak = Math.max(peak, ++active)
      if (active === 2) started()
      return new Promise<Response>((resolve) => {
        const finish = () => { active--; resolve(new Response('body {}')) }
        if (released) finish()
        else held.push(finish)
      })
    })
    const installing = sw.install()
    try {
      expect(await Promise.race([startedBoth.then(() => true), Bun.sleep(250).then(() => false)])).toBe(true)
      expect(active).toBe(2)
      expect(peak).toBeLessThanOrEqual(2)
    }
    finally {
      released = true
      held.splice(0).forEach(finish => finish())
      await installing
    }
    expect(sw.fetched.filter(url => url.endsWith('.css'))).toHaveLength(20)
    expect(sw.stores.get('stx-assets')?.size).toBe(20)
  })

  it('does not apply the background deadline to a foreground read', async () => {
    let aborted = false
    const sw = runWorker({ enabled: true, precacheTimeoutMs: 10 }, async (_url, request) => {
      request!.signal.addEventListener('abort', () => { aborted = true })
      await Bun.sleep(25)
      return new Response('foreground answer')
    })
    expect(await (await sw.request('http://app.test/m/open', {}, { mode: 'navigate' }))!.text()).toBe('foreground answer')
    await sw.settle()
    expect(aborted).toBe(false)
  })

  it('aborts stalled response bodies, attempts queued pages and never stores partial HTML', async () => {
    let aborted = 0
    const close: Array<() => void> = []
    const sw = runWorker({ enabled: true, pages: ['/m', '/next'], precacheTimeoutMs: 15 }, (url, request) => url === '/next'
      ? new Response('<html>next page</html>')
      : new Response(new ReadableStream({
      start(controller) {
        const signal = request!.signal
        signal.addEventListener('abort', () => { aborted++; controller.error(new DOMException('Aborted', 'AbortError')) }, { once: true })
        close.push(() => { if (!signal.aborted) controller.close() })
      },
    }), { headers: { 'Content-Type': 'text/html' } }))
    const installing = sw.install()
    try {
      const completed = await Promise.race([installing.then(() => true), Bun.sleep(250).then(() => false)])
      expect(completed).toBe(true)
      expect(aborted).toBe(2)
      expect(sw.stores.get('stx-shell-b1')?.size).toBe(2)
      expect(sw.stores.get('stx-shell-b1')?.has('http://app.test/m')).toBe(false)
      expect(await sw.stores.get('stx-shell-b1')?.get('http://app.test/next')?.text()).toBe('<html>next page</html>')
    }
    finally {
      close.forEach(finish => finish())
      await installing
    }
  })

  it('lets a foreground asset request retry after its background download timed out', async () => {
    let attempts = 0
    let release: (() => void) | undefined
    const sw = runWorker({ enabled: true, pages: ['/m'], precacheTimeoutMs: 15 }, (url, request) => {
      // Only the document links the sheet: the screen's two variants are
      // precached one after the other, and a fragment linking it too would
      // retry the download during installation, before the foreground read.
      if (!url.endsWith('.css')) return new Response(request!.headers.get('X-STX-Router') ? '<main>m</main>' : '<html><link href="/retry.css"></html>')
      if (++attempts > 1) return new Response('body { color: green }')
      return new Promise<Response>((resolve, reject) => {
        request!.signal.addEventListener('abort', () => { reject(new DOMException('Aborted', 'AbortError')) }, { once: true })
        release = () => { resolve(new Response('body {}')) }
      })
    })
    const installing = sw.install()
    try {
      const completed = await Promise.race([installing.then(() => true), Bun.sleep(250).then(() => false)])
      expect(completed).toBe(true)
      expect(attempts).toBe(1)
      const response = await sw.request('http://app.test/retry.css')
      expect(await response!.text()).toBe('body { color: green }')
      await sw.settle()
      expect(attempts).toBe(2)
      expect(await sw.stores.get('stx-assets')?.get('http://app.test/retry.css')?.text()).toBe('body { color: green }')
    }
    finally {
      release?.()
      await installing
    }
  })
})

describe('media kept for offline', () => {
  const video = new Uint8Array(1000).map((_, i) => i % 256)
  const url = 'http://app.test/api/exercise-videos/abc123.mp4'

  it('keeps a video whole and answers a seek from the device with no network', async () => {
    let online = true
    const sw = runWorker({ enabled: true }, u => online && u === url ? new Response(video, { status: 200, headers: { 'Content-Type': 'video/mp4' } }) : null)
    const reply = await sw.message({ type: 'stx:cache-media', urls: [url] })
    expect(reply.kept).toEqual([url])

    online = false
    const whole = await sw.request(url)
    expect(whole!.status).toBe(200)
    expect((await whole!.arrayBuffer()).byteLength).toBe(1000)

    const part = await sw.request(url, { Range: 'bytes=100-199' })
    expect(part!.status).toBe(206)
    expect(part!.headers.get('Content-Range')).toBe('bytes 100-199/1000')
    const bytes = new Uint8Array(await part!.arrayBuffer())
    expect(bytes.length).toBe(100)
    expect(bytes[0]).toBe(100)

    const tail = await sw.request(url, { Range: 'bytes=900-' })
    expect(tail!.headers.get('Content-Range')).toBe('bytes 900-999/1000')
    for (const Range of ['bytes=5000-', 'bytes=-', 'bytes=1-2x'])
      expect((await sw.request(url, { Range }))!.status).toBe(416)
    expect((await sw.request(url, { Range: 'bytes=-10' }))!.headers.get('Content-Range')).toBe('bytes 990-999/1000')
  })

  it('drops the oldest past its size limit, never one just asked for', async () => {
    const big = (n: number) => new Response(new Uint8Array(n), { status: 200 })
    const sw = runWorker({ enabled: true, mediaMaxBytes: 1 }, () => big(6 * 1024 * 1024))
    await sw.message({ type: 'stx:cache-media', urls: ['http://app.test/a.mp4'] })
    await new Promise(resolve => setTimeout(resolve, 5))
    const reply = await sw.message({ type: 'stx:cache-media', urls: ['http://app.test/b.mp4', 'http://app.test/c.mp4'] })
    // 10 MB is the floor: two 6 MB files do not fit, the older a.mp4 goes.
    expect(reply.kept.sort()).toEqual(['http://app.test/b.mp4', 'http://app.test/c.mp4'])
  })

  it('keeps a video the page already stored without fetching it again', async () => {
    let fetched = 0
    const sw = runWorker({ enabled: true }, () => { fetched++; return null })
    sw.stores.set('stx-media', new Map([[url, new Response(video, { status: 200, headers: { 'Content-Type': 'video/mp4' } })]]))
    const reply = await sw.message({ type: 'stx:cache-media', urls: [url] })
    expect(reply.kept).toEqual([url])
    expect(fetched).toBe(0)
    const part = await sw.request(url, { Range: 'bytes=0-9' })
    expect(part!.headers.get('Content-Range')).toBe('bytes 0-9/1000')
  })

  it('streams a download into the cache rather than reading it whole', async () => {
    let pulled = 0
    const streamed = () => new Response(new ReadableStream({
      pull(controller) {
        if (pulled >= 4) return controller.close()
        pulled++
        controller.enqueue(new Uint8Array(250))
      },
    }), { status: 200, headers: { 'Content-Type': 'video/mp4' } })
    const sw = runWorker({ enabled: true }, u => (u === url ? streamed() : null))
    const reply = await sw.message({ type: 'stx:cache-media', urls: [url] })
    expect(reply.kept).toEqual([url])
    const whole = await sw.request(url)
    expect((await whole!.arrayBuffer()).byteLength).toBe(1000)
    expect(whole!.headers.get('Accept-Ranges')).toBe('bytes')
  })

  it('forgets kept media on sign-out', async () => {
    const sw = runWorker({ enabled: true }, () => new Response(video, { status: 200 }))
    await sw.message({ type: 'stx:cache-media', urls: [url] })
    await sw.message({ type: 'stx:clear-offline-data' })
    expect(sw.stores.has('stx-media')).toBe(false)
  })
})

describe('a screen not kept whole', () => {
  it('is answered offline with the first screen, marked as a stand-in', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => null)
    sw.stores.set('stx-shell-b1', new Map([
      ['http://app.test/m', new Response('<!doctype html><html><head><title>Today</title></head><body>Today</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ]))
    const page = await sw.request('http://app.test/m/go/7', { Accept: 'text/html' })
    const html = await page!.text()
    expect(page!.status).toBe(200)
    expect(html).toContain('<head><meta name="stx-offline-fallback" content="1"><title>Today</title>')
    expect(html).toContain('<body>Today</body>')
  })

  it('stands in only within its own section', async () => {
    // A phone app's first screen is no answer for a page of the website
    // beside it: HQ's coach calendar came back as the phone app's Today
    // whenever the network failed, a dev server restart included.
    const kept = () => new Map([
      ['http://app.test/m', new Response('<html><head></head><body>Today</body></html>', { status: 200 })],
    ])
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => null)
    sw.stores.set('stx-shell-b1', kept())
    const outside = await sw.request('http://app.test/coaches/calendar', { Accept: 'text/html' })
    expect(outside!.type).toBe('error')
    expect(await (await sw.request('http://app.test/mobile', { Accept: 'text/html' }))!.type).toBe('error')
    expect(await (await sw.request('http://app.test/m/anything', { Accept: 'text/html' }))!.text()).toContain('stx-offline-fallback')

    const wide = runWorker({ enabled: true, pages: ['/m'], fallbackScope: '/' }, () => null)
    wide.stores.set('stx-shell-b1', kept())
    expect(await (await wide.request('http://app.test/coaches/calendar', { Accept: 'text/html' }))!.text()).toContain('stx-offline-fallback')
  })

  it('takes its section from the fallback unless one is given', () => {
    expect(offlineFallbackScope('/m')).toBe('/m')
    expect(offlineFallbackScope('/m/today?x=1')).toBe('/m')
    expect(offlineFallbackScope('/')).toBe('/')
    expect(offlineFallbackScope(null)).toBeNull()
    expect(offlineFallbackScope('/m', '/app/')).toBe('/app')
    expect(offlineFallbackScope('/m', '/')).toBe('/')
  })

  it('leaves a screen it kept unmarked', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => null)
    sw.stores.set('stx-shell-b1', new Map([
      ['http://app.test/m', new Response('<html><head></head><body>Today</body></html>', { status: 200 })],
    ]))
    const page = await sw.request('http://app.test/m', { Accept: 'text/html' })
    expect(await page!.text()).not.toContain('stx-offline-fallback')
  })
})

describe('a dynamic screen never opened', () => {
  const paramsScript = (json: string) => `<script data-stx-route-params>(function(){var p=${json};window.__stx_rp=p;if(window.stx){window.stx._rp=p;if(window.stx.setRouteParams)window.stx.setRouteParams(p)}})()</script>`
  const sessionPage = (id: string) => `<html><head>${paramsScript(`{'id':'${id}'}`)}</head><body>Session</body></html>`

  it('never lets a literal page replace a dynamic route shell', async () => {
    let online = true
    const sw = runWorker({ enabled: true, routes: ['/workouts/:id'], staticPages: ['/workouts/:id'] }, url => online
      ? new Response(url.includes('/library') ? '<main>Workout library</main>' : sessionPage('0'), { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } })
      : null, ['/workouts/library'])
    await sw.install()
    expect(sw.fetched.some(url => url.includes('/library'))).toBe(false)
    expect(await (await sw.request('http://app.test/workouts/library/', { Accept: 'text/html' }))!.text()).toContain('Workout library')
    await sw.settle()
    online = false
    const workout = await sw.request('http://app.test/workouts/42', { Accept: 'text/html' })
    expect(await workout!.text()).toContain('Session')
    expect(await sw.stores.get('stx-shell-b1')!.get('http://app.test/__stx_route__/workouts/:id')!.clone().text()).not.toContain('Workout library')
  })

  it('waits for a literal page instead of showing a dynamic shell on a slow first visit', async () => {
    let slow = false
    const sw = runWorker({ enabled: true, routes: ['/workouts/:id'], networkTimeoutMs: 500 }, url => slow
      ? later(700, () => new Response('<main>Workout library</main>'))
      : new Response(sessionPage('0')), ['/workouts/library'])
    await sw.install()
    slow = true
    const answer = await sw.request('http://app.test/workouts/library?search=warmup', { 'X-STX-Router': 'true', 'Accept': 'text/html' })
    expect(await answer!.text()).toContain('Workout library')
    await sw.settle()
  })

  it('honours configured literal pages when no file router is attached', async () => {
    const sw = runWorker({ enabled: true, pages: ['/workouts/library'], routes: ['/workouts/:id'] }, () => null)
    sw.stores.set('stx-shell-b1', new Map([
      ['http://app.test/__stx_route__/workouts/:id', new Response(sessionPage('0'))],
    ]))
    expect((await sw.request('http://app.test/workouts/library', { Accept: 'text/html' }))!.type).toBe('error')
  })

  it('matches `:param` and `[param]` routes, and leaves static ones out', () => {
    expect(offlineRoute('/m/workout/:id')).toEqual({ path: '/m/workout/:id', re: '^/m/workout/([^/]+)/?$', names: ['id'], sample: '/m/workout/0' })
    expect(offlineRoute('/m/go/[id]')!.sample).toBe('/m/go/0')
    expect(new RegExp(offlineRoute('/a.b/:x/c')!.re).test('/a.b/7/c')).toBe(true)
    expect(new RegExp(offlineRoute('/a.b/:x/c')!.re).test('/aXb/7/c')).toBe(false)
    expect(offlineRoute('/m/calendar')).toBeNull()
    expect(offlineRoute('m/:id')).toBeNull()
  })

  it('is fetched when the worker installs, from the route\'s sample', async () => {
    const asked: string[] = []
    const sw = runWorker({ enabled: true, pages: [], routes: ['/m/workout/:id'] }, (url) => {
      asked.push(url)
      return new Response(sessionPage('0'), { status: 200 })
    })
    await sw.install()
    expect(asked).toContain('/m/workout/0')
    expect(sw.stores.get('stx-shell-b1')!.has('http://app.test/__stx_route__/m/workout/:id')).toBe(true)
    expect(sw.stores.get('stx-shell-b1')!.has('http://app.test/__stx_route__/m/workout/:id?__stx_fragment=1')).toBe(true)
  })

  it('keeps the stylesheets and scripts of the screens it installs', async () => {
    const page = '<html><head><link data-css="generated" rel="stylesheet" href="/_stx/css.abc.css"><script data-stx-modules src="/_stx/modules.def.js"></script><link rel="stylesheet" href="https://cdn.test/x.css"></head></html>'
    const asked: string[] = []
    const sw = runWorker({ enabled: true, pages: ['/m/health'] }, (url) => {
      asked.push(url)
      return new Response(url.startsWith('/_stx/') ? 'body{}' : page, { status: 200 })
    })
    await sw.install()
    const assets = sw.stores.get('stx-assets')!
    expect(assets.has('http://app.test/_stx/css.abc.css')).toBe(true)
    expect(assets.has('http://app.test/_stx/modules.def.js')).toBe(true)
    expect(asked.filter(url => url === '/_stx/css.abc.css').length).toBe(1)
    expect(asked).not.toContain('https://cdn.test/x.css')
  })

  it('is answered offline with the route\'s kept page, carrying the params asked for', async () => {
    let online = true
    const sw = runWorker({ enabled: true, pages: ['/m'], routes: ['/m/workout/:id'] }, url => (online ? new Response(sessionPage(url.split('/').pop()!), { status: 200 }) : null))
    // Installed with a signal: the route's page is kept from its sample.
    await sw.install()
    online = false
    const page = await sw.request('http://app.test/m/workout/16319', { 'X-STX-Router': 'true', 'Accept': 'text/html' })
    const html = await page!.text()
    expect(page!.status).toBe(200)
    expect(html).toContain('var p={"id":"16319"};window.__stx_rp=p')
    expect(html).not.toContain('"id":"0"')
    expect(html).not.toContain('stx-offline-fallback')
  })

  it('keeps params script-safe', async () => {
    const sw = runWorker({ enabled: true, pages: [], routes: ['/p/:slug'] }, () => null)
    sw.stores.set('stx-shell-b1', new Map([
      ['http://app.test/__stx_route__/p/:slug', new Response(`<html><head>${paramsScript('{"slug":"a"}')}</head></html>`, { status: 200 })],
    ]))
    const html = await (await sw.request('http://app.test/p/%3C%2Fscript%3E$%26', { Accept: 'text/html' }))!.text()
    expect(html).toContain('var p={"slug":"\\u003C/script>$&"};')
  })

  it('still falls back to the first screen for a route not named', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'], routes: ['/m/workout/:id'] }, () => null)
    sw.stores.set('stx-shell-b1', new Map([
      ['http://app.test/m', new Response('<html><head></head><body>Today</body></html>', { status: 200 })],
    ]))
    const html = await (await sw.request('http://app.test/m/plan/3', { Accept: 'text/html' }))!.text()
    expect(html).toContain('stx-offline-fallback')
  })
})

const html = (body: string, headers: Record<string, string> = {}) =>
new Response(`<html><head></head><body>${body}</body></html>`, { status: 200, headers: { 'Content-Type': 'text/html', ...headers } })
const json = (value: unknown, headers: Record<string, string> = {}) =>
new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } })
const never = () => new Promise<Response | null>(() => {})
const later = (ms: number, response: () => Response | null) => new Promise<Response | null>(resolve => setTimeout(() => resolve(response()), ms))

describe('a kept screen (stale-while-revalidate)', () => {
  it('retains explicitly static shells through no-store revalidation and offline cold starts', async () => {
    let online = true
    let body = 'Original relaxation shell'
    const sw = runWorker({ enabled: true, pages: ['/m/relax'], staticPages: ['/m/relax'] }, () => online ? new Response(body, { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }) : null)
    await sw.install()
    body = 'Updated relaxation shell'
    await sw.request('http://app.test/m/relax', { Accept: 'text/html' })
    await sw.settle()
    online = false
    expect(await (await sw.request('http://app.test/m/relax', { Accept: 'text/html' }))!.text()).toContain(body)
    expect(await (await sw.request('http://app.test/m/relax', { 'X-STX-Router': 'true', Accept: 'text/html' }))!.text()).toContain('Original relaxation shell')
    await sw.settle()
  })

  it('keeps a route declared static through no-store visits, so any value of it opens offline', async () => {
    let online = true
    let build = 'install'
    const page = (id: string) => `<html><script data-stx-route-params>(function(){var p={"id":"${id}"};window.__stx_rp=p})()</script>Player ${build}</html>`
    const sw = runWorker({ enabled: true, pages: [], routes: ['/m/go/:id'], staticPages: ['/m/go/:id'] }, url => online
      ? new Response(page(url.split('/').pop()!), { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'private, no-store' } })
      : null)
    await sw.install()
    build = 'visited'
    await sw.request('http://app.test/m/go/7', { Accept: 'text/html' })
    await sw.settle()
    online = false
    // The one visited, and one never opened: both from the visit's copy.
    expect(await (await sw.request('http://app.test/m/go/7', { Accept: 'text/html' }))!.text()).toContain('Player visited')
    const never = await (await sw.request('http://app.test/m/go/9', { Accept: 'text/html' }))!.text()
    expect(never).toContain('Player visited')
    expect(never).toContain('"id":"9"')
    await sw.settle()
  })

  it('does not keep a no-store route that is not declared static beyond its install copy', async () => {
    let build = 'install'
    const sw = runWorker({ enabled: true, pages: [], routes: ['/m/go/:id'] }, () => new Response(`Player ${build}`, { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }))
    await sw.install()
    build = 'visited'
    await sw.request('http://app.test/m/go/7', { Accept: 'text/html' })
    await sw.settle()
    expect(sw.stores.get('stx-shell-b1')!.has('http://app.test/m/go/7')).toBe(false)
  })

  it('evicts no-store pages unless the app explicitly declares a static shell', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m/private'] }, () => new Response('Personal page', { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }))
    await sw.install()
    await sw.request('http://app.test/m/private', { Accept: 'text/html' })
    await sw.settle()
    expect(sw.stores.get('stx-shell-b1')!.has('http://app.test/m/private')).toBe(false)
  })
  it('is answered at once, without waiting on a network that has not answered', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'] }, never)
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/m', html('Kept')]]))
    const started = Date.now()
    const page = await sw.request('http://app.test/m', { Accept: 'text/html' })
    expect(await page!.text()).toContain('Kept')
    expect(Date.now() - started).toBeLessThan(200)
    expect(sw.fetched).toContain('http://app.test/m')
  })

  it('takes the newer answer behind it and tells every open page', async () => {
    let body = 'Old'
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html(body))
    sw.clients.push(client(), client('hidden'))
    await sw.install()
    body = 'New'
    const first = await sw.request('http://app.test/m', { Accept: 'text/html' })
    expect(await first!.text()).toContain('Old')
    await sw.settle()
    for (const open of sw.clients)
      expect(open.messages).toEqual([{ type: 'stx:updated', url: 'http://app.test/m', kind: 'page', fragment: false }])
    const second = await sw.request('http://app.test/m', { Accept: 'text/html' })
    expect(await second!.text()).toContain('New')
  })

  it('says nothing when the answer is the same, or differs only in its nonce', async () => {
    let nonce = 'a'
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html(`<script nonce="${nonce}">1</script>Same`))
    sw.clients.push(client())
    await sw.install()
    await sw.request('http://app.test/m', { Accept: 'text/html' })
    nonce = 'b'
    await sw.request('http://app.test/m', { Accept: 'text/html' })
    await sw.settle()
    expect(sw.clients[0]!.messages).toEqual([])
  })

  it('trusts a matching ETag over the body', async () => {
    let body = 'One'
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html(body, { ETag: '"v1"' }))
    sw.clients.push(client())
    await sw.install()
    body = 'Two'
    await sw.request('http://app.test/m', { Accept: 'text/html' })
    await sw.settle()
    expect(sw.clients[0]!.messages).toEqual([])
  })

  it('keeps a fragment apart from its page, and says which one changed', async () => {
    let body = 'A'
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html(body))
    sw.clients.push(client())
    await sw.install()
    body = 'B'
    await sw.request('http://app.test/m', { 'X-STX-Router': 'true', 'Accept': 'text/html' })
    await sw.settle()
    expect(sw.clients[0]!.messages).toEqual([{ type: 'stx:updated', url: 'http://app.test/m', kind: 'page', fragment: true }])
    expect(await (await sw.stores.get('stx-shell-b1')!.get('http://app.test/m?__stx_fragment=1'))!.text()).toContain('B')
    expect(await (await sw.stores.get('stx-shell-b1')!.get('http://app.test/m'))!.text()).toContain('A')
  })

  it('keeps a copy whose headers describe the decoded body it holds', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html('Body', { 'Content-Encoding': 'gzip', 'Content-Length': '12' }))
    await sw.request('http://app.test/m', { Accept: 'text/html' })
    await sw.settle()
    const kept = sw.stores.get('stx-shell-b1')!.get('http://app.test/m')!
    expect(kept.headers.get('Content-Encoding')).toBeNull()
    expect(kept.headers.get('Content-Length')).toBeNull()
    expect(kept.headers.get('X-STX-Kept-At')).not.toBeNull()
  })

  it('never keeps a redirect, an error or another origin\'s answer', async () => {
    let answer: () => Response = () => html('Kept')
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => answer())
    await sw.install()
    const redirected = html('Sign in')
    Object.defineProperty(redirected, 'redirected', { value: true })
    for (const next of [() => redirected, () => new Response('down', { status: 503 }), () => Object.defineProperty(html('x'), 'type', { value: 'opaque' })]) {
      answer = next
      await sw.request('http://app.test/m', { Accept: 'text/html' })
      await sw.settle()
      expect(await sw.stores.get('stx-shell-b1')!.get('http://app.test/m')!.clone().text()).toContain('Kept')
    }
  })

  it('goes to the network first for a pull to refresh and for a networkFirst path', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m', '/m/live'], networkFirst: ['/m/live'] }, () => html('Fresh'))
    sw.stores.set('stx-shell-b1', new Map([
      ['http://app.test/m', html('Kept')],
      ['http://app.test/m/live', html('Kept')],
    ]))
    expect(await (await sw.request('http://app.test/m', { Accept: 'text/html' }, { cache: 'no-cache' }))!.text()).toContain('Fresh')
    expect(await (await sw.request('http://app.test/m/live', { Accept: 'text/html' }))!.text()).toContain('Fresh')
    expect(await (await sw.request('http://app.test/m', { Accept: 'text/html' }))!.text()).toContain('Kept')
  })

  it('falls back to the kept copy when a network-first request goes unanswered', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'], networkTimeoutMs: 500 }, never)
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/m', html('Kept')]]))
    expect(await (await sw.request('http://app.test/m', { Accept: 'text/html' }, { cache: 'no-cache' }))!.text()).toContain('Kept')
  })
})

/**
 * A kept page links its module bundles (/_stx/modules.<hash>.js), which only
 * the server process that rendered it can answer. After a deploy the new
 * process answers the old hashes 404, so a kept page whose bundles were not
 * kept beside it opened cold with nothing bound: every {{ }} empty, every
 * button dead, until a revalidation happened to replace it.
 */
describe('a kept screen whose module bundles are not kept', () => {
  const BUNDLE = '/_stx/modules.0123456789abcdef.js'
  const linking = (body: string) => html(`<script data-stx-modules src="${BUNDLE}"></script>${body}`)

  it('is answered at once when its bundles are kept too', async () => {
    const sw = runWorker({ enabled: true, pages: ['/coaches'] }, never)
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/coaches', linking('Kept')]]))
    sw.stores.set('stx-assets', new Map([[`http://app.test${BUNDLE}`, new Response('/* bundle */')]]))
    const started = Date.now()
    const page = await sw.request('http://app.test/coaches', { Accept: 'text/html' }, { mode: 'navigate' })
    expect(await page!.text()).toContain('Kept')
    expect(Date.now() - started).toBeLessThan(200)
  })

  it('goes to the network first otherwise, and keeps what it answers', async () => {
    const sw = runWorker({ enabled: true, pages: ['/coaches'] }, () => html('Fresh'))
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/coaches', linking('Kept')]]))
    const page = await sw.request('http://app.test/coaches', { Accept: 'text/html' }, { mode: 'navigate' })
    expect(await page!.text()).toContain('Fresh')
    await sw.settle()
    expect(await sw.stores.get('stx-shell-b1')!.get('http://app.test/coaches')!.clone().text()).toContain('Fresh')
  })

  it('does the same for a fragment the router asks for', async () => {
    const sw = runWorker({ enabled: true, pages: ['/coaches'] }, () => html('Fresh'))
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/coaches?__stx_fragment=1', linking('Kept')]]))
    const page = await sw.request('http://app.test/coaches', { 'X-STX-Router': 'true', 'Accept': 'text/html' })
    expect(await page!.text()).toContain('Fresh')
  })

  it('waits for a slow network rather than show the copy that cannot bind', async () => {
    const sw = runWorker({ enabled: true, pages: ['/coaches'], networkTimeoutMs: 500 }, () => later(800, () => html('Slow')))
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/coaches', linking('Kept')]]))
    expect(await (await sw.request('http://app.test/coaches', { Accept: 'text/html' }))!.text()).toContain('Slow')
  })

  it('still stands in when there is no network at all', async () => {
    const sw = runWorker({ enabled: true, pages: ['/coaches'] }, () => null)
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/coaches', linking('Kept')]]))
    expect(await (await sw.request('http://app.test/coaches', { Accept: 'text/html' }, { mode: 'navigate' }))!.text()).toContain('Kept')
  })
})

describe('a screen never kept', () => {
  it('waits for the network, however slow, when nothing could stand in', async () => {
    const sw = runWorker({ enabled: true, pages: [], networkTimeoutMs: 500 }, () => later(700, () => html('Slow')))
    expect(await (await sw.request('http://app.test/m/new', { Accept: 'text/html' }))!.text()).toContain('Slow')
    await sw.settle()
    expect(sw.stores.get('stx-shell-b1')!.has('http://app.test/m/new')).toBe(true)
  })

  it('gets the route\'s kept page after the timeout, and keeps the late answer', async () => {
    const page = (id: string) => `<html><head><script data-stx-route-params>(function(){var p={"id":"${id}"};window.__stx_rp=p})()</script></head><body>Session</body></html>`
    let slow = false
    const sw = runWorker({ enabled: true, pages: [], routes: ['/m/workout/:id'], networkTimeoutMs: 500 }, url => slow ? later(800, () => new Response(page('late'), { status: 200 })) : new Response(page('0'), { status: 200 }))
    await sw.install()
    slow = true
    const started = Date.now()
    const answer = await sw.request('http://app.test/m/workout/42', { Accept: 'text/html' })
    expect(Date.now() - started).toBeLessThan(750)
    expect(await answer!.text()).toContain('var p={"id":"42"}')
    await sw.settle()
    expect(await sw.stores.get('stx-shell-b1')!.get('http://app.test/m/workout/42')!.clone().text()).toContain('"late"')
  })
})

describe('API reads', () => {
  const read = (sw: ReturnType<typeof runWorker>, token = 'a', options: RequestOptions = {}) =>
  sw.request('http://app.test/api/calendar', { Authorization: `Bearer ${token}` }, options)

  it('tells open pages when the server cannot be reached, and when it can again', async () => {
    let online = true
    const sw = runWorker({ enabled: true }, () => online ? json({ value: 1 }) : null)
    sw.clients.push(client())
    await read(sw)
    await sw.settle()
    expect(sw.clients[0]!.messages).toEqual([])
    online = false
    // Answered from the kept copy, so the page itself never sees a failure.
    expect(await (await read(sw))!.json()).toEqual({ value: 1 })
    await sw.settle()
    expect(sw.clients[0]!.messages.at(-1)).toMatchObject({ type: 'stx:reachability', reachable: false })
    expect(sw.clients[0]!.messages.at(-1).at).toBeGreaterThan(0)
    online = true
    await read(sw)
    await sw.settle()
    expect(sw.clients[0]!.messages.at(-1)).toMatchObject({ type: 'stx:reachability', reachable: true })
    expect(sw.clients[0]!.messages.filter((m: any) => m.type === 'stx:reachability')).toHaveLength(2)
    // A page that opens later asks, and hears the current answer.
    await sw.message({ type: 'stx:reachability?' })
    expect(sw.clients[0]!.messages.at(-1)).toMatchObject({ type: 'stx:reachability', reachable: true })
  })

  it('never reads, writes or falls back to an offline copy for no-store requests', async () => {
    let value = 1
    let online = true
    const sw = runWorker({ enabled: true }, () => online ? json({ value }) : null)
    await read(sw)
    await sw.settle()
    value = 2
    expect(await (await read(sw, 'a', { cache: 'no-store' }))!.json()).toEqual({ value: 2 })
    await sw.settle()
    expect(await [...sw.stores.get('stx-data')!.values()][0]!.clone().json()).toEqual({ value: 1 })
    online = false
    await expect(read(sw, 'a', { cache: 'no-store' })).rejects.toThrow('offline')
  })

  it('does not retain no-store responses and evicts a previously kept answer', async () => {
    let privateRead = false
    const sw = runWorker({ enabled: true }, () => {
      const response = json({ value: privateRead ? 'live' : 'kept' })
      if (privateRead) response.headers.set('Cache-Control', 'private, NO-STORE, max-age=0')
      return response
    })
    await read(sw)
    await sw.settle()
    privateRead = true
    await read(sw)
    await sw.settle()
    expect(sw.stores.get('stx-data')!.size).toBe(0)
    expect(await (await read(sw))!.json()).toEqual({ value: 'live' })
    await sw.settle()
    expect(sw.stores.get('stx-data')!.size).toBe(0)
  })

  it('answer the kept copy at once, refresh it behind, and say when it changed', async () => {
    let value = 1
    const sw = runWorker({ enabled: true }, () => json({ value }))
    sw.clients.push(client())
    expect(await (await read(sw))!.json()).toEqual({ value: 1 })
    await sw.settle()
    expect(sw.clients[0]!.messages).toEqual([])
    value = 2
    expect(await (await read(sw))!.json()).toEqual({ value: 1 })
    await sw.settle()
    expect(sw.clients[0]!.messages).toEqual([{ type: 'stx:updated', url: 'http://app.test/api/calendar', kind: 'api', fragment: false }])
    expect(await (await read(sw))!.json()).toEqual({ value: 2 })
    await sw.settle()
    expect(sw.clients[0]!.messages.length).toBe(1)
  })

  it('are kept per signed-in token', async () => {
    let value = 'a'
    const sw = runWorker({ enabled: true }, () => json({ value }))
    await read(sw, 'a')
    await sw.settle()
    value = 'b'
    expect(await (await read(sw, 'b'))!.json()).toEqual({ value: 'b' })
    await sw.settle()
    expect(sw.stores.get('stx-data')!.size).toBe(2)
  })

  it('go to the network after the app wrote, so the write shows', async () => {
    let value = 'before'
    const sw = runWorker({ enabled: true }, () => json({ value }))
    await read(sw)
    await sw.settle()
    value = 'after'
    expect(await sw.request('http://app.test/api/calendar/5', {}, { method: 'POST' })).toBeNull()
    await sw.settle()
    expect(await (await read(sw))!.json()).toEqual({ value: 'after' })
  })

  it('remember the last write across a worker restart', async () => {
    const shared = runWorker({ enabled: true }, () => json({ value: 'old' }))
    await read(shared)
    await shared.request('http://app.test/api/x', {}, { method: 'DELETE' })
    await shared.settle()
    const kept = shared.stores.get('stx-data')!
    expect([...kept.keys()].some(key => key.endsWith('/__stx_last_write__'))).toBe(true)
  })

  it('go to the network first for a pull to refresh, and fall back offline', async () => {
    let online = true
    let value = 1
    const sw = runWorker({ enabled: true }, () => online ? json({ value }) : null)
    await read(sw)
    await sw.settle()
    value = 2
    expect(await (await read(sw, 'a', { cache: 'no-cache' }))!.json()).toEqual({ value: 2 })
    await sw.settle()
    online = false
    expect(await (await read(sw, 'a', { cache: 'no-cache' }))!.json()).toEqual({ value: 2 })
  })
})

describe('a new build', () => {
  it('installs without taking over the running one', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html('x'))
    await sw.install()
    expect(sw.skipped).toBe(0)
  })

  it('takes over when no page of the app is on screen', async () => {
    const sw = runWorker({ enabled: true }, () => null)
    sw.clients.push(client('hidden'), client('visible'))
    await sw.message({ type: 'stx:activate-update', reason: 'hidden' })
    expect(sw.skipped).toBe(0)
    sw.clients[1]!.visibilityState = 'hidden'
    await sw.message({ type: 'stx:activate-update', reason: 'hidden' })
    expect(sw.skipped).toBe(1)
  })

  it('takes over when the only page just loaded, or when asked outright', async () => {
    const sw = runWorker({ enabled: true }, () => null)
    sw.clients.push(client(), client())
    await sw.message({ type: 'stx:activate-update', reason: 'load' })
    expect(sw.skipped).toBe(0)
    await sw.message({ type: 'stx:activate-update', force: true })
    expect(sw.skipped).toBe(1)
    sw.clients.pop()
    await sw.message({ type: 'stx:activate-update', reason: 'load' })
    expect(sw.skipped).toBe(2)
  })

  it('opens a cold start at once on the kept build, and leaves the new one waiting', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html('New build'))
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/m', html('Old build')]]))
    const waiting = { messages: [] as any[], postMessage(m: unknown) { this.messages.push(m) } }
    sw.self.registration.waiting = waiting
    const page = await sw.request('http://app.test/m', { Accept: 'text/html' }, { mode: 'navigate' })
    expect(await page!.text()).toContain('Old build')
    expect(waiting.messages).toEqual([])
  })

  it('with updateOnColdStart, takes over on a cold start, which opens on the network rather than the old build', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'], updateOnColdStart: true }, () => html('New build'))
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/m', html('Old build')]]))
    const waiting = { messages: [] as any[], postMessage(m: unknown) { this.messages.push(m) } }
    sw.self.registration.waiting = waiting
    const page = await sw.request('http://app.test/m', { Accept: 'text/html' }, { mode: 'navigate' })
    expect(await page!.text()).toContain('New build')
    expect(waiting.messages).toEqual([{ type: 'stx:activate-update', reason: 'cold-start' }])

    // With another page of the app open, the running build stays.
    waiting.messages = []
    sw.clients.push(client(), client())
    sw.stores.set('stx-shell-b1', new Map([['http://app.test/m', html('Old build')]]))
    const other = await sw.request('http://app.test/m', { Accept: 'text/html' }, { mode: 'navigate' })
    expect(await other!.text()).toContain('Old build')
    expect(waiting.messages).toEqual([])
  })

  it('keeps the running build\'s screens until it takes over, then drops them', async () => {
    const sw = runWorker({ enabled: true, pages: ['/m'] }, () => html('x'))
    sw.stores.set('stx-shell-b0', new Map([['http://app.test/m', html('Old')]]))
    await sw.install()
    expect(sw.stores.has('stx-shell-b0')).toBe(true)
    await sw.activate()
    expect(sw.stores.has('stx-shell-b0')).toBe(false)
    expect(sw.stores.has('stx-shell-b1')).toBe(true)
  })

  it('prunes files no kept screen links to, but not ones fetched lately', async () => {
    const page = '<html><head><link rel="stylesheet" href="/_stx/css.new.css"><script src="/_stx/app.new.js"></script></head></html>'
    const sw = runWorker({ enabled: true, pages: ['/m'] }, url => new Response(url.endsWith('.css') || url.endsWith('.js') ? 'x' : page, { status: 200 }))
    const old = Date.now() - 3 * 24 * 60 * 60 * 1000
    const stampedAt = (at: number) => new Response('x', { headers: { 'X-STX-Kept-At': String(at) } })
    sw.stores.set('stx-assets', new Map([
      ['http://app.test/_stx/css.old.css', stampedAt(old)],
      ['http://app.test/_stx/app.old.js', new Response('x')],
      ['http://app.test/_stx/lazy.js', stampedAt(Date.now())],
      ['http://app.test/assets/logo.png', stampedAt(old)],
    ]))
    await sw.install()
    await sw.activate()
    const kept = [...sw.stores.get('stx-assets')!.keys()].sort()
    expect(kept).toEqual([
      'http://app.test/_stx/app.new.js',
      'http://app.test/_stx/css.new.css',
      'http://app.test/_stx/lazy.js',
      'http://app.test/assets/logo.png',
    ])
  })

  it('caps the other files it keeps, the least recently fetched first', async () => {
    const sw = runWorker({ enabled: true, pages: [], assetsMaxEntries: 50 }, () => null)
    const assets = new Map<string, Response>()
    for (let i = 0; i < 60; i++)
      assets.set(`http://app.test/assets/${i}.png`, new Response('x', { headers: { 'X-STX-Kept-At': String(1000 + i) } }))
    sw.stores.set('stx-assets', assets)
    await sw.activate()
    const kept = [...sw.stores.get('stx-assets')!.keys()]
    expect(kept.length).toBe(50)
    expect(kept).not.toContain('http://app.test/assets/0.png')
    expect(kept).toContain('http://app.test/assets/59.png')
  })
})

/**
 * Precaching renders every listed screen on the server, and it starts as the
 * first page after sign-in loads. All at once (about 60 renders on one app)
 * it took the server's CPU for minutes, and the pages a person was opening
 * came back up to 2.7 times slower. So it is paced.
 */
describe('precache pacing', () => {
  const pageHtml = '<main>kept</main>'
  const isPage = (url: string) => !/\.(?:css|js)$/.test(url)

  it('asks for one screen at a time, in the order they are listed', async () => {
    let open = 0
    let peak = 0
    const order: string[] = []
    const sw = runWorker({ enabled: true, pages: ['/a', '/b', '/c'], precacheQuietMs: 0 }, async (url, request) => {
      if (!isPage(url)) return new Response('')
      order.push(`${url}${request!.headers.get('X-STX-Router') ? ' fragment' : ''}`)
      peak = Math.max(peak, ++open)
      await Bun.sleep(5)
      open--
      return new Response(pageHtml)
    })
    await sw.install()
    expect(peak).toBe(1)
    expect(order).toEqual(['/a', '/a fragment', '/b', '/b fragment', '/c', '/c fragment'])
  })

  it('waits until the page\'s own requests have been quiet', async () => {
    let foregroundDone = 0
    let firstPrecache = 0
    const sw = runWorker({ enabled: true, pages: ['/a'], precacheQuietMs: 60 }, async (url, request) => {
      if (url.includes('/m/open')) {
        await Bun.sleep(80)
        foregroundDone = Date.now()
        return new Response('<main>open</main>')
      }
      if (request!.headers.get('Purpose') === 'prefetch' && !firstPrecache)
        firstPrecache = Date.now()
      return new Response(pageHtml)
    })
    const foreground = sw.request('http://app.test/m/open', {}, { mode: 'navigate' })
    await sw.install()
    await foreground
    expect(firstPrecache).toBeGreaterThan(0)
    // Not while the page's own request was out, nor in the quiet after it.
    expect(firstPrecache - foregroundDone).toBeGreaterThanOrEqual(50)
  })

  it('backs off on 503 as the server asks, then keeps the screen', async () => {
    let calls = 0
    const sw = runWorker({ enabled: true, pages: ['/a'], precacheQuietMs: 0 }, (url, request) => {
      if (request!.headers.get('X-STX-Router')) return new Response(pageHtml)
      return ++calls === 1
        ? new Response('busy', { status: 503, headers: { 'Retry-After': '0' } })
        : new Response(pageHtml)
    })
    await sw.install()
    expect(calls).toBe(2)
    expect(await sw.stores.get('stx-shell-b1')?.get('http://app.test/a')?.text()).toBe(pageHtml)
  })

  it('gives a screen that stays busy three more tries, then moves on', async () => {
    const seen: string[] = []
    const sw = runWorker({ enabled: true, pages: ['/busy', '/next'], precacheQuietMs: 0 }, (url, request) => {
      if (request!.headers.get('X-STX-Router')) return new Response(pageHtml)
      seen.push(url)
      return url === '/busy' ? new Response('', { status: 429, headers: { 'Retry-After': '0' } }) : new Response(pageHtml)
    })
    await sw.install()
    expect(seen.filter(url => url === '/busy')).toHaveLength(4)
    expect(sw.stores.get('stx-shell-b1')?.has('http://app.test/busy')).toBe(false)
    expect(await sw.stores.get('stx-shell-b1')?.get('http://app.test/next')?.text()).toBe(pageHtml)
  })

  it('does not ask again for a screen this build already kept', async () => {
    let calls = 0
    const sw = runWorker({ enabled: true, pages: ['/a', '/b'], precacheQuietMs: 0 }, () => {
      calls++
      return new Response(pageHtml)
    })
    await sw.install()
    const first = calls
    expect(first).toBe(4)
    // An install the browser cut short runs again: what it kept stays kept.
    await sw.install()
    expect(calls).toBe(first)
  })
})
