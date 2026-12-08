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
  let hb: ReturnType<typeof setTimeout> | null = null
  let attempts = 0
  let lastId = options.lastEventId
  const hbMs = options.heartbeatTimeoutMs ?? 45000
  const stopHb = () => { if (hb) { clearTimeout(hb); hb = null } }

  async function connect() {
    timer = null
    if (closed) return
    const ctrl = abort = new AbortController()
    let terminal = false
    try {
      const headers: Record<string, string> = { Accept: 'text/event-stream' }
      if (lastId) headers['Last-Event-ID'] = lastId
      const response = await options.request(options.endpoint, { signal: ctrl.signal, cache: 'no-store', headers })
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body?.cancel().catch(() => {})
        terminal = response.status === 401 || response.status === 403 || response.status === 404
        if (terminal) closed = true
        options.onError?.({ status: response.status, message: `Broadcast stream HTTP ${response.status}`, terminal })
        if (terminal) { options.onStatus?.(false); return }
        throw 0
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
          const chunk = await (hbMs > 0
            ? new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
                hb = setTimeout(() => { hb = null; ctrl.abort(); reject(new Error('Broadcast stream timeout')) }, hbMs)
                reader.read().then((v) => { stopHb(); resolve(v) }, (e) => { stopHb(); reject(e) })
              })
            : reader.read())
          if (chunk.done) break
          const nl = String.fromCharCode(10)
          buffer = (buffer + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, nl)
          if (buffer.length > 1024 * 1024) throw new Error('Broadcast frame too large')
          let end: number
          while ((end = buffer.indexOf(nl + nl)) !== -1) {
            const block = buffer.slice(0, end); buffer = buffer.slice(end + 2)
            let blockId: string | undefined
            const dataLines: string[] = []
            for (const line of block.split(nl)) {
              if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
              else if (line.startsWith('id:')) {
                const v = line.slice(3).trimStart()
                if (!v.includes('\0')) blockId = lastId = v
              }
            }
            const data = dataLines.join(nl)
            if (!data) continue
            let frame: unknown
            try { frame = JSON.parse(data) }
            catch { continue }
            if (frame && typeof frame === 'object' && typeof (frame as BroadcastStreamFrame).channel === 'string' && typeof (frame as BroadcastStreamFrame).event === 'string') {
              try { options.onMessage(blockId !== undefined ? { ...(frame as BroadcastStreamFrame), id: blockId } : frame as BroadcastStreamFrame) }
              catch {}
            }
          }
        }
      }
      finally { stopHb(); await reader.cancel().catch(() => {}); reader.releaseLock() }
    }
    catch (err) {
      if (!closed && !terminal && err !== 0)
        options.onError?.({ message: err instanceof Error ? err.message : 'Broadcast stream unavailable', terminal: false })
    }
    finally {
      stopHb()
      if (!closed && !terminal) {
        options.onStatus?.(false)
        const base = Math.min((options.reconnectDelay ?? 1000) * 2 ** Math.min(attempts++, 30), 30000)
        timer = setTimeout(connect, Math.round(base * (0.5 + Math.random() * 0.5)))
      }
    }
  }
  void connect()
  return {
    close() {
      if (closed) return
      closed = true
      stopHb()
      abort?.abort()
      if (timer) { clearTimeout(timer); timer = null }
      options.onStatus?.(false)
    },
  }
}
