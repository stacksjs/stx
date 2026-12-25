#!/usr/bin/env bun
/* eslint-disable style/max-statements-per-line */

/**
 * stx serve command
 * Serves .stx, .md, and .html files directly without manual build step
 *
 * Usage:
 *   serve pages/*.stx
 *   serve pages/*.md
 *   serve pages/*.html
 *   serve pages/ --port 3000
 *   serve pages/home.stx pages/about.md pages/index.html
 */

import type { PageWarmupOptions, StxOptions } from '@stacksjs/stx'
import type { CssConfig } from '@stacksjs/ts-css/engine'
import type { SQLQueryBindings } from 'bun:sqlite'
import { serve as bunServe, Glob } from 'bun'
import { existsSync, watch as fsWatch, realpathSync, statSync } from 'node:fs'
import nodeFs from 'node:fs/promises'
import nodePath from 'node:path'
import process from 'node:process'
import { loadConfig } from 'bunfig'
import { bodyCloseIndex, BUILD_ID_HEADER, createPublicAssetFingerprinter, decodeTitleEntities, externalScriptsOutsideContainer, extractPageResponseStatus, findContainerRegion, FRAGMENT_CACHE_CONTROL, getBuildId, insertBeforeHeadClose, mergeCssConfig, pageCssFragment, pageHeadFragment, readResponseHeaders, readResponseStatus, renderFontCSS, routerDisabledForDocument, SPA_NAV_HEADER, spaNavVaryHeaders, stateDir, stateDirName } from '@stacksjs/stx'
import { buildCodeFrame, locateFailureLine } from '@stacksjs/stx/build-message'
import { clearBundleFailures, getBundleFailures } from '@stacksjs/stx/client-script-bundler'
import { extractLayoutMetadata, layoutChanges, type LayoutMetadata, layoutTheRouterHas } from 'stx-router/layout-metadata'
import { FILE_SEGMENT_GUARD, isFileRequestPath } from 'stx-router/file-requests'
import { compactedPublicCss } from './public-css'
import { insertBeforeBodyClose, actionRedirectResponse, compressResponse, runPageAction as sharedRunPageAction } from '@stacksjs/stx'
import { compileDomainRoutes, describeDomainRoutes, isDomainRequestAllowed, requestHost, resolveDomainElsewhere, resolveDomainRoute } from './domain-routes'
import type { DomainRoutesOption } from './domain-routes'
import { IMAGE_BUILTIN_PATTERN, servedTemplatesUseImageBuiltins } from './image-warmup-scope'
import type { ImageTemplateScope } from './image-warmup-scope'
import { createRenderCacheStore } from './render-cache-store'
import { createRenderAdmission, RenderAdmissionError } from './render-admission'
import type { RenderAdmissionOptions } from './render-admission'
import type { RenderInputs, RenderTicket } from './render-cache-store'

export { compileDomainRoutes, describeDomainRoutes, matchDomain, requestHost, resolveDomainElsewhere, resolveDomainRoute } from './domain-routes'
export type { DomainRoute, DomainRoutesOption } from './domain-routes'
import { runPageMiddleware } from './page-middleware'
import type { MiddlewareContext, MiddlewareHandler, MiddlewareRequest, PageMiddleware, PrepareMiddlewareRequest } from './page-middleware'

export type { MiddlewareContext, MiddlewareDefinition, MiddlewareHandler, MiddlewareRequest, PageMiddleware, PrepareMiddlewareRequest } from './page-middleware'

/**
 * A bundle failure on its way to the dev-server overlay (#1884 ask 2).
 *
 * Carries the position separately from the message so the overlay can draw the
 * code frame the issue asks for, rather than re-parsing a rendered string.
 */
interface BuildErrorPayload {
  file?: string
  line?: number
  column?: number
  message: string
  frame: Array<{ number: number, text: string, isError: boolean }>
}

/**
 * The slice of Css this server calls, taken from the package's own types
 * rather than restated here.
 *
 * `CSSGenerator` has to be a constructor type, because it is `new`-ed below.
 * Widening it to `unknown` satisfies the no-explicit-any rule and still fails to
 * compile (`new (unknown)` is TS18046) — that is how d84349dd74 turned main red.
 * Restating the shape by hand is the other trap: a stale hand-written copy is
 * what made this hard to see in the first place (see the deleted
 * `cwcss-crosswind.d.ts`). `typeof import` cannot drift from the real engine.
 */
type CssEngine = Pick<typeof import('@stacksjs/ts-css/engine'), 'CSSGenerator' | 'config'>

/**
 * A script that sets up one component instance (stacksjs/stx#1958), matched in
 * its opening tag: data-stx-owner names the scope root it binds, and
 * data-stx-instance marks one whose component has no scope root. The same
 * test as COMPONENT_INSTANCE_SCRIPT in stx's app-shell.ts, which cuts the
 * fragments the production builder writes; the fragment assembly below uses
 * it to leave the layout chrome's instances out.
 */
const INSTANCE_SCRIPT_OPEN_TAG = /^<script\b[^>]*\sdata-stx-(?:owner|instance)(?=[\s=/>])/i

/**
 * Whether an instance script outside the container is the layout chrome's own
 * (#1958). An instance script is emitted near the component holding it, so
 * in a layout that wraps `<main>` in a component (an app shell) a page
 * component's script may sit outside the container too; one that names its
 * root in data-stx-owner belongs to the side that root is on. Mirrors
 * isChromeInstanceScript in stx's app-shell.ts, inlined because
 * '@stacksjs/stx' resolves to dist here, which lags src.
 */
function isChromeInstanceScript(html: string, script: string, containerStart: number, containerEnd: number): boolean {
  if (!INSTANCE_SCRIPT_OPEN_TAG.test(script))
    return false
  const openTag = script.slice(0, script.indexOf('>') + 1)
  const owner = /\sdata-stx-owner="([^"]+)"/i.exec(openTag)?.[1]
  if (!owner)
    return true
  const root = `data-stx-scope="${owner}"`
  for (let at = html.indexOf(root); at !== -1; at = html.indexOf(root, at + root.length)) {
    if (at >= containerStart && at < containerEnd)
      return false
  }
  return true
}

/**
 * Where the utility-CSS engine can be found inside a package store.
 *
 * The engine ships inside `@stacksjs/ts-css`, at its `engine` subpath. Both
 * layouts are probed so a source checkout works alongside an installed build.
 */
const ENGINE_PACKAGE_ENTRIES: string[][] = [
  ['@stacksjs', 'ts-css', 'dist', 'engine', 'index.js'],
  ['@stacksjs', 'ts-css', 'src', 'engine', 'index.ts'],
]

/** The same package as bare specifiers, for standard resolution. */
const ENGINE_SPECIFIERS = [
  '@stacksjs/ts-css/engine',
  '@stacksjs/ts-css/dist/engine/index.js',
]

// Hoisted lazy import promise for @stacksjs/stx — kicked off once at module
// load instead of inside every request handler. The promise is cached, so the
// many `await stxModule` reads downstream cost a microtask each, not a full
// resolution roundtrip.
//
// Callers can override this by passing `stxModule` in ServeOptions — useful
// when the calling app vendors a newer stx (e.g. a `pantry/` directory) that
// the bare-specifier resolver wouldn't find, because Bun walks `node_modules`
// from the importer's location and a stale copy there beats the vendored one.
const defaultStxModule = import('@stacksjs/stx')

// Reactive-directive attributes whose `<template>` wrappers must SURVIVE the
// SFC template-stripping below. These templates are the sibling chain the
// signals runtime walks at runtime (findIfChain/bindIfChain for conditionals,
// bindFor for loops), so stripping them breaks client reactivity.
//
// `@else` also matches `@else-if`; `:else` matches `:else-if`; `x-else` matches
// `x-else-if`. The else forms MUST be here: `convertSignalDirectivesToAttributes`
// emits `<template @else>` / `<template @else-if>` as part of an `@if` chain, and
// the stripper keeps every `</template>` unconditionally — so omitting the else
// forms stripped the `<template @else>` OPENING while keeping its `</template>`,
// leaving unbalanced markup. A full page load hides it (the browser drops the
// orphan close tag), but the SPA router's innerHTML swap reproduces it verbatim,
// nesting a second `<main>` inside the container and aborting the view
// transition. See #1784. Kept as one source of truth so the two strip sites
// below can't drift (the drift is what caused #1784).
const REACTIVE_TEMPLATE_DIRECTIVE_RE = /@for|:for|@if|:if|@else|:else|x-for|x-if|x-else/

/** Pages already warned about having no SPA swap container (one warning per path). */
const warnedMissingContainer = new Set<string>()

/**
 * Extract real top-level `<script server>` elements without matching tag-like
 * text inside HTML comments or another script body. A regex over the whole
 * template mistakes documentation such as `// moved from <script server>` in
 * a client script for a nested server block, then removes the rest of that
 * client script through its closing tag.
 */
export function extractServerScriptsFromTemplate(content: string): {
  serverScripts: string[]
  templateContent: string
} {
  const openRe = /<script\b([^>]*)>/gi
  const lower = content.toLowerCase()
  const serverScripts: string[] = []
  const retained: string[] = []
  let retainedFrom = 0
  let cursor = 0

  while (cursor < content.length) {
    openRe.lastIndex = cursor
    const match = openRe.exec(content)
    if (!match) break

    const commentStart = content.indexOf('<!--', cursor)
    if (commentStart !== -1 && commentStart < match.index) {
      const commentEnd = content.indexOf('-->', commentStart + 4)
      if (commentEnd === -1) break
      cursor = commentEnd + 3
      continue
    }

    const bodyStart = match.index + match[0].length
    const closeStart = lower.indexOf('</script>', bodyStart)
    if (closeStart === -1) break
    const end = closeStart + '</script>'.length

    if (/\bserver\b/i.test(match[1])) {
      retained.push(content.slice(retainedFrom, match.index))
      serverScripts.push(content.slice(bodyStart, closeStart))
      retainedFrom = end
    }

    cursor = end
  }

  retained.push(content.slice(retainedFrom))
  return { serverScripts, templateContent: retained.join('') }
}

/**
 * Stands in for a dynamic route's params in a cached shell. Not valid
 * JavaScript on its own, so a shell that escaped without being filled fails
 * loudly instead of running with somebody else's params.
 */
export const ROUTE_PARAMS_PLACEHOLDER = '__STX_ROUTE_PARAMS__'

/** The params as a script-safe object literal. */
export function serializeRouteParams(params: Record<string, string>): string {
  return JSON.stringify(params)
    .replace(/</g, '\\u003C')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/** Put one request's params into a cached dynamic-route shell. */
export function fillRouteParams(html: string, params: Record<string, string>): string {
  const serialized = serializeRouteParams(params)
  // A function replacer: `$&` and friends in a param value are literal text.
  return html.replace(ROUTE_PARAMS_PLACEHOLDER, () => serialized)
}

/**
 * Whether a page's server scripts read its route params — `params`, or a
 * segment by its bare name (`[id].stx` binds `id`). Such a page renders per
 * record and must not share one cached render across them. Deliberately
 * coarse: a comment or an unrelated local spelled the same only costs the
 * cache, never correctness.
 */
export function serverScriptsReadParams(serverScripts: string[], paramNames: string[]): boolean {
  const names = ['params', ...paramNames].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(?:^|[^\\w$.])(?:${names.join('|')})(?![\\w$])`)
  return serverScripts.some(script => pattern.test(script))
}

/**
 * A route's params for a render that may be kept as every address's shell,
 * and whether anything read them while it rendered.
 *
 * `serverScriptsReadParams` sees the page's own server scripts and nothing
 * else. A script-less page's `{{ params.model }}`, a prop bound from it and a
 * component's server script reading `params` all ran with the first address's
 * values, and that render was served for every address after it
 * (stacksjs/stx#2188). A render reads its params through this object, so it
 * can say so wherever the read happens. Only a param's own name counts: a
 * missing key reads the same for every address, and the engine probes context
 * values for markers (`_isSignal`, `then`) that are not reads of a param.
 */
export function trackParamReads(params: Record<string, string>): { params: Record<string, string>, read: () => boolean } {
  let read = false
  const isParam = (key: string | symbol): boolean => typeof key === 'string' && Object.hasOwn(params, key)
  const tracked = new Proxy(params, {
    get(target, key, receiver) {
      if (isParam(key)) read = true
      return Reflect.get(target, key, receiver)
    },
    has(target, key) {
      if (isParam(key)) read = true
      return Reflect.has(target, key)
    },
    // Enumerating them (`Object.keys`, a spread, JSON) reads them all.
    ownKeys(target) {
      read = true
      return Reflect.ownKeys(target)
    },
  })
  return { params: tracked, read: () => read }
}

/**
 * Whether templates use a route segment by its bare name (`[model].stx`
 * binds `model`) in something the server evaluates: `{{ }}`, `{!! !!}`, a
 * directive's arguments, a bound attribute, or a server script.
 *
 * A bare name cannot be tracked as `params` is: it is a plain string, and
 * every expression is handed every context value, so a read of it looks like
 * any other. Coarse like `serverScriptsReadParams`: a match that is not the
 * param costs the shared shell, never correctness.
 */
export function templatesReadParamNames(sources: string[], paramNames: string[]): boolean {
  if (paramNames.length === 0) return false
  const names = paramNames.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const reads = new RegExp(`(?:^|[^\\w$.])(?:${names.join('|')})(?![\\w$])`)
  const evaluated = /\{\{([\s\S]*?)\}\}|\{!!([\s\S]*?)!!\}|@[a-z]\w*\s*\(([^\n]*)\)|\s:[\w.-]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  for (const source of sources) {
    const { serverScripts, templateContent } = extractServerScriptsFromTemplate(source)
    if (serverScriptsReadParams(serverScripts, paramNames)) return true
    for (const match of templateContent.matchAll(evaluated)) {
      const expression = match.slice(1).find(part => part !== undefined) ?? ''
      if (reads.test(expression)) return true
    }
  }
  return false
}

/**
 * Build the candidate regexes for a dynamic route file (stacksjs/stx#1927).
 *
 * `fileRouteBase` is the route path with the file extension already
 * stripped (e.g. `judges/[id]/profile/index`). Returns one regex per
 * acceptable URL shape:
 *   - the literal path with `[param]` → `([^/]+)`
 *   - the same with a trailing `/index` removed, so
 *     `judges/[id]/profile/index` also matches `judges/35/profile`
 *     (without this, nested dynamic routes 404 on hard reload)
 *   - both of the above again with a leading `pages/` stripped, for
 *     projects that nest routable views under `pages/`
 */
/**
 * Snapshot of the in-flight request, threaded from the fetch handler down to
 * the `<script server>` render (stacksjs/stacks#1967).
 *
 * The module-level `activeServe*` singletons are NOT safe to read at render
 * time: a render can suspend at an `await` (onRequest hooks, DB queries in
 * server scripts) while a concurrent request — the HMR EventSource opens on
 * every page load — runs its own handler and resets the singletons in its
 * `finally`. Threading an immutable per-request snapshot removes that race;
 * the singletons remain only as a fallback for legacy call sites.
 */
export interface ServeRequestContext {
  /** Full request URL (`req.url`). */
  url: string
  /** Normalized request path (no query string). */
  path: string
  /** Query string including the leading `?`, or `''`. */
  search: string
  /** `Host` header, or `''`. */
  host: string
  /** Raw `Cookie` header, or `''`. */
  cookieHeader: string
  /** Parsed cookies — always an object. */
  cookies: Record<string, string>
  /** Best-effort client IP, or `''`. */
  ip: string
  /** Active locale for the SSR pass, when i18n is enabled. */
  locale: string | null
  /** Dynamic route params (`[id].stx` → `{ id }`) — set by the dynamic-route renderer. */
  params: Record<string, string>
  /** Uppercased HTTP method (`GET`, `POST`, …). */
  method: string
  /**
   * The live Request, for a page action to read its own form body.
   *
   * Deliberately the Request and not a pre-parsed body: reading the body
   * consumes it, and most requests never reach a page action at all. The parse
   * happens in `runPageAction`, only once an `action` is known to exist.
   */
  request?: Request
  /** Static HTTP response status declared by the matched page. */
  responseStatus?: number
  /**
   * Headers the page set while rendering, via `setResponseHeader`.
   *
   * Beside `responseStatus` rather than folded into it, because they are set
   * by the same kind of decision and have to travel together: a page that
   * answers 301 has said nothing useful until a `Location` goes with it.
   */
  responseHeaders?: Record<string, string>
  /**
   * Set by a page action that returned a redirect. The serve turns this into a
   * 303 See Other, which is what a POST must answer with so the browser follows
   * up with a GET and a reload does not resubmit.
   */
  actionRedirect?: string
  /**
   * `Set-Cookie` values a page action asked for (stacksjs/stx#1927).
   *
   * Attached to whichever response the request produces — the 303 on the
   * redirect path AND the re-rendered page on the validation-failure path, so
   * a session cookie is not set on success only.
   */
  actionCookies?: string[]
  /**
   * What the render cache did for this request, for `Server-Timing`: `hit`
   * (served a kept render), `miss` (rendered and could have been served from
   * the cache) or `bypass` (the cache is on but this request may not use it,
   * such as one carrying a session cookie or `no-store`). Unset when the cache
   * is off.
   */
  renderCache?: 'hit' | 'miss' | 'bypass'
  /** Extra keys merged from a non-Response `onRequest` return (app-owned). */
  [key: string]: unknown
}

/**
 * The cookie name a double-submit CSRF check reads.
 *
 * Spelled here rather than imported, because stx does not depend on whatever
 * framework is doing the checking - it only has to agree on the name, and this
 * is the name every double-submit implementation in this ecosystem uses.
 */
export const CSRF_COOKIE = 'X-CSRF-Token'

/**
 * The `Server-Timing` value for a page response: what the render cache did
 * and how long the server spent on the page, or undefined when the render
 * cache is off.
 *
 * It is the only way to tell from outside whether a page came from the cache:
 * the body is identical either way, and a client's own timing mixes in the
 * network and its own load (a busy machine can add a second to a static
 * file). `curl -sI <url> | grep -i server-timing` answers it on a live site,
 * and browser devtools show it beside the request's timing.
 */
export function renderServerTiming(renderCache: ServeRequestContext['renderCache'], ms: number): string | undefined {
  if (!renderCache)
    return undefined
  return `stx-render;desc="${renderCache}";dur=${Math.max(0, ms).toFixed(1)}`
}

/**
 * The answer to a request whose URL cannot be parsed, or null for any other.
 *
 * Bun builds `req.url` from the request line and the Host header. A request
 * with no usable host (a scanner sending `Host:` empty, or raw bytes) arrives
 * with a bare path such as `/`, and the first `new URL(req.url)` in the
 * handler throws. That was logged as "[stx] Request failed" with a stack and
 * answered 500, as if the server had broken, when the request was simply
 * malformed. It is the client's error and gets a 400, without a log line an
 * operator would chase.
 */
export function malformedRequestResponse(req: Pick<Request, 'url'>): Response | null {
  if (URL.canParse(req.url))
    return null
  return new Response('Bad Request', {
    status: 400,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

/**
 * A token to mint for this request, or null to leave it alone.
 *
 * Safe methods only, and only when the request carries none already: anything
 * else is somebody's live session, and rotating their token mid-flight would
 * reject the very form they are about to submit.
 */
export function csrfTokenToMint(req: Request, cookies: Record<string, string>): string | null {
  const method = (req.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD')
    return null

  if (cookies[CSRF_COOKIE] || cookies['csrf-token'])
    return null

  // Only for a document request. A stylesheet or an image has no forms in it,
  // and minting on every asset would hand out a new token per request while
  // the page that matters embedded an older one.
  const accept = req.headers.get('accept') || ''
  if (accept && !accept.includes('text/html') && !accept.includes('*/*'))
    return null

  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)

  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Whether the finished response is a page, the only thing a minted token is for.
 *
 * The mint is decided before the render, from the request, and the request
 * cannot say reliably what it is asking for: browsers send a wildcard (any
 * type) in the Accept of a stylesheet, a script and an image alike, so every asset a first-time
 * visitor loaded went out with its own `Set-Cookie: X-CSRF-Token`. That made
 * each one a response no shared cache will store - behind Cloudflare a whole
 * site's assets came back `cf-cache-status: BYPASS` - and handed out a fresh
 * token per asset while the page had embedded another. The response knows.
 */
export function responseTakesCsrfCookie(response: Response): boolean {
  const type = ((response.headers.get('content-type') || '').split(';')[0] ?? '').trim().toLowerCase()
  return type === 'text/html' || type === 'application/xhtml+xml'
}

/**
 * Whether the visitor's own connection is HTTPS.
 *
 * TLS usually ends at a proxy, so `req.url` says `http` for every visitor of a
 * deployed site and the cookie went out without `Secure`. The first
 * `X-Forwarded-Proto` is the scheme the visitor used. The header needs no
 * trusted proxy here: a client that makes it up only restricts its own cookie.
 */
export function requestIsHttps(req: Request): boolean {
  if (req.url.startsWith('https://'))
    return true
  return req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() === 'https'
}

/** The `Set-Cookie` value for a minted token. Readable by script, as double-submit requires. */
export function csrfCookieHeader(token: string, secure: boolean): string {
  return [
    `${CSRF_COOKIE}=${token}`,
    'Path=/',
    'SameSite=Lax',
    'Max-Age=7200',
    secure ? 'Secure' : null,
  ].filter(Boolean).join('; ')
}

export function buildDynamicRouteRegexes(fileRouteBase: string): RegExp[] {
  // Catch-all first: `[...path]` has to become a group that spans separators,
  // and the ordinary rule below would otherwise turn it into `([^/]+)` - which
  // silently makes every multi-segment URL a 404.
  //
  // A `[param]` that ends the route never captures a file name, so a root
  // `[username].stx` does not render a page for `/favicon.ico` or
  // `/wp-login.php`; catch-alls are exempt. The rule and its reasons live in
  // stx-router's file-requests.ts, shared with the client's owned routes.
  // One pass for `[param]`: a second `.replace` would read the guard's own
  // `[^/]` as a `[param]` and rewrite it.
  const paramGroup = (param: string, _name: string, offset: number, whole: string): string => {
    const last = offset + param.length === whole.length
    return last ? `${FILE_SEGMENT_GUARD}([^/]+)` : '([^/]+)'
  }
  const toPattern = (p: string): string => p
    .replace(/\[\.\.\.([^\]]+)\]/g, '(.+)')
    .replace(/\[([^\]]+)\]/g, paramGroup)
    .replace(/\//g, '\\/')

  const patterns: RegExp[] = [new RegExp(`^${toPattern(fileRouteBase)}$`)]

  const noIndex = fileRouteBase.replace(/\/index$/, '')
  if (noIndex !== fileRouteBase)
    patterns.push(new RegExp(`^${toPattern(noIndex)}$`))

  if (fileRouteBase.startsWith('pages/')) {
    const pretty = fileRouteBase.slice(6)
    patterns.push(new RegExp(`^${toPattern(pretty)}$`))
    const prettyNoIndex = pretty.replace(/\/index$/, '')
    if (prettyNoIndex !== pretty)
      patterns.push(new RegExp(`^${toPattern(prettyNoIndex)}$`))
  }

  return patterns
}

/**
 * Rank a dynamic route file by specificity so the resolver can order candidates
 * most-specific-first and never let a catch-all (`[...x]`) or a broad `[param]`
 * shadow a more specific route (stacksjs/stx#1837).
 *
 * `discoverFiles` returns Bun glob order — where the catch-all frequently lands
 * first — and `getRoute` takes the FIRST regex match. Without ordering, `/foo/15`
 * matched `[...all].stx` (`^(.+)$`) before `foo/[id].stx`, so every dynamic
 * detail route 404'd. Higher score = more specific = tried first:
 *   - static segment       → +100   (strongly preferred)
 *   - `[param]` segment     →   +1   (weakly preferred)
 *   - `[...rest]` catch-all → -10000 (always last)
 */
export function routeSpecificity(fileRouteBase: string): number {
  const segments = fileRouteBase
    .replace(/^\.\//, '')
    .replace(/\\/g, '/')
    .replace(/\.(stx|md|html)$/, '')
    .split('/')
  let score = 0
  for (const segment of segments) {
    if (/\[\.\.\./.test(segment))
      score -= 10000
    else if (segment.includes('['))
      score += 1
    else
      score += 100
  }
  return score
}

/**
 * A discovered page's path relative to the page root holding it, and that
 * root's position in `patterns`.
 *
 * Specificity has to be measured on the relative path. Measured on the whole
 * path, a root's own directory segments count as static segments, so a page
 * under a deeper root outranks the same route under a shallower one: Stacks
 * passes `['resources/views', '<framework>/defaults/resources/views']`, and a
 * framework default `password/reset/[token].stx` beat the app's own file at
 * the same path purely because its root sits more directories down.
 */
export function pageRootOf(filePath: string, patterns: string[]): { relative: string, root: number } {
  const normalized = filePath.replace(/^\.\//, '').replace(/\\/g, '/')
  for (let root = 0; root < patterns.length; root++) {
    const base = patterns[root].replace(/\\/g, '/').replace(/\/$/, '')
    if (normalized.startsWith(`${base}/`))
      return { relative: normalized.slice(base.length + 1), root }
  }
  return { relative: normalized, root: patterns.length }
}

/**
 * Order dynamic route files the way `getRoute` tries them: most specific
 * route first (see {@link routeSpecificity}), and between equally specific
 * routes, the earlier page root first. Earlier roots are the overrides - an
 * app's own views are listed before the framework defaults they replace - so
 * a tie must never go to the later root. Discovery order breaks any remaining
 * tie, which keeps the order deterministic.
 */
export function orderDynamicRouteFiles(files: string[], patterns: string[]): string[] {
  return files
    .map((file, index) => ({ file, index, ...pageRootOf(file, patterns) }))
    .sort((a, b) => routeSpecificity(b.relative) - routeSpecificity(a.relative) || a.root - b.root || a.index - b.index)
    .map(entry => entry.file)
}

/**
 * True when a request path is for a STATIC ASSET (a non-page file extension like
 * `.jpg`/`.css`/`.js`) rather than a page. Used so a catch-all page can never
 * shadow an asset request that publicDir should serve — `getRoute` runs before
 * the publicDir handler (stacksjs/stx#1841). Page extensions (`.stx`/`.md`/
 * `.html`) return false; those are routable.
 */
export function isStaticAssetPath(requestPath: string): boolean {
  return /\.[a-z0-9]+$/i.test(requestPath) && !/\.(?:stx|md|html)$/i.test(requestPath)
}

/**
 * Does a file actually exist under `publicDir` for this request path?
 *
 * The extension test above is a guess about intent, and it is the wrong
 * question to ask before dropping a catch-all: an app whose catch-all
 * legitimately serves paths that carry extensions - a file browser, a docs
 * site addressing `guide.md`, anything rendering a repository - has every
 * such page refused, because the guess says "asset" and the only route that
 * could answer is the one being dropped.
 *
 * Asking the disk instead keeps what stacksjs/stx#1841 was protecting (a real
 * `public/images/logo.jpg` still wins over `[...all].stx`) and costs one stat
 * on a path that was going to be looked up moments later anyway.
 *
 * Traversal is normalized before the prefix check, the same way the publicDir
 * handler does it, so `..` cannot walk out of the root and report on a file
 * that is none of the caller's business.
 */
export function publicFileExists(requestPath: string, publicDir: string): boolean {
  let decoded: string
  try {
    decoded = decodeURIComponent(requestPath)
  }
  catch {
    decoded = requestPath
  }

  if (decoded.includes('\0'))
    return false

  const publicRoot = nodePath.resolve(process.cwd(), publicDir)
  const resolved = nodePath.resolve(publicRoot, `.${decoded}`)
  const inside = resolved === publicRoot || resolved.startsWith(`${publicRoot}${nodePath.sep}`)
  if (!inside)
    return false

  try {
    return existsSync(resolved) && !statSync(resolved).isDirectory()
  }
  catch {
    return false
  }
}

/**
 * Escape a string for safe interpolation into HTML text/attribute context.
 * Used so a crafted request path can't inject markup into the 404 page
 * (reflected-XSS guard).
 */
const ASYNC_COMPONENT_NAME_RE = /^[A-Za-z][A-Za-z0-9_.:-]*$/
const FORBIDDEN_COOKIE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function escapeHtml(input: string): string {
  const len = input.length
  let out = ''
  let last = 0
  for (let i = 0; i < len; i++) {
    const ch = input.charCodeAt(i)
    let esc: string
    if (ch === 38) esc = '&amp;'
    else if (ch === 60) esc = '&lt;'
    else if (ch === 62) esc = '&gt;'
    else if (ch === 34) esc = '&quot;'
    else if (ch === 39) esc = '&#39;'
    else continue
    if (i > last) out += input.slice(last, i)
    out += esc
    last = i + 1
  }
  if (last === 0) return input
  return last < len ? out + input.slice(last) : out
}

/**
 * The header serve hands an `onResponse` hook the page's CSP nonce in. Stacks'
 * page policy reads it (`withPageCsp` in @stacksjs/server) to name the nonce
 * stx stamped on the page's scripts.
 */
export const CSP_NONCE_HEADER = 'X-CSP-Nonce'

/** The response without `X-CSP-Nonce`: it is for the hook, not the browser. */
export function withoutCspNonceHeader(response: Response): Response {
  if (!response.headers.has(CSP_NONCE_HEADER))
    return response
  try {
    response.headers.delete(CSP_NONCE_HEADER)
    return response
  }
  catch {
    // Immutable headers (a fetched response a hook passed through).
    const headers = new Headers(response.headers)
    headers.delete(CSP_NONCE_HEADER)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }
}

/**
 * Are we serving in production? In production the built-in 404 must not
 * enumerate the app's route list (information disclosure) and must not
 * inject the HMR client.
 *
 * Reuses the standard Stacks/Node signals — `NODE_ENV` / `APP_ENV`. serve.ts
 * has no pre-existing prod/dev flag threaded through its options, so these
 * env vars are the canonical signal (the same ones the wider stacks codebase
 * keys production behaviour off of).
 *
 * Safe by default: the browsable route list is a development-only affordance,
 * so we only treat a serve as development when it is EXPLICITLY marked so
 * (`development`/`dev`/`local`/`test`). A served app with no env configured —
 * the easy-to-hit misconfiguration — is therefore treated as production and
 * does NOT leak its route list. Local `buddy dev` already runs with
 * `NODE_ENV=development`, so it keeps the helpful list.
 */
export function isProductionServe(): boolean {
  const node = (process.env.NODE_ENV || '').toLowerCase()
  const app = (process.env.APP_ENV || '').toLowerCase()
  const devEnvs = new Set(['development', 'dev', 'local', 'test', 'testing'])
  return !(devEnvs.has(node) || devEnvs.has(app))
}

/**
 * `Cache-Control` for a file served straight out of `publicDir` or
 * `resources/assets`.
 *
 * Development says `no-store`, so a swapped favicon or hero image appears on
 * the next reload rather than an hour later.
 *
 * Production does not: this server IS production for a server-rendered deploy,
 * with no CDN in front stamping cache headers on the way past. Sending
 * `no-store` there told every browser, proxy and link-preview crawler to
 * re-fetch every image on every request, and made messengers that cache a
 * preview by its headers throw the card away.
 *
 * An hour for ordinary assets, because they are replaced in place by a deploy
 * and a share card that changed with a copy edit should not be stale for a
 * year. A fingerprinted name (a content hash in it) can never change under a
 * given URL, so it gets the long immutable lifetime.
 */
export function staticCacheControl(pathname: string, production: boolean = isProductionServe()): string {
  if (!production)
    return 'no-store'

  const fingerprinted = /[.-][0-9a-f]{8,}\.[a-z0-9]+$/i.test(pathname)
  return fingerprinted ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'
}

/** `/_stx/runtime.js`, `/_stx/router.<16 hex>.js`, … — the shared client scripts. */
export const SHARED_SCRIPT_PATH = /^\/_stx\/(runtime|router)(?:\.([0-9a-f]{16}))?\.js$/

/** `/_stx/modules.<16 hex>.js` — a page's module bundle, named by its content. */
export const MODULE_BUNDLE_PATH = /^\/_stx\/modules\.([0-9a-f]{16})\.js$/

/**
 * `Cache-Control` for the shared runtime and router scripts.
 *
 * Pages link them by content hash (getServeClientAsset), so a request whose
 * hash is the current content's can never see different bytes under that URL:
 * cache it for a year.
 *
 * Anything else is answered with today's content but must not be kept. The
 * unhashed URL is what HTML rendered before content addressing still points
 * at, and a stale hash is a page from the previous deploy; either one caching
 * the current bytes would pin them there. `no-cache`, not a short max-age:
 * Cloudflare raises a max-age below its browser-TTL setting (four hours by
 * default) to that setting, which is exactly how the old fixed URL served a
 * previous release's router for hours after a deploy. It leaves `no-cache`
 * alone, and the ETag keeps the revalidation to a 304.
 */
export function sharedScriptCacheControl(requestedHash: string | undefined, currentHash: string): string {
  return requestedHash === currentHash ? 'public, max-age=31536000, immutable' : 'no-cache'
}

/**
 * Render the built-in fallback 404 page.
 *
 * - In development (`isProduction: false`) it lists the discovered routes as
 *   clickable links — a genuinely useful dev affordance — and reflects the
 *   requested path (HTML-escaped).
 * - In production (`isProduction: true`) it renders a clean, neutral, self-
 *   contained page with NO route list and NO reflected path, so nothing about
 *   the app's internal structure leaks to anonymous visitors.
 *
 * The page is a complete HTML document, styled inline (system font stack,
 * centered, light + dark via `prefers-color-scheme`, no external assets).
 * The caller is responsible for HMR injection (dev only) and the 404 status.
 */
export function render404Page(opts: {
  path: string
  routes?: string[]
  isProduction: boolean
}): string {
  const { path, routes = [], isProduction } = opts

  const baseStyles = `
      *, *::before, *::after { box-sizing: border-box; }
      body {
        font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 2rem;
        background: #ffffff;
        color: #1a202c;
        line-height: 1.5;
      }
      main { max-width: 32rem; width: 100%; text-align: center; }
      .code { font-size: 3.5rem; font-weight: 700; letter-spacing: -0.02em; margin: 0; }
      h1 { font-size: 1.25rem; font-weight: 600; margin: 0.75rem 0 0.5rem; }
      p { margin: 0.5rem 0; color: #4a5568; }
      a { color: #4a5568; }
      .home {
        display: inline-block;
        margin-top: 1.5rem;
        padding: 0.6rem 1.25rem;
        border-radius: 0.5rem;
        background: #1a202c;
        color: #ffffff;
        text-decoration: none;
        font-weight: 500;
        font-size: 0.95rem;
      }
      .home:hover { opacity: 0.85; }
      @media (prefers-color-scheme: dark) {
        body { background: #0f1115; color: #e2e8f0; }
        p { color: #a0aec0; }
        a { color: #a0aec0; }
        .home { background: #e2e8f0; color: #0f1115; }
      }`

  if (isProduction) {
    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>404 - Page Not Found</title>
    <style>${baseStyles}
    </style>
  </head>
  <body>
    <main>
      <p class="code">404</p>
      <h1>Page not found</h1>
      <p>The page you're looking for doesn't exist or may have moved.</p>
      <a class="home" href="/">Go to homepage</a>
    </main>
  </body>
</html>`
  }

  // Development: keep the helpful, browsable route list.
  const routesList = routes
    .map(route => `<li><a href="/${escapeHtml(route)}">/${escapeHtml(route)}</a></li>`)
    .join('\n            ')

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>404 - Not Found</title>
    <style>${baseStyles}
      main { max-width: 40rem; }
      .routes { list-style: none; padding: 0; margin: 2rem 0 0; text-align: left; }
      .routes li { margin: 0.35rem 0; }
      .routes a { color: #667eea; text-decoration: none; font-size: 1.05rem; }
      .routes a:hover { text-decoration: underline; }
      .dev-note { font-size: 0.85rem; margin-top: 1.5rem; opacity: 0.7; }
      @media (prefers-color-scheme: dark) { .routes a { color: #9aa8ff; } }
    </style>
  </head>
  <body>
    <main>
      <p class="code">404</p>
      <h1>Page not found</h1>
      <p>The page "${escapeHtml(path)}" doesn't exist.</p>
      <h2 style="font-size:1rem;margin-top:2rem;">Available pages</h2>
      <ul class="routes">${routesList ? `\n            ${routesList}\n          ` : ''}</ul>
      <p class="dev-note">This route list is shown in development only.</p>
    </main>
  </body>
</html>`
}

/**
 * A cache that forgets its coldest entry rather than growing forever.
 *
 * A plain `Map` iterates in insertion order, so deleting and re-inserting a key
 * on every read moves it to the end - which makes the first key the least
 * recently used one, and the whole of an LRU three lines long.
 *
 * Exported because the behaviour is worth testing without standing a server
 * up, the same reason `isRenderableCacheCandidate` is.
 */
export interface BoundedCacheOptions<T> {
  /** Optional total retained byte ceiling; coldest entries evict until total <= maxBytes. */
  maxBytes?: number
  /** Byte estimator for one cached value (required when `maxBytes` is set). */
  sizeOf?: (value: T) => number
}

export function boundedCache<T>(limit: number, options?: BoundedCacheOptions<T>): {
  read: (key: string) => T | undefined
  remember: (key: string, value: T) => T
  clear: () => void
  readonly size: number
  readonly bytes: number
} {
  const entries = new Map<string, { value: T, size: number }>()
  // A limit below one would evict what was just written, so every read misses
  // and the cache costs memory and time to hold nothing.
  const ceiling = Math.max(1, Math.floor(limit))
  const maxBytes = options?.maxBytes && options.maxBytes > 0 ? Math.floor(options.maxBytes) : Number.POSITIVE_INFINITY
  const sizeOf = options?.sizeOf
  let totalBytes = 0

  return {
    read(key) {
      const hit = entries.get(key)

      if (hit === undefined)
        return undefined

      entries.delete(key)
      entries.set(key, hit)

      return hit.value
    },
    remember(key, value) {
      const prev = entries.get(key)
      if (prev !== undefined) {
        totalBytes = Math.max(0, totalBytes - prev.size)
        entries.delete(key)
      }
      const entrySize = sizeOf ? Math.max(0, Math.floor(sizeOf(value))) : 0
      entries.set(key, { value, size: entrySize })
      totalBytes += entrySize

      while (entries.size > ceiling || (entries.size > 1 && totalBytes > maxBytes)) {
        const coldestKey = entries.keys().next().value

        if (coldestKey === undefined)
          break

        const coldest = entries.get(coldestKey)
        if (coldest)
          totalBytes = Math.max(0, totalBytes - coldest.size)
        entries.delete(coldestKey)
      }

      return value
    },
    clear() {
      entries.clear()
      totalBytes = 0
    },
    get size() {
      return entries.size
    },
    get bytes() {
      return totalBytes
    },
  }
}

/**
 * Turn a relative dynamic view path (e.g. `features/[slug]` or `docs/[...path]`)
 * into a RegExp matching concrete URL paths for i18n link localization.
 */
export function stxDynamicRouteToRegex(rel: string): RegExp | null {
  const cleaned = rel.replace(/^\/+|\/+$/g, '').replace(/\/index$/, '')
  if (!cleaned || !cleaned.includes('['))
    return null
  const segments = cleaned.split('/')
  const parts: string[] = []
  for (const seg of segments) {
    if (/^\[\.\.\.[^\]]+\]$/.test(seg)) {
      parts.push('.+')
    }
    else if (/^\[[^\]]+\]$/.test(seg)) {
      parts.push('[^/]+')
    }
    else {
      parts.push(seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    }
  }
  return new RegExp(`^/${parts.join('/')}$`)
}

/**
 * A predicate over discovered page files for {@link ServeOptions.exclude}.
 *
 * Paths are compared resolved, because patterns and exclusions reach serve()
 * spelled however the caller built them - relative, absolute, with a trailing
 * slash - and a spelling mismatch must not quietly put a page back.
 */
export function pageExcluder(exclude: readonly string[] | undefined, cwd: string = process.cwd()): (file: string) => boolean {
  // Real paths where they exist. The working directory is usually already
  // resolved and an absolute entry usually is not - macOS hands out
  // `/var/...` for what the process sees as `/private/var/...` - and the two
  // spellings of one directory must still match.
  const canonical = (entry: string): string => {
    const resolved = nodePath.resolve(cwd, entry)
    try {
      return realpathSync(resolved)
    }
    catch {
      return resolved
    }
  }
  const roots = (exclude ?? [])
    .filter(entry => typeof entry === 'string' && entry.trim() !== '')
    .map(canonical)
  if (roots.length === 0)
    return () => false
  return (file: string) => {
    const resolved = canonical(file)
    return roots.some(root => resolved === root || resolved.startsWith(`${root}${nodePath.sep}`))
  }
}

/** The Bun server `serve()` started - handed to `onRequest` beside each request. */
export type ServeServer = ReturnType<typeof bunServe>

export interface ServeOptions extends RenderAdmissionOptions {
  patterns: string[]
  /**
   * Page files to leave out of routing even though a pattern directory holds
   * them. Each entry is a file, or a directory whose whole subtree is left
   * out, absolute or relative to the working directory.
   *
   * A pattern is a page ROOT: a file's URL is its path relative to the
   * pattern that holds it. So a framework shipping a tree of default pages
   * could only take all of a root or none of it, and an app wanting the
   * framework's `/404` without its `/login` had no way to say so. Dropping
   * `login.stx` from the patterns is not an option either - listed on its own
   * it is no longer under a root, and its URL becomes its file path.
   *
   * An excluded file is not a route, is not in the route manifest, and is
   * not listed on the development 404 page. It can still be included,
   * extended or rendered by path like any other template.
   */
  exclude?: string[]
  /** Use a separate router configuration for this server, independent of the project's pages. */
  router?: StxOptions['router']
  /** Set to zero to let the operating system select the listening port. */
  port?: number
  /** Bind address for the main HTTP listener. Defaults to Bun's listener address. */
  hostname?: string
  /** Called once with the main Bun listener after its address has been bound. */
  onListening?: (server: ServeServer) => void
  /** Maximum incoming body size in bytes, including multipart overhead. Keeps Bun's default when omitted. */
  maxRequestBodySize?: number
  /**
   * Initial same-origin path opened by the `o + Enter` browser shortcut.
   * Defaults to `/`.
   */
  openPath?: string
  componentsDir?: string
  layoutsDir?: string
  /**
   * Layouts to fall back to when `layoutsDir` does not have the one a page
   * asks for, so a framework can ship defaults an app overrides by name.
   *
   * Stacks has been passing this since the views server was written; until
   * stx honoured it, it did nothing, and every page extending a framework
   * layout served a 200 with an empty body.
   */
  fallbackLayoutsDir?: string
  /** Where to look for a component `componentsDir` does not have. */
  fallbackComponentsDir?: string
  /** More component roots, searched in order right after `componentsDir` (stacksjs/stx#2130). */
  additionalComponentsDirs?: string[]
  partialsDir?: string
  /**
   * Additional source directories that can affect rendered HTML.
   *
   * The server already watches pages, components, layouts, partials, public
   * assets, and `resources/assets`. Add application-specific roots here when
   * server scripts or client bundles read code or data elsewhere, such as
   * `functions/`, `stores/`, or a generated manifest directory.
   */
  watchDirs?: string[]
  /**
   * Cache rendered static routes between requests.
   *
   * Cache entries vary by the complete request context and are invalidated by
   * dependency signatures plus source watchers. Dynamic file routes and pages
   * that call `definePageMeta({ cache: false })` remain uncached.
   *
   * Default: `false`.
   */
  renderCache?: boolean
  /**
   * Choose what separates rendered cache entries.
   *
   * `request` varies by the complete request context and is the safe default
   * for server-rendered pages. `source` uses one entry per route file and is
   * intended for source-derived shells whose live data loads on the client.
   *
   * `url` keeps one entry per address: the route file, the host, the path,
   * the query string and the locale. It is for a public site whose pages are
   * rendered on the server from data that changes only with the source - a
   * marketing page, a post, a `[slug].stx` whose server script looks the slug
   * up - and are the same for every visitor at that address. `request` never
   * helps such a site, because each new visitor's cookies and address make a
   * new key, and `source` would serve one slug's page for all of them. A page
   * that renders something of the visitor's (a cookie, a header, a session)
   * must opt out with `definePageMeta({ cache: false })`, as under `source`.
   * Dynamic routes are cached under `url` too, each address its own entry, so
   * `renderCacheLimit` is what bounds a crawl of distinct addresses.
   */
  renderCacheVary?: 'request' | 'source' | 'url'

  /**
   * Requests the render cache must leave alone: neither answered from it nor
   * stored in it. Return `true` for a request whose page may be about its
   * visitor - one carrying a session, a sign-in, a refused form's messages.
   *
   * With `'source'` and `'url'` the key holds nothing of the visitor's, so
   * this is how an application says which visitors are not anonymous. A page
   * can still opt out on its own with `definePageMeta({ cache: false })`; this
   * is the same decision made once, for every page, from the request. A
   * resolver that throws counts as `true`.
   */
  renderCacheSkip?: (request: Request) => boolean

  /**
   * The host a `renderCacheVary: 'url'` entry belongs to. Defaults to the
   * request URL's host.
   *
   * Behind a reverse proxy that host is whatever the proxy named the
   * upstream (`127.0.0.1:3000`), not the address the visitor typed, and the
   * visitor's own arrives in a forwarding header only the application knows
   * whether to believe. So, as with `clientAddress`, the application says.
   * A single-site application can return one constant: the host then plays
   * no part in the key, and a render warmed over loopback is the one a
   * visitor gets. A multi-site one returns the trusted visitor host. A
   * resolver that throws makes that request uncacheable.
   */
  renderCacheHost?: (request: Request) => string | null | undefined

  /**
   * Keep the render cache on disk, so a restart does not render every page
   * again (stacksjs/stx#2133). Only with `renderCache` and
   * `renderCacheVary: 'source'`.
   *
   * An entry is used after a restart only while a fingerprint of what its
   * signature does not cover still matches: every file the watcher reacts to
   * under the watched roots (pages, components, layouts, partials, public,
   * stores, composables and `watchDirs`), the lockfiles, package.json, the
   * `.env` files, the stx and css config files, the installed stx, Bun, and
   * the serve options. Anything a server script reads from somewhere else
   * belongs in `watchDirs`, which also keeps the in-memory cache honest.
   *
   * Default: `false`.
   */
  renderCachePersist?: boolean

  /**
   * How many rendered pages the render cache keeps, least recently used
   * first out. Defaults to 512.
   *
   * With `renderCacheVary: 'request'` every distinct request context is its
   * own entry - query string, cookies, client address - so a public site
   * produces new keys for as long as it has new visitors. Unbounded, each one
   * a full page of HTML, that is the leak that once took a deployed server
   * from 230MB to its memory ceiling. With `'source'` there is one entry per
   * route file and the limit is never reached.
   */
  renderCacheLimit?: number
  /**
   * Optional total retained byte ceiling for the in-memory render cache.
   * Defaults to 32 MiB so URL-varied caches cannot grow unbounded in RAM.
   */
  renderCacheMaxBytes?: number

  /**
   * The client address a page sees as its ambient `ip`. Defaults to the
   * socket peer.
   *
   * Behind a reverse proxy the peer is the proxy, and only the application
   * knows which proxies it runs - so it is the application's to say how far
   * forwarding headers can be believed. Stacks passes bun-router's
   * `clientAddress()`. Reading `X-Forwarded-For` here directly would hand the
   * address to whoever wrote the header, which is anyone who can reach this
   * port.
   */
  clientAddress?: (req: Request, server: ServeServer) => string | null | undefined

  /**
   * Whether to attach CORS headers (`Access-Control-Allow-Origin: *`) to
   * rendered HTML documents. Defaults to `false` in production (so HTML pages
   * do not expose wildcard cross-origin reads, including authenticated routes)
   * and `true` in development (needed for Craft WebView). Pass a custom header
   * map to specify explicit HTML CORS headers.
   */
  htmlCors?: boolean | Record<string, string>
  /**
   * How many class sets' worth of generated CSS to keep. Defaults to 512.
   *
   * The cache is keyed by the class set of the *rendered page*, so a site
   * whose markup carries content-derived classes - a state pill, a label, a
   * language - produces a new entry per distinct combination. Unbounded, that
   * is a slow leak on any long-running server with real traffic; the limit
   * turns it into a working set. Raise it on a site with a lot of genuinely
   * different pages and a lot of memory.
   */
  cssCacheLimit?: number
  /**
   * Render every discovered static route in the background after startup.
   *
   * Requires `renderCache: true`. Pass a positive number to control worker
   * concurrency, or `true` for the default of four workers.
   */
  prewarmRenderCache?: boolean | number
  /**
   * How long a request will wait for the startup image pass, in milliseconds.
   * Defaults to 1000. Zero disables the wait entirely.
   *
   * On boot the server derives placeholders and builds the responsive image
   * catalog. Requests that land during that window can either wait for it or
   * render without it — `<StxImage>` falls back to a flat colour and the
   * delivery lookup falls back to the original file, both by design.
   *
   * A short wait buys the first visitor the good version on a site whose pass
   * takes a moment. An unbounded one is how a photo-heavy site answers nothing
   * at all for thirty seconds and then gets its connection closed. Raise it
   * only if the pass is reliably fast and placeholders matter more than the
   * first paint.
   */
  imageWarmupGraceMs?: number
  /**
   * How long a production server holds its bind for the startup image pass,
   * in milliseconds. Defaults to 45000. Also settable as
   * `imageWarmupBindBudgetMs` in the project's stx/ui config.
   *
   * In production the server does not bind until the pass is done, so a
   * zero-downtime deploy keeps sending visitors to the previous release
   * instead of to one that cannot serve them the good version yet. That is
   * right for a warm cache, where the pass is seconds. A cold one -- first
   * deploy, a wiped `STX_IMAGE_CACHE_DIR`, or an encoder change that renames
   * the variants -- re-encodes every raster, which on a photo-heavy site is
   * minutes, and a deploy tool gives up on a release that never binds (ts-cloud
   * waits 180s).
   *
   * So the wait is capped. Once the budget is spent the server binds anyway and
   * the pass carries on in the background; requests that land before it
   * finishes get the per-request grace (`imageWarmupGraceMs`) and then the
   * designed fallbacks. Zero binds at once. Keep it comfortably under your
   * deploy tool's own limit.
   */
  imageWarmupBindBudgetMs?: number
  /**
   * Derive image placeholders and build the responsive delivery catalog on
   * startup. Also settable as `imageWarmup` in the project's stx/ui config.
   *
   * Defaults to `'auto'`: the pass runs only when a `.stx` template in the
   * project uses `<StxImage>` (or its `Image`/`stx-image`/`stx-img` aliases)
   * or `@image`. Those are the only things that read what the pass produces,
   * so without them it is a full decode of every raster under `public/` for
   * output nothing asks for. In production the server waits for it before
   * binding (up to `imageWarmupBindBudgetMs`), so on a photo-heavy site that
   * used to be minutes of startup and a failed deploy health check. `true` and
   * `false` force it either way.
   *
   * The pass keeps its variants under `STX_IMAGE_CACHE_DIR` when that is set,
   * so a deploy that points it outside the release directory starts warm.
   */
  imageWarmup?: boolean | 'auto'
  /**
   * Render every page once when a production server starts. Also
   * settable as `pageWarmup` in the project's stx/ui config. On by default in
   * production; development never warms.
   *
   * A page's first render is its most expensive one: it bundles the page's
   * client scripts (one build at a time across the process), loads the CSS
   * engine and fills the component caches. Done on demand, that cost landed
   * on the first visitor to every page after each deploy, while the previous
   * release, still bound to the same port, could have served them warm. So the
   * server renders each static route, plus `paths`, through a private loopback
   * listener first, while another instance is serving the same port (the
   * previous release, with `reusePort`), and joins the port once warm. Past
   * `budgetMs` it binds and stops: the pages left render on their first visit,
   * since a server with real visitors must not spend itself on pages nobody
   * asked for. With nobody else on the port nothing is warmed, unless
   * `holdBind: 'always'` asks for a warm server first.
   *
   * - `paths`: extra paths to warm, first after `/`, before the discovered
   *   pages, so they are warm even when the budget runs out. Dynamic routes
   *   (`[slug].stx`) have no URL of their own, so name one representative
   *   path per template you want warm.
   * - `budgetMs`: how long the bind may wait, 60000 by default. Past it the
   *   server binds and stops warming. Keep the image and page budgets
   *   together under your deploy tool's limit (ts-cloud waits 180s).
   * - `concurrency`: pages in flight at once, 4 by default.
   * - `holdBind`: `'replacing'` (default) or `'always'`; see above.
   * - `report`: answer `GET /_stx/warmup` with what the warm-up did (see
   *   PageWarmupReport): counts, whether the bind was held, whether the budget
   *   stopped it and which pages it never reached. While it is still running,
   *   the progress so far. On by default; `false` turns it off.
   *
   * Warm-up requests carry the `x-stx-warmup: 1` header, so analytics and
   * other per-visit side effects can ignore them.
   */
  pageWarmup?: boolean | PageWarmupOptions
  /**
   * Public directory served at the URL root, like Nuxt/Vite/Next/Astro.
   * Any file under this directory is reachable at the matching URL path —
   * `public/images/hero.jpg` → `GET /images/hero.jpg`.
   *
   * Resolution order: this option → `stx.config.ts` `publicDir` → `'public'`.
   */
  publicDir?: string
  quiet?: boolean
  /**
   * When the requested `port` is already in use, probe the next ports
   * in sequence (`port + 1`, `port + 2`, …) and bind to the first one
   * that's free — matching Vite / Next dev-server behaviour.
   *
   * Set to `false` to fail fast with a clear error instead. The number
   * of additional ports to try (default: `10`) can be passed as the
   * value, e.g. `autoIncrementPort: 20`.
   *
   * Default: `true` (10 attempts).
   */
  autoIncrementPort?: boolean | number
  /**
   * Bind the listening socket with `SO_REUSEPORT` (Linux), letting a new
   * server instance share the port with one that's already serving — the
   * overlap zero-downtime deploy cutovers rely on (start new release,
   * health-gate it, stop old). Passed straight through to `Bun.serve`.
   * Pair with `autoIncrementPort: false` in production so a bind that
   * can't be shared fails loudly instead of drifting to another port.
   *
   * Default: `false`.
   */
  reusePort?: boolean
  /**
   * Pre-resolved `@stacksjs/stx` module. When set, `serve()` uses this
   * instead of the bare-specifier `import('@stacksjs/stx')` it would
   * normally do. Callers should pass this when they ship a vendored stx
   * (e.g. a `pantry/@stacksjs/stx` copy) that lives outside the importer's
   * `node_modules` chain — Bun resolves bare specifiers relative to the
   * file doing the import, so a stale `node_modules/@stacksjs/stx` would
   * otherwise win against the vendored copy. Accepts a module object or
   * a Promise of one (e.g. `import('/abs/path/to/stx')`).
   */
  stxModule?: typeof import('@stacksjs/stx') | Promise<typeof import('@stacksjs/stx')>

  /**
   * Multi-locale i18n config. Pass a `ResolvedI18n` (obtained via
   * `resolveI18n(site)` from `@stacksjs/stx/site-builder`) to enable
   * locale-prefix routing + automatic `{t:key}` substitution in
   * rendered HTML.
   *
   * If `site` is also passed, this is derived automatically from
   * `site.i18n` — explicit `i18n` here wins if both are set.
   */
  i18n?: import('@stacksjs/stx').ResolvedI18n

  /**
   * Site config object (the `defineSiteConfig({…})` default export of
   * a project's `site.config.ts`). When set, every rendered HTML
   * response runs through the same site-builder injectors that
   * `buildStaticSite()` uses for the production build, so dev mode
   * matches prod:
   *
   * 1. `injectThemeBootstrap(html, site)` — FOUC-free dark/light toggle
   *    + the click handler the `<ThemeToggle />` component depends on.
   * 2. `injectSeo(html, site, page, path)` — per-page `<title>`,
   *    description, OpenGraph, Twitter, hreflang. Page meta is read
   *    from `site.pages[path]` keyed by the request's normalized path.
   * 3. `applyTranslations(html, i18n, locale)` — same as `i18n` above,
   *    derived from `site.i18n` if `i18n` isn't explicitly passed.
   *
   * Apps that don't have a `site.config.ts` (or want the legacy
   * "untouched HTML" behaviour) leave this unset; serve() falls back
   * to the i18n-only path or no post-processing at all.
   */
  site?: import('@stacksjs/stx').SiteConfig

  /** Custom route handlers — checked before page routes */
  routes?: Record<string, (req: Request) => Response | Promise<Response>>
  /**
   * Custom request handler — called for every request. Return a Response to
   * short-circuit the default pipeline; return `null` / `undefined` (sync or
   * async) to fall through to the rest of the routing chain.
   *
   * The async-fall-through shape (`Promise<Response | null>`) is the natural
   * way to write proxies / chainable handlers like `handleImageRequest`:
   *
   *   async onRequest(req) {
   *     if (!isApiRequest(req)) return null  // not mine, fall through
   *     return await proxyToApi(req)
   *   }
   *
   * The runtime awaits the return and only short-circuits on a `Response`,
   * so both sync and async null/undefined behave identically.
   *
   * Returning a plain object instead merges it into the per-request context
   * that `<script server>` blocks see as `__stxServeContext` (and that is
   * mirrored on `globalThis.__stxServeContext` during the render). This is
   * the race-free channel for frameworks that authenticate/localize in
   * `onRequest` and need that state visible to server scripts — plain
   * globals set inside the hook can be clobbered by concurrent requests,
   * and AsyncLocalStorage `enterWith()` does not survive the hook's await
   * boundary (stacksjs/stacks#1967).
   *
   * The second argument is the Bun server that accepted the request, so a
   * hook can ask it who is on the other end of the socket
   * (`server.requestIP(req)`) - the only client address a visitor cannot
   * write themselves.
   */
  onRequest?: (req: Request, server: ServeServer) =>
  | Response
  | Record<string, unknown>
  | null
  | undefined
  | Promise<Response | Record<string, unknown> | null | undefined>

  /**
   * Hosts whose home page is a page of the site.
   *
   * ```ts
   * domains: { '{username}.example.com': '/{username}' }
   * ```
   *
   * `chris.example.com/` renders what `example.com/chris` renders — the same
   * file route and params — while the address bar keeps the host. Only the
   * root is routed; every other path on the host is the site's own, unless
   * the route names where the site lives (`{ to, elsewhere }`), and then its
   * other pages redirect there while its assets and `/api` stay. A label
   * written `{name}` matches one DNS label. See `domain-routes.ts`.
   *
   * Falls back to `server.domains` in `stx.config.ts`.
   */
  domains?: DomainRoutesOption

  /**
   * Custom response handler, run once on the finished response — the mirror
   * of `onRequest`, and the only place a caller can touch a response the
   * server itself produced (a rendered page, a static asset, a 404).
   *
   * Return a `Response` to replace it, or nothing to leave it alone.
   *
   * `onRequest` cannot do this job: returning a Response there *short-circuits*
   * the pipeline, so a hook that only wants to attach a header would have to
   * re-implement page rendering to get a response to attach it to. The
   * motivating case is a framework seeding a CSRF double-submit cookie on safe
   * requests — the token has to ride the HTML response that the form lives in,
   * so without this hook the page ships with no token and its first POST is
   * rejected by the framework's own CSRF check.
   *
   * @example
   * ```ts
   * serve({
   *   onResponse(req, res) {
   *     if (req.method === 'GET')
   *       res.headers.append('Set-Cookie', `X-CSRF-Token=${token}; Path=/; SameSite=Lax`)
   *   },
   * })
   * ```
   */
  onResponse?: (req: Request, response: Response) =>
  | Response
  | null
  | undefined
  | Promise<Response | null | undefined>

  /**
   * **Page middleware.** Modelled on Laravel's named-route middleware.
   *
   * stx pages opt into middleware with frontmatter:
   *
   * ```stx
   * <script server>
   *   definePageMeta({ middleware: ['auth', 'verified'] })
   * </script>
   * ```
   *
   * Discovery scans every `.stx`/`.md`/`.html` page once at startup,
   * extracts the `middleware:` list, and runs the combined chain by priority
   * before SSR. Function handlers may return a `Response`. Class-style
   * handlers use `{ name, priority, handle(request) }` and may throw a
   * `Response` or status-carrying error, matching Stacks API middleware.
   *
   * `globalMiddleware` runs on every page request.
   * `groups` lets you alias a list of names (Laravel's middleware groups,
   * e.g. `web` / `api`).
   *
   * Two middleware names ship by default — `auth` and `guest` — wired
   * to `auth.cookieName` / `auth.redirectTo` so the most common app
   * shape (gate authed pages → /login, redirect logged-in users away
   * from /login → /) needs zero registration.
   */
  middleware?: Record<string, PageMiddleware>

  /**
   * Prepare the Request before class-style page middleware receives it.
   * Frameworks can use this to install their normal request helpers once, so
   * the same middleware instance can guard API and rendered-page routes.
   */
  prepareMiddlewareRequest?: PrepareMiddlewareRequest

  /** Names that run on every page request, before per-page middleware. */
  globalMiddleware?: string[]

  /** Aliases — `web: ['session', 'csrf']` lets pages declare `middleware: ['web']`. */
  middlewareGroups?: Record<string, string[]>

  /**
   * Convenience knobs for the bundled `auth` and `guest` middleware.
   * Set to `false` to opt out of the bundled middleware entirely.
   */
  auth?: false | {
    /** Cookie that signals "logged in". Default: `auth-token`. */
    cookieName?: string
    /** Where to send unauthenticated users hitting `auth` pages. Default: `/login`. */
    redirectTo?: string
    /** Where to send already-logged-in users hitting `guest` pages. Default: `/`. */
    home?: string
    /**
     * Extra prefixes to gate without needing `definePageMeta` — useful
     * for proxied paths or static files served by `routes`.
     */
    protectedPaths?: string[]
  }
}

export function resolveServeOpenUrl(port: number, openPath = '/'): string {
  const baseUrl = `http://localhost:${port}`

  try {
    const url = new URL(openPath || '/', `${baseUrl}/`)
    return url.origin === baseUrl ? url.toString() : `${baseUrl}/`
  }
  catch {
    return `${baseUrl}/`
  }
}

/**
 * Did rendering fail?
 *
 * processDirectives swallows a template error and returns an HTML comment as
 * the entire document. That was then served with the page's own status — 200 —
 * so a broken page looked healthy to every uptime check, CDN and browser cache
 * that saw it, and the only evidence was a comment in a blank page
 * (stacksjs/stx#1854).
 *
 * Both other stx servers already get this right: production-server.ts looks up
 * a /500 route and dev-server/serve-app.ts calls renderErrorPage(500).
 */
export function isRenderFailure(html: string): boolean {
  return html.includes('<!-- Template Processing failed:')
    || html.includes('<!-- stx rendering error -->')
}

export function isRenderableCacheCandidate(html: string): boolean {
  return !isRenderFailure(html)
}

/**
 * A rendered /500 page is usable as an error body only if it exists and did not
 * ITSELF fail to render — otherwise serving it swaps one blank failure comment
 * for another. Returns the page to serve, or null to fall through to the next
 * candidate / the marker body (#1854).
 */
export function usableErrorPage(rendered: string | null): string | null {
  return rendered && !isRenderFailure(rendered) ? rendered : null
}

// Default STX config for serving - matches @stacksjs/stx defaults
const defaultStxConfig = {
  partialsDir: 'partials',
  componentsDir: 'components',
  layoutsDir: 'layouts',
  publicDir: 'public',
  ssr: true as boolean | undefined,
  defaultTitle: 'stx App' as string | undefined,
}

/**
 * MIME types for static file serving. Used by both the legacy /assets/*
 * handler and the publicDir handler. Add new entries here once and they
 * apply everywhere.
 */
const staticContentTypes: Record<string, string> = {
  // Code
  css: 'text/css',
  js: 'application/javascript',
  mjs: 'application/javascript',
  json: 'application/json',
  /*
   * The web app manifest, which is JSON under its own type.
   *
   * `.webmanifest` is the extension the spec names and the one every icon
   * generator writes, and without an entry here it was served as
   * `application/octet-stream` - which Chrome complains about in the console
   * and Firefox refuses outright, so an installable page quietly stops being
   * one.
   */
  webmanifest: 'application/manifest+json',
  // Markup / docs
  html: 'text/html; charset=utf-8',
  txt: 'text/plain',
  xml: 'application/xml',
  pdf: 'application/pdf',
  // Images
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  // Audio / video
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  // Fonts
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
}

/**
 * Files a platform fetches by a fixed, extensionless name, and the type it
 * insists on. Apple reads apple-app-site-association for universal links and
 * shared web credentials, and treats one served as
 * `application/octet-stream` as missing: hq.training links then open Safari
 * instead of the app, with nothing in any log to say why.
 */
const wellKnownContentTypes: Record<string, string> = {
  'apple-app-site-association': 'application/json',
  'apple-developer-merchantid-domain-association': 'text/plain',
}

/** The Content-Type a static file is served with, by its name, then its extension. */
export function staticContentType(path: string): string {
  const name = path.split(/[/\\]/).pop() || ''
  if (wellKnownContentTypes[name]) return wellKnownContentTypes[name]
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() : ''
  return staticContentTypes[ext || ''] || 'application/octet-stream'
}

const bundledAssetExtensions = new Set(['ts', 'tsx', 'mts', 'cts'])

function isBundledAssetExtension(ext: string | undefined): ext is string {
  return Boolean(ext && bundledAssetExtensions.has(ext))
}

function getAssetExtension(pathname: string): string | undefined {
  return pathname.split('.').pop()?.toLowerCase()
}

function isSafeAssetPath(pathname: string): boolean {
  if (pathname.includes('\0'))
    return false

  return !pathname
    .split('/')
    .some(segment => segment === '..')
}

function assetRequestPaths(pathname: string): string[] {
  const paths = [
    pathname,
    pathname.replace(/^\/assets\//, '/resources/assets/'),
    pathname.replace(/^\/resources\/assets\//, '/assets/'),
  ]

  return [...new Set(paths)]
}

export async function bundleBrowserAsset(entrypoint: string, cacheControl = 'no-store'): Promise<Response> {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    // An absolute path is a URL on this server, not a file: an asset that
    // loads another with `import('/assets/scripts/editor.ts')`, to keep code
    // one page needs out of every page, is asking the browser to fetch it.
    // Left in, the build tried to resolve it on disk and the asset failed.
    external: ['/*'],
    format: 'esm',
    minify: true,
    packages: 'bundle',
    sourcemap: 'inline',
    target: 'browser',
  })

  if (!result.success) {
    const message = result.logs.map(log => log.message).join('\n') || 'Unable to build TypeScript asset'

    return new Response(message, {
      status: 500,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }

  return new Response(await result.outputs[0].text(), {
    headers: {
      'Content-Type': 'application/javascript',
      'Cache-Control': cacheControl,
    },
  })
}

/** Default for `imageWarmupBindBudgetMs`: well inside ts-cloud's 180s bind window. */
export const DEFAULT_IMAGE_WARMUP_BIND_BUDGET_MS = 45_000

/**
 * The bind budget from an option or config value. Anything that is not a
 * finite, non-negative number falls back to the default rather than to
 * "forever", since an unbounded wait is the failure the budget exists to stop.
 */
export function resolveImageWarmupBindBudget(value: unknown): number {
  const ms = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0
    ? ms
    : DEFAULT_IMAGE_WARMUP_BIND_BUDGET_MS
}

/**
 * Whether something already accepts connections on `port` on this machine:
 * during a zero-downtime deploy, the release this one is replacing.
 */
export async function portIsServed(port: number, timeoutMs = 500): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const socket = await Promise.race([
      Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {}, error() {} } }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('connect timed out')), timeoutMs)
      }),
    ])
    socket.end()
    return true
  }
  catch {
    return false
  }
  finally {
    clearTimeout(timer)
  }
}

/** The header every page warm-up request carries. */
export const PAGE_WARMUP_HEADER = 'x-stx-warmup'

// Declared beside StxConfig, where `pageWarmup` is also read from the
// project's stx/ui config; re-exported so this package's API is unchanged.
export type { PageWarmupOptions } from '@stacksjs/stx'

export interface ResolvedPageWarmup {
  enabled: boolean
  paths: string[]
  holdBind: 'replacing' | 'always'
  budgetMs: number
  concurrency: number
  report: boolean
}

/** Where a server answers what its page warm-up did. */
export const PAGE_WARMUP_REPORT_PATH = '/_stx/warmup'

/**
 * What the page warm-up did, as `GET /_stx/warmup` answers it.
 *
 * The warm-up used to say so only in the web process's own log, which a
 * deploy cannot read: a release with a 90 s budget and 19 configured paths
 * could not tell from CI whether they were all warm before it took traffic.
 * Only counts and paths the project configured, so it is answered publicly;
 * `pageWarmup.report: false` turns it off.
 */
export interface PageWarmupReport {
  /** Whether this process warms at all (production, `pageWarmup` on). */
  enabled: boolean
  /** Still rendering pages; the counts are the progress so far. */
  running: boolean
  /** Whether the bind waited for it: another release was serving the port, or `holdBind: 'always'`. */
  held: boolean
  warmed: number
  /** Pages that answered 5xx or failed. */
  failed: number
  /** Pages it set out to warm. */
  total: number
  seconds: number
  stoppedAtBudget: boolean
  /** `pageWarmup.paths`, and how many of them were started. */
  configured: number
  configuredReached: number
  /** Pages never started when the budget stopped it, configured paths first. */
  unreached: string[]
}

/** Default for `pageWarmup.budgetMs`: beside the image budget, inside ts-cloud's 180s bind window. */
export const DEFAULT_PAGE_WARMUP_BUDGET_MS = 60_000

/**
 * `pageWarmup` from an option or config value. Anything unusable falls back to
 * the default, and a path that is not a same-origin absolute path is dropped:
 * the warm-up only ever asks this server for its own pages.
 */
export function resolvePageWarmup(value: unknown): ResolvedPageWarmup {
  const defaults: ResolvedPageWarmup = { enabled: true, paths: [], holdBind: 'replacing', budgetMs: DEFAULT_PAGE_WARMUP_BUDGET_MS, concurrency: 4, report: true }
  if (value === false)
    return { ...defaults, enabled: false }
  if (!value || typeof value !== 'object')
    return defaults
  const raw = value as PageWarmupOptions
  const paths = Array.isArray(raw.paths)
    ? [...new Set(raw.paths.filter((p): p is string => typeof p === 'string' && p.startsWith('/') && !p.startsWith('//')))]
    : []
  const budgetMs = typeof raw.budgetMs === 'number' && Number.isFinite(raw.budgetMs) && raw.budgetMs >= 0
    ? raw.budgetMs
    : defaults.budgetMs
  const concurrency = typeof raw.concurrency === 'number' && Number.isFinite(raw.concurrency) && raw.concurrency >= 1
    ? Math.floor(raw.concurrency)
    : defaults.concurrency
  const holdBind = raw.holdBind === 'always' ? 'always' : defaults.holdBind
  return { enabled: true, paths, holdBind, budgetMs, concurrency, report: raw.report !== false }
}

/**
 * Whether `promise` settles within `ms`. It is not cancelled either way: the
 * caller decides what to do with work that is still running.
 */
export async function settleWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const settled = promise.then(() => true, () => true)
  try {
    return await Promise.race([
      settled,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(resolve, ms, false)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
  }
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
}

/**
 * Start the STX development server
 * @param options Server options with patterns and port
 */
export async function serve(options: ServeOptions): Promise<void> {
  // Load STX config via bunfig - supports stx.config.ts, .stx.config.ts, etc.
  const projectConfig = await loadConfig({
    name: 'stx',
    alias: ['ui'],
    cwd: process.cwd(),
    defaultConfig: defaultStxConfig,
    checkEnv: false,
    verbose: false,
  }) as Record<string, any>
  const stxConfig = options.router === undefined
    ? projectConfig
    : { ...projectConfig, router: options.router }

  const production = isProductionServe()

  // Resolve `root` and the template directories through stx's own single
  // resolution pass (#1851). bunfig hands back the RAW object, and this path
  // used to consume the literal strings while `loadStxConfig` inferred a root
  // and prefixed the same keys with it — so `partialsDir: 'resources/partials'`
  // meant `resources/partials` here and `resources/resources/partials` on the
  // build path. Silent at 200 OK: the include just failed and its error text
  // was rendered into the page.
  try {
    const stxMod = options.stxModule ? options.stxModule : await defaultStxModule
    if (stxMod && typeof (stxMod as any).resolveStxDirectories === 'function')
      (stxMod as any).resolveStxDirectories(stxConfig, process.cwd())
  }
  catch { /* best-effort — fall through with the raw object */ }

  // Plugin discovery is a separate concern: stx's own `loadStxConfig`
  // is the function that processes the `plugins` array and populates
  // `_pluginComponentDirs` on the loaded config. Bunfig's `loadConfig`
  // above only reads the raw object, so without this second call the
  // component resolver never gets a search-dir entry for plugin-
  // contributed tags (e.g. `<Notification>` from a stx shim around
  // `@stacksjs/components`). Merge the resulting plugin dirs onto
  // `stxConfig` so the existing config-forwarding logic picks them up.
  try {
    const stxMod = options.stxModule ? options.stxModule : await defaultStxModule
    if (stxMod && typeof (stxMod as any).loadStxConfig === 'function') {
      const pluginLoaded = await (stxMod as any).loadStxConfig() as Record<string, any>
      if (pluginLoaded?.runtimeConfig)
        stxConfig.runtimeConfig = pluginLoaded.runtimeConfig
      if (pluginLoaded?._pluginComponentDirs)
        stxConfig._pluginComponentDirs = pluginLoaded._pluginComponentDirs
      if (pluginLoaded?._pluginPageDirs)
        stxConfig._pluginPageDirs = pluginLoaded._pluginPageDirs
      // The native primitives as components of last resort (`nativePrimitives`).
      // Left behind here, a served page answered "component could not be
      // resolved" for `<FloatingActions>` or `<View>` that `renderTemplate`
      // with the loaded config resolves.
      if (pluginLoaded?._nativePrimitivesFallback)
        stxConfig._nativePrimitivesFallback = pluginLoaded._nativePrimitivesFallback
      // A plugin's setup() can mutate the loaded config — e.g. an analytics
      // plugin sets `analytics.{enabled,driver,custom}` so injectAnalytics
      // runs. bunfig's loadConfig above returns the RAW object (pre-setup), so
      // carry the plugin-mutated analytics across, else the tracker is silently
      // dropped on this serve path.
      if (pluginLoaded?.analytics)
        stxConfig.analytics = pluginLoaded.analytics
    }
    // Preload the default icon collection so <Icon name="..." /> resolves on
    // the FIRST page render. Without this preload, the IconBuiltin returns
    // `<!-- Icon: collection "lucide" not loaded -->` for the initial
    // request and only starts emitting SVGs after the async load completes —
    // which can take longer than a typical request cycle. ssg.ts does this
    // for production builds; mirror it for the dev server here.
    if (stxMod && typeof (stxMod as any).preloadIconCollection === 'function')
      await (stxMod as any).preloadIconCollection('lucide')
  }
  catch { /* best-effort — fall through with what bunfig gave us */ }

  // Options passed directly take precedence, then bunfig config, then defaults
  const componentsDir = options.componentsDir ?? stxConfig.componentsDir ?? defaultStxConfig.componentsDir
  const layoutsDir = options.layoutsDir ?? stxConfig.layoutsDir ?? defaultStxConfig.layoutsDir
  const fallbackLayoutsDir = options.fallbackLayoutsDir ?? stxConfig.fallbackLayoutsDir
  const fallbackComponentsDir = options.fallbackComponentsDir ?? stxConfig.fallbackComponentsDir
  const additionalComponentsDirs = options.additionalComponentsDirs ?? stxConfig.additionalComponentsDirs
  const partialsDir = options.partialsDir ?? stxConfig.partialsDir ?? defaultStxConfig.partialsDir
  const publicDir = options.publicDir ?? stxConfig.publicDir ?? 'public'
  const publicAssets = production && stxConfig.fingerprintAssets !== false
    ? createPublicAssetFingerprinter([
    { directory: 'assets', prefix: '/assets/' },
    { directory: 'resources/assets', prefix: '/assets/' },
    { directory: publicDir },
  ])
    : undefined
  // Compiled once: a request only walks the list.
  const domainRoutes = compileDomainRoutes(options.domains ?? (stxConfig as any).server?.domains, message => console.warn(message))
  const hasScopedDomain = domainRoutes.some(route => route.only !== undefined)
  if (domainRoutes.length)
    console.log(`[stx] domain routes: ${describeDomainRoutes(domainRoutes)}`)

  // Derive image placeholders for <StxImage>, which reads them synchronously
  // because a builtin renders in a synchronous pass. Two things have to be true
  // at once, and the obvious ordering gets one of them wrong each way:
  //
  //   - Nothing may be RENDERED before this finishes, or the page ships the
  //     flat-grey fallback. On a CDN-fronted site that is worse than it sounds:
  //     the grey copy is what gets cached, for as long as the document TTL.
  //   - The port must BIND immediately. Awaiting a cold derive here cost
  //     trifitla a failed deploy — 114 images took longer than the health
  //     window, systemd reported the unit active, and ts-cloud correctly called
  //     a service that never bound a failure.
  //
  // So: start it now, bind without it, and make the first request wait. After
  // that the promise is already settled and costs nothing. A restart is
  // milliseconds anyway — the derive is cached against mtime and size.
  //
  // The work itself starts AFTER the port is bound, further down. Not awaiting
  // it was not enough: decoding 114 images saturates the loop for long enough
  // that everything still queued behind it in this function — Css, route
  // discovery, the bind itself — simply does not run. The deploy failed the
  // same way twice on that.
  let markPlaceholdersReady: () => void = () => {}
  const placeholdersReady = new Promise<void>((resolve) => {
    markPlaceholdersReady = resolve
  })
  // Whether that pass has finished. Reads as `false` for the whole warm-up,
  // which is also what tells the render cache not to keep a page built while
  // the catalogs were still empty.
  let placeholdersAreReady = false

  // Whether to derive image placeholders and build the responsive delivery
  // catalog at all.
  //
  // On by default, and worth leaving on for anything using `<StxImage>` or
  // `@image`. A project using neither gets nothing from it and still pays for
  // it at every boot: the pass decodes every raster under `public/`, which on
  // a photo-heavy site is a minute or more of startup and hundreds of
  // megabytes of variants that are never requested. Since the server now
  // waits for this before it binds, that cost is also how long a deploy's two
  // releases overlap.
  const imageWarmupSetting = options.imageWarmup ?? (stxConfig as { imageWarmup?: boolean | 'auto' }).imageWarmup ?? 'auto'

  // How long a request is willing to wait for the warm-up before rendering
  // without it.
  //
  // Waiting at all is a quality choice, not a correctness one: both catalogs
  // degrade by design — `<StxImage>` falls back to a flat colour, and the
  // delivery lookup falls back to the original file. Blocking is worth a beat
  // on a small site, where the pass finishes in well under a second and the
  // first visitor gets the good version.
  //
  // Blocking *indefinitely* is not. The pass decodes every raster under
  // `public/`, so on a photo-heavy site it is tens of seconds, and this
  // handler is the only thing between the bound socket and an answer. Bun
  // closes a production connection after `idleTimeout` (120s) — having sent
  // nothing, which the browser reports as ERR_EMPTY_RESPONSE. So every
  // visitor who arrived during a restart got a broken page in exchange for
  // placeholders on the one that eventually loaded. Cap it.
  const imageWarmupGraceMs = Math.max(0, options.imageWarmupGraceMs ?? 1000)

  // How long a production start holds its bind for that pass. See
  // `imageWarmupBindBudgetMs` on ServeOptions: unbounded, a cold image cache
  // meant a release that never bound inside its deploy's window.
  const imageWarmupBindBudgetMs = resolveImageWarmupBindBudget(
    options.imageWarmupBindBudgetMs ?? (stxConfig as { imageWarmupBindBudgetMs?: unknown }).imageWarmupBindBudgetMs,
  )

  // See `pageWarmup` on ServeOptions.
  const pageWarmup = resolvePageWarmup(options.pageWarmup ?? (stxConfig as { pageWarmup?: unknown }).pageWarmup)
  // What the page warm-up is doing or did; see PageWarmupReport.
  const warmupState = { running: false, held: false, warmed: 0, failed: 0, stoppedAtBudget: false, startedAt: 0, finishedAt: 0, routes: [] as string[], next: 0 }
  const pageWarmupReport = (): PageWarmupReport => {
    const configured = pageWarmup.paths
    const started = new Set(warmupState.routes.slice(0, warmupState.next))
    const end = warmupState.running ? performance.now() : warmupState.finishedAt
    return {
      enabled: production && pageWarmup.enabled,
      running: warmupState.running,
      held: warmupState.held,
      warmed: warmupState.warmed,
      failed: warmupState.failed,
      total: warmupState.routes.length,
      seconds: warmupState.startedAt ? Math.round(Math.max(0, end - warmupState.startedAt)) / 1000 : 0,
      stoppedAtBudget: warmupState.stoppedAtBudget,
      configured: configured.length,
      configuredReached: configured.filter(routePath => started.has(routePath)).length,
      // Routes run in order, '/' and the configured paths first, so what was
      // never started is already configured-first.
      unreached: warmupState.stoppedAtBudget ? warmupState.routes.slice(warmupState.next) : [],
    }
  }

  /** Resolve once the warm-up finishes, or once the grace runs out. */
  function awaitImageWarmup(): Promise<void> | undefined {
    // Steady state, which is almost every request: nothing to await, and no
    // microtask hop to get there.
    if (placeholdersAreReady || imageWarmupGraceMs === 0)
      return undefined
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, imageWarmupGraceMs)
      // Do not hold the process open for a grace timer nobody is waiting on.
      timer.unref?.()
      void placeholdersReady.then(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  // The stx module to use for processDirectives / extractVariables / etc.
  // When the caller passed an explicit override, prefer it — it's how a
  // framework with a vendored copy (pantry, etc.) makes sure we use *its*
  // stx instead of whatever the bare-specifier resolver finds first.
  const stxModule = options.stxModule
    ? Promise.resolve(options.stxModule)
    : defaultStxModule
  const fragmentStore = stxConfig.serveDeferredFragments
    ? (await stxModule).createRequestFragmentStore(CSRF_COOKIE)
    : undefined
  const serveCssGroups = production && stxConfig.serveCssGroups
    ? await (await stxModule).loadServeCssGroups(nodePath.resolve(stxConfig.serveCssGroups))
    : undefined
  const serveCssGroupNames = serveCssGroups && new Set(serveCssGroups.keys())
  const builtCssHashes = serveCssGroups && (await stxModule).serveCssGroupHashes(serveCssGroups)
  // Outside the state directory when the deploy says so. A release directory
  // is new on every deploy, and with the variants inside it every release
  // re-encoded every image before it could bind. Variants are named by content
  // hash, so one directory shared by every release is safe and starts warm.
  const imageCacheDir = process.env.STX_IMAGE_CACHE_DIR?.trim()
  const imageDeliveryOutputDir = imageCacheDir
    ? nodePath.resolve(imageCacheDir, 'image-delivery')
    : stateDir(process.cwd(), 'image-delivery')
  const imagePlaceholderCachePath = imageCacheDir
    ? nodePath.resolve(imageCacheDir, 'image-placeholders.json')
    : stateDir(process.cwd(), 'image-placeholders.json')
  const imageDeliveryRoot = nodePath.join(imageDeliveryOutputDir, '_stx', 'images')

  // Synchronously-reachable handle to the resolved stx module, so the file
  // watcher can clear stx's framework-level dev caches without awaiting.
  // Stays null until the module resolves at startup (well before the first
  // edit), and every use is optional-chained — so the worst case is a no-op,
  // never a regression (stacksjs/stx#1745 item C).
  /**
   * Narrow shape of the stx module, for the caches a file change invalidates.
   *
   * All three are optional-chained at the call site: an older stx resolves to a
   * module without them and a dev server should degrade to "restart to see that
   * change", not crash. The type listed only `clearDevCaches`, so the two added
   * for #1877 were type errors at every call.
   */
  interface DevCacheModule {
    clearDevCaches?: () => void
    clearStoreCache?: () => void
    clearComposableCache?: () => void
  }

  let resolvedStxModule: DevCacheModule | null = null
  void Promise.resolve(stxModule).then((m) => { resolvedStxModule = m as DevCacheModule }).catch(() => {})

  const { patterns, port = 3456 } = options

  if (patterns.length === 0) {
    console.error('Usage: serve <files...> [--port 3000]')
    console.error('\nExamples:')
    console.error('  serve pages/*.stx')
    console.error('  serve pages/*.md')
    console.error('  serve pages/*.html')
    console.error('  serve pages/ --port 3000')
    console.error('  serve index.stx about.md page.html')
    console.error('\nAfter installing: bun add bun-plugin-stx')
    throw new Error('No file patterns provided')
  }

  let sourceFiles: string[] | null = null
  const isExcludedPage = pageExcluder(options.exclude)
  /** Route paths derived from discovered `.stx` views — used to rewrite `<a href>` for non-default locales. */
  let discoveredPagePaths: Set<string> | null = null
  let discoveredDynamicRouteMatchers: RegExp[] = []
  let assetsInitialized = false

  // Rendered-HTML cache. Declared here (rather than inside the route handler)
  // so the file watcher above it can clear the cache on every source change —
  // the signature-mtime check is still authoritative on a hit, but clearing
  // up front means a missed dependency in the previous render can never
  // produce a stale response.
  interface HtmlCacheEntry {
    html: string
    signature: Map<string, number>
    /**
     * The status the render settled on, so a cached hit answers what the
     * uncached render did. A page that calls `setResponseStatus` decides its
     * status inside a server script the cache fast path skips, so without
     * this a "not found" page would be served as 200 the moment it was
     * rendered twice - the kind of bug that only appears under load.
     */
    status: number
    /**
     * And the headers it settled on, for exactly the same reason.
     *
     * The status was cached without them, which is the half-fix that hurts
     * most under load: a redirect rendered once would be replayed with its 301
     * and no `Location`, so the first visitor was sent somewhere and every
     * visitor after them got a broken response.
     */
    headers?: Record<string, string>
  }
  const htmlCache = boundedCache<HtmlCacheEntry>(options.renderCacheLimit ?? 512, {
    maxBytes: options.renderCacheMaxBytes ?? 32 * 1024 * 1024,
    sizeOf: entry => (entry.html?.length ?? 0) * 2,
  })
  // Only active source-shell renders live here, keyed by source file rather
  // than URL. Concurrent misses must share a completed render, not race to
  // replace the cache with independently evaluated server scripts.
  const pendingShellRenders = new Map<string, Promise<void>>()
  // Dynamic routes whose last render read their params, with the signature of
  // the sources it read them in. Such a page renders per address, so it is
  // not queued behind another address's render for a shell it will not keep.
  const paramReaders = new Map<string, Map<string, number>>()
  const renderAdmission = createRenderAdmission(options)
  // Opt-in because generic server scripts may read external state that no
  // filesystem watcher can observe. For applications whose static views are
  // source-derived, the signature and watcher invalidation below provide a
  // fast path without weakening HMR.
  const ENABLE_HTML_CACHE = options.renderCache === true
  const RENDER_CACHE_VARY = options.renderCacheVary ?? 'request'
  // The same entries, kept for the next process; see `renderCachePersist`.
  const renderCacheStore = ENABLE_HTML_CACHE && RENDER_CACHE_VARY === 'source' && options.renderCachePersist === true
    ? createRenderCacheStore({ dir: stateDir(process.cwd(), 'render-cache'), inputs: () => renderInputs(), buildId: getBuildId })
    : null

  /** A render's ticket for the store, taken before it reads anything. */
  async function renderTicket(reqCtx?: ServeRequestContext): Promise<RenderTicket | undefined> {
    if (!renderCacheStore || (reqCtx && reqCtx.method !== 'GET' && reqCtx.method !== 'HEAD'))
      return undefined
    return renderCacheStore.begin().catch(() => undefined)
  }

  const renderCssAssets = new WeakMap<HtmlCacheEntry, string[]>()

  /** Memory first, then what a previous process kept. */
  async function readRenderCache(key: string): Promise<HtmlCacheEntry | undefined> {
    const hit = htmlCache.read(key)
    const entry = hit ?? await renderCacheStore?.read(key).catch(() => undefined)
    if (!entry) return undefined
    // Old cache entries predate durable CSS, and assets can also be cleared
    // separately. Re-render such an entry instead of returning an unstyled
    // page. Valid persisted stylesheets keep the normal warm-cache path.
    let hashes = renderCssAssets.get(entry)
    if (!hashes) {
      hashes = []
      for (const link of entry.html.matchAll(/<link\b[^>]*\bdata-css=(?:"generated"|'generated')[^>]*>/gi)) {
        const hash = /\bhref=["']\/_stx\/css\.([a-f0-9]{16})\.css["']/i.exec(link[0])?.[1]
        if (hash) hashes.push(hash)
      }
      renderCssAssets.set(entry, hashes)
    }
    if (hashes.length) {
      const stx = await stxModule
      for (const hash of hashes) if (stx.getCssServeAsset(hash) === undefined) return undefined
    }
    return hit ?? htmlCache.remember(key, entry)
  }

  function rememberRender(key: string, entry: HtmlCacheEntry, ticket: RenderTicket | undefined): void {
    htmlCache.remember(key, entry)
    if (renderCacheStore && ticket)
      void renderCacheStore.write(key, entry, ticket).catch(() => {})
  }
  /*
   * Css-generated CSS, keyed by the page's sorted class set. Lives here
   * for the same reason as `htmlCache`: so the watcher can wipe it on a source
   * edit and pick up a new utility's CSS on the next render.
   *
   * **Bounded**, and that is not a precaution. The key is the *content's*
   * class set, not the template's: a page carrying `search-state-open` and one
   * carrying `search-state-closed` are two entries, as are two repository
   * pages whose pills differ. A public site being walked by a crawler
   * therefore produces effectively unlimited distinct keys, each holding a
   * full stylesheet - and this map only ever grew. On one deployed instance
   * the server climbed from 230MB to 2.1GB in about an hour of ordinary
   * traffic, at which point the kernel's memory ceiling throttled it into
   * answering nothing at all while still reporting itself healthy.
   */
  const cssCssCache = boundedCache<string>(options.cssCacheLimit ?? 512)

  // ── HMR: live-reload via Server-Sent Events. ────────────────────────
  //
  // We hold an open `text/event-stream` per connected browser and push a
  // `{type:'reload'}` message every time the watcher sees a source change.
  // The injected client script reloads the page. No bundler integration,
  // no module graph — full page reload is enough for the stx model where
  // every request re-runs the template pipeline anyway. Belt-and-suspenders
  // with the htmlCache signature check: even if a dependency slipped past
  // the dep-tracker, the cache also gets cleared on every watch event.
  type HmrEvent
   = | { type: 'reload', file?: string }
  | { type: 'css', file?: string }
  // Re-render the current route and swap the SPA container, keeping every
  // client signal on the page alive. A page-template edit does not need the
  // document thrown away (#1877 ask 5).
  | { type: 'fragment', file?: string }
  // Re-execute the store bundle and redefine stores in place, keeping their
  // state — the Pinia acceptHMRUpdate contract (#1877 ask 4).
  | { type: 'store', file?: string }
  // A client script would not bundle. The page still rendered — the bundler
  // ships the unbundled source so the dev server stays usable — but its
  // bindings quietly do nothing, which used to be visible only as a
  // console.warn scrolling past. An empty `errors` clears the overlay,
  // which is how a fixed build takes it down (#1884 ask 2).
  | { type: 'build-error', errors: BuildErrorPayload[] }
  const hmrClients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const hmrEncoder = new TextEncoder()
  // Counts the changes this server has pushed. A page is rendered with the
  // version it was built at, every event carries the version it moves the
  // page to, and the stream's opening line says where the server is now — so
  // a client that reconnects after being away (back/forward cache, a dropped
  // stream, a restarted server that starts again at 0) can tell it missed
  // something and reload instead of staying stale. Build errors do not count:
  // the overlay is replayed on connect anyway.
  let hmrVersion = 0
  function broadcastHmr(event: HmrEvent): void {
    if (event.type !== 'build-error')
      hmrVersion++
    const payload = hmrEncoder.encode(`data: ${JSON.stringify({ ...event, version: hmrVersion })}\n\n`)
    for (const c of hmrClients) {
      try { c.enqueue(payload) }
      catch { hmrClients.delete(c) }
    }
  }
  // Client-side HMR. Single-init via `__stxHmr` so a SPA fragment swap that
  // executes this script again doesn't open a second EventSource. For
  // `type:'reload'` events we just reload. For `type:'css'` we walk
  // `<link rel=stylesheet>` and rewrite the `?v=` query string so the
  // browser re-fetches without dropping JS state. EventSource auto-reconnects
  // for transient failures; the `onerror` guard also reloads if the server
  // restarted entirely (readyState transitions to CLOSED).
  //
  // The stream is closed on `pagehide` and reopened on a `pageshow` that
  // restores the page. Chrome keeps pages you navigate away from alive in the
  // back/forward cache WITH their EventSource connected, and HTTP/1.1 gives a
  // host six sockets: after a handful of page loads in one tab every request
  // the live page makes — its API calls, its images — queued behind streams
  // held by pages nobody was looking at, and the page hung on its spinner.
  // Reopening compares versions (see `hmrVersion`), so a page restored after
  // an edit reloads rather than showing what it was cached with.
  // The build-error overlay (#1884 ask 2). Kept out of the one-liner below
  // because it is the only part anyone will need to read.
  //
  // This is a TEMPLATE LITERAL: no backticks anywhere, including in comments,
  // and `${` would interpolate at generation time. Same discipline as the
  // signals runtime (CLAUDE.md item 41).
  //
  // That is also why the string concatenation below is NOT converted to
  // template literals. `general/prefer-template` warns on two lines in here and
  // both warnings have to stay: satisfying the rule means typing a backtick,
  // which terminates this literal and breaks the build. Anyone running
  // `pickier --fix` over this file should confirm those two lines are unchanged.
  const HMR_OVERLAY_JS = `
function __stxEsc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}
function __stxOverlay(errs){
  var id='__stx_build_error';
  var el=document.getElementById(id);
  if(!errs||!errs.length){if(el&&el.parentNode)el.parentNode.removeChild(el);return}
  if(!el){el=document.createElement('div');el.id=id;document.body.appendChild(el)}
  el.setAttribute('style','position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483647;background:rgba(12,12,14,.98);color:#e8e8ea;font:13px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;padding:40px 32px;overflow:auto');
  var w=0,i,j;
  for(i=0;i<errs.length;i++){var fr=errs[i].frame||[];for(j=0;j<fr.length;j++){var ln=String(fr[j].number).length;if(ln>w)w=ln}}
  var h='<div style="max-width:1040px;margin:0 auto">';
  h+='<div style="color:#ff6b6b;font-size:15px;font-weight:600;margin-bottom:6px">Client script failed to bundle</div>';
  h+='<div style="color:#8b8b95;margin-bottom:28px">The page rendered, but this script shipped unbundled &mdash; its imports did not resolve, so its bindings do nothing.</div>';
  for(i=0;i<errs.length;i++){
    var e=errs[i];
    var where=__stxEsc(e.file||'')+(e.line?':'+e.line+(e.column?':'+e.column:''):'');
    h+='<div style="margin-bottom:30px">';
    h+='<div style="color:#ff6b6b;margin-bottom:10px">&#10006; <span style="color:#f2f2f4">'+where+'</span>&nbsp;&nbsp;'+__stxEsc(e.message)+'</div>';
    var frame=e.frame||[];
    if(frame.length){
      h+='<pre style="margin:0;padding:14px 16px;background:#18181c;border-radius:6px;overflow-x:auto">';
      for(j=0;j<frame.length;j++){
        var f=frame[j];
        var n=String(f.number);while(n.length<w)n=' '+n;
        var style=f.isError?'color:#ffd7d7;background:#3b1e1e;display:block':'color:#8b8b95;display:block';
        h+='<span style="'+style+'">'+(f.isError?'&gt; ':'&nbsp;&nbsp;')+n+' | '+__stxEsc(f.text)+'</span>';
      }
      h+='</pre>';
    }
    h+='</div>';
  }
  h+='<div style="color:#6b6b75">This clears itself when the bundle succeeds.</div></div>';
  el.innerHTML=h;
}
`

  // A dropped stream (the dev server restarting) reconnects with backoff and
  // reloads once the server answers again. Reloading on the drop itself, as
  // it used to 400ms later, asked a server that was still down: the browser
  // showed its error page, or an offline worker stood in with some other
  // kept screen at this URL.
  const HMR_CLIENT_SCRIPT = `<script data-stx-hmr>(()=>{if(window.__stxHmr)return;window.__stxHmr=1;${HMR_OVERLAY_JS}function bust(){var ls=document.querySelectorAll('link[rel="stylesheet"]');for(var i=0;i<ls.length;i++){var l=ls[i];var u=new URL(l.href,location.href);u.searchParams.set('v',Date.now().toString(36));l.href=u.toString()}}var version=__STX_HMR_VERSION__,es=null,lost=false,retry=250;function swapFragment(){var r=window.stxRouter;if(r&&typeof r.refresh==='function'){try{return r.refresh().then(function(ok){if(!ok)location.reload()},function(){location.reload()})}catch(_){location.reload()}}else{location.reload()}}function reloadStores(){var s=window.stx;if(!s||typeof s.__hmrReplaceStores!=='function'){location.reload();return}fetch('/_stx/stores.js',{cache:'no-store'}).then(function(r){return r.ok?r.text():null}).then(function(code){if(code===null){location.reload();return}s.__hmrReplaceStores(code)}).catch(function(){location.reload()})}function connect(){var source=new EventSource('/_stx/hmr');es=source;source.onmessage=function(e){try{var m=JSON.parse(e.data);if(m.type==='connected'){retry=250;if(lost||typeof m.version==='number'&&m.version!==version)location.reload();return}if(typeof m.version==='number')version=m.version;if(m.type==='reload')location.reload();else if(m.type==='css')bust();else if(m.type==='fragment')swapFragment();else if(m.type==='store')reloadStores();else if(m.type==='build-error')__stxOverlay(m.errors)}catch(_){}};source.onerror=function(){if(es!==source)return;lost=true;if(source.readyState===2){source.close();setTimeout(function(){if(es===source)connect()},retry);retry=Math.min(retry*2,4000)}}}connect();addEventListener('pagehide',function(){if(es){es.close();es=null}});addEventListener('pageshow',function(e){if(e.persisted&&!es)connect()})})()</script>`
  // Append the HMR client just before </body>. Uses `lastIndexOf` per
  // CLAUDE.md item 24 — the first `</body>` in the document can live inside
  // a `<script>` string (e.g. the router/runtime bundle) and `replace` would
  // inject into the middle of that script.
  function injectHmrClient(html: string): string {
    if (!html || production) return html
    // Whatever the render just recorded is what the overlay should show. Fired
    // and forgotten: the response must not wait on reading source files.
    void refreshBuildErrors()
    // The version this document was rendered at, so the client can tell on
    // connect whether a change landed before its stream opened.
    const client = HMR_CLIENT_SCRIPT.replace('__STX_HMR_VERSION__', String(hmrVersion))
    const closeBody = bodyCloseIndex(html)
    if (closeBody === -1) {
      // No `</body>` (fragment / non-document response). Append.
      return html + client
    }
    return html.slice(0, closeBody) + client + html.slice(closeBody)
  }

  /**
   * What the overlay is currently showing.
   *
   * Held so a browser that connects AFTER the failing render still sees it — on
   * a full page load the response is sent before the new EventSource exists, so
   * broadcasting alone would reach only the previous page's connection.
   */
  let currentBuildErrors: BuildErrorPayload[] = []

  /**
   * Drain the bundler's failure registry and push the result to every client.
   *
   * The registry is replaced rather than merged, so a render that bundles
   * cleanly takes the overlay down. That means loading a different page also
   * clears it — self-correcting, since returning to the broken page records the
   * failure again (the dev server does not cache processed templates).
   */
  async function refreshBuildErrors(): Promise<void> {
    const failures = getBundleFailures()
    clearBundleFailures()

    const errors: BuildErrorPayload[] = []
    for (const failure of failures) {
      const details = failure.details?.length
        ? failure.details
        : [{ file: failure.filePath, message: failure.message }]

      for (const detail of details) {
        let frame: BuildErrorPayload['frame'] = []
        // Bun's line counts lines in the bundler's temp entry, not in the .stx
        // file — see locateFailureLine. Corroborate it against the real source
        // or report no line at all; a confident wrong line is worse than none.
        let line: number | undefined
        if (detail.file) {
          try {
            const source = await Bun.file(detail.file).text()
            line = locateFailureLine(source, detail.lineText)
            if (line)
              frame = buildCodeFrame(source, line)
          }
          catch {
            // Unreadable or generated path — the message alone still helps.
          }
        }
        errors.push({
          file: detail.file,
          line,
          // The column is only meaningful next to a line we trust.
          column: line ? detail.column : undefined,
          message: detail.message,
          frame,
        })
      }
    }

    // Only talk when something changed, so a quiet dev server stays quiet.
    if (JSON.stringify(errors) === JSON.stringify(currentBuildErrors))
      return
    currentBuildErrors = errors
    broadcastHmr({ type: 'build-error', errors })
  }

  // Watch pattern directories so adding/removing a view file (e.g. a brand
  // new `resources/views/<feature>/index.stx`) invalidates the discovered-
  // files cache without a server restart. Without this, the file glob
  // is cached at startup and new pages 404 until the user kills the dev
  // server. We also clear rendered HTML so any cached response for a now-
  // missing file is dropped, AND fire an HMR reload event so any open
  // browser session refreshes without the user lifting a finger.
  const watchersStarted = new Map<string, ReturnType<typeof fsWatch>>()
  const clearRenderCaches = () => {
    htmlCache.clear()
    paramReaders.clear()
    fragmentStore?.clear()
    renderCacheStore?.invalidate()
    cssCssCache.clear()
    resolvedStxModule?.clearDevCaches?.()
    resolvedStxModule?.clearStoreCache?.()
    resolvedStxModule?.clearComposableCache?.()
  }
  const startWatcher = (dir: string) => {
    if (production) return
    if (watchersStarted.has(dir)) return
    try {
      const watcher = fsWatch(dir, { recursive: true }, (event, filename) => {
        if (!filename) return
        const f = String(filename)
        // Source files that affect rendered HTML.
        const isStxLike = f.endsWith('.stx') || f.endsWith('.md') || f.endsWith('.html')
        const isCode = f.endsWith('.js') || f.endsWith('.ts') || f.endsWith('.tsx')
          || f.endsWith('.mts') || f.endsWith('.cts')
        const isData = f.endsWith('.json')
        // Asset files served straight to the browser. They don't change
        // server-rendered HTML unless imported by a template, but we still
        // need to fire HMR so the browser drops its cached copy and re-fetches.
        const isCss = f.endsWith('.css')
        const isAsset = isCss
          || isCode
          || f.endsWith('.jpg') || f.endsWith('.jpeg') || f.endsWith('.png')
          || f.endsWith('.gif') || f.endsWith('.svg') || f.endsWith('.webp') || f.endsWith('.avif')
          || f.endsWith('.woff') || f.endsWith('.woff2') || f.endsWith('.ttf') || f.endsWith('.otf')
        // A directory rename/removal need not emit events for its children.
        // Ignoring extensionless events retained paths to deleted pages (#2131).
        const topologyChanged = event === 'rename'
        if (!isStxLike && !isAsset && !isData && !topologyChanged) return

        if (isStxLike || isCode || isData || topologyChanged) {
          if (isStxLike || topologyChanged)
            sourceFiles = null
          // Wipe the rendered-HTML cache and Css CSS cache too. The
          // signature check should catch most edits, but it relies on every
          // dependency being tracked correctly during the previous render —
          // a single missed dep is enough for a page to render stale. Clearing
          // on watch is the simple, correct fallback for dev.
          // Also wipe stx's framework-level caches (fileContentCache, signals
          // runtime, router script). The app-render caches above are cleared
          // on every edit, but the framework caches previously survived until
          // a full process restart — so a stale `@include`d partial whose
          // transitive dependency slipped past the mtime tracker (the #1926
          // failure class) could outlive an edit. Optional-chained: a missing
          // module/method is a no-op (stacksjs/stx#1745 item C).
          // The store and composable bundles are memoised separately from the
          // template caches, and nothing outside tests ever invalidated them —
          // so every store edit needed a server restart (#1877). Optional-chained
          // for the same reason as above: an older stx module is a no-op.
          clearRenderCaches()
          // The layout union is only useful if it tracks the directory, so
          // regenerate when a layout is added or renamed (#1879).
          if (layoutsDir && f.endsWith('.stx') && nodePath.resolve(f).startsWith(nodePath.resolve(layoutsDir)))
            void writeLayoutTypes()
        }
        // Pick the narrowest update that can carry the change.
        //
        // CSS re-fingerprints <link> hrefs. A store edit re-executes just the
        // store bundle (#1877 ask 4). A page/component template re-renders the
        // route and swaps the SPA container, which keeps every client signal on
        // the page alive — a one-character edit used to reload the document and
        // reset date-range, filter and drill-down state (#1877 ask 5).
        //
        // Layout edits still reload: the swap replaces the container's contents,
        // so chrome rendered OUTSIDE it would keep the old markup and the page
        // would look updated while being half-stale.
        // `filename` from fs.watch is relative to the WATCHED directory, not to
        // cwd — resolving it against cwd silently classified every store edit
        // as a generic reload.
        const resolved = nodePath.resolve(dir, f)
        const isStore = resolved.startsWith(nodePath.resolve(storesDir))
          || composableDirs.some(d => resolved.startsWith(nodePath.resolve(d)))
        const isLayout = !!layoutsDir && resolved.startsWith(nodePath.resolve(layoutsDir))

        if (isCss && !isStxLike)
          broadcastHmr({ type: 'css', file: f })
        else if (isStore)
          broadcastHmr({ type: 'store', file: f })
        else if (isStxLike && !isLayout)
          broadcastHmr({ type: 'fragment', file: f })
        else
          broadcastHmr({ type: 'reload', file: f })
      })
      watcher.on('error', () => { /* ignore — best-effort */ })
      watchersStarted.set(dir, watcher)
    }
    catch { /* directory missing or unwatchable — ignore */ }
  }

  // A recursive watcher follows the original directory, not a replacement at
  // the same path. Watch only the root's entry in its parent (non-recursively)
  // so deleting, moving or recreating an entire page root invalidates discovery
  // and reattaches its watcher. Unrelated sibling edits are ignored.
  const pageRootWatchersStarted = new Set<string>()
  const watchPageRoot = (dir: string) => {
    if (production || pageRootWatchersStarted.has(dir)) return
    const absolute = nodePath.resolve(dir)
    const parent = nodePath.dirname(absolute)
    if (parent === absolute) return
    try {
      const watcher = fsWatch(parent, { recursive: false }, (event, filename) => {
        if (event !== 'rename' || String(filename) !== nodePath.basename(absolute)) return
        watchersStarted.get(dir)?.close()
        watchersStarted.delete(dir)
        startWatcher(dir)
        sourceFiles = null
        clearRenderCaches()
        broadcastHmr({ type: 'reload', file: dir })
      })
      watcher.on('error', () => { /* ignore — best-effort */ })
      pageRootWatchersStarted.add(dir)
    }
    catch { /* parent missing or unwatchable — ignore */ }
  }

  // Eagerly watch the auxiliary source roots. The pattern dirs are watched
  // lazily inside `discoverFiles()` — but edits in these auxiliary dirs are
  // exactly what users complain about when "HMR doesn't work": you change a
  // class inside a component or edit a CSS file under `resources/assets/`,
  // hit reload, and the page still shows the old markup. Wiring the
  // watchers up front (best-effort — silently skipped if the dir doesn't
  // exist) closes that gap.
  //
  // `resources/assets` is the Stacks/Laravel-style asset root the
  // smart-asset handler below reads from when a request hits `/assets/*`
  // or `/resources/assets/*`. The dir itself isn't a config option (the
  // asset paths are URL-shaped, resolved at request time), so we watch
  // the conventional location directly. We deliberately do NOT also
  // watch `resources/` — `componentsDir`/`layoutsDir`/`partialsDir`
  // already cover the .stx subdirs under it, and overlapping recursive
  // watchers fire duplicate events for every nested edit.
  //
  // `storesDir` and `composablesDir` were absent from this list, so a store or
  // composable edit fired no event at all — combined with a memo nothing
  // invalidated, that made a server restart the only way to see the change
  // (#1877). Both are resolved under `root`, the way their loaders resolve
  // them, and the conventional `functions/` alias for composables is watched
  // too since the loader probes for it.
  // Type the layout names, so `definePageMeta({ layout })` rejects one with no
  // layout behind it (#1879). Regenerated on every start and whenever a layout
  // is added or removed — the union is only useful if it tracks the directory.
  const writeLayoutTypes = async (): Promise<void> => {
    try {
      // `resolvedStxModule` is populated asynchronously, so reading it here
      // would usually find null — await the module instead.
      const stxMod = (options.stxModule ? options.stxModule : await defaultStxModule) as any
      stxMod?.generateLayoutTypes?.(layoutsDir, stxMod?.stateDir?.(process.cwd()))
    }
    catch { /* best-effort — a declaration file is a convenience */ }
  }
  await writeLayoutTypes()

  const storesDir = nodePath.resolve(stxConfig.root || '.', stxConfig.storesDir || 'stores')
  const composableDirs = stxConfig.composablesDir
    ? [nodePath.resolve(stxConfig.root || '.', stxConfig.composablesDir)]
    : ['composables', 'functions'].map(d => nodePath.resolve(stxConfig.root || '.', d))

  const watchedRoots = [
    componentsDir,
    ...(additionalComponentsDirs ?? []),
    layoutsDir,
    partialsDir,
    publicDir,
    'resources/assets',
    storesDir,
    ...composableDirs,
    ...(options.watchDirs ?? []),
  ].filter((dir): dir is string => !!dir)
  for (const dir of watchedRoots)
    startWatcher(dir)

  /**
   * What a kept render must still match: the watched roots and the page
   * roots, which the in-memory cache relies on the watcher for, and what is
   * fixed for the life of a process. See `renderCachePersist`.
   */
  async function renderInputs(): Promise<RenderInputs> {
    const cwd = process.cwd()
    const configFiles = ['stx', 'css', 'crosswind'].flatMap(name => [
      `${name}.config.ts`,
      `${name}.config.js`,
      `${name}.config.json`,
      `.config/${name}.ts`,
      `.config/${name}.js`,
      `config/${name}.ts`,
      `config/${name}.js`,
      `config/${name}.json`,
    ])
    let stxEntry: string | undefined
    try {
      stxEntry = Bun.resolveSync('@stacksjs/stx', import.meta.dir)
    }
    catch { /* resolved elsewhere; its version still shows in the lockfile */ }
    let cssConfig: string | undefined
    try {
      const stx = await stxModule as { getCssConfigFingerprint?: (appDir?: string) => Promise<string> }
      if (typeof stx?.getCssConfigFingerprint === 'function')
        cssConfig = await stx.getCssConfigFingerprint(cwd)
    }
    catch { /* best-effort; config file mtimes still invalidate direct edits */ }
    return {
      roots: [...watchedRoots, ...patterns.filter(pattern => !pattern.includes('*'))],
      files: [
        ...['package.json', 'bun.lock', 'bun.lockb', 'pantry.lock', '.env', '.env.local', '.env.development', '.env.production', ...configFiles]
          .map(file => nodePath.join(cwd, file)),
        import.meta.path,
        ...(stxEntry ? [stxEntry] : []),
      ],
      extra: {
        bun: Bun.version,
        production,
        ...(cssConfig !== undefined ? { cssConfig } : {}),
        options: {
          patterns,
          root: cwd,
          componentsDir,
          additionalComponentsDirs,
          layoutsDir,
          fallbackLayoutsDir: options.fallbackLayoutsDir,
          fallbackComponentsDir: options.fallbackComponentsDir,
          partialsDir,
          publicDir,
          watchDirs: options.watchDirs,
          domains: options.domains,
        },
      },
    }
  }

  // ── Page middleware registry ─────────────────────────────────────────
  //
  // Mirrors Laravel's named middleware + middleware-group pattern. Each
  // page declares which named middleware it needs via `definePageMeta`.
  // Discovery extracts the list once and stores it per route, so the
  // request hot path is just an O(1) lookup + a quick chain run.

  /** Static `/host/dashboard` → ['auth'], etc. */
  const pageMiddlewareByPath = new Map<string, string[]>()
  /** Dynamic `/book/[id]` → { regex, paramNames, middleware }. */
  const pageMiddlewarePatterns: { re: RegExp, names: string[], middleware: string[] }[] = []

  function compileRoutePattern(urlPath: string): { re: RegExp, names: string[] } {
    const names: string[] = []
    const re = urlPath.split('/').map((seg, index, all) => {
      if (!seg) return ''
      const catchAll = seg.match(/^\[\.\.\.(.+)\]$/)
      if (catchAll) {
        names.push(catchAll[1])
        return '(.+)'
      }
      const param = seg.match(/^\[(.+)\]$/)
      if (param) {
        names.push(param[1])
        // Same rule as the page itself: a final `[param]` is not a file.
        return index === all.length - 1 ? `${FILE_SEGMENT_GUARD}([^/]+)` : '([^/]+)'
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }).join('/')
    return { re: new RegExp(`^${re}/?$`), names }
  }

  function urlPathFromFile(file: string): string {
    let rel = file
    for (const pattern of patterns) {
      const base = pattern.replace(/\/$/, '')
      if (rel.startsWith(`${base}/`)) {
        rel = rel.slice(base.length + 1)
        break
      }
    }
    rel = rel.replace(/\.(stx|md|html)$/, '')
    if (rel === 'index' || rel.endsWith('/index')) rel = rel.replace(/\/?index$/, '')
    return rel.startsWith('/') ? rel : `/${rel}`
  }

  /**
   * Scan a page source for `definePageMeta({ middleware: [...] })` and
   * return the named middleware (empty when it declares none). Cheap regex
   * parse — runs once at startup, not on every request.
   */
  async function detectPageMiddleware(file: string): Promise<string[]> {
    try {

      const src = await nodeFs.readFile(file, 'utf-8')
      const meta = src.match(/definePageMeta\s*\(\s*\{[\s\S]*?\}\s*\)/)
      if (!meta) return []
      const mw = meta[0].match(/middleware\s*:\s*(\[[^\]]*\]|['"][^'"]+['"])/)
      if (!mw) return []
      return mw[1].startsWith('[')
        ? Array.from(mw[1].matchAll(/['"]([^'"]+)['"]/g)).map(m => m[1])
        : [mw[1].replace(/['"]/g, '')]
    }
    catch { return [] /* unreadable file — no middleware */ }
  }

  /**
   * Index each route's middleware from the page that actually serves it.
   *
   * Every page is recorded, including one that declares nothing, and the
   * first page root to hold a route owns it: an app page overriding a
   * framework default carries its own middleware, not the default's.
   * Recording only the pages that declared some, from reads that finished in
   * whatever order, let a default's `middleware: ['auth']` land on the app
   * page replacing it - or an app's own `auth` be overwritten by a default's
   * `guest` - depending on which file was read last. Dynamic routes are
   * indexed in the order `getRoute` tries them.
   */
  async function indexPageMiddleware(files: string[]): Promise<void> {
    pageMiddlewareByPath.clear()
    pageMiddlewarePatterns.length = 0
    const detected = await Promise.all(files.map(f => detectPageMiddleware(f)))
    const middlewareOf = new Map(files.map((f, i) => [f, detected[i]]))
    const dynamic: string[] = []
    for (const file of files) {
      const urlPath = urlPathFromFile(file)
      if (urlPath.includes('['))
        dynamic.push(file)
      else if (!pageMiddlewareByPath.has(urlPath))
        pageMiddlewareByPath.set(urlPath, middlewareOf.get(file) ?? [])
    }
    for (const file of orderDynamicRouteFiles(dynamic, patterns)) {
      const { re, names } = compileRoutePattern(urlPathFromFile(file))
      pageMiddlewarePatterns.push({ re, names, middleware: middlewareOf.get(file) ?? [] })
    }
  }

  function resolveRouteMiddleware(path: string): { names: string[], params: Record<string, string> } {
    const exact = pageMiddlewareByPath.get(path)
    if (exact) return { names: exact, params: {} }
    const trimmed = path.replace(/\/$/, '')
    if (trimmed !== path) {
      const exactTrim = pageMiddlewareByPath.get(trimmed)
      if (exactTrim) return { names: exactTrim, params: {} }
    }
    for (const entry of pageMiddlewarePatterns) {
      const m = entry.re.exec(path)
      if (m) {
        const params: Record<string, string> = {}
        for (let i = 0; i < entry.names.length; i++) {
          const raw = m[i + 1] ?? ''
          try { params[entry.names[i]] = raw.includes('%') ? decodeURIComponent(raw) : raw }
          catch { params[entry.names[i]] = raw }
        }
        return { names: entry.middleware, params }
      }
    }
    return { names: [], params: {} }
  }

  // ── Cookie + redirect helpers ────────────────────────────────────────
  function parseCookies(req: Request): Record<string, string> {
    const out: Record<string, string> = {}
    const header = req.headers.get('cookie') || ''
    if (!header) return out
    let start = 0
    const len = header.length
    while (start < len) {
      let end = header.indexOf(';', start)
      if (end === -1) end = len
      while (start < end && header.charCodeAt(start) <= 32) start++
      const eq = header.indexOf('=', start)
      if (eq !== -1 && eq < end) {
        const k = header.slice(start, eq)
        if (k && !FORBIDDEN_COOKIE_KEYS.has(k)) {
          const raw = header.slice(eq + 1, end)
          if (raw.includes('%')) {
            try { out[k] = decodeURIComponent(raw) }
            catch { out[k] = raw }
          }
          else {
            out[k] = raw
          }
        }
      }
      start = end + 1
    }
    return out
  }

  function redirectWithNext(target: string, originalPath: string, search = ''): Response {
    const sep = target.includes('?') ? '&' : '?'
    const next = encodeURIComponent(originalPath + search)
    return Response.redirect(`${target}${sep}next=${next}`, 302)
  }

  // ── Bundled middleware (auth, guest) ─────────────────────────────────
  // Mirrors Laravel's `Authenticate` and `RedirectIfAuthenticated` —
  // ships out of the box, fully replaceable by passing your own handler
  // under `options.middleware.auth` / `options.middleware.guest`.
  const authConfig = options.auth === false ? null : (options.auth ?? {})
  const authCookieName = authConfig?.cookieName ?? 'auth-token'
  const authRedirectTo = authConfig?.redirectTo ?? '/login'
  const authHome = authConfig?.home ?? '/'
  const extraProtectedPrefixes = authConfig?.protectedPaths ?? []

  /** Query string for the in-flight SSR pass — pagination/filter pages must not share htmlCache entries. */
  let activeServeSearch: string = ''
  /**
   * `Host` header for the in-flight SSR pass, exposed to `<script server>`
   * blocks as the ambient `host` variable — the same mechanism as
   * `activeServeSearch`/`__stxServeSearch`. Lets a page branch on the
   * requested hostname (e.g. serving different content for a customer's
   * custom domain vs. the app's own default domain) without needing a
   * distinct route per host.
   */
  let activeServeHost: string = ''
  /**
   * Parsed `Cookie` header for the in-flight SSR pass, exposed as the
   * ambient `cookies` object — lets a page gate content per-visitor (e.g.
   * a password-protected page checking an unlock cookie) without a
   * dedicated route/middleware. Always an object (never undefined) so
   * `cookies.foo` reads cleanly with no truthy-guard needed at the call
   * site, unlike `host`/`__stxServeSearch` which are plain strings.
   *
   * SECURITY: the raw cookie header is folded into htmlCacheKey whenever
   * present. Two visitors with different cookies (e.g. one unlocked, one
   * not) must never share a cached render — that would leak gated content
   * to an anonymous visitor or serve a stale locked page to one who just
   * unlocked. This trades cache hit-rate for correctness on any page that
   * reads cookies at all; pages that never read cookies are unaffected
   * since ordinary anonymous traffic sends no Cookie header.
   */
  let activeServeCookies: Record<string, string> = {}
  let activeServeCookieHeader: string = ''
  /**
   * The client address for the in-flight SSR pass, exposed as the ambient
   * `ip` variable - lets a page implement an IP allowlist. Resolved by
   * `options.clientAddress`, else the socket peer.
   *
   * This used to fall back to the left-most `X-Forwarded-For` entry. The peer
   * is always there on a real connection, so the fallback never ran behind a
   * proxy, where every visitor was the proxy's address - and had it run, the
   * client would have chosen its own `ip`.
   */
  let activeServeIp: string = ''

  function injectServeLocaleContext(context: Record<string, unknown>, reqCtx?: ServeRequestContext) {
    const loc = reqCtx?.locale
    if (!loc)
      return
    context.locale = loc
    context.t = (key: string, values?: Record<string, unknown>) => {
      const translate = (globalThis as { t?: (k: string, v?: Record<string, unknown>, l?: string) => string }).t
      return typeof translate === 'function' ? translate(key, values, loc) : key
    }
  }

  /**
   * Expose the current request (query string, Host, cookies, IP, url, locale,
   * route params) to `<script server>` blocks. Prefers the threaded per-request
   * snapshot over the module singletons — the singletons can be clobbered by a
   * concurrent request while this render is suspended at an await
   * (stacksjs/stacks#1967); the snapshot cannot.
   */
  function injectServeRequestContext(context: Record<string, any>, reqCtx?: ServeRequestContext) {
    const search = reqCtx ? reqCtx.search : activeServeSearch
    const host = reqCtx ? reqCtx.host : activeServeHost
    const cookies = reqCtx ? reqCtx.cookies : activeServeCookies
    const ip = reqCtx ? reqCtx.ip : activeServeIp

    // Unconditional: a query-less request must OVERWRITE the previous
    // request's value on the shared global, or stale search strings leak
    // across requests (the old `if (activeServeSearch)` guard did exactly
    // that — stacksjs/stacks#1967).
    context.__stxServeSearch = search
    ;(globalThis as { __stxServeSearch?: string }).__stxServeSearch = search

    // The query string as an object, the counterpart to `params`.
    //
    // File-based routing handed a server script its route parameters and then
    // left the query string reachable only through `__stxServeSearch` — an
    // internal, double-underscored name nobody would guess. So the ordinary
    // case of a filtered, paginated list page had no supported way to read
    // `?state=closed&page=2`.
    //
    // Always an object, like `params`, so `query.state` on a request with no
    // query string is undefined rather than a crash. A repeated key keeps its
    // last value, matching what `URLSearchParams.get` returns.
    context.query = Object.fromEntries(new URLSearchParams(search ?? ''))
    if (host)
      context.host = host
    context.cookies = cookies
    if (ip)
      context.ip = ip

    // The whole request in one object. As a context key it becomes an ambient
    // `__stxServeContext` binding inside `<script server>` (a per-render
    // snapshot, immune to global clobbering); the globalThis mirror serves
    // out-of-continuation readers — e.g. Stacks' `requestContext` fallback —
    // and is refreshed here, immediately before script execution, so it is
    // current for the synchronous prefix of every server script.
    const full: ServeRequestContext = reqCtx ?? {
      url: '',
      path: '',
      // No live request here — this fallback exists for readers outside the
      // request continuation. GET is the honest answer: a page action must
      // never run off a context that has no body to read.
      method: 'GET',
      search,
      host,
      cookieHeader: activeServeCookieHeader,
      cookies,
      ip,
      locale: null,
      params: {},
    }
    context.__stxServeContext = full
    ;(globalThis as { __stxServeContext?: ServeRequestContext }).__stxServeContext = full

    // The status, decided while rendering rather than declared in the source.
    //
    // `definePageMeta({ status })` is read out of the file before anything
    // runs, which is right for a page that is always an error page and no use
    // to a page that only sometimes is. A page addressed by a dynamic segment
    // - a repository, a user, an order - cannot know whether the thing exists
    // until it has looked, and until now it had no way to say so: it rendered
    // "no such repository" under a 200, which tells a crawler, a cache and a
    // monitor that the page is fine.
    //
    // Last call wins, so a page can decide late. Anything outside the HTTP
    // range is ignored rather than thrown, because a status is not worth
    // failing a rendered page over.
    context.setResponseStatus = (status: number): void => {
      if (Number.isInteger(status) && status >= 100 && status <= 599)
        full.responseStatus = status
    }

    /*
     * `notFound()` — the same decision, in the spelling a dynamic page reaches
     * for. Bound here rather than left to the engine default so all three
     * runtime calls share one sink: the default records on the render context,
     * and a page that called `notFound()` and then changed its mind with
     * `setResponseStatus(200)` would have written to two different places and
     * got whichever the serve read last, not the one it asked for last.
     *
     * Client-error-and-up only, so `notFound(200)` — which nobody means —
     * falls back to 404 rather than quietly asserting the page is fine.
     */
    context.notFound = (status: number = 404): void => {
      full.responseStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 404
    }

    /*
     * The headers, decided the same way and for the same reason.
     *
     * `setResponseStatus` shipped without this, and the pair is not optional:
     * a page that works out mid-render that a handle has moved can say 301 and
     * cannot say where to, so the response it produces is a redirect with no
     * destination - which is worse than the 404 it replaced. The name was
     * already declared in `STX_SERVER_CONTEXT` and already implemented by
     * every other host that renders stx, so a page calling it was not reaching
     * for something exotic; it threw a ReferenceError, took the rest of its
     * own server script down with it, and rendered its empty branch.
     *
     * Last call wins, like the status. A name that is not a string is ignored
     * rather than thrown, because a header is not worth failing a rendered
     * page over - the same trade the status makes one line up.
     */
    context.setResponseHeader = (name: string, value: string): void => {
      const header = String(name ?? '').trim()

      if (!header)
        return

      full.responseHeaders = { ...full.responseHeaders, [header]: String(value) }
    }
  }

  /** The request's client address: the app's resolver, else the socket peer. Never throws. */
  function resolveClientAddress(req: Request, server: ServeServer): string {
    try {
      const address = options.clientAddress
        ? options.clientAddress(req, server)
        : server.requestIP(req)?.address
      return address ?? ''
    }
    catch {
      return ''
    }
  }

  /**
   * One entry per address (`renderCacheVary: 'url'`): the route file, then
   * what a visitor could have typed - host, path and query string - and the
   * locale, which can come from somewhere other than the address. Nothing of
   * the visitor's own: no cookie, no header, no client address.
   */
  function urlCacheKey(filePath: string, reqCtx?: ServeRequestContext): string {
    const locale = i18nConfig ? (reqCtx?.locale ?? i18nConfig.defaultLocale) : ''
    const raw = reqCtx?.request?.url
    if (!raw)
      return `${filePath}\0${locale}\0${reqCtx?.host ?? ''}\0${reqCtx?.search ?? ''}`
    try {
      const url = new URL(raw)
      const host = options.renderCacheHost ? (options.renderCacheHost(reqCtx!.request!) ?? '') : url.host
      return `${filePath}\0${locale}\0${host}\0${url.pathname}${url.search}`
    }
    catch {
      return `${filePath}\0uncacheable:${crypto.randomUUID()}`
    }
  }

  /** Render cache must vary by locale/host/cookies — same `.stx` file can serve different `t()`/host/cookie-gated output. */
  function htmlCacheKey(filePath: string, reqCtx?: ServeRequestContext): string {
    if (RENDER_CACHE_VARY === 'source')
      return filePath

    if (RENDER_CACHE_VARY === 'url')
      return urlCacheKey(filePath, reqCtx)

    if (reqCtx) {
      // `onRequest` may merge arbitrary app-owned values into the request
      // context. Vary by the complete snapshot so an opt-in cache can never
      // cross user, host, query, IP, locale, or hook-derived boundaries.
      try {
        const request = reqCtx.request
        // Native Request properties are not JSON-enumerable. Server scripts
        // can read any header, including Authorization and Accept-Language.
        const snapshot = request
          ? {
          ...reqCtx,
          request: {
            ...request,
            url: request.url,
            method: request.method,
            headers: [...request.headers.entries()].sort(([a], [b]) => a.localeCompare(b)),
          },
        }
          : reqCtx
        return `${filePath}\0${JSON.stringify(snapshot)}`
      }
      catch {
        // A non-serializable hook value is not safely cacheable. Make this
        // request unique while preserving the normal render path.
        return `${filePath}\0uncacheable:${crypto.randomUUID()}`
      }
    }

    const loc = i18nConfig?.defaultLocale ?? ''
    const search = activeServeSearch || ''
    const host = activeServeHost || ''
    const cookies = activeServeCookieHeader
    const ip = activeServeIp
    if (!loc && !search && !host && !cookies && !ip)
      return filePath
    return `${filePath}\0${loc}\0${search}\0${host}\0${cookies}\0${ip}`
  }

  /** A page or request opting out of storage also opts out of the render cache. */
  function allowsRenderCache(reqCtx?: ServeRequestContext): boolean {
    const noStore = /(?:^|,)\s*no-store(?:\s*(?:=|,|$))/i
    if (noStore.test(reqCtx?.request?.headers.get('cache-control') ?? ''))
      return false
    if (options.renderCacheSkip && reqCtx?.request) {
      try {
        if (options.renderCacheSkip(reqCtx.request))
          return false
      }
      catch {
        return false
      }
    }
    return !Object.entries(reqCtx?.responseHeaders ?? {}).some(([name, value]) =>
    name.toLowerCase() === 'cache-control' && noStore.test(value))
  }

  const builtInMiddleware: Record<string, PageMiddleware> = authConfig === null ? {} : {
    auth: (_req, ctx) => {
      const tok = ctx.cookies[authCookieName]
      if (!tok) return ctx.redirect(authRedirectTo)
      return null
    },
    guest: (_req, ctx) => {
      const tok = ctx.cookies[authCookieName]
      if (tok) return Response.redirect(authHome, 302)
      return null
    },
  }

  const middlewareRegistry: Record<string, PageMiddleware> = {
    ...builtInMiddleware,
    ...(options.middleware ?? {}),
  }

  function expandMiddlewareNames(names: string[]): string[] {
    const out: string[] = []
    const groups = options.middlewareGroups ?? {}
    const seen = new Set<string>()
    const visit = (name: string) => {
      if (seen.has(name)) return
      seen.add(name)
      const group = groups[name]
      if (group) group.forEach(visit)
      else out.push(name)
    }
    names.forEach(visit)
    return out
  }

  const globalMiddlewareNames = options.globalMiddleware ?? []

  function stxViewFileToRoutePath(filePath: string): string | null {
    const normalized = filePath.replace(/\\/g, '/')
    for (const pattern of patterns) {
      const normPattern = pattern.replace(/\\/g, '/').replace(/\/$/, '')
      if (!normalized.startsWith(`${normPattern}/`))
        continue
      let rel = normalized.slice(normPattern.length + 1).replace(/\.(stx|md|html)$/, '')
      if (rel.includes('['))
        return null
      if (rel === 'index' || rel === '')
        return '/'
      if (rel.endsWith('/index'))
        rel = rel.slice(0, -6) || 'index'
      return rel === 'index' ? '/' : `/${rel}`
    }
    return null
  }

  function rebuildDiscoveredPagePaths(files: string[]) {
    const known = new Set<string>(['/'])
    const dynamicMatchers: RegExp[] = []
    for (const filePath of files) {
      const routePath = stxViewFileToRoutePath(filePath)
      if (routePath) {
        known.add(routePath)
        continue
      }
      const normalized = filePath.replace(/\\/g, '/')
      for (const pattern of patterns) {
        const normPattern = pattern.replace(/\\/g, '/').replace(/\/$/, '')
        if (!normalized.startsWith(`${normPattern}/`))
          continue
        const rel = normalized.slice(normPattern.length + 1).replace(/\.(stx|md|html)$/, '')
        const re = stxDynamicRouteToRegex(rel)
        if (re)
          dynamicMatchers.push(re)
        break
      }
    }
    const pages = options.site?.pages as Record<string, unknown> | undefined
    if (pages) {
      for (const p of Object.keys(pages))
        known.add(p.startsWith('/') ? p : `/${p}`)
    }
    discoveredPagePaths = known
    discoveredDynamicRouteMatchers = dynamicMatchers
  }

  async function discoverFiles() {
    if (sourceFiles !== null)
      return sourceFiles

    const files: string[] = []
    const supportedExtensions = ['.stx', '.md', '.html']

    for (const pattern of patterns) {
      try {

        const stat = await nodeFs.stat(pattern).catch(() => null)
        if (stat?.isDirectory() || (!stat && !pattern.includes('*') && !supportedExtensions.some(ext => pattern.endsWith(ext))))
          watchPageRoot(pattern)

        if (stat?.isDirectory()) {
          // Watch this directory tree once so subsequent file changes
          // invalidate the cache (recursive watch picks up new sub-dirs).
          startWatcher(pattern)
          // Directories to exclude from page routing — these contain non-page .stx files
          const excludeDirs = ['layouts', 'components', 'partials']
          if (layoutsDir) excludeDirs.push(layoutsDir.replace(/^.*\//, ''))
          if (componentsDir) excludeDirs.push(componentsDir.replace(/^.*\//, ''))
          if (partialsDir) excludeDirs.push(partialsDir.replace(/^.*\//, ''))

          for (const ext of ['.stx', '.md', '.html']) {
            const glob = new Glob(`**/*${ext}`)
            const discovered = await Array.fromAsync(glob.scan({ cwd: pattern, followSymlinks: true }))
            files.push(...discovered
              .filter(f => !excludeDirs.some(dir => f.startsWith(`${dir}/`)))
              .map(f => `${pattern}/${f}`.replace(/\/+/g, '/')))
          }
        }
        else if (pattern.includes('*')) {
          const glob = new Glob(pattern)
          const basePath = pattern.split('*')[0].replace(/\/$/, '')
          const discovered = await Array.fromAsync(glob.scan({ cwd: basePath || '.', followSymlinks: true }))
          files.push(...discovered.map(f => basePath ? `${basePath}/${f}` : f))
        }
        else if (supportedExtensions.some(ext => pattern.endsWith(ext))) {
          files.push(pattern)
        }
      }
      catch (error) {
        console.error(`Error processing pattern "${pattern}":`, error)
      }
    }

    // After discovery rather than inside each branch, so a directory, a glob
    // and a file pattern all honour the same list.
    const kept = files.filter(f => !isExcludedPage(f))

    sourceFiles = kept
    rebuildDiscoveredPagePaths(kept)

    // Build the page-middleware index (Laravel-style named middleware).
    await indexPageMiddleware(kept)

    // Generate route manifest and type declarations into the state directory.
    // Pass ALL patterns as a stack of page roots so frameworks can ship
    // default views (e.g. cart, checkout, orders) and apps can override
    // any of them by dropping a file with the same path into their own
    // `resources/views`. The first matching root wins per pattern.
    try {
      const { Router } = await import('stx-router')
      const pagesDirs = patterns.map(p => p.replace(/\/$/, '')).filter(Boolean)
      const router = new Router(process.cwd(), { pagesDirs, stateDir: stateDirName(), exclude: options.exclude })
      if (!options.quiet)
        console.log(`[stx] Generated ${router.routes.length} routes → ${nodePath.join(stateDirName(), 'routes.ts')}`)
    }
    catch (e) {
      // Non-fatal — route generation is optional
    }

    return kept
  }

  // Lazy asset copy function
  async function ensureAssets() {
    if (assetsInitialized)
      return

    assetsInitialized = true

    const assetsDir = './resources/assets'
    const targetAssetsDir = stateDir(process.cwd(), 'assets')

    try {
      const assetsExist = await nodeFs.stat(assetsDir).then(() => true).catch(() => false)
      if (assetsExist) {
        await nodeFs.rm(targetAssetsDir, { recursive: true, force: true })
        await nodeFs.cp(assetsDir, targetAssetsDir, { recursive: true })
      }
    }
    catch {
      // Silently ignore
    }
  }

  // ── Rendered-HTML cache (static routes only). ───────────────────────
  //
  // `htmlCache` itself is declared with the other top-level caches above
  // (alongside `routes`/`cssCssCache`) so the file watcher can wipe
  // it on every source change. Keyed by template file path; each entry
  // remembers the mtimes of the template AND every dependency it
  // accumulated during the last render (layout, components, partials).
  // On every request we re-stat that signature; any mismatch — including
  // a deleted file — busts the cache and forces a fresh render.
  //
  // Skipped for `processTemplateDynamic` (routes like `/cars/[id]`) since
  // those depend on per-request URL params, not just file content. Pages
  // that read fully-dynamic data in `<script server>` (e.g. live DB rows
  // that change between requests with no file edit) can opt out with
  // `definePageMeta({ cache: false })` — the user script sets
  // `context.__stx_skip_cache` and we honour it before storing.

  async function templateSignatureFresh(sig: Map<string, number>): Promise<boolean> {
    for (const [p, expected] of sig) {
      const stat = await nodeFs.stat(p).catch(() => null)
      if (!stat || stat.mtimeMs !== expected)
        return false
    }
    return true
  }

  async function buildTemplateSignature(filePath: string, deps: Set<string>): Promise<Map<string, number>> {
    const sig = new Map<string, number>()
    // Stat the entry template + all accumulated dependencies in parallel —
    // a single round of fs.stat() per file, fanned out concurrently.
    const allPaths = [filePath, ...deps]
    const stats = await Promise.all(allPaths.map(p => nodeFs.stat(p).catch(() => null)))
    for (let i = 0; i < allPaths.length; i++) {
      const stat = stats[i]
      if (stat)
        sig.set(allPaths[i], stat.mtimeMs)
    }
    return sig
  }

  // Css CSS lazy loading
  let cssModule: CssEngine | null = null
  let cssLoadAttempted = false

  // Css user config cache. Process lifetime is the invalidation
  // boundary for the *config* itself (config changes require a restart).
  let cssUserConfigPromise: Promise<Record<string, any>> | null = null
  // `cssCssCache` itself (sorted class-set → CSS) lives with the
  // other top-level caches above so the file watcher wipes it on every
  // source change. Re-running the generator for a touched template picks
  // up newly added utility classes that weren't in the previous render.

  async function loadCssEngine(): Promise<CssEngine | null> {
    if (cssLoadAttempted)
      return cssModule
    cssLoadAttempted = true

    // The css the SERVED PROJECT installed, nearest first. This is
    // tried before a bare import because `import('@stacksjs/ts-css/engine')`
    // resolves relative to this file and therefore always found the copy
    // hoisted next to bun-plugin-stx, ignoring the app's own — usually
    // newer — version. Since the engine version decides what a class
    // compiles to, that served CSS the app could not reproduce: arbitrary
    // filter values such as `blur-[50px]` came out as `blur(50pxpx)` and
    // `backdrop-saturate-[180%]` as `saturate(NaN)`, both of which a
    // browser drops, so the utility silently did nothing.
    let dir = process.cwd()
    while (dir !== nodePath.dirname(dir)) {
      for (const store of ['node_modules', 'pantry']) {
        for (const entry of ENGINE_PACKAGE_ENTRIES) {
          const candidate = nodePath.join(dir, store, ...entry)
          try {
            if (!await Bun.file(candidate).exists())
              continue
            const mod = await import(candidate)
            if (mod?.CSSGenerator) {
              cssModule = { CSSGenerator: mod.CSSGenerator, config: mod.config }
              return cssModule
            }
          }
          catch { /* try the next candidate */ }
        }
      }
      dir = nodePath.dirname(dir)
    }

    // bun-plugin-stx's own dependency, under whichever name it is installed.
    for (const specifier of ENGINE_SPECIFIERS) {
      try {
        const mod = await import(specifier)
        if (mod?.CSSGenerator) {
          cssModule = { CSSGenerator: mod.CSSGenerator, config: mod.config }
          return cssModule
        }
      }
      catch { /* try the next specifier */ }
    }

    try {
      // Last resort: a checkout on this machine, so a stray clone can
      // never shadow a version the project or the plugin declares.
      const localPath = nodePath.join(process.env.HOME || '', 'Code/Tools/crosswind/packages/toolkit/src/engine/index.ts')
      const mod = await import(localPath)
      cssModule = { CSSGenerator: mod.CSSGenerator, config: mod.config }
      return cssModule
    }
    catch {
      return null
    }
  }

  async function generateCss(htmlContent: string): Promise<string> {
    try {
      const cw = await loadCssEngine()
      if (!cw)
        return ''

      // Scan class="" attributes for utility class names
      const classRegex = /class\s*=\s*["']([^"']+)["']/gi
      const classes = new Set<string>()
      let match = classRegex.exec(htmlContent)
      while (match !== null) {
        for (const cls of match[1].split(/\s+/)) {
          if (cls.trim()) classes.add(cls.trim())
        }
        match = classRegex.exec(htmlContent)
      }

      // Scan x-class / :class expressions — extract quoted string literals
      // Use [^"]+ for double-quoted attrs (content may have single quotes)
      const dynRegex = /(?:x-class|:class)\s*=\s*"([^"]+)"/gi
      let dynMatch = dynRegex.exec(htmlContent)
      while (dynMatch !== null) {
        // Extract all single-quoted string literals from the expression
        const strLiterals = dynMatch[1].match(/'([^']+)'/g)
        if (strLiterals) {
          for (const lit of strLiterals) {
            const unquoted = lit.slice(1, -1)
            for (const cls of unquoted.split(/\s+/)) {
              if (cls.trim()) classes.add(cls.trim())
            }
          }
        }
        dynMatch = dynRegex.exec(htmlContent)
      }

      if (classes.size === 0)
        return ''

      // Load user css config via bunfig — picks up `config/css.ts`,
      // `css.config.ts`, `.config/css.ts`, and other standard
      // bunfig locations. Cached for the lifetime of the dev process; bun's
      // --watch process restart bust the cache when the config file changes.
      if (!cssUserConfigPromise) {
        cssUserConfigPromise = loadConfig({
          name: 'css',
          cwd: process.cwd(),
          defaultConfig: {} as Record<string, any>,
          checkEnv: false,
          verbose: false,
        }) as Promise<Record<string, any>>
      }
      const userConfig = await cssUserConfigPromise

      // Same merge the dev-server path uses (#1867). This used to read only
      // `safelist`, `shortcuts` and `theme` — dropping `darkMode`,
      // `preflights`, `cssVariables`, `rules`, `blocklist` and `variants` — and
      // to shallow-spread `theme`, so a user's `colors` replaced the whole
      // stock palette here while the same key was ignored outright on the other
      // path. One config file, two meanings, decided by which binary rendered.
      const merged = mergeCssConfig(cw.config as Record<string, any>, userConfig)
      const generatorConfig = merged.config
      const { includePreflight, minify, tokenCSS } = merged

      // The merged safelist, so a base-config safelist is honoured here too —
      // the dev-server path always generated those and this one never did.
      for (const cls of merged.safelist) classes.add(cls)

      // Cache key — sorted class names plus the safelist (already folded in
      // above). Same set → same CSS, so we can short-circuit the entire
      // generator pipeline below for repeat renders of the same template.
      // The sorted list is the generation order too: the engine keeps rules
      // of equal weight in the order they were generated, so the key has to
      // stand for one order, not for whichever page asked first.
      const orderedClasses = [...classes].sort()
      const cacheKey = orderedClasses.join(' ')
      const cached = cssCssCache.read(cacheKey)
      if (cached !== undefined)
        return cached

      // `mergeCssConfig` returns a loose Dict, while the engine's
      // constructor asks for a fully-populated CssConfig. The engine fills
      // its own defaults for anything absent, so the merged object is what it
      // wants at runtime — the cast names that gap instead of hiding it behind
      // an `any` on the module type, which is what the old stub did.
      const generator = new cw.CSSGenerator(generatorConfig as CssConfig)
      for (const className of orderedClasses) {
        generator.generate(className)
      }

      // Generate shortcut CSS rules — CSSGenerator doesn't natively output
      // grouped .shortcut-name { ... } rules, so we build them manually
      let shortcutCSS = ''
      const shortcuts = generatorConfig.shortcuts || {}
      for (const [name, classStr] of Object.entries(shortcuts)) {
        if (!classes.has(name)) continue
        // Generate all utility classes the shortcut references
        const parts = (classStr as string).split(/\s+/).filter(Boolean)
        for (const p of parts) generator.generate(p)
      }
      // Honour the user's preflight/minify keys instead of pinning literals,
      // matching the dev-server path (#1822, #1867).
      const baseCss = generator.toCSS(includePreflight, minify)

      // Now extract the declarations for each shortcut and build grouped rules
      for (const [name, classStr] of Object.entries(shortcuts)) {
        if (!classes.has(name)) continue
        const parts = (classStr as string).split(/\s+/).filter(Boolean)
        const decls: string[] = []
        const darkDecls: string[] = []
        for (const cls of parts) {
          const isDark = cls.startsWith('dark:')
          const actualCls = isDark ? cls.slice(5) : cls
          const escaped = actualCls.replace(/[/:.[\]%()]/g, c => `\\${c}`)
          const re = new RegExp(`\\.${escaped}\\s*\\{([^}]+)\\}`)
          const m = baseCss.match(re)
          if (m) {
            if (isDark) darkDecls.push(m[1].trim())
            else decls.push(m[1].trim())
          }
        }
        if (decls.length) shortcutCSS += `.${name} { ${decls.join(' ')} }\n`
        if (darkDecls.length) shortcutCSS += `@media (prefers-color-scheme: dark) { .dark .${name} { ${darkDecls.join(' ')} } }\n`
      }

      // Role-token values first, so the utilities below resolve against them and
      // an app's own stylesheet — which comes after — can still override (#1930).
      // Web fonts ahead of even those, once: an `@import` after any rule is void.
      return cssCssCache.remember(cacheKey, renderFontCSS(cw.CSSGenerator, merged) + tokenCSS + baseCss + shortcutCSS)
    }
    catch (error) {
      console.warn('Failed to generate Css CSS:', error)
      return ''
    }
  }

  // Lazy template processing function
  /**
   * Run a page's own `action` for a non-GET request (stacksjs/stx#1847).
   *
   * The body of this lives in `@stacksjs/stx`'s `page-action` module, because
   * it shipped here only — so a form worked under `buddy dev` and silently did
   * nothing in production, where the request fell through to an ordinary render
   * and answered 200 with the pre-submit markup. This repo has been bitten
   * repeatedly by two hand-maintained copies of one rule drifting apart; this
   * wrapper exists only to move the redirect onto the request context the dev
   * server already threads through.
   */
  async function runPageAction(context: Record<string, any>, reqCtx?: ServeRequestContext): Promise<void> {
    if (!reqCtx)
      return

    const result = await sharedRunPageAction(context, {
      request: reqCtx.request,
      method: reqCtx.method,
      params: reqCtx.params ?? {},
      cookies: reqCtx.cookies ?? {},
    })

    if (result.redirect)
      reqCtx.actionRedirect = result.redirect
    if (result.cookies && result.cookies.length > 0)
      reqCtx.actionCookies = result.cookies
  }

  /**
   * Carry a finished render's status and headers onto the request context.
   *
   * `injectServeRequestContext` gives a page `setResponseStatus` and
   * `setResponseHeader` that write straight to `reqCtx`, but they are not the
   * only ways in: `notFound()` and the `@status(code)` directive record on the
   * render context instead, because they are implemented once in
   * `@stacksjs/stx` for every host rather than per-serve. This is where those
   * two arrive.
   *
   * Runs before the render cache stores the entry, so a cached "not found"
   * page answers 404 on its second request too — otherwise the status is
   * correct until the page is popular enough to be cached.
   */
  function applyRecordedResponse(context: Record<string, any>, reqCtx?: ServeRequestContext): void {
    if (!reqCtx)
      return

    const status = readResponseStatus(context)
    if (status !== undefined)
      reqCtx.responseStatus = status

    const headers = readResponseHeaders(context)
    if (headers)
      reqCtx.responseHeaders = { ...reqCtx.responseHeaders, ...headers }
  }

  async function processTemplate(filePath: string, reqCtx?: ServeRequestContext): Promise<string> {
    return renderAdmission.run(() => renderTemplate(filePath, reqCtx), reqCtx?.request?.signal, await renderAdmission.priorityOf(reqCtx?.request), reqCtx?.request)
  }

  async function renderTemplate(filePath: string, reqCtx?: ServeRequestContext): Promise<string> {
    const ticket = await renderTicket(reqCtx)
    const content = await Bun.file(filePath).text()
    if (reqCtx)
      reqCtx.responseStatus = extractPageResponseStatus(content) ?? 200
    const skipCacheHint = /(?:^|[^\w$])__stx_skip_cache\s*=\s*true/.test(content)
    // A form POST must never be answered from cache. The key is path-based, so
    // a cached GET of the same URL would come back with the pre-submit HTML —
    // no errors, no repopulated values — which reads exactly like the action
    // never ran (#1847).
    const isMutating = !!reqCtx && reqCtx.method !== 'GET' && reqCtx.method !== 'HEAD'

    // Capture the complete input once. Server scripts may add request context
    // or response headers, which must not change where this render is stored.
    const cacheKey = ENABLE_HTML_CACHE && !skipCacheHint && !isMutating && allowsRenderCache(reqCtx)
      ? htmlCacheKey(filePath, reqCtx)
      : undefined

    // Cache fast path — if every dependency mtime matches the previous
    // render, return the cached HTML. The stat fan-out is ~1ms total for a
    // typical 5-dep page; a fresh render is ~50ms, so even on miss we only
    // pay the stat cost once. Query-driven pages opt out entirely.
    if (cacheKey !== undefined) {
      const cachedEntry = await readRenderCache(cacheKey)
      if (cachedEntry && await templateSignatureFresh(cachedEntry.signature)) {
        // Braced: two statements now, and a brace-less `if` would have run the
        // second unconditionally against a context that may not exist.
        if (reqCtx) {
          reqCtx.responseStatus = cachedEntry.status
          reqCtx.responseHeaders = cachedEntry.headers
          reqCtx.renderCache = 'hit'
        }
        return cachedEntry.html
      }
    }
    if (reqCtx && ENABLE_HTML_CACHE)
      reqCtx.renderCache ??= cacheKey === undefined ? 'bypass' : 'miss'

    // Extract server script bodies for variable extraction, and remove only
    // server scripts from the template. Client scripts (including <script client>
    // with signals) must remain in the template for processDirectives to transform.
    const { serverScripts, templateContent } = extractServerScriptsFromTemplate(content)

    const context: Record<string, any> = {
      __filename: filePath,
      __dirname: nodePath.dirname(filePath),
      __stx_options: stxConfig,
      __stx_runtime_head: {},
    }

    const { processDirectives, extractVariables, defaultConfig, generateSpaShell, injectRouterScript } = await stxModule
    injectServeLocaleContext(context, reqCtx)
    injectServeRequestContext(context, reqCtx)
    // Static routes have no dynamic segments — give server scripts the same
    // always-an-object `params` shape the dynamic path provides.
    context.params = reqCtx?.params ?? {}
    for (const scriptBody of serverScripts) {
      await extractVariables(scriptBody, context, filePath)
    }
    // After the block has run, so `action` is defined and can close over it;
    // before directives, so whatever it returns is in scope for the template.
    await runPageAction(context, reqCtx)
    context.__stx_head_preset = true

    // Merge custom options with default config and stx.config.ts settings.
    // Only forward known directive-processing keys from stxConfig — dumping
    // the whole object (apiRoutes, css path, etc.) into processDirectives
    // causes unexpected behavior.
    const config = {
      ...defaultConfig,
      // The project root the renderer resolves component conventions against
      // (`<root>/resources/views/components`, `<root>/src/components`, …). The
      // serve is always launched from the project root (every other path here
      // is likewise `process.cwd()`-relative), so without this `options.root`
      // is undefined in renderComponentWithSlot → `configuredRoot` is unset →
      // the convention fallbacks are skipped and `resolveBase` degrades to the
      // parent file's dir. For a layout-wrapped page that dir is the layouts
      // dir, so app components under `resources/views/components` were never
      // searched and `<MyComponent />` leaked into the output as a raw tag.
      root: process.cwd(),
      ...(componentsDir && { componentsDir }),
      ...(layoutsDir && { layoutsDir }),
      ...(fallbackLayoutsDir && { fallbackLayoutsDir }),
      ...(fallbackComponentsDir && { fallbackComponentsDir }),
      ...(additionalComponentsDirs && { additionalComponentsDirs }),
      ...(partialsDir && { partialsDir }),
      autoShell: true,
      buildMode: 'serve' as const,
      inlineGeneratedCssBytes: stxConfig.inlineGeneratedCssBytes,
      serveDeferredFragments: stxConfig.serveDeferredFragments,
      externalizePageSetup: stxConfig.externalizePageSetup,
      _serveCssGroupNames: serveCssGroupNames,
      ssr: stxConfig.ssr ?? defaultStxConfig.ssr ?? true,
      app: stxConfig.app || {},
      runtimeConfig: stxConfig.runtimeConfig,
      ...('strict' in stxConfig && { strict: stxConfig.strict }),
      ...('router' in stxConfig && { router: stxConfig.router }),
      ...('csp' in stxConfig && { csp: stxConfig.csp }),
      // Forward debug so `debug: true` in stx.config.ts turns on the verbose
      // render/component/directive logs on the serve path (gated by
      // options.debug in the renderer, otherwise unreachable from a config).
      ...('debug' in stxConfig && { debug: stxConfig.debug }),
      // Forward SEO/head defaults so stx.config.ts can suppress the auto-injected
      // "stx Project" fallback tags and override the project-wide title/description/image.
      ...('skipDefaultSeoTags' in stxConfig && { skipDefaultSeoTags: stxConfig.skipDefaultSeoTags }),
      ...('defaultTitle' in stxConfig && { defaultTitle: stxConfig.defaultTitle }),
      ...('defaultDescription' in stxConfig && { defaultDescription: stxConfig.defaultDescription }),
      ...('defaultImage' in stxConfig && { defaultImage: stxConfig.defaultImage }),
      ...('seo' in stxConfig && { seo: stxConfig.seo }),
      // Forward analytics so injectAnalytics runs on this serve path too —
      // both native providers (fathom/GA/…) and plugin-injected trackers (the
      // plugin-mutated analytics is merged onto stxConfig above).
      ...('analytics' in stxConfig && { analytics: stxConfig.analytics }),
      // The offline worker's registration rides on every document.
      ...('offline' in stxConfig && { offline: (stxConfig as { offline?: unknown }).offline }),
      // Message catalogs a language at a time (stx's message-catalogs.ts).
      ...('messages' in stxConfig && { messages: (stxConfig as { messages?: unknown }).messages }),
      // Modules a web page bundles another in place of (stx's web-modules.ts).
      ...('webModules' in stxConfig && { webModules: (stxConfig as { webModules?: unknown }).webModules }),
      // Forward plugin-registered component dirs so renderComponentWithSlot
      // can resolve tags exposed by stx plugins (e.g. `<Notification>` from
      // `@stacksjs/components` via a stx plugin shim). Populated by
      // `loadStxConfig` when each plugin is loaded.
      ...('_pluginComponentDirs' in stxConfig && { _pluginComponentDirs: stxConfig._pluginComponentDirs }),
      ...('_pluginPageDirs' in stxConfig && { _pluginPageDirs: stxConfig._pluginPageDirs }),
      ...('_nativePrimitivesFallback' in stxConfig && { _nativePrimitivesFallback: stxConfig._nativePrimitivesFallback }),
    }

    // When SSR is disabled, serve a client-side SPA shell instead of processing directives
    if (config.ssr === false || stxConfig.ssr === false) {
      return generateSpaShell({
        template: templateContent,
        context,
        title: stxConfig.defaultTitle ?? 'stx App',
      })
    }

    let output = templateContent
    const dependencies = new Set<string>()
    output = await processDirectives(output, context, filePath, config, dependencies)
    applyRecordedResponse(context, reqCtx)

    // Inject the SPA router (auto-initializes, guards against double-init)
    output = await injectRouterScript(output, getRouterInjectOptions())

    // Strip plain <template> wrapper tags - browsers don't render template content
    // STX uses <template> in source but output should be renderable HTML
    // PRESERVE <template> tags with reactive directives — those are client-side
    // templates processed by the signals runtime (x-for, x-if, @for, @if, :for, :if)
    if (output.includes('<template') || output.includes('<TEMPLATE') || output.includes('</template') || output.includes('</TEMPLATE')) {
      const directiveTemplateRe = REACTIVE_TEMPLATE_DIRECTIVE_RE
      const hasDirectiveTemplates = new RegExp(`<template\\s[^>]*(?:${REACTIVE_TEMPLATE_DIRECTIVE_RE.source})`).test(output)
      if (hasDirectiveTemplates) {
        // Only strip <template> tags that don't have directive attributes
        output = output.replace(/<template(?:\s[^>]*)?>|<\/template>/gi, (match) => {
          if (directiveTemplateRe.test(match)) return match
          if (match === '</template>') return match
          return ''
        })
      }
      else {
        output = output.replace(/<template[^>]*>/gi, '').replace(/<\/template>/gi, '')
      }
    }

    // Client scripts remain in the template (not stripped) so processDirectives()
    // transforms <script client> into <script data-stx-scoped> with stx.mount().

    // Css CSS is already injected by processDirectives() (injectCss at top level).
    // Do NOT generate it again here — duplicate Preflight resets would strip all utility styles.

    // Store in the render cache unless the page opted out (e.g. a server
    // script that reads request-specific or fully-dynamic data set
    // `context.__stx_skip_cache = true`). The dependency set was populated
    // by processDirectives — every layout / component / partial it pulled
    // in is now part of the invalidation signature.
    if (
      cacheKey !== undefined
        && !context.__stx_skip_cache
        && !skipCacheHint
      // Never store a mutating render. The key is path-based, so caching the
      // POST result would hand the next plain GET of the same URL somebody
      // else's validation errors and submitted values — worse than the stale
      // read the guard above prevents.
        && !isMutating
        && allowsRenderCache(reqCtx)
        && isRenderableCacheCandidate(output)
      // A render that beat the image warm-up used the fallbacks — flat colour,
      // original file. That is fine to serve and wrong to keep: the cache is
      // invalidated by template mtimes, which the warm-up finishing does not
      // touch, so the degraded copy would outlive the condition that caused it.
        && placeholdersAreReady
    ) {
      const signature = await buildTemplateSignature(filePath, dependencies)
      rememberRender(cacheKey, { html: output, signature, status: reqCtx?.responseStatus ?? 200, headers: reqCtx?.responseHeaders }, ticket)
    }

    return output
  }

  // Function to get or create route
  async function getRoute(requestPath: string, reqCtx?: ServeRequestContext): Promise<string | null> {
    // Dev mode: never cache — always re-process templates so file changes are reflected
    // Production caching is handled by the production server, not the dev serve path

    // Discover files if needed
    const files = await discoverFiles()

    // Normalize the request path
    let normalizedPath = requestPath.startsWith('/') ? requestPath.slice(1) : requestPath

    // A trailing slash names the same page. Without this, `/docs/` looked for
    // `docs//index.stx` and matched no dynamic regex either, so a link somebody
    // wrote with a slash on the end, or a browser that added one, 404'd on a
    // page that plainly exists. The root is already the empty string here, so
    // there is nothing to strip off it.
    normalizedPath = normalizedPath.replace(/\/+$/, '')

    // Try to find matching file with various strategies
    const possibleFiles: string[] = []

    // Strategy 1: Direct path match (e.g., /pages/home.stx -> pages/home.stx)
    for (const ext of ['.stx', '.md', '.html', '']) {
      const directPath = normalizedPath.endsWith(ext) ? normalizedPath : `${normalizedPath}${ext}`
      possibleFiles.push(directPath)
    }

    // Strategy 2: Look for index files in directory
    // For root path (empty normalizedPath), use index.* directly without leading slash
    if (normalizedPath === '') {
      possibleFiles.push('index.stx')
      possibleFiles.push('index.md')
      possibleFiles.push('index.html')
    }
    else {
      possibleFiles.push(`${normalizedPath}/index.stx`)
      possibleFiles.push(`${normalizedPath}/index.md`)
      possibleFiles.push(`${normalizedPath}/index.html`)
    }

    // Strategy 3: Simple filename match (legacy behavior)
    const filename = nodePath.basename(normalizedPath, nodePath.extname(normalizedPath))
    if (filename && !normalizedPath.includes('/')) {
      possibleFiles.push(`${filename}.stx`)
      possibleFiles.push(`${filename}.md`)
      possibleFiles.push(`${filename}.html`)
    }

    // Find a matching file from discovered files. Match by *relative* path
    // (after stripping the pattern dir) so a request for `/relocations`
    // doesn't accidentally serve `host/relocations.stx` via a suffix match.
    // Previously a `endsWith('/${possible}')` fallback meant any deeper file
    // whose basename matched would win — we now require an exact path match
    // relative to the configured `patterns` directories.
    for (const possible of possibleFiles) {
      for (const filePath of files) {
        const normalizedFilePath = filePath.replace(/^\.\//, '').replace(/\\/g, '/')

        // Compute the file's path relative to whichever pattern dir contains
        // it, so `resources/views/relocations/index.stx` becomes
        // `relocations/index.stx` for matching against `possibleFiles`.
        let relativeFilePath = normalizedFilePath
        for (const pattern of patterns) {
          const normalizedPattern = pattern.replace(/\\/g, '/').replace(/\/$/, '')
          if (normalizedFilePath.startsWith(`${normalizedPattern}/`)) {
            relativeFilePath = normalizedFilePath.slice(normalizedPattern.length + 1)
            break
          }
        }

        if (normalizedFilePath === possible || relativeFilePath === possible) {
          // Process template on every request (dev mode — no caching)
          const output = await processTemplate(filePath, reqCtx)
          return output
        }
      }
    }

    // Strategy 4: Try finding by relative path within any pattern directory
    for (const filePath of files) {
      const normalizedFilePath = filePath.replace(/^\.\//, '').replace(/\\/g, '/')

      // For absolute paths, extract the relative portion from the pattern
      // e.g., /Users/.../dashboard/pages/home.stx with pattern /Users/.../dashboard
      //       becomes pages/home.stx
      let relativeFilePath = normalizedFilePath
      for (const pattern of patterns) {
        const normalizedPattern = pattern.replace(/\\/g, '/').replace(/\/$/, '')
        if (normalizedFilePath.startsWith(`${normalizedPattern}/`)) {
          relativeFilePath = normalizedFilePath.slice(normalizedPattern.length + 1)
          break
        }
      }

      // Check if this file matches by extracting route from file path
      // e.g., pages/library/components.stx -> /pages/library/components or /library/components
      const fileRoute = relativeFilePath.replace(/\.(stx|md|html)$/, '')

      // Check various possible route formats
      // Special case: index files should map to root path
      const isIndexFile = fileRoute === 'index' || fileRoute.endsWith('/index')
      const isRootRequest = requestPath === '/' || normalizedPath === ''

      if (`/${fileRoute}` === requestPath ||
      fileRoute === normalizedPath ||
      `/${fileRoute}.stx` === requestPath ||
      `/${fileRoute}.md` === requestPath ||
      `/${fileRoute}.html` === requestPath ||
      (isIndexFile && isRootRequest)) {
        const output = await processTemplate(filePath, reqCtx)
        return output
      }

      // Strategy 5: Pretty routes - strip 'pages/' prefix for cleaner URLs
      // e.g., /home -> pages/home.stx, /library/components -> pages/library/components.stx
      if (fileRoute.startsWith('pages/')) {
        const prettyRoute = fileRoute.slice(6) // Remove 'pages/' prefix
        if (`/${prettyRoute}` === requestPath ||
        prettyRoute === normalizedPath) {
          const output = await processTemplate(filePath, reqCtx)
          return output
        }
      }
    }

    // Strategy 6: Dynamic route segments - [param].stx files
    // e.g., /data/product -> pages/data/[model].stx or data/[model].stx
    //
    // Order candidates MOST-SPECIFIC-FIRST so a catch-all ([...all]) or a broad
    // [param] can never shadow a more specific route. discoverFiles returns Bun
    // glob order (the catch-all frequently lands first) and the loop below takes
    // the FIRST regex match — so unsorted, /article/15 matched [...all].stx via
    // ^(.+)$ before article/[id].stx, and EVERY dynamic detail route 404'd.
    // routeSpecificity ranks catch-alls last (see its docs, stacksjs/stx#1837).
    // A catch-all ([...x]) must ALSO never shadow a static-asset request — e.g.
    // /images/logo.jpg — because getRoute runs before the publicDir handler. When
    // the path carries a non-page file extension, drop catch-all candidates so
    // the request falls through to publicDir (and then the real 404 page).
    // Specific routes may still match (rare, but legitimate). stacksjs/stx#1841.
    // A dynamic route is dropped when publicDir really holds this file,
    // rather than whenever the path merely looks like an asset: the extension
    // is a guess about intent, and it refuses every legitimate page whose
    // path carries a dot (see publicFileExists).
    //
    // **Every** dynamic route, not only catch-alls. Restricting it to `[...x]`
    // assumed a shallow route tree, and an app whose routes start at the root
    // does not have one: a forge serving `[owner]/[repository]` claims every
    // two-segment path and `[owner]` claims every one-segment path, so
    // `/js/mermaid.js` and `/favicon.ico` both rendered a page and the whole
    // publicDir was unreachable. A real file at exactly this path is a
    // stronger signal than any route pattern.
    const isAssetRequest = publicFileExists(`/${normalizedPath}`, publicDir)
    const dynamicFiles = files.filter((f) => {
      const nf = f.replace(/^\.\//, '').replace(/\\/g, '/')
      if (!nf.includes('['))
        return false
      if (isAssetRequest)
        return false
      return true
    })
    // Ranked on each file's path relative to its page root, with ties going to
    // the earlier root, so an app page overrides a framework default at the
    // same dynamic path (see orderDynamicRouteFiles).
    for (const filePath of orderDynamicRouteFiles(dynamicFiles, patterns)) {
      const normalizedFilePath = filePath.replace(/^\.\//, '').replace(/\\/g, '/')

      // Extract the relative path from patterns
      let relativeFilePath = normalizedFilePath
      for (const pattern of patterns) {
        const normalizedPattern = pattern.replace(/\\/g, '/').replace(/\/$/, '')
        if (normalizedFilePath.startsWith(`${normalizedPattern}/`)) {
          relativeFilePath = normalizedFilePath.slice(normalizedPattern.length + 1)
          break
        }
      }

      // Convert dynamic route file to regex pattern
      // e.g., pages/data/[model].stx -> ^pages/data/([^/]+)$
      // Build candidate regexes (incl. the `/index`-stripped variant so
      // nested dynamic routes resolve on hard reload — stacksjs/stx#1927).
      const fileRouteBase = relativeFilePath.replace(/\.(stx|md|html)$/, '')
      const regexPatterns = buildDynamicRouteRegexes(fileRouteBase)

      for (const regex of regexPatterns) {
        const match = normalizedPath.match(regex)
        if (match) {
          // Extract param names and values
          // `[...path]` is written with dots; the parameter is called `path`.
          // Keeping them means params.path is undefined while the value sits
          // under a key nobody would think to read.
          const paramNames = [...fileRouteBase.matchAll(/\[([^\]]+)\]/g)]
            .map(m => m[1].replace(/^\.\.\./, ''))
          const paramValues = match.slice(1)

          // Process template with dynamic params in context
          const output = await processTemplateDynamic(filePath, paramNames, paramValues, normalizedPath, reqCtx)
          return output
        }
      }
    }

    return null
  }

  // Process template with dynamic route parameters
  async function processTemplateDynamic(
    filePath: string,
    paramNames: string[],
    paramValues: string[],
    routePath: string,
    reqCtx?: ServeRequestContext,
  ): Promise<string> {

    return renderAdmission.run(
      () => renderTemplateDynamic(filePath, paramNames, paramValues, routePath, reqCtx),
      reqCtx?.request?.signal,
      await renderAdmission.priorityOf(reqCtx?.request),
      reqCtx?.request,
    )
  }

  async function renderTemplateDynamic(
    filePath: string,
    paramNames: string[],
    paramValues: string[],
    routePath: string,
    reqCtx?: ServeRequestContext,
  ): Promise<string> {
    const ticket = await renderTicket(reqCtx)
    const content = await Bun.file(filePath).text()
    if (reqCtx)
      reqCtx.responseStatus = extractPageResponseStatus(content) ?? 200

    // Extract server scripts only — client scripts stay for processDirectives to transform
    const { serverScripts: dynServerScripts, templateContent } = extractServerScriptsFromTemplate(content)

    // Name→value map of the dynamic segments, URL-decoded (path segments
    // arrive percent-encoded; scripts want `café`, not `caf%C3%A9`). Single
    // source of truth for the ambient bindings below, the server-script
    // `params` object, and the client-side `window.stx._rp` injection.
    const paramsObj: Record<string, string> = {}
    for (let i = 0; i < paramNames.length; i++) {
      let value = paramValues[i] ?? ''
      try {
        value = decodeURIComponent(value)
      }
      catch {
        // malformed escape — keep the raw segment
      }
      paramsObj[paramNames[i]] = value
    }

    // With `renderCacheVary: 'source'` a dynamic route is one shell for every
    // value of its segments: `trail/[id].stx` renders the same markup for all
    // of its records and loads the record on the client. It used to be
    // rendered from scratch on every request anyway — only static routes
    // consulted the cache — so a crawler walking a sitemap of dynamic pages
    // kept the main thread busy on identical renders until the server stopped
    // answering at all. Render once, with a placeholder where the params go,
    // and fill it per request.
    //
    // Not when a server script reads its params: that page genuinely renders
    // per record, and one record's output must never be served for another.
    const isMutating = !!reqCtx && reqCtx.method !== 'GET' && reqCtx.method !== 'HEAD'
    const skipCacheHint = /(?:^|[^\w$])__stx_skip_cache\s*=\s*true/.test(content)
    let cacheShell = ENABLE_HTML_CACHE
      && RENDER_CACHE_VARY === 'source'
      && paramNames.length > 0
      && !isMutating
      && !skipCacheHint
      && allowsRenderCache(reqCtx)
      && !serverScriptsReadParams(dynServerScripts, paramNames)
    if (cacheShell) {
      const reader = paramReaders.get(filePath)
      if (reader && await templateSignatureFresh(reader))
        cacheShell = false
    }
    if (reqCtx)
      reqCtx.params = paramsObj

    // With `renderCacheVary: 'url'` a dynamic route is cached like a static
    // one, each address under its own key: `features/[slug].stx` renders a
    // different page per slug, from data that only changes with the source,
    // and every visitor to one slug gets the same page.
    const urlKey = ENABLE_HTML_CACHE
      && RENDER_CACHE_VARY === 'url'
      && !isMutating
      && !skipCacheHint
      && allowsRenderCache(reqCtx)
      ? htmlCacheKey(filePath, reqCtx)
      : undefined
    if (urlKey !== undefined) {
      const cachedEntry = await readRenderCache(urlKey)
      if (cachedEntry && await templateSignatureFresh(cachedEntry.signature)) {
        if (reqCtx) {
          reqCtx.responseStatus = cachedEntry.status
          reqCtx.responseHeaders = cachedEntry.headers
          reqCtx.renderCache = 'hit'
        }
        return cachedEntry.html
      }
    }

    if (cacheShell) {
      const cachedEntry = await readRenderCache(filePath)
      if (cachedEntry && await templateSignatureFresh(cachedEntry.signature)) {
        if (reqCtx) {
          reqCtx.responseStatus = cachedEntry.status
          reqCtx.responseHeaders = cachedEntry.headers
          reqCtx.renderCache = 'hit'
        }
        return fillRouteParams(cachedEntry.html, paramsObj)
      }
    }
    if (reqCtx && ENABLE_HTML_CACHE)
      reqCtx.renderCache ??= urlKey === undefined && !cacheShell ? 'bypass' : 'miss'

    let releaseShell: (() => void) | undefined
    if (cacheShell) {
      const pending = pendingShellRenders.get(filePath)
      if (pending) {
        await pending
        // Re-read source and cache eligibility after waiting: a source edit
        // or a response that could not be cached requires a fresh render.
        return renderTemplateDynamic(filePath, paramNames, paramValues, routePath, reqCtx)
      }
      pendingShellRenders.set(filePath, new Promise<void>((resolve) => { releaseShell = resolve }))
    }
    try {
      // Build context with dynamic params
      const context: Record<string, any> = {
        __filename: filePath,
        __dirname: nodePath.dirname(filePath),
        __route: routePath,
        __stx_runtime_head: {},
      }

      // Add each param to context as a bare identifier (`[id].stx` → `id`)...
      for (const name of paramNames) {
        context[name] = paramsObj[name]
      }
      // ...and as the documented `params` object — @stacksjs/stx's
      // variable-extractor plumbs `context.params` into every server script,
      // but the serve path never set it, so `params.id` was always `{}`
      // (stacksjs/stacks#1967). A render that may become the shell reads it
      // through a tracker, so a read anywhere in it keeps it per address.
      const paramReads = cacheShell ? trackParamReads(paramsObj) : undefined
      context.params = paramReads ? paramReads.params : paramsObj

      const { processDirectives, extractVariables, defaultConfig, injectRouterScript: injectRouter } = await stxModule
      injectServeLocaleContext(context, reqCtx)
      // Dynamic ([param].stx-style) routes need the same query/host/cookies/
      // IP ambient context as static routes — this was missed when `host`
      // was first added (only the static-route path called
      // injectServeRequestContext), so every dynamic route silently never
      // saw `host`/`cookies`/`ip`/`__stxServeSearch` until this fix.
      injectServeRequestContext(context, reqCtx)
      context.__stx_options = stxConfig
      for (const scriptBody of dynServerScripts) {
        await extractVariables(scriptBody, context, filePath)
      }
      context.__stx_head_preset = true

      const config = {
        ...defaultConfig,
        // See the static-route config above: without `root` the component
        // convention fallbacks are skipped and `<MyComponent />` leaks as a raw
        // tag. Dynamic ([param].stx) routes render app components too, so they
        // need the same project root.
        root: process.cwd(),
        ...(componentsDir && { componentsDir }),
        ...(layoutsDir && { layoutsDir }),
        ...(fallbackLayoutsDir && { fallbackLayoutsDir }),
        ...(fallbackComponentsDir && { fallbackComponentsDir }),
        ...(additionalComponentsDirs && { additionalComponentsDirs }),
        ...(partialsDir && { partialsDir }),
        autoShell: true,
        buildMode: 'serve' as const,
        inlineGeneratedCssBytes: stxConfig.inlineGeneratedCssBytes,
        serveDeferredFragments: stxConfig.serveDeferredFragments,
        externalizePageSetup: stxConfig.externalizePageSetup,
        _serveCssGroupNames: serveCssGroupNames,
        ssr: stxConfig.ssr ?? defaultStxConfig.ssr ?? true,
        app: stxConfig.app || {},
        runtimeConfig: stxConfig.runtimeConfig,
        ...('strict' in stxConfig && { strict: stxConfig.strict }),
        ...('router' in stxConfig && { router: stxConfig.router }),
        ...('csp' in stxConfig && { csp: stxConfig.csp }),
        ...('debug' in stxConfig && { debug: stxConfig.debug }),
        ...('skipDefaultSeoTags' in stxConfig && { skipDefaultSeoTags: stxConfig.skipDefaultSeoTags }),
        ...('defaultTitle' in stxConfig && { defaultTitle: stxConfig.defaultTitle }),
        ...('defaultDescription' in stxConfig && { defaultDescription: stxConfig.defaultDescription }),
        ...('defaultImage' in stxConfig && { defaultImage: stxConfig.defaultImage }),
        ...('seo' in stxConfig && { seo: stxConfig.seo }),
        // Forward analytics so injectAnalytics runs on this serve path too —
        // both native providers (fathom/GA/…) and plugin-injected trackers (the
        // plugin-mutated analytics is merged onto stxConfig above).
        ...('analytics' in stxConfig && { analytics: stxConfig.analytics }),
        // The offline worker's registration rides on every document.
        ...('offline' in stxConfig && { offline: (stxConfig as { offline?: unknown }).offline }),
        ...('messages' in stxConfig && { messages: (stxConfig as { messages?: unknown }).messages }),
        // Modules a web page bundles another in place of (stx's web-modules.ts).
        ...('webModules' in stxConfig && { webModules: (stxConfig as { webModules?: unknown }).webModules }),
        // Mirror the static-route config: forward plugin-registered component
        // dirs so dynamic routes also resolve `<Notification>` etc.
        ...('_pluginComponentDirs' in stxConfig && { _pluginComponentDirs: stxConfig._pluginComponentDirs }),
        ...('_pluginPageDirs' in stxConfig && { _pluginPageDirs: stxConfig._pluginPageDirs }),
        ...('_nativePrimitivesFallback' in stxConfig && { _nativePrimitivesFallback: stxConfig._nativePrimitivesFallback }),
      }

      let output = templateContent
      const dependencies = new Set<string>()
      output = await processDirectives(output, context, filePath, config, dependencies)
      applyRecordedResponse(context, reqCtx)

      // Inject route params for client-side useRoute().params — the same
      // decoded paramsObj the server script saw, so both sides agree.
      if (paramNames.length > 0) {
        // A cached shell keeps the placeholder and each request fills it.
        const serializedParams = cacheShell ? ROUTE_PARAMS_PLACEHOLDER : serializeRouteParams(paramsObj)
        const paramsScript = `<script data-stx-route-params data-stx-csp-script>(function(){var p=${serializedParams};window.__stx_rp=p;if(window.stx){window.stx._rp=p;if(window.stx.setRouteParams)window.stx.setRouteParams(p)}})()</script>`
        if (output.includes('</head>')) {
          output = insertBeforeHeadClose(output, paramsScript)
        }
        else {
          output = `${paramsScript}\n${output}`
        }
      }

      // Inject the SPA router
      output = await injectRouter(output, getRouterInjectOptions())

      // Strip SFC <template> wrappers but preserve client-side directive templates
      if (output.includes('<template') || output.includes('<TEMPLATE') || output.includes('</template') || output.includes('</TEMPLATE')) {
        const directiveTemplateRe2 = REACTIVE_TEMPLATE_DIRECTIVE_RE
        output = output.replace(/<template(?:\s[^>]*)?>|<\/template>/gi, (match) => {
          if (directiveTemplateRe2.test(match)) return match
          if (match === '</template>') return match
          return ''
        })
      }

      // Client scripts are already handled by processDirectives (transformed into data-stx-scoped)
      // Css CSS is already injected by processDirectives() — no duplicate injection needed.

      if (!cacheShell) {
        // Kept under the address's own key, on the conditions the static path
        // stores under. A render that recorded a non-200 status (a redirect, a
        // notFound()) or private/cookie/redirect headers is served and not kept,
        // while safe public headers (e.g. Cache-Control: public, max-age=...)
        // are stored alongside the HTML.
        const recordedStatus = readResponseStatus(context)
        const recordedHeaders = readResponseHeaders(context)
        const headersCacheable = !recordedHeaders || !Object.entries(recordedHeaders).some(([name, value]) => {
          const lower = name.toLowerCase()
          if (lower === 'set-cookie' || lower === 'location')
            return true
          if (lower === 'cache-control' && /(?:^|,)\s*(?:no-store|private)(?:\s*(?:=|,|$))/i.test(value))
            return true
          return false
        })
        if (
          urlKey !== undefined
            && !context.__stx_skip_cache
            && (recordedStatus === undefined || recordedStatus === 200)
            && headersCacheable
            && allowsRenderCache(reqCtx)
            && isRenderableCacheCandidate(output)
            && placeholdersAreReady
        ) {
          const signature = await buildTemplateSignature(filePath, dependencies)
          rememberRender(urlKey, { html: output, signature, status: reqCtx?.responseStatus ?? 200, headers: reqCtx?.responseHeaders }, ticket)
        }
        return output
      }

      // A render that used its params is this address's, whatever its own
      // server script said: served, not kept, and remembered so the next
      // address does not wait for a shell.
      if (paramReads?.read() || templatesReadParamNames(
        [templateContent, ...await Promise.all([...dependencies].filter(dep => dep !== filePath).map(dep => Bun.file(dep).text().catch(() => '')))],
        paramNames,
      )) {
        paramReaders.set(filePath, await buildTemplateSignature(filePath, dependencies))
        return fillRouteParams(output, paramsObj)
      }

      // The same conditions the static path stores under, plus one of its own:
      // a render that recorded a response (a redirect, a notFound()) is about
      // this record, so it is served and not kept.
      const recordedResponse = readResponseStatus(context) !== undefined || !!readResponseHeaders(context)
      if (
        !context.__stx_skip_cache
          && !recordedResponse
          && allowsRenderCache(reqCtx)
          && isRenderableCacheCandidate(output)
          && placeholdersAreReady
      ) {
        const signature = await buildTemplateSignature(filePath, dependencies)
        rememberRender(filePath, { html: output, signature, status: reqCtx?.responseStatus ?? 200, headers: reqCtx?.responseHeaders }, ticket)
      }
      return fillRouteParams(output, paramsObj)
    }
    finally {
      if (releaseShell) {
        pendingShellRenders.delete(filePath)
        releaseShell()
      }
    }
  }

  // Start server immediately - processing happens on-demand
  const startTime = performance.now()

  // Discover files and generate routes before printing banner
  await discoverFiles()

  // CORS headers for cross-origin asset/API requests (needed for Craft WebView)
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-CSRF-Token, X-Requested-With',
  }
  const htmlCorsHeaders = resolveHtmlCorsHeaders(options.htmlCors, production, corsHeaders)

  // ── Site-aware response post-processing ────────────────────────
  // When `options.site` (or `options.i18n`) is set, we run the same
  // injector chain `buildStaticSite()` uses for prod builds against
  // every text/html response — so dev mode renders identically to a
  // built+served page (theme bootstrap, per-page SEO, locale-prefixed
  // routing, `{t:key}` substitution). When neither option is set,
  // everything below is a no-op and HTML ships untouched.
  const siteConfig = options.site
  const siteStxPromise: Promise<typeof import('@stacksjs/stx')> | null = (siteConfig || options.i18n)
    ? (options.stxModule ? Promise.resolve(options.stxModule) : defaultStxModule)
    : null

  // Resolve i18n once at startup. Explicit `options.i18n` wins; else
  // we derive from site.i18n via `resolveI18n` (returns null when
  // site has no i18n block, which is fine).
  let i18nConfig: import('@stacksjs/stx').ResolvedI18n | null = options.i18n ?? null
  if (!i18nConfig && siteConfig && siteStxPromise) {
    try {
      const { resolveI18n } = await siteStxPromise
      i18nConfig = resolveI18n(siteConfig) ?? null
    }
    catch { /* fall through — no translations */ }
  }

  // Strip a locale prefix from a path and return both. Falls back to
  // `defaultLocale` when no prefix matches — that way every page gets
  // translated (untouched markers would leak `{t:nav.home}` text).
  function localeFromPath(pathname: string): { locale: string, path: string } {
    if (!i18nConfig) return { locale: 'en', path: pathname }
    for (const loc of i18nConfig.locales) {
      if (pathname === `/${loc}` || pathname === `/${loc}/`)
        return { locale: loc, path: '/' }
      if (pathname.startsWith(`/${loc}/`))
        return { locale: loc, path: pathname.slice(loc.length + 1) }
    }
    return { locale: i18nConfig.defaultLocale, path: pathname }
  }

  /** SPA router defaults for static sites — merged with site.config + stx.config. */
  function getRouterInjectOptions(): { buildMode: 'serve', router: Record<string, unknown> } {
    return {
      buildMode: 'serve',
      router: {
        interceptAllLinks: true,
        container: 'main',
        ...(siteConfig?.router ?? {}),
        ...(stxConfig.router ?? {}),
      },
    }
  }

  /** Ensure `window.__stxRouterConfig` is present exactly once. */
  function ensureRouterConfig(html: string): string {
    const routerOpts = getRouterInjectOptions().router
    if (routerOpts.enabled === false || routerDisabledForDocument(html)) return html
    const block = `<script>window.__stxRouterConfig=${JSON.stringify(routerOpts)};</script>\n`
    return dedupeRouterConfigScript(html, block)
  }

  async function applyI18nToResponse(res: Response, locale: string, normalizedPath: string): Promise<Response> {
    if (!siteStxPromise) return res
    const contentType = res.headers.get('content-type') || ''
    if (!contentType.includes('text/html')) return res

    const stx = await siteStxPromise
    let html = await res.text()
    // Post-processing can prepend locale/SEO tags. Keep the page head
    // separate so its contract stays first and never scans body/SVG titles.
    const fragmentHead = res.headers.get('X-STX-Fragment') === 'true'
      ? /^<template data-stx-page-head="1">([\s\S]*?)<\/template>\n?/.exec(html)
      : null
    let fragmentMetadata = fragmentHead ? `<head>${fragmentHead[1]}</head>` : null
    if (fragmentHead) html = html.slice(fragmentHead[0].length)
    // The page's stylesheet list rides right behind the metadata, and the
    // router reads it from there. Hold it aside as well, or a tag prepended
    // below would land between the two.
    const fragmentCss = fragmentHead ? /^<template data-stx-page-css="1">[\s\S]*?<\/template>\n?/.exec(html)?.[0] ?? '' : ''
    html = html.slice(fragmentCss.length)

    // Theme bootstrap — FOUC guard + dark-mode toggle handler. The
    // <ThemeToggle /> component's click handler is part of this
    // injection; without it, the button is a no-op.
    if (siteConfig && stx.injectThemeBootstrap)
      html = stx.injectThemeBootstrap(html, siteConfig)

    // Per-page SEO — <title>, description, OG, hreflang. Page meta
    // comes from site.pages[normalizedPath]; defaults gracefully when
    // the path isn't registered.
    if (siteConfig && stx.injectSeo) {
      const pageMeta = (siteConfig.pages ?? {})[normalizedPath] ?? {}
      html = stx.injectSeo(html, siteConfig, pageMeta, normalizedPath)
      if (fragmentMetadata !== null)
        fragmentMetadata = stx.injectSeo(fragmentMetadata, siteConfig, pageMeta, normalizedPath)
    }

    // Lang-picker bootstrap — wires `data-lang="<code>"` button clicks
    // inside `#lang-picker` to navigate between locales (no `@click`
    // handlers in the component itself; this script intercepts via
    // event delegation). Without this, the language picker is a
    // visual-only no-op. Inject before `</body>` so the picker DOM
    // exists when the script runs.
    // <html lang>, localized canonical, og:locale and hreflang, as the static
    // build writes them. Without it a /de/ page was served as lang="en" and
    // only the picker script corrected it, after load.
    if (i18nConfig && stx.applyLocaleHead)
      html = stx.applyLocaleHead(html, i18nConfig, locale, normalizedPath, siteConfig?.url)

    if (i18nConfig && stx.buildLangPickerScript) {
      const pickerScript = stx.buildLangPickerScript(i18nConfig, locale)
      html = insertBeforeBodyClose(html, pickerScript)
    }

    // Tag each rendered page with its locale via the SPA router's
    // "layout group" meta, so a language switch swaps <nav>/<footer>
    // along with the container. Shared with the static build — see
    // `stampLocaleLayoutGroup`.
    if (i18nConfig && stx.stampLocaleLayoutGroup)
      html = stx.stampLocaleLayoutGroup(html, locale)

    // Localize internal links — without this every <a href="/about">
    // in a /de page still points at /about (the English page), so
    // clicking any nav link kicks the visitor out of their locale.
    // Mirrors `localizeInternalLinks` from build.ts. Only rewrites
    // paths the project declared in `site.pages` so we don't
    // accidentally prefix static assets or unknown deep links.
    const knownPaths = discoveredPagePaths ?? new Set<string>()
    const staticAssetExt = /\.(?:css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|pdf|json|xml|txt|webmanifest|mp4|webm|wasm)$/i
    if (i18nConfig && locale !== i18nConfig.defaultLocale && (knownPaths.size > 0 || discoveredDynamicRouteMatchers.length > 0)) {
      html = html.replace(
        /<a\b([^>]*?)\bhref="(\/[^"]*)"([^>]*)>/gi,
        (full, before, href, after) => {
          if (href.startsWith('//')) return full
          if (href === `/${locale}` || href === `/${locale}/` || href.startsWith(`/${locale}/`)) return full
          const m = href.match(/^(\/[^?#]*)(.*)$/)
          if (!m) return full
          const [, pathOnly, rest] = m
          const normalized = pathOnly === '/' ? '/' : pathOnly.replace(/\/$/, '')
          const matchesKnown = knownPaths.has(normalized)
            || (!staticAssetExt.test(normalized) && discoveredDynamicRouteMatchers.some(re => re.test(normalized)))
          if (!matchesKnown) return full
          const localized = normalized === '/' ? `/${locale}/` : `/${locale}${normalized}`
          return `<a${before}href="${localized}${rest}"${after}>`
        },
      )
    }

    // Translations — applied LAST so {t:key} markers inside any
    // injected content (e.g. SEO tags reading from translations)
    // resolve.
    if (i18nConfig && stx.applyTranslations) {
      html = stx.applyTranslations(html, i18nConfig, locale)
      if (fragmentMetadata !== null)
        fragmentMetadata = stx.applyTranslations(fragmentMetadata, i18nConfig, locale)
    }

    html = ensureRouterConfig(html)
    if (fragmentMetadata !== null) html = pageHeadFragment(fragmentMetadata) + fragmentCss + html

    const headers = new Headers(res.headers)
    if (fragmentHead && i18nConfig)
      headers.set('X-STX-Layout-Group', `i18n:${locale}`)
    const fragmentTitle = headers.get('X-STX-Title')
    if (res.headers.get('X-STX-Fragment') === 'true' && fragmentTitle && i18nConfig && stx.applyTranslations) {
      // The fragment's title was captured before this final translation pass.
      // Treat it as HTML text while translating, then return plain title text
      // to the router. Escaping first preserves literal entities in the title.
      let decodedTitle = fragmentTitle
      if (fragmentTitle.includes('%')) {
        try { decodedTitle = decodeURIComponent(fragmentTitle) }
        catch { decodedTitle = fragmentTitle }
      }
      const titleHtml = escapeHtml(decodedTitle)
      const translated = stx.applyTranslations(titleHtml, i18nConfig, locale)
      headers.set('X-STX-Title', encodeURIComponent(decodeTitleEntities(translated)))
    }
    if (fragmentMetadata !== null) {
      const resolvedTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(fragmentMetadata)
      if (resolvedTitle) headers.set('X-STX-Title', encodeURIComponent(decodeTitleEntities(resolvedTitle[1])))
    }
    headers.delete('content-length')
    return new Response(html, {
      status: res.status,
      statusText: res.statusText,
      headers,
    })
  }

  /**
   * Say that part of the image pass failed, and what that costs.
   *
   * The pass used to swallow every failure, so a broken warm-up looked like a
   * working one: <StxImage> quietly served the original full-size files with
   * no placeholders, and nothing in the log said so. A missing public
   * directory is not a failure (the pass returns nothing), so anything that
   * reaches here is worth a line.
   */
  function reportImageWarmupFailure(stage: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(
      `\x1b[33m[stx]\x1b[0m ${stage} failed during the image warm-up: ${message}. `
      + `<StxImage> serves the original files without them until a start where the warm-up succeeds.`,
    )
    if (!production && error instanceof Error && error.stack)
      console.warn(`\x1b[2m${error.stack}\x1b[0m`)
  }

  /** Derive placeholders and build the responsive image catalog. Settles `placeholdersReady`. */
  async function runImageWarmup(): Promise<void> {
    let imageWarmupEnabled = imageWarmupSetting !== false
    if (imageWarmupSetting === 'auto') {
      const seen = new Set<string>()
      // Discovery is in page-root order: the app's copy wins, just as it does
      // in getRoute. An overridden default must not enable the image pass.
      const pages = (await discoverFiles()).filter((file) => {
        const relative = pageRootOf(file, patterns).relative
        if (seen.has(relative))
          return false
        seen.add(relative)
        return true
      })
      imageWarmupEnabled = await projectUsesImageBuiltins(process.cwd(), {
        pages,
        options: { componentsDir, additionalComponentsDirs, layoutsDir, fallbackLayoutsDir, fallbackComponentsDir, partialsDir },
        pluginComponentDirs: stxConfig._pluginComponentDirs,
      })
    }
    if (!imageWarmupEnabled) {
      // Nothing to wait for, and nothing to fall back from: every lookup
      // misses, which is the same answer it would give before the pass
      // finished.
      placeholdersAreReady = true
      markPlaceholdersReady()
      return
    }
    try {
      const stx = await stxModule
      const publicRoot = nodePath.resolve(process.cwd(), publicDir)
      // Off the serving thread. Every decode and encode here is synchronous
      // pure TypeScript, and a cold cache is minutes of them: in-thread, each
      // `await` a request made queued behind the next image, so pages took
      // seconds and a proxy saw empty responses for as long as the pass ran.
      // A worker computes the same catalog and hands it over when done.
      const [placeholderResult, deliveryResult] = await Promise.allSettled([
        stx.warmImagePlaceholders(publicRoot, {
          cachePath: imagePlaceholderCachePath,
          offThread: true,
        }),
        stx.prepareImageDelivery(publicRoot, imageDeliveryOutputDir, { offThread: true }),
      ])
      if (placeholderResult.status === 'rejected')
        reportImageWarmupFailure('image placeholders', placeholderResult.reason)
      if (deliveryResult.status === 'rejected')
        reportImageWarmupFailure('responsive image variants', deliveryResult.reason)
      const derived = placeholderResult.status === 'fulfilled' ? placeholderResult.value : 0
      if (derived > 0 && !production)
        console.log(`[stx] derived ${derived} image placeholder(s)`)
      if (deliveryResult.status === 'fulfilled' && deliveryResult.value.count > 0 && !production)
        console.log(`[stx] optimized ${deliveryResult.value.count} image(s) for responsive delivery`)
    }
    catch (error) {
      reportImageWarmupFailure('image warm-up', error)
    }
    finally {
      placeholdersAreReady = true
      markPlaceholdersReady()
    }
  }

  // Production binds only once the images are ready.
  //
  // This used to run after the bind, because running it before starved the
  // loop so thoroughly that the bind itself never got to happen and a health
  // check restarted the unit. Two things changed. The decoding and encoding
  // now run on a worker thread (see `runImageWarmup`), so a warming process
  // stays responsive to everything except serving pages it has not warmed
  // for. And
  // a zero-downtime deploy overlaps releases on one port via SO_REUSEPORT —
  // which is exactly why binding early is wrong now. The moment this process
  // binds, the kernel starts giving it real visitors, and it was taking them
  // before it could answer: the previous release was still up and perfectly
  // able to serve, and roughly half the traffic went to the instance that
  // could not.
  //
  // Not binding is the only way to refuse that traffic. An unbound instance
  // simply is not in the kernel's rotation, so every request goes to the
  // release that can serve it, and this one joins when it is ready.
  //
  // What makes it safe is that nothing now concludes "dead" from "not yet
  // listening": the deploy polls for a served response rather than asking
  // once, and the liveness probe allows three misses a minute apart.
  //
  // Up to a budget. A cold variant cache re-encodes every raster, and a
  // release that is still encoding when its deploy's window closes is a
  // failed deploy -- the old release keeps serving and this one is thrown
  // away having done nothing wrong but start without a cache. After the budget
  // the pass keeps going behind the bind, and requests degrade exactly as
  // they do in development: a bounded grace, then the fallbacks.
  if (production) {
    const warmupStartedAt = performance.now()
    const warmup = runImageWarmup()
    const bound = await settleWithin(warmup, imageWarmupBindBudgetMs)
    if (!bound) {
      console.warn(
        `[stx] image warm-up still running after ${formatSeconds(imageWarmupBindBudgetMs)}; `
        + `binding now and finishing it in the background. Images fall back to the original files `
        + `until it completes. A cold image cache (first deploy, a cleared STX_IMAGE_CACHE_DIR, an `
        + `encoder upgrade) is the usual cause; the next start reuses what this one encodes.`,
      )
      void warmup.then(() => {
        console.log(`[stx] image warm-up finished after ${formatSeconds(performance.now() - warmupStartedAt)}`)
      })
    }
  }

  /**
   * Bind the request handler on a port. The public listener and the private
   * one a production start warms its pages through share this, so a warm-up
   * request takes exactly the path a visitor's does.
   */
  function listen(listenPort: number, reusePort: boolean, hostname?: string): ReturnType<typeof bunServe> {
    return bunServe({
      port: listenPort,
      ...(options.maxRequestBodySize === undefined ? {} : { maxRequestBodySize: options.maxRequestBodySize }),
      ...(hostname ? { hostname } : {}),
      // SO_REUSEPORT opt-in for zero-downtime deploy overlaps — see the
      // ServeOptions doc.
      reusePort,
      // Disable Bun's per-request idle timeout. The HMR SSE stream is the
      // primary case — it sits open for the lifetime of the dev session
      // and the default 10s idle kills it with
      // `ERR_INCOMPLETE_CHUNKED_ENCODING`. Other long-lived dev requests
      // (debug websockets, slow downloads) benefit too. A dev server has
      // no good reason to enforce request timeouts. In production it is the
      // time an answer may take, and this server also proxies the API: 30s
      // cut off an upload or an import the API was still working on, so it
      // is the API server's own 120.
      idleTimeout: production ? 120 : 0,
      error(error) {
        if (error instanceof RenderAdmissionError) {
          return new Response(error.message, {
            status: error.status,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
              ...(error.status === 503 && { 'Retry-After': String(error.retryAfterSeconds) }),
            },
          })
        }
        // Fatal render/validation failures must not fall back to Bun's
        // development error response, which can expose paths and source.
        console.error('[stx] Request failed:', error)
        return new Response('<h1>Internal Server Error</h1><p>An error occurred while processing your request.</p>', {
          status: 500,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        })
      },
      async fetch(req, server) {
        const malformed = malformedRequestResponse(req)
        if (malformed)
          return malformed

        const documentUrl = new URL(req.url)

        const scopedDomainHost = hasScopedDomain ? requestHost(req) : undefined
        if (scopedDomainHost && !isDomainRequestAllowed(scopedDomainHost, new URL(req.url).pathname, req, domainRoutes))
          return new Response('Not Found', { status: 404 })

        // What the page warm-up did, before anything that could wait on it,
        // route or redirect it: a deploy reads this to know whether the
        // release it just bound is warm.
        if (pageWarmup.report && (req.method === 'GET' || req.method === 'HEAD') && new URL(req.url).pathname === PAGE_WARMUP_REPORT_PATH)
          return Response.json(pageWarmupReport(), { headers: { 'Cache-Control': 'no-store' } })

        // See `awaitImageWarmup`: the port is already bound, and this is
        // where the wait belongs — before anything renders, not before
        // anything listens. Bounded, because answering beats answering with
        // placeholders, and returns undefined once warm so the steady-state
        // request does not even await.
        const warmup = awaitImageWarmup()
        if (warmup)
          await warmup

        // Compression at the boundary, so it covers all thirty-nine exits from
        // this handler rather than the one that happens to converge. Hot reload
        // streams over text/event-stream, which compressResponse never buffers.
        let compression: { quality: number } | undefined
        return compressResponse(req, await (async () => {
          // Domain routes first, before anything else reads the path: the
          // root of a routed host is that page, for every step below —
          // middleware, onRequest, the route table — exactly as if its own
          // path had been asked for. See domain-routes.ts.
          if (domainRoutes.length) {
            const original = new URL(req.url)
            const host = scopedDomainHost ?? requestHost(req)
            const routed = resolveDomainRoute(host, original.pathname, domainRoutes)
            if (routed) {
              original.pathname = routed
              const headers = new Headers(req.headers)
              headers.set('x-stx-domain-route', host)
              req = new Request(original, { headers, method: req.method, body: req.body, redirect: req.redirect, duplex: 'half' } as RequestInit)
            }
            // Another page on a host whose route names where the rest of
            // the site lives: send the visitor there, so they browse (and
            // sign in) on one origin. Assets, /api and public files stay.
            else if (req.method === 'GET' || req.method === 'HEAD') {
              const staysHere = (pathname: string): boolean => {
                return pathname.startsWith('/api/') || pathname.startsWith('/_stx/') || pathname.startsWith('/.well-known/')
                  || isStaticAssetPath(pathname) || publicFileExists(pathname, publicDir)
              }
              const location = resolveDomainElsewhere(host, original.pathname, original.search, domainRoutes, staysHere)
              if (location) {
                // The client router cannot follow a cross-origin redirect
                // (its X-STX-Router header makes the follow fail CORS), so
                // it is told where to go in a header it can read, and goes
                // there itself. Everyone else gets the redirect.
                if (req.headers.get(SPA_NAV_HEADER) === 'true')
                  return new Response(null, { status: 200, headers: { 'X-STX-Location': location, 'Cache-Control': 'no-store', 'Vary': SPA_NAV_HEADER } })
                return new Response(null, { status: 301, headers: { Location: location } })
              }
            }
          }

          const url = new URL(req.url)
          let path = url.pathname

          // Dev proxy — forward matching paths to a backend before any routing.
          // Configured (Vite-style) in stx.config.ts:
          //   server: { proxy: { '/api': 'http://localhost:8000' } }
          // or per-rule: { '/api': { target, changeOrigin?, rewrite? } }.
          // Keys are matched by path prefix; the full path+query is forwarded
          // (or `rewrite(path)` when given). Lets an stx app talk to a separate
          // API server in dev without CORS — the parity gap vs Nuxt's
          // `vite.server.proxy` / `nitro.devProxy`.
          const proxyRules = (stxConfig as any).server?.proxy as
          | Record<string, string | { target: string, changeOrigin?: boolean, rewrite?: (p: string) => string }>
          | undefined
          if (proxyRules) {
            for (const [prefix, rule] of Object.entries(proxyRules)) {
              if (path !== prefix && !path.startsWith(prefix))
                continue
              const ruleCfg = typeof rule === 'string' ? { target: rule } : rule
              const outPath = ruleCfg.rewrite ? ruleCfg.rewrite(path) : path
              const target = new URL(ruleCfg.target)
              const outUrl = new URL(outPath + url.search, target)
              const headers = new Headers(req.headers)
              if (ruleCfg.changeOrigin !== false)
                headers.set('host', target.host)
              try {
                return await fetch(outUrl, {
                  method: req.method,
                  headers,
                  body: req.body,
                  redirect: 'manual',
                  ...(req.body ? { duplex: 'half' } : {}),
                } as RequestInit)
              }
              catch (err) {
                return new Response(`[stx dev proxy] ${prefix} → ${ruleCfg.target} failed: ${err instanceof Error ? err.message : String(err)}`, { status: 502 })
              }
            }
          }

          // i18n: detect + strip locale prefix BEFORE any other routing
          // decision so downstream sees the unprefixed path. Records the
          // resolved locale so the post-render translation pass below uses
          // the right table. /api/** and other non-page routes pass through
          // because the prefix wouldn't match them.
          //
          // Capture the socket peer before rebuilding `req` because Bun's
          // `server.requestIP()` only recognizes the original Request instance.
          let requestServer: ServeServer = server
          const originalReq = req
          let capturedPeer: ReturnType<ServeServer['requestIP']> | undefined
          const withPreservedPeer = (rewrittenReq: Request): ServeServer => {
            if (capturedPeer === undefined) {
              try {
                capturedPeer = server.requestIP(originalReq)
              }
              catch {
                capturedPeer = null
              }
            }
            return new Proxy(server, {
              get(target, prop, receiver) {
                if (prop === 'requestIP') {
                  return (candidate: Request) => {
                    const direct = target.requestIP(candidate)
                    if (direct)
                      return direct
                    return candidate === rewrittenReq ? (capturedPeer ?? null) : null
                  }
                }
                const value = Reflect.get(target, prop, receiver)
                return typeof value === 'function' ? value.bind(target) : value
              },
            })
          }

          let i18nLocale: string | null = null
          if (i18nConfig && !url.pathname.startsWith('/api/')) {
            const stripped = localeFromPath(url.pathname)
            i18nLocale = stripped.locale
            if (stripped.path !== url.pathname) {
              // Rewrite the Request so downstream routing (route table,
              // discoverFiles, page resolution) sees the unprefixed path.
              const rewritten = new URL(req.url)
              rewritten.pathname = stripped.path
              const headers = new Headers(req.headers)
              headers.set('x-stx-locale', stripped.locale)
              req = new Request(rewritten, { headers, method: req.method, body: req.body, redirect: req.redirect, duplex: 'half' } as RequestInit)
              requestServer = withPreservedPeer(req)
              path = stripped.path
            }
            else if (i18nLocale) {
              const headers = new Headers(req.headers)
              headers.set('x-stx-locale', i18nLocale)
              req = new Request(req, { headers })
              requestServer = withPreservedPeer(req)
            }
          }

          // Wrap the rest of the handler in an IIFE so we can post-process
          // its Response (translation pass) at a single exit point. When
          // i18n is disabled, the IIFE body is the original handler 1:1
          // and `applyI18nToResponse` returns the response untouched.
          // Declared outside the IIFE so the response step below can attach the
          // same token the render embedded.
          let mintedCsrfToken: string | null = null
          let servedPublicFile = false

          const _i18nResp: Response = await (async (): Promise<Response> => {
            activeServeSearch = url.search
            activeServeHost = req.headers.get('host') || ''
            activeServeCookieHeader = req.headers.get('cookie') || ''
            activeServeCookies = parseCookies(req)
            activeServeIp = resolveClientAddress(req, requestServer)

            // A CSRF token the page can embed, minted before the render.
            //
            // The usual pattern seeds this cookie on the way *out*, which
            // works for a single-page app: it reads the cookie and echoes the
            // header on its next request. It is too late for a server-rendered
            // page with forms in it. The page is what has to embed the token,
            // and on a visitor's very first request it renders before any
            // cookie exists - so its forms carry nothing and their first
            // submit is rejected. That is the submit most likely to belong to
            // somebody trying the application for the first time.
            //
            // Minted here, put into the cookies the render reads, and attached
            // to the response below - the same value in both places, because
            // two independent tokens fail exactly like having none and are far
            // harder to see.
            mintedCsrfToken = csrfTokenToMint(req, activeServeCookies)
            if (mintedCsrfToken)
              activeServeCookies[CSRF_COOKIE] = mintedCsrfToken
            // Immutable-per-request snapshot threaded down to the render.
            // The singletons above can be reset by a concurrent request's
            // `finally` while this render is suspended at an await; this
            // object cannot (stacksjs/stacks#1967).
            const reqCtx: ServeRequestContext = {
              url: req.url,
              path,
              search: activeServeSearch,
              host: activeServeHost,
              cookieHeader: activeServeCookieHeader,
              cookies: activeServeCookies,
              ip: activeServeIp,
              locale: i18nLocale,
              params: {},
              method: (req.method || 'GET').toUpperCase(),
              request: req,
            }
            const renderStartedAt = performance.now()
            try {

              // Handle CORS preflight
              if (req.method === 'OPTIONS') {
                // API proxies own their CORS policy. Their onRequest response
                // must reach the browser before the generic STX asset policy.
                const hookResult = await options.onRequest?.(req, requestServer)
                if (hookResult instanceof Response)
                  return hookResult
                return new Response(null, { headers: corsHeaders })
              }

              // ── HMR event stream ────────────────────────────────────────────
              // The injected HMR client (see `HMR_CLIENT_SCRIPT` below) opens an
              // EventSource against this URL on every page load. We keep the
              // controller around and the file watcher pushes `data: …` lines into
              // every connected stream when a source file changes. The browser
              // either does `location.reload()` or swaps `<link rel=stylesheet>`
              // hrefs in place — see the client below for which.
              if (path === '/_stx/hmr') {
                if (production)
                  return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })

                let controller: ReadableStreamDefaultController<Uint8Array> | undefined
                let keepalive: ReturnType<typeof setInterval> | undefined
                const stream = new ReadableStream<Uint8Array>({
                  start(c) {
                    controller = c
                    hmrClients.add(c)
                    // Initial line — proves the connection is live to the browser
                    // and gives the readyState a definite "open" before any change.
                    c.enqueue(hmrEncoder.encode(`data: {"type":"connected","version":${hmrVersion}}\n\n`))
                    // Replay the current build errors. On a full page load the
                    // response is sent before this EventSource exists, so a
                    // broadcast alone reaches only the PREVIOUS page's
                    // connection — the overlay would never appear on the very
                    // load that failed, which is the one that matters.
                    if (currentBuildErrors.length > 0) {
                      c.enqueue(hmrEncoder.encode(
                        `data: ${JSON.stringify({ type: 'build-error', errors: currentBuildErrors })}\n\n`,
                      ))
                    }
                    // Keepalive ping. Without traffic, the stream idles and gets
                    // killed by Bun.serve's `idleTimeout` (default 10s) or a reverse
                    // proxy's read timeout — the browser then sees
                    // `ERR_INCOMPLETE_CHUNKED_ENCODING` and falls into a reconnect
                    // loop that mostly hides the HMR being broken. The ping MUST fire
                    // faster than the shortest such timeout: 15s was longer than Bun's
                    // 10s default, so the connection died before the first ping ever
                    // arrived. 5s comfortably beats Bun's 10s and typical proxy (rpx,
                    // nginx) read timeouts. The leading `:` is SSE comment syntax
                    // (ignored by the EventSource API) and costs nothing.
                    keepalive = setInterval(() => {
                      try { c.enqueue(hmrEncoder.encode(': keepalive\n\n')) }
                      catch { /* stream closed — cancel handler clears the timer */ }
                    }, 5_000)
                  },
                  cancel() {
                    if (keepalive) clearInterval(keepalive)
                    if (controller) hmrClients.delete(controller)
                  },
                })
                return new Response(stream, {
                  headers: {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                    'X-Accel-Buffering': 'no', // proxies (rpx, nginx) — don't buffer
                  },
                })
              }

              // Shared STX client assets. Serve mode references these from
              // every rendered document instead of inlining the same runtime
              // and router payload on every page, by content hash, so a
              // release reaches browsers and CDNs on the next page load
              // (see sharedScriptCacheControl). The unhashed and stale-hash
              // URLs still answer with the current script, for HTML
              // rendered before this or before the last deploy.
              // A page's module bundle, linked by content hash
              // (registerServeModuleBundle): the same bytes forever under
              // its URL, so cached immutably.
              const moduleBundle = path.match(MODULE_BUNDLE_PATH)
              if (moduleBundle) {
                const stx = await stxModule
                const content = stx.getServeModuleBundle(moduleBundle[1])
                if (content === undefined)
                  return new Response('/* stx: unknown module bundle */', { status: 404, headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders } })
                const etag = `"${moduleBundle[1]}"`
                const headers = {
                  'Content-Type': 'application/javascript; charset=utf-8',
                  'Cache-Control': 'public, max-age=31536000, immutable',
                  'ETag': etag,
                  ...corsHeaders,
                }
                if (req.headers.get('if-none-match') === etag)
                  return new Response(null, { status: 304, headers })
                if (req.method === 'HEAD')
                  return new Response(null, { headers })
                return new Response(content, { headers })
              }

              const sharedScript = path.match(SHARED_SCRIPT_PATH)
              if (sharedScript) {
                const stx = await stxModule
                const kind = sharedScript[1] as 'runtime' | 'router'
                const requestedHash = sharedScript[2]
                let content: string | undefined
                let hash: string | undefined
                if (requestedHash && typeof stx.servedClientAssetContent === 'function') {
                  content = stx.servedClientAssetContent(kind, requestedHash)
                  if (content === undefined && kind === 'runtime' && stxConfig.debug !== true && typeof stx.getServeLeanRuntimeAsset === 'function') {
                    const lean = stx.getServeLeanRuntimeAsset()
                    if (lean.hash === requestedHash)
                      content = lean.content
                  }
                  if (content !== undefined)
                    hash = requestedHash
                }
                if (content === undefined || hash === undefined) {
                  const asset = await stx.getServeClientAsset(
                    kind,
                    kind === 'runtime' && stxConfig.debug === true,
                  )
                  content = asset.content
                  hash = asset.hash
                }
                const etag = `"${hash}"`
                const headers = {
                  'Content-Type': 'application/javascript; charset=utf-8',
                  'Cache-Control': sharedScriptCacheControl(requestedHash, hash),
                  'ETag': etag,
                  ...corsHeaders,
                }
                if (req.headers.get('if-none-match') === etag)
                  return new Response(null, { status: 304, headers })
                if (req.method === 'HEAD')
                  return new Response(null, { headers })
                return new Response(content, { headers })
              }

              // Responsive images generated for serve mode. SSG writes the
              // same URL namespace into dist; a dynamic production server has
              // no dist directory, so it prepares the catalog in framework
              // state and serves those content-addressed files directly.
              // Keep this ahead of application hooks and catch-all routes:
              // framework-owned assets must not be intercepted by either.
              if ((req.method === 'GET' || req.method === 'HEAD') && path.startsWith('/_stx/images/')) {
                let decodedPath: string
                try {
                  decodedPath = decodeURIComponent(path.slice('/_stx/images/'.length))
                }
                catch {
                  return new Response('Invalid image path', { status: 400 })
                }

                if (!decodedPath || decodedPath.includes('\0'))
                  return new Response('Invalid image path', { status: 400 })

                const resolvedPath = nodePath.resolve(imageDeliveryRoot, decodedPath)
                if (!resolvedPath.startsWith(`${imageDeliveryRoot}${nodePath.sep}`))
                  return new Response('Invalid image path', { status: 400 })

                try {
                  const file = Bun.file(resolvedPath)
                  if (await file.exists()) {
                    const stat = await file.stat().catch(() => null)
                    if (stat && !stat.isDirectory()) {
                      const headers = {
                        'Content-Type': staticContentType(resolvedPath),
                        'Cache-Control': 'public, max-age=31536000, immutable',
                        ...corsHeaders,
                      }
                      return req.method === 'HEAD'
                        ? new Response(null, { headers })
                        : new Response(file, { headers })
                    }
                  }
                }
                catch {
                  // Missing or unreadable generated file — return a real 404
                  // instead of letting an application catch-all render HTML.
                }
                return new Response('Image not found', { status: 404 })
              }

              // The store bundle on its own, for store HMR (#1877 ask 4). It is
              // normally inlined into the page; the HMR client needs it as a
              // standalone fetch so an edit can be applied without a reload.
              // No-store: the whole point is that it changed.
              // The app's offline worker (`offline` in the stx config). Served
              // fresh every time: a new build is a new worker, and the browser
              // only checks for one when this file changes.
              if (path === '/_stx/sw.js' && (stxConfig as { offline?: { enabled?: boolean } }).offline?.enabled) {
                const stx = await stxModule
                await discoverFiles()
                return new Response((stx as any).generateOfflineWorker((stxConfig as any).offline, getBuildId(), [...(discoveredPagePaths ?? [])]), {
                  headers: {
                    'Content-Type': 'text/javascript; charset=utf-8',
                    'Cache-Control': 'no-cache',
                    'Service-Worker-Allowed': '/',
                  },
                })
              }
              if (path === '/_stx/stores.js') {
                const stx = await stxModule
                const code = typeof (stx as any).getStoreScript === 'function'
                  ? await (stx as any).getStoreScript()
                  : null
                return new Response(code ?? '', {
                  status: code === null ? 404 : 200,
                  headers: {
                    'Content-Type': 'application/javascript; charset=utf-8',
                    'Cache-Control': 'no-store',
                    ...corsHeaders,
                  },
                })
              }

              const cssAsset = path.match(/^\/_stx\/css\.([a-f0-9]{16})\.css$/)
              if (cssAsset) {
                const stx = await stxModule
                const content = stx.getCssServeAsset(cssAsset[1]!)
                if (content === undefined)
                  return new Response('Css asset not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
                // These bytes were fixed at build time. The compressed-body
                // cache can reuse the denser representation across requests.
                if (builtCssHashes?.has(cssAsset[1]!)) compression = { quality: 11 }
                const headers = {
                  'Content-Type': 'text/css; charset=utf-8',
                  'Cache-Control': 'public, max-age=31536000, immutable',
                  ...corsHeaders,
                }
                if (req.method === 'HEAD')
                  return new Response(null, { headers })
                return new Response(content, { headers })
              }

              // Custom onRequest handler — short-circuits if a Response is
              // returned. A plain-object return is merged into the request
              // context instead, giving the hook a race-free way to hand
              // state (auth cookies, locale, a user object, ...) to
              // `<script server>` blocks — see the onRequest option docs.
              if (options.onRequest) {
                const hookResult = await options.onRequest(req, requestServer)
                if (hookResult instanceof Response)
                  return hookResult
                if (hookResult && typeof hookResult === 'object')
                  Object.assign(reqCtx, hookResult)
              }

              // ── Page middleware pipeline ────────────────────────────────────
              //
              // Resolves the named middleware for this route (global +
              // page-declared + extra `auth.protectedPaths`), expands any
              // middleware groups, then runs the handlers in order. The first
              // one that returns a `Response` short-circuits the chain — the
              // same shape Laravel's `handle($request, $next)` produces.
              // Discovery also rebuilds middleware ownership. Resolve it before
              // checking guards so removing an override cannot expose a guarded
              // framework fallback for the first request after invalidation.
              await discoverFiles()
              const route = resolveRouteMiddleware(path)
              const extraNames = extraProtectedPrefixes.some(p => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`))
                ? ['auth']
                : []
              const requested = [...globalMiddlewareNames, ...route.names, ...extraNames]
              if (requested.length > 0) {
                const expanded = expandMiddlewareNames(requested)
                const cookies = parseCookies(req)
                const ctx: MiddlewareContext = {
                  path,
                  url,
                  params: route.params,
                  cookies,
                  redirect: (to, status = 302) => {
                    const sep = to.includes('?') ? '&' : '?'
                    const next = encodeURIComponent(path + (url.search || ''))
                    return new Response(null, {
                      status,
                      headers: { Location: `${to}${sep}next=${next}` },
                    })
                  },
                }
                const middlewareResponse = await runPageMiddleware({
                  request: req as MiddlewareRequest,
                  context: ctx,
                  entries: expanded,
                  registry: middlewareRegistry,
                  prepareRequest: options.prepareMiddlewareRequest,
                })
                if (middlewareResponse)
                  return middlewareResponse
              }
              // Silence the `redirectWithNext` helper unused-warning — kept
              // around as part of the public-ish surface for callers that
              // want the same shape from a custom onRequest hook.
              void redirectWithNext

              // Custom route handlers — matched by exact path
              if (options.routes && Object.hasOwn(options.routes, path)) {
                const routeHandler = options.routes[path]
                if (routeHandler) {
                  return routeHandler(req)
                }
              }

              const deferredFragment = fragmentStore?.respond(req, documentUrl)
              if (deferredFragment) return deferredFragment

              // Serve async components — renders a component and returns HTML fragment
              if (path.startsWith('/_stx/component/')) {
                let componentName: string
                try {
                  componentName = decodeURIComponent(path.slice('/_stx/component/'.length))
                }
                catch {
                  return new Response('Invalid component name', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
                }
                if (componentName) {
                  if (!ASYNC_COMPONENT_NAME_RE.test(componentName)) {
                    return new Response('Invalid component name', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
                  }
                  try {
                    const { processDirectives, defaultConfig } = await stxModule
                    const componentTemplate = `<${componentName} />`
                    const componentOpts = {
                      ...defaultConfig,
                      ...(componentsDir && { componentsDir }),
                      ...(layoutsDir && { layoutsDir }),
                      ...(fallbackLayoutsDir && { fallbackLayoutsDir }),
                      ...(fallbackComponentsDir && { fallbackComponentsDir }),
                      ...(additionalComponentsDirs && { additionalComponentsDirs }),
                      ...(partialsDir && { partialsDir }),
                      autoShell: false,
                    }
                    const html = await renderAdmission.run(
                      () => processDirectives(componentTemplate, {}, `${componentsDir}/${componentName}.stx`, componentOpts, new Set()),
                      req.signal,
                      await renderAdmission.priorityOf(req),
                      req,
                    )
                    return new Response(html, {
                      headers: { 'Content-Type': 'text/html; charset=utf-8' },
                    })
                  }
                  catch (e: any) {
                    if (e instanceof RenderAdmissionError)
                      throw e
                    return new Response(`<div class="stx-async-error">${escapeHtml(String(e?.message ?? 'Component render failed'))}</div>`, {
                      status: 500,
                      headers: { 'Content-Type': 'text/html; charset=utf-8' },
                    })
                  }
                }
              }

              // Handle API routes for data operations
              if (path.startsWith('/api/data/') && req.method === 'POST') {
                try {
                  const tableName = path.replace('/api/data/', '').split('/')[0]
                  if (!tableName) {
                    return new Response(JSON.stringify({ error: 'Table name required' }), {
                      status: 400,
                      headers: { 'Content-Type': 'application/json', ...corsHeaders },
                    })
                  }

                  // Validate table name to prevent SQL injection (allow only alphanumeric and underscores)
                  if (!/^[a-zA-Z_]\w*$/.test(tableName)) {
                    return new Response(JSON.stringify({ error: 'Invalid table name' }), {
                      status: 400,
                      headers: { 'Content-Type': 'application/json', ...corsHeaders },
                    })
                  }

                  const body = await req.json()

                  // Import bun:sqlite for database operations
                  const { Database } = await import('bun:sqlite')
                  const dbPath = nodePath.resolve(process.cwd(), 'database/stacks.sqlite')
                  const db = new Database(dbPath)

                  try {
                    // Get column info to validate fields (table name validated above)
                    const tableInfo = db.query(`PRAGMA table_info("${tableName}")`).all() as Array<{ name: string, type: string, notnull: number, dflt_value: unknown }>
                    const validColumns = tableInfo.map((c: any) => c.name).filter((n: string) => n !== 'id' && n !== 'created_at' && n !== 'updated_at')

                    // Build INSERT query with only valid columns that have values
                    const columns: string[] = []
                    const placeholders: string[] = []
                    // Typed as what sqlite actually accepts. `unknown[]` does
                    // not satisfy `run(...)`, and widening it there would only
                    // move the same question to runtime.
                    const values: SQLQueryBindings[] = []

                    for (const col of validColumns) {
                      if (body[col] !== undefined && body[col] !== '') {
                        columns.push(col)
                        placeholders.push('?')
                        values.push(body[col])
                      }
                    }

                    // Add timestamps
                    const now = new Date().toISOString()
                    if (tableInfo.some((c: any) => c.name === 'created_at')) {
                      columns.push('created_at')
                      placeholders.push('?')
                      values.push(now)
                    }
                    if (tableInfo.some((c: any) => c.name === 'updated_at')) {
                      columns.push('updated_at')
                      placeholders.push('?')
                      values.push(now)
                    }

                    if (columns.length === 0) {
                      return new Response(JSON.stringify({ error: 'No valid fields provided' }), {
                        status: 400,
                        headers: { 'Content-Type': 'application/json', ...corsHeaders },
                      })
                    }

                    const query = `INSERT INTO "${tableName}" (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`
                    const stmt = db.prepare(query)
                    const result = stmt.run(...values)

                    return new Response(JSON.stringify({
                      success: true,
                      id: result.lastInsertRowid,
                      message: 'Record created successfully',
                    }), {
                      status: 201,
                      headers: { 'Content-Type': 'application/json', ...corsHeaders },
                    })
                  }
                  catch (error: any) {
                    console.error('API Error:', error)
                    return new Response(JSON.stringify({
                      error: error.message || 'Failed to create record',
                    }), {
                      status: 500,
                      headers: { 'Content-Type': 'application/json', ...corsHeaders },
                    })
                  }
                  finally {
                    db.close()
                  }
                }
                catch { /* outer try — errors handled by inner catch */ }
              }

              // Fingerprinted public URLs are virtual files. Resolve them
              // before a dynamic page can claim their paths.
              if (req.method === 'GET' || req.method === 'HEAD') {
                const fingerprinted = publicAssets?.respond(path, req.method === 'HEAD')
                if (fingerprinted) return fingerprinted
              }

              // Normalize path
              if (path === '/index')
                path = '/'

              // Redirect root to /home if no index exists (dashboard pattern).
              // The index's render is the answer when there is one: asking
              // whether it exists by rendering it, then rendering it again
              // below, ran every server script on "/" twice per request and
              // threw the first page away.
              let rendered: string | null | undefined
              if (path === '/') {
                rendered = await getRoute('/', reqCtx)
                if (!rendered) {
                  // Try /home as default landing page
                  const homeContent = await getRoute('/home', reqCtx)
                  if (homeContent) {
                    return new Response(null, {
                      status: 302,
                      headers: {
                        'Location': '/home',
                        ...corsHeaders,
                      },
                    })
                  }
                }
              }

              // Try to serve the requested page (lazy load on demand)
              if (rendered === undefined)
                rendered = await getRoute(path, reqCtx)

              // A page action asked for a redirect (#1847). 303 rather than 302:
              // it is the status that tells the browser to follow up with a GET,
              // so the POST is not repeated on reload or Back — the whole point
              // of the POST/redirect/GET shape a form action exists to support.
              if (reqCtx.actionRedirect) {
                // Built by the shared helper rather than a second literal:
                // this copy had already drifted, missing the
                // `Cache-Control: no-store` the production one sets, so a
                // redirect answering a submission was cacheable in dev only.
                // Page headers travel with the redirect too (#1943). This
                // path dropped them in dev as well as production, so unlike
                // the rest of that issue it was not a divergence — it was
                // missing on both sides, and fixing only production would
                // have created one.
                const redirectResponse = actionRedirectResponse(reqCtx.actionRedirect, reqCtx.actionCookies, reqCtx.responseHeaders)
                for (const [key, value] of Object.entries(corsHeaders))
                  redirectResponse.headers.set(key, value)
                return redirectResponse
              }

              if (rendered) {
                const content = serveCssGroups && req.method !== 'HEAD'
                  ? (await stxModule).reuseServeCssGroup(rendered, serveCssGroups, stxConfig.csp)
                  : rendered
                const responseStatus = reqCtx.responseStatus ?? 200
                // SPA navigation: return only <main> content as fragment
                const isSpaNav = req.headers.get(SPA_NAV_HEADER) === 'true'
                // The router says which layout its page is on. A page on another
                // layout cannot be swapped in as a fragment, so it is answered
                // with the document now: the router used to take the fragment,
                // see the layout change and ask again, and the page was rendered
                // twice for one click (two 1.25 MB renders and two data lookups
                // on one app). A router that says nothing keeps the old answer.
                let layoutAcross: LayoutMetadata | null = null
                if (isSpaNav) {
                  const routerHas = layoutTheRouterHas(req.headers)
                  if (routerHas) {
                    const page = extractLayoutMetadata(content)
                    const group = (i18nConfig && i18nLocale) ? `i18n:${i18nLocale}` : page.group
                    if (layoutChanges(routerHas, { layout: page.layout, group }))
                      layoutAcross = { layout: page.layout, group }
                  }
                }
                if (isSpaNav && !layoutAcross && !routerDisabledForDocument(content)) {
                  // Detect layout from rendered content — extract @extends layout name.
                  // If layout differs from the referrer's layout, return full HTML (not
                  // fragment) so the router does a full document swap instead of just
                  // swapping <main>.
                  //
                  // Read through the SHARED helper rather than a local regex, because the
                  // router client decides "did the layout change?" by comparing what these
                  // headers say against what it reads off the live document, and the two
                  // sides have to name the no-layout case identically. This used to report
                  // `default` for a page with no layout while the client, finding no
                  // `<meta name="stx-layout">` at all, called the same state `app` — so
                  // every @nolayout page (one that writes its own <html>) looked like a
                  // layout change on EVERY navigation. The router fetched the fragment,
                  // concluded the group had changed, fetched the whole page again and
                  // full-reloaded: SPA routing silently off, two requests per click, and
                  // the discarded fragment fetch landing on the page's own url — which is
                  // what a CDN in front of it then cached (stacksjs/stx#1958).
                  const layoutMetadata = extractLayoutMetadata(content)
                  const pageLayout = layoutMetadata.layout
                  // Locale switches must report `i18n:<code>` so the router does a full-body
                  // swap (nav/footer translations live outside <main>). `applyI18nToResponse`
                  // injects the same meta after render; headers here must match.
                  const pageLayoutGroup = (i18nConfig && i18nLocale)
                    ? `i18n:${i18nLocale}`
                    : layoutMetadata.group

                  let fragment = content
                  let containerAttrs = ''
                  let mainContentStart = -1
                  let mainContentEnd = -1

                  // Extract styles from <head> AND body (Css CSS, page styles, @push('styles'))
                  // The router's doFragSwap injects these into <head> during SPA swap
                  const headStyles: string[] = []
                  const headMatch = content.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)
                  // A <style> inside a script is a string the script owns (a web
                  // component's shadow-DOM CSS, say), not a page style. Shipped as
                  // one, the router puts it in <head> and its bare `button` rule
                  // restyles every button in the document. Scan without scripts.
                  const withoutScripts = (html: string): string => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
                  if (headMatch) {
                    const headContent = withoutScripts(headMatch[1])
                    const styleRe = /<style\b[^>]*>[\s\S]*?<\/style>|<link\b[^>]*\bdata-css=(?:"(?:generated|group)"|'(?:generated|group)')[^>]*>/gi
                    for (const [markup] of headContent.matchAll(styleRe)) {
                      if (/^<link\b/i.test(markup)) {
                        headStyles.push(markup)
                        continue
                      }
                      if (markup.includes('data-css')) {
                        // Include Css utility CSS WITHOUT the Preflight reset.
                        // The initial page load already has Preflight — fragments only need
                        // new utility classes for the navigated page.
                        const cssContent = markup.replace(/<style[^>]*>/, '').replace(/<\/style>/, '')
                        // Strip everything before the first utility rule (after Preflight + CSS variables)
                        const hiddenRule = cssContent.indexOf('[hidden]')
                        if (hiddenRule !== -1) {
                          const afterPreflight = cssContent.indexOf('}', hiddenRule) + 1
                          const utilities = cssContent.slice(afterPreflight).trim()
                          if (utilities) {
                            headStyles.push(`<style data-css="fragment">${utilities}</style>`)
                          }
                        }
                        continue
                      }
                      headStyles.push(markup)
                    }
                  }

                  // Also extract styles that are siblings of <main> (from @push/@stack)
                  // These appear in the body but outside <main>, so they'd be lost in fragment extraction
                  // The container is resolved with the SAME selector the client
                  // uses, instead of being hardcoded to <main>. Configuring
                  // `router: { container: '[data-stx-content]' }` used to produce
                  // a <main>-shaped fragment that the client then injected
                  // somewhere else, duplicating the page chrome. See #1853.
                  const containerSelector = (stxConfig as any)?.router?.container || 'main'
                  const containerRegion = findContainerRegion(fragment, containerSelector)
                  const containerPath = new URL(req.url).pathname
                  if (!containerRegion && !warnedMissingContainer.has(containerPath)) {
                    // Previously this fell through silently and the WHOLE body
                    // shipped as the "fragment", which the client could not swap
                    // — so every link on the page did a full document load, at
                    // HTTP 200, with nothing said. The rule was structural and
                    // unenforced, so apps encoded it as prose in their layouts.
                    // Once per page: prefetches and every visit repeated it, and
                    // a log full of the same line hides the next new one.
                    warnedMissingContainer.add(containerPath)
                    console.warn(
                      `[stx] No SPA swap container matching "${containerSelector}" in ${containerPath}. `
                      + `SPA navigation is disabled for links on this page; the full document will load instead. `
                      + `Add a matching element, or point router.container at one this page has.`,
                    )
                  }
                  const mainOpenMatch = containerRegion
                    ? { 0: containerRegion.openTag, index: containerRegion.openIndex } as unknown as RegExpMatchArray
                    : null
                  const mainCloseIdx = containerRegion ? containerRegion.end : -1
                  if (mainOpenMatch && mainCloseIdx !== -1) {
                    // Look for styles between body start and <main> (e.g. from @stack('styles'))
                    const bodyMatch = content.match(/<body\b[^>]*>/i)
                    if (bodyMatch) {
                      const bodyStart = bodyMatch.index! + bodyMatch[0].length
                      const mainIdx = mainOpenMatch.index!
                      const beforeMain = withoutScripts(content.slice(bodyStart, mainIdx))
                      let bodyStyleMatch: RegExpExecArray | null
                      const bodyStyleRe = /<style\b[^>]*>[\s\S]*?<\/style>/gi
                      while ((bodyStyleMatch = bodyStyleRe.exec(beforeMain)) !== null) {
                        headStyles.push(bodyStyleMatch[0])
                      }
                    }

                    // Capture the destination <main>'s own attributes. The fragment
                    // carries only the container's INNER content, so a page whose
                    // layout lives on <main> itself (e.g. a <main> carrying
                    // flex, min-h-[100dvh] and centring utilities) would otherwise
                    // be injected into the persistent, attribute-less container and
                    // lose its layout entirely on SPA navigation. The router applies
                    // these to the container during the swap.
                    // Strip the resolved tag name, not a hardcoded `main` — the
                    // container can be any element now.
                    containerAttrs = mainOpenMatch[0]
                      .replace(new RegExp(`^<${containerRegion!.tagName}\\b`, 'i'), '')
                      .replace(/\/?>$/, '')
                      .trim()

                    // Extract only the <main> inner content (not sidebar, header, or layout)
                    const mainStart = mainOpenMatch.index! + mainOpenMatch[0].length
                    mainContentStart = mainStart
                    mainContentEnd = mainCloseIdx
                    fragment = fragment.slice(mainStart, mainCloseIdx).trim()
                  }
                  // Extract ALL page-specific scripts from the full page response.
                  // These may be in <head> or before </body> — outside <main>.
                  // Includes: setup functions (__stx_setup_), partial scope IIFEs,
                  // the dynamic route params, and the reactive bridge (initScope calls).
                  // Excludes: signals runtime IIFE, x-element runtime, router script.
                  const externalPageScripts = containerRegion ? externalScriptsOutsideContainer(content, containerRegion) : []
                  const pageSetupScripts: string[] = []
                  const pageSetupScriptOffsets = new Set<number>()
                  const appendOutsideMainScript = (match: RegExpExecArray): void => {
                    const offset = match.index
                    const insideMain = mainContentStart !== -1
                      && offset >= mainContentStart
                      && offset < mainContentEnd
                    if (insideMain || pageSetupScriptOffsets.has(offset))
                      return
                    // The layout chrome's own component scripts stay out: this
                    // fragment leaves the chrome in place, instance and bindings
                    // included, and running one again set up a second instance
                    // the markup never saw (#1958). A page component's script
                    // can sit out here too, when the layout wraps the container
                    // in a component; its root inside says it is the page's.
                    // Only with a container: without one every script counts as
                    // outside, the page's own instances too.
                    if (mainContentStart !== -1 && isChromeInstanceScript(content, match[0], mainContentStart, mainContentEnd))
                      return
                    pageSetupScriptOffsets.add(offset)
                    pageSetupScripts.push(match[0])
                  }
                  const cspRegistryRe = /<script\b[^>]*\bdata-stx-csp(?=\s|=|>)[^>]*>[\s\S]*?<\/script>/gi
                  let setupMatch: RegExpExecArray | null
                  while ((setupMatch = cspRegistryRe.exec(content)) !== null) {
                    appendOutsideMainScript(setupMatch)
                  }
                  const routeParamsRe = /<script\b[^>]*data-stx-route-params[^>]*>[\s\S]*?<\/script>/gi
                  while ((setupMatch = routeParamsRe.exec(content)) !== null) {
                    appendOutsideMainScript(setupMatch)
                  }
                  const allScriptRe = /<script\b[^>]*data-stx-scoped[^>]*>[\s\S]*?<\/script>/gi
                  while ((setupMatch = allScriptRe.exec(content)) !== null) {
                    const scriptContent = setupMatch[0]
                    // Skip the signals runtime (huge IIFE starting with early_mounts shim)
                    if (scriptContent.includes('__stx_early_mounts')) continue
                    // Skip the reactive bridge runtime definition when the incoming
                    // fragment has no x-data scopes or the shared layout chrome already
                    // carries x-data (meaning window.__stx_reactive is already live and
                    // re-running chrome initializers would reset chrome state). When
                    // only the fragment uses x-data, keep the bridge so navigating from
                    // a non-x-data page defines window.__stx_reactive before swap.
                    if (scriptContent.includes('data-stx-reactive') && scriptContent.includes('window.__stx_reactive')) {
                      const fragmentHasXData = fragment.includes('data-stx-xdata')
                      const chromeMarkup = mainContentStart !== -1
                        ? (content.slice(0, mainContentStart) + content.slice(mainContentEnd)).replace(/<script\b[\s\S]*?<\/script>/gi, '')
                        : ''
                      const chromeHasXData = chromeMarkup.includes('data-stx-xdata')
                      if (!fragmentHasXData || chromeHasXData) continue
                    }
                    appendOutsideMainScript(setupMatch)
                  }
                  // Also include reactive bridge initScope calls (they're in a separate script tag)
                  // eslint-disable-next-line no-super-linear-backtracking, regexp/no-super-linear-backtracking
                  const bridgeInitRe = /<script\b[^>]*data-stx-reactive[^>]*>(?![\s\S]*window\.__stx_reactive)[\s\S]*?<\/script>/gi
                  while ((setupMatch = bridgeInitRe.exec(content)) !== null) {
                    appendOutsideMainScript(setupMatch)
                  }

                  // Strip the signals runtime IIFE — keep only page-specific scripts
                  fragment = fragment.replace(
                    /<script data-stx-scoped>\s*;?\(function\(\)\s*\{[\s\S]*?<\/script>/g,
                    '',
                  )

                  // Clear stale _latestSetup from previous page, then append new page scripts
                  const clearStale = (stxConfig.csp?.enabled && stxConfig.csp.precompile) || content.includes('data-stx-csp')
                    ? ''
                    : `<script data-stx-page${stxConfig.csp?.useHashes ? '' : ' data-stx-csp-script'}>if(window.stx)window.stx._latestSetup=null;</script>`
                  const inlinePageScripts = pageSetupScripts.filter(script => !externalPageScripts.includes(script))
                  const componentFactoryScripts = inlinePageScripts.filter(script => script.includes('data-stx-component-factories'))
                  const trailingPageScripts = inlinePageScripts.filter(script => !script.includes('data-stx-component-factories'))
                  // Component instance calls can live inside <main>, while their
                  // request-scoped factory prelude is normally emitted in the
                  // document head. Keep the prelude ahead of fragment content so
                  // calls never run before the shared factory is registered.
                  fragment = `${pageHeadFragment(content)}${pageCssFragment(content)}${headStyles.join('\n')}\n${externalPageScripts.join('\n')}\n${componentFactoryScripts.join('\n')}\n${fragment}\n${clearStale}\n${trailingPageScripts.join('\n')}`

                  // Carry the page <title> (from the full page, before it was
                  // reduced to the <main> fragment) so the SPA router can keep
                  // document.title in sync on swap. URI-encoded for header safety.
                  // Decoded first: what comes out of the markup is escaped
                  // text, and document.title is assigned a string, so an
                  // `&amp;` left in here reaches the tab verbatim (#1893).
                  const titleMatch = content.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
                  const pageTitle = titleMatch ? decodeTitleEntities(titleMatch[1].trim()) : ''

                  // Whether the destination needs the signals runtime — read off
                  // the FULL page, since the runtime script lives in <head> and
                  // the fragment above is only the container's inner content.
                  // The router cannot work this out from the fragment: a page
                  // with reactive syntax but no setup function carries no marker
                  // at all inside <main> (stacksjs/stx#1827). Mirrors
                  // pageShipsSignalsRuntime in stx's runtime-injection.ts —
                  // inlined rather than imported because '@stacksjs/stx'
                  // resolves to dist here, which lags src.
                  const shipsRuntime = content.includes('data-stx-runtime')

                  // Same rule on the SPA path. A 200 here is worse than on a
                  // full load: the router swaps the failure into the live page
                  // and the user keeps navigating around a broken shell (#1854).
                  return new Response(fragment, {
                    status: isRenderFailure(content) ? 500 : responseStatus,
                    headers: {
                      'Content-Type': 'text/html; charset=utf-8',
                      'X-STX-Fragment': 'true',
                      'X-STX-Layout': pageLayout,
                      'X-STX-Layout-Group': pageLayoutGroup,
                      'X-STX-Runtime': shipsRuntime ? 'true' : 'false',
                      ...(pageTitle && { 'X-STX-Title': encodeURIComponent(pageTitle) }),
                      // Which build rendered this fragment. A watch-mode
                      // restart changes it, letting the router notice that the
                      // runtime already loaded in the page predates it (#1772).
                      [BUILD_ID_HEADER]: getBuildId(),
                      ...(containerAttrs && { 'X-STX-Container-Attrs': encodeURIComponent(containerAttrs) }),
                      // This url answers two different bodies depending on the
                      // request header above, so it has to say so. Without the
                      // `Vary`, a shared cache stores whichever it saw first
                      // and serves it to everyone: when that is the fragment,
                      // every visitor gets a headless page with no doctype,
                      // stylesheet or nav until the entry expires (#1958).
                      ...spaNavVaryHeaders(),
                      'Cache-Control': FRAGMENT_CACHE_CONTROL,
                      ...corsHeaders,
                      ...(reqCtx.renderCache && { 'Server-Timing': renderServerTiming(reqCtx.renderCache, performance.now() - renderStartedAt)! }),
                    },
                  })
                }
                // Strip duplicate signals runtime IIFEs from @extends pages.
                // The layout and page each generate a runtime — only the first is needed.
                // Match the IIFE by its unique start: (function(){'use strict';var cloakStyle
                // The code uses </scr'+'ipt> internally, so the first literal </script> is the real end.
                let cleaned = content
                if (content.includes('var cloakStyle')) {
                  let runtimeCount = 0
                  cleaned = content.replace(
                    /<script data-stx-scoped>\(function\(\)\{'use strict';var cloakStyle[\s\S]*?<\/script>/g,
                    (match) => {
                      runtimeCount++
                      return runtimeCount === 1 ? match : '' // keep first, drop duplicates
                    },
                  )
                }
                // A render failure is a 500, whatever status the page asked
                // for. Serving it as 200 is what made this invisible: the
                // response looked healthy to uptime checks and caches while
                // the body was an HTML comment (#1854).
                const pageRenderFailed = isRenderFailure(cleaned)
                if (pageRenderFailed) {
                  console.error(`[stx] render failed for ${new URL(req.url).pathname} — serving 500`)

                  // The body was still the blank failure comment. Mirror
                  // production-server.ts (#1722) and the /404 lookup below: if
                  // the app ships a /500 page, render THAT as the body so a
                  // visitor gets a real error page, not an empty one. Rendered
                  // once — getRoute produces a string, it does not re-enter this
                  // HTTP handler — and if the /500 page ITSELF fails to render,
                  // fall through to the marker body rather than loop.
                  for (const custom500 of ['/500', '/errors/500']) {
                    try {
                      const errorPage = usableErrorPage(await getRoute(custom500, reqCtx))
                      if (errorPage) {
                        const isProd = isProductionServe()
                        return new Response(isProd ? errorPage : injectHmrClient(errorPage), {
                          status: 500,
                          headers: {
                            'Content-Type': 'text/html; charset=utf-8',
                            'Cache-Control': 'no-store',
                            ...corsHeaders,
                          },
                        })
                      }
                    }
                    catch {
                      // Custom 500 render failed — try the next location, then
                      // fall through to the marker body below.
                    }
                  }
                }

                const pageHeaders = new Headers({
                  'Content-Type': 'text/html; charset=utf-8',
                  // The same url also answers a fragment (see the SPA branch
                  // above), so the document half declares the cache key too.
                  // Marking only the fragment leaves the mirror-image bug: a
                  // cache holding the document hands it back to the router,
                  // which swaps a whole <html> tree inside the container.
                  ...spaNavVaryHeaders(),
                  // `no-cache` forces revalidation on every navigation without
                  // blocking browser back/forward cache (bfcache). Keep
                  // `no-store` for 500 error pages and form-action redraws that
                  // set cookies.
                  'Cache-Control': (pageRenderFailed || (reqCtx.actionCookies?.length ?? 0) > 0) ? 'no-store' : 'no-cache',
                  ...htmlCorsHeaders,
                })
                // What the page asked for, last so it can correct the
                // defaults above: a page answering 301 needs its own
                // `Cache-Control`, and the whole point of the call is that
                // the page knows something this scope does not.
                for (const [name, value] of Object.entries(reqCtx.responseHeaders ?? {}))
                  pageHeaders.set(name, value)
                // A validation failure redraws the form, and that response is
                // the one that has to carry a rotated CSRF token or a cleared
                // session (#1927). `append`, since several are legitimate.
                for (const cookie of reqCtx.actionCookies ?? [])
                  pageHeaders.append('Set-Cookie', cookie)
                // Appended, so a page's own Server-Timing entries survive.
                const renderTiming = renderServerTiming(reqCtx.renderCache, performance.now() - renderStartedAt)
                if (renderTiming)
                  pageHeaders.append('Server-Timing', renderTiming)
                // The document a router asked for from another layout says
                // which layout it is, as a fragment would, and which build drew
                // it, so the router's skew check reads the same thing either way.
                if (layoutAcross) {
                  pageHeaders.set('X-STX-Layout', layoutAcross.layout)
                  pageHeaders.set('X-STX-Layout-Group', layoutAcross.group)
                  pageHeaders.set(BUILD_ID_HEADER, getBuildId())
                }

                const finalHtml = injectHmrClient(cleaned)
                const finalStatus = pageRenderFailed ? 500 : responseStatus
                const cacheControl = pageHeaders.get('Cache-Control') || ''
                if (
                  finalStatus === 200
                    && (req.method === 'GET' || req.method === 'HEAD')
                    && (reqCtx.actionCookies?.length ?? 0) === 0
                    && !/\bno-store\b/i.test(cacheControl)
                ) {
                  const etag = pageHeaders.get('ETag') ?? computeWeakEtag(finalHtml)
                  pageHeaders.set('ETag', etag)
                  if (ifNoneMatchMatches(req.headers.get('if-none-match'), etag)) {
                    return new Response(null, { status: 304, headers: pageHeaders })
                  }
                }

                return new Response(req.method === 'HEAD' ? null : finalHtml, {
                  status: finalStatus,
                  headers: pageHeaders,
                })
              }

              // Try an implicit HTML extension only for page-like paths.
              // Appending `.html` to a public asset request turns
              // `/images/favicon.svg` into `/images/favicon.svg.html`, which
              // is page-like again and lets a catch-all route shadow the
              // public file before the publicDir handler can serve it.
              if (!isStaticAssetPath(path)) {
                const contentWithExt = await getRoute(`${path}.html`, reqCtx)
                if (contentWithExt) {
                  return new Response(injectHmrClient(contentWithExt), {
                    status: reqCtx.responseStatus ?? 200,
                    headers: {
                      'Content-Type': 'text/html; charset=utf-8',
                      'Cache-Control': 'no-cache',
                      ...htmlCorsHeaders,
                    },
                  })
                }
              }

              // Try to serve build artifacts (chunk files, CSS, etc.) from the
              // state directory
              if (path.startsWith('/chunk-') || path.endsWith('.js') || path.endsWith('.css')) {
                // The state directory holds the last session's copy of
                // resources/assets. Refresh it before looking there, or an
                // edited stylesheet is served stale after a restart: this
                // lookup answered before the asset branch below ever copied
                // the current files (#2282).
                const isAsset = path.startsWith('/assets/') || path.startsWith('/resources/assets/')
                if (isAsset)
                  await ensureAssets()
                try {
                  const buildFile = Bun.file(stateDir(process.cwd(), path))
                  if (await buildFile.exists()) {
                    const ext = path.split('.').pop()?.toLowerCase()
                    const contentType = ext === 'css' ? 'text/css' : ext === 'js' ? 'application/javascript' : 'text/plain'

                    return new Response(buildFile, {
                      headers: {
                        'Content-Type': contentType,
                        // Build artifacts change during dev
                        'Cache-Control': isAsset ? staticCacheControl(path) : 'no-store',
                      },
                    })
                  }
                }
                catch {
                  // Continue to other handlers
                }
              }

              // Smart asset serving - Laravel-style path resolution
              // Supports both /assets/* and /resources/assets/* paths
              if (path.startsWith('/assets/') || path.startsWith('/resources/assets/')) {
                // Ensure assets are copied on first request
                await ensureAssets()
                let assetPathname: string
                try {
                  assetPathname = decodeURIComponent(path)
                }
                catch {
                  return new Response('Invalid asset path', { status: 400 })
                }

                if (!isSafeAssetPath(assetPathname))
                  return new Response('Invalid asset path', { status: 400 })

                for (const assetPath of assetRequestPaths(assetPathname)) {
                  try {
                    const filePath = nodePath.resolve(process.cwd(), `.${assetPath}`)
                    const file = Bun.file(filePath)

                    if (await file.exists()) {
                      // Determine content type based on file extension
                      const ext = getAssetExtension(assetPath)

                      if (isBundledAssetExtension(ext))
                        return bundleBrowserAsset(filePath, staticCacheControl(assetPath))

                      return new Response(file, {
                        headers: {
                          'Content-Type': staticContentType(assetPath),
                          // `no-store` in development: a kept stylesheet hid every edit
                          // under `resources/assets/` until a hard reload. A production
                          // server has no build stamping headers for it, so it says how
                          // long a file may be kept, as it does for `publicDir`.
                          'Cache-Control': staticCacheControl(assetPath),
                        },
                      })
                    }
                  }
                  catch {
                    // Continue to next path
                    continue
                  }
                }
              }

              // Static files from publicDir (Nuxt/Vite/Next/Astro convention).
              // Anything under publicDir is served at the corresponding URL path:
              //   public/images/hero.jpg → GET /images/hero.jpg
              //   public/robots.txt      → GET /robots.txt
              //   public/favicon.ico     → GET /favicon.ico
              //
              // This runs after API routes and the /assets/* legacy handler but
              // BEFORE the page router and 404 fallback, so a public file can never
              // shadow a stx page (e.g. public/about.html doesn't override pages/about.stx
              // because the page handler runs first elsewhere — this fires only when
              // no page matched).
              if ((req.method === 'GET' || req.method === 'HEAD') && path !== '/') {

                const publicRoot = nodePath.resolve(process.cwd(), publicDir)
                // Decode URI components (e.g. %20 → space) and reject embedded NULs
                let safePathname: string
                try {
                  safePathname = decodeURIComponent(path)
                }
                catch {
                  safePathname = path
                }
                if (!safePathname.includes('\0')) {
                  // Resolve and verify the result is still inside publicRoot.
                  // path.resolve normalizes .. segments before the prefix check, which
                  // is the standard defense against directory traversal.
                  const resolvedPath = nodePath.resolve(publicRoot, `.${safePathname}`)
                  const isInsidePublicRoot = resolvedPath === publicRoot
                    || resolvedPath.startsWith(`${publicRoot}${nodePath.sep}`)

                  if (isInsidePublicRoot) {
                    try {
                      const file = Bun.file(resolvedPath)
                      // Single stat() call checks both existence and non-directory status
                      const stat = await file.stat().catch(() => null)
                      if (stat && !stat.isDirectory()) {
                        servedPublicFile = true
                        // Comments and indentation stay in the source and off the wire.
                        if (resolvedPath.endsWith('.css') && isProductionServe()) {
                          const css = await compactedPublicCss(resolvedPath, { size: stat.size, mtimeMs: stat.mtimeMs }).catch(() => null)
                          if (css !== null) {
                            return new Response(css, {
                              headers: {
                                'Content-Type': staticContentType(resolvedPath),
                                'Cache-Control': staticCacheControl(resolvedPath),
                              },
                            })
                          }
                        }
                        return new Response(file, {
                          headers: {
                            'Content-Type': staticContentType(resolvedPath),
                            'Cache-Control': staticCacheControl(resolvedPath),
                          },
                        })
                      }
                    }
                    catch {
                      // File read failed — fall through to 404
                    }
                  }
                }
              }

              // 404 handling.
              const isProd = isProductionServe()

              // /favicon.ico fallback — only fires if publicDir didn't have it.
              // Returns 204 instead of 404 so browsers stop nagging the dev server
              // when no favicon is configured. Production says what is true.
              if (path === '/favicon.ico' && !isProd) {
                return new Response(null, { status: 204 })
              }

              // A request naming a file (`/apple-touch-icon.png`,
              // `/wp-login.php`) that no route and no public file answered:
              // a plain 404, not the 404 page. Nothing asked for HTML, and
              // scanners send these by the thousand (see file-requests.ts
              // in stx-router for which paths count).
              if (isFileRequestPath(path)) {
                return new Response('Not Found', {
                  status: 404,
                  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
                })
              }

              // (1) Custom-app override: if the app ships a 404 page at a
              // conventional location, render THAT (works in both dev and
              // prod). Reuses the same getRoute() resolution machinery the
              // normal page pipeline uses, so `.stx` / `.md` / `.html` and
              // index-file conventions all just work.
              for (const custom404 of ['/404', '/errors/404']) {
                try {
                  const customContent = await getRoute(custom404, reqCtx)
                  if (customContent) {
                    return new Response(
                      isProd ? customContent : injectHmrClient(customContent),
                      {
                        status: 404,
                        headers: { 'Content-Type': 'text/html; charset=utf-8' },
                      },
                    )
                  }
                }
                catch {
                  // Custom 404 render failed — fall through to the built-in page.
                }
              }

              // (2) Built-in fallback. In production we do NOT enumerate the
              // route list (information disclosure) and do NOT inject HMR.
              let availableRoutes: string[] | undefined
              if (!isProd) {
                const files = await discoverFiles()
                availableRoutes = []
                for (const filePath of files) {
                  // Normalize and create route from file path
                  let normalizedPath = filePath.replace(/^\.\//, '').replace(/\\/g, '/')

                  // For absolute paths, extract relative portion from patterns
                  for (const pattern of patterns) {
                    const normalizedPattern = pattern.replace(/\\/g, '/').replace(/\/$/, '')
                    if (normalizedPath.startsWith(`${normalizedPattern}/`)) {
                      normalizedPath = normalizedPath.slice(normalizedPattern.length + 1)
                      break
                    }
                  }

                  // Strip extension and 'pages/' prefix for cleaner route display
                  let route = normalizedPath.replace(/\.(stx|md|html)$/, '')
                  if (route.startsWith('pages/')) {
                    route = route.slice(6) // Remove 'pages/' prefix
                  }

                  availableRoutes.push(route)
                }
              }

              const notFoundHtml = render404Page({ path, routes: availableRoutes, isProduction: isProd })

              return new Response(isProd ? notFoundHtml : injectHmrClient(notFoundHtml), {
                status: 404,
                headers: { 'Content-Type': 'text/html; charset=utf-8' },
              })

            }
            finally {
              activeServeSearch = ''
              activeServeHost = ''
              activeServeCookieHeader = ''
              activeServeCookies = {}
              activeServeIp = ''
            }
          })() // ─── end IIFE — single exit for translation post-process
          // Awaited, not passed through: `onResponse` is handed a Response,
          // never a pending Promise of one.
          // Preserve the authored language and markup of standalone public HTML.
          let _finalResp = servedPublicFile
            ? _i18nResp
            : await applyI18nToResponse(_i18nResp, i18nLocale ?? (i18nConfig?.defaultLocale ?? 'en'), path)

          // The token the render embedded, sent to the browser. Appended so it
          // coexists with any cookie the page set itself; failing to attach it
          // is not worth failing the response over, since the page still
          // rendered and the next request mints another. Pages only: see
          // `responseTakesCsrfCookie` for why the request cannot decide this.
          if (mintedCsrfToken && responseTakesCsrfCookie(_finalResp)) {
            const cookie = csrfCookieHeader(mintedCsrfToken, requestIsHttps(req))
            try {
              _finalResp.headers.append('Set-Cookie', cookie)
            }
            catch {
              const headers = new Headers(_finalResp.headers)
              headers.append('Set-Cookie', cookie)
              _finalResp = new Response(_finalResp.body, {
                status: _finalResp.status,
                statusText: _finalResp.statusText,
                headers,
              })
            }
          }

          // A caller that writes the page's policy in `onResponse` (Stacks'
          // page CSP does) has to name the nonce this render stamped on its
          // scripts, and only the page knows it: hand it over as
          // `X-CSP-Nonce`. Without it the policy names no nonce, the browser
          // refuses every inline script, and no component hydrates. The
          // header is for the hook alone and is taken off again below.
          if (options.onResponse && stxConfig.csp?.enabled && stxConfig.csp.useNonce && req.method !== 'HEAD'
            && !_finalResp.headers.has(CSP_NONCE_HEADER) && _finalResp.body && !_finalResp.bodyUsed
            && _finalResp.headers.get('content-type')?.includes('text/html') && !_finalResp.headers.has('content-encoding')) {
            const stx = await stxModule
            const document = await _finalResp.text()
            const nonce = typeof stx.documentCspNonce === 'function' ? stx.documentCspNonce(document) : undefined
            const headers = new Headers(_finalResp.headers)
            headers.delete('content-length')
            if (nonce)
              headers.set(CSP_NONCE_HEADER, nonce)
            _finalResp = new Response(document, { status: _finalResp.status, statusText: _finalResp.statusText, headers })
          }

          // Post-response hook — the mirror of `onRequest`, and the only
          // place a caller can touch a response the server itself produced.
          // See the `onResponse` option docs for why that matters.
          if (options.onResponse) {
            const hooked = await options.onResponse(req, _finalResp)
            if (hooked instanceof Response)
              _finalResp = hooked
          }
          _finalResp = withoutCspNonceHeader(_finalResp)
          // Last: factories, page setup, CSRF and caller response hooks can all
          // add scripts. Deferring earlier leaves late inline setup ahead of
          // its now-deferred runtime.
          // Before deferring: the pass decides from the tags as rendered, and
          // a router fragment keeps its tags, since the page it is swapped
          // into either has the runtime already or falls back to a full load.
          if (stxConfig.lazyIslandRuntime && req.method !== 'HEAD' && req.headers.get(SPA_NAV_HEADER) !== 'true'
            && _finalResp.headers.get('X-STX-Fragment') !== 'true' && _finalResp.body && !_finalResp.bodyUsed
            && _finalResp.headers.get('content-type')?.includes('text/html') && !_finalResp.headers.has('content-encoding')) {
            const stx = await stxModule
            const headers = new Headers(_finalResp.headers)
            headers.delete('content-length')
            _finalResp = new Response(stx.prepareLazyIslandRuntime(await _finalResp.text()), {
              status: _finalResp.status, statusText: _finalResp.statusText, headers,
            })
          }
          if (stxConfig.deferScripts && req.method !== 'HEAD' && _finalResp.body && !_finalResp.bodyUsed
            && _finalResp.headers.get('content-type')?.includes('text/html') && !_finalResp.headers.has('content-encoding')) {
            const stx = await stxModule
            const headers = new Headers(_finalResp.headers)
            headers.delete('content-length')
            _finalResp = new Response(stx.prepareServePageAssets(await _finalResp.text(), stxConfig.csp), {
              status: _finalResp.status, statusText: _finalResp.statusText, headers,
            })
          }
          if (req.method === 'HEAD') return _finalResp
          _finalResp = await (publicAssets?.rewrite(_finalResp, requestHost(req)) ?? _finalResp)
          const isHtmlBody = Boolean(_finalResp.body && !_finalResp.bodyUsed
            && _finalResp.headers.get('content-type')?.includes('text/html')
            && !_finalResp.headers.has('content-encoding'))
          const isSpaFragment = _finalResp.headers.get('X-STX-Fragment') === 'true'
          const shouldSplitRuntime = Boolean((production || stxConfig.deferScripts) && stxConfig.debug !== true
            && (!isSpaFragment || _finalResp.headers.get('X-STX-Runtime') === 'true'))
          const splitOptions = {
            projectRoot: process.cwd(),
            publicDir,
            isFragment: isSpaFragment,
          }
          if (stxConfig.serveDeferredFragments && req.method === 'GET' && _finalResp.status === 200
            && _finalResp.body && !_finalResp.bodyUsed
            && _finalResp.headers.get('content-type')?.startsWith('text/html')
            && !_finalResp.headers.has('content-encoding')) {
            const stx = await stxModule
            _finalResp = await stx.prepareRequestFragments(req, documentUrl, _finalResp, fragmentStore, {
              splitRuntimeExtensions: shouldSplitRuntime && typeof stx.splitServeRuntimeExtensions === 'function',
              splitOptions,
              csp: stxConfig.csp,
            })
          }
          else {
            if (isHtmlBody && (shouldSplitRuntime || stxConfig.csp?.enabled)) {
              const stx = await stxModule
              const headers = new Headers(_finalResp.headers)
              headers.delete('content-length')
              let document = await _finalResp.text()
              if (shouldSplitRuntime && typeof stx.splitServeRuntimeExtensions === 'function')
                document = stx.splitServeRuntimeExtensions(document, splitOptions).html
              if (stxConfig.csp?.enabled) {
                // A hash-only policy names the runtime, router and module files by their integrity.
                if (stxConfig.csp.useHashes && typeof stx.authorizeServeScripts === 'function')
                  document = stx.authorizeServeScripts(document)
                document = stx.finalizeCspDocument(document, stxConfig.csp)
              }
              _finalResp = new Response(document, {
                status: _finalResp.status, statusText: _finalResp.statusText, headers,
              })
            }
            if (stxConfig.serveDeferredFragments) {
              const stx = await stxModule
              _finalResp = await stx.prepareRequestFragments(req, documentUrl, _finalResp, fragmentStore)
            }
          }
          return _finalResp
        })(), compression)
      },
    })
  }

  // Production renders its pages once on startup, while the previous release
  // is still serving them. A page's first render bundles its client scripts
  // (one build at a time, process-wide), loads the CSS engine and fills the
  // component caches, so a cold release answered its first visitor to each
  // page in up to a second, and right after boot several. The warm-up runs on
  // a private loopback listener, and this instance joins the shared port once
  // it is done, so the kernel only starts sending it visitors then.
  //
  // Only while the bind is held. A zero-downtime deploy's previous release
  // keeps every visitor until this instance joins, so the warm-up costs nobody
  // anything. Past the budget the server binds and stops taking new pages:
  // a process with real visitors must not spend its CPU and memory rendering
  // pages nobody asked for. Warming on behind a production bind (four pages at
  // a time, with a cold bundle cache) starved HQ's visitors for ten minutes
  // and pushed it over its cgroup's memory limit; what is left renders on
  // demand, as it always did. With nobody else on the port (a first deploy, a
  // lone restart) there is no one to warm for, so nothing is warmed - unless
  // the caller asked for a warm server first (`holdBind: 'always'`, a test
  // harness).
  if (production && pageWarmup.enabled) {
    const holding = pageWarmup.holdBind === 'always' || (options.reusePort === true && await portIsServed(port))
    warmupState.held = holding
    if (holding) {
      const warmupStartedAt = performance.now()
      warmupState.startedAt = warmupStartedAt
      warmupState.running = true
      const warmup = { stop: false }
      const warming = warmPages(warmup)
      if (!(await settleWithin(warming, pageWarmup.budgetMs))) {
        warmup.stop = true
        warmupState.stoppedAtBudget = true
        console.warn(`[stx] page warm-up stopped at its ${formatSeconds(pageWarmup.budgetMs)} budget; binding now, and the pages left render on their first visit.`)
      }
      void warming.then(({ warmed, pages, failed }) => {
        warmupState.running = false
        warmupState.finishedAt = performance.now()
        console.log(`[stx] warmed ${warmed} of ${pages} pages in ${formatSeconds(performance.now() - warmupStartedAt)}${failed ? ` (${failed} answered 5xx or failed)` : ''}`)
      })
    }
  }

  /**
   * Render every known page, plus `pageWarmup.paths`, once through a private
   * listener. Stops taking new pages once `control.stop` is set.
   */
  async function warmPages(control: { stop: boolean }): Promise<{ warmed: number, pages: number, failed: number }> {
    try {
      return await warmEveryPage(control)
    }
    catch (error) {
      warmupState.running = false
      throw error
    }
  }

  async function warmEveryPage(control: { stop: boolean }): Promise<{ warmed: number, pages: number, failed: number }> {
    const files = await discoverFiles()
    // The home page and the paths the project named first: the budget can
    // run out, and those are the pages it chose because they matter. Named
    // last, a large site never reached them.
    const routes = [...new Set([
      '/',
      ...pageWarmup.paths,
      ...files.map(stxViewFileToRoutePath).filter((routePath): routePath is string => routePath !== null),
      ...(discoveredPagePaths ?? []),
    ])]
    const warm = listen(0, false, '127.0.0.1')
    // Kept on the shared state as it goes, so GET /_stx/warmup can answer
    // with the progress while it runs and with what was left when it stopped.
    warmupState.routes = routes
    warmupState.next = 0
    try {
      await Promise.all(Array.from({ length: Math.min(pageWarmup.concurrency, routes.length) }, async () => {
        while (warmupState.next < routes.length && !control.stop) {
          const routePath = routes[warmupState.next++]
          try {
            const response = await fetch(`http://127.0.0.1:${warm.port}${routePath}`, {
              headers: { [PAGE_WARMUP_HEADER]: '1', 'Accept': 'text/html' },
              redirect: 'manual',
            })
            await response.arrayBuffer()
            if (response.status >= 500)
              warmupState.failed++
            else
              warmupState.warmed++
          }
          catch {
            // A page that fails here renders on its first real request instead.
            warmupState.failed++
          }
        }
      }))
    }
    finally {
      warm.stop(true)
    }
    return { warmed: warmupState.warmed, pages: routes.length, failed: warmupState.failed }
  }

  // Allow callers to disable port auto-increment (Vite-style) — when the
  // requested port is in use, probe `port + 1`, `port + 2`, … and bind to
  // the first free one. Defaults to 10 attempts.
  const portAutoIncrement = options.autoIncrementPort ?? true
  const maxPortAttempts = port === 0 || portAutoIncrement === false
    ? 1
    : (typeof portAutoIncrement === 'number' ? Math.max(1, portAutoIncrement) : 10)

  let actualPort = port
  let _server: ReturnType<typeof bunServe> | undefined
  let lastServeError: unknown
  for (let attempt = 0; attempt < maxPortAttempts; attempt++) {
    try {
      _server = listen(actualPort, options.reusePort ?? false, options.hostname)
      break
    }
    catch (err) {
      lastServeError = err
      const code = (err as { code?: string } | null)?.code
      const message = String((err as { message?: string } | null)?.message ?? err ?? '')
      const portConflict = code === 'EADDRINUSE'
        || /EADDRINUSE/i.test(message)
        || /port \d+ (?:is |already )?in use/i.test(message)
        || /Failed to start server\. Is port \d+ in use\?/i.test(message)
      if (portConflict && attempt < maxPortAttempts - 1) {
        actualPort += 1
        continue
      }
      throw err
    }
  }
  if (!_server) {
    const tried = maxPortAttempts === 1
      ? `port ${port}`
      : `ports ${port}..${port + maxPortAttempts - 1}`
    console.error(`\x1b[31m[stx]\x1b[0m no free port available (tried ${tried}).`)
    console.error(`\x1b[2m       set autoIncrementPort to a larger value, or free the port (lsof -nP -i :${port})\x1b[0m`)
    throw lastServeError ?? new Error(`stx serve: no free port in range ${port}..${port + maxPortAttempts - 1}`)
  }
  actualPort = _server.port ?? actualPort
  if (port !== 0 && actualPort !== port && !options.quiet) {
    console.warn(`\x1b[33m[stx]\x1b[0m port ${port} in use — using \x1b[1m${actualPort}\x1b[0m instead`)
  }
  try {
    options.onListening?.(_server)
  }
  catch (error) {
    await _server.stop(true)
    throw error
  }

  // In development the pass runs behind the bind, so `stx dev` comes up at
  // once and the first pages render against the fallbacks. In production it
  // already ran before the socket existed, or is still finishing behind it
  // because it outlasted `imageWarmupBindBudgetMs` — see `runImageWarmup`.
  if (!production)
    void runImageWarmup()

  if (ENABLE_HTML_CACHE && options.prewarmRenderCache) {
    const requestedConcurrency = typeof options.prewarmRenderCache === 'number'
      ? Math.floor(options.prewarmRenderCache)
      : 4
    const concurrency = Math.max(1, requestedConcurrency)

    // Warm through the real HTTP pipeline so request hooks, middleware,
    // fragment handling, and response hooks behave exactly as they do for a
    // browser request. Source-varying caches make the loopback Host irrelevant;
    // request-varying caches still benefit callers that use this origin.
    void (async () => {
      const files = await discoverFiles()
      const baseRoutes = files
        .map(stxViewFileToRoutePath)
        .filter((routePath): routePath is string => routePath !== null)
      const i18nLocales = Array.isArray((stxConfig as { i18n?: { locales?: string[] } }).i18n?.locales)
        ? (stxConfig as { i18n?: { locales?: string[] } }).i18n!.locales!
        : []
      const defaultLocale = (stxConfig as { i18n?: { defaultLocale?: string } }).i18n?.defaultLocale ?? 'en'
      const pending = expandLocalePrewarmPaths(baseRoutes, i18nLocales, defaultLocale)
      let nextIndex = 0

      await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
        while (nextIndex < pending.length) {
          const routePath = pending[nextIndex++]
          try {
            const response = await fetch(`http://127.0.0.1:${actualPort}${routePath}`)
            await response.arrayBuffer()
          }
          catch {
            // Prewarming is opportunistic. A normal request still renders and
            // populates the same cache entry if a route fails during startup.
          }
        }
      }))
    })().catch(() => {})
  }

  // Graceful drain, auto-enabled with reusePort (i.e. exactly the
  // zero-downtime deploy setup): when the supervisor SIGTERMs the OLD
  // release's instance after the new one is healthy, stop accepting new
  // connections but let in-flight requests finish — without this, a
  // request being served at the kill instant gets a connection reset.
  // Bounded by SHUTDOWN_GRACE_MS (default 15s) so a stuck keep-alive
  // can't outlive the supervisor's own kill timeout mid-request. Scoped
  // to reusePort so a plain dev server never hooks process signals.
  if (options.reusePort) {
    const graceMs = Number(process.env.SHUTDOWN_GRACE_MS) || 15_000
    process.once('SIGTERM', () => {
      setTimeout(() => process.exit(0), graceMs).unref()
      Promise.resolve(_server?.stop()).then(() => process.exit(0))
    })
  }

  // Print Bun-style startup banner
  if (!options.quiet) {
    const elapsed = (performance.now() - startTime).toFixed(0)
    const routeCount = (sourceFiles as string[] | null)?.length || 0
    const patternsStr = patterns.join(', ')
    const openUrl = resolveServeOpenUrl(actualPort, options.openPath)

    console.log()
    console.log(`  \x1b[36m\x1b[1mstx\x1b[0m`)
    console.log()
    console.log(`  \x1b[32m➜\x1b[0m  \x1b[1mLocal\x1b[0m:   \x1b[36m${openUrl}\x1b[0m`)
    console.log(`  \x1b[32m➜\x1b[0m  \x1b[1mRoutes\x1b[0m:  \x1b[2m${routeCount} files from ${patternsStr}\x1b[0m`)
    console.log()
    console.log(`  \x1b[2mready in ${elapsed}ms\x1b[0m`)
    console.log()
    console.log(`  \x1b[2mPress\x1b[0m o + Enter \x1b[2mto open in browser\x1b[0m`)
    console.log(`  \x1b[2mPress\x1b[0m q + Enter \x1b[2mto quit\x1b[0m`)
    console.log()

    // Interactive keyboard shortcuts (like Bun's HTML dev server)
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false)
      const rl = await import('node:readline')
      const reader = rl.createInterface({ input: process.stdin })
      reader.on('line', (line: string) => {
        const cmd = line.trim().toLowerCase()
        if (cmd === 'o') {
          const openCmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'
          Bun.spawn([openCmd, openUrl])
        }
        else if (cmd === 'q') {
          process.exit(0)
        }
      })
    }
  }

  // Keep the process running
  await Bun.sleep(Number.POSITIVE_INFINITY)
}

/**
 * Extract same-origin route paths from `<urlset>` or `<sitemapindex>` XML.
 * For `<sitemapindex>`, returns child sitemap paths in `childSitemaps` so a
 * prewarmer can recurse cleanly across multi-locale sitemaps.
 */
export function extractSitemapPaths(xml: string): { paths: string[], childSitemaps: string[] } {
  const isIndex = /<sitemapindex\b/i.test(xml)
  const paths: string[] = []
  const childSitemaps: string[] = []
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(xml)) !== null) {
    const raw = match[1]!.trim()
    try {
      const parsed = raw.startsWith('http://') || raw.startsWith('https://')
        ? new URL(raw)
        : new URL(raw, 'http://localhost')
      const pathname = parsed.pathname || '/'
      if (isIndex)
        childSitemaps.push(pathname)
      else
        paths.push(pathname)
    }
    catch {}
  }
  return {
    paths: [...new Set(paths)],
    childSitemaps: [...new Set(childSitemaps)],
  }
}

/**
 * Expand discovered route paths across configured non-default i18n locales
 * for bounded render-cache prewarming.
 */
export function expandLocalePrewarmPaths(
  routes: readonly string[],
  locales: readonly string[] = [],
  defaultLocale = 'en',
): string[] {
  const out = new Set<string>()
  const extraLocales = locales.filter(l => l && l !== defaultLocale)
  for (const raw of routes) {
    const route = raw.startsWith('/') ? raw : `/${raw}`
    out.add(route)
    for (const loc of extraLocales) {
      const prefixed = route === '/' ? `/${loc}` : `/${loc}${route}`
      out.add(prefixed)
    }
  }
  return [...out]
}

/**
 * Replace any existing (or duplicate) `<script>window.__stxRouterConfig=...;</script>`
 * tag with a single canonical config block, or insert it before `</body>`.
 */
export function dedupeRouterConfigScript(html: string, block: string): string {
  const configTagRe = /<script(?:\s[^>]*)?>\s*window\.__stxRouterConfig=\{[^<]*\};?\s*<\/script>\s*/gi
  if (configTagRe.test(html)) {
    let replaced = false
    return html.replace(configTagRe, () => {
      if (replaced)
        return ''
      replaced = true
      return block
    })
  }
  const bodyClose = html.lastIndexOf('</body>')
  if (bodyClose !== -1)
    return `${html.slice(0, bodyClose)}${block}${html.slice(bodyClose)}`
  return `${html}${block}`
}

/**
 * Choose a safe `Cache-Control` header for public pages that also carry an
 * optional authenticated navigation bar: anonymous visitors get edge caching
 * (`s-maxage=86400`), while any request carrying a session cookie receives
 * `private, no-store`.
 */
export function anonymousPublicCacheControl(
  req: Pick<Request, 'headers'>,
  sessionCookieNames: readonly string[] = ['stacks_session', 'session', 'auth_token'],
  publicHeader = 'public, max-age=300, s-maxage=86400, stale-while-revalidate=86400',
): string {
  const cookie = req.headers.get('cookie') || ''
  if (cookie) {
    for (const name of sessionCookieNames) {
      if (new RegExp(`(?:^|;\\s*)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=[^;]+`).test(cookie))
        return 'private, no-store'
    }
  }
  return publicHeader
}

/**
 * Compute a deterministic weak ETag for an SSR HTML document using Bun's
 * native wyhash so browsers and CDNs can revalidate with `If-None-Match` and
 * receive 0-byte `304 Not Modified` responses.
 */
export function computeWeakEtag(body: string): string {
  const digest = typeof Bun !== 'undefined' && typeof Bun.hash?.wyhash === 'function'
    ? Bun.hash.wyhash(body).toString(36)
    : Array.from(body).reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261).toString(36)
  return `W/"${digest}-${body.length.toString(36)}"`
}

/**
 * RFC 9110 §13.1.2 weak comparison for `If-None-Match` against a response ETag.
 */
export function ifNoneMatchMatches(header: string | null | undefined, etag: string): boolean {
  if (!header)
    return false
  const normalize = (tag: string): string => tag.trim().replace(/^W\//, '')
  const target = normalize(etag)
  if (!target)
    return false
  for (const part of header.split(',')) {
    const token = part.trim()
    if (token === '*' || normalize(token) === target)
      return true
  }
  return false
}

/**
 * Resolve CORS headers for HTML documents: defaults to omitted in production
 * so private/authenticated HTML never advertises wildcard CORS, while keeping
 * wildcard CORS in development for Craft WebView unless explicitly overridden.
 */
export function resolveHtmlCorsHeaders(
  option: boolean | Record<string, string> | undefined,
  production: boolean,
  defaultCors: Record<string, string>,
): Record<string, string> {
  if (option && typeof option === 'object')
    return { ...option }
  if (option === true)
    return { ...defaultCors }
  if (option === false || production)
    return {}
  return { ...defaultCors }
}

async function main() {
  // Parse command line arguments
  const args = process.argv.slice(2)

  // Remove 'serve' if it's the first argument (for compatibility)
  if (args[0] === 'serve') {
    args.shift()
  }
  const portIndex = args.indexOf('--port')
  const port = portIndex !== -1 && args[portIndex + 1] ? Number.parseInt(args[portIndex + 1]) : 3456

  // Get file patterns (everything that's not a flag)
  const patterns = args.filter(arg => !arg.startsWith('--') && arg !== args[portIndex + 1])

  // Call the exported serve function
  await serve({ patterns, port })
}

// Only run main() if this file is being executed directly (not imported)
if (import.meta.main) {
  main().catch(console.error)
}

/** Directories a template scan never needs to enter. */
const TEMPLATE_SCAN_SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor'])

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `ImageCard` -> `image-card`, the other spelling a template may use. */
function kebabCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase()
}

/**
 * Whether `source` renders the component `name`, as a tag or through
 * `@component`. The kebab spelling only counts with a hyphen in it: a bare
 * `<image>` is the SVG element, not the `Image` component.
 */
function usesComponent(source: string, name: string): boolean {
  const kebab = kebabCase(name)
  const spellings = (kebab.includes('-') ? [name, kebab] : [name]).map(escapeRegExp).join('|')
  return new RegExp(`<(?:${spellings})[\\s/>]|@component\\(\\s*['"](?:${spellings})['"]`).test(source)
}

interface ScannedTemplate {
  source: string
  /** The component this file defines, when it lives under a `components/` directory. */
  component?: string
}

/**
 * Whether any `.stx` template under `root` uses `<StxImage>` or `@image`.
 *
 * Skips dependencies, build output and hidden directories (the stx state
 * directory among them), so it reads the project's own templates, including a
 * framework's templates vendored into it.
 *
 * A component that wraps `<StxImage>` counts only when something renders it.
 * Stacks vendors its `Image.stx` component into every app, twice (the
 * framework defaults and the pantry install tree), so reading a definition as
 * a use turned the pass on for every Stacks app: one that only ever wrote
 * plain `<img>` tags spent over seven minutes of each cold boot encoding
 * 213MB of variants that no page could ask for. A use is followed through
 * wrappers of wrappers, and a page, layout or partial using one counts.
 *
 * serve() supplies a scope of discovered pages and their resource directories
 * so unserved templates do not count. Omitting it retains the legacy project
 * scan for callers that explicitly want to inspect a whole directory tree.
 */
export async function projectUsesImageBuiltins(root: string, scope?: ImageTemplateScope): Promise<boolean> {
  if (scope)
    return servedTemplatesUseImageBuiltins(root, scope)
  const { readdir, readFile } = await import('node:fs/promises')
  const templates: ScannedTemplate[] = []
  const pending = [root]
  while (pending.length > 0) {
    const dir = pending.pop()!
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    }
    catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.'))
        continue
      const full = nodePath.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!TEMPLATE_SCAN_SKIP.has(entry.name))
          pending.push(full)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.stx'))
        continue
      let source: string
      try {
        source = await readFile(full, 'utf8')
      }
      catch {
        // Unreadable template: it cannot render an image either.
        continue
      }
      const inComponents = nodePath.relative(root, dir).split(nodePath.sep).includes('components')
      const component = inComponents ? entry.name.slice(0, -'.stx'.length) : undefined
      // A page, layout or partial that uses the syntax itself: done.
      if (!component && IMAGE_BUILTIN_PATTERN.test(source))
        return true
      templates.push({ source, component })
    }
  }

  // Components that render an image, directly or through another such
  // component. Each counts only once a non-component template renders it.
  const imageComponents = new Set<string>()
  const queue: string[] = []
  for (const template of templates) {
    if (template.component && IMAGE_BUILTIN_PATTERN.test(template.source) && !imageComponents.has(template.component)) {
      imageComponents.add(template.component)
      queue.push(template.component)
    }
  }
  while (queue.length > 0) {
    const name = queue.shift()!
    for (const template of templates) {
      if (template.component === name || !usesComponent(template.source, name))
        continue
      if (!template.component)
        return true
      if (!imageComponents.has(template.component)) {
        imageComponents.add(template.component)
        queue.push(template.component)
      }
    }
  }
  return false
}
