import { beforeAll, describe, expect, it } from 'bun:test'
import { useBroadcastStream as moduleStream } from '../../src/composables/use-broadcast-stream'
import { generateSignalsRuntimeDev } from '../../src/signals'
import { STX_RUNTIME_GLOBALS } from '../../src/runtime-globals'

beforeAll(() => {
  // eslint-disable-next-line no-new-func
  new Function(generateSignalsRuntimeDev())()
})

for (const name of ['module', 'runtime'] as const) {
  describe(`authenticated broadcast stream (${name})`, () => {
    for (const failure of ['refused response', 'rejected request'] as const) {
      it(`reports an initial ${failure} before reconnecting`, async () => {
        const useBroadcastStream: typeof moduleStream = name === 'module'
          ? moduleStream
          : (globalThis as unknown as { window: { stx: { useBroadcastStream: typeof moduleStream } } }).window.stx.useBroadcastStream
        const statuses: boolean[] = []
        let requests = 0
        let connected = 0
        const stream = useBroadcastStream({
          endpoint: '/notifications/events', reconnectDelay: 30000,
          request: async () => {
            requests++
            if (failure === 'rejected request') throw new Error('Offline')
            return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })
          },
          onStatus: value => { statuses.push(value) },
          onConnected: () => { connected++ },
          onMessage: () => {},
        })
        try {
          // The immediately settled request and body cancellation finish in
          // microtasks; observe the result on the next event-loop turn.
          await Bun.sleep(0)
          expect(statuses).toEqual([false])
          expect(requests).toBe(1)
          expect(connected).toBe(0)
        }
        finally { stream.close() }
      })
    }

    it('reads split frames and closes without reconnecting', async () => {
      const useBroadcastStream: typeof moduleStream = name === 'module'
        ? moduleStream
        : (globalThis as unknown as { window: { stx: { useBroadcastStream: typeof moduleStream } } }).window.stx.useBroadcastStream
      expect(typeof useBroadcastStream).toBe('function')
      expect(STX_RUNTIME_GLOBALS).toContain('useBroadcastStream')
      let requests = 0
      let signal: AbortSignal | undefined
      let received!: (frame: unknown) => void
      const message = new Promise(resolve => { received = resolve })
      const encoder = new TextEncoder()
      const statuses: boolean[] = []
      let connected = 0
      const stream = useBroadcastStream({
        endpoint: '/notifications/events', reconnectDelay: 5,
        request: async (path, init) => {
          requests++
          expect(path).toBe('/notifications/events')
          expect(init?.cache).toBe('no-store')
          expect(new Headers(init?.headers).get('accept')).toBe('text/event-stream')
          signal = init?.signal as AbortSignal
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"channel":"private.account.7","event":"notifications.'))
              controller.enqueue(encoder.encode('created","data":{"unread":1}}\n\n'))
              controller.close()
            },
          }), { headers: { 'content-type': 'text/event-stream' } })
        },
        onStatus: value => { statuses.push(value) },
        onConnected: () => { connected++ },
        onMessage: frame => { stream.close(); received(frame) },
      })
      try {
        expect(await message).toEqual({ channel: 'private.account.7', event: 'notifications.created', data: { unread: 1 } })
        await Bun.sleep(20)
        expect(signal?.aborted).toBe(true)
        expect(statuses).toContain(true)
        expect(statuses.at(-1)).toBe(false)
        expect(requests).toBe(1)
        expect(connected).toBe(1)
      }
      finally { stream.close() }
    })

    for (const status of [401, 403, 404] as const) {
      it(`stops retrying on terminal HTTP ${status} and surfaces error`, async () => {
        const useBroadcastStream: typeof moduleStream = name === 'module'
          ? moduleStream
          : (globalThis as unknown as { window: { stx: { useBroadcastStream: typeof moduleStream } } }).window.stx.useBroadcastStream
        const statuses: boolean[] = []
        const errors: Array<{ status?: number, message: string, terminal: boolean }> = []
        let requests = 0
        const stream = useBroadcastStream({
          endpoint: '/notifications/events',
          reconnectDelay: 5,
          request: async () => {
            requests++
            return new Response('Denied', { status })
          },
          onStatus: value => { statuses.push(value) },
          onError: err => { errors.push(err) },
          onMessage: () => {},
        })
        try {
          await Bun.sleep(30)
          expect(requests).toBe(1)
          expect(statuses).toEqual([false])
          expect(errors.length).toBe(1)
          expect(errors[0]!.status).toBe(status)
          expect(errors[0]!.terminal).toBe(true)
        }
        finally { stream.close() }
      })
    }

    it('parses SSE id lines and sends Last-Event-ID on reconnect', async () => {
      const useBroadcastStream: typeof moduleStream = name === 'module'
        ? moduleStream
        : (globalThis as unknown as { window: { stx: { useBroadcastStream: typeof moduleStream } } }).window.stx.useBroadcastStream
      const encoder = new TextEncoder()
      const seenLastEventIds: Array<string | null> = []
      const frames: unknown[] = []
      let resolveSecond!: () => void
      const secondRequest = new Promise<void>(resolve => { resolveSecond = resolve })
      let attempt = 0
      const stream = useBroadcastStream({
        endpoint: '/notifications/events',
        reconnectDelay: 5,
        request: async (_path, init) => {
          attempt++
          seenLastEventIds.push(new Headers(init?.headers).get('last-event-id'))
          if (attempt === 1) {
            return new Response(new ReadableStream({
              start(controller) {
                controller.enqueue(encoder.encode('id: evt-42\ndata: {"channel":"c","event":"e","data":1}\n\n'))
                controller.close()
              },
            }), { headers: { 'content-type': 'text/event-stream' } })
          }
          resolveSecond()
          return new Response(new ReadableStream({
            start(controller) {
              controller.close()
            },
          }), { headers: { 'content-type': 'text/event-stream' } })
        },
        onMessage: frame => { frames.push(frame) },
      })
      try {
        await secondRequest
        expect(frames).toEqual([{ channel: 'c', event: 'e', data: 1, id: 'evt-42' }])
        expect(seenLastEventIds[0]).toBeNull()
        expect(seenLastEventIds[1]).toBe('evt-42')
      }
      finally { stream.close() }
    })

    it('aborts and reconnects when heartbeatTimeoutMs elapses without bytes', async () => {
      const useBroadcastStream: typeof moduleStream = name === 'module'
        ? moduleStream
        : (globalThis as unknown as { window: { stx: { useBroadcastStream: typeof moduleStream } } }).window.stx.useBroadcastStream
      let attempts = 0
      let firstSignal: AbortSignal | undefined
      let resolveReconnect!: () => void
      const reconnected = new Promise<void>(resolve => { resolveReconnect = resolve })
      const stream = useBroadcastStream({
        endpoint: '/notifications/events',
        reconnectDelay: 5,
        heartbeatTimeoutMs: 25,
        request: async (_path, init) => {
          attempts++
          if (attempts === 1) {
            firstSignal = init?.signal as AbortSignal
            // Half-open socket: never enqueues or closes until aborted.
            return new Response(new ReadableStream({ start() {} }), {
              headers: { 'content-type': 'text/event-stream' },
            })
          }
          resolveReconnect()
          return new Response(new ReadableStream({ start() {} }), {
            headers: { 'content-type': 'text/event-stream' },
          })
        },
        onMessage: () => {},
      })
      try {
        await reconnected
        expect(firstSignal?.aborted).toBe(true)
        expect(attempts).toBeGreaterThanOrEqual(2)
      }
      finally { stream.close() }
    })

    it('applies randomized jitter to reconnect backoff delays', async () => {
      const useBroadcastStream: typeof moduleStream = name === 'module'
        ? moduleStream
        : (globalThis as unknown as { window: { stx: { useBroadcastStream: typeof moduleStream } } }).window.stx.useBroadcastStream
      const origRandom = Math.random
      const origSetTimeout = globalThis.setTimeout
      const scheduledDelays: number[] = []
      Math.random = () => 0.5
      globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        if (typeof ms === 'number' && ms >= 500)
          scheduledDelays.push(ms)
        return origSetTimeout(fn, ms, ...args)
      }) as typeof setTimeout
      const stream = useBroadcastStream({
        endpoint: '/notifications/events',
        reconnectDelay: 1000,
        heartbeatTimeoutMs: 0,
        request: async () => new Response('Unavailable', { status: 503 }),
        onMessage: () => {},
      })
      try {
        await Bun.sleep(10)
        // baseDelay = 1000, Math.random() = 0.5 -> 1000 * (0.5 + 0.25) = 750
        expect(scheduledDelays).toEqual([750])
      }
      finally {
        stream.close()
        Math.random = origRandom
        globalThis.setTimeout = origSetTimeout
      }
    })
  })
}
