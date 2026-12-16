import type { AbortNavigationResult, CookieManager, CookieOptions, MiddlewareContext, MiddlewareOptions, MiddlewareResult, NavigateToOptions, NavigateToResult, NavigationError, RouteLocation, RouteMiddlewareDefinition, RouteMiddlewareHandler, StorageManager } from './types'
import fs from 'node:fs'
import path from 'node:path'

// =============================================================================
// Navigation Helpers
// =============================================================================

export function navigateTo(navPath: string, options: NavigateToOptions = {}): NavigateToResult {
  return {
    type: 'redirect',
    path: navPath,
    options: {
      replace: options.replace ?? false,
      external: options.external ?? false,
      redirectCode: options.redirectCode ?? 302,
    },
  }
}

export function abortNavigation(error: string | NavigationError): AbortNavigationResult {
  const normalizedError: NavigationError
   = typeof error === 'string' ? { statusCode: 500, message: error } : error

  return {
    type: 'abort',
    error: normalizedError,
  }
}

// =============================================================================
// Middleware Definition
// =============================================================================

export function defineMiddleware(
  handler: RouteMiddlewareHandler,
  options: MiddlewareOptions = {},
): RouteMiddlewareDefinition {
  return {
    handler,
    mode: options.mode ?? 'universal',
  }
}

// =============================================================================
// Cookie Manager
// =============================================================================

function parseCookies(cookieHeader: string): Record<string, string> {
  const cookies: Record<string, string> = {}
  if (!cookieHeader) return cookies

  const pairs = cookieHeader.split(';')
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i]
    const eqIdx = pair.indexOf('=')
    const key = (eqIdx === -1 ? pair : pair.slice(0, eqIdx)).trim()
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype')
      continue
    const rawValue = eqIdx === -1 ? '' : pair.slice(eqIdx + 1).trim()
    try {
      cookies[key] = rawValue.includes('%') ? decodeURIComponent(rawValue) : rawValue
    }
    catch {
      // Malformed percent-encoding in a Cookie header must not throw URIError.
      cookies[key] = rawValue
    }
  }
  return cookies
}

function getCookieValue(cookieHeader: string, targetName: string): string | undefined {
  if (!cookieHeader || !targetName || targetName === '__proto__' || targetName === 'constructor' || targetName === 'prototype')
    return undefined

  let pos = 0
  const len = cookieHeader.length
  while (pos < len) {
    let semi = cookieHeader.indexOf(';', pos)
    if (semi === -1) semi = len
    const eqIdx = cookieHeader.indexOf('=', pos)
    const keyEnd = eqIdx !== -1 && eqIdx < semi ? eqIdx : semi
    const key = cookieHeader.slice(pos, keyEnd).trim()
    if (key === targetName) {
      if (eqIdx === -1 || eqIdx >= semi) return ''
      const rawValue = cookieHeader.slice(eqIdx + 1, semi).trim()
      if (!rawValue.includes('%')) return rawValue
      try {
        return decodeURIComponent(rawValue)
      }
      catch {
        return rawValue
      }
    }
    pos = semi + 1
  }
  return undefined
}

function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  let cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}`

  if (options.expires !== undefined) {
    const expires
     = typeof options.expires === 'number'
      ? new Date(Date.now() + options.expires * 1000)
      : options.expires
    cookie += `; Expires=${expires.toUTCString()}`
  }

  if (options.path) cookie += `; Path=${options.path}`
  if (options.domain) cookie += `; Domain=${options.domain}`
  if (options.secure) cookie += '; Secure'
  if (options.httpOnly) cookie += '; HttpOnly'
  if (options.sameSite) cookie += `; SameSite=${options.sameSite}`

  return cookie
}

export function createServerCookieManager(
  request: Request,
  responseHeaders: Headers,
): CookieManager {
  const cookieHeader = request.headers.get('cookie') || ''
  const cookies = parseCookies(cookieHeader)

  return {
    get(name: string): string | undefined {
      return Object.hasOwn(cookies, name) ? cookies[name] : undefined
    },
    set(name: string, value: string, options: CookieOptions = {}): void {
      if (name !== '__proto__' && name !== 'constructor' && name !== 'prototype') {
        cookies[name] = value
      }
      responseHeaders.append('Set-Cookie', serializeCookie(name, value, options))
    },
    delete(name: string): void {
      if (Object.hasOwn(cookies, name)) {
        delete cookies[name]
      }
      responseHeaders.append(
        'Set-Cookie',
        serializeCookie(name, '', { expires: new Date(0), path: '/' }),
      )
    },
    getAll(): Record<string, string> {
      return { ...cookies }
    },
  }
}

export function createClientCookieManager(): CookieManager {
  return {
    get(name: string): string | undefined {
      if (typeof document === 'undefined') return undefined
      return getCookieValue(document.cookie, name)
    },
    set(name: string, value: string, options: CookieOptions = {}): void {
      if (typeof document === 'undefined') return
      document.cookie = serializeCookie(name, value, options)
    },
    delete(name: string): void {
      if (typeof document === 'undefined') return
      document.cookie = serializeCookie(name, '', { expires: new Date(0), path: '/' })
    },
    getAll(): Record<string, string> {
      if (typeof document === 'undefined') return {}
      return parseCookies(document.cookie)
    },
  }
}

// =============================================================================
// Storage Manager
// =============================================================================

export function createStorageManager(): StorageManager {
  const available
   = typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'

  return {
    get(key: string): string | null {
      if (!available) return null
      try { return window.localStorage.getItem(key) }
      catch { return null }
    },
    set(key: string, value: string): void {
      if (!available) return
      try { window.localStorage.setItem(key, value) }
      catch { /* storage full or blocked */ }
    },
    remove(key: string): void {
      if (!available) return
      try { window.localStorage.removeItem(key) }
      catch { /* ignore */ }
    },
    isAvailable(): boolean {
      return available
    },
  }
}

// =============================================================================
// Middleware Registry
// =============================================================================

const middlewareRegistry = new Map<string, RouteMiddlewareDefinition>()

export function registerMiddleware(name: string, middleware: RouteMiddlewareDefinition): void {
  middlewareRegistry.set(name, middleware)
}

export function getMiddleware(name: string): RouteMiddlewareDefinition | undefined {
  return middlewareRegistry.get(name)
}

export function hasMiddleware(name: string): boolean {
  return middlewareRegistry.has(name)
}

export function clearMiddleware(): void {
  middlewareRegistry.clear()
}

export function getMiddlewareNames(): string[] {
  return Array.from(middlewareRegistry.keys())
}

// =============================================================================
// Middleware Loading
// =============================================================================

const MIDDLEWARE_EXT_RE = /\.(ts|js)$/

export async function loadMiddlewareFromDirectory(
  baseDir: string,
  middlewareDir: string = 'middleware',
): Promise<void> {
  const fullPath = path.resolve(baseDir, middlewareDir)

  let files: string[]
  try {
    files = await fs.promises.readdir(fullPath)
  }
  catch {
    return
  }

  const candidates: Array<{ name: string, filePath: string }> = []
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    if (!file.endsWith('.ts') && !file.endsWith('.js')) continue
    if (file.includes('.test.') || file.includes('.spec.')) continue

    candidates.push({
      name: file.replace(MIDDLEWARE_EXT_RE, ''),
      filePath: path.join(fullPath, file),
    })
  }

  const loaded = await Promise.all(
    candidates.map(async ({ name, filePath }) => {
      try {
        const mod = await import(filePath)
        return { name, mw: mod.default }
      }
      catch (error) {
        console.warn(`Failed to load middleware '${name}' from ${filePath}:`, error)
        return null
      }
    }),
  )

  for (let i = 0; i < loaded.length; i++) {
    const entry = loaded[i]
    if (!entry) continue
    const { name, mw } = entry
    if (mw && typeof mw.handler === 'function') {
      registerMiddleware(name, mw)
    }
    else if (typeof mw === 'function') {
      registerMiddleware(name, { handler: mw, mode: 'universal' })
    }
  }
}

// =============================================================================
// Middleware Context & Execution
// =============================================================================

function parseQuery(search: string): Record<string, string> {
  const query: Record<string, string> = {}
  if (!search) return query

  const params = new URLSearchParams(search)
  for (const [key, value] of params) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    query[key] = value
  }
  return query
}

export function createRouteLocation(
  pathname: string,
  params: Record<string, string>,
  meta: Record<string, unknown>,
  search: string = '',
): RouteLocation {
  const normalizedSearch = search.startsWith('?') ? search.slice(1) : search
  return {
    path: pathname,
    params,
    query: parseQuery(normalizedSearch),
    fullPath: normalizedSearch ? `${pathname}?${normalizedSearch}` : pathname,
    meta,
  }
}

/**
 * Build the context a middleware chain runs against.
 *
 * `options.isServer` exists because sniffing `typeof window` is wrong whenever a
 * DOM has been polyfilled into a server process, and this repo does exactly that
 * — `bunfig.toml` preloads happy-dom for every test, and
 * `story/visual-testing.ts` imports very-happy-dom at runtime. In those
 * processes `window` is defined, so the sniff says "client" on the server and
 * {@link runMiddleware}'s mode filters inverted: `mode: 'server'` middleware was
 * SKIPPED and `mode: 'client'` middleware RAN. Every middleware test in the repo
 * was therefore asserting the mirror image of production. See #1849.
 *
 * A caller that knows which side it is on should say so. The sniff remains the
 * default so existing callers are unaffected.
 */
export function createMiddlewareContext(
  to: RouteLocation,
  from: RouteLocation | null,
  request?: Request,
  options?: { isServer?: boolean },
): MiddlewareContext {
  const isServer = options?.isServer ?? typeof window === 'undefined'
  const isClient = !isServer
  const responseHeaders = new Headers()

  return {
    to,
    from,
    isClient,
    isServer,
    cookies: isServer && request
      ? createServerCookieManager(request, responseHeaders)
      : createClientCookieManager(),
    storage: createStorageManager(),
    state: {},
    request,
    responseHeaders,
  }
}

export async function runMiddleware(
  middlewareNames: string | string[],
  context: MiddlewareContext,
): Promise<MiddlewareResult> {
  const names = Array.isArray(middlewareNames) ? middlewareNames : [middlewareNames]
  const isServer = context.isServer

  for (const name of names) {
    const middleware = getMiddleware(name)

    if (!middleware) {
      // Fail CLOSED, not open (stacksjs/stx#1891). A guard whose name does not
      // resolve — a typo like middleware: ['ath'] — used to `continue`, so the
      // chain passed and the page rendered to everyone, with only a server-side
      // console line as evidence. For a mechanism whose entire job is to deny
      // access, an unresolved name must break the request, not silently drop the
      // protection. Aborts with 500, the same shape a throwing handler produces.
      console.error(`Route middleware '${name}' is not registered — failing the guard closed.`)
      return {
        passed: false,
        abort: {
          type: 'abort',
          error: {
            statusCode: 500,
            message: `Route middleware '${name}' is not registered`,
          },
        },
        state: context.state,
        responseHeaders: context.responseHeaders,
      }
    }

    if (middleware.mode === 'server' && !isServer) continue

    try {
      const result = await middleware.handler(context)

      if (result) {
        if (result.type === 'redirect') {
          return {
            passed: false,
            redirect: result,
            state: context.state,
            responseHeaders: context.responseHeaders,
          }
        }

        if (result.type === 'abort') {
          return {
            passed: false,
            abort: result,
            state: context.state,
            responseHeaders: context.responseHeaders,
          }
        }
      }
    }
    catch (error) {
      console.error(`Error in middleware '${name}':`, error)
      return {
        passed: false,
        abort: {
          type: 'abort',
          error: {
            statusCode: 500,
            message: error instanceof Error ? error.message : 'Middleware error',
          },
        },
        state: context.state,
        responseHeaders: context.responseHeaders,
      }
    }
  }

  return {
    passed: true,
    state: context.state,
    responseHeaders: context.responseHeaders,
  }
}
