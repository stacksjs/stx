/**
 * Event Source (SSE) Composables
 *
 * Reactive utilities for Server-Sent Events.
 */

export type EventSourceStatus = 'connecting' | 'open' | 'closed' | 'error'

export interface EventSourceState<T = unknown> {
  status: EventSourceStatus
  data: T | null
  event: string | null
  lastEventId: string | null
  error: Event | null
}

export interface EventSourceOptions {
  /**
   * Enable CORS credentials
   * @default false
   */
  withCredentials?: boolean
  /**
   * Auto-reconnect on disconnect
   * @default true
   */
  autoReconnect?: boolean | {
    retries?: number
    delay?: number
    onFailed?: () => void
  }
  /**
   * Connect immediately
   * @default true
   */
  immediate?: boolean
  /**
   * Event names to listen for (in addition to 'message')
   */
  events?: string[]
  /**
   * Called when connection opens
   */
  onOpen?: (event: Event) => void
  /**
   * Called when message received
   */
  onMessage?: (event: MessageEvent) => void
  /**
   * Called on error
   */
  onError?: (event: Event) => void
}

/** Handle returned by {@link useSSE}. */
export interface SSERef<T = unknown> {
  data: {
    // Nullable until the first message arrives — `subscribe` already said so,
    // and `get` has always behaved the same way.
    get: () => T | null
    subscribe: (fn: (data: T | null) => void) => () => void
  }
  status: {
    get: () => EventSourceStatus
    subscribe: (fn: (status: EventSourceStatus) => void) => () => void
  }
  close: () => void
  open: () => void
}

export interface EventSourceRef<T = unknown> {
  get: () => EventSourceState<T>
  subscribe: (fn: (state: EventSourceState<T>) => void) => () => void
  open: () => void
  close: () => void
  eventSource: () => EventSource | null
  on: (eventName: string, callback: (event: MessageEvent) => void) => () => void
}

/**
 * Check if EventSource is supported
 */
export function isEventSourceSupported(): boolean {
  return typeof window !== 'undefined' && 'EventSource' in window
}

/**
 * Create a reactive Server-Sent Events connection
 *
 * @example
 * ```ts
 * const sse = useEventSource('/api/events', {
 *   events: ['notification', 'update'],
 *   onMessage: (event) => console.log('Message:', event.data),
 * })
 *
 * // Subscribe to state changes
 * sse.subscribe((state) => {
 *   console.log('Status:', state.status)
 *   console.log('Last data:', state.data)
 * })
 *
 * // Listen to specific events
 * sse.on('notification', (event) => {
 *   console.log('Notification:', event.data)
 * })
 *
 * // Close connection
 * sse.close()
 * ```
 */
export function useEventSource<T = unknown>(
  url: string | URL,
  options: EventSourceOptions = {},
): EventSourceRef<T> {
  const {
    withCredentials = false,
    autoReconnect = true,
    immediate = true,
    events = [],
    onOpen,
    onMessage,
    onError,
  } = options

  const subscribers = new Set<(state: EventSourceState<T>) => void>()
  const eventListeners: Map<string, Set<(event: MessageEvent) => void>> = new Map()

  let state: EventSourceState<T> = {
    status: 'closed',
    data: null,
    event: null,
    lastEventId: null,
    error: null,
  }

  let eventSource: EventSource | null = null
  let retryCount = 0
  let explicitlyClosed = false

  function notify() {
    subscribers.forEach(fn => fn(state))
  }

  function emitEvent(eventName: string, event: MessageEvent) {
    const listeners = eventListeners.get(eventName)
    if (listeners) {
      listeners.forEach(fn => fn(event))
    }
  }

  function getReconnectConfig() {
    if (typeof autoReconnect === 'object') {
      return {
        retries: autoReconnect.retries ?? 3,
        delay: autoReconnect.delay ?? 1000,
        onFailed: autoReconnect.onFailed,
      }
    }
    return { retries: 3, delay: 1000, onFailed: undefined }
  }

  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  function attachEvent(source: EventSource, eventName: string) {
    source.addEventListener(eventName, (event: Event) => {
      if (eventSource !== source) return
      const messageEvent = event as MessageEvent
      let parsedData: T
      try {
        parsedData = JSON.parse(messageEvent.data)
      }
      catch {
        parsedData = messageEvent.data as T
      }

      state = {
        ...state,
        data: parsedData,
        event: eventName,
        lastEventId: messageEvent.lastEventId || null,
      }
      notify()
      emitEvent(eventName, messageEvent)
    })
  }

  function connect(isReconnect = false) {
    if (!isEventSourceSupported()) {
      return
    }
    if (isReconnect && explicitlyClosed) {
      return
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (!isReconnect) {
      explicitlyClosed = false
    }
    if (eventSource) {
      try { eventSource.close() }
      catch {}
      eventSource = null
    }
    state = { ...state, status: 'connecting' }
    notify()

    try {
      const current = new EventSource(url.toString(), { withCredentials })
      eventSource = current

      current.onopen = (event) => {
        if (eventSource !== current) return
        state = { ...state, status: 'open' }
        retryCount = 0
        notify()
        onOpen?.(event)
      }

      current.onmessage = (event) => {
        if (eventSource !== current) return
        let parsedData: T
        try {
          parsedData = JSON.parse(event.data)
        }
        catch {
          parsedData = event.data as T
        }

        state = {
          ...state,
          data: parsedData,
          event: 'message',
          lastEventId: event.lastEventId || null,
        }
        notify()
        emitEvent('message', event)
        onMessage?.(event)
      }

      current.onerror = (event) => {
        if (eventSource !== current) return
        state = { ...state, status: 'error', error: event }
        notify()
        onError?.(event)

        // Close and attempt reconnect
        if (current.readyState === EventSource.CLOSED) {
          state = { ...state, status: 'closed' }
          notify()

          if (autoReconnect && !explicitlyClosed) {
            const config = getReconnectConfig()

            if (retryCount < config.retries) {
              retryCount++
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null
                connect(true)
              }, config.delay * retryCount)
            }
            else {
              config.onFailed?.()
            }
          }
        }
      }

      // Attach both initial `options.events` and any dynamically registered `.on()` listeners.
      const boundEvents = new Set<string>(events)
      for (const name of eventListeners.keys()) {
        if (name !== 'message') boundEvents.add(name)
      }
      for (const eventName of boundEvents) {
        attachEvent(current, eventName)
      }
    }
    catch (error) {
      state = { ...state, status: 'error', error: error as Event }
      notify()
    }
  }

  function close() {
    explicitlyClosed = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (eventSource) {
      eventSource.close()
      eventSource = null
      state = { ...state, status: 'closed' }
      notify()
    }
  }

  function on(eventName: string, callback: (event: MessageEvent) => void) {
    if (!eventListeners.has(eventName)) {
      eventListeners.set(eventName, new Set())

      // Add listener to EventSource if it exists and event wasn't in initial list
      if (eventSource && eventName !== 'message' && !events.includes(eventName)) {
        attachEvent(eventSource, eventName)
      }
    }
    eventListeners.get(eventName)!.add(callback)

    return () => {
      eventListeners.get(eventName)?.delete(callback)
    }
  }

  // Connect immediately if requested
  if (immediate) {
    connect()
  }

  return {
    get: () => state,
    subscribe: (fn) => {
      subscribers.add(fn)
      fn(state)
      return () => {
        subscribers.delete(fn)
      }
    },
    open: () => connect(false),
    close,
    eventSource: () => eventSource,
    on,
  }
}

/**
 * Simple SSE connection for receiving JSON data
 *
 * @example
 * ```ts
 * const { data, status, close } = useSSE<{ count: number }>('/api/counter')
 *
 * data.subscribe((value) => {
 *   console.log('Count:', value?.count)
 * })
 * ```
 */
export function useSSE<T = unknown>(url: string): SSERef<T> {
  const sse = useEventSource<T>(url)

  return {
    data: {
      get: () => sse.get().data,
      subscribe: (fn: (data: T | null) => void) => {
        return sse.subscribe((state) => fn(state.data))
      },
    },
    status: {
      get: () => sse.get().status,
      subscribe: (fn: (status: EventSourceStatus) => void) => {
        return sse.subscribe((state) => fn(state.status))
      },
    },
    close: sse.close,
    open: sse.open,
  }
}
