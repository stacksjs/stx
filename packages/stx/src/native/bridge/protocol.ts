/* eslint-disable style/max-statements-per-line */
/**
 * STX Native Bridge Protocol
 *
 * Defines the communication protocol between JavaScript runtime
 * and native platform code (iOS/Android).
 *
 * Message Flow:
 * 1. JS → Native: UI updates, event handler calls, API requests
 * 2. Native → JS: Event callbacks, API responses, lifecycle events
 */

// ============================================================================
// Message Types
// ============================================================================

/**
 * All possible message types in the bridge protocol
 */
export type BridgeMessageType =
  // Rendering
  | 'RENDER'              // Render a new component tree
  | 'MUTATE'              // Apply one atomic native-tree mutation batch
  | 'MUTATION_ACK'        // Native host committed a mutation batch
  | 'MUTATION_ERROR'      // Native host rejected a mutation batch
  | 'UPDATE'              // Update existing component(s)
  | 'REMOVE'              // Remove component(s) from tree

  // Events
  | 'EVENT'               // Native event (touch, scroll, etc.)
  | 'EVENT_RESPONSE'      // JS response to event

  // State
  | 'STATE_UPDATE'        // State changed, need re-render
  | 'STATE_SYNC'          // Sync state between JS and native

  // Navigation
  | 'NAVIGATE'            // Navigate to a new screen
  | 'NAVIGATE_BACK'       // Go back
  | 'NAVIGATE_POP_TO_ROOT' // Back to the first screen of the stack
  | 'NAVIGATE_REPLACE'    // Replace current screen
  | 'NAVIGATE_OPEN'       // Open a native or hybrid app path
  | 'NAVIGATE_PROCEED'    // Carry through a removal preventRemove refused, by its id
  | 'NAVIGATION_SET_OPTIONS' // Update native navigation chrome
  | 'ANIMATE_NEXT'        // The screen's next change animates (craft.animation.next)
  | 'NAV_BUTTON'          // Native navigation button pressed

  // Lifecycle
  | 'APP_STATE'           // App foreground/background
  | 'DEEP_LINK'           // App opened or resumed through a URL
  | 'SNAPSHOT_CHANGED'    // An app snapshot was saved or removed
  | 'SESSION_CHANGED'     // The signed-in token in secure storage changed (craft.session)
  | 'APPEARANCE'          // Native color scheme changed
  | 'VIEWPORT'            // The screen's size changed (width/height in points)
  | 'SCREEN_FOCUS'        // Screen gained/lost focus (shown again, or covered)
  | 'ROUTE_PARAMS'        // The screen was opened again with other params
  | 'REMOVE_BLOCKED'      // preventRemove kept the screen: what was refused, and its id
  | 'PUSH_TOKEN'          // A new push device token
  | 'SOUND_EVENT'         // A craft.audio sound ended or failed
  | 'NETWORK_STREAM'      // A piece, the end or the failure of a streaming fetch
  | 'NETWORK_UPLOAD_PROGRESS' // Bytes sent by the screen's own upload task
  | 'FILES_EXPORT_PROGRESS' // How far a clip's conversion on the device has got (craft.files.exportVideo)
  | 'CRAFT_EVENT'         // A host event in the page's name (craftLocationUpdate)
  | 'MEMORY_WARNING'      // Low memory warning
  | 'REMOTE_PRESS'        // tvOS Siri Remote / HDMI-CEC button event
  | 'FOCUS_CHANGED'       // Native view gained or lost focus (tvOS Focus Engine / macOS)
  | 'DISPLAYS_CHANGED'    // macOS display attach/detach/resize
  | 'TRAY_ACTION'         // macOS menu bar status item action
  | 'BONJOUR_EVENT'       // LAN mDNS service discovered / resolved / lost
  | 'WEBSOCKET_EVENT'     // Native URLSessionWebSocketTask lifecycle / message event
  | 'HOT_RELOAD_BUNDLE'   // Dev server pushed a fresh compiled route bundle

  // API
  | 'API_REQUEST'         // Call native API
  | 'API_CANCEL'          // Cancel an in-flight native API request
  | 'API_RESPONSE'        // Native API response
  | 'API_ERROR'           // Native API error

  // Dev Tools
  | 'HOT_RELOAD'          // Hot reload triggered
  | 'DEBUG_LOG'           // Debug logging
  | 'INSPECT'             // Inspector request
  | 'PERFORMANCE'         // Performance metrics

/**
 * Base message structure
 */
export interface BridgeMessage<T = unknown> {
  /** Unique message ID for request/response matching */
  id: string

  /** Message type */
  type: BridgeMessageType

  /** Timestamp when message was created */
  timestamp: number

  /** Message payload */
  payload: T

  /** Optional correlation ID for multi-message flows */
  correlationId?: string

  /** Source of the message */
  source: 'js' | 'native'
}

// ============================================================================
// Payload Types
// ============================================================================

/**
 * RENDER message payload
 */
export interface RenderPayload {
  /** The STX IR document or node to render */
  document: import('../compiler/ir').STXDocument | import('../compiler/ir').STXNode

  /** Target container ID (for partial renders) */
  containerId?: string

  /** Whether to replace or append */
  mode: 'replace' | 'append' | 'prepend'
}

export interface NativeMutationNode {
  type: string
  /** Authored reconciliation identity, retained across native mutations. */
  key?: string
  props?: Record<string, unknown>
  style?: Partial<import('../compiler/ir').STXStyle>
  events?: Record<string, string>
  /** Text children only. Structural children use insertChild. */
  children?: string[]
}

export type NativeMutationOperation
  = | { op: 'createNode', id: string, node: NativeMutationNode, root?: boolean }
    | { op: 'updateNode', id: string, patch: Omit<NativeMutationNode, 'type' | 'key'> }
    | { op: 'insertChild', parentId: string, childId: string, index: number }
    | { op: 'moveChild', parentId: string, childId: string, index: number }
    | { op: 'reparentChild', parentId: string, childId: string, index: number }
    | { op: 'removeNode', id: string }

export interface NativeMutationPayload {
  version: 1
  batchId: string
  baseRevision: number
  revision: number
  operations: NativeMutationOperation[]
}

export interface NativeMutationAckPayload {
  version: 1
  batchId: string
  revision: number
}

export interface NativeMutationErrorPayload {
  version: 1
  batchId: string
  code: string
  message: string
  operationIndex?: number
}

/**
 * UPDATE message payload
 */
export interface UpdatePayload {
  /** Updates to apply, keyed by component ID */
  updates: Array<{
    /** Component key/ID */
    key: string

    /** New props (partial) */
    props?: Record<string, unknown>

    /** New style (partial) */
    style?: Partial<import('../compiler/ir').STXStyle>

    /** New children */
    children?: (import('../compiler/ir').STXNode | string)[]
  }>
}

/**
 * REMOVE message payload
 */
export interface RemovePayload {
  /** Component keys to remove */
  keys: string[]
}

/**
 * EVENT message payload (Native → JS)
 */
export interface EventPayload {
  /** Event type (onPress, onScroll, etc.) */
  eventType: string

  /** Target component key */
  targetKey: string

  /** Handler function name */
  handlerName: string

  /** Native event data */
  nativeEvent: {
    /** Event timestamp */
    timestamp: number

    /** Touch/gesture data */
    touches?: Array<{
      x: number
      y: number
      force?: number
      identifier: number
    }>

    /** Scroll data */
    contentOffset?: { x: number, y: number }
    contentSize?: { width: number, height: number }
    layoutMeasurement?: { width: number, height: number }

    /** Text input data */
    text?: string
    selection?: { start: number, end: number }

    /** Layout data */
    layout?: { x: number, y: number, width: number, height: number }

    /** Generic data */
    [key: string]: unknown
  }
}

/**
 * STATE_UPDATE message payload
 */
export interface StateUpdatePayload {
  /** State key that changed */
  key: string

  /** New value */
  value: unknown

  /** Previous value (for diffing) */
  previousValue?: unknown
}

/**
 * NAVIGATE message payload
 */
export interface NavigatePayload {
  /** Screen/route name */
  screen: string

  /** Navigation params */
  params?: Record<string, unknown>

  /** Transition animation */
  animation?: 'push' | 'modal' | 'fade' | 'none'
}

/**
 * APP_STATE message payload
 */
export interface AppStatePayload {
  /** Current app state */
  state: 'active' | 'inactive' | 'background'

  /** Previous state */
  previousState?: 'active' | 'inactive' | 'background'
}

/** A normalized deep link delivered by either native host. */
export interface DeepLinkPayload {
  url: string
  scheme: string
  host: string
  path: string
  query: string
  queryParams?: Record<string, string>
  initial?: boolean
}

/**
 * API_REQUEST message payload
 */
export interface ApiRequestPayload {
  /** Capability protocol spoken by this request. */
  version: 1

  /** API module (e.g., 'clipboard', 'storage', 'camera') */
  module: string

  /** Method to call */
  method: string

  /** Method arguments */
  args: unknown[]

  /**
   * A person answers it (a share sheet, a dialog, the photo picker): the host
   * keeps no deadline for it either.
   */
  untimed?: true
}

/**
 * The single argument of a `Network.fetch` capability request. The bundle's
 * global `fetch` builds it; header names are lower-cased and bodies are text.
 */
export interface NativeFetchRequest {
  /** Absolute `http` or `https` URL. */
  url: string
  /** Upper-cased HTTP method. Defaults to `GET`. */
  method: string
  headers: Record<string, string>
  /** UTF-8 request body. A `GET` or `HEAD` request has none. */
  body: string | null
  /**
   * A `FormData` body, which the host sends as multipart/form-data with a
   * boundary of its own: text fields, and files `craft.files` made, read from
   * disk natively (hosts with the `files` capability).
   */
  form?: NativeFormPart[]
}

/** One field of a form sent through `Network.fetch`. */
export type NativeFormPart =
  | { name: string, value: string }
  | { name: string, path: string, filename: string, type: string }

/**
 * The `API_RESPONSE` data for `Network.fetch`. HTTP error statuses are
 * responses; transport failures are `API_ERROR`s with `NETWORK_ERROR`,
 * `TIMEOUT`, `INVALID_ARGUMENT` or `RESPONSE_TOO_LARGE`.
 */
export interface NativeFetchResponse {
  url: string
  status: number
  statusText: string
  redirected: boolean
  /** Lower-cased header names. */
  headers: Record<string, string>
  /** The body decoded as UTF-8. */
  body: string
}

/** A request that no longer has a JavaScript consumer. */
export interface ApiCancelPayload {
  version: 1
  requestId: string
  reason: 'timeout' | 'screen-closed' | 'aborted'
}

/**
 * API_RESPONSE message payload
 */
export interface ApiResponsePayload {
  /** Capability protocol spoken by this response. */
  version: 1

  /** Request ID this is responding to */
  requestId: string

  /** Response data */
  data: unknown

}

/**
 * API_ERROR message payload
 */
export interface ApiErrorPayload {
  /** Capability protocol spoken by this response. */
  version: 1

  /** Request ID this is responding to */
  requestId: string

  /** Error code */
  code: string

  /** Error message */
  message: string

  /** Stack trace (dev only) */
  stack?: string
}

/**
 * HOT_RELOAD message payload
 */
export interface HotReloadPayload {
  /** Files that changed */
  changedFiles: string[]

  /** New document to render */
  document?: import('../compiler/ir').STXDocument

  /** Whether to preserve state */
  preserveState: boolean
}

/**
 * PERFORMANCE message payload
 */
export interface PerformancePayload {
  /** Metric type */
  metric: 'fps' | 'memory' | 'render_time' | 'bridge_latency'

  /** Metric value */
  value: number

  /** Additional context */
  context?: Record<string, unknown>
}

// ============================================================================
// Bridge Implementation
// ============================================================================

// eslint-disable-next-line pickier/no-unused-vars
type MessageHandler<T = unknown> = (message: BridgeMessage<T>) => void | Promise<void>
type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout> | null
}

export class NativeCapabilityError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'NativeCapabilityError'
  }
}

/**
 * Bridge class for JS side
 */
export class STXBridge {
  private messageId = 0
  private handlers = new Map<BridgeMessageType, Set<MessageHandler>>()
  private pendingRequests = new Map<string, PendingRequest>()
  private nativeBridge: NativeBridgeInterface | null = null

  /** Default timeout for requests (ms) */
  private defaultTimeout = 30000

  /**
   * Initialize the bridge with the native interface
   */
  initialize(nativeBridge: NativeBridgeInterface): void {
    this.prepareTransport(nativeBridge)()
  }

  /** Allow outbound calls during setup, then receive queued messages once handlers are ready. */
  prepareTransport(nativeBridge: NativeBridgeInterface): () => void {
    this.nativeBridge = nativeBridge
    const timeout = Number(nativeBridge.capabilityTimeoutMs)
    if (Number.isFinite(timeout) && timeout > 0) this.defaultTimeout = timeout

    return () => {
      nativeBridge.onMessage((rawMessage: string) => {
        try {
          const message = JSON.parse(rawMessage) as BridgeMessage
          this.handleIncomingMessage(message)
        }
        catch (error) {
          console.error('[STXBridge] Failed to parse message:', error)
        }
      })
    }
  }

  /**
   * Send a message to native (fire and forget)
   */
  send<T>(type: BridgeMessageType, payload: T): string {
    const message = this.createMessage(type, payload)
    this.postToNative(message)
    return message.id
  }

  /**
   * Send a request to native and wait for response. A `timeout` of `null`
   * waits for as long as native takes: a sheet a person is reading answers
   * when they do.
   */
  async request<T, R>(
    type: BridgeMessageType,
    payload: T,
    timeout: number | null = this.defaultTimeout,
    signal?: AbortSignal,
  ): Promise<R> {
    const message = this.createMessage(type, payload)

    return new Promise<R>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new NativeCapabilityError('CANCELLED', 'The native request was aborted'))
        return
      }
      const cleanup = () => signal?.removeEventListener('abort', cancel)
      const cancel = () => {
        const pending = this.pendingRequests.get(message.id)
        if (!pending) return
        this.pendingRequests.delete(message.id)
        if (pending.timeout !== null) globalThis.clearTimeout?.(pending.timeout)
        if (type === 'API_REQUEST') this.postToNative(this.createMessage<ApiCancelPayload>('API_CANCEL', { version: 1, requestId: message.id, reason: 'aborted' }))
        cleanup()
        reject(new NativeCapabilityError('CANCELLED', 'The native request was aborted'))
      }
      const scheduleTimeout = timeout !== null && typeof globalThis.setTimeout === 'function'
        ? globalThis.setTimeout.bind(globalThis)
        : null
      const timeoutId = scheduleTimeout && timeout !== null ? scheduleTimeout(() => {
        this.pendingRequests.delete(message.id)
        cleanup()
        if (type === 'API_REQUEST') {
          this.postToNative(this.createMessage<ApiCancelPayload>('API_CANCEL', {
            version: 1,
            requestId: message.id,
            reason: 'timeout',
          }))
        }
        reject(new NativeCapabilityError('TIMEOUT', `Request ${message.id} timed out after ${timeout}ms`))
      }, timeout) : null

      // Store pending request
      this.pendingRequests.set(message.id, {
        resolve: (value: unknown) => { cleanup(); resolve(value as R) },
        reject: (error: unknown) => { cleanup(); reject(error) },
        timeout: timeoutId,
      })
      signal?.addEventListener('abort', cancel, { once: true })

      // Send message
      this.postToNative(message)
    })
  }

  /**
   * Subscribe to messages of a specific type
   */
  on<T>(type: BridgeMessageType, handler: MessageHandler<T>): () => void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, new Set())
    }
    this.handlers.get(type)!.add(handler as MessageHandler)

    // Return unsubscribe function
    return () => {
      this.handlers.get(type)?.delete(handler as MessageHandler)
    }
  }

  /**
   * Subscribe to a message type once
   */
  once<T>(type: BridgeMessageType, handler: MessageHandler<T>): () => void {
    const wrappedHandler: MessageHandler<T> = (message) => {
      unsubscribe()
      handler(message)
    }
    const unsubscribe = this.on(type, wrappedHandler)
    return unsubscribe
  }

  /** Release a screen's subscriptions and cancel every capability it still owns. */
  dispose(reason: ApiCancelPayload['reason'] = 'screen-closed'): void {
    for (const [requestId, pending] of this.pendingRequests) {
      if (pending.timeout !== null && typeof globalThis.clearTimeout === 'function')
        globalThis.clearTimeout(pending.timeout)
      this.postToNative(this.createMessage<ApiCancelPayload>('API_CANCEL', {
        version: 1,
        requestId,
        reason,
      }))
      pending.reject(new NativeCapabilityError('CANCELLED', `Request ${requestId} was cancelled because the native screen closed`))
    }
    this.pendingRequests.clear()
    this.handlers.clear()
    this.nativeBridge = null
  }

  // ========================================================================
  // Convenience Methods
  // ========================================================================

  /**
   * Render a document or node
   */
  render(
    document: import('../compiler/ir').STXDocument | import('../compiler/ir').STXNode,
    options: { containerId?: string, mode?: 'replace' | 'append' | 'prepend' } = {}
  ): string {
    return this.send<RenderPayload>('RENDER', {
      document,
      containerId: options.containerId,
      mode: options.mode || 'replace',
    })
  }

  /** Apply a validated, revision-ordered native-tree mutation batch. */
  mutate(payload: NativeMutationPayload): string {
    return this.send<NativeMutationPayload>('MUTATE', payload)
  }

  /**
   * Update components
   */
  update(updates: UpdatePayload['updates']): string {
    return this.send<UpdatePayload>('UPDATE', { updates })
  }

  /**
   * Remove components
   */
  remove(keys: string[]): string {
    return this.send<RemovePayload>('REMOVE', { keys })
  }

  /**
   * Navigate to a screen
   */
  navigate(
    screen: string,
    params?: Record<string, unknown>,
    animation?: NavigatePayload['animation']
  ): string {
    return this.send<NavigatePayload>('NAVIGATE', { screen, params, animation })
  }

  /**
   * Go back
   */
  goBack(): string {
    return this.send('NAVIGATE_BACK', {})
  }

  /**
   * Back to the first screen of this screen's stack, in one move
   */
  popToRoot(): string {
    return this.send('NAVIGATE_POP_TO_ROOT', {})
  }

  /**
   * Call a native API
   */
  async callNativeAPI<T>(module: string, method: string, ...args: unknown[]): Promise<T> {
    return this.request<ApiRequestPayload, T>('API_REQUEST', {
      version: 1,
      module,
      method,
      args,
    })
  }

  /**
   * A native API that puts something in front of the person, such as a
   * permission sheet or Face ID: never timed out, since a timeout would
   * cancel the sheet while they are still reading it. `untimed` tells the
   * host so, which otherwise answers TIMEOUT after its own deadline.
   */
  async callPersonFacingAPI<T>(module: string, method: string, ...args: unknown[]): Promise<T> {
    return this.request<ApiRequestPayload, T>('API_REQUEST', {
      version: 1,
      module,
      method,
      args,
      untimed: true,
    }, null)
  }

  /**
   * Log to native console (for debugging)
   */
  log(level: 'info' | 'warn' | 'error', message: string, data?: unknown): void {
    this.send('DEBUG_LOG', { level, message, data })
  }

  // ========================================================================
  // Private Methods
  // ========================================================================

  private createMessage<T>(type: BridgeMessageType, payload: T): BridgeMessage<T> {
    return {
      id: `js_${++this.messageId}_${Date.now()}`,
      type,
      timestamp: Date.now(),
      payload,
      source: 'js',
    }
  }

  private postToNative(message: BridgeMessage): void {
    if (!this.nativeBridge) {
      console.error('[STXBridge] Native bridge not initialized')
      return
    }

    try {
      this.nativeBridge.postMessage(JSON.stringify(message))
    }
catch (error) {
      console.error('[STXBridge] Failed to post message:', error)
    }
  }

  private handleIncomingMessage(message: BridgeMessage): void {
    // Check if this is a response to a pending request
    if (message.correlationId && this.pendingRequests.has(message.correlationId)) {
      const pending = this.pendingRequests.get(message.correlationId)!
      this.pendingRequests.delete(message.correlationId)
      if (pending.timeout !== null && typeof globalThis.clearTimeout === 'function') {
        globalThis.clearTimeout(pending.timeout)
      }

      if (message.type === 'API_ERROR') {
        const error = message.payload as ApiErrorPayload
        pending.reject(new NativeCapabilityError(error.code, error.message))
      }
else {
        pending.resolve((message.payload as ApiResponsePayload).data)
      }
      return
    }

    // Dispatch to handlers
    const handlers = this.handlers.get(message.type)
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(message)
        }
catch (error) {
          console.error(`[STXBridge] Handler error for ${message.type}:`, error)
        }
      }
    }
  }
}

// ============================================================================
// Native Bridge Interface
// ============================================================================

/**
 * Interface that native code must implement
 */
export interface NativeBridgeInterface {
  /** Materialize a browser file handle after the JSON capability response. */
  resolveFile?: (value: unknown) => unknown
  /** The complete current application path, when the host exposes it. */
  routeURL?: string
  /** Native host platform. */
  platform?: 'ios' | 'android' | 'web' | 'macos'

  /** Versioned API request/response contract. Omitted by legacy hosts. */
  capabilityProtocolVersion?: 1

  /**
   * Capability names implemented by this host, such as `storage`,
   * `secureStorage`, `database` or `fetch` (a `Network.fetch` request served
   * by the host, installed by the bundle as the global `fetch`).
   */
  capabilities?: string[]

  /**
   * Request deadline used by runtimes with timers. Bare runtimes require the
   * native host to enforce the same deadline and answer with `TIMEOUT`.
   */
  capabilityTimeoutMs?: number

  /** App state captured before the generated bundle starts executing. */
  initialAppState?: 'active' | 'inactive' | 'background'

  /** Color scheme captured before the generated bundle starts executing. */
  colorScheme?: 'light' | 'dark'

  /**
   * The screen's width in points before the bundle starts, for `sm:`/`md:`/`lg:`
   * classes; later sizes arrive as VIEWPORT { width, height }. Absent: a phone.
   */
  viewportWidth?: number

  /** The screen's height in points before the bundle starts, for `matchMedia` height and orientation queries. */
  viewportHeight?: number

  /** The person asked the system for reduced motion, for `prefers-reduced-motion`. */
  reducedMotion?: boolean

  /** Initial preferences captured by the host. Updates arrive through APPEARANCE. */
  appearance?: { reduceMotion?: boolean }

  /** The secure-storage key the host keeps the signed-in token under (Craft, `auth.token` by default). */
  sessionTokenKey?: string

  /**
   * Web-storage keys the app shares with its native side, to the secure-storage
   * key each is kept under (Craft's `shareStorage`, `{ auth_token: 'auth.token' }`):
   * a web view's localStorage/sessionStorage of the key is that item.
   */
  shareStorage?: Record<string, string>

  /**
   * The app's site (Craft's `devServerURL`): where its web pages and API
   * live. '' or omitted when the app has none.
   */
  appURL?: string

  /** The app's version and build, as the phone shows them. */
  appVersion?: string
  appBuild?: string

  /**
   * Post a message to native
   */
  postMessage(message: string): void

  /**
   * Register callback for messages from native
   */
  onMessage(callback: (message: string) => void): void
}

/**
 * Platform-specific native bridge implementations
 */
export const NativeBridges = {
  /**
   * iOS (JavaScriptCore)
   */
  ios: (): NativeBridgeInterface | null => {
    // @ts-expect-error - JSC global
    if (typeof webkit !== 'undefined' && webkit.messageHandlers?.stx) {
      return {
        postMessage: (message: string) => {
          // @ts-expect-error - JSC global
          webkit.messageHandlers.stx.postMessage(message)
        },
        onMessage: (callback: (message: string) => void) => {
          // @ts-expect-error - Global registration
          globalThis.__stxNativeCallback = callback
        },
      }
    }
    return null
  },

  /**
   * Android (JavaScriptInterface)
   */
  android: (): NativeBridgeInterface | null => {
    // @ts-expect-error - Android global
    if (typeof STXNative !== 'undefined') {
      return {
        postMessage: (message: string) => {
          // @ts-expect-error - Android global
          STXNative.postMessage(message)
        },
        onMessage: (callback: (message: string) => void) => {
          // @ts-expect-error - Global registration
          globalThis.__stxNativeCallback = callback
        },
      }
    }
    return null
  },

  /**
   * Web (PostMessage)
   */
  web: (): NativeBridgeInterface | null => {
    if (typeof window !== 'undefined') {
      return {
        postMessage: (message: string) => {
          window.postMessage({ type: 'stx', message }, '*')
        },
        onMessage: (callback: (message: string) => void) => {
          window.addEventListener('message', (event) => {
            if (event.data?.type === 'stx-native') {
              callback(event.data.message)
            }
          })
        },
      }
    }
    return null
  },
}

/**
 * Auto-detect and initialize the bridge
 */
export function createBridge(): STXBridge {
  const bridge = new STXBridge()

  // Try each platform
  const nativeBridge =
    NativeBridges.ios() ||
    NativeBridges.android() ||
    NativeBridges.web()

  if (nativeBridge) {
    bridge.initialize(nativeBridge)
  }
else {
    console.warn('[STXBridge] No native bridge available, running in mock mode')
  }

  return bridge
}

// ============================================================================
// Singleton Instance
// ============================================================================

let bridgeInstance: STXBridge | null = null

/**
 * Get the global bridge instance
 */
export function getBridge(): STXBridge {
  if (!bridgeInstance) {
    bridgeInstance = createBridge()
  }
  return bridgeInstance
}

// ============================================================================
// Event Helpers
// ============================================================================

/**
 * Create an event handler that calls the bridge
 */
export function createEventHandler(
  handlerName: string,
  targetKey: string
): (nativeEvent: EventPayload['nativeEvent']) => void {
  return (nativeEvent) => {
    getBridge().send<EventPayload>('EVENT_RESPONSE', {
      eventType: 'callback',
      targetKey,
      handlerName,
      nativeEvent,
    })
  }
}

/**
 * Register a JS function to be callable from native
 */
export function registerHandler(
  name: string,
  handler: (...args: unknown[]) => unknown
): void {
  // @ts-expect-error - Global registration
  globalThis.__stxHandlers = globalThis.__stxHandlers || {}
  // @ts-expect-error - Global registration
  globalThis.__stxHandlers[name] = handler
}

/**
 * Call a registered handler (used by native)
 */
export function callHandler(name: string, ...args: unknown[]): unknown {
  // @ts-expect-error - Global registration
  const handler = globalThis.__stxHandlers?.[name]
  if (handler) {
    return handler(...args)
  }
  console.warn(`[STXBridge] Handler not found: ${name}`)
  return undefined
}
