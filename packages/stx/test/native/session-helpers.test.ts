/**
 * The native session helpers (stacksjs/stx#2325): `nativeCraft`,
 * `keychainSession` and `nativeApi`, against the `createTestCraft` double.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { isNativeScreen, keychainSession, nativeApi, NativeApiError, nativeCraft, NativeUnavailableError } from '../../src/native/session'
import { createTestCraft } from '../../src/native/testing'

let restore: (() => void) | null = null
afterEach(() => {
  restore?.()
  restore = null
})

function phone(keychain: Record<string, string> = {}) {
  const fake = createTestCraft({ keychain })
  restore = fake.install()
  return fake
}

interface Call { method: string, url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal | null, credentials?: string }

/** A fetch that answers from a table and records what it was asked. */
function server(answer: (call: Call, index: number) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetch = (async (url: string, init: RequestInit = {}) => {
    const call: Call = { method: String(init.method), url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined, signal: init.signal, credentials: init.credentials }
    calls.push(call)
    if (init.signal?.aborted)
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    return answer(call, calls.length - 1)
  }) as unknown as typeof globalThis.fetch
  return { calls, fetch }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('outside a native screen', () => {
  it('says so, by name, instead of "craft is not defined"', async () => {
    expect(isNativeScreen()).toBe(false)
    expect(() => nativeCraft()).toThrow(NativeUnavailableError)
    expect(() => nativeCraft()).toThrow(/needs a native screen/)
    const session = keychainSession()
    await expect(session.get()).rejects.toThrow(/keychainSession\(\) needs a native screen/)
  })
})

describe('keychainSession', () => {
  it('persists across a restart, under a namespaced key, and shares the token', async () => {
    const first = phone()
    const session = keychainSession<{ token: string, user: { id: number } }>({ namespace: 'mapshq' })
    expect(await session.get()).toBeNull()
    await session.set({ token: 'tok-1', user: { id: 7 } })
    expect(JSON.parse(first.keychain['mapshq.session']!)).toEqual({ token: 'tok-1', user: { id: 7 } })
    expect(first.keychain['auth.token']).toBe('tok-1')
    restore!()

    // A new launch, the same keychain.
    phone(first.keychain)
    const relaunched = keychainSession<{ token: string, user: { id: number } }>({ namespace: 'mapshq' })
    expect(await relaunched.get()).toEqual({ token: 'tok-1', user: { id: 7 } })
    expect(await relaunched.token()).toBe('tok-1')
  })

  it('clears both keys and tells its listeners', async () => {
    const fake = phone()
    const session = keychainSession({ namespace: 'app' })
    const heard: unknown[] = []
    session.onChange(s => heard.push(s))
    await session.set({ token: 'a' })
    await session.clear()
    expect(fake.keychain).toEqual({})
    expect(heard).toEqual([{ token: 'a' }, null])
  })

  it('follows a sign-in or sign-out made elsewhere', async () => {
    const fake = phone()
    const session = keychainSession({ namespace: 'app' })
    const heard: unknown[] = []
    session.onChange(s => heard.push(s))
    expect(await session.get()).toBeNull()
    fake.setSessionToken('from-web')
    await Bun.sleep(0)
    await Bun.sleep(0)
    expect(heard).toEqual([{ token: 'from-web' }])
    fake.setSessionToken(null)
    await Bun.sleep(0)
    await Bun.sleep(0)
    expect(heard.at(-1)).toBeNull()
  })

  it('refuses a session without a token', async () => {
    phone()
    await expect(keychainSession().set({ token: '' })).rejects.toThrow(TypeError)
  })
})

describe('nativeApi', () => {
  it('attaches the bearer token, sends and parses JSON', async () => {
    phone({ 'app.session': JSON.stringify({ token: 'tok' }) })
    const { calls, fetch } = server(() => json({ id: 1 }, 201))
    const api = nativeApi({ baseUrl: 'https://api.test/v1/', session: keychainSession({ namespace: 'app' }), fetch })
    const created = await api.post<{ id: number }>('/keys', { name: 'Studio' }, { query: { dry: false, skip: undefined } })
    expect(created).toEqual({ id: 1 })
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://api.test/v1/keys?dry=false',
      body: { name: 'Studio' },
      headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'Authorization': 'Bearer tok' },
    })
  })

  it('sends anonymously without a session, or when asked', async () => {
    phone({ 'app.session': JSON.stringify({ token: 'tok' }) })
    const { calls, fetch } = server(() => json({ ok: true }))
    await nativeApi({ baseUrl: 'https://api.test', fetch }).get('/health')
    await nativeApi({ baseUrl: 'https://api.test', session: keychainSession({ namespace: 'app' }), fetch }).post('/auth/login', { email: 'a' }, { anonymous: true })
    expect(calls.map(c => c.headers.Authorization)).toEqual([undefined, undefined])
  })

  it('sends no cookies with the bearer token, whatever the host keeps', async () => {
    phone({ 'app.session': JSON.stringify({ token: 'tok' }) })
    const { calls, fetch } = server(() => json({ token: 'csrf' }))
    const api = nativeApi({ baseUrl: 'https://api.test', session: keychainSession({ namespace: 'app' }), csrf: '/csrf-token', fetch })
    await api.get('/me')
    await api.post('/keys', {})
    await api.post('/auth/login', {}, { anonymous: true })
    expect(calls.map(c => [c.method, c.url, c.credentials])).toEqual([
      ['GET', 'https://api.test/me', 'omit'],
      ['POST', 'https://api.test/keys', 'omit'],
      ['GET', 'https://api.test/csrf-token', undefined],
      ['POST', 'https://api.test/auth/login', undefined],
    ])
    expect(calls[1]!.headers['X-CSRF-Token']).toBeUndefined()
  })

  it('answers the server\'s CSRF check on a write without a token, and only there', async () => {
    phone()
    const { calls, fetch } = server(call => call.url.endsWith('/csrf') ? json({ token: 'a'.repeat(64) }) : json({ ok: true }))
    const api = nativeApi({ baseUrl: 'https://api.test', csrf: '/csrf', fetch })
    await api.get('/health')
    await api.post('/auth/login', { email: 'a' })
    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual(['GET https://api.test/health', 'GET https://api.test/csrf', 'POST https://api.test/auth/login'])
    expect(calls[2]!.headers).toMatchObject({ 'X-CSRF-Token': 'a'.repeat(64), 'Cookie': `X-CSRF-Token=${'a'.repeat(64)}` })

    const named = server(call => call.method === 'GET' ? json({ token: 'tok' }) : json({ ok: true }))
    await nativeApi({ baseUrl: 'https://api.test', csrf: { path: '/csrf', header: 'X-XSRF', cookie: 'xsrf' }, fetch: named.fetch }).post('/auth/login', {})
    expect(named.calls[1]!.headers).toMatchObject({ 'X-XSRF': 'tok', 'Cookie': 'xsrf=tok' })
  })

  it('sends nothing when the server hands out no usable CSRF token', async () => {
    phone()
    for (const answer of [() => json({ message: 'Not found' }, 404), () => json({}), () => json({ token: 'a; admin=1' })]) {
      const { calls, fetch } = server(answer)
      const error = await nativeApi({ baseUrl: 'https://api.test', csrf: '/csrf', fetch }).post('/auth/login', { password: 'p' }).catch(e => e)
      expect(error).toBeInstanceOf(NativeApiError)
      expect(error.message).toBe('GET https://api.test/csrf answered no CSRF token')
      expect(calls).toHaveLength(1)
    }
  })

  it('throws a typed error with the parsed body', async () => {
    phone()
    const { fetch } = server(() => json({ message: 'Quota exceeded' }, 429))
    const error = await nativeApi({ baseUrl: 'https://api.test', fetch }).get('/geocode').catch(e => e)
    expect(error).toBeInstanceOf(NativeApiError)
    expect(error).toMatchObject({ status: 429, kind: 'http', method: 'GET', body: { message: 'Quota exceeded' } })
    expect(error.message).toBe('GET https://api.test/geocode answered 429: Quota exceeded')
  })

  it('reports a request that never got an answer as a network error', async () => {
    const fetch = (async () => { throw new TypeError('offline') }) as unknown as typeof globalThis.fetch
    const error = await nativeApi({ baseUrl: 'https://api.test', fetch }).get('/x').catch(e => e)
    expect(error).toMatchObject({ status: 0, kind: 'network' })
  })

  it('on a 401 refreshes once, stores the new session and retries', async () => {
    const fake = phone({ 'app.session': JSON.stringify({ token: 'old', refreshToken: 'r1' }) })
    const session = keychainSession<{ token: string, refreshToken?: string }>({ namespace: 'app' })
    const { calls, fetch } = server(call => call.headers.Authorization === 'Bearer new' ? json({ ok: true }) : json({ message: 'expired' }, 401))
    let refreshes = 0
    let unauthorized = 0
    const api = nativeApi({
      baseUrl: 'https://api.test',
      session,
      fetch,
      refresh: async (current) => {
        refreshes++
        expect(current).toEqual({ token: 'old', refreshToken: 'r1' })
        return { token: 'new', refreshToken: 'r2' }
      },
      onUnauthorized: () => { unauthorized++ },
    })
    // Two requests at once: one refresh between them.
    await Promise.all([api.get('/me'), api.get('/keys')])
    expect(refreshes).toBe(1)
    expect(unauthorized).toBe(0)
    expect(calls.filter(c => c.headers.Authorization === 'Bearer new')).toHaveLength(2)
    expect(JSON.parse(fake.keychain['app.session']!)).toEqual({ token: 'new', refreshToken: 'r2' })
  })

  it('calls onUnauthorized when the refresh cannot help, then throws', async () => {
    phone({ 'app.session': JSON.stringify({ token: 'old' }) })
    const { calls, fetch } = server(() => json({ message: 'revoked' }, 401))
    let refreshes = 0
    const seen: NativeApiError[] = []
    const api = nativeApi({
      baseUrl: 'https://api.test',
      session: keychainSession({ namespace: 'app' }),
      fetch,
      refresh: async () => { refreshes++; return null },
      onUnauthorized: (e) => { seen.push(e) },
    })
    const error = await api.get('/me').catch(e => e)
    expect(refreshes).toBe(1)
    expect(calls).toHaveLength(1)
    expect(seen).toHaveLength(1)
    expect(error).toBe(seen[0])
    expect(error.kind).toBe('unauthorized')
  })

  it('passes an AbortSignal through and lets the abort reach the caller', async () => {
    phone()
    const { calls, fetch } = server(() => json({}))
    const controller = new AbortController()
    controller.abort()
    const error = await nativeApi({ baseUrl: 'https://api.test', fetch }).get('/slow', { signal: controller.signal }).catch(e => e)
    expect(calls[0]!.signal).toBe(controller.signal)
    expect(error.name).toBe('AbortError')
    expect(error).not.toBeInstanceOf(NativeApiError)
  })
})

describe('in a native bundle', () => {
  it('bundles for a screen with nothing from Node', async () => {
    const result = await Bun.build({ entrypoints: [new URL('../../src/native/session.ts', import.meta.url).pathname], target: 'browser', format: 'iife' })
    expect(result.success).toBe(true)
    const code = await result.outputs[0]!.text()
    expect(code).not.toMatch(/\bnode:|require\(/)
  })
})
