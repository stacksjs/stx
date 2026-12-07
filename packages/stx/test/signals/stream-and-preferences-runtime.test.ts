import { describe, expect, it } from 'bun:test'
import { SIGNALS_STORAGE_RUNTIME } from '../../src/client/signals-storage-runtime'
import { SIGNALS_STREAM_RUNTIME } from '../../src/client/signals-stream-runtime'
import { generateSignalsRuntimeDev } from '../../src/signals'

function makeHarness(extras: Record<string, unknown> = {}) {
  const destroyCallbacks: Array<() => void> = []
  const listeners = new Map<string, Set<(e: any) => void>>()
  const docListeners = new Map<string, Set<(e: any) => void>>()
  const storageMap = new Map<string, string>()
  const doc = {
    hidden: false,
    addEventListener: (t: string, fn: (e: any) => void) => { (docListeners.get(t) ?? docListeners.set(t, new Set()).get(t)!).add(fn) },
    removeEventListener: (t: string, fn: (e: any) => void) => { docListeners.get(t)?.delete(fn) },
  }
  const win = {
    addEventListener: (t: string, fn: (e: any) => void) => { (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(fn) },
    removeEventListener: (t: string, fn: (e: any) => void) => { listeners.get(t)?.delete(fn) },
  }
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storageMap.set(k, String(v)) },
  }

  function state(initial: any) {
    let val = initial
    const subs = new Set<() => void>()
    const fn: any = () => val
    fn.set = (next: any) => {
      val = next
      for (const s of subs) s()
    }
    fn._subs = subs
    return fn
  }

  const prelude = `
    function effect(fn) { fn(); }
    function onDestroy(fn) { __destroyCallbacks.push(fn); }
    function __stxHeaders(h) { return (typeof h === 'function' ? h() : h) || {}; }
    function __stxRawBody(b) { return b instanceof Uint8Array; }
    async function __stxHttpError(r) { const e = new Error('HTTP ' + r.status); e.status = r.status; return e; }
  `

  const scopeKeys = ['state', '__destroyCallbacks', 'window', 'document', 'localStorage', 'sessionStorage', '__stxFetch', ...Object.keys(extras)]
  const scopeVals = [state, destroyCallbacks, win, doc, storage, storage, extras.__stxFetch ?? (() => Promise.reject(new Error('no fetch'))), ...Object.values(extras)]

  // eslint-disable-next-line no-new-func
  const api = new Function(...scopeKeys, `${prelude}\n${SIGNALS_STORAGE_RUNTIME}\n${SIGNALS_STREAM_RUNTIME}\nreturn { useStream, useEventSource, usePreferences }`)(...scopeVals)

  return {
    api,
    doc,
    storageMap,
    emitWindow: (type: string, e: any) => { for (const fn of listeners.get(type) ?? []) fn(e) },
    emitDoc: (type: string, e?: any) => { for (const fn of docListeners.get(type) ?? []) fn(e) },
    destroy: () => { for (const fn of destroyCallbacks) fn() },
  }
}

describe('useStream, useEventSource, and usePreferences runtime', () => {
  it('embeds SIGNALS_STREAM_RUNTIME exactly once in generated signals runtime', () => {
    const runtime = generateSignalsRuntimeDev()
    const first = runtime.indexOf(SIGNALS_STREAM_RUNTIME)
    expect(first).toBeGreaterThan(-1)
    expect(runtime.indexOf(SIGNALS_STREAM_RUNTIME, first + 1)).toBe(-1)
    expect(runtime).toContain('window.useStream = useStream')
    expect(runtime).toContain('window.useEventSource = useEventSource')
    expect(runtime).toContain('window.usePreferences = usePreferences')
  })

  it('useStream reassembles split NDJSON chunks and aborts cleanly on destroy', async () => {
    const encoder = new TextEncoder()
    const chunks = [
      encoder.encode('{"step":1,"bytes":100}\n{"step":2,'),
      encoder.encode('"bytes":250}\n{"step":3,"done":true}'),
    ]
    const seen: any[] = []
    let completedWith: any[] = []

    const h = makeHarness({
      __stxFetch: async (_src: string, _url: string, init: any) => {
        expect(init.method).toBe('POST')
        expect(init.body).toBe(JSON.stringify({ root: '/tmp' }))
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) controller.enqueue(c)
            controller.close()
          },
        })
        return new Response(body, { status: 200 })
      },
    })

    const stream = h.api.useStream('/api/measure', {
      method: 'POST',
      immediate: false,
      onChunk: (item: any) => seen.push(item),
      onComplete: (all: any[]) => { completedWith = all },
    })

    expect(stream.streaming()).toBe(false)
    await stream.start({ root: '/tmp' })

    expect(stream.done()).toBe(true)
    expect(stream.streaming()).toBe(false)
    expect(stream.error()).toBeNull()
    expect(seen).toEqual([
      { step: 1, bytes: 100 },
      { step: 2, bytes: 250 },
      { step: 3, done: true },
    ])
    expect(completedWith).toHaveLength(3)
    expect(stream.data()).toEqual({ step: 3, done: true })

    stream.reset()
    expect(stream.items()).toEqual([])
    expect(stream.data()).toBeNull()
    h.destroy()
  })

  it('useEventSource parses JSON, handles named events, pauses when hidden, and reconnects', async () => {
    const created: any[] = []
    class MockEventSource {
      url: string
      closed = false
      onopen: ((e?: any) => void) | null = null
      onmessage: ((e?: any) => void) | null = null
      onerror: ((e?: any) => void) | null = null
      named = new Map<string, Array<(e?: any) => void>>()
      constructor(url: string) {
        this.url = url
        created.push(this)
      }
      addEventListener(name: string, fn: (e?: any) => void) {
        ;(this.named.get(name) ?? this.named.set(name, []).get(name)!).push(fn)
      }
      close() { this.closed = true }
    }

    const h = makeHarness({ EventSource: MockEventSource })
    const sse = h.api.useEventSource('/api/events', {
      events: ['progress'],
      retryDelay: 20,
    })

    expect(created).toHaveLength(1)
    expect(sse.status()).toBe('CONNECTING')
    created[0].onopen?.()
    expect(sse.status()).toBe('OPEN')

    created[0].onmessage?.({ data: '{"ok":true}', lastEventId: 'evt-1' })
    expect(sse.data()).toEqual({ ok: true })
    expect(sse.lastEventId()).toBe('evt-1')

    for (const fn of created[0].named.get('progress') ?? []) {
      fn({ data: '{"pct":50}', lastEventId: 'evt-2' })
    }
    expect(sse.data()).toEqual({ pct: 50 })

    // Pauses while tab/window is hidden and resumes on return.
    h.doc.hidden = true
    h.emitDoc('visibilitychange')
    expect(created[0].closed).toBe(true)
    expect(sse.status()).toBe('CLOSED')

    h.doc.hidden = false
    h.emitDoc('visibilitychange')
    expect(created).toHaveLength(2)

    // Error triggers automatic backoff reconnect.
    created[1].onerror?.(new Error('drop'))
    await new Promise(r => setTimeout(r, 40))
    expect(created).toHaveLength(3)

    h.destroy()
    expect(created[2].closed).toBe(true)
  })

  it('usePreferences merges defaults, toggles/patches/resets, and syncs across windows', () => {
    const h = makeHarness()
    h.storageMap.set('app-prefs', JSON.stringify({ dockBadge: false }))

    const prefs = h.api.usePreferences('app-prefs', {
      dockBadge: true,
      hapticFeedback: true,
      theme: 'system',
    })

    // Preserves stored false while filling missing defaults.
    expect(prefs.get('dockBadge')).toBe(false)
    expect(prefs.get('hapticFeedback')).toBe(true)

    prefs.toggle('dockBadge')
    expect(prefs.get('dockBadge')).toBe(true)

    prefs.patch({ theme: 'dark', hapticFeedback: false })
    expect(prefs.values()).toEqual({ dockBadge: true, hapticFeedback: false, theme: 'dark' })

    // Cross-window storage event updates reactive state.
    h.emitWindow('storage', { key: 'app-prefs', newValue: JSON.stringify({ theme: 'light' }) })
    expect(prefs.get('theme')).toBe('light')
    expect(prefs.get('dockBadge')).toBe(true)

    prefs.reset()
    expect(prefs.values()).toEqual({ dockBadge: true, hapticFeedback: true, theme: 'system' })
    h.destroy()
  })
})
