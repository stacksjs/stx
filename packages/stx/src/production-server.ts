/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Production Server
 *
 * Serves pre-built stx pages from the .output/ directory.
 * Static pages are served directly. Dynamic pages are hydrated at request time.
 * SPA navigation gets pre-extracted fragments.
 *
 * @module production-server
 */

import fs from 'node:fs'
import path from 'node:path'
import { serve } from 'bun'
import { loadManifest, type BuildManifest, type ManifestRoute } from './manifest'
import { hydrateTemplateStream } from './template-hydrator'
import type { CompiledTemplate } from './template-compiler'
import { routerDisabledForDocument } from './document-tags'
import { extractContainerContent, extractLayoutMetadata, hasContainerRegion, layoutChanges, type LayoutMetadata, layoutTheRouterHas } from './app-shell'
import { pageShipsSignalsRuntime } from './runtime-injection'
import { isFileRequestPath, patternToRegex } from 'stx-router'
import { compressResponse } from './compression'
import { createPublicAssetFingerprinter } from './public-asset-fingerprints'
import { actionRedirectResponse, isActionableMethod } from './page-action'
import { FRAGMENT_CACHE_CONTROL, isSpaNavRequest, spaNavVaryHeaders } from './spa-nav'
import { createRouteRuleResolver } from './route-rules'
import { RouteResponseCache } from './route-response-cache'
import { productionApiDispatcher } from './server-api'
import { injectRuntimeConfig, resolveRuntimeConfig, withRuntimeConfig, type RuntimeConfigDefaults } from './runtime-config-server'

/**
 * Production server configuration.
 */
export interface ProductionServerOptions {
  /** Output directory from stx build (default: '.output') */
  outputDir?: string
  /** Server port (default: 3000) */
  port?: number
  /** Optional defaults override; environment overrides are read at startup. */
  runtimeConfig?: RuntimeConfigDefaults
  /** Custom request handler for API routes (runs before page routing) */
  onRequest?: (req: Request) => Response | Promise<Response> | null | Promise<null>
  /** Custom API routes */
  apiRoutes?: Record<string, (req: Request) => Response | Promise<Response>>
  /** Existing host router runs before manual/discovered endpoints; 404 falls through. */
  apiRouter?: { handleRequest: (request: Request) => Response | Promise<Response> }
}

/**
 * MIME types for static file serving. Matches the dev server's
 * `staticContentTypes` map in `bun-plugin/src/serve.ts`. Add new entries
 * to both places (or extract to a shared module if this happens often).
 */
const MIME_TYPES: Record<string, string> = {
  // Code
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  // Markup / docs
  '.html': 'text/html',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.pdf': 'application/pdf',
  // Images
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  // Audio / video
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  // Fonts
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
}

/**
 * Start the production server.
 *
 * Serves pre-built pages from .output/ with minimal per-request work:
 * - Static assets: served from disk with immutable cache headers
 * - SPA fragments: served from pre-extracted HTML files
 * - Static pages: served directly (zero processing)
 * - Dynamic pages: hydrated with request-time data
 */
/**
 * The page's layout when the router asking for it is on another one, else
 * null. Such a request is answered with the document: a fragment cut from
 * another layout is one the router would reject and fetch again, which made
 * a click across layouts two renders (see layoutChanges in stx-router).
 */
function layoutAcrossFor(request: Request, page: LayoutMetadata | null | undefined): LayoutMetadata | null {
  if (!page)
    return null
  const routerHas = layoutTheRouterHas(request.headers)
  return routerHas && layoutChanges(routerHas, page) ? page : null
}

/** The host a page was asked for: the one a proxy in front forwarded, or the request's own. */
function requestHost(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  return forwarded || request.headers.get('host') || new URL(request.url).host
}

/** The layout headers a document carries when it answers a router across layouts. */
function layoutHeaders(page: LayoutMetadata | null): Record<string, string> {
  return page ? { 'X-STX-Layout': page.layout, 'X-STX-Layout-Group': page.group } : {}
}

const FINGERPRINTED_ASSET_RE = /\.[0-9a-f]{8}\./

let streamingModulePromise: Promise<typeof import('./streaming')> | null = null
function loadStreamingModule(): Promise<typeof import('./streaming')> {
  streamingModulePromise ??= import('./streaming')
  return streamingModulePromise
}

function hasAnyKey(obj: object): boolean {
  for (const _ in obj)
    return true
  return false
}

export async function startProductionServer(options: ProductionServerOptions = {}): Promise<{ port: number, stop: () => void, invalidate: (pathname?: string) => void }> {
  const outputDir = path.resolve(options.outputDir || '.output')
  const publicRoot = path.resolve(outputDir, 'public')
  const publicRootPrefix = `${publicRoot}${path.sep}`
  const port = options.port ?? 3000

  // Load build manifest
  const manifest = loadManifest(outputDir)
  const publicAssets = manifest?.fingerprintAssets !== false
    ? createPublicAssetFingerprinter([{ directory: publicRoot }])
    : undefined
  if (!manifest) {
    console.error('[stx] No build manifest found. Run `stx build` first.')
    process.exit(1)
  }

  console.log(`[stx] Production server loading ${manifest.routes.length} routes...`)
  const resolveRule = createRouteRuleResolver(manifest.routeRules)
  const responseCache = new RouteResponseCache()
  const handleApi = productionApiDispatcher(outputDir, manifest.apiRoutes ?? [])
  const configFile = Bun.file(path.join(outputDir, 'server/runtime-config.json'))
  const runtimeDefaults = options.runtimeConfig ?? (await configFile.exists() ? await configFile.json() : undefined)
  const runtimeConfig = runtimeDefaults ? resolveRuntimeConfig(runtimeDefaults) : undefined

  // Pre-load compiled templates into memory
  const compiledTemplates = new Map<string, CompiledTemplate>()
  const staticPages = new Set<string>()
  const fragmentCache = new Map<string, string>()
  const layoutMetadataCache = new Map<string, LayoutMetadata>()
  // Read off the FULL compiled page, not the fragment: the runtime script sits
  // in <head>, which the fragment excludes by construction (#1827).
  const runtimeCache = new Map<string, boolean>()

  for (const route of manifest.routes) {
    try {
      const compiledPath = path.join(outputDir, route.compiledPath)
      const compiled = JSON.parse(await Bun.file(compiledPath).text()) as CompiledTemplate
      if (runtimeConfig) compiled.html = injectRuntimeConfig(compiled.html, runtimeConfig)
      compiledTemplates.set(route.pattern, compiled)
      if (!compiled.hasServerScripts && !hasAnyKey(compiled.placeholders)) {
        staticPages.add(route.pattern)
      }
      layoutMetadataCache.set(route.pattern, extractLayoutMetadata(compiled.html))
      runtimeCache.set(route.pattern, pageShipsSignalsRuntime(compiled.html))

      // Pre-load fragments
      const fragmentPath = path.join(outputDir, route.fragmentPath)
      // A page with no router container has no fragment to serve: its "fragment" is the whole body, which
      // would nest its own header and footer inside the page it is swapped into (stacksjs/stx#2143).
      if (!routerDisabledForDocument(compiled.html) && hasContainerRegion(compiled.html, manifest.routerContainer || 'main') && await Bun.file(fragmentPath).exists()) {
        const fragment = await Bun.file(fragmentPath).text()
        fragmentCache.set(route.pattern, runtimeConfig ? injectRuntimeConfig(fragment, runtimeConfig) : fragment)
      }
    }
    catch (error) {
      console.warn(`[stx] Failed to load route ${route.pattern}:`, error)
    }
  }

  // Build route matcher (exact match + param patterns)
  const exactRoutes = new Map<string, ManifestRoute>()
  const paramRoutes: Array<{ regex: RegExp, route: ManifestRoute, paramNames: string[] }> = []

  for (const route of manifest.routes) {
    if (route.hasParams) {
      // Convert pattern like '/player/:id' to regex
      // Shared compiler: the hand-rolled version captured `path*` as a name
      // including the asterisk and could not match across separators, so
      // catch-all routes worked in development and not in production.
      const { regex, params: paramNames } = patternToRegex(route.pattern, { page: true })
      paramRoutes.push({ regex, route, paramNames })
    }
    else {
      exactRoutes.set(route.pattern, route)
    }
  }

  // Start server
  const server = serve({
    port,
    async fetch(request) {
      // Every response leaves through here, so compression is applied once at
      // the boundary rather than at each of the two dozen places a Response is
      // constructed below. See src/compression.ts.
      const response = await withRuntimeConfig(runtimeConfig ?? resolveRuntimeConfig(), async () => {
        const url = new URL(request.url)
        const pathname = url.pathname
  
        // ── Custom API routes ──
        if (options.onRequest) {
          const response = await options.onRequest(request)
          if (response) return response
        }
        if (options.apiRouter) {
          const response = await options.apiRouter.handleRequest(request)
          if (response.status !== 404) return response
        }
        if (options.apiRoutes && Object.hasOwn(options.apiRoutes, pathname)) {
          return options.apiRoutes[pathname](request)
        }
        const apiResponse = await handleApi(request)
        if (apiResponse) return apiResponse

        // ── Static assets from public/ ──
        // Mounted at the URL root: .output/public/images/hero.jpg → /images/hero.jpg
        // Includes path traversal protection, URI decoding, directory skipping,
        // and fingerprinted-asset cache hints. Matches the dev server handler
        // in bun-plugin/src/serve.ts.
        if ((request.method === 'GET' || request.method === 'HEAD') && pathname !== '/') {
          const fingerprinted = publicAssets?.respond(pathname, request.method === 'HEAD')
          if (fingerprinted) return fingerprinted

          // Decode URI components and reject embedded NULs
          let safePathname: string
          try {
            safePathname = pathname.includes('%') ? decodeURIComponent(pathname) : pathname
          }
          catch {
            safePathname = pathname
          }

          if (!safePathname.includes('\0')) {
            // Resolve and verify the result stays inside publicRoot. path.resolve
            // normalizes .. segments before the prefix check, which is the
            // standard defense against directory traversal.
            const resolvedPath = path.resolve(publicRoot, `.${safePathname}`)
            const isInsidePublicRoot = resolvedPath === publicRoot
              || resolvedPath.startsWith(publicRootPrefix)

            if (isInsidePublicRoot) {
              try {
                const stat = await fs.promises.stat(resolvedPath)
                if (stat.isFile()) {
                  const ext = path.extname(resolvedPath).toLowerCase()
                  const contentType = Object.hasOwn(MIME_TYPES, ext) ? MIME_TYPES[ext] : 'application/octet-stream'

                  // Fingerprinted assets get immutable cache headers
                  const isFingerprinted = pathname.startsWith('/__stx/') || FINGERPRINTED_ASSET_RE.test(pathname)

                  return new Response(Bun.file(resolvedPath), {
                    headers: {
                      'Content-Type': contentType,
                      'Cache-Control': isFingerprinted
                        ? 'public, max-age=31536000, immutable'
                        : 'public, max-age=3600',
                    },
                  })
                }
              }
              catch {
                // File missing or unreadable — fall through
              }
            }
          }
        }
  
        // ── Route matching ──
        const isSpaNav = isSpaNavRequest(request)
        let matchedRoute: ManifestRoute | null = null
        let params: Record<string, string> = {}
  
        // Try exact match first
        matchedRoute = exactRoutes.get(pathname) || null
  
        // Try param routes
        if (!matchedRoute) {
          for (const { regex, route, paramNames } of paramRoutes) {
            const match = pathname.match(regex)
            if (match) {
              matchedRoute = route
              paramNames.forEach((name, i) => {
                params[name] = match[i + 1]
              })
              break
            }
          }
        }
  
        if (!matchedRoute) {
          // Try 404 error page first, then return plain 404. Note:
          // compiledTemplates is keyed by `route.pattern` (see the loader
          // at line ~105), so the lookup must use `errorPage.pattern`, NOT
          // `errorPage.compiledPath` — that was a pre-existing bug noticed
          // while wiring in the parallel /500 lookup for stacksjs/stx#1722.
          // It silently broke the entire 404.stx feature in production.
          // A request naming a file (`/favicon.ico`, `/wp-login.php`) gets
          // the plain answer, not a rendered page: nothing asked for HTML.
          const errorPage = isFileRequestPath(pathname) ? null : exactRoutes.get('/404') || null
          if (errorPage) {
            const compiled = compiledTemplates.get(errorPage.pattern)
            if (compiled) {
              return new Response(compiled.html, {
                status: 404,
                headers: { 'Content-Type': 'text/html' },
              })
            }
          }
          return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
        }
  
        const rule = resolveRule(pathname)
        const controlled = hasAnyKey(rule)
        return responseCache.respond(request, rule.cache, async () => {
        // ── SPA fragment response (only genuinely static artifacts) ──
        const candidate = compiledTemplates.get(matchedRoute.pattern)
        const isStatic = staticPages.has(matchedRoute.pattern)
        // A router on another layout cannot use a fragment of this page: it
        // is answered with the document, once, instead of a fragment it would
        // reject and ask for again (see layoutChanges in stx-router).
        const staticAcross = isSpaNav ? layoutAcrossFor(request, layoutMetadataCache.get(matchedRoute.pattern)) : null
        if (isSpaNav && !staticAcross && request.method === 'GET' && candidate && isStatic) {
          const fragment = fragmentCache.get(matchedRoute.pattern)
          if (fragment) {
            const layoutMetadata = layoutMetadataCache.get(matchedRoute.pattern)
            return new Response(fragment, {
              status: candidate.status ?? 200,
              headers: {
                'Content-Type': 'text/html',
                'X-STX-Fragment': 'true',
                // Lets a runtime-less page hand this navigation to a full load
                // rather than swapping in a fragment it can never hydrate (#1827).
                // Only sent when known: an unrecognised route leaves the router on
                // its own markup sniff rather than asserting a wrong answer.
                ...(runtimeCache.has(matchedRoute.pattern)
                  ? { 'X-STX-Runtime': runtimeCache.get(matchedRoute.pattern) ? 'true' : 'false' }
                  : {}),
                ...(layoutMetadata
                  ? {
                      'X-STX-Layout': layoutMetadata.layout,
                      'X-STX-Layout-Group': layoutMetadata.group,
                    }
                  : {}),
                // Two bodies live at this url — the document below and this
                // fragment — chosen by a request header, so the header is part
                // of the cache key and has to be declared. Without it a shared
                // cache stores whichever it saw first and serves that to
                // everyone; a stored fragment leaves every visitor on a page
                // with no doctype, stylesheet or nav (#1958).
                ...spaNavVaryHeaders(),
                ...(rule.cache ? {} : { 'Cache-Control': FRAGMENT_CACHE_CONTROL }),
              },
            })
          }
        }
  
        // ── Full page response ──
        // A submission is never answered from a pre-rendered representation.
        const isMutating = isActionableMethod(request.method)
        const compiled = compiledTemplates.get(matchedRoute.pattern)
        if (!compiled) {
          // Try the user's 500 error page first (mirrors the /404 lookup at
          // line ~229). Before stacksjs/stx#1722 this always returned a
          // bare "Internal Server Error" text response, so apps that ship
          // a branded `pages/500.stx` got an unbranded error in production.
          const errorPage = exactRoutes.get('/500') || null
          if (errorPage) {
            // Key by pattern (see the 404 path above and the loader at line ~105).
            const compiledError = compiledTemplates.get(errorPage.pattern)
            if (compiledError) {
              return new Response(compiledError.html, {
                status: 500,
                headers: { 'Content-Type': 'text/html' },
              })
            }
          }
          return new Response('Internal Server Error', { status: 500 })
        }
        if (matchedRoute.prerendered && isMutating)
          return new Response('Prerendered pages do not accept actions', { status: 405, headers: { Allow: 'GET, HEAD' } })
  
        // Static page — serve pre-rendered HTML directly (zero processing).
        // A submission never takes this path: a `Cache-Control: max-age=60`
        // copy of the pre-submit markup is exactly what "the action silently
        // did nothing" looks like, and a page with an action has a server
        // script anyway, so this only guards a page that has neither (#1847).
        if (!isMutating && isStatic) {
          return new Response(compiled.html, {
            // A page with no server script cannot decide a status at request
            // time, but it can still have declared one — `pages/410.stx` with
            // `definePageMeta({ status: 410 })`. Serving that under a 200 is
            // the same soft-error the dynamic path below fixes.
            status: compiled.status ?? 200,
            headers: {
              'Content-Type': 'text/html',
              // The one response here a shared cache is invited to keep, and
              // therefore the one that most needs to name the header the body
              // depends on. `public, max-age=60` without it lets a proxy hand
              // this document to the router, which swaps a whole <html> tree
              // inside the container.
              ...spaNavVaryHeaders(),
              'Cache-Control': 'public, max-age=60',
              ...layoutHeaders(staticAcross),
            },
          })
        }
  
        // Dynamic page — hydrate with request context
        try {
          const { html, boundaries, redirect, cookies, status, headers: pageHeaders } = await hydrateTemplateStream(compiled, {
            params,
            request,
            method: request.method,
            __stx_strict_hydration: controlled,
            __stx_runtime_config: runtimeConfig,
          })

          // A page action asked for a redirect (#1847). 303 rather than 302:
          // it is the status that makes a browser follow up with a GET, so a
          // reload or a Back does not resubmit the form.
          if (redirect)
            return actionRedirectResponse(redirect, cookies, pageHeaders)
          // Streaming SSR (#1746): a page that exported streamBoundaries streams
          // its shell first, then each boundary as its server-side data resolves.
          if (boundaries && boundaries.length > 0) {
            const { renderStreamingPage, streamToResponse } = await loadStreamingModule()
            const headers = new Headers({ ...spaNavVaryHeaders(), ...pageHeaders, 'Cache-Control': 'private, no-store' })
            for (const cookie of cookies ?? [])
              headers.append('Set-Cookie', cookie)
            const streamLayout = isSpaNav && !isMutating ? extractLayoutMetadata(html) : null
            const streamAcross = streamLayout ? layoutAcrossFor(request, streamLayout) : null
            const streamFragment = isSpaNav && !isMutating && !streamAcross && !routerDisabledForDocument(html) && hasContainerRegion(html, manifest.routerContainer || 'main')
            if (streamFragment && streamLayout) {
              headers.set('X-STX-Fragment', 'true')
              headers.set('X-STX-Runtime', pageShipsSignalsRuntime(html) ? 'true' : 'false')
              headers.set('X-STX-Layout', streamLayout.layout)
              headers.set('X-STX-Layout-Group', streamLayout.group)
            }
            for (const [name, value] of Object.entries(layoutHeaders(streamAcross)))
              headers.set(name, value)
            return streamToResponse(renderStreamingPage(streamFragment ? extractContainerContent(html, manifest.routerContainer || 'main', true) : html, boundaries, { timeoutMs: 30000 }), {
              status: status ?? compiled.status ?? 200,
              headers,
            })
          }
          /*
           * An action can set a cookie on a RE-RENDER too, not only on a
           * redirect (stacksjs/stx#1927).
           *
           * A sign-in that fails validation redraws the form, and the response
           * that redraws it is the one that has to carry a rotated CSRF token or
           * a cleared session. Attaching cookies only to the redirect would make
           * this work on the success path and silently not on the failure path,
           * which is the harder half to notice.
           */
          const headers = new Headers({
            'Content-Type': 'text/html',
            ...spaNavVaryHeaders(),
            ...(rule.cache ? {} : { 'Cache-Control': 'private, no-store' }),
          })
          for (const cookie of cookies ?? [])
            headers.append('Set-Cookie', cookie)
          for (const [name, value] of Object.entries(pageHeaders ?? {}))
            headers.set(name, value)
          headers.set('Vary', spaNavVaryHeaders(headers.get('Vary')).Vary)
          const pageLayout = isSpaNav && !isMutating ? extractLayoutMetadata(html) : null
          const pageAcross = pageLayout ? layoutAcrossFor(request, pageLayout) : null
          for (const [name, value] of Object.entries(layoutHeaders(pageAcross)))
            headers.set(name, value)
          if (isSpaNav && !isMutating && !pageAcross && !routerDisabledForDocument(html) && hasContainerRegion(html, manifest.routerContainer || 'main')) {
            const layout = pageLayout ?? extractLayoutMetadata(html)
            headers.set('X-STX-Fragment', 'true')
            headers.set('X-STX-Runtime', pageShipsSignalsRuntime(html) ? 'true' : 'false')
            headers.set('X-STX-Layout', layout.layout)
            headers.set('X-STX-Layout-Group', layout.group)
            return new Response(extractContainerContent(html, manifest.routerContainer || 'main', true), { status: status ?? compiled.status ?? 200, headers })
          }

          /*
           * The status the page decided for itself (stacksjs/stx#1990).
           *
           * A page addressed by a dynamic segment cannot know whether the
           * record exists until it has looked, and the server block that looks
           * is re-run per request right here. Until this, whatever it decided
           * was dropped on the floor: `/features/nonsense` rendered "no feature
           * by that name" under a 200, which tells a crawler, a cache and an
           * uptime check that the URL is a real page.
           */
          return new Response(html, { status: status ?? compiled.status ?? 200, headers })
        }
        catch (error) {
          console.error(`[stx] Hydration error for ${pathname}:`, error)
          if (controlled)
            return new Response('Internal Server Error', { status: 500 })
          // Fallback to pre-rendered HTML
          return new Response(compiled.html, {
            headers: { 'Content-Type': 'text/html' },
          })
        }
        })
      })
      return compressResponse(request, request.method === 'HEAD' ? response : publicAssets?.rewrite(response, requestHost(request)) ?? response)
    },
  })

  console.log(`[stx] Production server running at http://localhost:${server.port}`)
  console.log(`[stx] Serving ${manifest.routes.length} routes (${compiledTemplates.size} pre-loaded)`)

  return { port: server.port!, stop: () => { responseCache.invalidate(); server.stop() }, invalidate: pathname => responseCache.invalidate(pathname) }
}
