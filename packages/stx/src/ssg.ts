import { minifyClassicScript } from './env'
import { collapseInterTagWhitespace } from './html-minify'
/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Static Site Generation (SSG) with Incremental Static Regeneration (ISR)
 *
 * Pre-renders pages at build time for optimal performance and SEO.
 * Supports on-demand revalidation for dynamic content.
 *
 * ## Features
 *
 * - Build-time page generation from file-based routes
 * - Dynamic route handling with getStaticPaths()
 * - Incremental Static Regeneration (ISR)
 * - Automatic sitemap generation
 * - RSS feed generation
 * - Content source integrations (Markdown, CMS, API)
 * - Parallel page generation
 * - Build caching for faster rebuilds
 *
 * ## Usage
 *
 * ```typescript
 * import { generateStaticSite, defineStaticPaths } from 'stx/ssg'
 *
 * // Generate entire site
 * await generateStaticSite({
 *   pagesDir: 'pages',
 *   outputDir: 'dist',
 *   revalidate: 3600, // ISR: revalidate every hour
 * })
 * ```
 *
 * For dynamic routes, export getStaticPaths in your template:
 * ```html
 * <script server>
 * export async function getStaticPaths() {
 *   const posts = await fetchPosts()
 *   return posts.map(post => ({
 *     params: { slug: post.slug },
 *     props: { post }
 *   }))
 * }
 * </script>
 * ```
 *
 * @module ssg
 */

import { insertBeforeHeadClose } from './document-tags'
import type { StxOptions } from './types'
import fs from 'node:fs'
import path from 'node:path'
import { CONVENTIONAL_ASSET_OUTPUT, CONVENTIONAL_ASSET_ROOT, resolveConventionalAssetRoot } from './asset-roots'
import { externalizeSharedAssets } from './build-externalize'
import { externalizeStaticFragmentScripts } from './build-externalize-fragments'
import {
  downlevelBuiltOutputToEs2019,
  isLegacyEs2019Target,
  normalizeBrowserJsTarget,
  rewriteBuiltOutputToRelativePaths,
  type BrowserJsTarget,
} from './legacy-js-target'
import { formatNamedCssGroupFallback, type NamedCssGroupFallback, shareGeneratedCss } from './build-share-css'
import { bundleNamedCssGroups, namedCssGroup, type NamedCssGroupPlan } from './build-css-bundles'
import { createSsgCssScope, type SsgCssScope } from './ssg-css-scope'
import { writeServeCssGroups } from './serve-css-groups'
import { finalizeStaticCsp } from './csp-build'
import { clientBundleDependencies } from './client-script-bundler'
import { externalizeRepeatedAssets } from './build-externalize-repeated'
import { fingerprintBuiltPages } from './public-asset-fingerprints'
import { publicEnvFingerprint } from './public-env'
import { createRouter, type Route } from './router'
import { processDirectives, injectRouterScript } from './process'
import { extractIslandChunks, injectIslandChunkPrefetch } from './island-chunking'
import { emitStaticFragments } from './static-fragments'
import { loadStxConfig } from './config'
import { generateLayoutTypes } from './layout-types'
import { extractPageMetaFromSource } from './page-meta'
import { resolveSiteUrl, siteUrlFallbackWarning } from './site-url'
import { generateRobotsTxt } from './seo'
import { stateDir } from './state-dir'
import { scanScriptTags } from './signal-processing'
import { defineStaticPaths, readStaticPaths } from './ssg-static-paths'
export { defineStaticPaths } from './ssg-static-paths'
import { injectCss } from './dev-server/ts-css'
import { clearBundleFailures, getBundleFailures } from './client-script-bundler'
import {
  loadMiddlewareFromDirectory,
  runMiddleware,
  createMiddlewareContext,
  createRouteLocation,
  clearMiddleware,
  getMiddlewareNames,
} from './route-middleware'

// =============================================================================
// Types
// =============================================================================

export interface SSGConfig {
  /**
   * Client-side router options, forwarded verbatim to the injected router.
   *
   * Read here as `options.router` when the page is generated. Previously typed
   * only as an `any` cast at the call site, which let `buildApp` omit it
   * without the compiler noticing — so a project that configured `container`
   * or `prefetch` got the client's built-in defaults instead.
   */
  router?: StxOptions['router']
  /** Directory containing pages (default: 'pages') */
  pagesDir?: string
  /**
   * Directory `@include` resolves against. Defaults to the config's
   * `partialsDir`.
   *
   * `pagesDir`, `publicDir` and `outputDir` were all overridable here and these
   * two were not, so a caller could point the build at one directory layout and
   * silently get another for its partials (stacksjs/stx#1921).
   */
  partialsDir?: string
  /** Directory components resolve against. Defaults to the config's `componentsDir`. */
  componentsDir?: string
  /**
   * Fail the build when an `@include` cannot be resolved (default: true).
   *
   * A failed include renders the error into the page and, before this, left the
   * build reporting `Failed: 0` with exit 0 — so the only way to find it was to
   * read the emitted HTML, which is exactly what nobody does when the build says
   * success. An unresolvable include is not a recoverable condition in a build:
   * it produces a file you would never knowingly deploy.
   *
   * Set `false` for the old behaviour.
   */
  failOnIncludeError?: boolean
  /**
   * Fail the build when a `<script server>` fails (default: true).
   *
   * The same condition as `failOnIncludeError`, for the other half of the page.
   * A failed server script leaves every variable it declared undefined, so the
   * page is written with its content missing -- empty headings, `{{ name }}` as
   * literal text, or an error banner where a component should be -- while the
   * build reports `Failed: 0` and exits 0.
   *
   * That is not a theoretical ordering: an app shipped 13 of 46 pages as
   * nothing but a banner printing an absolute build-machine path to visitors,
   * and what caught it was an unrelated responsive check noticing the banner
   * overflowed a 390px viewport (stacksjs/stx#2035).
   *
   * Only the failures that are certainly bugs count -- a module that does not
   * resolve, a script that does not parse, a binding that does not exist. A
   * script reaching for `window` is not one of them.
   *
   * Set `false` for the old behaviour.
   */
  failOnServerScriptError?: boolean
  /** Output directory for generated files (default: 'dist') */
  outputDir?: string
  /** Base URL for the site (default: '/'). Use `'./'` for offline relative-path static output. */
  baseUrl?: string
  /** Browser JavaScript syntax target (`'esnext'`, `'es2019'`, or `'chrome74'`). */
  target?: BrowserJsTarget
  /** Site domain for absolute URLs */
  domain?: string
  /** Enable ISR with revalidation time in seconds */
  revalidate?: number | false
  /** Generate sitemap.xml */
  sitemap?: boolean
  /**
   * Routes to keep out of sitemap.xml (#1866).
   *
   * Strings match a URL exactly or as a `/prefix/` when they end in `/`;
   * RegExps are tested against the URL. A page can also exclude itself with
   * `definePageMeta({ sitemap: false })` or by declaring a `noindex` robots
   * meta, which is checked without needing this list.
   *
   * @example
   * ```ts
   * sitemapExclude: ['/login', '/account/', /^\/admin/]
   * ```
   */
  sitemapExclude?: (string | RegExp)[]
  /**
   * Generate robots.txt (default: true).
   *
   * Written from the same resolved site URL as the sitemap, with a `Sitemap:`
   * line pointing at it, and a `Disallow` for every `sitemapExclude` entry —
   * so the two files cannot disagree about what is public.
   */
  robots?: boolean | RobotsConfig
  /** Generate RSS feed */
  rss?: boolean | RSSConfig
  /** Parallel page generation limit (default: 10) */
  concurrency?: number
  /** Enable build caching for pages without server scripts or data loaders (default: true). */
  cache?: boolean
  /** Cache directory (default: `ssg-cache` inside the state directory) */
  cacheDir?: string
  /** Custom content loaders */
  contentLoaders?: ContentLoader[]
  /** Pre-render hooks */
  hooks?: SSGHooks
  /** Minify HTML output (default: true) */
  minify?: boolean
  /** Defer ordered classic scripts. Defaults to the project's setting. */
  deferScripts?: boolean
  /**
   * Share the generated utility stylesheet across pages: one sheet of the
   * rules enough pages carry, linked first, and a small sheet per page with
   * the rest (build-share-css.ts). Defaults to the project's setting, then on.
   */
  shareCss?: boolean
  /** Override the configured production stylesheet artifact, or skip emitting it for this build. */
  serveCssGroups?: string | false
  /** Generate 404 page */
  generate404?: boolean
  /** Additional files to copy to output */
  publicDir?: string
  /** Fingerprint local asset URLs in rendered pages. Defaults to true. */
  fingerprintAssets?: boolean
  /** Trailing slash behavior */
  trailingSlash?: boolean
  /** Clean output directory before build */
  cleanOutput?: boolean
  /**
   * Extra input folded into every page's cache key.
   *
   * A page's key is its own file plus the dependencies collected while
   * rendering it, which covers templates, components and layouts and nothing
   * else. Anything build-wide — the Css config, an env var the pages read
   * — is invisible to it, and a build that reports every route `Cached` and
   * exits 0 gives no signal that it used the old value (#1940).
   *
   * Defaults to a digest of the resolved Css config. Set it to add your
   * own build inputs; set it to a constant to opt out of that default.
   */
  cacheSalt?: string
  /**
   * Per-island chunking (#1746): lift each `client="<trigger>"` island's inline
   * setup script into a content-hashed chunk under `_stx/islands/` that the
   * runtime fetches only on the hydration trigger. Default `false` (opt-in) —
   * when off, builds are byte-identical and islands stay inline.
   */
  chunkIslands?: boolean
  /**
   * Emit `<link rel="prefetch" as="script">` hints for `visible`/`idle` island
   * chunks so they warm in cache before the trigger fires (instant hydration,
   * still no inline JS). `interaction`/`media:` islands are skipped. Requires
   * `chunkIslands`. Default `false` — trades some idle bandwidth for latency.
   */
  prefetchIslands?: boolean
  /**
   * Stamp Subresource Integrity (`sha384`) on island chunks so the runtime pins
   * them against tampering and a strict CSP can require SRI. Requires
   * `chunkIslands`. Default `false` — only enable when chunks are served
   * byte-for-byte unchanged (no CDN/proxy transform).
   */
  integrityIslands?: boolean
}

/** robots.txt options for the static build (#1866). */
export interface RobotsConfig {
  /** Extra paths to disallow, on top of `sitemapExclude`. */
  disallow?: string[]
  /** Paths to explicitly allow. Defaults to `['/']`. */
  allow?: string[]
  /** User agent the rules apply to. Defaults to `*`. */
  userAgent?: string
  /** Emit the `Sitemap:` line (default: true when a sitemap is generated). */
  sitemap?: boolean
}

export interface RSSConfig {
  title: string
  description: string
  link: string
  language?: string
  copyright?: string
  /** Function to get items for RSS feed */
  getItems?: () => Promise<RSSItem[]>
}

export interface RSSItem {
  title: string
  link: string
  description?: string
  pubDate?: Date
  author?: string
  categories?: string[]
  guid?: string
}

export interface StaticPath {
  /** Route parameters */
  params: Record<string, string>
  /** Props to pass to the page */
  props?: Record<string, unknown>
  /** Page-specific revalidation time (overrides global) */
  revalidate?: number | false
}

export interface StaticPathsResult {
  paths: StaticPath[]
  /** Fallback behavior for paths not returned */
  fallback?: 'blocking' | 'static' | false
}

export interface ContentLoader {
  /** Name of the loader */
  name: string
  /** File extensions this loader handles */
  extensions: string[]
  /** Load content from file */
  load: (filePath: string) => Promise<ContentResult>
}

export interface ContentResult {
  /** Rendered HTML content */
  content: string
  /** Frontmatter/metadata */
  data: Record<string, unknown>
  /** Table of contents (for markdown) */
  toc?: TocItem[]
}

export interface TocItem {
  id: string
  text: string
  level: number
  children?: TocItem[]
}

export interface SSGHooks {
  /** Called before build starts */
  onBuildStart?: () => void | Promise<void>
  /** Called after build completes */
  onBuildEnd?: (result: SSGResult) => void | Promise<void>
  /** Called before each page is rendered */
  onPageStart?: (route: string) => void | Promise<void>
  /** Called after each page is rendered */
  onPageEnd?: (route: string, html: string) => void | Promise<void>
  /** Called on build error */
  onError?: (error: Error, route?: string) => void | Promise<void>
}

export interface SSGResult {
  /** Total pages generated */
  totalPages: number
  /** Successfully generated pages */
  successCount: number
  /** Failed pages */
  failedCount: number
  /** Pages that were cached */
  cachedCount: number
  /** Build time in milliseconds */
  buildTime: number
  /** Generated sitemap path */
  sitemapPath?: string
  /** Generated RSS path */
  rssPath?: string
  /** Individual page results */
  pages: PageResult[]
  /** Errors encountered */
  errors: PageError[]
  /**
   * Per-island chunking stats (#1746), present only when `chunkIslands` emitted
   * any chunks: `count` unique (content-addressed) chunk files and `totalBytes`
   * of island JS moved out of inline HTML into lazily-fetched chunks.
   */
  islandChunks?: { count: number, totalBytes: number }
}

export interface PageResult {
  route: string
  outputPath: string
  size: number
  cached: boolean
  revalidateAt?: number
}

export interface PageError {
  route: string
  error: Error
}

export interface ISRCache {
  /** Get cached page */
  get: (route: string) => Promise<CachedPage | null>
  /** Set cached page */
  set: (route: string, page: CachedPage) => Promise<void>
  /** Invalidate cached page */
  invalidate: (route: string) => Promise<void>
  /** Invalidate all pages matching pattern */
  invalidatePattern: (pattern: RegExp) => Promise<void>
  /** Check if page needs revalidation */
  needsRevalidation: (route: string) => Promise<boolean>
}

export interface CachedPage {
  html: string
  generatedAt: number
  revalidateAfter: number
  etag: string
  headers?: Record<string, string>
}

// =============================================================================
// Build Cache
// =============================================================================

interface BuildCacheEntry {
  hash: string
  html: string
  generatedAt: number
  dependencies: string[]
}

class BuildCache {
  private cacheDir: string
  private cache: Map<string, BuildCacheEntry> = new Map()
  private loaded = false
  /**
   * Build-wide inputs that are not any one page's file or dependency.
   *
   * The dependency list is collected while rendering a page, so it holds the
   * templates, components and layouts that page reached — and nothing else. The
   * Css config is not in it, yet it decides the stylesheet every page
   * ships. Editing a preflight or the safelist therefore produced a build that
   * reported `Cached: 24`, exited 0, and emitted the old CSS: the one edit that
   * applies to every page was the one the key ignored.
   *
   * Folded into every page's hash, so a change here misses every route at once.
   */
  private salt: string

  constructor(cacheDir: string, salt = '') {
    this.cacheDir = cacheDir
    this.salt = salt
  }

  async load(): Promise<void> {
    if (this.loaded) return

    const cacheFile = path.join(this.cacheDir, 'build-cache.json')
    if (await Bun.file(cacheFile).exists()) {
      try {
        const data = JSON.parse(await Bun.file(cacheFile).text())
        for (const [key, value] of Object.entries(data)) {
          this.cache.set(key, value as BuildCacheEntry)
        }
      }
catch {
        // Ignore corrupt cache
      }
    }
    this.loaded = true
  }

  async save(): Promise<void> {
    await fs.promises.mkdir(this.cacheDir, { recursive: true })
    const cacheFile = path.join(this.cacheDir, 'build-cache.json')
    const data: Record<string, BuildCacheEntry> = {}
    for (const [key, value] of this.cache) {
      data[key] = value
    }
    await Bun.write(cacheFile, JSON.stringify(data))
  }

  getHash(filePath: string, dependencies: string[]): string {
    const stats = fs.statSync(filePath)
    let hashInput = `${this.salt}|${filePath}:${stats.mtimeMs}`

    for (const dep of dependencies) {
      if (fs.existsSync(dep)) {
        const depStats = fs.statSync(dep)
        hashInput += `:${dep}:${depStats.mtimeMs}`
      }
    }

    // Simple hash
    let hash = 0
    for (let i = 0; i < hashInput.length; i++) {
      const char = hashInput.charCodeAt(i)
      hash = ((hash << 5) - hash) + char
      hash = hash & hash
    }
    return Math.abs(hash).toString(36)
  }

  // Re-validate against the dependencies recorded at last set() time. Callers
  // don't know what the page's deps are before they render it (they're
  // collected during processDirectives), so the cache uses the previous
  // build's dep list as a quick re-validation check. If any of those deps'
  // mtimes have changed, the cached entry is stale and we report a miss so
  // the caller re-renders and refreshes the dep list via set(). The first
  // build of a route has no entry, so it always misses. See stacksjs/stx#1717.
  get(route: string, filePath: string): string | null {
    const entry = this.cache.get(route)
    if (!entry) return null

    // Server code can read an API, database or environment without any source
    // mtime changing. Re-execute it on every build, including in transitive
    // components/layouts/includes. Inspect the stored dependency list so old
    // cache entries also refresh automatically (https://github.com/stacksjs/stx/issues/2134).
    // Keep writing entries: their dependencies tell the next build which
    // templates it must inspect before deciding whether HTML is reusable.
    const hasDataLoader = companionDataFiles(filePath).some(file => fs.existsSync(file))
    const hasServerScript = [filePath, ...entry.dependencies ?? []].some(file =>
      file.endsWith('.stx') && fs.existsSync(file)
      && scanScriptTags(fs.readFileSync(file, 'utf8')).some(script => /\bserver\b/.test(script.attrs)),
    )
    if (hasDataLoader || hasServerScript) {
      this.cache.delete(route)
      return null
    }

    const currentHash = this.getHash(filePath, entry.dependencies ?? [])
    if (entry.hash !== currentHash) {
      this.cache.delete(route)
      return null
    }

    return entry.html
  }

  set(route: string, filePath: string, dependencies: string[], html: string): void {
    const hash = this.getHash(filePath, dependencies)
    this.cache.set(route, {
      hash,
      html,
      generatedAt: Date.now(),
      dependencies,
    })
  }
}

// =============================================================================
// ISR Cache Implementation
// =============================================================================

class FileISRCache implements ISRCache {
  private cacheDir: string

  constructor(cacheDir: string) {
    this.cacheDir = cacheDir
  }

  private getFilePath(route: string): string {
    const safeName = route.replace(/[^a-zA-Z0-9]/g, '_') + '.json'
    return path.join(this.cacheDir, 'isr', safeName)
  }

  async get(route: string): Promise<CachedPage | null> {
    const filePath = this.getFilePath(route)
    if (!await Bun.file(filePath).exists()) return null

    try {
      const data = JSON.parse(await Bun.file(filePath).text())
      return data as CachedPage
    }
catch {
      return null
    }
  }

  async set(route: string, page: CachedPage): Promise<void> {
    const filePath = this.getFilePath(route)
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
    await Bun.write(filePath, JSON.stringify(page))
  }

  async invalidate(route: string): Promise<void> {
    const filePath = this.getFilePath(route)
    if (await Bun.file(filePath).exists()) {
      await fs.promises.unlink(filePath)
    }
  }

  async invalidatePattern(pattern: RegExp): Promise<void> {
    const isrDir = path.join(this.cacheDir, 'isr')
    if (!fs.existsSync(isrDir)) return

    const files = await fs.promises.readdir(isrDir)
    for (const file of files) {
      const route = file.replace(/_/g, '/').replace('.json', '')
      if (pattern.test(route)) {
        await fs.promises.unlink(path.join(isrDir, file))
      }
    }
  }

  async needsRevalidation(route: string): Promise<boolean> {
    const cached = await this.get(route)
    if (!cached) return true
    return Date.now() > cached.revalidateAfter
  }
}

// =============================================================================
// Route Discovery
// =============================================================================

/**
 * Generate all static paths for a route
 */
// eslint-disable-next-line pickier/no-unused-vars
async function generatePathsForRoute(route: Route): Promise<Array<{
  url: string
  params: Record<string, string>
  props?: Record<string, unknown>
  revalidate?: number | false
}>> {
  const results: Array<{
    url: string
    params: Record<string, string>
    props?: Record<string, unknown>
    revalidate?: number | false
  }> = []

  if (!route.isDynamic) {
    // Static route - single path
    results.push({
      url: route.pattern,
      params: {},
    })
  }
else {
    // Dynamic route - need getStaticPaths
    const outcome = await readStaticPaths(route.filePath)
    if (outcome.kind === 'error') {
      throw new Error(`getStaticPaths ${outcome.phase} failed for ${route.pattern} (${route.filePath}): ${outcome.error.message}`, { cause: outcome.error })
    }
    if (outcome.kind === 'absent') {
      console.warn(`Warning: Dynamic route ${route.pattern} (${route.filePath}) has no getStaticPaths`)
      return results
    }
    const staticPaths = outcome.value
    if (staticPaths.paths.length === 0) {
      console.info(`getStaticPaths returned no paths for dynamic route ${route.pattern} (${route.filePath})`)
      return results
    }

    for (const pathConfig of staticPaths.paths) {
      // Build URL from params
      let url = route.pattern
      for (const [key, value] of Object.entries(pathConfig.params)) {
        url = url.replace(`:${key}`, value).replace(`:${key}*`, value)
      }

      results.push({
        url,
        params: pathConfig.params,
        props: pathConfig.props,
        revalidate: pathConfig.revalidate,
      })
    }
  }

  return results
}

// =============================================================================
// Page Generation
// =============================================================================

/**
 * Load data from a companion .data.ts file
 * e.g., pages/mail/welcome.stx -> pages/mail/welcome.data.ts
 */
function companionDataFiles(templatePath: string): string[] {
  return [
    templatePath.replace(/\.stx$/, '.data.ts'),
    templatePath.replace(/\.stx$/, '.data.js'),
    templatePath + '.data.ts',
    templatePath + '.data.js',
  ]
}

async function loadDataFile(templatePath: string): Promise<Record<string, unknown> | null> {
  for (const dataFile of companionDataFiles(templatePath)) {
    if (await Bun.file(dataFile).exists()) {
      try {
        // Use dynamic import to load the data file
        const dataModule = await import(dataFile)

        // Support both default export and named exports
        if (typeof dataModule.default === 'function') {
          // export default async function() { return { ... } }
          return await dataModule.default()
        }
else if (typeof dataModule.default === 'object') {
          // export default { ... }
          return dataModule.default
        }
else if (typeof dataModule.getData === 'function') {
          // export function getData() { return { ... } }
          return await dataModule.getData()
        }
else {
          // export const user = { ... }; export const items = [...]
          const { default: _, ...namedExports } = dataModule
          return namedExports
        }
      }
catch (error) {
        console.error(`Error loading data file ${dataFile}:`, error)
      }
    }
  }

  return null
}

/**
 * Extract and execute getStaticProps from a template's server script
 */
async function extractStaticProps(
  content: string,
  params: Record<string, string>,
  filePath: string
): Promise<Record<string, unknown> | null> {
  // Look for <script server> block with getStaticProps
  const serverScriptMatch = content.match(/<script\s+server\b[^>]*>([\s\S]*?)<\/script>/i)
  if (!serverScriptMatch) return null

  const scriptContent = serverScriptMatch[1]
  if (!scriptContent.includes('getStaticProps')) return null

  try {
    // Extract and evaluate the function
    const fnMatch = scriptContent.match(
      /(?:export\s+)?(?:async\s+)?function\s+getStaticProps\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/
    )
    if (!fnMatch) return null

    // Create a safe evaluation context with params available
    const asyncFn = new Function('params', `
      return (async function getStaticProps() {
        ${fnMatch[1]}
      })()
    `)

    const result = await asyncFn(params)
    return result as Record<string, unknown>
  }
catch (error) {
    console.error(`Error executing getStaticProps in ${filePath}:`, error)
    return null
  }
}

/**
 * Whether a page declares an `action` — the export that receives its own POST.
 *
 * Exported so the rule is testable without running a build. A page action
 * cannot run in a static build: `action` receives a POST, and a static build
 * produces files, so there is no server left to receive one (stacksjs/stx#1847).
 */
export function declaresPageAction(source: string): boolean {
  return /(?:^|[^\w$.])(?:export\s+)?(?:async\s+)?function\s+action\s*\(/.test(source)
    || /(?:^|[^\w$.])(?:export\s+)?(?:const|let|var)\s+action\s*=/.test(source)
}

/**
 * Render a single page
 */
async function renderPage(
  route: Route,
  params: Record<string, string>,
  props: Record<string, unknown> = {},
  options: SSGConfig,
  stxConfig: Record<string, unknown>,
  emitIslandChunks = false,
  cssScope?: SsgCssScope | null,
): Promise<{ html: string, dependencies: string[], includeFailures: string[], serverScriptFailures: string[] }> {
  const content = await Bun.file(route.filePath).text()

  // 1. Load data from companion .data.ts file
  const dataFileProps = await loadDataFile(route.filePath)

  // 2. Extract and execute getStaticProps from server script
  const staticProps = await extractStaticProps(content, params, route.filePath)

  // Merge all data sources: dataFile < staticProps < explicit props < params
  // Later sources override earlier ones
  const context = {
    ...(dataFileProps || {}),
    ...(staticProps || {}),
    ...props,
    params,
    $route: {
      path: route.pattern,
      params,
    },
  }

  // Process the template with proper arguments.
  //
  // autoShell: true makes processDirectives wrap the output in a full HTML
  // document (<!doctype>, <html>, <head>, <body>) using the head config from
  // stx.config.ts. Without it the SSG writes bare fragments to disk, so the
  // bodyClass (e.g. `bg-black text-white`) never has a <body> to attach to
  // and pages render with default browser styles.
  const dependencies = new Set<string>()
  const initialCssScope = cssScope ? await cssScope.resolveForPage(route.filePath) : null
  const initialExtraCssClasses = initialCssScope && initialCssScope.classes.length > 0
    ? initialCssScope.classes
    : undefined
  /*
   * Include failures, collected rather than swallowed (stacksjs/stx#1921).
   *
   * `processIncludes` renders the failure where the markup should have been and
   * carries on, which is right in dev and wrong in a build: it writes a file
   * with an ANSI error banner in it and nothing else in the pipeline can see it.
   * The caller decides what to do; this only makes it knowable.
   */
  const includeFailures: string[] = []
  /*
   * Server script failures, collected the same way and for the same reason.
   * The script's own file, not the page being rendered: a view's script
   * extracted inside its layout reports the view, which is the file to go fix.
   */
  const serverScriptFailures: string[] = []
  const stxOptions = {
    ...stxConfig,
    // Static artifacts ship production client code regardless of the shell's
    // NODE_ENV, while retaining SSG's document and asset emission pipeline.
    minifyClient: true,
    emitIslandChunks,
    emitStaticFragments: true,
    // Explicit overrides beat the loaded config, matching every other key here.
    ...(options.partialsDir ? { partialsDir: options.partialsDir } : {}),
    ...(options.componentsDir ? { componentsDir: options.componentsDir } : {}),
    ...(initialExtraCssClasses?.length ? { _extraCssClasses: initialExtraCssClasses } : {}),
    debug: false,
    cache: false,
    autoShell: true,
    onIncludeError: (failure: { includePath: string, templatePath: string, message: string, partialsDir: string }) => {
      includeFailures.push(
        `${path.relative(process.cwd(), failure.templatePath)}: ${failure.message}\n`
        + `    resolved against partialsDir: ${failure.partialsDir}`,
      )
    },
    onServerScriptError: (failure: { sourcePath: string, kind: string, message: string }) => {
      serverScriptFailures.push(
        `${path.relative(process.cwd(), failure.sourcePath)} (${failure.kind}): ${failure.message}`,
      )
    },
  }

  /*
   * A page action cannot run in a static build, and saying so is the whole
   * point (stacksjs/stx#1847).
   *
   * `action` receives the page's own POST, and a static build produces files —
   * there is no server left to receive one. So the form renders, submits, and
   * gets whatever the host does with a POST to a `.html` file, which is a 405
   * or a silent no-op depending on the host. Nothing about the page looks
   * wrong, which is why this warns rather than leaving it to be discovered in
   * production.
   *
   * Not an error: a page may reasonably be statically built for its GET render
   * and have its action served by something else. Stating it is enough.
   */
  if (declaresPageAction(content)) {
    console.warn(
      `Warning: ${route.pattern} exports a page action, which cannot run in a static build. `
      + `Its form will submit to a file. Serve this route with the production server, `
      + `or point the form's action at a route handler.`,
    )
  }

  let html = await processDirectives(
    content,
    context,
    route.filePath,
    stxOptions,
    dependencies
  )

  /*
   * Fold in whatever the client bundler resolved.
   *
   * `processDirectives` collects what the template reaches through `@include`
   * and friends. It cannot see through a `<script client>` block's imports -
   * those are resolved later, by Bun.build inside the bundler - so a page
   * whose script imports a helper recorded no dependency on that helper, and
   * editing it left this cache convinced the page was unchanged. The build
   * then said "Cached: N" and served the previous build's JavaScript, with
   * correct source on disk and a green build to go with it.
   *
   * The page's own file and every partial it pulled in are asked for, because
   * a partial can carry a `<script client>` of its own.
   */
  for (const host of [route.filePath, ...dependencies]) {
    for (const input of clientBundleDependencies(host))
      dependencies.add(input)
  }

  // Inject route params for client-side useRoute().params access.
  // The dev server does this in serve.ts:668 — SSG must mirror it so
  // dynamic route pages (e.g., trail/[id].stx → dist/trail/2.html)
  // have params available at runtime.
  if (Object.keys(params).length > 0) {
    const paramsScript = `<script>if(window.stx)window.stx._rp=${JSON.stringify(params)};else window.__stx_rp=${JSON.stringify(params)};</script>`
    if (html.includes('</head>')) {
      html = insertBeforeHeadClose(html, paramsScript)
    }
    else {
      html = `${paramsScript}\n${html}`
    }
  }

  // Inject the SPA router script so client-side navigation works in the
  // static build. Without this, links do full page reloads instead of
  // SPA fragment swaps.
  // Forward the resolved router config. It used to be called with no options,
  // so runtime-injection emitted no __stxRouterConfig at all and the SSG page
  // silently fell back to the client's own defaults — the same source
  // navigating differently depending on which binary rendered it (#1792 P2).
  html = await injectRouterScript(html, { router: options.router })

  // Belt-and-suspenders: ensure Css CSS is injected even if a race
  // condition inside processDirectives' parallel chunks skipped it. Also
  // merges page-scoped and group-scoped `content` glob classes (#2369, #2381)
  // with rendered HTML while keeping cross-group and standalone pages isolated.
  let pageExtraCssClasses = initialExtraCssClasses
  if (cssScope) {
    const renderedGroup = namedCssGroup(html)?.name ?? ''
    const resolvedScope = await cssScope.resolveForPage(route.filePath, dependencies, renderedGroup)
    for (const scannedFile of resolvedScope.files)
      dependencies.add(scannedFile)
    pageExtraCssClasses = resolvedScope.classes.length > 0 ? resolvedScope.classes : undefined
  }
  html = await injectCss(html, undefined, false, false, 0, undefined, pageExtraCssClasses)

  // Minify if enabled
  if (options.minify !== false) {
    return { html: minifyHtml(html), dependencies: Array.from(dependencies), includeFailures, serverScriptFailures }
  }

  return { html, dependencies: Array.from(dependencies), includeFailures, serverScriptFailures }
}

/**
 * Simple HTML minification.
 *
 * Script and stylesheet text use their own grammars. Preserve CSS strings
 * and let the stylesheet bundler minify them when it writes an asset.
 */
function minifyHtmlSegment(segment: string): string {
  // Preserve reactive JS attribute values (x-data / data-stx-xdata / x-init /
  // data-stx-xinit / x-destroy / data-stx-xdestroy) and pre/code/textarea
  // blocks so collapsing whitespace never breaks code formatting or JS syntax.
  const preserved: string[] = []
  const masked = segment
    .replace(/<(pre|code|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => {
      preserved.push(m)
      return `__STX_MIN_PRESERVE_${preserved.length - 1}__`
    })
    .replace(/\b(?:x-data|data-stx-xdata|x-init|data-stx-xinit|x-destroy|data-stx-xdestroy)\s*=\s*(?:"[^"]*"|'[^']*')/gi, (m) => {
      preserved.push(m)
      return `__STX_MIN_PRESERVE_${preserved.length - 1}__`
    })

  let out = collapseInterTagWhitespace(
    masked
      .replace(/<!--(?!\[if)[\s\S]*?-->/g, '')
      .replace(/\s+/g, ' '),
  )

  for (let i = 0; i < preserved.length; i++) {
    const marker = `__STX_MIN_PRESERVE_${i}__`
    const idx = out.indexOf(marker)
    if (idx !== -1)
      out = out.slice(0, idx) + preserved[i]! + out.slice(idx + marker.length)
  }
  return out
}

function minifyHtml(html: string): string {
  const parts: string[] = []
  let cursor = 0

  const rawText = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi
  let match: RegExpExecArray | null
  while ((match = rawText.exec(html)) !== null) {
    const htmlBefore = html.slice(cursor, match.index)
    parts.push(minifyHtmlSegment(htmlBefore))

    // JavaScript strings, templates and regex literals can contain `//`. The
    // compiler parser knows those boundaries; a line-comment regex does not.
    const body = match[2]!.toLowerCase() === 'script'
      ? minifyClassicScript(match[3]!).replace(/<\/script/gi, '<\\/script')
      : match[3]!
    parts.push(match[1]! + body + match[4]!)
    cursor = match.index + match[0].length
  }

  // Minify any trailing HTML after the last raw-text element.
  const remaining = html.slice(cursor)
  parts.push(minifyHtmlSegment(remaining))

  return parts.join('').trim()
}

/**
 * Generate ETag for content
 */
function generateETag(content: string): string {
  let hash = 0
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }
  return `"${Math.abs(hash).toString(36)}"`
}

// =============================================================================
// Sitemap Generation
// =============================================================================

interface SitemapEntry {
  loc: string
  lastmod?: string
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never'
  priority?: number
}

/**
 * Generate sitemap.xml
 */
/**
 * Whether a generated page should stay out of sitemap.xml (#1866).
 *
 * Three independent ways to say no, because they are declared in three
 * different places: the build config (`sitemapExclude`), the page itself
 * (`definePageMeta({ sitemap: false })`), and the page's own robots meta — a
 * page already marked `noindex` asking to be listed in a sitemap is a
 * contradiction, and apps were adding that meta by hand precisely because the
 * sitemap ignored them.
 */
export function isExcludedFromSitemap(
  url: string,
  html: string,
  pageMeta: Record<string, any> | null | undefined,
  exclude: (string | RegExp)[],
): boolean {
  if (pageMeta?.sitemap === false)
    return true

  // <meta name="robots" content="noindex, nofollow">, however it was emitted.
  if (/<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i.test(html))
    return true

  return exclude.some((pattern) => {
    if (pattern instanceof RegExp)
      return pattern.test(url)
    // A trailing slash means "this subtree"; otherwise exact.
    return pattern.endsWith('/') ? url === pattern.slice(0, -1) || url.startsWith(pattern) : url === pattern
  })
}

function generateSitemap(entries: SitemapEntry[], domain: string): string {
  const urls = entries.map(entry => {
    const loc = new URL(entry.loc, domain).href
    let xml = `  <url>\n    <loc>${escapeXml(loc)}</loc>`

    if (entry.lastmod) {
      xml += `\n    <lastmod>${entry.lastmod}</lastmod>`
    }
    if (entry.changefreq) {
      xml += `\n    <changefreq>${entry.changefreq}</changefreq>`
    }
    if (entry.priority !== undefined) {
      xml += `\n    <priority>${entry.priority}</priority>`
    }

    xml += '\n  </url>'
    return xml
  })

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>`
}

/**
 * Escape XML special characters
 */
function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

// =============================================================================
// RSS Feed Generation
// =============================================================================

/**
 * Generate RSS feed
 */
function generateRSSFeed(rssConfig: RSSConfig, items: RSSItem[]): string {
  const itemsXml = items.map(item => {
    let xml = '    <item>'
    xml += `\n      <title>${escapeXml(item.title)}</title>`
    xml += `\n      <link>${escapeXml(item.link)}</link>`

    if (item.description) {
      xml += `\n      <description>${escapeXml(item.description)}</description>`
    }
    if (item.pubDate) {
      xml += `\n      <pubDate>${item.pubDate.toUTCString()}</pubDate>`
    }
    if (item.author) {
      xml += `\n      <author>${escapeXml(item.author)}</author>`
    }
    if (item.categories) {
      for (const cat of item.categories) {
        xml += `\n      <category>${escapeXml(cat)}</category>`
      }
    }
    if (item.guid) {
      xml += `\n      <guid>${escapeXml(item.guid)}</guid>`
    }

    xml += '\n    </item>'
    return xml
  })

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(rssConfig.title)}</title>
    <link>${escapeXml(rssConfig.link)}</link>
    <description>${escapeXml(rssConfig.description)}</description>
    ${rssConfig.language ? `<language>${rssConfig.language}</language>` : ''}
    ${rssConfig.copyright ? `<copyright>${escapeXml(rssConfig.copyright)}</copyright>` : ''}
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${rssConfig.link}/rss.xml" rel="self" type="application/rss+xml"/>
${itemsXml.join('\n')}
  </channel>
</rss>`
}

// =============================================================================
// Main SSG Functions
// =============================================================================

/**
 * Generate static site
 */
export async function generateStaticSite(options: SSGConfig = {}): Promise<SSGResult> {
  const startTime = Date.now()
  clearBundleFailures()

  // Load user's stx.config.ts for proper layoutsDir, componentsDir, etc.
  const stxConfig = await loadStxConfig(process.cwd())
  const serveCssArtifact = options.serveCssGroups ?? stxConfig.serveCssGroups
  const buildConfig = stxConfig.build || {}

  // The sitemap used to hardcode http://localhost and read no config at all,
  // so apps that declared a URL still published localhost URLs to crawlers
  // with nothing warning about it (#1866).
  const siteUrl = await resolveSiteUrl({ explicit: options.domain || buildConfig.domain, stxConfig })
  if (siteUrl.source === 'fallback' && (options.sitemap ?? buildConfig.sitemap ?? true))
    console.warn(siteUrlFallbackWarning())

  const cfg: Required<SSGConfig> = {
    serveCssGroups: serveCssArtifact ?? false,
    // The router config the injected script is handed, and the reason
    // `SSGConfig.router` was given a real type: `renderPage` is called with
    // this object, so its `options.router` is this key. It was never set, so
    // the forwarding added in 566dfdead read `undefined` on every page and
    // emitted no `__stxRouterConfig` — the fix was inert, and the compiler has
    // been saying so since the `any` cast came off.
    //
    // Read from the loaded config rather than `buildConfig`, because `router`
    // is a top-level key of `stx.config.ts` like `partialsDir` below. The `??`
    // is for the type only: `loadStxConfig` merges `defaultConfig`, which
    // always carries a `router`, so the fallback is unreachable at runtime.
    router: options.router ?? (stxConfig as any)?.router ?? {},
    pagesDir: options.pagesDir || buildConfig.pagesDir || 'pages',
    outputDir: options.outputDir || buildConfig.outputDir || 'dist',
    baseUrl: options.baseUrl || buildConfig.baseUrl || '/',
    target: normalizeBrowserJsTarget(options.target ?? buildConfig.target),
    domain: siteUrl.url,
    revalidate: options.revalidate ?? buildConfig.revalidate ?? false,
    sitemap: options.sitemap ?? buildConfig.sitemap ?? true,
    // CLI callers commonly provide only pagesDir/outputDir and leave policy in
    // stx.config.ts. The site URL already followed that path, but exclusions
    // were silently dropped, which advertised authenticated routes in the
    // generated sitemap. Explicit call options retain precedence.
    sitemapExclude: options.sitemapExclude || buildConfig.sitemapExclude || [],
    robots: options.robots ?? buildConfig.robots ?? true,
    rss: options.rss ?? buildConfig.rss ?? false,
    concurrency: options.concurrency || buildConfig.concurrency || 10,
    cache: options.cache ?? buildConfig.cache ?? true,
    cacheDir: options.cacheDir || buildConfig.cacheDir || stateDir(process.cwd(), 'ssg-cache'),
    contentLoaders: options.contentLoaders || [],
    hooks: options.hooks || {},
    // `true`, matching `BuildConfig.minify` and the config reference. This used
    // to read `NODE_ENV === 'production'`, which stopped being reachable the
    // moment the line above started layering `buildConfig` in: `loadStxConfig`
    // merges `defaultConfig`, so `buildConfig.minify` is always set and the
    // third operand never ran. Two defaults for one setting that disagreed, one
    // of them dead — the fallback now says what the documented default says.
    minify: options.minify ?? buildConfig.minify ?? true,
    deferScripts: options.deferScripts ?? stxConfig.deferScripts ?? false,
    shareCss: options.shareCss ?? stxConfig.shareCss ?? true,
    generate404: options.generate404 ?? buildConfig.generate404 ?? true,
    publicDir: options.publicDir ?? buildConfig.publicDir ?? stxConfig.publicDir ?? 'public',
    fingerprintAssets: options.fingerprintAssets ?? stxConfig.fingerprintAssets ?? true,
    trailingSlash: options.trailingSlash ?? buildConfig.trailingSlash ?? false,
    cleanOutput: options.cleanOutput ?? buildConfig.cleanOutput ?? true,
    // Empty means "derive it" — the Css digest is computed below, once
    // the build starts, rather than here where every other key is a plain read.
    cacheSalt: options.cacheSalt ?? '',
    // Fall back to the loaded config, so these behave like every other
    // directory key rather than being the two a caller cannot set.
    partialsDir: options.partialsDir || (stxConfig as any)?.partialsDir || '',
    componentsDir: options.componentsDir || (stxConfig as any)?.componentsDir || '',
    failOnIncludeError: options.failOnIncludeError ?? true,
    failOnServerScriptError: options.failOnServerScriptError ?? true,
    // Strict opt-in: only an explicit `true` enables chunking, so NODE_ENV
    // never auto-flips it and every existing pipeline stays byte-identical.
    chunkIslands: options.chunkIslands === true,
    prefetchIslands: options.prefetchIslands === true,
    integrityIslands: options.integrityIslands === true,
  }

  const result: SSGResult = {
    totalPages: 0,
    successCount: 0,
    failedCount: 0,
    cachedCount: 0,
    buildTime: 0,
    pages: [],
    errors: [],
  }

  // Island-chunk accounting (#1746): content-addressed, so dedupe by hash
  // across pages to count unique chunks + the total island JS lifted out of
  // inline HTML. The maps back an emitted manifest (tooling / CI byte budgets).
  const islandChunkHashes = new Set<string>()
  let islandChunkBytes = 0
  const manifestChunks: Record<string, { bytes: number, file: string }> = {}
  const manifestPages: Record<string, string[]> = {}

  // Build hooks
  await cfg.hooks.onBuildStart?.()

  let previousImages: Awaited<ReturnType<typeof stageImageVariants>>
  try {
    // Clean output directory
    if (cfg.cleanOutput && fs.existsSync(cfg.outputDir)) {
      if (cfg.cache)
        previousImages = await stageImageVariants(cfg.outputDir, cfg.publicDir)
      await fs.promises.rm(cfg.outputDir, { recursive: true })
    }
    await fs.promises.mkdir(cfg.outputDir, { recursive: true })

    // Initialize caches.
    //
    // The salt is the resolved Css config. It decides the stylesheet every
    // page ships, and it appears in no page's dependency list, so before this a
    // preflight or safelist edit produced a build that reported every route
    // `Cached`, exited 0, and emitted the previous CSS. Nothing surfaced it: the
    // rule was correct, the build was green, and the style simply was not there
    // (#1940).
    let cacheSalt = cfg.cacheSalt
    if (!cacheSalt) {
      const { resolveUserCssConfig, fingerprintConfig } = await import('./dev-server/ts-css')
      try {
        cacheSalt = fingerprintConfig(await resolveUserCssConfig(process.cwd()))
      }
      catch {
        // A config that cannot be resolved is the same position as having no
        // config, which is the common case — not a reason to fail the build.
      }
    }

    // Build real responsive variants before rendering. <Image> is a
    // synchronous builtin, so it reads this catalog while expanding templates.
    // The content fingerprint joins the build-wide salt so changed image bytes
    // can never reuse cached HTML containing stale content-addressed URLs.
    const { prepareImageDelivery } = await import('./builtins/image-delivery')
    const imageDelivery = await prepareImageDelivery(cfg.publicDir, cfg.outputDir, { reuseDir: previousImages?.variants })
    if (imageDelivery.count > 0) {
      console.log(`Optimized ${imageDelivery.count} image(s) for responsive delivery`)
      cacheSalt = [cacheSalt, imageDelivery.fingerprint].filter(Boolean).join(':')
    }

    // Pre-warm Css config loading. We call generateCss once
    // on a minimal HTML snippet so its cachedConfig module state is populated
    // BEFORE the parallel page renders start. Without this, N parallel workers
    // all race to load the config simultaneously and some end up with empty
    // CSS, causing random pages to ship without styles.
    try {
      const { generateCss: warmCss } = await import('./dev-server/ts-css')
      await warmCss('<div class="bg-black"></div>')
    }
    catch {
      // If Css isn't installed, proceed without pre-warming
    }

    // Load route middleware from middleware/ directory
    clearMiddleware()
    const middlewareDir = (stxConfig as any)?.routeMiddleware?.dir || 'middleware'
    await loadMiddlewareFromDirectory(process.cwd(), middlewareDir)
    const loadedMiddleware = getMiddlewareNames()
    if (loadedMiddleware.length > 0) {
      console.log(`Loaded ${loadedMiddleware.length} middleware: ${loadedMiddleware.join(', ')}`)
    }
    const globalMiddleware: string[] = (stxConfig as any)?.routeMiddleware?.global || []

    // Type the layout names so `definePageMeta({ layout })` rejects one with
    // no layout behind it (#1879). Written next to the route types, which are
    // generated by the Router constructor just below.
    generateLayoutTypes((stxConfig as any)?.layoutsDir, stateDir(process.cwd()))

    // Discover routes
    const routes = createRouter('.', { pagesDir: cfg.pagesDir, pagesDirs: stxConfig?._layerPageDirs })
    console.log(`Found ${routes.length} routes`)

    // Collect all pages to generate
    const pagesToGenerate: Array<{
      route: Route
      url: string
      params: Record<string, string>
      props?: Record<string, unknown>
      revalidate?: number | false
    }> = []

    for (const route of routes) {
      try {
        const paths = await generatePathsForRoute(route)
        for (const pathInfo of paths) {
          pagesToGenerate.push({
            route,
            url: pathInfo.url,
            params: pathInfo.params,
            props: pathInfo.props,
            revalidate: pathInfo.revalidate ?? cfg.revalidate,
          })
        }
      }
      catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error))
        result.failedCount++
        result.errors.push({ route: route.pattern, error: failure })
        await cfg.hooks.onError?.(failure, route.pattern)
        console.error(`Error discovering paths for ${route.pattern}:`, failure)
      }
    }

    // Index configured Crosswind / ts-css `content` globs and scope scanned
    // classes per page dependency graph and `<meta name="stx-css-group">`
    // boundary (#2369, #2381).
    let cssScope: SsgCssScope | null = null
    try {
      const { indexCssContentGlobs } = await import('./dev-server/ts-css')
      const contentIndex = await indexCssContentGlobs(process.cwd(), { excludeDirs: [cfg.outputDir] })
      if (contentIndex) {
        const renderedRouteFiles = new Set<string>(pagesToGenerate.map(page => path.resolve(page.route.filePath)))
        for (const specialPage of ['404.stx', '500.stx', 'error.stx']) {
          const specialPath = path.resolve(cfg.pagesDir, specialPage)
          if (fs.existsSync(specialPath))
            renderedRouteFiles.add(specialPath)
        }
        cssScope = createSsgCssScope({
          projectRoot: process.cwd(),
          pagesDir: cfg.pagesDir,
          outputDir: cfg.outputDir,
          layoutsDir: (stxConfig as any)?.layoutsDir,
          partialsDir: cfg.partialsDir || undefined,
          componentsDir: cfg.componentsDir || undefined,
          defaultLayout: (stxConfig as any)?.defaultLayout,
          contentIndex,
          routes,
          renderedRouteFiles,
        })
        if (cssScope.unrenderedFingerprint)
          cacheSalt = [cacheSalt, cssScope.unrenderedFingerprint].filter(Boolean).join(':')
      }
    }
    catch {
      // If CSS engine isn't installed, proceed without content scanning
    }

    // These render options affect the cached markup even when no page changed.
    const markupSalt = Bun.hash(JSON.stringify({ router: cfg.router, csp: stxConfig.csp, chunkIslands: cfg.chunkIslands || undefined, publicEnv: publicEnvFingerprint() || undefined })).toString(16)
    const buildCache = new BuildCache(cfg.cacheDir, [cacheSalt, markupSalt].filter(Boolean).join(':'))
    if (cfg.cache) {
      await buildCache.load()
    }

    // A failed dynamic route has an unknown page count. Count its discovery
    // failure once, rather than claiming to know how many pages were lost.
    result.totalPages = pagesToGenerate.length + result.failedCount

    console.log(`Generating ${pagesToGenerate.length} pages...`)

    // Sitemap entries
    const sitemapEntries: SitemapEntry[] = []

    // Generate pages in parallel batches
    const chunks: typeof pagesToGenerate[] = []
    for (let i = 0; i < pagesToGenerate.length; i += cfg.concurrency) {
      chunks.push(pagesToGenerate.slice(i, i + cfg.concurrency))
    }

    for (const chunk of chunks) {
      await Promise.all(chunk.map(async (page) => {
        const { route, url, params, props, revalidate } = page

        try {
          await cfg.hooks.onPageStart?.(url)

          // Extract page meta (middleware, validate) from definePageMeta()
          const pageContent = await Bun.file(route.filePath).text()
          const pageMeta = extractPageMeta(pageContent)

          // Run route middleware (global + page-specific)
          const pageMiddleware = pageMeta?.middleware
            ? (Array.isArray(pageMeta.middleware) ? pageMeta.middleware : [pageMeta.middleware])
            : []
          const allMiddleware = [...globalMiddleware, ...pageMiddleware]

          if (allMiddleware.length > 0) {
            const toRoute = createRouteLocation(url, params, pageMeta || {})
            // Stated, not sniffed — a static build is the server by
            // construction, and `story/visual-testing.ts` can put a real
            // `window` in this process. See #1849.
            const ctx = createMiddlewareContext(toRoute, null, undefined, { isServer: true })
            const middlewareResult = await runMiddleware(allMiddleware, ctx)

            if (middlewareResult.redirect) {
              // Generate a static redirect page
              const redirectUrl = typeof middlewareResult.redirect === 'string'
                ? middlewareResult.redirect
                : middlewareResult.redirect.path || middlewareResult.redirect
              const redirectHtml = generateRedirectPage(String(redirectUrl), url)
              const outputPath = determineOutputPath(url, cfg)
              await fs.promises.mkdir(path.dirname(outputPath), { recursive: true })
              await Bun.write(outputPath, redirectHtml)
              result.successCount++
              result.pages.push({ route: url, outputPath, size: Buffer.byteLength(redirectHtml), cached: false })
              sitemapEntries.push({ loc: url, lastmod: new Date().toISOString() })
              console.log(`  ↳ ${url} → redirect to ${redirectUrl}`)
              return
            }

            if (middlewareResult.abort) {
              const msg = typeof middlewareResult.abort === 'string'
                ? middlewareResult.abort
                : middlewareResult.abort?.error?.message || 'aborted'
              console.warn(`  ↳ ${url} — middleware aborted: ${msg}`)
              return
            }
          }

          // Reuse the parsed metadata: extracting the function with another
          // regex truncated block bodies and silently bypassed their refusal.
          const validateFn = pageMeta?.validate
          if (typeof validateFn === 'function') {
            try {
              const isValid = await validateFn({ params })
              if (!isValid) {
                console.warn(`Validation failed for ${url}, skipping...`)
                return
              }
            }
            catch {
              // Preserve recovery when a validator throws or rejects.
            }
          }

          // Check cache. buildCache.get() re-validates against the dependency
          // list stored from the previous build of this route — if any of
          // those deps' mtimes changed, the entry is invalidated and we
          // re-render. See stacksjs/stx#1717 for why dep tracking was broken
          // (the old code passed `[]` to get/set and dep changes never
          // invalidated, so a partial edit didn't propagate to consuming
          // pages).
          let html: string | null = null
          let cached = false

          if (cfg.cache) {
            html = buildCache.get(url, route.filePath)
            if (html) {
              cached = true
              result.cachedCount++
            }
          }

          // Render if not cached. The renderPage() return now includes the
          // actual deps collected during processDirectives, which we hand to
          // buildCache.set() so the next build can revalidate against them.
          if (!html) {
            const rendered = await renderPage(route, params, props, cfg, stxConfig as unknown as Record<string, unknown>, cfg.chunkIslands, cssScope)
            html = rendered.html

            /*
             * An include that could not be resolved is a build failure.
             *
             * The rendered page still contains the error banner, but it is not
             * written and not cached: caching it would carry the broken HTML
             * into later builds, and the missing file is not in `dependencies`
             * (it does not exist), so creating it would never invalidate the
             * entry. Thrown rather than counted by hand so it lands in the same
             * failure path as every other per-page error — one place that
             * increments `failedCount`, records the route, fires `onError` and
             * makes the run exit non-zero (stacksjs/stx#1921).
             */
            if (cfg.failOnIncludeError && rendered.includeFailures.length > 0) {
              throw new Error(
                `${rendered.includeFailures.length} include(s) failed to resolve, so this page would have `
                + `shipped with an error banner where the markup should be:\n  `
                + `${rendered.includeFailures.join('\n  ')}\n`
                + `Set ssg.failOnIncludeError to false to build anyway.`,
              )
            }

            /*
             * And a `<script server>` that failed, for the same reason: the
             * page is written with its content missing while the run reports
             * success. Thrown here so it lands in the one per-page failure
             * path that increments `failedCount`, records the route, fires
             * `onError` and makes the run exit non-zero (stacksjs/stx#2035).
             *
             * Named with the script's own file rather than the route, because a
             * view's script extracted inside its layout belongs to the view and
             * one broken partial or layout shows up on every page that uses it
             * -- the route alone would have you looking in the wrong file.
             */
            if (cfg.failOnServerScriptError && rendered.serverScriptFailures.length > 0) {
              throw new Error(
                `${rendered.serverScriptFailures.length} <script server> block(s) failed, so this page would `
                + `have shipped with the content they produce missing:\n  `
                + `${rendered.serverScriptFailures.join('\n  ')}\n`
                + `Set ssg.failOnServerScriptError to false to build anyway.`,
              )
            }

            if (cfg.cache) {
              buildCache.set(url, route.filePath, rendered.dependencies, html)
            }
          }

          // Determine output path
          let outputPath: string
          if (cfg.trailingSlash) {
            outputPath = path.join(cfg.outputDir, url, 'index.html')
          }
else {
            outputPath = url === '/'
              ? path.join(cfg.outputDir, 'index.html')
              : path.join(cfg.outputDir, `${url}.html`)
          }

          // Keep setup inside deferred page content with that content. Shared
          // island chunks may be served before the page's session check.
          html = await emitStaticFragments(html, cfg.outputDir)

          // Per-island chunking (#1746): when opted in, lift each island's
          // inline setup IIFE into a content-hashed chunk under _stx/islands/
          // and rewrite the page to reference it (fetched on the trigger). Runs
          // before the single write so the page is emitted once in final form;
          // a no-op (and no chunk dir) for pages without island components.
          if (cfg.chunkIslands) {
            const { html: chunkedHtml, chunks } = extractIslandChunks(html, { integrity: cfg.integrityIslands, minify: cfg.minify })
            if (chunks.length > 0) {
              const islandsDir = path.join(cfg.outputDir, '_stx', 'islands')
              await fs.promises.mkdir(islandsDir, { recursive: true })
              for (const chunk of chunks) {
                const chunkPath = path.join(islandsDir, `${chunk.hash}.js`)
                // Content-addressed → identical chunks across pages collide to
                // one file; skip the write if it already exists (idempotent).
                if (!(await Bun.file(chunkPath).exists()))
                  await Bun.write(chunkPath, chunk.code)
                // Count each unique chunk once (dedupe by content hash).
                if (!islandChunkHashes.has(chunk.hash)) {
                  islandChunkHashes.add(chunk.hash)
                  const bytes = Buffer.byteLength(chunk.code, 'utf8')
                  islandChunkBytes += bytes
                  manifestChunks[chunk.hash] = { bytes, file: `/_stx/islands/${chunk.hash}.js` }
                }
              }
              manifestPages[url] = chunks.map(c => c.hash)
              html = chunkedHtml
            }
          }

          // Prefetch visible/idle islands in the initial document.
          if (cfg.chunkIslands && cfg.prefetchIslands)
            html = injectIslandChunkPrefetch(html)

          // Write file
          await fs.promises.mkdir(path.dirname(outputPath), { recursive: true })
          await Bun.write(outputPath, html)

          // Add to sitemap, unless the page or the config kept it out (#1866).
          // Advertising /login, /account and every partial as a public URL was
          // the default before this check existed.
          if (!isExcludedFromSitemap(url, html, pageMeta, cfg.sitemapExclude)) {
            sitemapEntries.push({
              loc: url,
              lastmod: new Date().toISOString().split('T')[0],
              priority: url === '/' ? 1.0 : 0.8,
            })
          }

          const pageResult: PageResult = {
            route: url,
            outputPath,
            size: Buffer.byteLength(html, 'utf8'),
            cached,
          }

          if (revalidate !== false) {
            pageResult.revalidateAt = Date.now() + (revalidate as number) * 1000
          }

          result.pages.push(pageResult)
          result.successCount++

          await cfg.hooks.onPageEnd?.(url, html)

        }
catch (error) {
          result.failedCount++
          result.errors.push({
            route: url,
            error: error as Error,
          })
          await cfg.hooks.onError?.(error as Error, url)
          console.error(`Error generating ${url}:`, error)
        }
      }))
    }

    const bundleFailures = getBundleFailures()
    if (bundleFailures.length > 0) {
      const summary = bundleFailures
        .map(failure => `${failure.filePath}: ${failure.message}`)
        .join('\n')
      throw new Error(`Client script bundling failed:\n${summary}`)
    }

    // Save build cache
    if (cfg.cache) {
      await buildCache.save()
    }

    // Generate 404 page
    if (cfg.generate404) {
      const notFoundPath = path.join(cfg.pagesDir, '404.stx')
      if (await Bun.file(notFoundPath).exists()) {
        // Rendered as every other page is: a bare processDirectives call had
        // no document shell, so a custom 404 that extends a layout and sets a
        // title, robots metadata and html[lang] was written as its body alone,
        // with no <html>, <head> or <title> (#2277).
        const notFoundRoute = { pattern: '/404', regex: /^\/404$/, params: [], filePath: notFoundPath, isDynamic: false }
        const rendered = await renderPage(notFoundRoute, {}, {}, cfg, stxConfig as unknown as Record<string, unknown>, false, cssScope)
        const html = await emitStaticFragments(rendered.html, cfg.outputDir)
        await Bun.write(path.join(cfg.outputDir, '404.html'), html)
      }
else {
        // Generate default 404
        const default404 = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Page Not Found</title>
  <style>
    body { font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .container { text-align: center; }
    h1 { font-size: 6rem; margin: 0; color: #333; }
    p { color: #666; }
    a { color: #0066cc; }
  </style>
</head>
<body>
  <div class="container">
    <h1>404</h1>
    <p>Page not found</p>
    <a href="/">Go home</a>
  </div>
</body>
</html>`
        await Bun.write(path.join(cfg.outputDir, '404.html'), default404)
      }
    }

    // Generate additional error pages (500.stx, error.stx)
    for (const errorCode of [500]) {
      const errorPagePath = path.join(cfg.pagesDir, `${errorCode}.stx`)
      if (await Bun.file(errorPagePath).exists()) {
        const errorDeps = new Set<string>()
        const errorScope = cssScope ? await cssScope.resolveForPage(errorPagePath) : null
        const errorOptions = {
          ...stxConfig,
          ...(errorScope?.classes.length ? { _extraCssClasses: errorScope.classes } : {}),
          minifyClient: true,
          debug: false,
          cache: false,
        }
        const html = await processDirectives(
          await Bun.file(errorPagePath).text(),
          {},
          errorPagePath,
          errorOptions,
          errorDeps
        )
        await Bun.write(path.join(cfg.outputDir, `${errorCode}.html`), html)
      }
    }

    // Generate generic error page if it exists
    const genericErrorPath = path.join(cfg.pagesDir, 'error.stx')
    if (await Bun.file(genericErrorPath).exists()) {
      const errorDeps = new Set<string>()
      const errorOptions = { ...stxConfig, minifyClient: true, debug: false, cache: false }
      const html = await processDirectives(
        await Bun.file(genericErrorPath).text(),
        {},
        genericErrorPath,
        errorOptions,
        errorDeps
      )
      await Bun.write(path.join(cfg.outputDir, 'error.html'), html)
    }

    // Generate sitemap
    if (cfg.sitemap && sitemapEntries.length > 0) {
      const sitemap = generateSitemap(sitemapEntries, cfg.domain)
      const sitemapPath = path.join(cfg.outputDir, 'sitemap.xml')
      await Bun.write(sitemapPath, sitemap)
      result.sitemapPath = sitemapPath
      console.log(`Generated sitemap.xml with ${sitemapEntries.length} URLs`)
    }

    // robots.txt. stx had two robots generators and this build path called
    // neither, so apps hand-authored the file and restated their exclusions in
    // it — a list that then drifted from the sitemap's (#1866).
    if (cfg.robots !== false) {
      const robotsCfg: RobotsConfig = typeof cfg.robots === 'object' ? cfg.robots : {}
      const disallow = [
        // Anything kept out of the sitemap is kept out of the crawl, so the
        // two files cannot disagree about what is public.
        ...cfg.sitemapExclude.filter((p): p is string => typeof p === 'string'),
        ...(robotsCfg.disallow || []),
      ]
      const robotsTxt = generateRobotsTxt({
        rules: [{
          userAgent: robotsCfg.userAgent || '*',
          allow: robotsCfg.allow || ['/'],
          ...(disallow.length > 0 ? { disallow } : {}),
        }],
        ...(robotsCfg.sitemap !== false && result.sitemapPath
          ? { sitemap: new URL('/sitemap.xml', cfg.domain).href }
          : {}),
      })
      await Bun.write(path.join(cfg.outputDir, 'robots.txt'), robotsTxt)
      console.log('Generated robots.txt')
    }

    // Generate RSS feed
    if (cfg.rss) {
      const rssConfig = typeof cfg.rss === 'object' ? cfg.rss : {
        title: 'Site Feed',
        description: 'Latest updates',
        link: cfg.domain,
      }

      let items: RSSItem[] = []
      if (rssConfig.getItems) {
        items = await rssConfig.getItems()
      }

      const rssFeed = generateRSSFeed(rssConfig, items)
      const rssPath = path.join(cfg.outputDir, 'rss.xml')
      await Bun.write(rssPath, rssFeed)
      result.rssPath = rssPath
      console.log(`Generated rss.xml with ${items.length} items`)
    }

    // Lift the runtime and the generated stylesheet out of every page into
    // content-hashed assets. Inlining them meant ~118KB of byte-identical
    // runtime per page, cacheable by nobody (#1865, #1878). Runs before the
    // asset copies so it only ever walks pages this build rendered, never a
    // user's own static HTML.
    // First, while each page's generated stylesheet is still inline: the rules
    // most pages carry go into one sheet they all link (#2230).
    const serveGroups = serveCssArtifact ? new Map<string, NamedCssGroupPlan>() : undefined
    if (cfg.shareCss) {
      const reportedCssGroups = new Set<string>()
      const warnGroupFallback = (fallback: NamedCssGroupFallback): void => {
        if (reportedCssGroups.has(fallback.group))
          return
        reportedCssGroups.add(fallback.group)
        console.warn(formatNamedCssGroupFallback(fallback))
      }
      const bundledPages = await bundleNamedCssGroups(
        cfg.outputDir,
        result.pages.map(page => page.outputPath),
        serveGroups,
        warnGroupFallback,
      )
      if (bundledPages) console.log(`Bundled the shared and page CSS for ${bundledPages} page(s)`)
      const sharedCss = shareGeneratedCss(cfg.outputDir, undefined, warnGroupFallback)
      if (sharedCss.shared) {
        console.log(
          `Shared ${(sharedCss.sharedBytes / 1024).toFixed(1)}KB of generated CSS across ${sharedCss.pages} page(s) `
          + `(page sheets ${(sharedCss.bytesBefore / 1024).toFixed(1)}KB -> ${(sharedCss.bytesAfter / 1024).toFixed(1)}KB)`,
        )
      }
    }

    const externalized = externalizeSharedAssets(cfg.outputDir, {
      deferScripts: cfg.deferScripts,
      publicDir: cfg.publicDir,
      projectRoot: process.cwd(),
      routerConfig: cfg.router,
      target: cfg.target,
      minifyCss: cfg.minify !== false,
    })
    if (externalized.assets > 0) {
      console.log(
        `Externalized ${externalized.assets} asset(s) from ${externalized.pages} page(s) `
        + `(${(externalized.bytesInlined / 1024).toFixed(1)}KB removed from HTML)`,
      )
    }

    // And every other blob the pages share. Scoped component scripts and page
    // styles are inlined per page; identical copies across pages are one file.
    const repeated = externalizeRepeatedAssets(cfg.outputDir)
    if (repeated.assets > 0) {
      console.log(
        `Externalized ${repeated.assets} repeated asset(s) from ${repeated.pages} page(s) `
        + `(${(repeated.bytesInlined / 1024).toFixed(1)}KB removed from HTML)`,
      )
    }

    if (cfg.deferScripts)
      externalizeStaticFragmentScripts(cfg.outputDir, result.pages.map(page => page.outputPath))

    // Copy public directory
    if (cfg.publicDir && fs.existsSync(cfg.publicDir)) {
      await copyDirectory(cfg.publicDir, cfg.outputDir)
      console.log(`Copied public assets from ${cfg.publicDir}`)
    }

    // The serve path also resolves /assets/* from resources/assets/*, so a
    // build that copies only publicDir leaves those URLs 404ing in output that
    // worked in dev (#1876).
    const conventionalAssets = resolveConventionalAssetRoot()
    if (conventionalAssets) {
      await copyDirectory(conventionalAssets, path.join(cfg.outputDir, CONVENTIONAL_ASSET_OUTPUT))
      console.log(`Copied assets from ${CONVENTIONAL_ASSET_ROOT}`)
    }

    if (cfg.fingerprintAssets)
      await fingerprintBuiltPages(cfg.outputDir, result.pages.map(page => page.outputPath))

    if (isLegacyEs2019Target(cfg.target))
      downlevelBuiltOutputToEs2019(cfg.outputDir)

    if (cfg.baseUrl === './' || cfg.baseUrl.startsWith('./'))
      rewriteBuiltOutputToRelativePaths(cfg.outputDir)

    finalizeStaticCsp(cfg.outputDir, stxConfig.csp)
    if (serveCssArtifact && serveGroups && result.failedCount === 0)
      await writeServeCssGroups(path.resolve(serveCssArtifact), serveGroups)

  }
catch (error) {
    await cfg.hooks.onError?.(error as Error)
    throw error
  }
  finally {
    if (previousImages)
      await fs.promises.rm(previousImages.directory, { recursive: true, force: true })
  }

  result.buildTime = Date.now() - startTime

  if (islandChunkHashes.size > 0) {
    result.islandChunks = { count: islandChunkHashes.size, totalBytes: islandChunkBytes }
    // Persist a manifest (tooling / CI byte budgets / CDN config): which pages
    // use which chunks, and each chunk's size + URL. Co-located with the chunks.
    const manifest = {
      generatedChunks: islandChunkHashes.size,
      totalBytes: islandChunkBytes,
      chunks: manifestChunks,
      pages: manifestPages,
    }
    await Bun.write(path.join(cfg.outputDir, '_stx', 'islands-manifest.json'), JSON.stringify(manifest, null, 2))
  }

  // Build complete hook
  await cfg.hooks.onBuildEnd?.(result)

  const islandLine = result.islandChunks
    ? `\n  Island chunks: ${result.islandChunks.count} (${(result.islandChunks.totalBytes / 1024).toFixed(1)} KB lifted out of inline HTML)`
    : ''
  // eslint-disable-next-line no-console
  console.log(`
Build complete!
  Total: ${result.totalPages} pages
  Success: ${result.successCount}
  Cached: ${result.cachedCount}
  Failed: ${result.failedCount}
  Time: ${result.buildTime}ms${islandLine}
`)

  return result
}

/** Preserve the last output's variants only until the clean build can reuse them. */
async function stageImageVariants(outputDir: string, publicDir: string): Promise<{ directory: string, variants: string } | undefined> {
  const stxDir = path.join(outputDir, '_stx')
  const images = path.join(stxDir, 'images')
  if (![outputDir, stxDir, images].every(dir => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()))
    return undefined

  // Use the same filesystem so variants can be linked back by content key.
  // Keep temporary files out of the trees scanned and copied as public assets.
  const parent = fs.realpathSync(path.dirname(path.resolve(outputDir)))
  for (const assetRoot of [publicDir, resolveConventionalAssetRoot()]) {
    if (!assetRoot || !fs.existsSync(assetRoot)) continue
    const relative = path.relative(fs.realpathSync(assetRoot), parent)
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
      return undefined
  }

  const directory = await fs.promises.mkdtemp(path.join(parent, '.stx-images-'))
  const variants = path.join(directory, 'images')
  try {
    await fs.promises.rename(images, variants)
    return { directory, variants }
  }
  catch (error) {
    await fs.promises.rm(directory, { recursive: true, force: true })
    throw error
  }
}

/**
 * Copy directory recursively
 */
async function copyDirectory(src: string, dest: string): Promise<void> {
  // The destination root, before anything is written into it. Below, a
  // directory is only created when one is MET — so a source whose root holds a
  // plain file (`resources/assets/README.md` beside `fonts/` and `styles/`)
  // reached `copyFile` with no parent and threw:
  //
  //   ENOENT: no such file or directory, copyfile
  //     '…/resources/assets/README.md' -> 'dist/assets/README.md'
  //
  // Whether it threw came down to `readdir` order: meet a subdirectory first
  // and its recursive mkdir created the parent as a side effect, so the build
  // survived; meet a file first and the build died. A real app's build had been
  // failing here for three weeks on filesystem iteration order.
  await fs.promises.mkdir(dest, { recursive: true })

  const entries = await fs.promises.readdir(src, { withFileTypes: true })

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)

    if (entry.isDirectory()) {
      await fs.promises.mkdir(destPath, { recursive: true })
      await copyDirectory(srcPath, destPath)
    }
else {
      await fs.promises.copyFile(srcPath, destPath)
    }
  }
}

// =============================================================================
// ISR Functions
// =============================================================================

/**
 * Create ISR handler for runtime revalidation
 */
export function createISRHandler(options: SSGConfig = {}): {
  get: (route: string) => Promise<{ html: string; headers: Record<string, string> } | null>
  revalidate: (route: string) => Promise<void>
  invalidate: (route: string | RegExp) => Promise<void>
} {
  const cacheDir = options.cacheDir || stateDir(process.cwd(), 'ssg-cache')
  const cache = new FileISRCache(cacheDir)
  const revalidateTime = options.revalidate || 3600

  return {
    async get(route: string) {
      const cached = await cache.get(route)

      if (!cached) {
        return null
      }

      const needsRevalidation = Date.now() > cached.revalidateAfter

      // Return stale content while revalidating in background
      if (needsRevalidation) {
        // Trigger background revalidation
        this.revalidate(route).catch(console.error)
      }

      return {
        html: cached.html,
        headers: {
          'Cache-Control': `public, max-age=${revalidateTime}, stale-while-revalidate=${revalidateTime * 2}`,
          'ETag': cached.etag,
          'X-ISR-Generated': new Date(cached.generatedAt).toISOString(),
          ...cached.headers,
        },
      }
    },

    async revalidate(route: string) {
      const routes = createRouter('.', { pagesDir: options.pagesDir || 'pages' })
      const matchedRoute = routes.find(r => {
        const match = route.match(r.regex)
        return match !== null
      })

      if (!matchedRoute) {
        console.warn(`Route not found for revalidation: ${route}`)
        return
      }

      // Extract params from URL
      const match = route.match(matchedRoute.regex)
      const params: Record<string, string> = {}
      if (match) {
        matchedRoute.params.forEach((param, index) => {
          params[param] = match[index + 1]
        })
      }

      // Load stx config for proper template processing
      const stxConfig = await loadStxConfig()

      // Re-render the page. ISR's CachedPage shape doesn't track deps, so the
      // dependency list returned by renderPage is intentionally discarded here.
      const { html } = await renderPage(matchedRoute, params, {}, options, stxConfig as unknown as Record<string, unknown>)

      // Update cache
      await cache.set(route, {
        html,
        generatedAt: Date.now(),
        revalidateAfter: Date.now() + (revalidateTime as number) * 1000,
        etag: generateETag(html),
      })

      console.log(`Revalidated: ${route}`)
    },

    async invalidate(route: string | RegExp) {
      if (typeof route === 'string') {
        await cache.invalidate(route)
      }
else {
        await cache.invalidatePattern(route)
      }
    },
  }
}

// =============================================================================
// Content Loaders
// =============================================================================

/**
 * Create a markdown content loader
 */
export function createMarkdownLoader(): ContentLoader {
  return {
    name: 'markdown',
    extensions: ['.md', '.mdx'],
    async load(filePath: string): Promise<ContentResult> {
      const content = await Bun.file(filePath).text()

      // Extract frontmatter
      const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---/)
      let data: Record<string, unknown> = {}
      let body = content

      if (frontmatterMatch) {
        // Parse YAML frontmatter (simple parser)
        const frontmatter = frontmatterMatch[1]
        body = content.slice(frontmatterMatch[0].length).trim()

        for (const line of frontmatter.split('\n')) {
          const colonIndex = line.indexOf(':')
          if (colonIndex > 0) {
            const key = line.slice(0, colonIndex).trim()
            let value: unknown = line.slice(colonIndex + 1).trim()

            // Parse value types
            if (value === 'true') value = true
            else if (value === 'false') value = false
            else if (/^\d+$/.test(value as string)) value = parseInt(value as string, 10)
            else if (/^\d+\.\d+$/.test(value as string)) value = parseFloat(value as string)
            else if ((value as string).startsWith('[') && (value as string).endsWith(']')) {
              value = (value as string).slice(1, -1).split(',').map(s => s.trim().replace(/^['"]|['"]$/g, ''))
            }

            data[key] = value
          }
        }
      }

      // Simple markdown to HTML (would use a proper parser in production)
      const html = body
        .replace(/^### (.*$)/gim, '<h3>$1</h3>')
        .replace(/^## (.*$)/gim, '<h2>$1</h2>')
        .replace(/^# (.*$)/gim, '<h1>$1</h1>')
        .replace(/\*\*(.*)\*\*/gim, '<strong>$1</strong>')
        .replace(/\*(.*)\*/gim, '<em>$1</em>')
        .replace(/`([^`]+)`/gim, '<code>$1</code>')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/gim, '<a href="$2">$1</a>')
        .replace(/\n/gim, '<br>')

      // Generate TOC
      const toc: TocItem[] = []
      const headingRegex = /<h([1-6])>([^<]+)<\/h[1-6]>/gi
      let match
      while ((match = headingRegex.exec(html)) !== null) {
        const level = parseInt(match[1], 10)
        const text = match[2]
        const id = text.toLowerCase().replace(/[^a-z0-9]+/g, '-')
        toc.push({ id, text, level })
      }

      return { content: html, data, toc }
    },
  }
}

// =============================================================================
// Middleware Helpers
// =============================================================================

/**
 * Extract `definePageMeta({ middleware, validate, … })` from page content.
 *
 * Delegates to `page-meta.ts`, which exists because these regexes had already
 * accumulated in four places recognising slightly different subsets (#1879).
 * This copy was a fifth, and it differed: no `\b` before `definePageMeta`, so
 * it also matched `myDefinePageMeta(` and read the wrong object.
 */
function extractPageMeta(content: string): Record<string, any> | null {
  return extractPageMetaFromSource(content)
}

/**
 * Generate a static HTML redirect page.
 * Works on all static hosts (S3, CloudFront, Netlify, Vercel).
 */
function generateRedirectPage(targetUrl: string, _sourceUrl: string): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0; url=${targetUrl}">
<link rel="canonical" href="${targetUrl}">
<title>Redirecting...</title>
</head>
<body>
<p>Redirecting to <a href="${targetUrl}">${targetUrl}</a>...</p>
<script>window.location.replace('${targetUrl}')</script>
</body>
</html>`
}

/**
 * Determine the output file path for a given URL.
 */
function determineOutputPath(url: string, cfg: { outputDir: string, trailingSlash: boolean }): string {
  if (url === '/' || url === '') {
    return path.join(cfg.outputDir, 'index.html')
  }
  const clean = url.replace(/^\/|\/$/g, '')
  if (cfg.trailingSlash) {
    return path.join(cfg.outputDir, clean, 'index.html')
  }
  return path.join(cfg.outputDir, `${clean}.html`)
}

// =============================================================================
// Exports
// =============================================================================

export default {
  generateStaticSite,
  createISRHandler,
  defineStaticPaths,
  createMarkdownLoader,
}
