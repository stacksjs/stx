/**
 * Lift shared inline blobs out of built HTML into content-hashed assets.
 *
 * The static build inlines the whole signals runtime and the whole generated
 * stylesheet into every page. On a 35-page site that is ~118KB of
 * byte-identical runtime per page and a separate copy of the reset in each one,
 * none of it cacheable across a navigation, and `find dist -name '*.js'`
 * returns nothing at all (stacksjs/stx#1865, #1878).
 *
 * Done as a post-pass over the emitted HTML rather than by threading
 * `buildMode` through the renderer, deliberately. The existing `compile` branch
 * emits `/__stx/runtime.__STX_HASH__.js`, a placeholder only the production
 * builder knows how to rewrite, and setting that mode also suppresses the
 * document shell — so reusing it on the SSG path produces pages that reference
 * a 404 and lose their `<html>` wrapper. A post-pass needs neither.
 *
 * Content-addressed, so identical blobs across pages collapse to one file: the
 * runtime is byte-identical everywhere and becomes a single asset, while
 * per-page CSS dedupes only where pages genuinely share a stylesheet.
 *
 * The rewrite itself is `externalizeHtml`, which touches no filesystem. SSR has
 * the same problem in a worse form — a static build inlines the runtime once
 * per page, a server inlines it once per *request* — and it cannot use a
 * post-pass over a directory because there are no files. Sharing the pure
 * function means the two paths cannot drift into rewriting HTML differently.
 *
 * @module build-externalize
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { analyzeBuiltSiteFeatures } from './build-features'
import { deferScripts } from './build-defer-scripts'
import { minifyCssText } from './dev-server/ts-css'
import { isLegacyEs2019Target, type BrowserJsTarget } from './legacy-js-target'
import {
  generateSignalsRuntime,
  generateSignalsRuntimeExtension,
  hasRuntimeExtensionFeatures,
  withoutOptionalRuntimeExtensions,
  type SignalsRuntimeExtensionKind,
} from './signals'
import { getRouterScript } from 'stx-router'

/** Where externalized assets are written, relative to the output directory. */
export const EXTERNALIZED_ASSET_DIR = '_stx'

export interface ExternalizeResult {
  /** HTML files rewritten. */
  pages: number
  /** Distinct asset files written. */
  assets: number
  /** Bytes removed from HTML (before any compression). */
  bytesInlined: number
}

/** Short, stable content hash — same scheme the serve path uses for CSS. */
function contentHash(source: string): string {
  return Bun.hash(source).toString(16).slice(0, 8)
}

function listHtmlFiles(dir: string): string[] {
  const found: string[] = []
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory())
        walk(full)
      else if (entry.isFile() && full.endsWith('.html'))
        found.push(full)
    }
  }
  if (fs.existsSync(dir))
    walk(dir)
  return found
}

/** A blob lifted out of the HTML, ready to be written or served. */
export interface ExternalizedAsset {
  /** Content-addressed filename, e.g. `runtime.1a2b3c4d.js`. */
  filename: string
  contents: string
  /** MIME type, so a server can respond without re-deriving it from the name. */
  contentType: string
}

export interface ExternalizeHtmlResult {
  html: string
  /** Distinct assets this page referenced. Deduped within the page. */
  assets: ExternalizedAsset[]
  /** Bytes removed from the HTML, before any compression. */
  bytesInlined: number
}

interface BlobKind {
  /** Matches the whole tag, capturing attributes then body. */
  pattern: RegExp
  prefix: string
  extension: string
  contentType: string
  replace: (href: string, integrityAttributes: string) => string
}

const BLOB_KINDS: BlobKind[] = [
  {
    // Matching the opening tag by attribute and taking everything to the first
    // closing tag is safe because script bodies are emitted with their own
    // closing tag escaped (script-emit.ts asserts it).
    pattern: /<script\b([^>]*\bdata-stx-runtime\b[^>]*)>([\s\S]*?)<\/script>/gi,
    prefix: 'runtime',
    extension: 'js',
    contentType: 'text/javascript; charset=utf-8',
    replace: (href, integrityAttributes) => `<script data-stx-runtime src="${href}"${integrityAttributes}></script>`,
  },
  {
    // The router ships on EVERY page — including pages with no client script at
    // all, where it is the only large blob present.
    pattern: /<script\b([^>]*\bdata-stx-router\b[^>]*)>([\s\S]*?)<\/script>/gi,
    prefix: 'router',
    extension: 'js',
    contentType: 'text/javascript; charset=utf-8',
    replace: (href, integrityAttributes) => `<script data-stx-router src="${href}"${integrityAttributes}></script>`,
  },
  {
    pattern: /<style\b([^>]*\bdata-css=(?:"generated"|'generated')[^>]*)>([\s\S]*?)<\/style>/gi,
    prefix: 'css',
    extension: 'css',
    contentType: 'text/css; charset=utf-8',
    replace: href => `<link data-css="generated" rel="stylesheet" href="${href}">`,
  },
]

/**
 * Lift the shared blobs out of one HTML document.
 *
 * Pure: returns the rewritten HTML and the assets it extracted, and writes
 * nothing. Callers decide whether those assets become files on disk or entries
 * in a server's cache.
 *
 * Safe to run twice — a tag that is already a `src`/`href` reference has no
 * inline body to match, so a second pass extracts nothing and returns the input
 * unchanged.
 */
export interface ExternalizeSharedAssetsOptions {
  deferScripts?: boolean
  /** Enable static usage analysis and feature tree-shaking for production runtime & router (default: true). */
  treeShake?: boolean
  /** Project root used to resolve local external script references. */
  projectRoot?: string
  /** Public assets directory (relative to `projectRoot` or absolute). */
  publicDir?: string
  /** Resolved router config from `stx.config.ts` / build options. */
  routerConfig?: Record<string, any>
  /** Browser JavaScript syntax target (`'esnext'`, `'es2019'`, or `'chrome74'`). */
  target?: BrowserJsTarget
  /** Minify externalized generated CSS assets and deduplicate repeated icon masks (default: true). */
  minifyCss?: boolean
}

export interface RuntimeExtensionTag {
  kind: SignalsRuntimeExtensionKind
  asset: ExternalizedAsset
  tag: string
}

export interface ExternalizeHtmlOptions {
  scriptIntegrity?: boolean
  runtimeOverride?: string
  routerOverride?: string
  /** Optional split runtime extension scripts to inject right after the base runtime tag (#2316). */
  runtimeExtensions?: readonly RuntimeExtensionTag[]
  /** Replace inline runtime even when the override is not shorter (e.g., ES2019 downleveling). */
  forceRuntimeOverride?: boolean
  /** Minify externalized generated CSS assets and deduplicate repeated icon masks. */
  minifyCss?: boolean
}

function isRealProdSignalsRuntime(body: string): boolean {
  return body.includes('__stx_early_mounts')
    && body.includes('_cleanupContainer')
    && !body.includes('window.__stxDevtools.diagnostics')
}

function isRealProdRouterScript(body: string): boolean {
  return body.includes('__stxRouter')
    && body.includes('window.stxRouter=')
    && !body.includes('function reloadForSkew(')
}

export function externalizeHtml(
  html: string,
  basePath: string = `/${EXTERNALIZED_ASSET_DIR}`,
  { scriptIntegrity = false, runtimeOverride, routerOverride, runtimeExtensions, forceRuntimeOverride = false, minifyCss = false }: ExternalizeHtmlOptions = {},
): ExternalizeHtmlResult {
  const assets: ExternalizedAsset[] = []
  const seen = new Set<string>()
  let bytesInlined = 0
  let out = html

  for (const kind of BLOB_KINDS) {
    out = out.replace(kind.pattern, (whole, attrs: string, body: string) => {
      // An already-external tag, or an empty one that is not worth a request.
      if (/(?:^|\s)stx-inline(?:\s|=|$)/i.test(attrs) || /\b(?:src|href)\s*=/.test(attrs) || !body.trim())
        return whole

      let finalBody = body
      if (kind.prefix === 'runtime' && runtimeOverride && isRealProdSignalsRuntime(body) && (forceRuntimeOverride || runtimeOverride.length < body.length))
        finalBody = runtimeOverride
      else if (kind.prefix === 'router' && routerOverride && isRealProdRouterScript(body) && routerOverride.length < body.length)
        finalBody = routerOverride
      else if (kind.prefix === 'css' && minifyCss)
        finalBody = minifyCssText(body)

      const filename = `${kind.prefix}.${contentHash(finalBody)}.${kind.extension}`
      if (!seen.has(filename)) {
        seen.add(filename)
        assets.push({ filename, contents: finalBody, contentType: kind.contentType })
      }
      bytesInlined += body.length
      const integrityAttributes = scriptIntegrity && kind.extension === 'js'
        ? ` data-stx-externalized integrity="sha256-${createHash('sha256').update(finalBody).digest('base64')}"`
        : ''
      let replacement = kind.replace(`${basePath}/${filename}`, integrityAttributes)
      if (kind.prefix === 'runtime' && runtimeExtensions?.length) {
        const extTags: string[] = []
        for (const ext of runtimeExtensions) {
          if (!seen.has(ext.asset.filename)) {
            seen.add(ext.asset.filename)
            assets.push(ext.asset)
          }
          extTags.push(ext.tag)
        }
        replacement += `\n${extTags.join('\n')}`
      }
      return replacement
    })
  }

  return { html: out, assets, bytesInlined }
}

/**
 * Rewrite every HTML file under `outDir`, moving the signals runtime and the
 * generated stylesheet into `_stx/` and linking to them.
 *
 * Safe to run twice: a page whose runtime is already a `src=` reference has no
 * inline body to match, so a second pass is a no-op.
 */
export function externalizeSharedAssets(outDir: string, options: ExternalizeSharedAssetsOptions = {}): ExternalizeResult {
  const result: ExternalizeResult = { pages: 0, assets: 0, bytesInlined: 0 }
  const assetDir = path.join(outDir, EXTERNALIZED_ASSET_DIR)
  const written = new Set<string>()
  const files = listHtmlFiles(outDir)
  if (!files.length) return result

  let runtimeOverride: string | undefined
  let routerOverride: string | undefined
  const extensionSpecs = new Map<SignalsRuntimeExtensionKind, RuntimeExtensionTag>()
  const pageExtensionKinds = new Map<string, SignalsRuntimeExtensionKind[]>()

  if (options.treeShake !== false) {
    let hasProdRuntime = false
    let hasProdRouter = false
    const runtimeFiles: Array<{ file: string, html: string }> = []
    for (const file of files) {
      const html = fs.readFileSync(file, 'utf8')
      let pageHasRuntime = false
      for (const m of html.matchAll(/<script\b[^>]*\bdata-stx-runtime\b[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (m[1] && isRealProdSignalsRuntime(m[1])) {
          hasProdRuntime = true
          pageHasRuntime = true
          break
        }
      }
      if (pageHasRuntime)
        runtimeFiles.push({ file, html })
      if (!hasProdRouter) {
        for (const m of html.matchAll(/<script\b[^>]*\bdata-stx-router\b[^>]*>([\s\S]*?)<\/script>/gi)) {
          if (m[1] && isRealProdRouterScript(m[1])) { hasProdRouter = true; break }
        }
      }
    }

    if (hasProdRuntime || hasProdRouter) {
      const analyzed = analyzeBuiltSiteFeatures({
        outDir,
        projectRoot: options.projectRoot,
        publicDir: options.publicDir,
        routerConfig: options.routerConfig,
      })
      if (hasProdRuntime) {
        const candidateKinds: SignalsRuntimeExtensionKind[] = []
        if (analyzed.confident) {
          if (hasRuntimeExtensionFeatures(analyzed.signals, 'data'))
            candidateKinds.push('data')
          if (hasRuntimeExtensionFeatures(analyzed.signals, 'overlays'))
            candidateKinds.push('overlays')
        }

        const splitKinds: SignalsRuntimeExtensionKind[] = []
        if (candidateKinds.length > 0 && runtimeFiles.length > 0) {
          const neededByFile = new Map<string, Set<SignalsRuntimeExtensionKind>>()
          const countByKind = new Map<SignalsRuntimeExtensionKind, number>()
          for (const { file, html } of runtimeFiles) {
            const pageAnalysis = analyzeBuiltSiteFeatures({
              outDir,
              scanOutDir: false,
              htmlContents: [html],
              projectRoot: options.projectRoot,
              publicDir: options.publicDir,
              routerConfig: options.routerConfig,
            })
            const needed = new Set<SignalsRuntimeExtensionKind>()
            for (const kind of candidateKinds) {
              if (!pageAnalysis.confident || hasRuntimeExtensionFeatures(pageAnalysis.signals, kind)) {
                needed.add(kind)
                countByKind.set(kind, (countByKind.get(kind) ?? 0) + 1)
              }
            }
            neededByFile.set(file, needed)
          }

          // Split an optional extension out of the base runtime whenever at
          // least one runtime-bearing page does not need it on initial load
          // (for example, a workspace landing page whose overlays or queries
          // live in a deferred fragment or another SPA route, #2316).
          for (const kind of candidateKinds) {
            if ((countByKind.get(kind) ?? 0) < runtimeFiles.length)
              splitKinds.push(kind)
          }

          if (splitKinds.length > 0) {
            for (const kind of splitKinds) {
              const extCode = generateSignalsRuntimeExtension(kind, { features: analyzed.signals, target: options.target })
              if (!extCode) continue
              const filename = `runtime-${kind}.${contentHash(extCode)}.js`
              const integrityAttrs = options.deferScripts
                ? ` data-stx-externalized integrity="sha256-${createHash('sha256').update(extCode).digest('base64')}"`
                : ''
              extensionSpecs.set(kind, {
                kind,
                asset: { filename, contents: extCode, contentType: 'text/javascript; charset=utf-8' },
                tag: `<script data-stx-runtime-ext="${kind}" src="/${EXTERNALIZED_ASSET_DIR}/${filename}"${integrityAttrs}></script>`,
              })
            }
            for (const [file, needed] of neededByFile) {
              const active = splitKinds.filter(kind => needed.has(kind) && extensionSpecs.has(kind))
              if (active.length > 0)
                pageExtensionKinds.set(file, active)
            }
          }
        }

        const baseSignals = splitKinds.length > 0
          ? withoutOptionalRuntimeExtensions(analyzed.signals, splitKinds)
          : analyzed.signals
        runtimeOverride = generateSignalsRuntime({ features: baseSignals, target: options.target })
      }
      if (hasProdRouter)
        routerOverride = getRouterScript({ features: analyzed.router })
    }
  }

  for (const file of files) {
    const original = fs.readFileSync(file, 'utf8')
    const pageExts = (pageExtensionKinds.get(file) ?? [])
      .map(kind => extensionSpecs.get(kind))
      .filter((spec): spec is RuntimeExtensionTag => spec !== undefined)
    const shared = externalizeHtml(original, undefined, {
      scriptIntegrity: options.deferScripts,
      runtimeOverride,
      routerOverride,
      runtimeExtensions: pageExts.length > 0 ? pageExts : undefined,
      forceRuntimeOverride: isLegacyEs2019Target(options.target),
      minifyCss: options.minifyCss !== false,
    })
    const deferred = options.deferScripts ? deferScripts(shared.html) : undefined
    const html = deferred?.html ?? shared.html

    if (html === original)
      continue

    for (const asset of [...shared.assets, ...(deferred?.assets ?? [])]) {
      // Content-addressed, so the same blob on a second page is the same file
      // and writing it again would be pure work.
      if (written.has(asset.filename))
        continue
      written.add(asset.filename)
      fs.mkdirSync(assetDir, { recursive: true })
      fs.writeFileSync(path.join(assetDir, asset.filename), asset.contents)
      result.assets++
    }

    fs.writeFileSync(file, html)
    result.bytesInlined += shared.bytesInlined + (deferred?.bytesInlined ?? 0)
    result.pages++
  }

  // Attach any split runtime extension tags needed by deferred static
  // fragments so `hydrateSubtree` loads them before hydrating fragment scopes
  // and `finalizeStaticCsp` includes their SRI hashes (#2316).
  if (extensionSpecs.size > 0) {
    const fragmentsDir = path.join(outDir, '_stx-fragments')
    if (fs.existsSync(fragmentsDir)) {
      for (const entry of fs.readdirSync(fragmentsDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        const fragmentFile = path.join(fragmentsDir, entry.name)
        let parsed: { html?: unknown }
        try { parsed = JSON.parse(fs.readFileSync(fragmentFile, 'utf8')) }
        catch { continue }
        if (typeof parsed?.html !== 'string' || !parsed.html.trim()) continue
        const fragAnalysis = analyzeBuiltSiteFeatures({
          outDir,
          scanOutDir: false,
          htmlContents: [parsed.html],
          projectRoot: options.projectRoot,
          publicDir: options.publicDir,
          routerConfig: options.routerConfig,
        })
        const tags: string[] = []
        for (const [kind, spec] of extensionSpecs) {
          if (parsed.html.includes(`data-stx-runtime-ext="${kind}"`)) continue
          if (!fragAnalysis.confident || hasRuntimeExtensionFeatures(fragAnalysis.signals, kind)) {
            tags.push(spec.tag)
            if (!written.has(spec.asset.filename)) {
              written.add(spec.asset.filename)
              fs.mkdirSync(assetDir, { recursive: true })
              fs.writeFileSync(path.join(assetDir, spec.asset.filename), spec.asset.contents)
              result.assets++
            }
          }
        }
        if (tags.length > 0) {
          parsed.html = `${tags.join('\n')}\n${parsed.html}`
          fs.writeFileSync(fragmentFile, JSON.stringify(parsed))
        }
      }
    }
  }

  return result
}
