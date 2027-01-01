/**
 * `@stacksjs/stx/native/session`: sign in and call your own API from a native
 * screen (stacksjs/stx#2325).
 *
 * The three helpers every native app wrote for itself:
 *
 *  - `nativeCraft()`: the Craft bridge, typed, or a clear error outside a
 *    native screen instead of `craft is not defined`.
 *  - `keychainSession()`: the signed-in session, kept in the keychain
 *    (`craft.secureStorage`) under a namespaced key, so it survives a restart.
 *    Its token is also written where Craft keeps the account's token
 *    (`craft.session.key`), so the web view and every other screen see the
 *    same sign-in, and a sign-in or sign-out elsewhere reaches `onChange`.
 *  - `nativeApi()`: `get/post/put/patch/delete` against your API, with the
 *    bearer token attached, JSON both ways, typed errors, `AbortSignal`, and
 *    an optional token refresh tried once on a 401 before `onUnauthorized`.
 *    A request with the token carries no cookies, and one without it can meet
 *    a server's CSRF check (`csrf`).
 *
 * ```ts
 * import { keychainSession, nativeApi } from '@stacksjs/stx/native/session'
 *
 * const session = keychainSession<{ token: string, user: User }>({ namespace: 'mapshq' })
 * const api = nativeApi({ baseUrl: 'https://api.mapshq.com/v1', session, onUnauthorized: () => navigate('SignIn') })
 *
 * const { token, user } = await api.post('/auth/login', { email, password })
 * await session.set({ token, user })
 * const keys = await api.get<ApiKey[]>('/keys')
 * ```
 *
 * Dependency-free and resolved lazily, so a module can create its session and
 * client at import time, before the host installs `craft`: nothing touches
 * the bridge until the first read or request.
 */
import type { NativeCraft, NativeSecureStorage, NativeSessionBridge } from './runtime/craft'

/** What a session holds. `token` is the bearer token; anything else is yours. */
export interface NativeSession {
  token: string
  refreshToken?: string
  /** Epoch milliseconds. Informational: the server's 401 is what triggers a refresh. */
  expiresAt?: number
  [key: string]: unknown
}

/** Thrown by a helper that needs the Craft bridge when there is none. */
export class NativeUnavailableError extends Error {
  readonly code = 'NATIVE_UNAVAILABLE'
  constructor(what: string) {
    super(`${what} needs a native screen: \`craft\` is not available here. Run it inside a Craft app, or give it a stand-in (createTestCraft from '@stacksjs/stx/native/testing').`)
    this.name = 'NativeUnavailableError'
  }
}

/** Is this running in a native screen, with the Craft bridge installed? */
export function isNativeScreen(): boolean {
  const craft = (globalThis as { craft?: unknown }).craft
  return !!craft && typeof craft === 'object'
}

/** The Craft bridge, typed. Throws `NativeUnavailableError` outside a native screen. */
export function nativeCraft(what = 'nativeCraft()'): NativeCraft {
  const craft = (globalThis as { craft?: NativeCraft }).craft
  if (!craft || typeof craft !== 'object')
    throw new NativeUnavailableError(what)
  return craft
}

export interface KeychainSessionOptions {
  /** Prefix for the stored key, so two apps' sessions never meet. Default `stx`. */
  namespace?: string
  /** The key under the namespace. Default `session`, stored as `<namespace>.session`. */
  key?: string
  /**
   * Also keep the token where Craft keeps the account's token
   * (`craft.session.key`, `auth.token` by default), so the web view and other
   * screens share the sign-in and SESSION_CHANGED fires. Default true.
   */
  shareToken?: boolean
  /** Secure storage to use instead of `craft.secureStorage`, e.g. in a test. */
  storage?: Pick<NativeSecureStorage, 'get' | 'set' | 'remove'>
}

export interface KeychainSession<S extends NativeSession = NativeSession> {
  /** The stored session, or null when signed out. Read once, then remembered. */
  get: () => Promise<S | null>
  /** The bearer token, or null. */
  token: () => Promise<string | null>
  /** Keep a session (after sign-in, or a refresh). */
  set: (session: S) => Promise<void>
  /** Forget it (sign-out). */
  clear: () => Promise<void>
  /** Hear every change, here or from another context. Returns the unsubscribe. */
  onChange: (listener: (session: S | null) => void) => () => void
}

export function keychainSession<S extends NativeSession = NativeSession>(options: KeychainSessionOptions = {}): KeychainSession<S> {
  const namespace = options.namespace || 'stx'
  const storageKey = `${namespace}.${options.key || 'session'}`
  const shareToken = options.shareToken !== false
  const listeners = new Set<(session: S | null) => void>()
  // undefined: not read yet. null: read, signed out.
  let cached: S | null | undefined
  let lastToken: string | null | undefined
  let unsubscribeBridge: (() => void) | null = null

  function storage(): Pick<NativeSecureStorage, 'get' | 'set' | 'remove'> {
    if (options.storage)
      return options.storage
    const secure = nativeCraft('keychainSession()').secureStorage
    if (!secure || typeof secure.get !== 'function')
      throw new NativeUnavailableError('keychainSession() (craft.secureStorage)')
    return secure
  }

  function bridge(): NativeSessionBridge | null {
    if (options.storage || !shareToken || !isNativeScreen())
      return null
    return nativeCraft().session ?? null
  }

  function tokenKey(): string | null {
    const b = bridge()
    return b ? (b.key || 'auth.token') : null
  }

  function emit(session: S | null): void {
    for (const listener of [...listeners]) {
      try {
        listener(session)
      }
      catch (error) {
        console.error('[stx] keychainSession listener failed:', error)
      }
    }
  }

  async function read(): Promise<S | null> {
    const raw = await storage().get(storageKey)
    if (typeof raw === 'string' && raw) {
      try {
        const parsed = JSON.parse(raw) as S
        if (parsed && typeof parsed.token === 'string' && parsed.token)
          return parsed
      }
      catch {}
    }
    // Signed in by another context (the web view, a native sign-in) that kept
    // only the shared token: that is still a session.
    const key = tokenKey()
    if (key) {
      const token = await storage().get(key)
      if (typeof token === 'string' && token)
        return { token } as S
    }
    return null
  }

  let generation = 0
  let inflightRead: Promise<S | null> | null = null

  async function get(): Promise<S | null> {
    if (cached !== undefined)
      return cached
    if (!inflightRead) {
      const started = generation
      inflightRead = read().then((value) => {
        if (generation === started) {
          cached = value
          lastToken = value?.token ?? null
          return value
        }
        return cached ?? null
      }).finally(() => {
        if (generation === started) inflightRead = null
      })
    }
    return inflightRead
  }

  async function set(session: S): Promise<void> {
    if (!session || typeof session.token !== 'string' || !session.token)
      throw new TypeError('keychainSession.set() needs a session with a non-empty `token`')
    const store = storage()
    generation++
    inflightRead = null
    // Known before the writes, so Craft's report of this context's own write
    // is recognised and not taken for a change made elsewhere.
    lastToken = session.token
    await store.set(storageKey, JSON.stringify(session))
    const key = tokenKey()
    if (key)
      await store.set(key, session.token)
    cached = session
    emit(session)
  }

  async function clear(): Promise<void> {
    const store = storage()
    generation++
    inflightRead = null
    lastToken = null
    await store.remove(storageKey)
    const key = tokenKey()
    if (key)
      await store.remove(key)
    const had = cached !== null
    cached = null
    if (had)
      emit(null)
  }

  function onChange(listener: (session: S | null) => void): () => void {
    listeners.add(listener)
    // Another context signing in or out: Craft reports the shared token's change.
    if (!unsubscribeBridge) {
      const b = bridge()
      if (b && typeof b.onChange === 'function') {
        unsubscribeBridge = b.onChange((token) => {
          if (token === lastToken)
            return
          generation++
          inflightRead = null
          cached = undefined
          get().then(emit, () => emit(null))
        })
      }
    }
    return () => {
      listeners.delete(listener)
      if (!listeners.size && unsubscribeBridge) {
        unsubscribeBridge()
        unsubscribeBridge = null
      }
    }
  }

  return { get, token: async () => (await get())?.token ?? null, set, clear, onChange }
}

/** A failed API call. `status` is 0 when the request never got an answer. */
export class NativeApiError<B = unknown> extends Error {
  readonly status: number
  readonly method: string
  readonly url: string
  /** The parsed body of the answer (JSON when it was JSON), if any. */
  readonly body: B | undefined
  readonly kind: 'http' | 'network' | 'unauthorized'
  constructor(init: { status: number, method: string, url: string, body?: B, kind?: 'http' | 'network' | 'unauthorized', message?: string, cause?: unknown }) {
    super(init.message || NativeApiError.describe(init), init.cause === undefined ? undefined : { cause: init.cause })
    this.name = 'NativeApiError'
    this.status = init.status
    this.method = init.method
    this.url = init.url
    this.body = init.body
    this.kind = init.kind || (init.status === 401 ? 'unauthorized' : init.status === 0 ? 'network' : 'http')
  }

  private static describe(init: { status: number, method: string, url: string, body?: unknown }): string {
    const fromBody = init.body && typeof init.body === 'object' && typeof (init.body as { message?: unknown }).message === 'string'
      ? `: ${(init.body as { message: string }).message}`
      : ''
    return init.status === 0
      ? `${init.method} ${init.url} failed: no answer from the server`
      : `${init.method} ${init.url} answered ${init.status}${fromBody}`
  }
}

export interface NativeRequestOptions {
  signal?: AbortSignal
  headers?: Record<string, string>
  /** Query parameters, appended to the URL. `undefined` and `null` values are left out. */
  query?: Record<string, string | number | boolean | null | undefined>
  /** Send without the bearer token. */
  anonymous?: boolean
}

export interface NativeApiOptions<S extends NativeSession = NativeSession> {
  /** Prepended to every relative path. */
  baseUrl: string
  /** Where the bearer token comes from. Without one, requests are sent anonymously. */
  session?: KeychainSession<S>
  /**
   * Called once on a 401, before giving up: answer a fresh session (it is
   * stored and the request retried once) or null. Concurrent 401s share one
   * refresh.
   */
  refresh?: (session: S | null) => Promise<S | null | undefined>
  /** Called when a request is still unauthorized (after any refresh), before it throws. */
  onUnauthorized?: (error: NativeApiError) => void | Promise<void>
  /** Sent with every request. */
  headers?: Record<string, string>
  /**
   * Where the server hands out its double-submit CSRF token (`{ token }`, and
   * the same value as a cookie), such as `/csrf-token` for Stacks'
   * `Actions/Auth/CsrfTokenAction`. A write with no bearer token, which is
   * what signing in is, first fetches one and sends it back. A write with the
   * bearer token needs none: it is sent without cookies.
   */
  csrf?: string | { path: string, header?: string, cookie?: string }
  /** The fetch to use. Default `globalThis.fetch`. */
  fetch?: typeof fetch
}

export interface NativeApi {
  request: <T = unknown>(method: string, path: string, body?: unknown, options?: NativeRequestOptions) => Promise<T>
  get: <T = unknown>(path: string, options?: NativeRequestOptions) => Promise<T>
  delete: <T = unknown>(path: string, options?: NativeRequestOptions) => Promise<T>
  post: <T = unknown>(path: string, body?: unknown, options?: NativeRequestOptions) => Promise<T>
  put: <T = unknown>(path: string, body?: unknown, options?: NativeRequestOptions) => Promise<T>
  patch: <T = unknown>(path: string, body?: unknown, options?: NativeRequestOptions) => Promise<T>
}

function joinUrl(base: string, path: string, query?: NativeRequestOptions['query']): string {
  const absolute = /^[a-z][a-z\d+.-]*:/i.test(path)
  let url = absolute ? path : `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
  if (query) {
    const parts = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    if (parts.length)
      url += (url.includes('?') ? '&' : '?') + parts.join('&')
  }
  return url
}

function isAbort(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError'
}

function isBinaryBody(body: unknown): boolean {
  if (body === null || typeof body !== 'object')
    return false
  const tag = Object.prototype.toString.call(body)
  return ['[object FormData]', '[object Blob]', '[object File]', '[object ArrayBuffer]', '[object URLSearchParams]'].includes(tag)
    || ArrayBuffer.isView(body)
}

async function parseBody(response: Response): Promise<unknown> {
  if (response.status === 204 || response.status === 205)
    return null
  const text = await response.text()
  if (!text)
    return null
  const type = response.headers.get('content-type') || ''
  if (type.includes('json')) {
    try {
      return JSON.parse(text)
    }
    catch {
      return text
    }
  }
  return text
}

export function nativeApi<S extends NativeSession = NativeSession>(options: NativeApiOptions<S>): NativeApi {
  if (!options || typeof options.baseUrl !== 'string')
    throw new TypeError('nativeApi() needs a `baseUrl`')
  let refreshing: Promise<S | null> | null = null

  function fetcher(): typeof fetch {
    const f = options.fetch || globalThis.fetch
    if (typeof f !== 'function')
      throw new NativeUnavailableError('nativeApi() (fetch)')
    return f
  }

  async function refreshOnce(current: S | null): Promise<S | null> {
    if (!options.refresh)
      return null
    if (!refreshing) {
      const expectedToken = current?.token ?? null
      refreshing = (async () => {
        try {
          const next = await options.refresh!(current)
          if (next && typeof next.token === 'string' && next.token) {
            if (options.session) {
              const active = await options.session.token()
              // If the user signed out or switched accounts while refresh was
              // in flight, discard the stale refreshed token.
              if (active !== expectedToken)
                return null
              await options.session.set(next)
            }
            return next
          }
          return null
        }
        catch {
          return null
        }
        finally {
          // Settled: the next 401, later, may refresh again.
          queueMicrotask(() => { refreshing = null })
        }
      })()
    }
    return refreshing
  }

  const csrf = typeof options.csrf === 'string' ? { path: options.csrf } : options.csrf

  /** The headers that answer the server's double-submit check, for one write. */
  async function csrfHeaders(signal: AbortSignal | undefined): Promise<Record<string, string>> {
    const url = joinUrl(options.baseUrl, csrf!.path)
    const answer = await exchange(url, { method: 'GET', headers: { Accept: 'application/json', ...options.headers }, signal })
    const body = await parseBody(answer)
    const token = body && typeof body === 'object' ? (body as { token?: unknown }).token : undefined
    // It goes into two headers, so it has to be a plain token.
    if (!answer.ok || typeof token !== 'string' || !/^[\w.~+/=-]+$/.test(token))
      throw new NativeApiError({ status: answer.status, method: 'GET', url, body, message: `GET ${url} answered no CSRF token` })
    // Named here too: Android keeps no cookies, so the one just set would not come back.
    return { [csrf!.header || 'X-CSRF-Token']: token, Cookie: `${csrf!.cookie || 'X-CSRF-Token'}=${token}` }
  }

  async function exchange(url: string, init: RequestInit & { method: string }): Promise<Response> {
    try {
      return await fetcher()(url, init)
    }
    catch (error) {
      if (isAbort(error) || init.signal?.aborted)
        throw error
      throw new NativeApiError({ status: 0, method: init.method, url, kind: 'network', cause: error })
    }
  }

  async function send(method: string, url: string, body: unknown, request: NativeRequestOptions, token: string | null): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json', ...options.headers, ...request.headers }
    let payload: BodyInit | undefined
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      if (isBinaryBody(body) || typeof body === 'string') {
        payload = body as BodyInit
      }
      else {
        payload = JSON.stringify(body)
        if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type'))
          headers['Content-Type'] = 'application/json'
      }
    }
    // The token is the whole sign-in: the host's cookie store (which keeps what
    // signing in set) stays out of it, or a server that checks cookie-bearing
    // writes for CSRF would refuse this one.
    if (token && !request.anonymous) {
      headers.Authorization = `Bearer ${token}`
      return await exchange(url, { method, headers, body: payload, signal: request.signal, credentials: 'omit' })
    }
    if (csrf && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS')
      Object.assign(headers, await csrfHeaders(request.signal))
    return await exchange(url, { method, headers, body: payload, signal: request.signal })
  }

  async function request<T>(method: string, path: string, body?: unknown, requestOptions: NativeRequestOptions = {}): Promise<T> {
    const verb = method.toUpperCase()
    const url = joinUrl(options.baseUrl, path, requestOptions.query)
    const session = requestOptions.anonymous ? null : (await options.session?.get()) ?? null
    let response = await send(verb, url, body, requestOptions, session?.token ?? null)

    if (response.status === 401 && !requestOptions.anonymous) {
      const fresh = await refreshOnce(session)
      if (fresh)
        response = await send(verb, url, body, requestOptions, fresh.token)
    }

    const parsed = await parseBody(response)
    if (response.ok)
      return parsed as T

    const error = new NativeApiError({ status: response.status, method: verb, url, body: parsed })
    if (response.status === 401 && !requestOptions.anonymous && options.onUnauthorized)
      await options.onUnauthorized(error)
    throw error
  }

  return {
    request,
    get: (path, o) => request('GET', path, undefined, o),
    delete: (path, o) => request('DELETE', path, undefined, o),
    post: (path, body, o) => request('POST', path, body, o),
    put: (path, body, o) => request('PUT', path, body, o),
    patch: (path, body, o) => request('PATCH', path, body, o),
  }
}
