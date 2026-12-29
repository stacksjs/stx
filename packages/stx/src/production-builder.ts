/* eslint-disable no-console */
/**
 * Production Builder
 *
 * Orchestrates the production build process:
 * 1. Discover routes from pages/
 * 2. Generate shared assets (runtime, router)
 * 3. Compile all templates
 * 4. Generate CSS from all pages
 * 5. Write .output/ directory
 * 6. Generate manifest
 *
 * @module production-builder
 */

import fs from 'node:fs'
import path from 'node:path'
import { CONVENTIONAL_ASSET_OUTPUT, CONVENTIONAL_ASSET_ROOT, resolveConventionalAssetRoot } from './asset-roots'
import { createRouter, type Route } from './router'
import { buildRuntimeAsset, buildRouterAsset, type BuiltAsset } from './build-assets'
import { analyzeBuiltSiteFeatures } from './build-features'
import { compileTemplate, type CompiledTemplate } from './template-compiler'
import { generateManifest, writeManifest, type ManifestRoute, type ManifestAssets } from './manifest'
import { pageOwnsColorMode } from './appearance-bootstrap'
import { injectColorModeBootScript } from './color-mode-boot'
import { applyHtmlAttrs, ensureDocumentShell } from './document-shell'
import { extractContainerContent } from './app-shell'
import { injectCss } from './dev-server/ts-css'
import { loadStxConfig } from './config'
import { createRouteRuleResolver, type RouteRules } from './route-rules'
import { hydrateTemplateStream } from './template-hydrator'
import { buildServerApi, discoverServerApi, type ServerApiOptions } from './server-api'
import { APP_HEAD_KEYS, normalizeHeadKeys } from './head-keys'
import { resolveRuntimeConfig } from './runtime-config-server'
import { generateRuntimeConfigTypes } from './runtime-config-loader'
import { layerManifest } from './application-layers'

/**
 * Production build configuration.
 *
 * Most fields are optional and fall back to `stx.config.ts` if not provided.
 * Resolution order for each field: explicit option → config file → default.
 */
export interface ProductionBuildOptions {
  /** Project root directory (default: process.cwd()) */
  root?: string
  /** Output directory (default: '.output') */
  outputDir?: string
  /** Enable debug/dev runtime (default: false) */
  debug?: boolean
  /** Components directory (default: stx.config componentsDir → 'components') */
  componentsDir?: string
  /** Partials directory (default: stx.config partialsDir → 'partials') */
  partialsDir?: string
  /** Layouts directory (default: stx.config layoutsDir → 'layouts') */
  layoutsDir?: string
  /**
   * Public assets directory. Files in this directory are copied verbatim
   * into `.output/public/` so the production server can serve them at the
   * URL root (matching the dev server behavior).
   * Default: stx.config publicDir → 'public'
   */
  publicDir?: string
  routeRules?: RouteRules
  serverApi?: boolean | ServerApiOptions
}

/**
 * Result of a production build.
 */
export interface ProductionBuildResult {
  /** Number of pages compiled */
  pageCount: number
  /** Generated asset filenames */
  assets: ManifestAssets
  /** Output directory path */
  outputDir: string
  /** Build duration in ms */
  duration: number
}

/**
 * Files we never want to ship in a production build, regardless of where
 * they live in the user's `publicDir`. macOS finder metadata, editor
 * scratch files, and the like.
 */
const PUBLIC_ASSET_BLOCKLIST = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.gitkeep',
  '.gitignore',
])

/**
 * Recursively copy a directory's contents into a destination, preserving
 * structure. Skips paths that already exist in the destination so we don't
 * clobber framework-written files (e.g. __stx/ and assets/), and skips
 * common junk files (.DS_Store, Thumbs.db, etc).
 */
function copyPublicAssets(srcDir: string, destDir: string): { copied: number, bytes: number } {
  let copied = 0
  let bytes = 0

  if (!fs.existsSync(srcDir)) {
    return { copied, bytes }
  }

  // The destination root, before anything is written into it. `walk` only ever
  // creates a directory when it MEETS one, so a source whose root holds a plain
  // file — `resources/assets/README.md` alongside `fonts/` and `styles/` — hit
  // `copyFileSync` with no parent directory and threw:
  //
  //   ENOENT: no such file or directory, copyfile
  //     '…/resources/assets/README.md' -> 'dist/assets/README.md'
  //
  // Whether it threw depended on `readdirSync` order: a subdirectory first
  // created the parent as a side effect of its own recursive mkdir and the run
  // survived, a file first killed the build. That is a real app's build failing
  // on filesystem iteration order.
  fs.mkdirSync(destDir, { recursive: true })

  function walk(currentSrc: string, currentDest: string): void {
    const entries = fs.readdirSync(currentSrc, { withFileTypes: true })
    for (const entry of entries) {
      if (PUBLIC_ASSET_BLOCKLIST.has(entry.name)) continue

      const srcPath = path.join(currentSrc, entry.name)
      const destPath = path.join(currentDest, entry.name)

      if (entry.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true })
        walk(srcPath, destPath)
      }
      else if (entry.isFile()) {
        // Skip if a framework-written file already exists (e.g. __stx/runtime.js)
        if (fs.existsSync(destPath)) continue
        fs.copyFileSync(srcPath, destPath)
        copied++
        bytes += fs.statSync(destPath).size
      }
    }
  }

  walk(srcDir, destDir)
  return { copied, bytes }
}

/**
 * Build the stx application for production.
 *
 * Produces a `.output/` directory with:
 * - `public/__stx/` — fingerprinted runtime and router JS
 * - `public/assets/` — bundled CSS
 * - `public/<user files>` — copied verbatim from the project's `publicDir`
 *   (default: `public/`). Source images, fonts, robots.txt, sitemap.xml, etc.
 * - `server/pages/` — compiled template JSON files
 * - `server/fragments/` — SPA navigation fragments
 * - `manifest.json` — route map and asset hashes
 *
 * Reads `stx.config.ts` once at the start for `publicDir`, `componentsDir`,
 * `layoutsDir`, `partialsDir`, and `app.head`. Direct option overrides take
 * precedence over the config file.
 */
export async function buildForProduction(options: ProductionBuildOptions = {}): Promise<ProductionBuildResult> {
  const startTime = Date.now()
  const root = path.resolve(options.root || process.cwd())
  const outputDir = path.resolve(root, options.outputDir || '.output')

  console.log('[stx build] Starting production build...')

  // ── 0. Load stx.config.ts once ──
  // Resolution order for each setting: explicit option → config file → default
  const projectConfig = (await loadStxConfig(root)) as Record<string, any>

  const componentsDir = path.resolve(root, options.componentsDir ?? projectConfig.componentsDir ?? 'components')
  const partialsDir = path.resolve(root, options.partialsDir ?? projectConfig.partialsDir ?? 'partials')
  const layoutsDir = path.resolve(root, options.layoutsDir ?? projectConfig.layoutsDir ?? 'layouts')
  const publicDir = options.publicDir ?? projectConfig.publicDir ?? 'public'
  const headConfigDefault = normalizeHeadKeys(projectConfig.app?.head, { known: APP_HEAD_KEYS, source: 'app.head' })
  const colorModeConfig = projectConfig.app?.colorMode
  const routerContainer: string = projectConfig.router?.container || 'main'
  const routeRules = options.routeRules ?? projectConfig.routeRules ?? {}
  const resolveRule = createRouteRuleResolver(routeRules)
  const serverApi = options.serverApi ?? projectConfig.serverApi
  const apiOptions = typeof serverApi === 'object' ? serverApi : {}
  if (serverApi) discoverServerApi(root, apiOptions) // fail before deleting the previous output
  if (projectConfig.runtimeConfig) resolveRuntimeConfig(projectConfig.runtimeConfig, {})

  // ── 1. Clean output directory ──
  if (fs.existsSync(outputDir)) {
    fs.rmSync(outputDir, { recursive: true })
  }

  // Create directory structure
  const dirs = [
    path.join(outputDir, 'public', '__stx'),
    path.join(outputDir, 'public', 'assets'),
    path.join(outputDir, 'server', 'pages'),
    path.join(outputDir, 'server', 'fragments'),
  ]
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true })
  }

  // ── 2. Discover routes ──
  console.log('[stx build] Discovering routes...')
  const allRoutes = createRouter(root, { pagesDirs: projectConfig._layerPageDirs })
  // Filter out non-page files (components, layouts, partials)
  const excludeDirs = ['components', 'layouts', 'partials']
  const routes = allRoutes.filter(r => {
    return !excludeDirs.some(dir => r.pattern.startsWith(`/${dir}/`) || r.pattern === `/${dir}`)
  })
  console.log(`[stx build] Found ${routes.length} page routes (${allRoutes.length - routes.length} non-page files excluded)`)

  // ── 3. Generate shared assets ──
  console.log('[stx build] Generating shared assets...')
  const runtimeAsset = buildRuntimeAsset(options.debug)
  const routerAsset = buildRouterAsset()

  // Write runtime JS
  await Bun.write(
    path.join(outputDir, 'public', '__stx', runtimeAsset.filename),
    runtimeAsset.content,
  )
  // Write router JS
  await Bun.write(
    path.join(outputDir, 'public', '__stx', routerAsset.filename),
    routerAsset.content,
  )

  console.log(`[stx build] Runtime: ${runtimeAsset.filename} (${(runtimeAsset.content.length / 1024).toFixed(1)}KB)`)
  console.log(`[stx build] Router: ${routerAsset.filename} (${(routerAsset.content.length / 1024).toFixed(1)}KB)`)

  // ── 4. Compile all templates ──
  console.log('[stx build] Compiling templates...')
  const compiledPages: CompiledTemplate[] = []
  const manifestRoutes: ManifestRoute[] = []

  for (const route of routes) {
    const rule = resolveRule(route.pattern)
    const prerendered = rule.rendering === 'prerender'
    if (prerendered && (route.pattern.includes(':') || route.pattern.includes('[')))
      throw new Error(`Cannot prerender parameter route ${route.pattern}; use dynamic rendering (explicit path enumeration is not supported here)`)
    try {
      const compiled = await compileTemplate(route.filePath, route.pattern, {
        configDir: root,
        componentsDir,
        partialsDir,
        layoutsDir,
        debug: options.debug,
      })

      compiledPages.push(compiled)

      // Replace asset hash placeholders with actual fingerprinted filenames
      compiled.html = compiled.html
        .replace(/runtime\.__STX_HASH__\.js/g, runtimeAsset.filename)
        .replace(/router\.__STX_HASH__\.js/g, routerAsset.filename)

      // Wrap in document shell with router script reference.
      // Uses the head config loaded once at the top of the build (from stx.config.ts).
      const siteColorMode = pageOwnsColorMode(compiled.html) ? undefined : colorModeConfig
      compiled.html = ensureDocumentShell(compiled.html, headConfigDefault, {
        bodyScripts: [`<script src="/__stx/${routerAsset.filename}"></script>`],
        ...(siteColorMode && { colorMode: siteColorMode }),
      })

      // A page that brought its own <html><head> makes ensureDocumentShell a
      // no-op, so the boot script has to be inserted into that head directly.
      // Idempotent, so this is a no-op when the shell above already placed it.
      // Statically built pages are where a theme flash is most visible — there
      // is no dev server to blame it on. (#1794)
      if (siteColorMode)
        compiled.html = injectColorModeBootScript(compiled.html, siteColorMode)

      // Same for `app.head.htmlAttrs` — the shell only writes them onto an
      // <html> tag it generated itself (#1798). Idempotent (class unions,
      // everything else is rewritten to the value it already has), so this is
      // harmless on pages the shell above did handle.
      if (headConfigDefault.htmlAttrs)
        compiled.html = applyHtmlAttrs(compiled.html, headConfigDefault.htmlAttrs)

      // Relocate data-stx scope attribute to <body>. processScriptSetup attaches
      // the scope to the first non-meta element at compile time because <body>
      // doesn't exist yet. After ensureDocumentShell adds <body>, move the
      // attribute up so the signals runtime processes the entire page, not
      // just the first layout element (e.g. <nav>).
      const bodyHasDataStx = /<body[^>]*\bdata-stx=/.test(compiled.html)
      if (!bodyHasDataStx) {
        const dataStxMatch = compiled.html.match(/<(?!body\b)[a-zA-Z][a-zA-Z0-9-]*\b[^>]*?\s(data-stx="[^"]+")[^>]*>/)
        if (dataStxMatch && dataStxMatch[1]) {
          const dataStxAttr = dataStxMatch[1]
          // Remove from original element
          compiled.html = compiled.html.replace(' ' + dataStxAttr, '')
          // Add to body
          compiled.html = compiled.html.replace(/<body([^>]*)>/, `<body$1 ${dataStxAttr}>`)
        }
      }

      // Regenerate Css CSS AFTER shell wrapping so classes applied to
      // <body> (via stx.config.ts `app.head.bodyClass` — e.g. `bg-black
      // text-white`) get scanned and generated. The initial Css pass
      // runs during compileTemplate before <body> exists, so body classes are
      // otherwise missed and the page renders unstyled.
      compiled.html = compiled.html.replace(/<style data-css="generated">[\s\S]*?<\/style>\s*/g, '')
      compiled.html = await injectCss(compiled.html)

      if (prerendered) {
        const rendered = await hydrateTemplateStream(compiled, {
          params: {},
          request: new Request(`http://stx.build${route.pattern}`),
          method: 'GET',
          __stx_strict_hydration: true,
        })
        if (rendered.redirect || rendered.cookies?.length || rendered.boundaries?.length || (rendered.headers && Object.keys(rendered.headers).length))
          throw new Error(`Prerendered route ${route.pattern} cannot set response headers/cookies, redirect or stream`)
        compiled.html = rendered.html
        compiled.status = rendered.status ?? compiled.status
        compiled.hasServerScripts = false
        compiled.serverScriptContent = []
        compiled.placeholders = {}
      }

      // Extract fragment AFTER shell wrapping — must contain ONLY the router
      // container's inner content, not the full body. The SPA router injects
      // fragments into the container via innerHTML, so anything outside the
      // container (nav, footer, etc.) would duplicate on navigation.
      compiled.fragment = extractContainerContent(compiled.html, routerContainer, true)

      // Write compiled template
      const safeRouteName = route.pattern === '/' ? 'index' : route.pattern.slice(1).replace(/\//g, '-').replace(/[[\]]/g, '_')
      const compiledPath = path.join('server', 'pages', `${safeRouteName}.compiled.json`)
      const fragmentPath = path.join('server', 'fragments', `${safeRouteName}.html`)

      await Bun.write(
        path.join(outputDir, compiledPath),
        JSON.stringify(compiled, null, 2),
      )
      await Bun.write(
        path.join(outputDir, fragmentPath),
        compiled.fragment,
      )

      manifestRoutes.push({
        pattern: route.pattern,
        compiledPath,
        fragmentPath,
        isDynamic: compiled.hasServerScripts,
        hasParams: route.pattern.includes(':') || route.pattern.includes('['),
        prerendered,
      })

      console.log(`[stx build]   ✓ ${route.pattern}`)
    }
    catch (error) {
      if (Object.keys(rule).length)
        throw error
      console.error(`[stx build]   ✗ ${route.pattern}:`, error instanceof Error ? error.message : error)
    }
  }

  // ── 5. Copy user public assets ──
  // Recursively copy `${publicDir}/**` into `.output/public/`. Skips paths
  // that already exist in the destination, so framework-written files
  // (`__stx/runtime.*.js`, `__stx/router.*.js`, `assets/*.css`) are
  // preserved if a user happens to have a conflicting filename.
  const userPublicSrc = path.resolve(root, publicDir)
  if (fs.existsSync(userPublicSrc)) {
    const { copied, bytes } = copyPublicAssets(
      userPublicSrc,
      path.join(outputDir, 'public'),
    )
    if (copied > 0) {
      console.log(`[stx build] Copied ${copied} public asset${copied === 1 ? '' : 's'} (${(bytes / 1024).toFixed(1)}KB) from ${publicDir}/`)
    }
  }

  // The serve path resolves /assets/* from resources/assets/* as well as from
  // publicDir. Copying only publicDir left those URLs 404ing in built output
  // while they worked in dev, with nothing reporting it (#1876).
  const conventionalAssetSrc = resolveConventionalAssetRoot(root)
  if (conventionalAssetSrc) {
    const { copied, bytes } = copyPublicAssets(
      conventionalAssetSrc,
      path.join(outputDir, 'public', CONVENTIONAL_ASSET_OUTPUT),
    )
    if (copied > 0)
      console.log(`[stx build] Copied ${copied} asset${copied === 1 ? '' : 's'} (${(bytes / 1024).toFixed(1)}KB) from ${CONVENTIONAL_ASSET_ROOT}/`)
  }

  // ── 6. Tree-shake shared runtime & router against compiled site ──
  let finalRuntimeAsset = runtimeAsset
  let finalRouterAsset = routerAsset
  if (!options.debug && compiledPages.length > 0) {
    const analyzed = analyzeBuiltSiteFeatures({
      htmlContents: compiledPages.flatMap(p => [p.html, p.fragment].filter((v): v is string => typeof v === 'string' && v.length > 0)),
      projectRoot: root,
      publicDir: path.join(outputDir, 'public'),
      routerConfig: projectConfig.router,
    })
    const prunedRuntime = buildRuntimeAsset(false, analyzed.signals)
    const prunedRouter = buildRouterAsset({ features: analyzed.router })
    const stxPublicDir = path.join(outputDir, 'public', '__stx')

    if (prunedRuntime.content.length < runtimeAsset.content.length && prunedRuntime.filename !== runtimeAsset.filename) {
      await Bun.write(path.join(stxPublicDir, prunedRuntime.filename), prunedRuntime.content)
      try { fs.unlinkSync(path.join(stxPublicDir, runtimeAsset.filename)) } catch {}
      finalRuntimeAsset = prunedRuntime
    }
    if (prunedRouter.content.length < routerAsset.content.length && prunedRouter.filename !== routerAsset.filename) {
      await Bun.write(path.join(stxPublicDir, prunedRouter.filename), prunedRouter.content)
      try { fs.unlinkSync(path.join(stxPublicDir, routerAsset.filename)) } catch {}
      finalRouterAsset = prunedRouter
    }

    if (finalRuntimeAsset.filename !== runtimeAsset.filename || finalRouterAsset.filename !== routerAsset.filename) {
      for (const route of manifestRoutes) {
        const compiledFile = path.join(outputDir, route.compiledPath)
        const fragmentFile = path.join(outputDir, route.fragmentPath)
        for (const targetFile of [compiledFile, fragmentFile]) {
          if (!fs.existsSync(targetFile)) continue
          let raw = fs.readFileSync(targetFile, 'utf8')
          const next = raw
            .replaceAll(runtimeAsset.filename, finalRuntimeAsset.filename)
            .replaceAll(routerAsset.filename, finalRouterAsset.filename)
          if (next !== raw)
            await Bun.write(targetFile, next)
        }
      }
      console.log(`[stx build] Pruned runtime: ${finalRuntimeAsset.filename} (${(finalRuntimeAsset.content.length / 1024).toFixed(1)}KB), router: ${finalRouterAsset.filename} (${(finalRouterAsset.content.length / 1024).toFixed(1)}KB)`)
    }
  }

  // ── 7. Generate manifest ──
  const assets: ManifestAssets = {
    runtime: finalRuntimeAsset.filename,
    router: finalRouterAsset.filename,
  }

  const manifest = generateManifest(manifestRoutes, assets, outputDir)
  manifest.routeRules = routeRules
  manifest.routerContainer = routerContainer
  manifest.fingerprintAssets = projectConfig.fingerprintAssets
  if (serverApi)
    manifest.apiRoutes = await buildServerApi(root, outputDir, apiOptions)
  if (projectConfig.runtimeConfig) {
    await Bun.write(path.join(outputDir, 'server/runtime-config.json'), JSON.stringify(projectConfig.runtimeConfig))
    await generateRuntimeConfigTypes(root, projectConfig.runtimeConfig)
  }
  if (projectConfig._layerGraph)
    await Bun.write(path.join(outputDir, 'server/layers.json'), JSON.stringify(layerManifest(projectConfig._layerGraph), null, 2))
  writeManifest(manifest, outputDir)

  const duration = Date.now() - startTime
  console.log(`\n[stx build] Done in ${duration}ms — ${compiledPages.length} pages compiled`)

  return {
    pageCount: compiledPages.length,
    assets,
    outputDir,
    duration,
  }
}
