/**
 * An app that keeps working without a network, and opens like a native one.
 *
 * The PWA module (../pwa) builds a service worker for a static site: precache
 * the built files, serve them. A server-rendered stx app is different. Its
 * router swaps fragments (`X-STX-Router: true`) rather than loading
 * documents, its pages talk to an API with a bearer token, and every deploy
 * changes the build its fragments must match. This worker is for that app:
 *
 * - Pages and fragments: the kept copy at once, and the network asked behind
 *   it (stale-while-revalidate). When the answer differs from what was shown,
 *   the copy is replaced and every open page hears `stx:updated`
 *   { url, kind: 'page' }, so a screen can redraw rather than the person
 *   waiting on a round trip for every tap. Only a screen never kept waits for
 *   the network, and only `networkTimeoutMs` before a dynamic route's kept
 *   page stands in. The screens named in `pages` are fetched when the worker
 *   installs, so they open offline even before they were visited, with the
 *   stylesheets and scripts they link to. Kept per build: a fragment from
 *   another build would make the router reload into nothing. A kept copy
 *   whose module bundles (`/_stx/modules.<hash>.js`) are not kept too is not
 *   answered first, since a later server process cannot answer them and the
 *   page would never bind; it stands in only with no network at all.
 * - Dynamic screens named in `routes` (`/m/workout/:id`): one never opened is
 *   answered offline with the route's kept page, its params swapped for the
 *   ones asked for. For a page drawn on the device from the API, every value
 *   shares the page, so a session the phone never showed still opens.
 * - The build's own files (`/_stx/…`) and public assets: the cached copy at
 *   once, refreshed behind. Ones no kept page of the current build links to
 *   are pruned when a new build takes over.
 * - API reads (`apiPrefix`, GET only): stale-while-revalidate like pages, with
 *   `stx:updated` { url, kind: 'api' } when the answer changed. Cached per
 *   signed-in token, so one account never reads another's copy on a shared
 *   device; `clearOfflineData()` (on sign-out) drops them all. A copy kept
 *   before the app's last write is not answered at once (the write would
 *   seem not to have happened), nor is one for a request made with
 *   `cache: 'no-cache'` (a pull to refresh) or under a `networkFirst` prefix.
 * - Whether the server can be reached: a page whose reads are all answered
 *   from kept copies cannot tell that the network behind them is gone (a
 *   phone on one bar of gym wifi says it is online). When a request to the
 *   server fails for want of a network, or succeeds again, every open page
 *   hears `stx:reachability` { reachable, at }, `at` being when the server
 *   last answered; `useNetwork()` counts an unreachable server as offline.
 * - Writes are never cached or replayed here. The page queues them itself
 *   (`useOutbox`), where it can tell the person what happened.
 * - A new build installs beside the running one and waits. It takes over when
 *   no page of the app is on screen, or when the app starts cold, never under
 *   a person mid-task; the page can ask for it sooner (`applyOfflineUpdate()`).
 *   The running build's kept screens stay until then.
 */

export interface OfflineAppConfig {
  /** Turn the worker on. */
  enabled: boolean
  /**
   * Path prefixes that start worker registration and background precaching.
   * Defaults to every page. A marketing site beside an offline app can name
   * only app entry paths, so a visitor does not download the app's screens.
   * Prefixes match complete segments; SPA entry starts registration too.
   */
  registerOn?: string[]
  /** Screens fetched when the worker installs, so they open offline before they were visited. */
  pages?: string[]
  /**
   * Listed pages whose HTML is an account-independent shell. These may be
   * retained despite the server's default no-store header. Never list pages
   * containing server-rendered personal data; API no-store remains enforced.
   *
   * A route of `routes` may be listed too (`/m/go/:id`, as written there):
   * its kept page, the one every value of it stands in with offline, is then
   * refreshed by each visit despite no-store. Without that, a server that
   * marks every page no-store left a route only the copy fetched when the
   * worker installed, and a page in `pages` none at all after its first visit.
   */
  staticPages?: string[]
  /** Path prefix of the app's API, whose GET answers are kept for offline. Default '/api/'. */
  apiPrefix?: string
  /**
   * How long a screen or API read that was never kept (or one asked for
   * network first) waits for the network before a kept stand-in is used, ms.
   * Default 1500. A kept copy is answered at once and does not wait at all.
   */
  networkTimeoutMs?: number
  /** Deadline for each background precache request and response body, ms. Default 10000. Does not abort foreground reads. */
  precacheTimeoutMs?: number
  /**
   * How long the page's own requests must have been quiet before the next
   * screen is precached, ms. Default 1500; 0 starts each one at once.
   *
   * Precaching renders every listed screen on the server, and it starts as
   * the first page after sign-in loads. All at once, that was the server's
   * whole CPU for minutes (about 60 renders on one app) and the pages a person
   * was opening came back up to 2.7 times slower. So it goes one screen at a
   * time, each after the page has gone quiet, waits after a slow answer as
   * long as that answer took, and backs off on 503, 408 and 429.
   */
  precacheQuietMs?: number
  /**
   * Paths (prefixes) answered network first rather than from the kept copy:
   * the kept copy is used only when the network does not answer in
   * `networkTimeoutMs`. For a read whose stale copy would mislead, such as a
   * balance or a live score.
   */
  networkFirst?: string[]
  /**
   * Whether an app started cold while a new build waits opens on the new
   * build, going to the network for its first screen, rather than on the kept
   * one. Off by default: the app opens at once on the build it has, the way a
   * native app keeps running the version it has while the next downloads,
   * and the new build takes over the next time the app is not on screen. On
   * costs a round trip on the first launch after every deploy.
   */
  updateOnColdStart?: boolean
  /** Where a page that was never cached goes offline (one of `pages`). Default: the first of `pages`. */
  fallback?: string
  /**
   * The paths the fallback stands in for (a prefix). Default: the fallback's
   * own section, its first path segment, so a `/m` fallback answers only for
   * `/m/...`. Outside it a page that was never kept fails as it would without
   * the worker. A phone app's screen is no answer for a page of the website
   * beside it, and a dev server restarting looks offline for a moment.
   */
  fallbackScope?: string
  /**
   * Dynamic screens whose page is the same for every value, drawn on the
   * device from the API: `/m/workout/:id` or `/m/workout/[id]`. One that was
   * never opened is answered offline with the route's kept page, its route
   * params replaced by the ones asked for. The route's page is fetched when
   * the worker installs (each param as `0`) and refreshed by every visit.
   * Leave out a route whose server renders the value's own data.
   */
  routes?: string[]
  /** Paths the worker leaves alone entirely (prefixes). */
  exclude?: string[]
  /**
   * Most bytes of media (videos, audio) the page may ask to keep for offline
   * with `cacheMedia()`. The oldest are dropped past it. Default 600 MB.
   */
  mediaMaxBytes?: number
  /**
   * Most files other than stylesheets and scripts (images, fonts) kept in the
   * asset cache. The least recently fetched go first when a new build takes
   * over. Default 500.
   */
  assetsMaxEntries?: number
}

export const OFFLINE_WORKER_PATH = '/_stx/sw.js'

interface OfflineRoute {
  /** The route as configured, which names its kept page. */
  path: string
  /** Matches a path of this route, one group per param. */
  re: string
  names: string[]
  /** The path fetched when the worker installs. */
  sample: string
}

/** `/m/workout/:id` and `/m/workout/[id]` as a matcher the worker can carry. */
export function offlineRoute(path: string): OfflineRoute | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return null
  const names: string[] = []
  const sample: string[] = []
  const parts = path.replace(/\/+$/, '').split('/').slice(1).map((segment) => {
    const param = /^:(\w+)$/.exec(segment) || /^\[(\w+)\]$/.exec(segment)
    if (param) {
      names.push(param[1]!)
      sample.push('0')
      return '([^/]+)'
    }
    sample.push(segment)
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  })
  if (!names.length) return null
  return { path, re: `^/${parts.join('/')}/?$`, names, sample: `/${sample.join('/')}` }
}


/**
 * What the register tag runs on every page. Closure-free: it is shipped as its
 * own source (`OFFLINE_REGISTER_SCRIPT`), and exported so it can be tested.
 *
 * - Registers the worker after the first frame on a return visit (a cheap
 *   update check), and only after `load` on the first one, whose install
 *   fetches every kept screen and would compete with the page's own files.
 *   It never sits in front of first paint either way.
 * - Turns the worker's `stx:updated` messages into a window event of the same
 *   name, { url, kind, fragment }, for the router and for queries to redraw.
 * - A new build waits (see the worker). The page says when it is safe to take
 *   over: when it is hidden, or when it loaded with nothing else of the app
 *   open; the worker checks that no page of the app is on screen. When one is
 *   waiting, `window.stxOffline.updateReady` turns true and the window hears
 *   `stx:offline-update-ready`, so an app can offer "Update" and call
 *   `window.stxOffline.applyUpdate()`, which takes over now and reloads.
 */
export function registerOfflineWorker(path: string, registerOn?: string[]): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !navigator.serviceWorker)
    return
  const sw = navigator.serviceWorker
  const w = window as any
  if (w.stxOffline)
    return
  let registration: ServiceWorkerRegistration | null = null
  let observedWorker: ServiceWorker | null = null
  let registering = false
  let retriedFirstInstall = false
  let reloadOnTakeOver = false
  const waitingCallbacks: Array<() => void> = []
  const api = {
    updateReady: false,
    /** Whether the worker last reached the server (false after a request failed for want of a network). */
    reachable: true,
    /** When the server last answered a request through the worker, ms; 0 before it has. */
    reachedAt: 0,
    registration: (): ServiceWorkerRegistration | null => registration,
    onUpdateReady(callback: () => void): () => void {
      if (api.updateReady) {
        try { callback() }
        catch {}
      }
      else { waitingCallbacks.push(callback) }
      return () => {
        const at = waitingCallbacks.indexOf(callback)
        if (at !== -1)
          waitingCallbacks.splice(at, 1)
      }
    },
    applyUpdate(): boolean {
      const waiting = registration && registration.waiting
      if (!waiting)
        return false
      reloadOnTakeOver = true
      waiting.postMessage({ type: 'stx:activate-update', force: true })
      return true
    },
  }
  w.stxOffline = api

  const ready = (reg: ServiceWorkerRegistration): void => {
    // The first install has no build to replace: nothing to update.
    if (!reg.waiting || !sw.controller || api.updateReady)
      return
    api.updateReady = true
    const callbacks = waitingCallbacks.splice(0)
    for (const callback of callbacks) {
      try { callback() }
      catch {}
    }
    try { window.dispatchEvent(new CustomEvent('stx:offline-update-ready')) }
    catch {}
  }

  sw.addEventListener('message', (event: MessageEvent) => {
    const data = event.data || {}
    if (data.type === 'stx:updated') {
      try { window.dispatchEvent(new CustomEvent('stx:updated', { detail: { url: data.url, kind: data.kind, fragment: !!data.fragment } })) }
      catch {}
    }
    if (data.type === 'stx:reachability') {
      w.stxOffline.reachable = data.reachable !== false
      if (Number(data.at) > 0) w.stxOffline.reachedAt = Number(data.at)
      try { window.dispatchEvent(new CustomEvent('stx:reachability', { detail: { reachable: data.reachable !== false, at: Number(data.at) || 0 } })) }
      catch {}
    }
  })
  sw.addEventListener('controllerchange', () => {
    if (reloadOnTakeOver) {
      reloadOnTakeOver = false
      location.reload()
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && registration && registration.waiting)
      registration.waiting.postMessage({ type: 'stx:activate-update', reason: 'hidden' })
  })

  const observeInstalling = (): void => {
    const reg = registration
    const installing = reg?.installing
    if (!reg || !installing || installing === observedWorker)
      return
    observedWorker = installing
    const changed = (): void => {
      if (installing.state === 'installed')
        ready(reg)
      if (installing.state !== 'redundant')
        return
      installing.removeEventListener('statechange', changed)
      if (registration !== reg || retriedFirstInstall || sw.controller || reg.active || reg.waiting)
        return
      // A browser can end a slow first install after register() resolved.
      // The next install reuses the already cached screens from this build.
      retriedFirstInstall = true
      registering = false
      if (registerOn)
        window.addEventListener('stx:load', afterPaint)
      afterPaint()
    }
    installing.addEventListener('statechange', changed)
    changed()
  }

  const register = (): void => {
    if (registering)
      return
    if (registerOn && !registerOn.some((prefix) => {
      const scope = prefix.replace(/\/+$/, '') || '/'
      return scope === '/' || location.pathname === scope || location.pathname.startsWith(`${scope}/`)
    }))
      return
    registering = true
    window.removeEventListener('stx:load', afterPaint)
    sw.register(path, { scope: '/' }).then((reg) => {
      if (registration !== reg) {
        registration?.removeEventListener('updatefound', observeInstalling)
        registration = reg
        reg.addEventListener('updatefound', observeInstalling)
      }
      try { sw.controller?.postMessage({ type: 'stx:reachability?' }) }
      catch {}
      if (reg.waiting) {
        ready(reg)
        // Opened with no other page of the app: the worker takes over if
        // nothing else is on screen, before this page has anything to lose.
        reg.waiting.postMessage({ type: 'stx:activate-update', reason: 'load' })
      }
      observeInstalling()
    }).catch(() => {
      registering = false
      if (registerOn)
        window.addEventListener('stx:load', afterPaint)
    })
  }
  const afterPaint = (): void => {
    const later = (fn: () => void): void => { setTimeout(fn, 0) }
    if (typeof requestAnimationFrame === 'function')
      requestAnimationFrame(() => later(register))
    else later(register)
  }
  if (registerOn)
    window.addEventListener('stx:load', afterPaint)
  if (!sw.controller) {
    if (document.readyState === 'complete')
      afterPaint()
    else addEventListener('load', afterPaint)
  }
  else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', afterPaint)
  }
  else {
    afterPaint()
  }
}

function registerScriptSource(registerOn?: string[]): string {
  const paths = registerOn?.filter(prefix => typeof prefix === 'string' && prefix.startsWith('/') && !prefix.startsWith('//'))
  const source = `(${registerOfflineWorker.toString()})(${JSON.stringify(OFFLINE_WORKER_PATH)}${paths ? `,${JSON.stringify(paths)}` : ''})`
  // It rides inline on every document: whitespace is bytes on every page.
  try {
    return new Bun.Transpiler({ loader: 'js', minifyWhitespace: true }).transformSync(source).trim().replace(/;$/, '')
  }
  catch {
    return source
  }
}

/**
 * The section a fallback screen stands in for: `scope` when given, else the
 * fallback's first path segment (`/m/today` → `/m`, `/` → `/`).
 */
export function offlineFallbackScope(fallback: string | null, scope?: string): string | null {
  if (typeof scope === 'string' && scope.startsWith('/'))
    return scope === '/' ? '/' : scope.replace(/\/+$/, '')
  if (!fallback || !fallback.startsWith('/'))
    return null
  const first = fallback.split(/[?#]/)[0]!.split('/').filter(Boolean)[0]
  return first ? `/${first}` : '/'
}

/** The tag every page carries so the worker is installed. */
export const OFFLINE_REGISTER_SCRIPT = `<script data-stx-offline>${registerScriptSource()}</script>`

/** Registration policy travels with the document, including SPA entry paths. */
export function generateOfflineRegisterScript(config: Pick<OfflineAppConfig, 'registerOn'>): string {
  return config.registerOn === undefined ? OFFLINE_REGISTER_SCRIPT : `<script data-stx-offline>${registerScriptSource(config.registerOn)}</script>`
}

/** The worker itself, for one build. */
/** File routers pass their literal page paths without adding them to the precache. */
export function generateOfflineWorker(config: OfflineAppConfig, buildId: string, pagePaths: readonly string[] = []): string {
  const precacheTimeout = Number(config.precacheTimeoutMs)
  const settings = {
    build: String(buildId || 'dev'),
    pages: Array.from(new Set((config.pages || []).filter(page => typeof page === 'string' && page.startsWith('/')))),
    exactPages: Array.from(new Set([...pagePaths, ...(config.pages || []), ...(config.routes || [])]
      .filter(page => typeof page === 'string' && page.startsWith('/') && !page.includes('[') && !page.includes(':') && !page.includes('*'))
      .map(page => page.replace(/\/+$/, '') || '/'))),
    staticPages: (config.staticPages || []).filter(page => typeof page === 'string' && ((config.pages || []).includes(page) || (config.routes || []).includes(page))),
    api: config.apiPrefix || '/api/',
    timeout: Math.max(500, Number(config.networkTimeoutMs) || 1500),
    precacheTimeout: Number.isFinite(precacheTimeout) && precacheTimeout > 0 ? Math.min(2147483647, Math.max(1, Math.floor(precacheTimeout))) : 10000,
    precacheQuiet: Number.isFinite(Number(config.precacheQuietMs)) && Number(config.precacheQuietMs) >= 0 ? Math.min(60000, Math.floor(Number(config.precacheQuietMs))) : 1500,
    networkFirst: (config.networkFirst || []).filter(path => typeof path === 'string' && path.startsWith('/')),
    updateOnColdStart: config.updateOnColdStart === true,
    fallback: config.fallback || (config.pages && config.pages[0]) || null,
    fallbackScope: offlineFallbackScope(config.fallback || (config.pages && config.pages[0]) || null, config.fallbackScope),
    routes: (config.routes || []).map(offlineRoute).filter(Boolean),
    exclude: ['/_stx/hmr', OFFLINE_WORKER_PATH, ...(config.exclude || [])],
    mediaMax: Math.max(10 * 1024 * 1024, Number(config.mediaMaxBytes) || 600 * 1024 * 1024),
    assetsMax: Math.max(50, Number(config.assetsMaxEntries) || 500),
  }
  return `/* stx offline worker, build ${settings.build} */
'use strict';
var S = ${JSON.stringify(settings)};
var SHELL = 'stx-shell-' + S.build;
var ASSETS = 'stx-assets';
var DATA = 'stx-data';
var MEDIA = 'stx-media';
var MEDIA_INDEX = '/__stx_media_index__';
var LAST_WRITE = '/__stx_last_write__';
var FRAGMENT = 'X-STX-Router';
// Stamped on every kept copy: when it was kept, and a fingerprint of its body,
// so revalidating can tell a changed answer from the same one sent again.
var KEPT_AT = 'X-STX-Kept-At';
var KEPT_HASH = 'X-STX-Hash';

function variantUrl(url, fragment) {
  var u = new URL(url, self.location.origin);
  u.hash = '';
  if (fragment) u.searchParams.set('__stx_fragment', '1');
  return u.toString();
}

function isFragment(request) {
  return request.headers.get(FRAGMENT) === 'true';
}

function withTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('timeout')); }, ms);
    promise.then(function (value) { clearTimeout(timer); resolve(value); }, function (error) { clearTimeout(timer); reject(error); });
  });
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer)).slice(0, 12).map(function (byte) { return byte.toString(16).padStart(2, '0'); }).join('');
}

function hashOf(text) {
  if (!text) return Promise.resolve('anon');
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(hex);
}

// Keep the background work of a fetch alive past its answer: the worker may
// otherwise be stopped before the revalidated copy is stored.
function keepAlive(event, promise) {
  var settled = promise.catch(function () {});
  try { if (event && event.waitUntil) event.waitUntil(settled); }
  catch (error) {}
  return settled;
}

// Whether this request wants the network before any kept copy: a pull to
// refresh asks with cache: 'no-cache', and some paths are configured so.
function wantsNetworkFirst(request, pathname) {
  if (request.cache === 'no-cache' || request.cache === 'reload' || request.cache === 'no-store') return true;
  for (var i = 0; i < S.networkFirst.length; i++) {
    if (pathname.indexOf(S.networkFirst[i]) === 0) return true;
  }
  return false;
}

// Only what was asked for, whole and from this origin, is ever kept: not a
// redirect (to a sign-in page), an error, or a partial answer.
function noStore(response) {
  return /(?:^|,)\\s*no-store\\s*(?:,|$)/i.test(response.headers.get('Cache-Control') || '');
}
function isPrivateOrCookieVaried(response) {
  var cc = response.headers.get('Cache-Control') || '';
  var vary = response.headers.get('Vary') || '';
  return /(?:^|,)\\s*private\\s*(?:,|$)/i.test(cc) || /(?:^|,)\\s*cookie\\s*(?:,|$)/i.test(vary);
}
function keepable(response, request) {
  if (response.status !== 200 || response.redirected || response.type !== 'basic' || noStore(response)) return false;
  if (request && !request.headers.get('Authorization') && isPrivateOrCookieVaried(response)) return false;
  return true;
}

// A page's body changes on every render where it carries a CSP nonce or a
// CSRF token. Those are left out of its fingerprint, or every visit would
// look like new content.
var VOLATILE = /\\snonce="[^"]*"|<meta\\s+name="csrf-token"[^>]*>/g;
function fingerprint(response) {
  var type = response.headers.get('Content-Type') || '';
  return response.arrayBuffer().then(function (body) {
    var bytes = body;
    if (type.indexOf('html') !== -1) bytes = new TextEncoder().encode(new TextDecoder().decode(body).replace(VOLATILE, ''));
    return crypto.subtle.digest('SHA-256', bytes).then(function (digest) { return { body: body, hash: hex(digest) }; });
  });
}

function stamped(response, body, hash) {
  var headers = new Headers(response.headers);
  // The body read here is already decoded: a compressed answer's encoding and
  // length no longer describe it, and a browser trusting them cut it short.
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  headers.set(KEPT_AT, String(Date.now()));
  if (hash) headers.set(KEPT_HASH, hash);
  return new Response(body, { status: response.status, statusText: response.statusText, headers: headers });
}

// Keep a copy under each key, stamped. Resolves with its fingerprint.
function store(cache, keys, response) {
  return fingerprint(response).then(function (print) {
    return Promise.all(keys.map(function (key) { return cache.put(key, stamped(response, print.body, print.hash)); })).then(function () { return print; });
  });
}

function keptHash(hit) {
  var known = hit.headers.get(KEPT_HASH);
  if (known) return Promise.resolve(known);
  // Kept by an earlier worker, before copies were stamped.
  return fingerprint(hit.clone()).then(function (print) { return print.hash; });
}

// The same content as the kept copy: a matching validator says so without
// reading the body; otherwise the fingerprints decide.
function unchanged(hit, response, hash) {
  var a = hit.headers.get('ETag');
  var b = response.headers.get('ETag');
  if (a && b && a === b) return Promise.resolve(true);
  var c = hit.headers.get('Last-Modified');
  var d = response.headers.get('Last-Modified');
  if (c && d && c === d && !a && !b) return Promise.resolve(true);
  return keptHash(hit).then(function (known) { return known === hash; });
}

// Whether the server answered the last request that went to it, and when it
// last did. Pages hear a change of the first (stx:reachability).
var reachable = true;
var reachedAt = 0;
function reached(yes) {
  if (yes) reachedAt = Date.now();
  if (yes === reachable) return;
  reachable = yes;
  announce({ type: 'stx:reachability', reachable: yes, at: reachedAt });
}
// A fetch to the server, noting whether it got there. Any answer counts,
// an error status included: the server was reached.
function network(request, init) {
  return fetch(request, init).then(function (response) {
    reached(true);
    return response;
  }, function (error) {
    // A TypeError is the network's; an abort is the page's own doing.
    if (!error || error.name !== 'AbortError') reached(false);
    throw error;
  });
}

// Every open page of the app hears what changed, so it can redraw.
function announce(message) {
  if (!self.clients || !self.clients.matchAll) return Promise.resolve();
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    list.forEach(function (client) {
      try { client.postMessage(message); }
      catch (error) {}
    });
  });
}

// Ask the network behind a kept copy that was already answered. A different
// answer replaces the copy and is announced; the same one only refreshes
// when it was kept.
function revalidate(request, cache, keys, hit, kind) {
  return network(request).then(function (response) {
    var staticPage = kind === 'page' && keepStaticPage(request, response);
    if ((noStore(response) || (kind === 'api' && !request.headers.get('Authorization') && isPrivateOrCookieVaried(response))) && !staticPage) {
      return Promise.all(keys.map(function (key) { return cache.delete(key); }));
    }
    if (!keepable(response, kind === 'api' ? request : null) && !staticPage) return;
    return store(cache, keys, response).then(function (print) {
      return unchanged(hit, response, print.hash).then(function (same) {
        if (same) return;
        var url = new URL(request.url);
        url.hash = '';
        return announce({ type: 'stx:updated', url: url.toString(), kind: kind, fragment: isFragment(request) });
      });
    });
  });
}

function keepStaticPage(request, response) {
  if (response.status !== 200 || response.redirected || response.type !== 'basic') return false;
  var pathname = new URL(request.url).pathname;
  if (S.staticPages.indexOf(pathname) !== -1) return true;
  // A route declared static: every value of it is the same shell.
  var dynamic = routeOf(pathname);
  return !!dynamic && S.staticPages.indexOf(dynamic.route.path) !== -1;
}

// A dynamic route's kept page, under a key no real path has.
function routeKey(route, fragment) {
  return variantUrl('/__stx_route__' + route.path, fragment);
}

function routeOf(pathname) {
  // The file router gives literal pages precedence over parameter routes.
  // Otherwise a slow /workouts/library first opens the /workouts/:id shell,
  // and its later response replaces that shell for every real workout too.
  if (S.exactPages.indexOf(pathname.replace(/\\/+$/, '') || '/') !== -1) return null;
  for (var i = 0; i < S.routes.length; i++) {
    var match = new RegExp(S.routes[i].re).exec(pathname);
    if (!match) continue;
    var params = {};
    S.routes[i].names.forEach(function (name, at) {
      try { params[name] = decodeURIComponent(match[at + 1]); }
      catch (error) { params[name] = match[at + 1]; }
    });
    return { route: S.routes[i], params: params };
  }
  return null;
}

// The route's kept page with the params asked for in its params script, so
// useRoute().params reads the value that was opened, not the one kept.
var PARAMS_SCRIPT = /(<script\\b[^>]*data-stx-route-params[^>]*>\\(function\\(\\)\\{var p=)[\\s\\S]*?(;window\\.__stx_rp)/;
function withParams(response, params) {
  return response.text().then(function (html) {
    var json = JSON.stringify(params).replace(/</g, '\\\\u003C').replace(/\\u2028/g, '\\\\u2028').replace(/\\u2029/g, '\\\\u2029');
    var body = html.replace(PARAMS_SCRIPT, function (all, open, close) { return open + json + close; });
    var headers = new Headers(response.headers);
    headers.delete('Content-Length');
    return new Response(body, { status: 200, headers: headers });
  });
}

// The stylesheets and scripts a kept page links to. Each page has its own
// generated CSS, fetched only when the page is shown: a screen kept at
// install but never opened online came up offline without its styles.
// Background installation must leave connections available for the page the
// person opens. Bound the whole response body, not just its response headers.
var backgroundQueue = [];
var backgroundActive = 0;
function startBackground(job) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, S.precacheTimeout);
  function finish() {
    clearTimeout(timer);
    backgroundActive--;
    drainBackground();
  }
  Promise.resolve().then(function () { return job.work(controller.signal); }).then(function (value) {
    finish();
    job.resolve(value);
  }, function (error) {
    finish();
    job.reject(error);
  });
}
function drainBackground() {
  while (backgroundActive < 2 && backgroundQueue.length) {
    backgroundActive++;
    startBackground(backgroundQueue.shift());
  }
}
function background(work) {
  return new Promise(function (resolve, reject) {
    backgroundQueue.push({ work: work, resolve: resolve, reject: reject });
    drainBackground();
  });
}

var keepingAssets = {};
var ASSET_REF = /<(?:link|script)\\b[^>]*?\\s(?:href|src)="(\\/[^"]+\\.(?:css|js))"/g;
function assetRefs(html) {
  var urls = [];
  var match;
  ASSET_REF.lastIndex = 0;
  while ((match = ASSET_REF.exec(html))) {
    if (urls.indexOf(match[1]) === -1) urls.push(match[1]);
  }
  return urls;
}

function keepAsset(cache, request, response) {
  return response.blob().then(function (body) { return cache.put(request, stamped(response, body, null)); });
}

function keepAssets(html) {
  var urls = assetRefs(html);
  return caches.open(ASSETS).then(function (cache) {
    return Promise.all(urls.map(function (url) {
        // A page and its fragment link the same files: one fetch each.
        if (!keepingAssets[url]) {
          keepingAssets[url] = cache.match(url).then(function (hit) {
            if (hit) return;
            return background(function (signal) {
              return fetch(url, { credentials: 'same-origin', headers: { 'Purpose': 'prefetch' }, signal: signal, priority: 'low' }).then(function (asset) {
                if (asset.status === 200) return keepAsset(cache, url, asset);
                delete keepingAssets[url];
              });
            });
          }).catch(function () { delete keepingAssets[url]; });
        }
        return keepingAssets[url];
    }));
  }).catch(function () {});
}

// Precaching renders each listed screen on the server, and it starts as the
// first page after sign-in loads. All at once (two at a time, about 60
// renders on one app) it took the server's CPU for minutes, and the pages a
// person was actually opening came back up to 2.7 times slower. So: one
// screen at a time; each only after the page's own requests have gone quiet;
// after a slow answer a pause as long as it took; and on 503, 408 or 429 a
// wait (Retry-After when the server gives one) and up to three more tries. A
// screen already kept for this build is not fetched again, so an install the
// browser cut short picks up where it stopped.
var foregroundAt = 0;
var foregroundOpen = 0;
var QUIET_WAIT_MAX = 30000;
var SLOW_ANSWER = 2000;
var BUSY = [503, 408, 429];
function noteForeground(event) {
  foregroundAt = Date.now();
  foregroundOpen++;
  var settled = false;
  var counted = { responded: false, settle: function () {
    if (settled) return;
    settled = true;
    foregroundOpen = Math.max(0, foregroundOpen - 1);
    foregroundAt = Date.now();
  } };
  try {
    var respond = event.respondWith.bind(event);
    event.respondWith = function (answer) {
      counted.responded = true;
      Promise.resolve(answer).then(counted.settle, counted.settle);
      return respond(answer);
    };
  }
  catch (error) { counted.responded = false; }
  return counted;
}
function pause(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, ms)); });
}
function quietNetwork() {
  if (!S.precacheQuiet) return Promise.resolve();
  var started = Date.now();
  return new Promise(function (resolve) {
    (function check() {
      var now = Date.now();
      if ((foregroundOpen === 0 && now - foregroundAt >= S.precacheQuiet) || now - started >= QUIET_WAIT_MAX) return resolve();
      setTimeout(check, Math.min(250, S.precacheQuiet));
    })();
  });
}
function retryAfterMs(response, attempt) {
  var given = response.headers.get('Retry-After');
  var seconds = given === null ? NaN : Number(given);
  if (isFinite(seconds) && seconds >= 0) return Math.min(60000, seconds * 1000);
  var at = given === null ? NaN : Date.parse(given);
  if (isFinite(at)) return Math.min(60000, Math.max(0, at - Date.now()));
  return 1000 * Math.pow(2, attempt);
}
function precacheOne(cache, page, fragment, attempt) {
  var key = page.key(fragment);
  return cache.match(key).then(function (kept) {
    if (kept) return null;
    return quietNetwork().then(function () {
      var headers = fragment ? { 'X-STX-Router': 'true', 'Accept': 'text/html', 'Purpose': 'prefetch' } : { 'Accept': 'text/html', 'Purpose': 'prefetch' };
      var started = Date.now();
      return background(function (signal) {
        return fetch(page.url, { headers: headers, credentials: 'same-origin', signal: signal, priority: 'low' }).then(function (response) {
          var took = Date.now() - started;
          if (BUSY.indexOf(response.status) !== -1) return { busy: retryAfterMs(response, attempt), took: took, html: null };
          if (response.status !== 200 || response.redirected) return { took: took, html: null };
          var copy = response.clone();
          return Promise.all([store(cache, [key], response), copy.text()]).then(function (parts) { return { took: took, html: parts[1] }; });
        });
      }).then(function (result) {
        if (result.busy !== undefined) {
          if (attempt >= 3) return null;
          return pause(result.busy).then(function () { return precacheOne(cache, page, fragment, attempt + 1); });
        }
        var rest = result.took > SLOW_ANSWER ? pause(Math.min(QUIET_WAIT_MAX, result.took)) : Promise.resolve();
        // Queue linked assets after releasing the page's slot. Waiting for
        // child jobs inside a bounded parent job would deadlock installation.
        return rest.then(function () { if (result.html !== null) return keepAssets(result.html); });
      });
    });
  }).catch(function () {});
}

function precache() {
  var wanted = S.pages.map(function (page) { return { url: page, key: function (fragment) { return variantUrl(page, fragment); } }; })
    .concat(S.routes.map(function (route) { return { url: route.sample, key: function (fragment) { return routeKey(route, fragment); } }; }));
  return caches.open(SHELL).then(function (cache) {
    var jobs = [];
    wanted.forEach(function (page) { jobs.push([page, false], [page, true]); });
    return jobs.reduce(function (previous, job) {
      return previous.then(function () { return precacheOne(cache, job[0], job[1], 0); });
    }, Promise.resolve());
  });
}

// Stylesheets and scripts no kept screen of this build links to, and that
// nothing fetched lately, are an earlier build's: dropped when this build
// takes over. Other files (images, fonts) are capped, least recently fetched
// first. Fetching refreshes a file's stamp, so one in use is never the oldest.
var ASSET_GRACE_MS = 24 * 60 * 60 * 1000;
function pruneAssets() {
  return Promise.all([caches.open(SHELL), caches.open(ASSETS)]).then(function (opened) {
    var shell = opened[0];
    var assets = opened[1];
    return shell.keys().then(function (pages) {
      return Promise.all(pages.map(function (page) {
        return shell.match(page).then(function (hit) { return hit ? hit.text() : ''; }).catch(function () { return ''; });
      }));
    }).then(function (htmls) {
      var linked = {};
      htmls.forEach(function (html) {
        assetRefs(html).forEach(function (url) { linked[new URL(url, self.location.origin).toString()] = true; });
      });
      return assets.keys().then(function (requests) {
        return Promise.all(requests.map(function (request) {
          return assets.match(request).then(function (hit) { return { request: request, at: hit ? Number(hit.headers.get(KEPT_AT) || 0) : 0 }; });
        }));
      }).then(function (entries) {
        var now = Date.now();
        var drops = [];
        var others = [];
        entries.forEach(function (entry) {
          var url = entry.request.url;
          if (/\\.(?:css|js)$/.test(new URL(url).pathname)) {
            // With no screen kept there is nothing to judge by: keep them.
            if (htmls.length && !linked[url] && now - entry.at > ASSET_GRACE_MS) drops.push(entry.request);
          }
          else others.push(entry);
        });
        if (others.length > S.assetsMax) {
          others.sort(function (a, b) { return a.at - b.at; });
          others.slice(0, others.length - S.assetsMax).forEach(function (entry) { drops.push(entry.request); });
        }
        return Promise.all(drops.map(function (request) { return assets.delete(request); }));
      });
    });
  }).catch(function () {});
}

// A new build waits for the one running to be let go (see 'message'), rather
// than taking over under a page that is on screen: its fragments would not
// match the page's build, and the router would reload under the person.
self.addEventListener('install', function (event) {
  event.waitUntil(precache());
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key.indexOf('stx-shell-') === 0 && key !== SHELL; }).map(function (key) { return caches.delete(key); }));
  }).then(pruneAssets).then(function () { return self.clients.claim(); }));
});

// When a page may let this build take over: asked outright (an "Update"
// button), the app starting cold, or no page of the app on screen.
function mayTakeOver(data) {
  if (data.force || data.reason === 'cold-start') return Promise.resolve(true);
  if (!self.clients || !self.clients.matchAll) return Promise.resolve(false);
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    if (data.reason === 'load' && list.length <= 1) return true;
    return !list.some(function (client) { return client.visibilityState === 'visible'; });
  });
}

// --- Media kept for offline: videos a page asked for (cacheMedia()) ---
// Stored whole and answered here, ranges included: a player seeks with Range
// requests, and the network may not be there to answer them. The index (url
// -> bytes, when) lives in the same cache, so eviction can go oldest first.
function mediaKey(url) {
  var u = new URL(url, self.location.origin);
  u.hash = '';
  return u.toString();
}

function readMediaIndex(cache) {
  return cache.match(MEDIA_INDEX).then(function (hit) { return hit ? hit.json() : {}; }).catch(function () { return {}; });
}

function writeMediaIndex(cache, index) {
  return cache.put(MEDIA_INDEX, new Response(JSON.stringify(index), { headers: { 'Content-Type': 'application/json' } }));
}

function keepMedia(urls) {
  return caches.open(MEDIA).then(function (cache) {
    return readMediaIndex(cache).then(function (index) {
      var wanted = urls.map(mediaKey);
      var chain = Promise.resolve();
      wanted.forEach(function (key) {
        chain = chain.then(function () {
          return cache.match(key).then(function (stored) {
            if (stored) {
              if (index[key]) { index[key].at = Date.now(); return null; }
              return stored;
            }
            // Browser quota eviction may have removed the cached blob while
            // leaving its index entry behind; re-fetch so offline playback works.
            if (index[key]) delete index[key];
            return fetch(key, { credentials: 'same-origin' }).then(function (response) {
              if (response.status !== 200 || !response.body) return null;
              var type = response.headers.get('Content-Type') || 'application/octet-stream';
              // Streamed into the cache, never held whole: a coach's 300 MB
              // upload read into one blob was enough for iOS to end the worker
              // part way, and nothing was kept.
              return cache.put(key, new Response(response.body, { headers: { 'Content-Type': type, 'Accept-Ranges': 'bytes' } })).then(function () {
                return cache.match(key);
              });
            });
          }).then(function (kept) {
            if (!kept) return;
            return kept.blob().then(function (blob) { index[key] = { bytes: blob.size, at: Date.now() }; });
          }).catch(function () {});
        });
      });
      return chain.then(function () {
        // Oldest first, until what is kept fits.
        var total = 0;
        var keys = Object.keys(index).sort(function (a, b) { return index[b].at - index[a].at; });
        var drops = [];
        keys.forEach(function (key) {
          total += index[key].bytes;
          if (total > S.mediaMax && wanted.indexOf(key) === -1) drops.push(key);
        });
        return Promise.all(drops.map(function (key) { delete index[key]; return cache.delete(key); }));
      }).then(function () { return writeMediaIndex(cache, index); }).then(function () { return Object.keys(index); });
    });
  });
}

function mediaResponse(request) {
  return caches.open(MEDIA).then(function (cache) {
    return cache.match(mediaKey(request.url)).then(function (hit) {
      if (!hit) return null;
      var range = request.headers.get('Range');
      if (!range) return hit;
      return hit.blob().then(function (blob) {
        var match = /^bytes=(\\d*)-(\\d*)$/.exec(range.trim());
        var size = blob.size;
        if (!match || (!match[1] && !match[2])) {
          return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
        }
        var start = match[1] ? Number(match[1]) : 0;
        var end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        if (!match[1] && match[2]) { start = Math.max(0, size - Number(match[2])); end = size - 1; }
        if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
        return new Response(blob.slice(start, end + 1), {
          status: 206,
          headers: {
            'Content-Type': hit.headers.get('Content-Type') || 'application/octet-stream',
            'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
            'Content-Length': String(end - start + 1),
            'Accept-Ranges': 'bytes',
          },
        });
      });
    });
  });
}

self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data.type === 'stx:reachability?') {
    // A page just opened: what this worker last saw of the server.
    event.waitUntil(announce({ type: 'stx:reachability', reachable: reachable, at: reachedAt }));
  }
  if (data.type === 'stx:clear-offline-data') {
    lastWrite = null;
    event.waitUntil(Promise.all([caches.delete(DATA), caches.delete(MEDIA)]));
  }
  if (data.type === 'stx:activate-update') {
    // Sent to the waiting worker. One already running ignores it: skipWaiting
    // does nothing once active.
    event.waitUntil(mayTakeOver(data).then(function (yes) { if (yes) return self.skipWaiting(); }));
  }
  if (data.type === 'stx:cache-media' && Array.isArray(data.urls)) {
    var reply = event.ports && event.ports[0];
    event.waitUntil(keepMedia(data.urls.filter(function (url) { return typeof url === 'string'; })).then(function (kept) {
      if (reply) reply.postMessage({ ok: true, kept: kept });
    }, function () {
      if (reply) reply.postMessage({ ok: false, kept: [] });
    }));
  }
});

// Whether the fallback screen may stand in for this path (S.fallbackScope).
function inFallbackScope(pathname) {
  var scope = S.fallbackScope;
  if (!scope || scope === '/') return true;
  return pathname === scope || pathname.indexOf(scope + '/') === 0;
}

// The fallback screen stands in for one this device has not kept whole. It
// says so, and the router then asks for the screen that was wanted as a
// fragment: one reached inside the app was kept that way.
function markFallback(response) {
  return response.text().then(function (html) {
    var head = html.indexOf('<head');
    var at = head === -1 ? -1 : html.indexOf('>', head) + 1;
    var mark = '<meta name="stx-offline-fallback" content="1">';
    var body = at > 0 ? html.slice(0, at) + mark + html.slice(at) : mark + html;
    var headers = new Headers(response.headers);
    headers.delete('Content-Length');
    return new Response(body, { status: 200, headers: headers });
  });
}

// The app starting cold (a navigation with no other page of it open) while a
// new build waits, with updateOnColdStart on: the new build takes over now, and
// this navigation goes to the network so it opens on the new build rather than
// the kept old one. Off, it opens at once on the kept build.
function coldStartUpdate(request) {
  var registration = self.registration;
  if (!S.updateOnColdStart || request.mode !== 'navigate' || !registration || !registration.waiting || !self.clients || !self.clients.matchAll) return Promise.resolve(false);
  return self.clients.matchAll({ type: 'window' }).then(function (list) {
    if (list.length > 1 || !registration.waiting) return false;
    registration.waiting.postMessage({ type: 'stx:activate-update', reason: 'cold-start' });
    return true;
  }).catch(function () { return false; });
}

// Whether every module bundle a kept page links to is kept too.
//
// A page's registry, stores and composables are /_stx/modules.<hash>.js,
// answered by the server process that rendered the page, and only by it: a
// deploy starts a process that has never heard of the old hashes and answers
// them 404. A kept page whose bundles are not kept beside it is therefore one
// that may never bind -- opened cold, it showed its markup with every {{ }}
// empty and no button working, until a revalidation happened to replace it.
// Such a copy is not answered first: the network is, and the copy only stands
// in when there is no network at all, where it is the best there is.
// ignoreVary: a script was kept under the browser's own request, whose
// Accept-Encoding a lookup by URL does not carry.
var MODULE_BUNDLE = /\\/_stx\\/modules\\.[0-9a-f]{16}\\.js/g;
function bundlesKept(response) {
  return response.clone().text().then(function (html) {
    var urls = [];
    var match;
    MODULE_BUNDLE.lastIndex = 0;
    while ((match = MODULE_BUNDLE.exec(html))) {
      if (urls.indexOf(match[0]) === -1) urls.push(match[0]);
    }
    if (!urls.length) return true;
    return caches.open(ASSETS).then(function (assets) {
      return Promise.all(urls.map(function (url) { return assets.match(url, { ignoreVary: true }); }));
    }).then(function (kept) {
      return kept.every(Boolean);
    });
  }).catch(function () { return true; });
}

function pageResponse(request, event) {
  var fragment = isFragment(request);
  var key = variantUrl(request.url, fragment);
  var dynamic = routeOf(new URL(request.url).pathname);
  var keys = dynamic ? [key, routeKey(dynamic.route, fragment)] : [key];
  return Promise.all([caches.open(SHELL), coldStartUpdate(request)]).then(function (opened) {
    var cache = opened[0];
    var networkFirst = opened[1] || wantsNetworkFirst(request, new URL(request.url).pathname);
    return cache.match(key).then(function (hit) {
      return (hit && !networkFirst ? bundlesKept(hit) : Promise.resolve(false)).then(function (whole) {
        if (whole) {
          keepAlive(event, revalidate(request, cache, keys, hit, 'page'));
          return hit;
        }
        // Kept, but without its module bundles: not shown while the network
        // might answer (bundlesKept).
        var partial = hit && !networkFirst;
        var asked = network(request).then(function (response) {
          if (keepable(response) || keepStaticPage(request, response)) keepAlive(event, store(cache, keys, response.clone()));
          return response;
        });
        // What stands in when the network is not there, or slow: the kept copy,
        // then a dynamic route's kept page, then the fallback screen.
        var standIn = function (offline) {
          if (hit && (!partial || offline)) return Promise.resolve(hit);
          var route = dynamic ? cache.match(routeKey(dynamic.route, fragment)) : Promise.resolve(null);
          return route.then(function (kept) {
            if (kept) return withParams(kept, dynamic.params);
            if (!offline) return null;
            if (!S.fallback || fragment || !inFallbackScope(new URL(request.url).pathname)) return Response.error();
            return cache.match(variantUrl(S.fallback, false)).then(function (fallback) { return fallback ? markFallback(fallback) : Response.error(); });
          });
        };
        return withTimeout(asked, S.timeout).catch(function () {
          return standIn(false).then(function (kept) {
            if (kept) {
              keepAlive(event, asked);
              return kept;
            }
            // Slower than the timeout, nothing kept to show: wait for it rather than fail.
            return asked.catch(function () { return standIn(true); });
          });
        });
      });
    });
  });
}

function assetResponse(request, event) {
  return caches.open(ASSETS).then(function (cache) {
    return cache.match(request).then(function (hit) {
      var network = fetch(request).then(function (response) {
        if (keepable(response)) keepAlive(event, keepAsset(cache, request, response.clone()));
        return response;
      });
      if (hit) {
        keepAlive(event, network);
        return hit;
      }
      return network;
    });
  });
}

// When the app last wrote to its API (any request but a GET). A copy kept
// before it is not answered at once: it would show the screen as if the
// write had not happened. Kept in the data cache so a restarted worker knows.
var lastWrite = null;
function lastWriteAt() {
  if (!lastWrite) {
    lastWrite = caches.open(DATA).then(function (cache) { return cache.match(LAST_WRITE); })
      .then(function (hit) { return hit ? hit.text() : '0'; })
      .then(function (text) { return Number(text) || 0; })
      .catch(function () { return 0; });
  }
  return lastWrite;
}
function noteWrite() {
  var at = Date.now();
  lastWrite = Promise.resolve(at);
  return caches.open(DATA).then(function (cache) { return cache.put(LAST_WRITE, new Response(String(at))); }).catch(function () {});
}

function apiResponse(request, event) {
  return hashOf(request.headers.get('Authorization') || '').then(function (who) {
    var u = new URL(request.url);
    u.searchParams.set('__stx_who', who);
    var key = u.toString();
    return Promise.all([caches.open(DATA), lastWriteAt()]).then(function (opened) {
      var cache = opened[0];
      return cache.match(key).then(function (hit) {
        var stale = hit && opened[1] > 0 && Number(hit.headers.get(KEPT_AT) || 0) <= opened[1];
        if (hit && !stale && !wantsNetworkFirst(request, u.pathname)) {
          keepAlive(event, revalidate(request, cache, [key], hit, 'api'));
          return hit;
        }
        var asked = network(request).then(function (response) {
          if (noStore(response) || (!request.headers.get('Authorization') && isPrivateOrCookieVaried(response))) keepAlive(event, cache.delete(key));
          if (keepable(response, request)) keepAlive(event, store(cache, [key], response.clone()));
          return response;
        });
        return withTimeout(asked, S.timeout).catch(function () {
          return hit || asked;
        });
      });
    });
  });
}

self.addEventListener('fetch', function (event) {
  var counted = noteForeground(event);
  try { answerFetch(event); }
  finally { if (!counted.responded) counted.settle(); }
});

function answerFetch(event) {
  var request = event.request;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method !== 'GET') {
    // Writes go straight to the network; only when they happened is noted.
    if (url.pathname.indexOf(S.api) === 0) keepAlive(event, noteWrite());
    return;
  }
  // Live status and other explicitly uncached reads must never be answered
  // from offline storage, including when the network fails.
  if (request.cache === 'no-store') {
    event.respondWith(network(request));
    return;
  }
  // Media kept for offline is answered from the device, a range included;
  // anything else asking for a range is the browser's to answer, since a
  // cache cannot hold a partial response.
  if (request.headers.has('Range') || /\\.(?:mp4|m4v|mov|webm|m3u8|mp3|m4a)$/i.test(url.pathname)) {
    event.respondWith(mediaResponse(request).then(function (kept) { return kept || fetch(request); }));
    return;
  }
  for (var i = 0; i < S.exclude.length; i++) {
    if (url.pathname.indexOf(S.exclude[i]) === 0) return;
  }
  if (url.pathname.indexOf(S.api) === 0) {
    event.respondWith(apiResponse(request, event));
    return;
  }
  if (url.pathname.indexOf('/_stx/') === 0 || url.pathname.indexOf('/assets/') === 0 || /\\.(?:js|css|woff2?|png|jpe?g|webp|avif|svg|ico)$/.test(url.pathname)) {
    event.respondWith(assetResponse(request, event));
    return;
  }
  var accept = request.headers.get('Accept') || '';
  if (request.mode === 'navigate' || isFragment(request) || accept.indexOf('text/html') !== -1) {
    event.respondWith(pageResponse(request, event));
  }
}
`
}
