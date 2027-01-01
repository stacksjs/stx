import { describe, expect, it } from 'bun:test'
import { useOutbox } from '../../src/composables/use-outbox'

function memory() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
}

let n = 0
const name = () => `test-${++n}`

describe('useOutbox', () => {
  it('persists a background write before returning while delivery is still waiting', async () => {
    const storage = memory()
    let finish!: (response: Response) => void
    let sent = false
    const outbox = useOutbox(name(), {
      storage,
      fetch: () => new Promise(resolve => { finish = resolve }),
      onSent: () => { sent = true },
    })
    const result = await outbox.send('/api/result', { method: 'POST', body: '{"rpe":8}', background: true })
    expect(result.status).toBe('queued')
    expect(outbox.entries()[0]?.body).toBe('{"rpe":8}')
    expect(storage.data.size).toBe(1)
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(sent).toBe(false)
    finish(new Response('{}'))
    await outbox.flush()
    expect(sent).toBe(true)
    expect(outbox.pending).toBe(0)
    outbox.stop()
  })

  it('sends each waiting entry once when two outboxes share a queue and a lock', async () => {
    const storage = memory()
    const queue = name()
    storage.setItem(`stx-outbox:${queue}`, JSON.stringify([{ id: 'e1', url: '/api/comment', method: 'POST', headers: {}, body: '{"body":"hi"}', createdAt: 1, attempts: 1, nextAt: 0, idempotencyKey: 'e1' }]))
    let holder = ''
    let sends = 0
    const lockFor = (who: string) => ({
      acquire: () => { if (holder && holder !== who) return false; holder = who; return true },
      release: () => { if (holder === who) holder = '' },
    })
    const slowFetch = async () => { sends++; await new Promise(resolve => setTimeout(resolve, 20)); return new Response('{}') }
    // Two screens, each with its own outbox object over the one stored queue.
    const first = useOutbox(queue, { storage, fetch: slowFetch, lock: lockFor('first') })
    first.stop()
    const second = useOutbox(queue, { storage, fetch: slowFetch, lock: lockFor('second') })
    await Promise.all([first.flush(true), second.flush(true)])
    expect(sends).toBe(1)
    expect(second.pending).toBe(0)
    expect(holder).toBe('')
    second.stop()
  })

  it('looks again later when another outbox holds the lock', async () => {
    const storage = memory()
    let held = true
    let sent = 0
    const outbox = useOutbox(name(), {
      storage,
      fetch: async () => { sent++; return new Response('{}', { status: 503 }) },
      lock: { acquire: () => !held, release: () => {} },
    })
    await outbox.send('/api/result', { method: 'POST', body: '{}' })
    expect(outbox.pending).toBe(1)
    const before = sent
    await outbox.flush(true)
    expect(sent).toBe(before)
    held = false
    await outbox.flush(true)
    expect(sent).toBe(before + 1)
    outbox.stop()
  })

  it('refuses to acknowledge a background save when persistence fails', async () => {
    let called = false
    const outbox = useOutbox(name(), {
      storage: { ...memory(), setItem: () => { throw new Error('Storage full') } },
      fetch: async () => { called = true; return new Response('{}') },
    })
    await expect(outbox.send('/api/result', { method: 'POST', background: true })).rejects.toThrow('Storage full')
    expect(called).toBe(false)
    expect(outbox.pending).toBe(0)
    outbox.stop()
  })

  it('does not fall back to memory when the browser storage quota is full', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { ...memory(), setItem: () => { throw new Error('Quota exceeded') } } })
    const outbox = useOutbox(name(), { fetch: async () => new Response('{}') })
    try {
      await expect(outbox.send('/api/result', { method: 'POST', background: true })).rejects.toThrow('Quota exceeded')
      expect(outbox.pending).toBe(0)
    }
    finally {
      outbox.stop()
      if (original) Object.defineProperty(globalThis, 'localStorage', original)
      else Reflect.deleteProperty(globalThis, 'localStorage')
    }
  })
  it('sends straight away when the server answers', async () => {
    const calls: string[] = []
    const outbox = useOutbox(name(), { storage: memory(), fetch: async (url) => { calls.push(url); return new Response('{}', { status: 200 }) } })
    const result = await outbox.send('/api/a', { method: 'POST', body: '{"x":1}' })
    expect(result.status).toBe('sent')
    expect(outbox.pending).toBe(0)
    expect(calls).toEqual(['/api/a'])
    outbox.stop()
  })

  it('keeps a write the network dropped and sends it when it can', async () => {
    let online = false
    const bodies: string[] = []
    const sent: string[] = []
    const outbox = useOutbox(name(), {
      storage: memory(),
      retryDelayMs: 10,
      fetch: async (_url, init) => {
        if (!online) throw new TypeError('Load failed')
        bodies.push(String(init.body))
        return new Response('{}', { status: 200 })
      },
      onSent: entry => sent.push(entry.id),
    })
    const counts: number[] = []
    outbox.subscribe(count => counts.push(count))
    const result = await outbox.send('/api/complete', { method: 'POST', body: '{"rpe":6}', headers: { 'Content-Type': 'application/json' }, meta: { workout: 5 } })
    expect(result.status).toBe('queued')
    expect(outbox.pending).toBe(1)
    expect(outbox.entries()[0]!.meta).toEqual({ workout: 5 })

    online = true
    await outbox.flush(true)
    expect(outbox.pending).toBe(0)
    expect(bodies).toEqual(['{"rpe":6}'])
    expect(sent).toHaveLength(1)
    expect(counts).toEqual([1, 0])
    outbox.stop()
  })

  it('treats a 5xx or 429 as not there yet, and a 4xx as an answer', async () => {
    let status = 503
    const rejected: number[] = []
    const outbox = useOutbox(name(), {
      storage: memory(),
      fetch: async () => new Response('{}', { status }),
      onRejected: (_entry, response) => rejected.push(response.status),
    })
    expect((await outbox.send('/api/x', { method: 'POST' })).status).toBe('queued')
    status = 422
    await outbox.flush(true)
    expect(outbox.pending).toBe(0)
    expect(rejected).toEqual([422])
    // A 4xx straight away is the caller's to handle, not queued.
    const direct = await outbox.send('/api/y', { method: 'POST' })
    expect(direct.status).toBe('rejected')
    outbox.stop()
  })

  it('keeps a write whose credentials were not ready, and sends it once they are', async () => {
    let signedIn = false
    const outbox = useOutbox(name(), { storage: memory(), fetch: async () => new Response('{}', { status: signedIn ? 200 : 401 }) })
    expect((await outbox.send('/api/me', { method: 'POST' })).status).toBe('queued')
    signedIn = true
    await outbox.flush(true)
    expect(outbox.pending).toBe(0)
    outbox.stop()
  })

  it('outlives a reload: a new outbox over the same storage sends what was waiting', async () => {
    const storage = memory()
    const id = name()
    const first = useOutbox(id, { storage, fetch: async () => { throw new TypeError('offline') } })
    await first.send('/api/z', { method: 'POST', body: 'a' })
    first.stop()

    const delivered: string[] = []
    const second = useOutbox(id, { storage, fetch: async (url) => { delivered.push(url); return new Response('', { status: 204 }) } })
    await second.flush(true)
    expect(delivered).toEqual(['/api/z'])
    expect(second.pending).toBe(0)
    second.stop()
  })

  it('keeps order: a write behind a waiting one waits too', async () => {
    let online = false
    const order: string[] = []
    const outbox = useOutbox(name(), {
      storage: memory(),
      fetch: async (url) => {
        if (!online) throw new TypeError('offline')
        order.push(url)
        return new Response('', { status: 200 })
      },
    })
    await outbox.send('/api/1', { method: 'POST' })
    online = true
    // The network is back, but /api/1 is still waiting: /api/2 goes after it.
    await outbox.send('/api/2', { method: 'POST' })
    await outbox.flush(true)
    expect(order).toEqual(['/api/1', '/api/2'])
    outbox.stop()
  })
})

describe('useOutbox: delivering once, in time', () => {
  it('sends one Idempotency-Key per entry, the same on every attempt', async () => {
    let online = false
    const keys: string[] = []
    const outbox = useOutbox(name(), {
      storage: memory(),
      fetch: async (_url, init) => {
        keys.push((init.headers as Record<string, string>)['Idempotency-Key']!)
        if (!online) throw new TypeError('Load failed')
        return new Response('{}', { status: 200 })
      },
    })
    const result = await outbox.send('/api/a', { method: 'POST', body: '{}' })
    expect(result.status).toBe('queued')
    await outbox.flush(true)
    online = true
    await outbox.flush(true)
    expect(keys.length).toBe(3)
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toBe((result as any).entry.id)

    // A key of the caller's own is left as it is, and the header can be turned off.
    await outbox.send('/api/b', { method: 'POST', headers: { 'idempotency-key': 'mine' } })
    expect(keys.at(-1)).toBeUndefined()
    outbox.stop()
    const plain = useOutbox(name(), { storage: memory(), idempotency: false, fetch: async (_u, init) => { keys.push(JSON.stringify(init.headers)); return new Response('{}') } })
    await plain.send('/api/c', { method: 'POST' })
    expect(keys.at(-1)).toBe('{}')
    plain.stop()
  })

  it('gives up on an attempt after timeoutMs and keeps the write', async () => {
    let aborted = false
    const outbox = useOutbox(name(), {
      storage: memory(),
      timeoutMs: 30,
      fetch: (_url, init) => new Promise((_, reject) => {
        init.signal!.addEventListener('abort', () => {
          aborted = true
          reject(new DOMException('aborted', 'AbortError'))
        })
      }),
    })
    const started = Date.now()
    const result = await outbox.send('/api/slow', { method: 'POST' })
    expect(result.status).toBe('queued')
    expect(aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(500)
    outbox.stop()
  })
})

describe('useOutbox: a waiting write shown on the reads it changes', () => {
  const target = { key: 'weights', url: '/api/health/weight?days=90' }

  it('applies waiting writes that affect a read, oldest first, and lists them', async () => {
    const outbox = useOutbox(name(), {
      storage: memory(),
      fetch: async () => { throw new TypeError('offline') },
      overlays: { addWeight: (list: number[], entry) => [...list, JSON.parse(entry.body!).kg] },
    })
    await outbox.send('/api/health/weight', { method: 'POST', body: '{"kg":80}', affects: ['/api/health/weight'], overlay: 'addWeight' })
    await outbox.send('/api/health/weight', { method: 'POST', body: '{"kg":81}', affects: ['weights'], apply: (list: number[]) => [...list, 81] })
    await outbox.send('/api/other', { method: 'POST', affects: ['/api/other'], apply: () => 'never' })
    expect(outbox.overlay(target, [79])).toEqual([79, 80, 81])
    expect(outbox.pendingFor('/api/health/weight').length).toBe(1)
    expect(outbox.pendingFor('weights').length).toBe(1)
    const first = outbox.entries()[0]!
    expect(outbox.overlay(target, [79], first.id)).toEqual([79, 80])
    outbox.stop()
  })

  it('tells the page when it changes, and which entry reached the server', async () => {
    let online = false
    const heard: any[] = []
    const listener = (event: Event) => heard.push((event as CustomEvent).detail)
    window.addEventListener('stx:outbox', listener)
    const outbox = useOutbox(name(), {
      storage: memory(),
      fetch: async () => {
        if (!online) throw new TypeError('offline')
        return new Response('{}')
      },
    })
    await outbox.send('/api/a', { method: 'POST', affects: ['a'] })
    online = true
    await outbox.flush(true)
    window.removeEventListener('stx:outbox', listener)
    expect(heard.map(d => [d.pending, d.sent ? d.sent.affects : null])).toEqual([[1, null], [1, ['a']], [0, null]])
    outbox.stop()
  })

  it('is on the page registry cached queries read, until stopped', () => {
    const box = name()
    const outbox = useOutbox(box, { storage: memory() })
    expect((globalThis as any).__stx_outboxes.get(box)).toBe(outbox)
    outbox.stop()
    expect((globalThis as any).__stx_outboxes.has(box)).toBe(false)
  })

  it('honors Retry-After headers on 429 and 503 responses', async () => {
    const before = Date.now()
    const outbox = useOutbox(name(), {
      storage: memory(),
      retryDelayMs: 1000,
      fetch: async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '45' } }),
    })
    const result = await outbox.send('/api/rate-limited', { method: 'POST' })
    expect(result.status).toBe('queued')
    const [entry] = outbox.entries()
    expect(entry!.nextAt - before).toBeGreaterThanOrEqual(44_000)
    outbox.stop()
  })

  it('partitions FIFO ordering by orderKey so one stalled resource does not block others', async () => {
    const seen: string[] = []
    let blockA = true
    const outbox = useOutbox(name(), {
      storage: memory(),
      retryDelayMs: 60_000,
      orderKey: entry => String(entry.meta?.lane ?? 'default'),
      fetch: async (url) => {
        seen.push(url)
        if (url.includes('/a/') && blockA) return new Response('busy', { status: 503 })
        return new Response('ok', { status: 200 })
      },
    })
    expect((await outbox.send('/a/1', { method: 'POST', meta: { lane: 'a' } })).status).toBe('queued')
    expect((await outbox.send('/a/2', { method: 'POST', meta: { lane: 'a' } })).status).toBe('queued')
    // Lane 'b' delivers immediately even though lane 'a' is stalled!
    expect((await outbox.send('/b/1', { method: 'POST', meta: { lane: 'b' } })).status).toBe('sent')
    expect(outbox.entries().map(e => e.url)).toEqual(['/a/1', '/a/2'])
    blockA = false
    await outbox.flush(true)
    expect(outbox.entries()).toEqual([])
    expect(seen).toEqual(['/a/1', '/b/1', '/a/1', '/a/2'])
    outbox.stop()
  })

  it('supports per-entry dynamic timeoutMs', async () => {
    const seenTimeouts: number[] = []
    const outbox = useOutbox(name(), {
      storage: memory(),
      timeoutMs: (entry) => {
        const ms = entry.url.includes('upload') ? 60_000 : 5_000
        seenTimeouts.push(ms)
        return ms
      },
      fetch: async () => new Response('ok', { status: 200 }),
    })
    await outbox.send('/api/upload', { method: 'POST' })
    await outbox.send('/api/ping', { method: 'POST' })
    expect(seenTimeouts).toEqual([60_000, 5_000])
    outbox.stop()
  })
})
