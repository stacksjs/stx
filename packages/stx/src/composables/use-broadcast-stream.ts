export interface BroadcastStreamFrame {
  channel: string
  event: string
  data: unknown
  /** Optional SSE event id (`id:` field) when sent by the server. */
  id?: string
}

export interface BroadcastStreamError {
  status?: number
  message: string
  terminal: boolean
}

export interface BroadcastStreamClientOptions {
  request: (path: string, init?: RequestInit) => Promise<Response>
  endpoint: string
  onMessage: (frame: BroadcastStreamFrame) => void
  /** Reconcile durable state after every connection, including reconnects. */
  onConnected?: () => void
  onStatus?: (connected: boolean) => void
  /** Called when the stream encounters an error, including terminal HTTP responses (401, 403, 404). */
  onError?: (error: BroadcastStreamError) => void
  reconnectDelay?: number
  /**
   * Abort and reconnect if no bytes arrive from the stream within this window (in ms).
   * Recovers half-open cellular sockets cleanly. Set to 0 to disable.
   * @default 45000
   */
  heartbeatTimeoutMs?: number
  /** Initial `Last-Event-ID` header value to send on the first request. */
  lastEventId?: string
}

/** Authenticated Stacks broadcast stream for browser and native clients; credentials stay in request headers. */
export function useBroadcastStream(options: BroadcastStreamClientOptions): { close: () => void } {
  let closed = false
  let abort: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null
  let attempts = 0
  let lastEventId: string | undefined = options.lastEventId
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs === undefined ? 45000 : options.heartbeatTimeoutMs

  function clearHeartbeat() {
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  function readWithHeartbeat(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    controller: AbortController,
  ): ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']> {
    if (heartbeatTimeoutMs <= 0)
      return reader.read()
    return new Promise((resolve, reject) => {
      let settled = false
      clearHeartbeat()
      heartbeatTimer = setTimeout(() => {
        if (settled) return
        settled = true
        heartbeatTimer = null
        controller.abort()
        reject(new Error('Broadcast stream heartbeat timeout'))
      }, heartbeatTimeoutMs)
      reader.read().then(
        (result) => {
          if (settled) return
          settled = true
          clearHeartbeat()
          resolve(result)
        },
        (error) => {
          if (settled) return
          settled = true
          clearHeartbeat()
          reject(error)
        },
      )
    })
  }

  async function connect() {
    timer = null
    if (closed) return
    const controller = new AbortController()
    abort = controller
    let terminal = false
    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream' }
      if (lastEventId)
        headers['Last-Event-ID'] = lastEventId
      const response = await options.request(options.endpoint, { signal: controller.signal, cache: 'no-store', headers })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          terminal = true
          closed = true
          options.onStatus?.(false)
          options.onError?.({ status: response.status, message: `Broadcast stream rejected with HTTP ${response.status}`, terminal: true })
          return
        }
        options.onError?.({ status: response.status, message: `Broadcast stream unavailable (HTTP ${response.status})`, terminal: false })
        throw new Error('Broadcast stream unavailable')
      }
      if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body?.cancel().catch(() => {})
        options.onError?.({ status: response.status, message: 'Broadcast stream unavailable', terminal: false })
        throw new Error('Broadcast stream unavailable')
      }
      if (closed) { await response.body.cancel().catch(() => {}); return }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      attempts = 0
      options.onStatus?.(true)
      options.onConnected?.()
      try {
        while (!closed) {
          const { done, value } = await readWithHeartbeat(reader, controller)
          if (done) break
          // Normalize CRLF after concatenation so a \r\n split across chunk boundaries still matches.
          buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n')
          if (buffer.length > 1024 * 1024) throw new Error('Broadcast frame too large')
          let end: number
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, end); buffer = buffer.slice(end + 2)
            const lines = block.split('\n')
            const dataLines: string[] = []
            let blockId: string | undefined
            for (const line of lines) {
              if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart())
              }
              else if (line.startsWith('id:')) {
                const candidate = line.slice(3).trimStart()
                if (!candidate.includes('\0')) {
                  blockId = candidate
                  lastEventId = candidate
                }
              }
            }
            const data = dataLines.join('\n')
            if (!data) continue
            let frame: unknown
            try { frame = JSON.parse(data) }
            catch { continue }
            if (frame && typeof frame === 'object' && typeof (frame as BroadcastStreamFrame).channel === 'string' && typeof (frame as BroadcastStreamFrame).event === 'string') {
              const typedFrame = blockId !== undefined
                ? { ...(frame as BroadcastStreamFrame), id: blockId }
                : (frame as BroadcastStreamFrame)
              try { options.onMessage(typedFrame) }
              catch { /* Isolate listener errors so one handler exception does not tear down the stream. */ }
            }
          }
        }
      }
      finally {
        clearHeartbeat()
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    }
    catch (error) {
      if (!closed && !terminal) {
        const message = error instanceof Error ? error.message : 'Broadcast stream unavailable'
        if (message !== 'Broadcast stream unavailable')
          options.onError?.({ message, terminal: false })
      }
    }
    finally {
      clearHeartbeat()
      // Initial failures must also release consumers waiting for the stream.
      if (!closed && !terminal) {
        options.onStatus?.(false)
        const baseDelay = Math.min((options.reconnectDelay ?? 1000) * 2 ** Math.min(attempts++, 30), 30000)
        const jitteredDelay = Math.round(baseDelay * (0.5 + Math.random() * 0.5))
        timer = setTimeout(connect, jitteredDelay)
      }
    }
  }
  void connect()
  return {
    close() {
      if (closed) return
      closed = true
      clearHeartbeat()
      abort?.abort()
      if (timer) { clearTimeout(timer); timer = null }
      options.onStatus?.(false)
    },
  }
}
