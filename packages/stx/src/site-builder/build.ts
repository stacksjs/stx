import { Glob } from 'bun'
import { insertBeforeBodyClose } from '../document-tags'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { CONVENTIONAL_ASSET_OUTPUT, resolveConventionalAssetRoot } from '../asset-roots'
import { externalizeSharedAssets } from '../build-externalize'
import { externalizeStaticFragmentScripts } from '../build-externalize-fragments'
import { finalizeStaticCsp } from '../csp-build'
import { loadStxConfig } from '../config'
import { emitStaticFragments } from '../static-fragments'
import { externalizeRepeatedAssets } from '../build-externalize-repeated'
import { fingerprintBuiltPages } from '../public-asset-fingerprints'
import { stxPlugin } from '../bun-plugin'
import { namedCssGroup } from '../build-css-bundles'
import { indexCssContentGlobs, injectCss } from '../dev-server/ts-css'
import { createSsgCssScope } from '../ssg-css-scope'
import { injectSeo } from './seo'
import { generateSitemap, type SitemapEntry } from './sitemap'
import { generateRobots } from './robots'
import { injectRouterScript } from './router'
import { injectThemeBootstrap } from './theme'
import { buildIsolatingFailures } from '../isolated-build'
import {
  applyLocaleHead,
  applyTranslations,
  buildLangPickerScript,
  localizePath,
  resolveI18n,
  stampLocaleLayoutGroup,
} from './i18n'
import type { BuildOptions, SiteConfig } from './types'

export interface BuildResult {
  outDir: string
  pages: string[]
  durationMs: number
}

/**
 * Build a static stx site end-to-end:
 * 1. Bundle all pages with bun-plugin-stx
 * 2. Inject Css CSS into each HTML file
 * 3. Replace stx default SEO tags with site-specific ones
 * 4. Drop the empty bundle chunks bun-plugin-stx leaves behind
 * 5. Copy public/ assets verbatim
 * 6. Synthesize 404.html (uses pages/404.stx if present, else clones index)
 * 7. Generate sitemap.xml and robots.txt
 */
export async function buildStaticSite(options: BuildOptions): Promise<BuildResult> {
  const stxConfig = await loadStxConfig(process.cwd())
  const start = Date.now()
  const pagesDir = options.pagesDir ?? 'pages'
  const outDir = options.outDir ?? 'dist'
  const publicDir = options.publicDir ?? 'public'

  if (!options.noClean)
    rmSync(outDir, { recursive: true, force: true })

  mkdirSync(outDir, { recursive: true })

  const glob = new Glob(`${pagesDir}/**/*.stx`)
  const discovered = await Array.fromAsync(glob.scan('.'))

  // Layouts, partials and components nested under pagesDir are not pages
  // (#1821). Everything matching used to be published, so a conventional
  // `pagesDir: 'views'` + `layoutsDir: 'views/layouts'` shipped
  // /layouts/default and /layouts/marketing as public routes AND sitemap
  // entries — layout shells with no content, so a crawler indexed empty pages
  // and a visitor got a broken half-rendered document.
  const excludeDirs = options.excludeDirs ?? ['layouts', 'partials', 'components']
  const excluded: string[] = []
  const entrypoints = discovered.filter((file) => {
    const rel = file.slice(pagesDir.length).replace(/^[\\/]+/, '')
    const segments = rel.split(/[\\/]/).slice(0, -1)
    if (segments.some(seg => excludeDirs.includes(seg))) {
      excluded.push(file)
      return false
    }
    // A leading underscore is the file-router's own private-file convention.
    return !rel.split(/[\\/]/).some(seg => seg.startsWith('_'))
  })

  if (excluded.length > 0)
    console.warn(`[stx] ${excluded.length} file(s) under ${pagesDir}/ skipped as non-pages: ${excludeDirs.join(', ')}`)

  if (entrypoints.length === 0)
    throw new Error(`No .stx files found in ${pagesDir}/`)

  // The dev server takes these as options; a build that ignored them resolved
  // a component name to a different file than the page the author had been
  // looking at, with nothing to say so.
  const componentOptions = componentDirOptions(options)

  // One malformed view must not fail the whole site (#1810). The batch build
  // runs first, so a healthy build pays nothing; only if it throws do we rebuild
  // one page at a time to find out which ones are actually broken.
  //
  // Note `result.success` is dead on Bun >= 1.2 — Bun.build THROWS by default,
  // so that branch never ran and the logs it would have printed (which carry
  // position) were never read.
  const minifyClient = options.minify !== false
  const treeShakeModules = options.spa === false || entrypoints.length === 1
  const isolated = await buildIsolatingFailures(entrypoints, subset => Bun.build({
    entrypoints: subset,
    outdir: outDir,
    plugins: [stxPlugin({ ...componentOptions, emitStaticFragments: true, minifyClient, treeShakeModules })],
    naming: { entry: '[name].[ext]' },
  }))

  if (isolated.failed.length > 0) {
    for (const { entrypoint, error } of isolated.failed)
      console.error(`[stx] failed to build ${entrypoint}:\n  ${error}`)

    // Every page failing is a real build failure, not one bad view.
    if (isolated.succeeded.length === 0)
      throw new Error(`Build failed: none of the ${entrypoints.length} page(s) could be built`)

    console.error(`[stx] ${isolated.failed.length} of ${entrypoints.length} page(s) skipped; the rest were built.`)
  }

  // Drop empty chunk-*.js files — bun-plugin-stx emits a 0-byte JS sibling
  // for each .stx page. The HTML doesn't reference them, but they get
  // uploaded and 404 from any straggler <script> tags.
  pruneEmptyJsChunks(outDir)

  // Walk the actual emitted .html files (not the build result, which lists
  // chunks too) so we can rewrite them with SEO + Css CSS.
  const htmlFiles = listFiles(outDir).filter(f => f.endsWith('.html'))
  const renderedFiles: string[] = []
  const i18n = resolveI18n(options, process.cwd())
  // Used for locale-aware <a href> rewrites — any internal href that
  // matches one of these paths gets the current locale's prefix in
  // non-default-locale builds, so navigation stays within the locale.
  const knownPaths = new Set(htmlFiles.map(pathFromFile))
  const entryByOutFile = new Map<string, string>()
  const resolvedPagesDir = resolve(pagesDir)
  for (const entry of entrypoints) {
    const absEntry = resolve(entry)
    const relFromPages = relative(resolvedPagesDir, absEntry).replaceAll('\\', '/')
    const htmlRel = relFromPages.replace(/\.stx$/i, '.html')
    entryByOutFile.set(htmlRel, absEntry)
    const baseName = htmlRel.split('/').pop()
    if (baseName && !entryByOutFile.has(baseName))
      entryByOutFile.set(baseName, absEntry)
  }

  const contentIndex = await indexCssContentGlobs(process.cwd(), { excludeDirs: [outDir] }).catch(() => null)
  const cssScope = contentIndex
    ? createSsgCssScope({
        projectRoot: process.cwd(),
        pagesDir,
        outputDir: outDir,
        layoutsDir: (stxConfig as any)?.layoutsDir,
        partialsDir: (stxConfig as any)?.partialsDir,
        componentsDir: componentOptions.componentsDir || (stxConfig as any)?.componentsDir,
        defaultLayout: (stxConfig as any)?.defaultLayout,
        contentIndex,
        routes: entrypoints.map(entry => ({
          filePath: resolve(entry),
          isDynamic: /\[[^[\]]+\]/.test(entry),
        })),
        renderedRouteFiles: new Set(entrypoints.map(entry => resolve(entry))),
      })
    : null

  for (const file of htmlFiles) {
    const fullPath = join(outDir, file)
    const sourceHtml = readFileSync(fullPath, 'utf8')
    const basePath = pathFromFile(file)
    const normalizedFile = file.replaceAll('\\', '/')
    const sourceEntry = entryByOutFile.get(normalizedFile) ?? entryByOutFile.get(normalizedFile.split('/').pop() ?? '')

    // Single-locale (default) build: rewrite the file in place.
    const localesToEmit = i18n ? i18n.locales : [options.seo?.locale?.split(/[_-]/)[0] ?? 'en']

    for (const locale of localesToEmit) {
      let html = sourceHtml

      // Strip references to the empty chunk files we just deleted.
      html = stripDeadScriptTags(html)

      // Translation tokens — must run before SEO because page meta may use them.
      if (i18n)
        html = applyTranslations(html, i18n, locale)

      let pageExtraCssClasses: readonly string[] | undefined
      if (cssScope && sourceEntry) {
        const renderedGroup = namedCssGroup(html)?.name ?? ''
        const resolved = await cssScope.resolveForPage(sourceEntry, undefined, renderedGroup)
        if (resolved.classes.length > 0)
          pageExtraCssClasses = resolved.classes
      }

      html = await injectCss(html, process.cwd(), false, false, 0, undefined, pageExtraCssClasses)
      html = injectSeo(html, options, options.pages?.[basePath], basePath)

      if (i18n) {
        // Per-locale: <html lang>, hreflang alternates, og:locale,
        // canonical pointing at the *localized* URL (overriding the
        // default-locale canonical injectSeo just wrote).
        html = applyLocaleHead(html, i18n, locale, basePath, options.url)
        // Rewrite any internal `<a href="/...">` that points at a known
        // page so non-default-locale visitors stay inside their locale
        // when they click around. Without this, every nav click on a
        // /de/ page would yank the visitor back to the English version
        // even though the link text was localized.
        html = localizeInternalLinks(html, locale, i18n.defaultLocale, knownPaths)
        // Marks the page's locale for the SPA router, so a language switch
        // swaps the chrome and not just the container. See the helper.
        html = stampLocaleLayoutGroup(html, locale)
      }

      html = injectThemeBootstrap(html, options)
      html = autoWrapContent(html)

      if (i18n)
        html = insertBeforeBodyClose(html, buildLangPickerScript(i18n, locale))

      if (options.spa !== false)
        html = await injectRouterScript(html, { ...stxConfig.router, ...options.router })

      const targetFile = i18n ? localePathToFile(basePath, locale, i18n.defaultLocale) : file
      const targetPath = join(outDir, targetFile)
      mkdirSync(dirnameOf(targetPath), { recursive: true })
      writeFileSync(targetPath, await emitStaticFragments(html, outDir))
      renderedFiles.push(targetPath)

      // Default-locale: keep the original file name. Non-default: the
      // original file might still be present from the bun build pass —
      // remove it so we don't ship dupes.
      if (i18n && locale !== i18n.defaultLocale && targetFile !== file) {
        // (no-op: targetFile is under /<code>/, original file stays for default-locale pass)
      }
    }
  }

  // Lift the runtime, router and generated stylesheet out of every page into
  // content-hashed assets, so they are downloaded and cached once instead of
  // re-shipped inline per page (#1865, #1878). Runs before the asset copies so
  // it only ever walks pages this build rendered, never a user's static HTML.
  const externalized = externalizeSharedAssets(outDir, {
    deferScripts: stxConfig.deferScripts,
    publicDir,
    projectRoot: process.cwd(),
    routerConfig: { ...stxConfig.router, ...options.router },
  })
  if (externalized.assets > 0) {
    console.log(
      `[stx] externalized ${externalized.assets} asset(s) from ${externalized.pages} page(s) `
      + `(${(externalized.bytesInlined / 1024).toFixed(1)}KB removed from HTML)`,
    )
  }

  // Everything else that repeats: scoped component scripts and page styles are
  // emitted inline per page, and on a site of any size they dwarf the three
  // named blobs above. Anything byte-identical on two or more pages is shared
  // by construction, so it belongs in one cached file (#1865, #1878).
  const repeated = externalizeRepeatedAssets(outDir)
  if (repeated.assets > 0) {
    console.log(
      `[stx] externalized ${repeated.assets} repeated asset(s) from ${repeated.pages} page(s) `
      + `(${(repeated.bytesInlined / 1024).toFixed(1)}KB removed from HTML)`,
    )
  }

  if (stxConfig.deferScripts)
    externalizeStaticFragmentScripts(outDir, renderedFiles)

  // Public assets — copied last so they overwrite any same-named files
  if (existsSync(publicDir))
    cpSync(publicDir, outDir, { recursive: true })

  // /assets/* also resolves from resources/assets/* on the serve path, so a
  // build that copies only publicDir 404s URLs that worked in dev (#1876).
  const conventionalAssets = resolveConventionalAssetRoot()
  if (conventionalAssets)
    cpSync(conventionalAssets, join(outDir, CONVENTIONAL_ASSET_OUTPUT), { recursive: true })

  // 404.html
  const fourOhFourSrc = join(outDir, '404.html')
  if (!existsSync(fourOhFourSrc) && existsSync(join(outDir, 'index.html'))) {
    // No pages/404.stx — synthesize a minimal 404 from index with a swapped title
    const fallback = readFileSync(join(outDir, 'index.html'), 'utf8')
      .replace(/<title>[^<]*<\/title>/i, `<title>404 — ${escapeText(options.name)}</title>`)
    writeFileSync(fourOhFourSrc, fallback)
    renderedFiles.push(fourOhFourSrc)
  }

  if (options.fingerprintAssets !== false)
    await fingerprintBuiltPages(outDir, renderedFiles)

  // sitemap.xml — for multi-locale builds, emit one entry per
  // (page, locale) combination so search engines can crawl every
  // translation. Page-level metadata (priority, changefreq) carries
  // over from the base path config.
  if (options.sitemap !== false) {
    const entries: SitemapEntry[] = []
    const basePaths = htmlFiles
      .filter(f => f !== '404.html')
      .map(pathFromFile)
    const sitemapLocales = i18n ? i18n.locales : [null]
    for (const basePath of basePaths) {
      const meta = options.pages?.[basePath]
      for (const loc of sitemapLocales) {
        const path = (loc && i18n) ? localizePath(basePath, loc, i18n.defaultLocale) : basePath
        entries.push({ path, page: meta })
      }
    }
    writeFileSync(join(outDir, 'sitemap.xml'), generateSitemap(options, entries))
  }

  // robots.txt
  const robots = generateRobots(options)
  if (robots !== null)
    writeFileSync(join(outDir, 'robots.txt'), robots)

  const builtPages = htmlFiles.map(pathFromFile)
  finalizeStaticCsp(outDir, stxConfig.csp)
  return { outDir, pages: builtPages, durationMs: Date.now() - start }
}

/**
 * The component directories a build was given, absolute, in the shape the stx
 * plugin takes. Only what was set is returned, so anything left out still
 * comes from the project's stx config.
 */
export function componentDirOptions(
  options: Pick<BuildOptions, 'componentsDir' | 'additionalComponentsDirs' | 'fallbackComponentsDir'>,
  cwd: string = process.cwd(),
): { componentsDir?: string, additionalComponentsDirs?: string[], fallbackComponentsDir?: string } {
  const resolved: { componentsDir?: string, additionalComponentsDirs?: string[], fallbackComponentsDir?: string } = {}
  if (options.componentsDir)
    resolved.componentsDir = resolve(cwd, options.componentsDir)
  if (options.additionalComponentsDirs?.length)
    resolved.additionalComponentsDirs = options.additionalComponentsDirs.map(dir => resolve(cwd, dir))
  if (options.fallbackComponentsDir)
    resolved.fallbackComponentsDir = resolve(cwd, options.fallbackComponentsDir)

  return resolved
}

function dirnameOf(p: string): string { return dirname(p) }

/** Reverse of pathFromFile, scoped to a locale. */
function localePathToFile(basePath: string, locale: string, defaultLocale: string): string {
  const localized = localizePath(basePath, locale, defaultLocale)
  if (localized === '/') return 'index.html'
  // Strip leading and trailing slashes — trailing slash on a locale root
  // (`/de/`) is for URL routing, not a path component.
  const trimmed = localized.replace(/^\//, '').replace(/\/$/, '')
  if (!trimmed.includes('/')) {
    // Just a top-level segment like "/about" or "/de"
    if (locale !== defaultLocale && trimmed === locale)
      return `${locale}/index.html`
    return `${trimmed}.html`
  }
  // Nested: /de/about → de/about.html (or /de/404.html)
  return `${trimmed}.html`.replace(/\.html\.html$/, '.html')
}

function pathFromFile(file: string): string {
  if (file === 'index.html') return '/'
  return `/${file.replace(/\.html$/, '').replace(/\/index$/, '')}`
}

function listFiles(dir: string, base: string = dir): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full, base))
    else out.push(relative(base, full))
  }
  return out
}

function pruneEmptyJsChunks(outDir: string): void {
  for (const file of listFiles(outDir)) {
    if (!/^chunk-.*\.js(?:\.map)?$/.test(file)) continue
    const full = join(outDir, file)
    try {
      const stat = statSync(full)
      if (stat.size === 0) unlinkSync(full)
    }
    catch {}
  }
}

function stripDeadScriptTags(html: string): string {
  return html.replace(/<script[^>]*src=["']\.\/chunk-[^"']*\.js["'][^>]*><\/script>\s*/g, '')
}

/**
 * Rewrite `<a href="/...">` on a non-default-locale page so internal
 * links point at the same locale, not the default locale's version.
 *
 * Matches only hrefs whose *path* portion is in `knownPaths` — query
 * strings and fragments are preserved on the rewritten URL. Hrefs that
 * already start with the locale prefix, that target external sites
 * (`https://`, `mailto:`, `tel:`, schemeless `//`), or that are pure
 * fragments (`#section`) are left alone. The default locale skips this
 * step entirely; its pages already live at the unprefixed paths.
 */
function localizeInternalLinks(
  html: string,
  locale: string,
  defaultLocale: string,
  knownPaths: Set<string>,
): string {
  if (locale === defaultLocale) return html
  return html.replace(
    /<a\b([^>]*?)\bhref="(\/[^"]*)"([^>]*)>/gi,
    (full, before, href, after) => {
      if (href.startsWith('//')) return full
      if (href === `/${locale}` || href === `/${locale}/` || href.startsWith(`/${locale}/`))
        return full
      const m = href.match(/^(\/[^?#]*)(.*)$/)
      if (!m) return full
      const [, pathOnly, rest] = m
      const normalized = pathOnly === '/' ? '/' : pathOnly.replace(/\/$/, '')
      if (!knownPaths.has(normalized)) return full
      const localized = normalized === '/' ? `/${locale}/` : `/${locale}${normalized}`
      return `<a${before}href="${localized}${rest}"${after}>`
    },
  )
}

/**
 * Wrap the page's body content in `<main>` if it isn't already, so the
 * SPA router's view transition (which names its container, `main` or
 * `[data-stx-content]` by default) animates the content while leaving `<nav>`,
 * `<header>`, `<footer>`, and any other top-level elements stable
 * across navigation.
 *
 * Skips: pages already containing `<main>` or `[data-stx-content]`,
 * pages without a `<body>`. Wraps the run between the last
 * `<nav>...</nav>` / `<header>...</header>` close tag (if any) and the
 * first `<footer` open tag (if any), defaulting to the entire body
 * content. Trailing `</body>`-adjacent scripts (theme guard, router)
 * stay outside the wrap.
 */
function autoWrapContent(html: string): string {
  if (/<main\b/i.test(html) || /\bdata-stx-content\b/i.test(html))
    return html

  const bodyOpenMatch = html.match(/<body\b[^>]*>/i)
  const bodyCloseIdx = html.search(/<\/body\s*>/i)
  if (!bodyOpenMatch || bodyCloseIdx < 0) return html

  const bodyContentStart = bodyOpenMatch.index! + bodyOpenMatch[0].length
  const inner = html.slice(bodyContentStart, bodyCloseIdx)

  // Only treat <nav> as the "chrome above main" boundary. <header> is
  // ambiguous — it commonly holds the page's title/lede, which the
  // user expects to fade with the rest of the content on navigation.
  // Wrapping past it would leave the page hero static across hops and
  // make the transition feel partial.
  let wrapStart = 0
  const navClose = [...inner.matchAll(/<\/nav>/gi)]
  if (navClose.length > 0) {
    const last = navClose[navClose.length - 1]
    wrapStart = last.index! + last[0].length
  }

  let wrapEnd = inner.length
  const footerOpen = inner.search(/<footer\b/i)
  if (footerOpen !== -1)
    wrapEnd = Math.min(wrapEnd, footerOpen)
  const trailingScript = inner.search(/<script\b[^>]*data-stx-(?:theme-toggle|reparent-progress)\b/i)
  if (trailingScript !== -1)
    wrapEnd = Math.min(wrapEnd, trailingScript)

  if (wrapEnd <= wrapStart) return html
  const middle = inner.slice(wrapStart, wrapEnd)
  if (!middle.trim()) return html

  const newInner = `${inner.slice(0, wrapStart)}\n  <main>${middle}</main>\n${inner.slice(wrapEnd)}`
  return `${html.slice(0, bodyContentStart)}${newInner}${html.slice(bodyCloseIdx)}`
}

function escapeText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function defineSiteConfig<T extends SiteConfig>(config: T): T {
  return config
}
