import { requiresAsyncBody } from './module-syntax'
import { orderPageModules, usesImportMeta } from './page-module-order'
/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Core Template Processing Pipeline
 *
 * Orchestrates the full directive processing pipeline for STX templates.
 * Delegates to specialized modules for signals, components, runtime injection, etc.
 *
 * @module process
 */

import { bodyCloseIndex, headCloseIndex, insertBeforeHeadClose } from './document-tags'
import type { StxOptions } from './types'
import fs from 'node:fs'
import path from 'node:path'

// Directive processors
import type { HtmlEdit } from './dev-server/ts-css'
import { getCachedGeneratedCss, injectCss, injectCssWithPrecomputed, planCssAndDocumentStylesEdits } from './dev-server/ts-css'
import { namedCssGroup } from './build-css-bundles'
import { dedupeAndHoistDocumentStyles, findDuplicateBodyStyleRanges, placeHeadVendorStylesLast } from './document-styles'
import { findBodyOpenTag, replaceBodyOpenTag } from './find-body-tag'
import { findFirstScriptTag } from './first-script-tag'
import { matchHtmlComment, matchStyleElement, maskAtElementPosition, restoreStashedScripts, scanHtmlScriptElements, stashScriptElements, withHtmlMaskMemos } from './html-masking'
import { processA11yDirectives } from './a11y'
import { generateLifecycleRuntime } from './composables'
import { processTemplateBindings } from './reactive-bindings'
import { analyticsRequested, injectAnalytics } from './analytics'
import { injectHeatmap } from './heatmap'
import { processAnimationDirectives } from './animation'
import { generateRuntimeScript, processEventDirectives } from './events'
import { clientPayloadTag, prependDocumentData } from './client-payload'
import { extractBridgeData, processClientScript } from './client-script'
import { extractPageMetaFromSource, pageMetaLayout } from './page-meta'
import { processStatusDirective } from './page-response'
import { processReactiveDirectives } from './reactive'
import { processMarkdownFileDirectives } from './assets'
import { processAuthDirectives, processConditionals, processEnvDirective, processIssetEmptyDirectives } from './conditionals'
import { addNonceToInlineContent, injectCspMetaTag, processCspDirectives } from './csp'
import { processCsrfDirectives } from './csrf'
import { processCustomDirectives } from './custom-directives'
import { pageOwnsColorMode, processAppearanceBootstrapDirective } from './appearance-bootstrap'
import { devHelpers, errorLogger, errorRecovery, safeExecuteAsync, StxRuntimeError, StxValidationError } from './error-handling'
// Use static import for head module so we share the same currentHead instance
// with variable-extractor.ts. Dynamic await import() can resolve to a separate
// module instance in some Bun configurations.
import { getHead as getHeadStatic, processHeadDirective, processMetaDirective, processTitleDirective, renderHead, resetHead } from './head'
import { processExpressions, processExpressionsChunked, usesSignalsInScript } from './expressions'
import { processBasicFormDirectives, processErrorDirective, processFormInputDirectives } from './forms'
import { processTranslateDirective } from './i18n'
import { processIncludes, processStackPushDirectives, processStackReplacements } from './includes'
import { processJsDirectives, processTsDirectives } from './js-ts'
import { processLoopsAsync, reportDeferredLoopWarnings } from './loops'
import { processMarkdownDirectives } from './markdown'
import { processMethodDirectives } from './method-spoofing'
import { runPostProcessingMiddleware, runPreProcessingMiddleware } from './middleware'
import { performanceMonitor, shouldYieldDuringRendering, yieldDuringRendering } from './performance-utils'
import { processRouteDirectives } from './routes'
import { injectSeoTags, processMetaDirectives, processSeoDirective, processStructuredData } from './seo'
import { fileExists, resolveTemplatePath, scopeSequenceKey } from './utils'
import { hasRegisteredComposers, runComposers } from './view-composers'
import { processServerBindings } from './server-bindings'
import { normalizeVueSetupScripts, processVueTemplate } from './vue-template'
import { processDynamicComponents } from './dynamic-components'
import { processScopedStyles } from './style-scoping'
import { injectColorModeBootScript, normalizeCriticalHeadOrder } from './color-mode-boot'
import { BUILD_ID_META, buildIdFragment, getBuildId } from './build-id'
import { generateOfflineRegisterScript } from './offline/app-service-worker'
import type { OfflineAppConfig } from './offline/app-service-worker'
import type { HeadInjections, ResolvedHeadInjections } from './head-injection'
import { applyHeadInjections, createHeadInjections, resolveHeadInjections } from './head-injection'
import { serverDataScope, serverDataTag } from './server-data'
import { prepareRuntimeConfig } from './runtime-config-loader'
import { injectRuntimeConfig } from './runtime-config-server'
import { APP_HEAD_KEYS, normalizeHeadKeys } from './head-keys'
import { applyHtmlAttrs, CLOAK_STYLE, cloakStyleFragment, ensureDocumentShell, hasDocumentShell, injectConfigHeadTags, mergeHtmlAttrs, metaDedupKey, placeDocumentPreambleInHead, startsDocument } from './document-shell'

// Extracted modules
import { hasSignalsSyntax, convertSignalDirectivesToAttributes, convertSignalLoopsToAttributes, convertServerLoopAttributesToDirectives, preEvalLiteralReactiveIfs, processSignals, scanScriptTags } from './signal-processing'
import { processComponents } from './component-renderer'
import { withComponentResolutionMemos } from './component-resolution'
import { processInlineAssets } from './inline-assets'
import { addCloakDirectives, addCloakToConditionalDirectives, addCloakToUnresolvedExpressions, processJsonDirective, processMemoDirective, processOnceDirective, processRefAttributes } from './misc-directives'
import { scriptAttributes } from './script-attributes'
import { validateClientScript } from './script-validation'
import { safeEvaluate } from './safe-evaluator'
import { isProduction, isTest, minifiesClientCode } from './env'
import { warnUnbalancedTags } from './template-tag-balance'
import { deriveLayoutGroup } from 'stx-router/layout-metadata'
import { initializeComponentClientFactories, injectComponentClientFactories } from './component-client-factories'
import { SHARED_CLIENT_SCRIPTS_CONTEXT_KEY, type SharedClientScripts, sharedClientScripts } from './shared-client-scripts'
import { lazyModuleIdsIn, registeredModuleIdsIn, staticModuleIdsIn, withoutLazyReads } from './client-module-registry'
import { getLoadedModule, importOnce } from './lazy-module'
import { type CompiledPureTemplate, getCompiledPureTemplate, renderCompiledPureTemplate } from './pure-template-compiler'
import { staticFragmentRanges } from './static-fragments'

// Re-export public API from extracted modules (preserves backwards compatibility)
export { injectRouterScript } from './runtime-injection'
import { applyRuntimeEdits, buildSignalsRuntimeTag, computeRuntimeInsertionParts, hasInjectedSignalsRuntime, injectSignalsRuntime, injectTooltipRuntime, outputNeedsSignalsRuntime, pageShipsSignalsRuntime, type RuntimeDocumentEdit } from './runtime-injection'
import { absolutizeTemplateImports } from './import-rebase'
export { processJsonDirective, processOnceDirective } from './misc-directives'
export { validateClientScript } from './script-validation'

/**
 * Marker substituted for `@parent` inside an extracted section so the
 * parent layout's content can be spliced in later. Hand-rolled instead
 * of a Symbol because we operate on raw template strings.
 *
 * Defined once because three call sites have to agree on the exact
 * literal — a typo in any of them silently breaks @parent merging in
 * nested layouts (no error thrown, just missing parent content).
 */
const PARENT_PLACEHOLDER = '<!--PARENT_CONTENT_PLACEHOLDER-->'

/**
 * Mark `@parent` in a section of an intermediate layout so the parent layout
 * splices its section content there, while leaving escaped `@@parent`,
 * longer words (`a@parents.com`), and comments untouched (#2103).
 */
function markLayoutParent(content: string): string {
  const visible = maskAtElementPosition(
    content.replace(/\{\{--[\s\S]*?--\}\}/g, comment => ' '.repeat(comment.length)),
    matchHtmlComment,
    comment => ' '.repeat(comment.length),
  ).output
  const at = visible.search(/(?<![\w@])@parent(?!\w)/)
  return at === -1 ? content : content.slice(0, at) + PARENT_PLACEHOLDER + content.slice(at + '@parent'.length)
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Find the end of a `<script>` body that started at `from` (i.e. just
 * after the opening tag's `>`). Returns the byte index of the matching
 * `</script>` or -1 if none exists.
 *
 * Walks the body as JavaScript so `</script>` occurrences inside
 * strings, template literals, regex literals, or comments don't
 * terminate the scan. This matters most for server scripts: the body
 * is real JS and may contain the literal text "</script>" — naive
 * matching closes the tag early and leaks the tail to the client.
 *
 * Not a full JS parser. We track:
 *   - single/double quoted strings  ('...' / "...")
 *   - template literals             (`...`, including nested ${...} blocks)
 *   - line comments                 (// to end of line)
 *   - block comments                (/* ... *\/)
 *   - regex literals                (/.../flags) — distinguished from division
 *     by looking at the previous non-whitespace token, since `/` after a
 *     value (identifier, ), ], digit, ...) is division and after most
 *     punctuation (`=`, `(`, `,`, `;`, `!`, `?`, `:`, etc.) is a regex.
 *
 * Edge cases we accept being slightly wrong about (regex-vs-division
 * heuristic isn't perfect) all bias toward *finding* the close tag too
 * eagerly, which is the safer failure mode — a missing close is loud
 * (output looks broken in dev) while a leaked tail is silent.
 */
function isScriptBodySpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11
}

function isScriptBodyNonRegexPrev(code: number): boolean {
  return code === 41 // )
    || code === 93 // ]
    || code === 46 // .
    || code === 36 // $
    || code === 95 // _
    || (code >= 48 && code <= 57) // 0-9
    || (code >= 65 && code <= 90) // A-Z
    || (code >= 97 && code <= 122) // a-z
}

function findScriptBodyEnd(src: string, from: number): number {
  const len = src.length
  let i = from
  // Track whether the next `/` should be parsed as a regex literal vs
  // division. Start as "expects expression" because a script body can
  // begin with `/regex/`.
  let allowRegex = true
  // Stack tracks whether we're inside a template-literal `${...}` block;
  // top of stack holds the current "outer template literal" flag so we
  // know to switch back to template-literal mode after the closing `}`.
  const tmplStack: boolean[] = []

  const isCloseHere = (pos: number) =>
    pos + 9 <= len
    && src.charCodeAt(pos + 1) === 47 // /
    && (src.charCodeAt(pos + 2) | 32) === 115 // s
    && (src.charCodeAt(pos + 3) | 32) === 99 // c
    && (src.charCodeAt(pos + 4) | 32) === 114 // r
    && (src.charCodeAt(pos + 5) | 32) === 105 // i
    && (src.charCodeAt(pos + 6) | 32) === 112 // p
    && (src.charCodeAt(pos + 7) | 32) === 116 // t
    && (src.charCodeAt(pos + 8) === 62 || isScriptBodySpace(src.charCodeAt(pos + 8)))

  while (i < len) {
    const code = src.charCodeAt(i)

    // Closing tag check — only valid in code context (not inside a
    // string/comment/regex). Reaching this point means we are.
    if (code === 60 && isCloseHere(i)) return i

    if (code === 47) { // '/'
      const next = i + 1 < len ? src.charCodeAt(i + 1) : 0
      // Line comment: // ...\n
      if (next === 47) {
        i = src.indexOf('\n', i + 2)
        if (i === -1) return -1
        i += 1
        allowRegex = true
        continue
      }

      // Block comment: /* ... */
      if (next === 42) {
        const end = src.indexOf('*/', i + 2)
        if (end === -1) return -1
        i = end + 2
        allowRegex = true
        continue
      }

      // Regex literal: /.../flags — but only if the previous token
      // suggests an expression context.
      if (allowRegex) {
        let j = i + 1
        let inClass = false
        while (j < len) {
          const cc = src.charCodeAt(j)
          if (cc === 92) { j += 2; continue }
          if (cc === 91) inClass = true
          else if (cc === 93) inClass = false
          else if (cc === 47 && !inClass) { j++; break }
          else if (cc === 10) { j = -1; break }
          j++
        }
        if (j === -1) {
          // Wasn't actually a regex — fall through and treat as division.
          i++
          allowRegex = false
          continue
        }
        // Skip flags
        while (j < len) {
          const fc = src.charCodeAt(j)
          if (fc < 97 || fc > 122) break
          j++
        }
        i = j
        allowRegex = false
        continue
      }

      allowRegex = true
      i++
      continue
    }

    // String literal: '...' or "..."
    if (code === 39 || code === 34) {
      i++
      while (i < len) {
        const sc = src.charCodeAt(i)
        if (sc === 92) { i += 2; continue }
        if (sc === code) { i++; break }
        if (sc === 10) break // unterminated — treat as ended for safety
        i++
      }
      allowRegex = false
      continue
    }

    // Template literal
    if (code === 96) {
      i++
      while (i < len) {
        const tc = src.charCodeAt(i)
        if (tc === 92) { i += 2; continue }
        if (tc === 96) { i++; break }
        if (tc === 36 && i + 1 < len && src.charCodeAt(i + 1) === 123) {
          // Enter ${...} expression — recurse via stack
          tmplStack.push(true)
          i += 2
          allowRegex = true
          break
        }
        i++
      }
      if (tmplStack.length === 0) allowRegex = false
      continue
    }

    // Closing brace might exit a template `${...}` — check stack
    if (code === 125 && tmplStack.length > 0) {
      tmplStack.pop()
      i++
      // Back to template-literal mode: scan to end of this template
      while (i < len) {
        const tc = src.charCodeAt(i)
        if (tc === 92) { i += 2; continue }
        if (tc === 96) { i++; allowRegex = false; break }
        if (tc === 36 && i + 1 < len && src.charCodeAt(i + 1) === 123) {
          tmplStack.push(true)
          i += 2
          allowRegex = true
          break
        }
        i++
      }
      continue
    }

    // Update allowRegex based on this char (rough heuristic — see docstring).
    if (isScriptBodySpace(code)) {
      // whitespace doesn't change context
    }
    else if (isScriptBodyNonRegexPrev(code)) {
      // identifier-like / closing bracket / number-ish → division comes next
      allowRegex = false
    }
    else {
      // most other punctuation → regex comes next
      allowRegex = true
    }
    i++
  }

  return -1
}

interface ScriptBlock {
  start: number
  end: number
}

const scriptBlockAttrRegexCache = new Map<string, RegExp>()

function findScriptBlockByAttribute(html: string, attribute: string): ScriptBlock | null {
  if (!html.includes('<script') && !html.includes('<SCRIPT'))
    return null
  let pattern = scriptBlockAttrRegexCache.get(attribute)
  if (!pattern) {
    const escapedAttribute = attribute.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    pattern = new RegExp(
      `<script\\b(?=[^>]*\\b${escapedAttribute}(?:\\s|=|/?>))[^>]*>`,
      'i',
    )
    scriptBlockAttrRegexCache.set(attribute, pattern)
  }
  const openingTag = pattern.exec(html)

  if (!openingTag)
    return null

  const bodyStart = openingTag.index + openingTag[0].length
  const closeStart = html.indexOf('</script>', bodyStart)
  if (closeStart === -1)
    return null

  const closeEnd = html.indexOf('>', closeStart)
  if (closeEnd === -1)
    return null

  return {
    start: openingTag.index,
    end: closeEnd + 1,
  }
}

/**
 * Layout resolution can move a generated setup script into the document head
 * after processSignals has already chosen the runtime insertion point. Keep the
 * runtime's original contract explicit: it must execute before every other
 * script, including setup, store, and composable bundles.
 */
/**
 * The page-level module registry tag for whatever `sources` read, or null
 * (stacksjs/stx#1957). Tagged data-stx-scoped so SPA navigation carries it
 * into the next page along with the component scripts that depend on it.
 */
/**
 * A page-wide bundle (the stores, the composables) as a content-addressed
 * file rather than inline text, in serve mode. Inlined, they were ~230KB of
 * every document and every fragment: parsed and compiled again on each page
 * the phone opened, and kept again in each page the offline worker and the
 * router cached. As a file it is fetched once, kept immutably and compiled
 * from the browser's code cache. Small bundles stay inline, where a request
 * would cost more than the bytes; a static build has no server to answer the
 * URL and keeps them inline too.
 */
const EXTERNAL_BUNDLE_MIN_BYTES = 4096
async function externalBundleTag(attrs: string, code: string, options: StxOptions): Promise<string | null> {
  if (usesImportMeta(code) || requiresAsyncBody(code) || options.buildMode !== 'serve' || code.length < EXTERNAL_BUNDLE_MIN_BYTES)
    return null
  const { registerServeModuleBundle } = await import('./caching')
  return `<script ${attrs} src="${registerServeModuleBundle(code)}"></script>`
}

export async function buildModulesTag(
  sources: Array<string | null>,
  options: StxOptions,
  dependencies?: Set<string>,
  /** Receives the registry's code and the files it was built from (`collectInputs`). */
  built?: { code?: string, inputs?: string[], css?: string[] },
  externalizeDynamicImports = false,
): Promise<string | null> {
  try {
    const { registeredModuleIdsIn, registeredModuleNamesIn, buildModuleRegistryScript } = await importOnce(
      'stx/client-module-registry',
      () => import('./client-module-registry'),
    )
    // The registry is inlined into this page, so what it was built from is
    // this page's dependency too. The page's own script bundle leaves these
    // modules external and records none of them, so without this a page that
    // imports a package recorded no dependency on it, and upgrading the
    // package left the build cache serving the page with the old copy inlined.
    const inputs: string[] = []
    const css: string[] = []
    const code = await buildModuleRegistryScript(registeredModuleIdsIn(...sources), {
      minify: minifiesClientCode(options.buildMode, options.minifyClient),
      names: options.treeShakeModules ? registeredModuleNamesIn(...sources) : undefined,
      collectInputs: inputs,
      collectCss: css,
      externalizeDynamicImports,
    })
    for (const input of inputs)
      dependencies?.add(input)
    if (built) {
      built.inputs = inputs
      built.code = code ?? undefined
      built.css = css
    }
    if (!code)
      return null
    const scriptTag = await registryTag(code, options)
    if (css.length === 0)
      return scriptTag
    const { renderBundledCssTags } = await importOnce('stx/client-script', () => import('./client-script'))
    return `${renderBundledCssTags(css, 'module-registry')}${scriptTag}`
  }
  catch {
    return null
  }
}

async function registryTag(code: string, options: StxOptions): Promise<string> {
  // Serve mode links the bundle as a content-addressed file the Bun serve
  // adapter answers immutably (see registerServeModuleBundle), so it is
  // downloaded once rather than with every page and SPA fragment. A static
  // build has no server to answer that URL and keeps it inline.
  if (options.buildMode === 'serve' && !usesImportMeta(code) && !requiresAsyncBody(code)) {
    const { registerServeModuleBundle } = await import('./caching')
    return `<script data-stx-scoped data-stx-run="always" data-stx-modules src="${registerServeModuleBundle(code)}"></script>`
  }
  // A module's own string literal can contain the closing tag; escaped, it
  // means the same thing to JavaScript and nothing to the HTML parser.
  return `<script data-stx-scoped data-stx-run="always" data-stx-modules>${code.replace(/<\/script/gi, '<\\/script')}</script>`
}

/**
 * The registry of the modules only deferred fragments read (#2296), or null
 * to keep every module in the page's registry. Left there when a deferred
 * module shares a source file with the page's registry, since two bundles
 * would give that file two instances, and when the bundle needs an async
 * body, which a fragment's inline script cannot have.
 */
async function buildDeferredModules(
  inside: string[],
  eagerIds: string[],
  eagerInputs: string[],
  options: StxOptions,
  externalizeDynamicImports = false,
): Promise<{ deferred: DeferredModules, code: string, inputs: string[] } | null> {
  const eager = new Set(eagerIds)
  const ids = registeredModuleIdsIn(...inside).filter(id => !eager.has(id))
  if (!ids.length)
    return null
  try {
    const { buildModuleRegistryScript, registeredModuleNamesIn } = await importOnce('stx/client-module-registry', () => import('./client-module-registry'))
    const inputs: string[] = []
    const css: string[] = []
    const code = await buildModuleRegistryScript(ids, {
      minify: minifiesClientCode(options.buildMode, options.minifyClient),
      names: options.treeShakeModules ? registeredModuleNamesIn(...inside) : undefined,
      collectInputs: inputs,
      collectCss: css,
      externalizeDynamicImports,
    })
    if (!code || code.startsWith(';console.error(') || requiresAsyncBody(code))
      return null
    const shared = new Set(eagerInputs)
    if (inputs.some(input => shared.has(input)))
      return null
    let tag = (await registryTag(code, options)).replace('data-stx-modules', 'data-stx-modules data-stx-deferred-modules')
    if (css.length > 0) {
      const { renderBundledCssTags } = await importOnce('stx/client-script', () => import('./client-script'))
      tag = `${renderBundledCssTags(css, 'deferred-modules')}${tag}`
    }
    return { deferred: { tag, ids, code }, code, inputs }
  }
  catch {
    return null
  }
}

/** The bundles a page loads after the signals runtime, built (`buildPageBundles`). */
interface PageBundles {
  modulesTag: string | null
  modulesCode: string | null
  storeTag: string | null
  storeCode: string | null
  composableTag: string | null
  composableCode: string | null
  frameworkScript: string | null
  /** The registry of modules only deferred fragments read, for those fragments to carry (#2296). */
  deferredModules: DeferredModules | null
  /** The registry of modules only deferred islands read, loaded when the first of them hydrates. */
  islandModules: IslandModules | null
  /** The registry of modules the page imports only with `import()`, loaded by the first call (#2332). */
  lazyModules: LazyModules | null
}

/** Modules served in a registry of their own, and the tag that tells `__stxImport` where. */
interface LazyModules {
  tag: string
  code: string
  inputs: string[]
  /** Ids it reads from the page's registry, which has to register them. */
  requires: string[]
}

/** The lazy registry, and the modules that stay in the page's registry after all. */
interface LazySplit {
  lazy: LazyModules | null
  inline: string[]
}

/**
 * The registry of the modules a page imports only with `import()` (#2332):
 * served as its own file, which the loader the tag defines fetches when a
 * component first asks for one of them, so a map library a component needs
 * once mounted is not in front of first paint.
 *
 * A source file the page's registry already bundles (a translation helper, a
 * shared setting) is read from that registry rather than bundled again, which
 * would give it a second instance; `requires` names what the page's registry
 * has to register for that. This used to give up on the whole split instead,
 * so one shared helper put a whole map library back in front of first paint.
 *
 * A module that still cannot be served apart stays in the page's registry on
 * its own, and the rest are still split: a bundle that has to be inline (an
 * async body, `import.meta`), a failed build, and a source file shared with a
 * registry that loads later (a deferred fragment's or an island's), which
 * cannot be read before that registry has run.
 */
async function buildLazyModules(ids: string[], pageInputs: string[], laterInputs: string[], options: StxOptions): Promise<LazySplit> {
  if (!ids.length || options.buildMode !== 'serve')
    return { lazy: null, inline: [] }
  // Ids are encoded against the working directory (`registryEntry`).
  const root = process.cwd()
  const shared = new Set([...pageInputs, ...laterInputs])
  /**
   * A module another registry already bundles - the page's, through some
   * module's static import of it (a place map's `import('ts-maps')` beside a
   * checkout pin map that imports it statically). Served apart it would be a
   * second instance, or, with the page's files read from the page's registry,
   * a file that reads the very module it is meant to define.
   */
  const bundledElsewhere = (id: string): boolean => {
    try {
      return shared.has(id.startsWith('npm:') ? Bun.resolveSync(id.slice(4), root) : path.resolve(root, id))
    }
    catch {
      return false
    }
  }
  const attempt = async (subset: string[]): Promise<LazyModules | null> => {
    if (subset.some(bundledElsewhere))
      return null
    try {
      const { buildModuleRegistryScript, lazyModuleLoaderScript, staticModuleIdsIn } = await importOnce('stx/client-module-registry', () => import('./client-module-registry'))
      const inputs: string[] = []
      const css: string[] = []
      const code = await buildModuleRegistryScript(subset, {
        minify: minifiesClientCode(options.buildMode, options.minifyClient),
        collectInputs: inputs,
        collectCss: css,
        pageRegistryFiles: new Set(pageInputs),
      })
      if (!code || code.startsWith(';console.error(') || requiresAsyncBody(code) || usesImportMeta(code))
        return null
      // Read from the page's registry, so not here; anything else shared
      // would be a second instance.
      if (inputs.some(input => shared.has(input)))
        return null
      const { registerServeModuleBundle } = await import('./caching')
      const src = registerServeModuleBundle(code)
      const loader = lazyModuleLoaderScript(Object.fromEntries(subset.map(id => [id, src])))
      let tag = `<script data-stx-scoped data-stx-run="always" data-stx-lazy-modules>${loader}</script>`
      if (css.length > 0) {
        // Small next to the code, and a map drawn before its CSS arrives
        // would flash unstyled: loaded with the page.
        const { renderBundledCssTags } = await importOnce('stx/client-script', () => import('./client-script'))
        tag = `${renderBundledCssTags(css, 'lazy-modules')}${tag}`
      }
      return { tag, code, inputs, requires: staticModuleIdsIn(code).filter(id => !subset.includes(id)) }
    }
    catch {
      return null
    }
  }

  const whole = await attempt(ids)
  if (whole || ids.length === 1)
    return { lazy: whole, inline: whole ? [] : ids }
  // Find the modules that cannot be served apart, one at a time, and split
  // the rest together: two of them sharing a library need one instance of it.
  const apart: string[] = []
  for (const id of ids) {
    if (await attempt([id]))
      apart.push(id)
  }
  const together = apart.length ? await attempt(apart) : null
  return together
    ? { lazy: together, inline: ids.filter(id => !apart.includes(id)) }
    : { lazy: null, inline: ids }
}

/** A registry served as its own file, which the islands reading its modules load before they set up. */
interface IslandModules {
  src: string
  ids: string[]
  code: string
}

const islandScriptType = /(?:^|\s)type\s*=\s*(?:"stx\/island"|'stx\/island')/i

/**
 * The page with the setup scripts of its deferred islands (`client="visible"`
 * and the other triggers) left out, and those scripts: what the eager
 * registry is built from, and what only an island reads. An island's setup
 * does not run until its trigger fires, so neither need the modules it alone
 * imports, which can be a whole map library. Only in serve mode, where that
 * registry is a file the island can fetch; a static build keeps it inline.
 */
function splitIslandText(html: string, options: StxOptions): { outside: string, inside: string[] } | null {
  if (options.buildMode !== 'serve' || !html.includes('stx/island') || !html.includes('__stxModules['))
    return null
  const outside: string[] = []
  const inside: string[] = []
  let cursor = 0
  for (const script of scanHtmlScriptElements(html)) {
    if (!islandScriptType.test(script.attrs))
      continue
    const body = html.slice(script.bodyStart, script.bodyEnd)
    if (!body.includes('__stxModules['))
      continue
    outside.push(html.slice(cursor, script.bodyStart))
    inside.push(body)
    cursor = script.bodyEnd
  }
  if (!inside.length)
    return null
  outside.push(html.slice(cursor))
  return { outside: outside.join(''), inside }
}

/**
 * Point each deferred island that reads one of the island-only modules at
 * their registry. The runtime loads it, once however many islands name it,
 * before it runs the island's setup.
 */
function placeIslandModules(html: string, modules: IslandModules): string {
  const wanted = new Set(modules.ids)
  const pieces: string[] = []
  let cursor = 0
  for (const script of scanHtmlScriptElements(html)) {
    if (!islandScriptType.test(script.attrs) || /\bdata-stx-island-modules\s*=/i.test(script.attrs))
      continue
    if (!registeredModuleIdsIn(html.slice(script.bodyStart, script.bodyEnd)).some(id => wanted.has(id)))
      continue
    const openEnd = script.bodyStart - 1
    pieces.push(html.slice(cursor, openEnd), ` data-stx-island-modules="${modules.src}"`)
    cursor = openEnd
  }
  if (!pieces.length)
    return html
  pieces.push(html.slice(cursor))
  return pieces.join('')
}

/** A registry that travels inside the deferred fragments reading its modules (#2296). */
interface DeferredModules {
  tag: string
  ids: string[]
  code: string
}

/**
 * The fragments a render will take out of the page: every marked host in a
 * static build, a named one with a unique key under request serving. Null
 * when nothing is deferred.
 */
function deferredFragmentsOf(html: string, options: StxOptions): Array<{ openEnd: number, closeStart: number }> | null {
  const mode = options.emitStaticFragments ? true : options.serveDeferredFragments ? 'named' : false
  if (!mode || !html.includes('data-stx-defer-fragment'))
    return null
  const ranges = staticFragmentRanges(html)
  const counts = new Map<string, number>()
  for (const { key } of ranges) if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
  const deferred = ranges.filter(range => mode === true || (range.key && counts.get(range.key) === 1))
  return deferred.length ? deferred : null
}

/**
 * The page with its deferred fragments' contents left out, and those
 * contents: what the eager registry is built from, and what only a
 * fragment reads.
 */
function splitDeferredText(html: string, options: StxOptions): { outside: string, inside: string[] } | null {
  const ranges = deferredFragmentsOf(html, options)
  if (!ranges)
    return null
  const outside: string[] = []
  const inside: string[] = []
  let cursor = 0
  for (const { openEnd, closeStart } of ranges) {
    outside.push(html.slice(cursor, openEnd))
    inside.push(html.slice(openEnd, closeStart))
    cursor = closeStart
  }
  outside.push(html.slice(cursor))
  return { outside: outside.join(''), inside }
}

/**
 * Put the deferred registry first in each deferred fragment that reads one of
 * its modules (#2296). The fragment's scoped scripts run in order when it
 * hydrates, so the modules are registered before the first script reading
 * them; the bundle runs once however many fragments carry it, and a module
 * already registered keeps its instance.
 */
function placeDeferredModules(html: string, deferred: DeferredModules, options: StxOptions): string {
  const ranges = deferredFragmentsOf(html, options)
  if (!ranges)
    return html
  const wanted = new Set(deferred.ids)
  let output = html
  for (const { openEnd, closeStart } of [...ranges].reverse()) {
    if (registeredModuleIdsIn(html.slice(openEnd, closeStart)).some(id => wanted.has(id)))
      output = `${output.slice(0, openEnd)}\n${deferred.tag}${output.slice(openEnd)}`
  }
  return output
}

/**
 * The page's own stores, module registry and composables, each sized to what
 * the page reads.
 *
 * They depend on each other: a store's imports join the registry, and the
 * registry's modules and the composables may read stores in turn. So the
 * stores the page's own code reads come first, the registry and composables
 * are built for them, and the stores are read again from what those were
 * built from (their source files: the built registry is minified, where a
 * call through an alias cannot be read). Usually the second reading adds
 * nothing and one build of each is all it costs.
 *
 * Every store ships when the page's code may read any (a name that is not a
 * literal), when the stores cannot run apart, with `STX_PAGE_STORES=all`,
 * and for a native screen, whose compiler picks its own.
 */
async function buildPageBundles(
  result: string,
  options: StxOptions,
  dependencies: Set<string>,
  context: Record<string, any>,
): Promise<PageBundles> {
  const built: PageBundles = { modulesTag: null, modulesCode: null, storeTag: null, storeCode: null, composableTag: null, composableCode: null, frameworkScript: null, deferredModules: null, islandModules: null, lazyModules: null }
  const sharedSetup = context.__stx_shared_page_setup as string | undefined
  // What the page imports only with import() is served apart (#2332, #2334),
  // in serve mode: the registries below are built from the page without those
  // calls, and dynamic import() calls inside local modules are also kept
  // external so they can join the lazy registry. Anything imported statically
  // anywhere on the page stays where it is.
  const canSplitLazy = !context.__stx_native_screen && !context.__stx_lazy_modules_inline && options.buildMode === 'serve'
  const statics = new Set(staticModuleIdsIn(result, sharedSetup))
  // Lazily imported modules that could not be served apart (buildLazyModules).
  const lazyInline = new Set<string>(Array.isArray(context.__stx_lazy_inline_ids) ? context.__stx_lazy_inline_ids : [])
  const lazyIds = new Set(canSplitLazy
    ? lazyModuleIdsIn(result, sharedSetup).filter(id => !statics.has(id) && !lazyInline.has(id))
    : [])
  const scanned = withoutLazyReads(result, lazyIds)
  const scannedSetup = sharedSetup === undefined ? undefined : withoutLazyReads(sharedSetup, lazyIds)
  // A lazily imported module kept with the page has to be registered there
  // under its id, which the page's scripts alone do not ask for when the
  // import() is inside one of its modules: the module that reads it with
  // `__stxImport` is in the registry, and the target is bundled only as some
  // other module's static import, under no id of its own (a place map's
  // `import('ts-maps')` beside a checkout pin map importing it statically).
  const lazyInlineReads = lazyInline.size
    ? [...lazyInline].map(id => `globalThis.__stxModules[${JSON.stringify(id)}]`).join('\n')
    : null
  // What deferred fragments alone read stays out of the page's registry (#2296).
  const split = context.__stx_native_screen ? null : splitDeferredText(scanned, options)
  // So does what deferred islands alone read. An island inside a deferred
  // fragment travels with that fragment and its registry instead.
  const islands = context.__stx_native_screen ? null : splitIslandText(split?.outside ?? scanned, options)
  let deferredCode: string | null = null
  let deferredInputs: string[] = []
  let islandCode: string | null = null
  let islandInputs: string[] = []
  let lazyInputs: string[] = []

  // Framework composables the page actually calls but the runtime does
  // not provide (#1805). Bundled from the real modules rather than
  // hand-ported, demand-driven, and skip-never-clobber so the runtime's
  // own signal-based versions always win. Read off the page alone: its scan
  // strips every stx-owned script block, so that an injected bundle cannot
  // look like page code asking for a composable.
  try {
    const { getFrameworkComposableScript } = await importOnce(
      'stx/framework-composables',
      () => import('./framework-composables'),
    )
    built.frameworkScript = await getFrameworkComposableScript(result, undefined, sharedSetup)
  }
  catch {
    // Framework composables are an enhancement; never fail a render.
  }

  let storeLoader: typeof import('./store-loader') | null = null
  try {
    storeLoader = await importOnce('stx/store-loader', () => import('./store-loader'))
  }
  catch {
    // Store loading is optional
  }
  // Prefer the resolved storesDir from options (set by serve-app.ts to point
  // at the real app directory). Fall back to config lookup.
  const storesDir = (options as any).storesDir as string | undefined
  const everyStore = !!context.__stx_native_screen || (storeLoader?.pageStoresAll() ?? true)

  // What the page's own code reads: stx's runtime and router, when inlined
  // (a static build, a test), are the store registry's code, not a reader.
  // Stripping them is computed lazily so apps without stores never copy the
  // full rendered HTML document (#1945).
  let authoredCache: string | null = null
  const getAuthoredSources = (): string[] => {
    if (authoredCache === null)
      authoredCache = result.replace(/<script\b[^>]*\bdata-stx-(?:runtime|router|hmr)\b[^>]*>[\s\S]*?<\/script>/gi, '')
    return sharedSetup ? [authoredCache, sharedSetup] : [authoredCache]
  }
  let registryInputs: string[] = []
  /** What the page's registry was last built from, to add the ids the lazy registry reads. */
  let eagerSources: Array<string | null> = []
  let composableInputs: string[] = []
  let shipped: string | null = null
  // A store's imports can only add stores; eight rounds is far more than any
  // app's stores reach through each other.
  const minifyClient = minifiesClientCode(options.buildMode, options.minifyClient)
  for (let round = 0; round < 8; round++) {
    // Auto-inject store definitions from storesDir.
    let storeCode: string | null = null
    let storeNames = ''
    let runOnce = false
    try {
      if (storeLoader) {
        const stores = everyStore
          ? await storeLoader.getStoreScript(storesDir, minifyClient).then(code => code ? { code, stores: ['*'], functions: null } : null)
          : await storeLoader.getStoreScriptFor(storesDir, getAuthoredSources, {
              reads: storeLoader.storesReadInFiles([...registryInputs, ...deferredInputs, ...islandInputs, ...lazyInputs, ...composableInputs]),
              runOnce: true,
              minify: minifyClient,
            })
        if (stores) {
          storeCode = stores.code
          storeNames = stores.stores.join(',')
          runOnce = !!stores.functions && !everyStore
        }
      }
    }
    catch {
      // Store loading is optional
    }
    if (shipped !== null && storeNames === shipped)
      break
    shipped = storeNames

    // Run-once stores (a page's own) are carried by an SPA fragment and run
    // beside the stores already defined; every store in one shared scope is
    // the same script on every page, and runs once like any page script.
    const storeAttrs = runOnce ? 'data-stx-scoped data-stx-run="always" data-stx-stores' : 'data-stx-stores'
    // The store code as text, for the scans below: the tag itself can be
    // just a src, which a scan for imports or composables reads as nothing.
    const storeScan = storeCode ? `<script ${storeAttrs}>${storeCode}</script>` : null
    built.storeCode = storeCode
    built.storeTag = storeCode ? ((await externalBundleTag(storeAttrs, storeCode, options)) ?? storeScan) : null

    // The page-level module registry (#1957): every module a component or
    // store imports, bundled and evaluated ONCE for the page, so module
    // state is shared instead of duplicated per component bundle.
    const registry: { code?: string, inputs?: string[] } = {}
    eagerSources = [islands?.outside ?? split?.outside ?? scanned, scannedSetup ?? null, storeScan, lazyInlineReads]
    built.modulesTag = await buildModulesTag(eagerSources, options, dependencies, registry, canSplitLazy)
    built.modulesCode = registry.code ?? null
    registryInputs = registry.inputs ?? []
    built.deferredModules = null
    deferredCode = null
    deferredInputs = []
    built.islandModules = null
    islandCode = null
    islandInputs = []
    // False once the registry holds every module again, islands' included.
    let islandsApart = !!islands
    if (split) {
      const eagerIds = registeredModuleIdsIn(split.outside, scannedSetup, storeScan, lazyInlineReads)
      const deferred = await buildDeferredModules(split.inside, eagerIds, registryInputs, options, canSplitLazy)
      if (deferred) {
        built.deferredModules = deferred.deferred
        deferredCode = deferred.code
        deferredInputs = deferred.inputs
        for (const input of deferred.inputs)
          dependencies.add(input)
      }
      else if (registeredModuleIdsIn(...split.inside).some(id => !eagerIds.includes(id))) {
        // Kept with the page: the registry is built for every module again.
        const whole: { code?: string, inputs?: string[] } = {}
        eagerSources = [scanned, scannedSetup ?? null, storeScan, lazyInlineReads]
        built.modulesTag = await buildModulesTag(eagerSources, options, dependencies, whole, canSplitLazy)
        built.modulesCode = whole.code ?? null
        registryInputs = whole.inputs ?? []
        islandsApart = false
      }
    }
    if (islands && islandsApart) {
      // A module a deferred fragment reads too is left out of that fragment's
      // registry, counted as the islands' page module: it stays in the page.
      const eagerIds = registeredModuleIdsIn(islands.outside, scannedSetup, storeScan, lazyInlineReads)
      const islandIds = registeredModuleIdsIn(...islands.inside).filter(id => !eagerIds.includes(id))
      const fragmentIds = split ? registeredModuleIdsIn(...split.inside) : []
      const apart = islandIds.length && !islandIds.some(id => fragmentIds.includes(id))
        ? await buildDeferredModules(islands.inside, eagerIds, registryInputs, options, canSplitLazy)
        : null
      const src = apart?.deferred.tag.match(/\ssrc="([^"]+)"/)?.[1]
      if (apart && src) {
        built.islandModules = { src, ids: apart.deferred.ids, code: apart.code }
        islandCode = apart.code
        islandInputs = apart.inputs
        for (const input of apart.inputs)
          dependencies.add(input)
      }
      else if (islandIds.length) {
        // Kept with the page: inline-only code, a source file shared with the
        // page's own modules, or a module a fragment reads as well.
        const whole: { code?: string, inputs?: string[] } = {}
        eagerSources = [split?.outside ?? scanned, scannedSetup ?? null, storeScan, lazyInlineReads]
        built.modulesTag = await buildModulesTag(eagerSources, options, dependencies, whole, canSplitLazy)
        built.modulesCode = whole.code ?? null
        registryInputs = whole.inputs ?? []
      }
    }

    built.lazyModules = null
    lazyInputs = []
    if (canSplitLazy) {
      // A store or any eager/deferred/island registry that already registered
      // a module keeps it out of the separate lazy registry so every caller
      // resolves the same single instance.
      const storeReads = new Set(staticModuleIdsIn(storeScan))
      const registeredStatic = new Set([
        ...statics,
        ...storeReads,
        ...(built.deferredModules?.ids ?? []),
        ...(built.islandModules?.ids ?? []),
      ])
      const allLazyIds = new Set([
        ...lazyIds,
        ...lazyModuleIdsIn(built.modulesCode, deferredCode, islandCode),
      ])
      const ids = [...allLazyIds].filter(id => !registeredStatic.has(id) && !lazyInline.has(id)).sort()
      if (ids.length) {
        const lazySplit = await buildLazyModules(ids, registryInputs, [...deferredInputs, ...islandInputs], options)
        const lazy = lazySplit.lazy
        if (!lazy || lazySplit.inline.length) {
          // Kept with the page after all, those alone: every registry is built
          // again with them in the page's, and the rest are split again.
          return buildPageBundles(result, options, dependencies, { ...context, __stx_lazy_inline_ids: [...lazyInline, ...(lazy ? lazySplit.inline : ids)] })
        }
        // The helpers it reads from the page's registry are registered there
        // under their own ids; bundled already, so only the entries are new.
        const eagerIds = new Set(registeredModuleIdsIn(...eagerSources))
        const missing = lazy.requires.filter(id => !eagerIds.has(id))
        if (missing.length) {
          const whole: { code?: string, inputs?: string[] } = {}
          eagerSources = [...eagerSources, missing.map(id => `globalThis.__stxModules[${JSON.stringify(id)}]`).join('\n')]
          built.modulesTag = await buildModulesTag(eagerSources, options, dependencies, whole, canSplitLazy)
          built.modulesCode = whole.code ?? null
          const before = new Set(registryInputs)
          registryInputs = whole.inputs ?? []
          const after = new Set(registryInputs)
          // The lazy registry was built against the files the page's bundles;
          // registering an entry must not have changed which.
          if (after.size !== before.size || [...after].some(input => !before.has(input)))
            return buildPageBundles(result, options, dependencies, { ...context, __stx_lazy_modules_inline: true })
        }
        built.lazyModules = lazy
        lazyInputs = lazy.inputs
        for (const input of lazy.inputs)
          dependencies.add(input)
      }
    }

    // Auto-inject composables from composablesDir (default: composables/,
    // then functions/). Populates window.__composables, which is what
    // `import { useThing } from '@composables'` compiles to — without it
    // that import destructured undefined and every binding using a
    // composable silently did nothing (#1780).
    //
    // Unlike the framework pass, this one wants to see the other bundles: it
    // prunes to what the page can reach, and a composable used only from a
    // store has to survive (#1936). They are handed over as extra scan
    // sources rather than spliced in first, which is the same text to a
    // reachability scan and one document copy cheaper. The registry's code
    // rather than its tag: in serve mode the tag is only a src.
    built.composableTag = null
    built.composableCode = null
    composableInputs = []
    try {
      const { getComposableScript } = await importOnce('stx/composable-loader', () => import('./composable-loader'))
      const resolvedComposablesDir = (options as any).composablesDir as string | undefined
      const pending = [sharedSetup ?? null, built.modulesCode ?? built.modulesTag, deferredCode, islandCode, built.lazyModules?.code ?? null, storeScan, built.frameworkScript].filter((text): text is string => text !== null)
      const composableCode = await getComposableScript(options._layerComposableDirs ?? resolvedComposablesDir, result, pending, composableInputs, minifyClient)
      if (composableCode) {
        built.composableCode = composableCode
        // Scoped and always-run like the module registry, so a fragment
        // navigation carries it and the router runs it: the next page may
        // call a composable this one never loaded.
        built.composableTag = (await externalBundleTag('data-stx-scoped data-stx-run="always" data-stx-composables', composableCode, options))
          ?? `<script data-stx-scoped data-stx-run="always" data-stx-composables>${composableCode.replace(/<\/script/gi, '<\\/script')}</script>`
      }
    }
    catch {
      // Composable loading is optional
    }

    // Every store is every store: nothing more to read.
    if (everyStore || !storeLoader)
      break
  }
  return built
}

/**
 * The scripts that follow the signals runtime, in the order they run: the
 * page's messages (with the `messages` option), the module registry, the
 * stores, the composables, the framework composables.
 *
 * The registry leads the bundles: stores, composables and every component
 * script read from it, so it has to have run before any of them; the
 * messages lead it, since its modules may read a message as they load.
 * Composables ahead of framework composables is the order the separate
 * splices produced (#1945).
 */
async function pageBundleTags(
  result: string,
  options: StxOptions,
  dependencies: Set<string>,
  context: Record<string, any> = {},
): Promise<{ tags: string[], deferredModules: DeferredModules | null, islandModules: IslandModules | null }> {
  const { withModuleSubstitutes, moduleSubstitutionKey } = await import('./client-script-bundler')
  const catalogs = await import('./message-catalogs')
  const messagesOption = (options as { messages?: import('./message-catalogs').PageMessagesOptions }).messages
  const webModulesOption = (options as { webModules?: import('./web-modules').WebModulesOption }).webModules
  let messages: import('./message-catalogs').PageMessages | null = null
  let standIns: Map<string, string> | null = null
  // A build already standing modules in for others (a native screen's) keeps
  // its own: substitutes do not nest.
  const substitutable = moduleSubstitutionKey() === '' && !context.__stx_native_screen
  if (messagesOption && catalogs.pageMessagesEnabled(options as never) && substitutable) {
    try {
      messages = await catalogs.loadPageMessages(process.cwd(), messagesOption)
    }
    catch (error) {
      // Every language then ships, as without the option.
      warnPageMessagesOnce(error)
    }
  }
  if (webModulesOption && Object.keys(webModulesOption).length && substitutable) {
    try {
      standIns = await (await import('./web-modules')).loadWebModules(process.cwd(), webModulesOption)
    }
    catch (error) {
      // Every page then bundles the real modules, as without the option.
      warnWebModulesOnce(error)
    }
  }
  // A message module keeps its stub: the messages script fills that object.
  const substitutes = new Map([...(standIns ?? []), ...(messages?.stubs ?? [])])
  const build = (): Promise<PageBundles> => buildPageBundles(result, options, dependencies, context)
  const built = substitutes.size ? await withModuleSubstitutes(substitutes, build) : await build()

  let messagesTag: string | null = null
  if (messages) {
    const areas = catalogs.messageAreasIn(built.modulesCode, built.storeCode, built.composableCode, built.deferredModules?.code, built.islandModules?.code, built.lazyModules?.code)
    const code = catalogs.pageMessagesScript(messages, catalogs.pageLanguages(result, messages), areas)
    if (code) {
      const attrs = 'data-stx-scoped data-stx-run="always" data-stx-messages'
      messagesTag = (await externalBundleTag(attrs, code, options)) ?? `<script ${attrs}>${code.replace(/<\/script/gi, '<\\/script')}</script>`
    }
  }
  const tags = [messagesTag, built.lazyModules?.tag ?? null, built.modulesTag, built.storeTag, built.composableTag, built.frameworkScript]
    .filter((tag): tag is string => tag !== null)
  return { tags, deferredModules: built.deferredModules, islandModules: built.islandModules }
}

let warnedPageMessages = false
function warnPageMessagesOnce(error: unknown): void {
  if (warnedPageMessages) return
  warnedPageMessages = true
  console.warn(`[stx] messages: ${error instanceof Error ? error.message : String(error)}; pages ship every language`)
}

let warnedWebModules = false
function warnWebModulesOnce(error: unknown): void {
  if (warnedWebModules) return
  warnedWebModules = true
  console.warn(`[stx] ${error instanceof Error ? error.message : String(error)}; pages bundle the real modules`)
}

function injectDeferredSignalsRuntimeWithHeadInjections(
  html: string,
  runtimeTag: string,
  afterRuntime: string,
  head: ResolvedHeadInjections | null,
  extraEdits?: readonly HtmlEdit[],
): string | null {
  if (head !== null) {
    if (/<script\b/i.test(head.afterOpen) || /<script\b/i.test(head.beforeClose))
      return null
    if (head.openAt !== null && head.closeAt !== null && head.openAt > head.closeAt)
      return null
  }

  const rt = computeRuntimeInsertionParts(html, runtimeTag, afterRuntime)
  const edits: { start: number, end: number, order: number, parts: string[] }[] = [
    { start: rt.at, end: rt.at, order: 1, parts: rt.parts },
  ]
  if (head !== null) {
    if (head.openAt !== null)
      edits.push({ start: head.openAt, end: head.openAt, order: 0, parts: [head.afterOpen] })
    if (head.closeAt !== null)
      edits.push({ start: head.closeAt, end: head.closeAt, order: 2, parts: [head.beforeClose] })
  }
  if (extraEdits) {
    for (let i = 0; i < extraEdits.length; i++) {
      const edit = extraEdits[i]!
      edits.push({
        start: edit.start,
        end: edit.end,
        order: 3,
        parts: edit.replacement ? [edit.replacement] : [],
      })
    }
  }

  edits.sort((a, b) => a.start - b.start || a.end - b.end || a.order - b.order)

  for (let i = 1; i < edits.length; i++) {
    if (edits[i]!.start < edits[i - 1]!.end)
      return null
  }

  const chunks: string[] = []
  let cursor = 0
  for (const edit of edits) {
    if (edit.start > cursor)
      chunks.push(html.slice(cursor, edit.start))
    for (let i = 0; i < edit.parts.length; i++)
      chunks.push(edit.parts[i]!)
    cursor = edit.end
  }
  if (cursor < html.length)
    chunks.push(html.slice(cursor))
  return chunks.join('')
}

function placeSignalsRuntimeWithHeadInjections(
  html: string,
  runtime: { start: number, end: number },
  afterRuntime: string,
  head: ResolvedHeadInjections,
): string | null {
  if (/<script\b/i.test(head.afterOpen) || /<script\b/i.test(head.beforeClose))
    return null
  if (head.openAt !== null && head.closeAt !== null && head.openAt > head.closeAt)
    return null
  if (head.openAt !== null && head.openAt > runtime.start && head.openAt <= runtime.end)
    return null
  if (head.closeAt !== null && head.closeAt >= runtime.start && head.closeAt < runtime.end)
    return null

  const firstScript = findFirstScriptTag(html)
  if (firstScript !== -1 && firstScript > runtime.start)
    return null

  const edits: { start: number, end: number, order: number, parts: string[] }[] = []
  if (head.openAt !== null)
    edits.push({ start: head.openAt, end: head.openAt, order: 0, parts: [head.afterOpen] })

  if (firstScript === -1 || firstScript === runtime.start) {
    if (afterRuntime)
      edits.push({ start: runtime.end, end: runtime.end, order: 1, parts: [afterRuntime] })
  }
  else {
    const moveParts = afterRuntime
      ? [html.slice(runtime.start, runtime.end), afterRuntime, '\n']
      : [html.slice(runtime.start, runtime.end), '\n']
    edits.push({ start: firstScript, end: firstScript, order: 1, parts: moveParts })
    edits.push({ start: runtime.start, end: runtime.end, order: 1, parts: [] })
  }

  if (head.closeAt !== null)
    edits.push({ start: head.closeAt, end: head.closeAt, order: 2, parts: [head.beforeClose] })

  edits.sort((a, b) => a.start - b.start || a.end - b.end || a.order - b.order)

  const chunks: string[] = []
  let cursor = 0
  for (const edit of edits) {
    if (edit.start > cursor)
      chunks.push(html.slice(cursor, edit.start))
    for (let i = 0; i < edit.parts.length; i++)
      chunks.push(edit.parts[i])
    cursor = edit.end
  }
  if (cursor < html.length)
    chunks.push(html.slice(cursor))
  return chunks.join('')
}

function placeSignalsRuntimeBeforeScripts(html: string, afterRuntime = ''): string {
  const runtime = findScriptBlockByAttribute(html, 'data-stx-runtime')
  if (!runtime)
    return html

  const firstScript = findFirstScriptTag(html)
  if (firstScript === -1 || firstScript === runtime.start) {
    if (!afterRuntime)
      return html
    return html.slice(0, runtime.end) + afterRuntime + html.slice(runtime.end)
  }

  // When the first script sits BEFORE the runtime, the destination is already
  // known and the document can be reassembled in one pass.
  //
  // The slow path below builds the document-without-the-runtime, scans THAT for
  // the insertion point, and splits it again — three documents' worth of slices
  // to move one tag, 486KB per render on the #1945 fixture where the runtime is
  // itself 170KB. Removing a block that sits AFTER `firstScript` cannot move
  // `firstScript`, so in that direction the rescan can only return the offset we
  // already have.
  //
  // The other direction genuinely needs the rescan and keeps it. Taking the fast
  // path there was an earlier version of this function: removing a runtime that
  // sits EARLIER shifts everything after it, and the arithmetic silently placed
  // the runtime inside a <style> block three tests away from here. The
  // asymmetry is the point — one direction is provable, the other is not.
  if (firstScript < runtime.start) {
    return html.slice(0, firstScript)
      + html.slice(runtime.start, runtime.end)
      + afterRuntime
      + '\n'
      + html.slice(firstScript, runtime.start)
      + html.slice(runtime.end)
  }

  const runtimeTag = html.slice(runtime.start, runtime.end)
  const withoutRuntime = html.slice(0, runtime.start) + html.slice(runtime.end)
  const insertionPoint = findFirstScriptTag(withoutRuntime)

  if (insertionPoint === -1)
    return runtimeTag + afterRuntime + '\n' + withoutRuntime

  return withoutRuntime.slice(0, insertionPoint)
    + runtimeTag
    + afterRuntime
    + '\n'
    + withoutRuntime.slice(insertionPoint)
}

// =============================================================================
// CORE TEMPLATE PROCESSING PIPELINE
// =============================================================================

// Signal processing, runtime injection, component processing, script validation,
// inline assets, and misc directives have been extracted to their own modules.
// See: signal-processing.ts, runtime-injection.ts, component-processing.ts,
//      script-validation.ts, inline-assets.ts, misc-directives.ts


/**
 * Process all template directives with enhanced error handling and performance monitoring
 */
/**
 * Restore an escaped `@{{ … }}` to braces, in the form the surrounding context
 * can actually carry.
 *
 * In TEXT the pair is split by an HTML comment, so the signals runtime cannot
 * match it -- its interpolation scan is per text node, and a plain `{{ … }}`
 * would be re-interpolated and then BLANKED, because the runtime blanks an
 * expression it cannot resolve.
 *
 * Inside a TAG that trick is actively wrong: an HTML comment is not a comment
 * in an attribute value, it is six literal characters, so
 * `title="@{{ name }}"` would have served
 * `title="{<!--stx-literal-->{ name }}"`. Plain braces are both correct and
 * safe there, because the runtime does not interpolate attribute values at all
 * -- measured, and asserted in `escaped-mustache.test.ts`.
 *
 * Context is decided by which delimiter is nearer behind the placeholder: a
 * `<` closer than any `>` means the placeholder sits inside a tag.
 */
function restoreEscapedMustaches(html: string): string {
  const PAIR = /\x00STX_ESC_MUSTACHE_OPEN\x00([\s\S]*?)\x00STX_ESC_MUSTACHE_CLOSE\x00/g
  return html.replace(PAIR, (_match, content: string, offset: number) => {
    const before = html.slice(0, offset)
    const insideTag = before.lastIndexOf('<') > before.lastIndexOf('>')
    return insideTag ? `{{${content}}}` : `{<!--stx-literal-->{${content}}}`
  })
}

const CONDITIONAL_CLOAK_PRECHECK_RE = /(?::|@|x-)(?:if|else-if|else|show|for)(?:=|\s|\/|>|$)/

export function hasAutoLayoutCandidate(filePath: string, options: StxOptions): boolean {
  if (!options.defaultLayout)
    return false
  let searchDir = path.dirname(filePath)
  const rootDir = options.layoutsDir
    ? path.dirname(path.isAbsolute(options.layoutsDir) ? options.layoutsDir : path.resolve(process.cwd(), options.layoutsDir))
    : process.cwd()
  for (let i = 0; i < 20; i++) {
    if (fs.existsSync(path.join(searchDir, '_layout.stx')))
      return true
    const parent = path.dirname(searchDir)
    if (parent === searchDir || parent.length < rootDir.length)
      break
    searchDir = parent
  }
  if (options.layoutsDir) {
    const resolvedLayoutsDir = path.isAbsolute(options.layoutsDir)
      ? options.layoutsDir
      : path.resolve(process.cwd(), options.layoutsDir)
    if (fs.existsSync(path.join(resolvedLayoutsDir, `${options.defaultLayout}.stx`)))
      return true
  }
  return false
}

const PURE_DIRECTIVE_NAMES = new Set(['if', 'elseif', 'else', 'endif', 'foreach', 'endforeach'])

function hasConflictingCustomDirective(options: StxOptions): boolean {
  const dirs = options.customDirectives
  if (!dirs || dirs.length === 0)
    return false
  for (let i = 0; i < dirs.length; i++) {
    if (PURE_DIRECTIVE_NAMES.has(dirs[i].name))
      return true
  }
  return false
}

function canAttemptPureFastPath(
  context: Record<string, any> | undefined,
  filePath: string,
  options: StxOptions,
): boolean {
  if (!context || typeof context !== 'object')
    return false
  if (context.__stxProcessingDepth)
    return false
  if (options.csp?.enabled)
    return false
  if (options.ssr === false && !options.autoShell && (options.buildMode as string) === 'spa')
    return false
  if (options.buildMode === 'compile')
    return false
  if (options.middleware?.length || hasConflictingCustomDirective(options))
    return false
  if (options.runtimeConfig || options.autoShell || options.debug)
    return false
  if (analyticsRequested(options.analytics) || options.heatmap?.enabled)
    return false
  if ((options.pwa?.enabled && options.pwa.autoInject !== false) || options.media?.image?.autoSiblings)
    return false
  if ((options as any).app?.colorMode || (options as { offline?: OfflineAppConfig }).offline?.enabled)
    return false
  if (options._layerGraph?.configDependencies?.length)
    return false
  if (options.animation?.enabled !== false && filePath.includes('test') && filePath.includes('animation'))
    return false
  if (hasRegisteredComposers())
    return false
  if (context.__stx_signals_gate === true || context.__stx_native_screen === true)
    return false
  if (Array.isArray(context.__stx_client_signal_names) && context.__stx_client_signal_names.length > 0)
    return false
  if (Array.isArray(context.__stx_preserved_client_expressions) && context.__stx_preserved_client_expressions.length > 0)
    return false
  if (Array.isArray(context.__stx_client_loop_names) && context.__stx_client_loop_names.length > 0)
    return false
  if (context.__stx_runtime_head || context.__stx_head_preset || context.__stx_layout_stacks || context.__stx_runtime_config)
    return false
  if (Array.isArray(context.__stx_event_bindings) && context.__stx_event_bindings.length > 0)
    return false
  if (context.__sections && Object.keys(context.__sections).length > 0)
    return false
  return true
}

function fallbackToFullDirectives(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  if (!template.includes('<') && !template.includes('@'))
    return renderDirectives(template, context, filePath, options, dependencies)
  return withComponentResolutionMemos(() => withHtmlMaskMemos(
    () => renderDirectives(template, context, filePath, options, dependencies),
  ))
}

function applyPureHeadPostProcessing(
  plan: CompiledPureTemplate,
  rendered: string,
  context: Record<string, any>,
  options: StxOptions,
): string {
  const headInjections = createHeadInjections()
  context.__stx_head_injections = headInjections
  context.__stx_seo_staged = false
  let result = rendered
  if (options.seo?.enabled)
    result = injectSeoTags(result, context, options)
  // Compiled pure templates never contain `<script>` or `<style>` before
  // `<!DOCTYPE>`, and every interpolation is HTML-escaped, so
  // `placeDocumentPreambleInHead` is a guaranteed no-op here.
  if (!context.__stx_template_only) {
    // Pure templates already verified `plan.hasHead` / `plan.hasHeadClose` at
    // compile time, so avoid re-scanning `<head>`/`</head>` twice before
    // `applyHeadInjections` resolves both anchors in a single pass.
    if (plan.hasHeadClose && !result.includes('data-stx-cloak'))
      headInjections.beforeClose.push(`${CLOAK_STYLE}\n`)
    if (!plan.hasBuildIdMeta)
      headInjections.afterOpen.push(`\n  <meta name="${BUILD_ID_META}" content="${getBuildId()}">`)
  }
  result = applyHeadInjections(result, headInjections)
  if (plan.hasMetaCharset)
    return normalizeCriticalHeadOrder(result)
  return result
}

function renderPureFastPath(
  plan: CompiledPureTemplate,
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  if (plan.hasTags && !isProduction() && !isTest() && filePath && filePath.endsWith('.stx'))
    warnUnbalancedTags(template, filePath)

  const needsYield = shouldYieldDuringRendering()
  const needsCss = plan.mayNeedCss && context.__stx_inject_css !== false

  if (!needsYield) {
    let rendered: string | null = null
    let afterHead: string | null = null
    let cachedCss: string | undefined
    const monitorEnabled = performanceMonitor.isEnabled()
    try {
      const start = monitorEnabled ? performance.now() : 0
      const out = renderCompiledPureTemplate(plan, context)
      if (out === null)
        return fallbackToFullDirectives(template, context, filePath, options, dependencies)

      resetHead()
      context.__stx_signals_gate = false
      context.__stxProcessingDepth = 1
      afterHead = plan.hasHead ? applyPureHeadPostProcessing(plan, out, context, options) : out

      if (!needsCss) {
        rendered = afterHead
      }
      else {
        cachedCss = getCachedGeneratedCss(afterHead, undefined, undefined, options._extraCssClasses)
        if (cachedCss === '') {
          // Pure templates never contain scoped or body `<style>` tags, so an
          // empty cached stylesheet requires no document-style pass.
          rendered = afterHead
        }
        else if (cachedCss !== undefined) {
          const deferredStyles = options.emitStaticFragments ? true : options.serveDeferredFragments ? 'named' : false
          const preservesFragmentStyles = deferredStyles && afterHead.includes('data-stx-defer-fragment')
          const group = options._serveCssGroupNames?.size ? namedCssGroup(afterHead) : undefined
          const usesBuildCss = group?.bundled && options._serveCssGroupNames?.has(group.name)
          rendered = injectCssWithPrecomputed(
            afterHead,
            cachedCss,
            options.buildMode === 'serve' && !usesBuildCss,
            !preservesFragmentStyles,
            options.inlineGeneratedCssBytes,
            { deferFragments: deferredStyles },
          )
        }
      }

      if (rendered !== null) {
        if (monitorEnabled)
          performanceMonitor.recordTime('template-processing', performance.now() - start)
        return Promise.resolve(rendered)
      }
    }
    catch {
      return fallbackToFullDirectives(template, context, filePath, options, dependencies)
    }

    // Cold CSS cache miss: finish async CSS generation using the already-rendered head HTML.
    const headHtml = afterHead!
    return performanceMonitor.timeAsync('template-processing', async () => {
      const deferredStyles = options.emitStaticFragments ? true : options.serveDeferredFragments ? 'named' : false
      const preservesFragmentStyles = deferredStyles && headHtml.includes('data-stx-defer-fragment')
      const group = options._serveCssGroupNames?.size ? namedCssGroup(headHtml) : undefined
      const usesBuildCss = group?.bundled && options._serveCssGroupNames?.has(group.name)
      return await injectCss(
        headHtml,
        undefined,
        options.buildMode === 'serve' && !usesBuildCss,
        !preservesFragmentStyles,
        options.inlineGeneratedCssBytes,
        { deferFragments: deferredStyles },
        options._extraCssClasses,
      )
    })
  }

  return (async () => {
    await yieldDuringRendering()

    let rendered: string | null
    try {
      rendered = renderCompiledPureTemplate(plan, context)
    }
    catch {
      return fallbackToFullDirectives(template, context, filePath, options, dependencies)
    }
    if (rendered === null)
      return fallbackToFullDirectives(template, context, filePath, options, dependencies)

    return performanceMonitor.timeAsync('template-processing', async () => {
      resetHead()
      context.__stx_signals_gate = false
      context.__stxProcessingDepth = 1
      let result = plan.hasHead ? applyPureHeadPostProcessing(plan, rendered, context, options) : rendered

      if (needsCss) {
        const deferredStyles = options.emitStaticFragments ? true : options.serveDeferredFragments ? 'named' : false
        const preservesFragmentStyles = deferredStyles && result.includes('data-stx-defer-fragment')
        const group = options._serveCssGroupNames?.size ? namedCssGroup(result) : undefined
        const usesBuildCss = group?.bundled && options._serveCssGroupNames?.has(group.name)
        result = await injectCss(
          result,
          undefined,
          options.buildMode === 'serve' && !usesBuildCss,
          !preservesFragmentStyles,
          options.inlineGeneratedCssBytes,
          { deferFragments: deferredStyles },
          options._extraCssClasses,
        )
      }

      return result
    })
  })()
}

export function processDirectives(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  if (canAttemptPureFastPath(context, filePath, options)) {
    const plan = getCompiledPureTemplate(template)
    if (plan !== null && (plan.startsDoc || !options.defaultLayout || !hasAutoLayoutCandidate(filePath, options))) {
      return renderPureFastPath(plan, template, context, filePath, options, dependencies)
    }
  }
  return fallbackToFullDirectives(template, context, filePath, options, dependencies)
}

async function renderDirectives(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  if (shouldYieldDuringRendering()) await yieldDuringRendering()
  if (options.csp?.enabled && options.csp.useHashes && options.csp.useNonce)
    throw new StxValidationError('CSP useHashes and useNonce are mutually exclusive', filePath)
  // When SSR is explicitly disabled AND we're serving (not building),
  // skip directive processing and return the raw template as an SPA shell.
  // NOTE: ssr: false in stx.config.ts means SSG mode (build at build time),
  // NOT "skip processing." SSG still needs full template processing — the
  // difference is WHEN it runs (build time vs request time), not WHETHER.
  // This guard only applies to the legacy SPA-shell serving mode.
  if (options.ssr === false && !options.autoShell && (options.buildMode as string) === 'spa') {
    return template
  }

  template = normalizeVueSetupScripts(template, filePath)

  // Track if this is the top-level call (not a recursive call from layout/include)
  // Single preservation gate (#1800): decide preserve-vs-interpolate ONCE, on
  // the original template with its scripts still attached, and stamp it so the
  // per-iteration passes in loops.ts — which only ever see a fragment — inherit
  // it through the usual context spread.
  //
  // `=== undefined` so an outer stamp (a component's, set on its PRE-strip
  // source) is never overwritten by a recursive call on the stripped body. That
  // also means the first template stamped against a given context object wins:
  // every caller today passes a per-request or freshly-spread context, so this
  // is safe, but a caller that reused ONE context object across two different
  // templates would silently give the second the first's gate.
  if (context.__stx_signals_gate === undefined)
    context.__stx_signals_gate = usesSignalsInScript(template, filePath)

  const isTopLevel = !context.__stxProcessingDepth
  serverDataScope(context)
  for (const dependency of options._layerGraph?.configDependencies ?? []) dependencies.add(dependency)
  if (isTopLevel && options.runtimeConfig)
    await prepareRuntimeConfig(context, filePath, options.runtimeConfig)
  if (isTopLevel) {
    context.__stx_client_payload_pool = options._nativeHostAttrs || context.__stx_template_only
      ? undefined
      : context.__stx_shared_client_payload_pool ?? new Map<string, string>()
    context.__stx_shared_page_setup = undefined
    context.__stx_authored_page_scripts = undefined
    if (options.externalizePageSetup && options.buildMode === 'serve' && !options.csp?.enabled) {
      // Injected or interpolated script bodies can hold request data. Only
      // exact matches to the original client bodies may enter shared assets.
      const scripts = scanScriptTags(template).filter((script) => {
        const attributes = scriptAttributes(script.attrs)
        return !attributes.has('server') && !attributes.has('src')
      })
      context.__stx_authored_page_scripts = new Set(scripts.map(script => script.body))
    }
    context[SHARED_CLIENT_SCRIPTS_CONTEXT_KEY] = options.externalizePageSetup && options.buildMode === 'serve'
      && !options.csp?.enabled && !options._nativeHostAttrs && !context.__stx_template_only
      ? new Map() as SharedClientScripts
      : undefined
    initializeComponentClientFactories(context)
    // The render's scope-id sequence (#1945), seeded before anything draws
    // from it. Components already shared one through the context, created by
    // the first of them to need it; partials drew from a module counter that
    // outlived the render, so a page with a scoped partial (a layout's nav)
    // never rendered the same bytes twice, and every memo keyed on the page --
    // its stylesheet, its composables, its module registry -- missed on every
    // request. Seeded here so partials and components draw from one sequence
    // and no two ids in a document coincide.
    context.__stx_scope_seq ??= {
      n: 0,
      key: scopeSequenceKey(String(context.__filename ?? filePath)),
    }
    // Open the render's head collection before the pipeline runs, not after it,
    // so passes deeper in the pipeline can contribute a fragment instead of
    // rebuilding the whole document to splice one in (stacksjs/stx#1945).
    // Reset per top-level render: a nested call shares this context and must
    // dedupe against the collection, but a second top-level render through the
    // same context (a layout wrapping a page) gets a fresh chance to
    // contribute, exactly as the old per-document marker checks allowed.
    context.__stx_head_injections = createHeadInjections()
    context.__stx_seo_staged = false
    // Defer inlining the ~199KB signals runtime until top-level head + bundle
    // assembly unless post-processing middleware or CSP nonces need the
    // runtime tag present inside processOtherDirectives (#1945).
    context.__stx_defer_signals_runtime = !options.middleware?.length
      && !(options.csp?.enabled && options.csp.useNonce)
      && !options.skipSignalsRuntime
    context.__stx_pending_signals_runtime = false
  }
  if (!context.__stxProcessingDepth) {
    context.__stxProcessingDepth = 0
  }
  context.__stxProcessingDepth++

  // Use a request-scoped @once store so the global onceStore doesn't leak state
  // across separate processDirectives calls (e.g. between test runs or server requests)
  if (!context.__onceStore) {
    context.__onceStore = new Set<string>()
  }

  // #1769: dev-mode tag-balance heads-up for top-level views/layouts, on the
  // RAW template before any processing auto-closes tags. @include'd partials
  // are checked separately in the include pipeline. On by default in
  // development; opt-in via `debug` elsewhere; off in prod + the test runner.
  // Deduped + best-effort.
  if ((options.debug || (!isProduction() && !isTest())) && filePath && filePath.endsWith('.stx')) {
    warnUnbalancedTags(template, filePath)
  }

  try {
    return await performanceMonitor.timeAsync('template-processing', async () => {
      let result = await processDirectivesInternal(template, context, filePath, options, dependencies)

      if (isTopLevel) {
        // Loop warnings deferred by nested renders that this pipeline did not
        // pass through again, e.g. a partial resolved by a layout. Whatever
        // survived to here is in the page, so it is reported.
        result = reportDeferredLoopWarnings(result)

        // Final pass: transform any remaining ref= attributes to data-stx-ref=
        // Must run at top level after ALL processing (layouts, includes, components)
        // because partials injected via layout resolution may bypass processOtherDirectives
        if (result.includes('ref='))
          result = processRefAttributes(result)
        if (result.includes('<'))
          result = placeDocumentPreambleInHead(result)
      }

      // Auto-generate document shell if explicitly requested via autoShell option.
      // The serve paths (dev-server.ts, serve.ts) set this when serving pages.
      // Tests and programmatic usage don't set it, so output stays unwrapped.
      if (isTopLevel && options.autoShell && options.buildMode !== 'compile') {
        // Plural list keys (`links`) are read as the singular and every
        // unknown key is warned about once, instead of silently ignored.
        const baseHeadConfig = normalizeHeadKeys((options as any).app?.head, { known: APP_HEAD_KEYS, source: 'app.head' })
        // Merge runtime useHead() state into the static config so per-page
        // useHead({ title, meta, link, ... }) calls actually affect the
        // generated <head>. Read from the context-bound copy first (set by
        // variable-extractor's useHead) and fall back to the head module's
        // global state. The context path is reliable across module instances;
        // the module-global path is the historical API.
        const contextHead = (context.__stx_runtime_head as Record<string, any>) || null
        const runtimeHead = contextHead ?? getHeadStatic()

        // Per-page head sources beyond useHead() (#1756):
        //  - @head … @endhead raw HTML, accumulated on the context by the
        //    processHeadDirective pass (page + layout + includes). A <title>
        //    inside it is promoted to the shell title so the shell doesn't
        //    emit a competing default (first <title> wins in browsers).
        //  - @section('title', …) — the idiom users reach for with
        //    body-fragment layouts, where no @yield('title') target exists.
        let pageHeadRaw = ((context.__stx_head_raw as string) || '').trim()
        let pageHeadTitle: string | undefined
        const rawTitleMatch = pageHeadRaw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
        if (rawTitleMatch) {
          pageHeadTitle = rawTitleMatch[1].trim()
          pageHeadRaw = pageHeadRaw.replace(rawTitleMatch[0], '').trim()
        }
        const storedSectionTitle = (context.__sections as Record<string, string> | undefined)?.title
        // Sections are stored before expression rendering. The auto-shell is
        // created afterwards, so resolve its title once in the same escaped
        // expression pipeline used by a layout's @yield.
        const sectionTitle = storedSectionTitle ? processExpressions(storedSectionTitle, context, filePath) : undefined

        // Title precedence: useHead()/@title > @head <title> > @section('title') > config
        const pageTitle = runtimeHead.title || pageHeadTitle || sectionTitle
        // The last two come out of author-written markup, so they are already
        // HTML — entities final, and any {{ }} already escaped. A useHead title
        // is a plain JS string and must be escaped by the shell (#1792 item 4).
        const titleIsHtml = !runtimeHead.title && (!!pageHeadTitle || !!sectionTitle)

        // A page tag REPLACES the config tag with the same key rather than
        // joining it. Appending emitted two <meta name="description">, the
        // site-wide one first, and a crawler reading the first one means every
        // page advertises the site default while the page's own description
        // sits below it looking correct. Title already works this way; this
        // makes the rest of the head agree with it.
        const runtimeMeta = (runtimeHead.meta || []) as Record<string, string>[]
        const overriddenMetaKeys = new Set(
          runtimeMeta.map(m => metaDedupKey(m)).filter(Boolean),
        )

        const headConfig = {
          ...baseHeadConfig,
          ...(pageTitle && { title: pageTitle }),
          meta: [
            ...((baseHeadConfig.meta || []) as Record<string, string>[]).filter(
              m => !overriddenMetaKeys.has(metaDedupKey(m)),
            ),
            ...runtimeMeta,
          ],
          link: [...(baseHeadConfig.link || []), ...(runtimeHead.link || [])],
          script: [...(baseHeadConfig.script || []), ...(runtimeHead.script || [])],
          headRaw: [baseHeadConfig.headRaw, pageHeadRaw].filter(Boolean).join('\n'),
          ...(runtimeHead.htmlAttrs && { htmlAttrs: mergeHtmlAttrs(baseHeadConfig.htmlAttrs, runtimeHead.htmlAttrs) }),
          ...(runtimeHead.bodyAttrs && { bodyAttrs: { ...(baseHeadConfig.bodyAttrs || {}), ...runtimeHead.bodyAttrs } }),
        }
        // A page/layout that already rendered its own <html><head> (the common
        // case, and what SSG/static builds emit) makes ensureDocumentShell a
        // no-op, so config `app.head` (script/meta/link/headRaw) never got into
        // the head — most visibly a site-wide analytics <script>. Inject the
        // CONFIG head (not the merged runtime head — renderHead below handles
        // useHead) into the existing head, idempotently. See stacksjs/stx#1765.
        const alreadyShelled = hasDocumentShell(result)
        result = ensureDocumentShell(result, headConfig, {
          ...(titleIsHtml && { titleIsHtml: true }),
          ...((options as any).app?.colorMode && !pageOwnsColorMode(result) && { colorMode: (options as any).app.colorMode }),
        }, alreadyShelled)
        if (alreadyShelled) {
          result = injectConfigHeadTags(result, baseHeadConfig)
          // …and the same for <html> attributes: generateDocumentShell was a
          // no-op, so merge them into the tag the template wrote (#1798).
          // Uses the MERGED config here, not baseHeadConfig — unlike head tags,
          // nothing downstream applies htmlAttrs server-side, so a per-page
          // useHead({ htmlAttrs }) would otherwise land only after hydration.
          result = applyHtmlAttrs(result, headConfig.htmlAttrs)
        }

        // Inject layout meta tag for SPA layout-change detection
        const layoutComment = result.match(/<!-- stx-layout: ([^ ]+) -->/)
        if (layoutComment && result.includes('<head')) {
          const layoutName = layoutComment[1]
          const layoutGroup = deriveLayoutGroup(layoutName)
          // Matches <head> with attributes, which the guard above already
          // admits: it tests `includes('<head')` but the replace looked for the
          // bare tag, so a layout opening `<head prefix="og: …">` passed the
          // guard and silently got no metas at all. The router then has nothing
          // to compare and treats the page as layout-less, which is one of the
          // ways a cross-group navigation kept the previous page's chrome
          // (#1833). The same file already spells it this way elsewhere.
          result = result.replace(
            /<head\b[^>]*>/i,
            match => `${match}\n  <meta name="stx-layout" content="${escapeHtmlAttribute(layoutName)}">\n  <meta name="stx-layout-group" content="${escapeHtmlAttribute(layoutGroup)}">`,
          )
        }

        // Ensure data-stx attribute is on <body> for __stx_setup functions.
        // processScriptSetup may have placed it on a non-body element (e.g. <aside>)
        // because <body> didn't exist before auto-shell wrapping.
        //
        // Located through findBodyOpenTag rather than a bare regex: the first
        // `<body` in the document can sit inside a style block, a script or a
        // comment. Stamping data-stx there leaves the real body without it, so
        // the runtime never invokes the setup and every binding on the page is
        // silently inert.
        // `\w+` rather than `\d+_\d+`: the name is a hash of the file and its
        // script bodies since #1945, not a timestamp and counter. A shape-
        // specific regex here would simply stop matching, and the failure is
        // the quiet one described just above — no data-stx on <body>, so the
        // runtime never invokes the setup and every binding is inert.
        const setupMatch = result.match(/function (__stx_setup_\w+)\(/)
        const bodyTag = setupMatch ? findBodyOpenTag(result) : null
        if (setupMatch && bodyTag && !/\bdata-stx=/.test(bodyTag.tag)) {
          const setupName = setupMatch[1]
          const bodyReplacement = `<body${bodyTag.attrs} data-stx="${setupName}">`
          const bodyEnd = bodyTag.index + bodyTag.tag.length
          const wrongAttrToken = ` data-stx="${setupName}"`
          if (result.includes(wrongAttrToken)) {
            // Remove data-stx from the wrong element in the same pass as stamping <body> (#1945)
            const wrongAttrRegex = new RegExp(`(<(?!body)[a-zA-Z][^>]*)${wrongAttrToken}`, 'i')
            const wrongMatch = wrongAttrRegex.exec(result)
            if (wrongMatch && wrongMatch.index !== undefined) {
              const wrongStart = wrongMatch.index + wrongMatch[1]!.length
              const wrongEnd = wrongStart + wrongAttrToken.length
              if (bodyEnd <= wrongStart)
                result = result.slice(0, bodyTag.index) + bodyReplacement + result.slice(bodyEnd, wrongStart) + result.slice(wrongEnd)
              else if (wrongEnd <= bodyTag.index)
                result = result.slice(0, wrongStart) + result.slice(wrongEnd, bodyTag.index) + bodyReplacement + result.slice(bodyEnd)
              else
                result = (result.slice(0, bodyTag.index) + bodyReplacement + result.slice(bodyEnd)).replace(wrongAttrRegex, '$1')
            }
            else {
              result = result.slice(0, bodyTag.index) + bodyReplacement + result.slice(bodyEnd)
            }
          }
          else {
            result = result.slice(0, bodyTag.index) + bodyReplacement + result.slice(bodyEnd)
          }
        }
      }

      // Ship the inline x-cloak <style> in the <head> so the rule is live
      // before first paint (#1736). Idempotent: a no-op when generateDocumentShell
      // already added it (auto-shell pages) or when there's no <head> (the
      // runtime's late injection covers those). Covers layout-supplied heads
      // that don't go through generateDocumentShell.
      const deferredStyles = options.emitStaticFragments ? true : options.serveDeferredFragments ? 'named' : false
      let cssHandled = false
      if (isTopLevel) {
        // The cloak style, the build-id meta and the default SEO block are each
        // a few hundred bytes, and splicing them separately rebuilt the whole
        // document once each -- 172KB allocated per insertion on a 182KB page
        // (#1945). Collected and applied together they share one rebuild, and
        // when no color-mode boot script or injected <script> shifts script
        // positions, runtime relocation + dependent bundle insertion rides the
        // very same rebuild as well.
        const headInjections = (context.__stx_head_injections as HeadInjections | undefined) ?? createHeadInjections()
        if (!context.__stx_template_only) {
          const cloak = cloakStyleFragment(result)
          if (cloak !== null)
            headInjections.beforeClose.push(cloak)
          // Stamp the build that rendered this page, so the router can spot a
          // loaded runtime being asked to hydrate a fragment from a newer build
          // and fall back to a full navigation instead (#1772).
          const buildId = buildIdFragment(result)
          if (buildId !== null)
            headInjections.afterOpen.push(buildId)
          // The offline worker, when the app keeps working without a network.
          const offline = (options as { offline?: OfflineAppConfig }).offline
          if (offline?.enabled && !result.includes('data-stx-offline'))
            headInjections.beforeClose.push(generateOfflineRegisterScript(offline))
        }

        const colorModeConfig = pageOwnsColorMode(result) ? undefined : (options as any).app?.colorMode
        const resolvedHead = !colorModeConfig ? resolveHeadInjections(result, headInjections) : null
        const deferredRuntimePending = context.__stx_pending_signals_runtime === true
        context.__stx_pending_signals_runtime = false
        context.__stx_defer_signals_runtime = false
        const preservesFragmentStyles = deferredStyles && result.includes('data-stx-defer-fragment')

        if (deferredRuntimePending && !hasInjectedSignalsRuntime(result)) {
          const runtimeTag = await buildSignalsRuntimeTag(options)
          const { tags, deferredModules, islandModules } = await pageBundleTags(result, options, dependencies, context)
          const afterRuntime = tags.map(tag => `\n${tag}`).join('')
          const canFuseCss = !colorModeConfig
            && !deferredModules
            && !islandModules
            && context.__stx_inject_css !== false
            && !result.includes('data-stx-before-runtime')
            && headCloseIndex(result) !== -1
            && (resolvedHead === null || (
              !/<script\b/i.test(resolvedHead.afterOpen)
              && !/<script\b/i.test(resolvedHead.beforeClose)
              && (resolvedHead.openAt === null || resolvedHead.closeAt === null || resolvedHead.openAt <= resolvedHead.closeAt)
              && !resolvedHead.afterOpen.includes('data-stx-scoped')
              && !resolvedHead.beforeClose.includes('data-stx-scoped')
              && !resolvedHead.afterOpen.includes('data-css=')
              && !resolvedHead.beforeClose.includes('data-css=')
              && !(options._serveCssGroupNames?.size && (resolvedHead.afterOpen.includes('stx-css-group') || resolvedHead.beforeClose.includes('stx-css-group')))
            ))

          if (canFuseCss) {
            // Plan generated-CSS injection, duplicate scoped-style removal, and
            // body-style hoisting against the pre-runtime document so the
            // ~199 KB signals runtime, head injections, generated CSS, and
            // hoisted styles land in ONE single forward rebuild (#1945).
            const group = options._serveCssGroupNames?.size ? namedCssGroup(result) : undefined
            const usesBuildCss = group?.bundled && options._serveCssGroupNames?.has(group.name)
            const extraSources: string[] = []
            if (afterRuntime)
              extraSources.push(afterRuntime)
            if (resolvedHead?.afterOpen)
              extraSources.push(resolvedHead.afterOpen)
            if (resolvedHead?.beforeClose)
              extraSources.push(resolvedHead.beforeClose)
            const cssEdits = await planCssAndDocumentStylesEdits(result, {
              serveMode: options.buildMode === 'serve' && !usesBuildCss,
              dedupeScoped: !preservesFragmentStyles,
              inlineGeneratedCssBytes: options.inlineGeneratedCssBytes,
              hoistStyles: { deferFragments: deferredStyles },
              extraSources,
              extraClasses: options._extraCssClasses,
            })
            if (cssEdits !== null) {
              const fused = injectDeferredSignalsRuntimeWithHeadInjections(result, runtimeTag, afterRuntime, resolvedHead, cssEdits)
              if (fused !== null) {
                result = fused
                cssHandled = true
              }
            }
          }

          if (!cssHandled) {
            const fused = !colorModeConfig
              ? injectDeferredSignalsRuntimeWithHeadInjections(result, runtimeTag, afterRuntime, resolvedHead)
              : null
            if (fused !== null) {
              result = fused
            }
            else {
              result = applyHeadInjections(result, headInjections)
              if (colorModeConfig)
                result = injectColorModeBootScript(result, colorModeConfig)
              result = injectDeferredSignalsRuntimeWithHeadInjections(result, runtimeTag, afterRuntime, null)!
            }
            if (deferredModules)
              result = placeDeferredModules(result, deferredModules, options)
            if (islandModules)
              result = placeIslandModules(result, islandModules)
          }
        }
        else {
          const preRuntime = resolvedHead !== null
            && !/<script\b/i.test(resolvedHead.afterOpen)
            && !/<script\b/i.test(resolvedHead.beforeClose)
            ? findScriptBlockByAttribute(result, 'data-stx-runtime')
            : null

          if (preRuntime && resolvedHead) {
            const { tags, deferredModules, islandModules } = await pageBundleTags(result, options, dependencies, context)
            const afterRuntime = tags.map(tag => `\n${tag}`).join('')
            const fused = placeSignalsRuntimeWithHeadInjections(result, preRuntime, afterRuntime, resolvedHead)
            if (fused !== null) {
              result = fused
            }
            else {
              result = applyHeadInjections(result, headInjections)
              result = placeSignalsRuntimeBeforeScripts(result, afterRuntime)
            }
            if (deferredModules)
              result = placeDeferredModules(result, deferredModules, options)
            if (islandModules)
              result = placeIslandModules(result, islandModules)
          }
          else {
            result = applyHeadInjections(result, headInjections)

            // The color-mode boot script (#1794) keeps its own splice: it does not
            // anchor to the head's edges like the two above, but to the position
            // after a leading <meta charset>, so that the encoding declaration
            // stays at the top of the document. Folding it into the shared rebuild
            // would move it ahead of the charset. It also has to be live before
            // first paint, which the post-hydration useColorMode cannot do, and is
            // idempotent — a no-op on auto-shell pages, where generateDocumentShell
            // already positioned it, and on any page when app.colorMode is unset.
            if (colorModeConfig)
              result = injectColorModeBootScript(result, colorModeConfig)

            // The store bundle, the framework-composable bundle and the user
            // composable bundle all land as sibling <script> tags immediately after
            // the signals runtime. Each used to splice itself in, and a splice is a
            // copy of the whole document -- 185KB apiece on a 199KB page, to insert a
            // few hundred bytes (#1945). Collected here and spliced once.
            //
            // Anchored to the runtime because these depend on it: it defines
            // defineStore/state/derived as globals. All three land before any page
            // <script client>, which is what consumes them. No runtime tag means no
            // anchor, and none of them are injected -- as before.
            const runtime = findScriptBlockByAttribute(result, 'data-stx-runtime')
            if (runtime) {
              const { tags, deferredModules, islandModules } = await pageBundleTags(result, options, dependencies, context)
              // Move the runtime and attach its dependent bundles in the same
              // rebuild. These used to be two consecutive page-sized splices.
              result = placeSignalsRuntimeBeforeScripts(result, tags.map(tag => `\n${tag}`).join(''))
              if (deferredModules)
                result = placeDeferredModules(result, deferredModules, options)
              if (islandModules)
                result = placeIslandModules(result, islandModules)
            }
            else if (result.includes('__stxModules[')) {
              // No runtime to anchor to, but a client script can still import a
              // module. Put the registry directly ahead of the first script that
              // reads it; without it those scripts throw naming the module.
              const modulesTag = await buildModulesTag([result], options, dependencies)
              if (modulesTag) {
                const firstReader = result.search(/<script\b[^>]*>(?:(?!<\/script>)[\s\S])*?__stxModules\[/i)
                if (firstReader !== -1)
                  result = result.slice(0, firstReader) + modulesTag + '\n' + result.slice(firstReader)
              }
            }
          }
        }
      }

      // Re-assert the boot script's position now every other head injection has
      // run (#1803). It was inserted first, then overtaken: the signals runtime
      // is relocated before the first <script> on the page — which is the boot
      // script — and the store and composable bundles anchor to the runtime.
      // Those bundles read window.__STX_COLOR_MODE__, so a useColorMode() in a
      // store saw undefined and silently fell back to the default storage key
      // and a null attribute.
      if (isTopLevel && result.includes('<head'))
        result = normalizeCriticalHeadOrder(result)

      // Generate and inject Css CSS AFTER document shell wrapping
      // so bodyClass from stx.config.ts (e.g. 'bg-[#0a0a0f]') is included in the scan.
      // Skip when the caller has opted out via renderOptions.injectCSS=false —
      // renderTemplate sets __stx_inject_css=false on the inner page render of a
      // layout-wrapped template so injection only fires once, on the outer layout
      // render, after the page content has been embedded. Without this guard the
      // page render injects first, the early-return in injectCss fires on
      // the outer render, and layout-only utility classes never get scanned.
      if (!cssHandled && isTopLevel && context.__stx_inject_css !== false && result.includes('<')) {
        // Component-dense pages need duplicate scoped-style removal,
        // generated-CSS injection, and body-style hoisting. Apply all three in
        // one forward rebuild; separate calls materialised the whole document
        // multiple times (#1945).
        const preservesFragmentStyles = deferredStyles && result.includes('data-stx-defer-fragment')
        const group = options._serveCssGroupNames?.size ? namedCssGroup(result) : undefined
        const usesBuildCss = group?.bundled && options._serveCssGroupNames?.has(group.name)
        result = await injectCss(
          result,
          undefined,
          options.buildMode === 'serve' && !usesBuildCss,
          !preservesFragmentStyles,
          options.inlineGeneratedCssBytes,
          { deferFragments: deferredStyles },
          options._extraCssClasses,
        )
      }
      else if (!cssHandled && isTopLevel && result.includes('<style')) {
        // Inner layout renders deliberately skip generated CSS, but still need
        // scoped-style deduplication and body-style hoisting in one pass.
        const preservesFragmentStyles = deferredStyles && result.includes('data-stx-defer-fragment')
        result = dedupeAndHoistDocumentStyles(result, !preservesFragmentStyles, deferredStyles)
      }

      if (isTopLevel && result.includes('data-stx-vendor='))
        result = placeHeadVendorStylesLast(result)

      // Restore @@ escape placeholders to literal @ AFTER all directive processing
      if (result.includes('\x00STX_ESCAPED_AT\x00'))
        result = result.replace(/\x00STX_ESCAPED_AT\x00/g, '@')

      // And `@{{ … }}` to braces the browser shows and the runtime cannot
      // bind -- see the note at the placeholder site for why the comment is
      // load-bearing in text, and `restoreEscapedMustaches` for why it must
      // not be used inside a tag.
      if (result.includes('\x00STX_ESC_MUSTACHE_OPEN\x00'))
        result = restoreEscapedMustaches(result)

      if (isTopLevel && context.__stx_runtime_config)
        result = injectRuntimeConfig(result, context.__stx_runtime_config)
      if (isTopLevel) {
        const clientTag = context.__stx_defer_client_payload ? '' : clientPayloadTag(context.__stx_client_payload_pool)
        const dataTag = context.__stx_defer_server_data ? '' : serverDataTag(context)
        if (clientTag || dataTag)
          result = prependDocumentData(result, clientTag + dataTag)
      }
      if (isTopLevel) {
        if (result.includes('<script'))
          result = orderPageModules(result)
        const explicitCspPrecompile = Boolean(options.csp?.enabled && options.csp.precompile)
        const servedAutoPrecompile = !explicitCspPrecompile
          && options.buildMode === 'serve'
          && Boolean(options.autoShell)
          && !options._nativeHostAttrs
          && options.csp?.precompile !== false
          && !context.__stx_template_only
          && (result.includes('data-stx-runtime') || result.includes('data-stx-reactive') || result.includes('__stx_runHandler'))
        const sharedScripts = sharedClientScripts(context)
        const { insertSharedClientTags, SharedClient } = sharedScripts
          ? await importOnce('stx/serve-shared-client', () => import('./serve-shared-client'))
          : {}
        const sharedClient = SharedClient && new SharedClient(
          [filePath, ...dependencies],
          minifiesClientCode(options.buildMode, options.minifyClient),
        )
        if (sharedClient)
          result = sharedClient.replaceScripts(result, sharedScripts!)
        let placedShared = false
        if (explicitCspPrecompile || servedAutoPrecompile) {
          try {
            const { precompileCspBindings } = await import('./csp-precompile')
            result = precompileCspBindings(
              result,
              minifiesClientCode(options.buildMode, options.minifyClient),
              options.emitIslandChunks,
              deferredStyles,
              explicitCspPrecompile,
              sharedClient,
            )
            placedShared = true
          }
          catch (error) {
            if (explicitCspPrecompile)
              throw new StxValidationError('CSP precompilation failed: ' + String(error))
          }
        }
        if (sharedClient && !placedShared)
          result = insertSharedClientTags!(result, sharedClient.tags())
        if (options.csp?.enabled && options.csp.useNonce && typeof context.cspNonce === 'string')
          result = addNonceToInlineContent(result, context.cspNonce)
        if (options.csp?.enabled && options.csp.useHashes) {
          const { finalizeCspHashes } = await import('./csp-hashes')
          result = finalizeCspHashes(result, options.csp)
        }
      }
      return result
    })
  }
  catch (error: unknown) {
    // Validation errors are ALWAYS fatal - they enforce coding standards
    // and should never be recovered from, even in production
    if (error instanceof StxValidationError) {
      throw error
    }

    const msg = error instanceof Error ? error.message : String(error)
    const enhancedError = new StxRuntimeError(
      `Template processing failed: ${msg}`,
      filePath,
      undefined,
      undefined,
      template.substring(0, 200) + (template.length > 200 ? '...' : ''),
    )

    errorLogger.log(enhancedError, { filePath, context })
    devHelpers.logDetailedError(enhancedError, { filePath, template: template.substring(0, 500) })
    // Production keeps the reason out of the page, and logged none at all: a
    // server's log said only that a route failed. Say why, server-side.
    if (isProduction() && !options.debug)
      console.error(`[stx] ${path.relative(process.cwd(), filePath) || filePath}: ${enhancedError.message}`)

    if (options.debug) {
      throw enhancedError
    }

    // In production, try to recover
    return errorRecovery.createFallbackContent('Template Processing', enhancedError)
  }
  finally {
    if (isTopLevel) {
      delete context.__stx_authored_page_scripts
      delete context.__stx_shared_page_setup
      delete context[SHARED_CLIENT_SCRIPTS_CONTEXT_KEY]
      delete context.__stx_defer_signals_runtime
      delete context.__stx_pending_signals_runtime
    }
  }
}

/**
 * Internal template processing function
 */
async function processDirectivesInternal(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  // Resolve relative paths in options to absolute paths
  // Use process.cwd() (project root) as the base, not STX's __dirname
  const projectRoot = process.cwd()
  const resolvedOptions: StxOptions = {
    ...options,
    partialsDir: options.partialsDir && !path.isAbsolute(options.partialsDir)
      ? path.resolve(projectRoot, options.partialsDir)
      : options.partialsDir,
    componentsDir: options.componentsDir && !path.isAbsolute(options.componentsDir)
      ? path.resolve(projectRoot, options.componentsDir)
      : options.componentsDir,
    layoutsDir: options.layoutsDir && !path.isAbsolute(options.layoutsDir)
      ? path.resolve(projectRoot, options.layoutsDir)
      : options.layoutsDir,
  }

  // Use resolvedOptions throughout this function
  const opts = resolvedOptions

  let output = template

  // Preserve @push/@prepend stacks across nested layout chains (#2105).
  // Strip from context immediately so composers, middleware, and includes never observe it.
  const inheritedStacks = context.__stx_layout_stacks as { stacks: Record<string, string[]>, htmlComments: string[] } | undefined
  delete context.__stx_layout_stacks

  await runViewComposersForTemplate(filePath, context)
  prepareDirectiveContext(context, opts)

  // Run "before" middleware against the raw template, before comments and
  // directives are masked. Middleware is allowed to use HTML comments as
  // placeholders, so masking first makes those hooks unreachable.
  if (opts.middleware?.length) {
    output = await safeExecuteAsync(
      () => runPreProcessingMiddleware(output, context, filePath, opts),
      output,
      (error) => {
        errorLogger.log(error, { filePath, phase: 'pre-processing-middleware' }, 'warning')
        console.warn(`[stx] pre-processing middleware failed for ${filePath}: ${error.message}`)
      },
    )
  }

  // First, remove all comments
  if (output.includes('{{--'))
    output = output.replace(/\{\{--[\s\S]*?--\}\}/g, '')

  // Mask HTML comments BEFORE directive expansion runs. Two distinct bugs
  // surface if we don't (see stacksjs/stx#1699):
  //   1. Backticks inside <!-- --> get pulled into the merged client-script
  //      IIFE and flip the JS parser into template-literal mode, killing
  //      every script after the comment.
  //   2. Directive names inside <!-- --> (e.g. "see @push('styles') below")
  //      get expanded at the comment location — splicing the push block
  //      into the middle of the comment and destroying the surrounding DOM.
  // Masking treats comments as opaque text. We restore them at each return.
  // Element-position-aware (see html-masking): a `<!-- … -->` sequence inside an
  // attribute value (e.g. `title="<!-- "><img onerror=…> -->"`) is NOT masked, so
  // it can't be restored raw past the renderer's escaping and break out — an XSS
  // class shared with the component <script> stash.
  let htmlComments: string[] = []
  if (output.includes('<!--')) {
    const masked = maskAtElementPosition(
      output,
      matchHtmlComment,
      (_token, index) => `\x00STX_HTML_COMMENT_${index}\x00`,
    )
    output = masked.output
    htmlComments = masked.tokens
  }
  const unmaskHtmlComments = (s: string): string => htmlComments.length === 0
    ? s
    : s.replace(/\x00STX_HTML_COMMENT_(\d+)\x00/g, (_, i) => htmlComments[Number(i)] ?? '')

  // Replace @@ with a unique placeholder BEFORE directive processing,
  // so @@if(true) doesn't get evaluated as a real @if directive.
  // The placeholder is restored to a literal @ after all processing.
  const ESCAPED_AT_PLACEHOLDER = '\x00STX_ESCAPED_AT\x00'
  const ESCAPED_MUSTACHE_OPEN = '\x00STX_ESC_MUSTACHE_OPEN\x00'
  const ESCAPED_MUSTACHE_CLOSE = '\x00STX_ESC_MUSTACHE_CLOSE\x00'
  if (output.includes('@@'))
    output = output.replace(/@@/g, ESCAPED_AT_PLACEHOLDER)

  if (output.includes('@{{')) {
    output = output.replace(/@\{\{([\s\S]*?)\}\}/g, (_, content) => {
      return `${ESCAPED_MUSTACHE_OPEN}${content}${ESCAPED_MUSTACHE_CLOSE}`
    })
  }

  // Transform Vue template syntax (v-if, v-for, v-show, v-model, :bind, etc.)
  // into stx directive equivalents before any directive processing
  if (output.includes('<'))
    output = processVueTemplate(output)

  // Process stx-inline attributes for external JS/CSS bundling
  // This allows: <script src="./file.js" stx-inline></script>
  // and: <link href="./file.css" stx-inline />
  if (output.includes('<') && /<(?:script|link)\b/i.test(output))
    output = await processInlineAssets(output, filePath, dependencies)

  // Store stacks for @push/@stack directives, inheriting any pushes collected
  // from pages or child layouts in a nested layout chain (#2105). Re-index any
  // masked HTML comment tokens into this call's table so unmasking stays aligned.
  const stacks: Record<string, string[]> = {}
  if (inheritedStacks) {
    for (const [name, entries] of Object.entries(inheritedStacks.stacks)) {
      stacks[name] = entries.map(entry => entry.replace(/\x00STX_HTML_COMMENT_(\d+)\x00/g, (_, i) => {
        htmlComments.push(inheritedStacks.htmlComments[Number(i)] ?? '')
        return `\x00STX_HTML_COMMENT_${htmlComments.length - 1}\x00`
      }))
    }
  }

  // Process @push and @prepend directives first
  if (output.includes('@push') || output.includes('@prepend'))
    output = processStackPushDirectives(output, stacks)

  // Process sections and yields before includes
  // Start with any sections passed in from context (e.g., from parent layout)
  const sections: Record<string, string> = { ...(context.__sections || {}) }
  let layoutPath = ''

  // What the page declared via definePageMeta({ layout }). Read from the
  // ORIGINAL template rather than `output`, so it does not depend on what
  // earlier directive passes have done to the script block.
  const declaredLayout = template.includes('definePageMeta')
    ? pageMetaLayout(extractPageMetaFromSource(template))
    : undefined

  // Handle @nolayout directive — strip it and skip auto-layout.
  // `layout: false` in page meta says the same thing.
  const hasOutputAt = output.includes('@')
  const hasNoLayout = (hasOutputAt && /@nolayout\b/.test(output)) || declaredLayout === false
  if (hasOutputAt && /@nolayout\b/.test(output)) {
    output = output.replace(/@nolayout\b\s*/g, '')
  }

  // Extract layout if used (@layout or @extends)
  const layoutMatch = hasOutputAt ? output.match(/@(?:layout|extends)\(\s*['"]([^'"]+)['"]\s*\)/) : null
  if (layoutMatch) {
    layoutPath = layoutMatch[1]
    // Remove all @layout/@extends directives from the template
    output = output.replace(/@(?:layout|extends)\(\s*['"]([^'"]+)['"]\s*\)/g, '')
  }
  else if (typeof declaredLayout === 'string') {
    layoutPath = declaredLayout
    // A page that says `layout: 'app'` in meta writes a plain body, not
    // @section blocks — the same shape the auto-layout path handles below. Wrap
    // it as the 'content' section, or the layout renders with nothing in it.
    if (!/@section\s*\(/.test(output)) {
      output = `@section('content')\n${output.trim()}\n@endsection`
    }
  }

  // Auto-layout: if no explicit layout and no @nolayout, auto-detect layout
  if (!layoutPath && !hasNoLayout && opts.defaultLayout) {
    const isDocument = startsDocument(output)
    const hasSections = hasOutputAt && /@section\s*\(/.test(output)

    if (!isDocument || hasSections) {
      // Try to find _layout.stx by walking up directories from the file
      let autoLayoutPath = ''

      // Walk up directories to find _layout.stx
      let searchDir = path.dirname(filePath)
      const rootDir = opts.layoutsDir ? path.dirname(opts.layoutsDir) : process.cwd()
      for (let i = 0; i < 20; i++) {
        const candidate = path.join(searchDir, '_layout.stx')
        if (fs.existsSync(candidate)) {
          autoLayoutPath = candidate
          break
        }
        const parent = path.dirname(searchDir)
        if (parent === searchDir || parent.length < rootDir.length) break
        searchDir = parent
      }

      if (autoLayoutPath) {
        // Use the discovered _layout.stx directly as an absolute path
        layoutPath = autoLayoutPath
      }
      else if (opts.layoutsDir) {
        // Fall back to defaultLayout in layoutsDir
        const resolvedLayoutsDir = path.isAbsolute(opts.layoutsDir)
          ? opts.layoutsDir
          : path.resolve(process.cwd(), opts.layoutsDir)
        const defaultLayoutFile = path.join(resolvedLayoutsDir, `${opts.defaultLayout}.stx`)
        if (fs.existsSync(defaultLayoutFile)) {
          layoutPath = defaultLayoutFile
        }
      }

      // If auto-layout found and page has no sections, wrap content as 'content' section
      if (layoutPath && !hasSections) {
        output = `@section('content')\n${output.trim()}\n@endsection`
      }
    }
  }

  /*
   * Tag this view's server scripts with its own path before the layout
   * swallows them (stacksjs/stx#2035).
   *
   * The orphan salvage further down already tags the scripts it moves, but a
   * script inside an `@section` never reaches it: the section body is lifted
   * into `sections`, substituted into the layout at `@yield`, and the combined
   * document is extracted with the LAYOUT's path. A relative import in it then
   * resolved against the layouts directory, so a view one level deeper than its
   * layout reached one level ABOVE the app root and could not find a module it
   * names every day.
   *
   * How far off it landed was the gap between the view's depth and the
   * layout's, which is why this presented as unrepeatable: in one app, from one
   * specifier shape, the views whose depth happened to match their layout
   * resolved correctly and the deeper ones did not. It is also why the serve
   * paths were fine and only the static build broke -- they extract the view's
   * script against the view before any layout is involved.
   *
   * Tagged here rather than per section because every `<script server>` in the
   * view wants the view's path wherever the author put it, and the tag is
   * idempotent, so the salvage re-tagging below costs nothing.
   */
  if (layoutPath && output.includes('<script')) {
    const stashed = stashScriptElements(output)
    const tagged = stashed.scripts.map(token => tagServerScriptSource(token, filePath) ?? token)
    output = restoreStashedScripts(stashed.output, tagged)
  }

  // Extract sections — three passes:
  //  1. inline form with a quoted string literal:    @section('title', 'My page')
  //  2. inline form with an expression:              @section('title', seoTitle)
  //  3. block form:                                  @section('title')…@endsection
  //
  // Order matters. We run the literal pass first because a literal is
  // strictly a special case of the expression form — but the expression
  // pass uses safeEvaluate, which would re-quote a quoted string back
  // into a quoted string with extra escaping work. Catching the
  // literal case up-front keeps the hot path cheap and avoids
  // round-tripping the value through the expression evaluator.
  //
  // The expression pass is the new bit — it lets per-page views set
  // dynamic title/description/og_image/etc. from <script server>
  // values:
  //
  //     <script server>
  //     const seoTitle = `${product.name} · PetStore`
  //     </script>
  //     @section('title', seoTitle)
  //
  // Without this, that line was silently a no-op (the regex required
  // both args to be quoted strings) and the layout's @yield('title',
  // default) would always fall through to its default — visible bug
  // report on pet-store: every product page had the same generic
  // <title> and og:title.
  if (output.includes('@section')) {
    // Pass 1: Extract inline sections with a quoted string literal:
    //   @section('name', 'value')
    output = output.replace(/@section\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)/g, (_, name, value) => {
      sections[name] = value
      return ''
    })

    // Pass 2: Extract inline sections with an expression as the second arg.
    // The capture greedily takes everything between the comma and the
    // closing paren so identifiers, member accesses (`product.name`),
    // template literals, ternaries, and function calls all flow through
    // — anything `safeEvaluate` can interpret. We only run this when
    // the body has at least one non-quoted character, so a malformed
    // `@section('title', '…)` (mismatched quotes, unlikely but possible)
    // doesn't get force-evaluated.
    output = output.replace(/@section\(\s*['"]([^'"]+)['"]\s*,\s*([^)]+?)\s*\)/g, (full, name, expr) => {
      // Skip strings already wrapped in matching quotes — those were the
      // shape pass 1 should have caught; if we see one here it means
      // pass 1's regex didn't match for some reason (e.g. mismatched
      // quote characters). Don't try to evaluate it as an expression.
      if (/^(['"]).*\1$/.test(expr.trim()))
        return full
      try {
        const value = safeEvaluate(expr.trim(), context)
        // safeEvaluate returns undefined for an unrecognized identifier;
        // leave the directive in place rather than silently emitting an
        // empty section, so the missed reference is debuggable.
        if (value === undefined)
          return full
        // Keep evaluated section values as data until the layout gives them an
        // HTML context. Substituting String(value) here lets the next directive
        // pass execute supplied @js text and skips attribute/URL escaping.
        const inlineValues = context.__stx_inline_section_values ??= []
        const index = inlineValues.push(value) - 1
        sections[name] = `{{ __stx_inline_section_values[${index}] }}`
        return ''
      }
      catch {
        // Evaluation failure — fall back to leaving the directive in
        // place. The unprocessed `@section(…)` is a clearer signal in
        // the rendered HTML than a silently empty value.
        return full
      }
    })

    // Pass 3: Extract block sections: @section('name')...@endsection
    output = output.replace(/@section\(\s*['"]([^'"]+)['"]\s*\)([\s\S]*?)(?:@endsection|@show)/g, (_, name, content) => {
      // Process @parent directive in sections
      if (content.includes('@parent')) {
        sections[name] = content.replace('@parent', PARENT_PLACEHOLDER)
      }
      else {
        sections[name] = content.trim()
      }
      return ''
    })
  }

  // Add sections to context
  context.__sections = sections

  // Replace yield/slot with section content (@slot is preferred, @yield is legacy)
  if (output.includes('@yield') || output.includes('@slot')) {
    output = output.replace(/@(?:yield|slot)\(\s*['"]([^'"]+)['"](?:,\s*['"]([^'"]+)['"])?\)/g, (_, name, defaultContent) => {
      return sections[name] || defaultContent || ''
    })
  }

  // Replace {{ slot }} with content section (simpler syntax for layouts)
  // Only do this when `slot` is not explicitly defined in the context (e.g., as a component prop)
  // so that component templates can use {{ slot }} as a normal expression
  if ((!('slot' in context) || context.slot === undefined) && output.includes('slot') && output.includes('{{')) {
    output = output.replace(/\{\{\s*slot\s*\}\}/g, () => {
      return sections.content || ''
    })
  }

  // Replace @stack directives with their content
  if (output.includes('@stack'))
    output = processStackReplacements(output, stacks)

  // Salvage view-level <script> / <style> blocks before the layout swallows
  // them. When a view uses @extends + explicit @section('content'), anything
  // OUTSIDE the sections (typically a top-level `<script client>`) was
  // silently dropped — the layout's <body> is rebuilt from @yield/@slot
  // substitution and the view's residue never made it in. Appending them
  // to `sections.content` lets view-level scripts participate in scope
  // registration the same way a component-level `<script client>` does.
  // See stacksjs/stx#1698.
  if (layoutPath) {
    const orphans: string[] = []
    const scripts = stashScriptElements(output)
    const styles = maskAtElementPosition(
      scripts.output,
      matchStyleElement,
      (_token, index) => `\x00STX_ORPHAN_STYLE_${index}\x00`,
    )
    output = styles.output.replace(
      /\x00STX_(SCRIPT|ORPHAN_STYLE)_(\d+)\x00/g,
      (_match, kind: string, index: string) => {
        const token = kind === 'SCRIPT'
          ? tagServerScriptSource(scripts.scripts[Number(index)], filePath)
          : styles.tokens[Number(index)]
        if (token)
          orphans.push(token)
        return ''
      },
    )
    if (orphans.length > 0) {
      const joined = orphans.join('\n')
      sections.content = sections.content
        ? `${sections.content}\n${joined}`
        : joined
      context.__sections = sections
    }
  }

  // Load and process the layout if one was specified
  if (layoutPath) {
    try {


      // If layoutPath is already absolute (from auto-layout: `_layout.stx`
      // walked up the page's directory tree, or the `defaultLayout` in
      // `layoutsDir`), use it directly. Add it to `dependencies` manually —
      // the absolute branch skips `resolveTemplatePath`, which is what
      // normally tracks the layout file. Without this, the dev-server
      // htmlCache wouldn't invalidate when a layout was edited and pages
      // would keep rendering with the stale layout until a server restart.
      let layoutFullPath: string | null
      if (path.isAbsolute(layoutPath)) {
        layoutFullPath = layoutPath
        dependencies.add(layoutPath)
      }
      else {
        layoutFullPath = await safeExecuteAsync(
          () => resolveTemplatePath(layoutPath, filePath, resolvedOptions, dependencies),
          null,
          () => {
            throw new StxRuntimeError(
              `Failed to resolve layout path: ${layoutPath}`,
              filePath,
              undefined,
              undefined,
              `Layout referenced from ${filePath}`,
            )
          },
        )
      }

      if (!layoutFullPath) {
        // Name the layouts that DO exist. A typo and a missing file produce the
        // identical no-layout render, and at 'warning' severity with no list to
        // compare against, the message was easy to scroll past — which is how a
        // page ends up asserting a layout group with no layout behind it
        // (#1879).
        //
        // Both directories are listed, not just `layoutsDir`. Reporting only
        // the app's own layouts made a resolvable-but-unconfigured fallback
        // look like the layout did not exist anywhere, which sent the search
        // in the wrong direction entirely.
        const layoutsIn = (dir: string | undefined): string[] => {
          if (!dir)
            return []
          try {
            const abs = path.isAbsolute(dir) ? dir : path.resolve(process.cwd(), dir)
            return fs.readdirSync(abs)
              .filter(f => f.endsWith('.stx'))
              .map(f => f.replace(/\.stx$/, ''))
          }
          catch {
            // Unreadable directory — the message is still worth emitting.
            return []
          }
        }

        const available = [
          ...layoutsIn(resolvedOptions.layoutsDir),
          ...layoutsIn(resolvedOptions.fallbackLayoutsDir),
        ].filter((name, index, all) => all.indexOf(name) === index).sort()

        // Say where it looked. A layout kept beside the views but outside the
        // one directory that is scanned reads as "not found" with no hint that
        // another folder was never searched.
        const searched = [resolvedOptions.layoutsDir, resolvedOptions.fallbackLayoutsDir]
          .filter((dir): dir is string => typeof dir === 'string' && dir.length > 0)
        const searchedNote = searched.length > 0
          ? ` Searched: ${searched.join(', ')} (set \`layoutsDir\` to look elsewhere).`
          : ''
        const warning = `Layout not found: ${layoutPath} (referenced from ${filePath})`
          + (available.length > 0
            ? `. Available layouts: ${available.join(', ')}`
            : resolvedOptions.layoutsDir
              ? `. No .stx layouts found in ${resolvedOptions.layoutsDir}`
              : '')
          + searchedNote
        // errorLogger buffers in memory and only writes to a file when file
        // logging is on, so this message was never actually visible — the only
        // console output was a generic "Template not found" from the resolver,
        // which does not say a LAYOUT failed to resolve or what the options
        // were. An unlayouted page is the identical render for a typo and for
        // a missing file, so it has to be said out loud.
        errorLogger.log(new Error(warning), { layoutPath, filePath, available }, 'error')
        console.error(`[stx] ${warning}`)

        if (resolvedOptions.debug) {
          throw new StxRuntimeError(warning, filePath)
        }

        return output
      }

      // Read the layout content with error handling
      let layoutContent = await safeExecuteAsync(
        () => Bun.file(layoutFullPath).text(),
        '',
        () => {
          throw new StxRuntimeError(
            `Failed to read layout file: ${layoutFullPath}`,
            filePath,
            undefined,
            undefined,
            `Layout content could not be loaded`,
          )
        },
      )

      // The layout's own relative imports, pinned to the layout's directory
      // before its content is merged into the page.
      //
      // Everything below composes the layout INTO the page, after which there
      // is a single file path for the result — the page's, chosen a few
      // hundred lines down so page-authored `./` imports resolve. That choice
      // can only be right about one of the two: a layout's
      // `../composables/useFoo` was then resolved from the page's directory
      // and failed, quietly, for every page using that layout. Absolute
      // specifiers resolve identically from either directory, so neither side
      // has to lose — and nested layouts stay correct however many times their
      // content is moved.
      layoutContent = absolutizeTemplateImports(layoutContent, layoutFullPath)

      // Comments go before anything reads the layout for directives. The
      // nested-layout check below used to run on the raw source, so a layout
      // whose comment explained how pages use it (`{{-- a page opens with
      // @extends('default') --}}`) "extended" the layout that comment named.
      // When that was itself, the render recursed without end.
      layoutContent = layoutContent.replace(/\{\{--[\s\S]*?--\}\}/g, '')

      // A layout that does extend itself, directly or through another, is an
      // authoring mistake with no render to fall back on. Say which files form
      // the cycle rather than recursing until the process is killed.
      const layoutChain: string[] = Array.isArray(context.__layoutChain) ? context.__layoutChain : []
      if (layoutChain.includes(layoutFullPath)) {
        const cycle = [...layoutChain.slice(layoutChain.indexOf(layoutFullPath)), layoutFullPath]
        throw new StxRuntimeError(
          cycle.length === 2
            ? `Circular layout: ${layoutFullPath} extends itself`
            : `Circular layout: ${cycle.join(' -> ')}`,
          filePath,
          undefined,
          undefined,
          'Remove the @extends or @layout line that points back at a layout already in use',
        )
      }

      // Check if the layout itself extends another layout (@layout or @extends)
      const nestedLayoutMatch = layoutContent.match(/@(?:layout|extends)\(\s*['"]([^'"]+)['"]\s*\)/)
      if (nestedLayoutMatch) {
        if (resolvedOptions.debug) {
          console.log(`Found nested layout: ${nestedLayoutMatch[1]} in ${layoutFullPath}`)
        }

        // First process the current layout
        // Extract layout sections for parent content
        const layoutSections: Record<string, string> = {}
        const processedLayout = layoutContent.replace(/@section\(\s*['"]([^'"]+)['"]\s*\)([\s\S]*?)(?:@show|@endsection)/g, (_, name, content) => {
          layoutSections[name] = markLayoutParent(content.trim())
          return '' // Remove the section from the template
        })

        // Merge current sections with layout sections, handling @parent
        // This is important for nested layouts
        for (const [name, content] of Object.entries(layoutSections)) {
          if (sections[name] && sections[name].includes(PARENT_PLACEHOLDER)) {
            const idx = sections[name].indexOf(PARENT_PLACEHOLDER)
            sections[name] = sections[name].slice(0, idx) + content + sections[name].slice(idx + PARENT_PLACEHOLDER.length)
          }
          else if (!sections[name]) {
            sections[name] = content
          }
        }

        // Create a new context with merged sections and stacks so far for the nested layout
        const nestedContext = {
          ...context,
          __sections: sections,
          __layoutChain: [...layoutChain, layoutFullPath],
          __stx_layout_stacks: { stacks, htmlComments },
        }

        // Process the nested layout by recursively calling processDirectives
        // with the modified template that includes the @layout directive
        const nestedTemplate = `@layout('${nestedLayoutMatch[1]}')${processedLayout}`
        return await processDirectives(nestedTemplate, nestedContext, layoutFullPath, resolvedOptions, dependencies)
      }

      // This is the final layout (doesn't extend another one)
      // Strip comments from layout content
      const cleanedLayout = layoutContent.replace(/\{\{--[\s\S]*?--\}\}/g, '')
      // First process pushes and stacks in the layout
      let processedLayout = processStackPushDirectives(cleanedLayout, stacks)

      // Extract layout sections
      const layoutSections: Record<string, string> = {}
      processedLayout = processedLayout.replace(/@section\(\s*['"]([^'"]+)['"]\s*\)([\s\S]*?)(?:@show|@endsection)/g, (_, name, content) => {
        layoutSections[name] = content.trim()
        return `@slot('${name}')`
      })

      // Apply sections to slots in the layout, handling parent content
      processedLayout = processedLayout.replace(/@(?:yield|slot)\(\s*['"]([^'"]+)['"]\s*(?:,\s*['"]([^'"]+)['"]\s*)?\)/g, (_, sectionName, defaultContent) => {
        if (sections[sectionName]) {
          // If the section has a parent placeholder, replace it with the parent content
          let sectionContent = sections[sectionName]
          if (sectionContent.includes(PARENT_PLACEHOLDER)) {
            const parentContent = layoutSections[sectionName] || ''
            const idx = sectionContent.indexOf(PARENT_PLACEHOLDER)
            sectionContent = sectionContent.slice(0, idx) + parentContent + sectionContent.slice(idx + PARENT_PLACEHOLDER.length)
          }
          return sectionContent
        }
        return defaultContent || ''
      })

      // Resolve @yield/@slot nested INSIDE a section body that was just merged
      // into the layout (#1752). Those slots were extracted with their section
      // before the slot resolver ran, so they never reached it — an unfilled one
      // would otherwise render as the literal directive text. Fill from a
      // sibling section when available; collapse a self-referential slot (a
      // section body referencing its own name) or an unfilled one to its default
      // or empty string.
      processedLayout = resolveNestedSlots(processedLayout, sections)

      // Replace {{ slot }} with content section (simpler syntax for layouts)
      processedLayout = processedLayout.replace(/\{\{\s*slot\s*\}\}/g, () => {
        return sections.content || ''
      })

      // Process stack replacements in the layout
      processedLayout = processStackReplacements(processedLayout, stacks)

      // Store the original page's file path so component resolution
      // can search relative to the page, not just relative to the layout
      context.__originalFilePath = filePath

      // Process the fully combined layout content with all other directives
      output = await processOtherDirectives(processedLayout, context, layoutFullPath, resolvedOptions, dependencies, htmlComments)
      // Embed layout identifier for SPA layout-change detection
      output = `<!-- stx-layout: ${layoutPath} -->\n${output}`
      return unmaskHtmlComments(output)
    }
    catch (error) {
      if (error instanceof StxValidationError)
        throw error
      // Let the outer render boundary log and format the failure. Returning
      // arbitrary text here bypasses its failure marker and leaks paths at 200.
      throw new StxRuntimeError(
        `Error processing layout ${layoutPath}: ${error instanceof Error ? error.message : String(error)}`,
        filePath,
      )
    }
  }

  // If no layout, process all other directives
  return unmaskHtmlComments(await processOtherDirectives(output, context, filePath, resolvedOptions, dependencies, htmlComments))
}

/**
 * Resolve `@yield/@slot('name', default?)` that survived the section→layout
 * merge — i.e. slots nested inside a section body, which the main slot resolver
 * never saw because their section was extracted before it ran (#1752). Fills
 * from a sibling section when one exists; collapses a self-referential slot (a
 * section body containing a slot of its own name — filling it would re-insert
 * the body recursively) or an unfilled slot to its default or empty string, so
 * it renders nothing rather than leaking the literal directive text.
 */
function resolveNestedSlots(input: string, sections: Record<string, string>): string {
  return input.replace(
    /@(?:yield|slot)\(\s*['"]([^'"]+)['"]\s*(?:,\s*['"]([^'"]+)['"]\s*)?\)/g,
    (_full, name: string, defaultContent?: string) => {
      const fill = sections[name]
      if (fill !== undefined) {
        // Guard recursion: don't fill from a section whose body references this
        // same slot (the self-referential nested-layout case from #1752).
        const selfRef = new RegExp(`@(?:yield|slot)\\(\\s*['"]${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`)
        if (!selfRef.test(fill))
          return fill
      }
      return defaultContent || ''
    },
  )
}

function prepareDirectiveContext(context: Record<string, any>, opts: StxOptions): void {
  context.__stx_sfc_mode = true
  context.__stx_options = opts

  if (opts.buildMode)
    context.__stx_buildMode = opts.buildMode

  const envPrefix = opts.envPrefix || 'STX_PUBLIC_'
  const publicEnv: Record<string, string> = {}
  const env = process.env
  for (const key in env) {
    if (key.startsWith(envPrefix)) {
      const value = env[key]
      if (value !== undefined)
        publicEnv[key] = value
    }
  }
  context.$env = publicEnv
}

async function runViewComposersForTemplate(filePath: string, context: Record<string, any>): Promise<void> {
  await safeExecuteAsync(
    () => runComposers(filePath, context),
    undefined,
    (error) => {
      errorLogger.log(error, { filePath, phase: 'view-composer' }, 'warning')
      console.warn(`[stx] view composer failed for ${filePath}: ${error.message}`)
    },
  )
}

/**
 * The attribute a salvaged view script carries its own file path in.
 *
 * A view that extends a layout has its top-level scripts moved into the
 * layout's content section (#1698), and the combined layout is processed with
 * the LAYOUT's path. Its server script then resolved relative imports against
 * the layouts directory, so a view nested deeper than its layout could not
 * name a sibling module at all: the path that worked on the servers (which
 * extract the view's script with the view's path first) failed in the static
 * build, and the other way round. Tagging the script with where it came from
 * lets extraction resolve against the view wherever the script ends up.
 */
const SCRIPT_SOURCE_ATTR = 'data-stx-source'
const SCRIPT_SOURCE_ATTR_RE = /data-stx-source="([^"]*)"/

function tagServerScriptSource(token: string | undefined, filePath: string): string | undefined {
  if (!token)
    return token
  const open = /^<script\b([^>]*)>/i.exec(token)
  if (!open || !scriptAttributes(open[1]).has('server') || open[1].includes(SCRIPT_SOURCE_ATTR))
    return token
  return `<script ${SCRIPT_SOURCE_ATTR}="${encodeURIComponent(filePath)}"${token.slice('<script'.length)}`
}

function scriptSourceOf(attrs: string): string | undefined {
  if (!attrs.includes(SCRIPT_SOURCE_ATTR))
    return undefined
  const match = SCRIPT_SOURCE_ATTR_RE.exec(attrs)
  return match ? decodeURIComponent(match[1]) : undefined
}

/** Escaped for text content and double-quoted attributes. */
function escapeForBoundary(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * What is shown in place of a component whose `<script server>` failed
 * (stacksjs/stx#1991).
 *
 * The console already says what happened. The person who needs to know is
 * usually not reading it: the markup skeleton survives the failure, so the
 * symptom is a page with a hole in it, which reads as a layout or styling bug
 * rather than as a component that did not run. Putting the cause where the
 * component was removes that whole detour.
 *
 * Styled inline and on purpose. A boundary that depends on the app's CSS is
 * invisible exactly when the app is the thing that is broken.
 */
function serverScriptErrorBoundary(sourcePath: string, kind: string, message: string): string {
  const what = kind === 'module-resolution'
    ? 'imports a module that does not resolve'
    : kind === 'syntax'
      ? 'does not parse'
      : 'names something that does not exist'

  return `<div data-stx-server-script-error role="alert" style="padding:12px 14px;border:1px solid #f0b4b4;`
    + `border-left-width:4px;background:#fff5f5;color:#7a1f1f;`
    + `font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace">`
    + `<strong style="display:block;margin-bottom:4px">stx: a &lt;script server&gt; ${what}, `
    + `so this component rendered nothing.</strong>`
    + `<span style="display:block;opacity:.85">${escapeForBoundary(sourcePath)}</span>`
    + `<span style="display:block;margin-top:4px">${escapeForBoundary(message)}</span>`
    + `</div>`
}

async function extractServerScriptVariables(output: string, context: Record<string, any>, filePath: string, options?: StxOptions): Promise<string> {
  /*
   * Located with the same quote/comment/regex-aware scan the STRIPPER uses,
   * not with a non-greedy regex (stacksjs/stx#2012).
   *
   * `<script\b([^>]*)>([\s\S]*?)<\/script>` stops at the FIRST `</script>`,
   * and the body is JavaScript, where that string can legally appear inside a
   * literal: `const html = "<script>x</script>"`. Two things then went wrong at
   * once. The body handed to the extractor was truncated, so it did not parse
   * and reported "Unexpected EOF" for a script that is perfectly valid. And the
   * span recorded for the error boundary ended at that same early tag, so
   * splicing the boundary in left the real tail - the rest of the server
   * script's source - sitting in the rendered document as literal page text.
   *
   * Only reachable with boundaries on, which is development only, so the suite
   * never ran it: `showBoundaries` is false under test. Reproduced with
   * NODE_ENV=development.
   */
  const { scanScriptTags } = await importOnce('stx/signal-processing', () => import('./signal-processing'))

  /*
   * Where a failed script was, so its cause can be shown there.
   *
   * Collected rather than spliced in the loop: the regex is iterating `output`
   * by index, and rewriting it underneath would move every later match.
   * Applied last-first afterwards, so the earlier indices stay valid.
   */
  const boundaries: Array<{ index: number, length: number, markup: string }> = []

  // Development only, and never under test, where it would rewrite the output
  // of every suite that renders a deliberately broken script.
  const showBoundaries = !isProduction() && !isTest()

  for (const script of scanScriptTags(output)) {
    const attrs = script.attrs
    if (!scriptAttributes(attrs).has('server'))
      continue

    const { bodyStart } = script
    const closeStart = findScriptBodyEnd(output, bodyStart)
    if (closeStart === -1)
      continue

    const scriptContent = output.slice(bodyStart, closeStart)
    if (!scriptContent.trim())
      continue

    // A view script salvaged into its layout resolves against the view.
    const sourcePath = scriptSourceOf(attrs) ?? filePath
    // The whole element, so a boundary spliced over it replaces the script
    // rather than uncovering its tail.
    const at = { index: script.start, length: closeStart + '</script>'.length - script.start }

    try {
      const { extractVariables } = await importOnce('stx/variable-extractor', () => import('./variable-extractor'))
      /* Layouts and partials extracted here run AFTER the child page's
         `<script server>` has populated context (in render.ts). Passing
         `preserveExisting` means a layout-level stub like
         `const user = { avatarInitials: 'JD' }` no longer clobbers the
         full object the page declared on the same name. */
      await extractVariables(scriptContent, context, sourcePath, {
        preserveExisting: true,
        onFailure: (failure) => {
          // `unknown` is deliberately not reported. A server script reaching
          // for `window`, or building something that only exists in a browser,
          // is classified there, and it is the case the quiet fallback is for:
          // a boundary -- or a failed build -- on every one of those would be
          // wrong on pages that work.
          if (failure.kind === 'unknown')
            return
          /*
           * Carried out to the caller BEFORE the boundary check, because the
           * two have different audiences and only one of them is reading a
           * screen. The boundary is for a developer looking at the page, so it
           * is development-only; this is for whatever built the file, which
           * needs to know in production above all -- that is the configuration
           * the broken page ships from (stacksjs/stx#2035).
           */
          options?.onServerScriptError?.({ sourcePath, kind: failure.kind, message: failure.message })
          if (!showBoundaries)
            return
          boundaries.push({ ...at, markup: serverScriptErrorBoundary(sourcePath, failure.kind, failure.message) })
        },
      })
    }
    catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      errorLogger.log(err, { filePath: sourcePath, phase: 'server-script-extraction' }, 'warning')
      console.warn(`[stx] server <script> extraction failed in ${sourcePath}: ${err.message}`)
      if (showBoundaries)
        boundaries.push({ ...at, markup: serverScriptErrorBoundary(sourcePath, 'unknown', err.message) })
    }
  }

  if (boundaries.length === 0)
    return output

  let result = output
  for (const boundary of boundaries.sort((a, b) => b.index - a.index))
    result = result.slice(0, boundary.index) + boundary.markup + result.slice(boundary.index + boundary.length)

  return result
}

async function interpolateClientScriptExpressions(output: string, context: Record<string, any>, filePath: string): Promise<string> {
  try {
    const { interpolateScriptsInTemplate } = await importOnce('stx/expressions', () => import('./expressions'))
    return interpolateScriptsInTemplate(output, context, { skipServer: true })
  }
  catch (e) {
    const err = e instanceof Error ? e : new Error(String(e))
    errorLogger.log(err, { filePath, phase: 'script-expression-interpolation' }, 'warning')
    console.warn(`[stx] script expression interpolation failed in ${filePath}: ${err.message}`)
    return output
  }
}

// Helper function to process all non-layout directives
// Single-pass 31-bit mask of `@` directive families present in `output` so
// `processOtherDirectives` avoids ~45 redundant full-document `includes('@...')`
// scans per component and page render (#1945).
const AT_ANY = 1 << 0
const AT_JS_TS = 1 << 1
const AT_STREAM = 1 << 2
const AT_LOOP = 1 << 3
const AT_COMP_IMPORT = 1 << 4
const AT_DEFER = 1 << 5
const AT_TELEPORT = 1 << 6
const AT_TRANSITION = 1 << 7
const AT_ERROR_BOUNDARY = 1 << 8
const AT_SUSPENSE = 1 << 9
const AT_ASYNC = 1 << 10
const AT_KEEP_ALIVE = 1 << 11
const AT_VIRTUAL = 1 << 12
const AT_PARTIAL_HYDRATION = 1 << 13
const AT_COMPUTED_WATCH = 1 << 14
const AT_ERROR_VAL = 1 << 15
const AT_HEAD_TITLE_META = 1 << 16
const AT_ROUTE_AUTH_CSRF_METHOD = 1 << 17
const AT_INCLUDES = 1 << 18
const AT_PUSH = 1 << 19
const AT_CONDITIONALS = 1 << 20
const AT_STATUS = 1 << 21
const AT_ISSET_EMPTY = 1 << 22
const AT_ENV = 1 << 23
const AT_FORMS = 1 << 24
const AT_MARKDOWN = 1 << 25
const AT_TRANSLATE = 1 << 26
const AT_A11Y = 1 << 27
const AT_SEO_STRUCTURED = 1 << 28
const AT_JSON_ONCE_MEMO = 1 << 29
const AT_CSP = 1 << 30

function scanAtDirectiveMask(html: string): number {
  let idx = html.indexOf('@')
  if (idx === -1)
    return 0
  let mask = AT_ANY
  while (idx !== -1) {
    const p = idx + 1
    const c1 = html.charCodeAt(p)
    switch (c1) {
      case 84: // T (case-insensitive @transition)
        if ((html.charCodeAt(p + 1) === 82 || html.charCodeAt(p + 1) === 114) && html.slice(p, p + 10).toLowerCase() === 'transition')
          mask |= AT_TRANSITION
        break
      case 97: // a
        if (html.startsWith('async', p)) mask |= AT_ASYNC
        else if (html.startsWith('auth', p)) mask |= AT_ROUTE_AUTH_CSRF_METHOD
        else if (html.startsWith('a11y', p) || html.startsWith('ariaDescribe', p)) mask |= AT_A11Y
        break
      case 99: // c
        if (html.startsWith('component', p)) mask |= AT_COMP_IMPORT
        else if (html.startsWith('client:', p)) mask |= AT_PARTIAL_HYDRATION
        else if (html.startsWith('computed', p)) mask |= AT_COMPUTED_WATCH
        else if (html.startsWith('can', p)) mask |= AT_ROUTE_AUTH_CSRF_METHOD
        else if (html.startsWith('csrf', p)) mask |= AT_ROUTE_AUTH_CSRF_METHOD | AT_FORMS
        else if (html.startsWith('checkbox(', p)) mask |= AT_FORMS
        else if (html.startsWith('csp', p)) mask |= AT_CSP
        break
      case 100: // d
        if (html.startsWith('defer', p)) mask |= AT_DEFER
        else if (html.startsWith('development', p)) mask |= AT_ENV
        break
      case 101: // e
        if (html.startsWith('error', p)) {
          mask |= AT_ERROR_VAL
          if (html.startsWith('errorBoundary', p))
            mask |= AT_ERROR_BOUNDARY
        }
        else if (html.startsWith('each', p)) mask |= AT_INCLUDES
        else if (html.startsWith('empty', p)) mask |= AT_ISSET_EMPTY
        else if (html.startsWith('env', p)) mask |= AT_ENV
        else if (html.startsWith('endform', p)) mask |= AT_FORMS
        break
      case 102: // f
        if (html.startsWith('form(', p)) mask |= AT_FORMS
        else if (html.startsWith('for', p)) mask |= AT_LOOP
        else if (html.startsWith('file(', p)) mask |= AT_FORMS
        break
      case 103: // g
        if (html.startsWith('guest', p)) mask |= AT_ROUTE_AUTH_CSRF_METHOD
        break
      case 104: // h
        if (html.startsWith('hasErrors', p)) mask |= AT_ERROR_VAL
        else if (html.startsWith('head', p)) mask |= AT_HEAD_TITLE_META
        break
      case 105: // i
        if (html.startsWith('import', p)) mask |= AT_COMP_IMPORT
        else if (html.startsWith('infiniteList', p)) mask |= AT_VIRTUAL
        else if (html.startsWith('include', p)) mask |= AT_INCLUDES
        else if (html.startsWith('if', p)) mask |= AT_CONDITIONALS
        else if (html.startsWith('isset', p)) mask |= AT_ISSET_EMPTY
        else if (html.startsWith('input(', p)) mask |= AT_FORMS
        break
      case 106: // j
        if (html.startsWith('json', p)) mask |= AT_JSON_ONCE_MEMO
        else if (html.startsWith('js', p)) mask |= AT_JS_TS
        break
      case 107: // k
        if (html.startsWith('keepAlive', p)) mask |= AT_KEEP_ALIVE
        break
      case 108: // l
        if (html.startsWith('label(', p)) mask |= AT_FORMS
        break
      case 109: // m
        if (html.startsWith('meta', p)) mask |= AT_HEAD_TITLE_META
        else if (html.startsWith('method', p)) mask |= AT_ROUTE_AUTH_CSRF_METHOD | (html.charCodeAt(p + 6) === 40 ? AT_FORMS : 0)
        else if (html.startsWith('markdown', p)) mask |= AT_MARKDOWN
        else if (html.startsWith('memo', p)) mask |= AT_JSON_ONCE_MEMO
        break
      case 111: // o
        if (html.startsWith('once', p)) mask |= AT_INCLUDES | AT_JSON_ONCE_MEMO
        break
      case 112: // p
        if (html.startsWith('partial', p)) mask |= AT_INCLUDES
        else if (html.startsWith('push', p)) mask |= AT_PUSH
        else if (html.startsWith('production', p)) mask |= AT_ENV
        break
      case 114: // r
        if (html.startsWith('route', p)) mask |= AT_ROUTE_AUTH_CSRF_METHOD
        else if (html.startsWith('radio(', p)) mask |= AT_FORMS
        break
      case 115: // s
        if (html.startsWith('stream', p)) mask |= AT_STREAM
        else if (html.startsWith('suspense', p)) mask |= AT_SUSPENSE
        else if (html.startsWith('static', p)) mask |= AT_PARTIAL_HYDRATION
        else if (html.startsWith('switch', p)) mask |= AT_CONDITIONALS
        else if (html.startsWith('status', p)) mask |= AT_STATUS
        else if (html.startsWith('staging', p)) mask |= AT_ENV
        else if (html.startsWith('select(', p)) mask |= AT_FORMS
        else if (html.startsWith('screenReader', p)) mask |= AT_A11Y
        else if (html.startsWith('structuredData', p) || html.startsWith('seo', p)) mask |= AT_SEO_STRUCTURED
        break
      case 116: // t
        if (html.startsWith('ts', p)) mask |= AT_JS_TS
        else if (html.startsWith('teleport', p)) mask |= AT_TELEPORT
        else if (html.startsWith('transition', p) || ((html.charCodeAt(p + 1) === 82 || html.charCodeAt(p + 1) === 114) && html.slice(p, p + 10).toLowerCase() === 'transition')) mask |= AT_TRANSITION
        else if (html.startsWith('title', p)) mask |= AT_HEAD_TITLE_META
        else if (html.startsWith('testing', p)) mask |= AT_ENV
        else if (html.startsWith('textarea(', p)) mask |= AT_FORMS
        else if (html.startsWith('translate', p) || html.startsWith('t(', p) || html.startsWith('t (', p)) mask |= AT_TRANSLATE
        break
      case 117: // u
        if (html.startsWith('unless', p)) mask |= AT_CONDITIONALS
        break
      case 118: // v
        if (html.startsWith('virtual', p)) mask |= AT_VIRTUAL
        break
      case 119: // w
        if (html.startsWith('while', p)) mask |= AT_LOOP
        else if (html.startsWith('watch', p)) mask |= AT_COMPUTED_WATCH
        break
    }
    idx = html.indexOf('@', p)
  }
  return mask
}

async function processOtherDirectives(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
  pendingHtmlComments?: string[],
): Promise<string> {
  let output = template
  if (shouldYieldDuringRendering()) await yieldDuringRendering()

  // Use opts as alias for options (consistent with processDirectivesInternal)
  const opts = options

  // Extract variables from <script server> tags (SFC support)
  // Only scripts with explicit 'server' attribute are executed server-side
  // All other scripts (no attribute, 'client', 'type="module"', 'src=') are client-side
  if (output.includes('<') && /<script\b/i.test(output))
    output = await extractServerScriptVariables(output, context, filePath, options)

  let atMask = scanAtDirectiveMask(output)
  const refreshAtMask = (prev: string): void => {
    if (output !== prev)
      atMask = scanAtDirectiveMask(output)
  }

  // Process JS/TS directives FIRST - these define variables needed by other directives
  // These execute server-side code and populate the context with variables
  if ((atMask & AT_JS_TS) !== 0) {
    const prev = output
    if (output.includes('@js'))
      output = await processJsDirectives(output, context, filePath)
    if (output.includes('@ts'))
      output = await processTsDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Interpolate server-side {{ expr }} / {!! expr !!} inside every non-server
  // <script> body (client / signals / bare) so pages can splice server data
  // into client code: `const PRICE = {{ car.price }}` → `const PRICE = 89`.
  if (output.includes('<') && /<script\b/i.test(output)) {
    const prev = output
    output = await interpolateClientScriptExpressions(output, context, filePath)
    refreshAtMask(prev)
  }
  if (shouldYieldDuringRendering()) await yieldDuringRendering()

  // Process custom directives (every custom directive is anchored on `@`)
  if (opts.customDirectives?.length && (atMask & AT_ANY) !== 0) {
    const prev = output
    output = await processCustomDirectives(output, context, filePath, opts)
    refreshAtMask(prev)
  }

  // For templates that use signals, convert @if/@for directive blocks to attribute-style
  // MUST run BEFORE processLoops/processConditionals so signal loops aren't evaluated server-side
  // Pass context so loops referencing server-side data are kept for server-side processing
  const hasSignalScript = usesSignalsInScript(output)
  // Web components have already extracted their setup script at this point.
  const componentSignals = !opts._nativeHostAttrs && Array.isArray(context.__stx_client_signal_names)
    ? context.__stx_client_signal_names as string[]
    : []
  if (hasSignalScript || componentSignals.length > 0) {
    const prev = output
    if ((atMask & AT_CONDITIONALS) !== 0)
      output = convertSignalDirectivesToAttributes(output, context, componentSignals)
    if (hasSignalScript) {
      if ((atMask & AT_LOOP) !== 0)
        output = convertSignalLoopsToAttributes(output, context)
      // And the reverse: a `:for` written directly over `<script server>` data
      // becomes a server loop, instead of reaching the client and rendering zero
      // rows against a scope that never held the name (#2051).
      output = convertServerLoopAttributesToDirectives(output, context)
    }
    refreshAtMask(prev)
  }

  // Pre-eval literal `:if` / `:show` (stacksjs/stx#1739 Phase A) — dead
  // branches like `:if="false"` (feature flags, debug-only blocks) no
  // longer ship to the client.
  if (output.includes('<') && (output.includes(':if') || output.includes(':show') || output.includes('x-if') || output.includes('x-show'))) {
    const prev = output
    output = preEvalLiteralReactiveIfs(output)
    refreshAtMask(prev)
  }
  if (shouldYieldDuringRendering()) await yieldDuringRendering()

  // Streaming SSR (#1746 Phase 3): extract @stream(...) boundaries BEFORE loops/
  // expressions so each boundary's inner template is captured raw.
  if ((atMask & AT_STREAM) !== 0) {
    const prev = output
    const { processStreamDirectives } = getLoadedModule<typeof import('./streaming')>('stx/streaming')
      ?? await importOnce('stx/streaming', () => import('./streaming'))
    output = processStreamDirectives(output, context)
    refreshAtMask(prev)
  }

  // Process loops FIRST - BEFORE components so that loop variables are evaluated
  // when components are processed, not after components have already been expanded.
  if ((atMask & AT_LOOP) !== 0) {
    const prev = output
    output = await processLoopsAsync(output, context, filePath, opts, true)
    refreshAtMask(prev)
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
  }

  // Dynamic components FIRST (#1817).
  if (output.includes('<') && /<component\s/i.test(output)) {
    const prev = output
    output = await processDynamicComponents(output, context, filePath, opts, dependencies)
    refreshAtMask(prev)
  }

  // Process all components: @import, @component, custom elements, builtins
  if (output.includes('<') || (atMask & AT_COMP_IMPORT) !== 0) {
    const prev = output
    output = await processComponents(output, context, filePath, opts, dependencies)
    refreshAtMask(prev)
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
  }

  // Process animations and transitions
  if (opts.animation?.enabled !== false
    && ((atMask & AT_ANY) !== 0 || output.includes('stx-') || output.includes('data-animate') || (filePath.includes('test') && filePath.includes('animation')))) {
    const prev = output
    output = processAnimationDirectives(output, context, filePath, opts)
    refreshAtMask(prev)
  }

  // Process defer directives (@defer for lazy loading)
  if ((atMask & AT_DEFER) !== 0) {
    const prev = output
    const { processDeferDirectives } = getLoadedModule<typeof import('./defer')>('stx/defer')
      ?? await importOnce('stx/defer', () => import('./defer'))
    output = processDeferDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process teleport directives (@teleport for DOM portals)
  if ((atMask & AT_TELEPORT) !== 0) {
    const prev = output
    const { processTeleportDirectives } = getLoadedModule<typeof import('./teleport')>('stx/teleport')
      ?? await importOnce('stx/teleport', () => import('./teleport'))
    output = processTeleportDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process transition directives (@transition(...) and @transition.<name>="...")
  if ((atMask & AT_TRANSITION) !== 0) {
    const prev = output
    const { processTransitionDirectives, processTransitionAttributes } = getLoadedModule<typeof import('./transitions')>('stx/transitions')
      ?? await importOnce('stx/transitions', () => import('./transitions'))
    output = processTransitionDirectives(output, context, filePath)
    if (output.includes('<'))
      output = processTransitionAttributes(output)
    refreshAtMask(prev)
  }

  // Process error boundary directives (@errorBoundary for graceful error handling)
  if ((atMask & AT_ERROR_BOUNDARY) !== 0 || output.includes('stx-render-failed')) {
    const prev = output
    const { processErrorBoundaryDirectives, stripRenderFailedMarkers } = getLoadedModule<typeof import('./error-boundaries')>('stx/error-boundaries')
      ?? await importOnce('stx/error-boundaries', () => import('./error-boundaries'))
    if ((atMask & AT_ERROR_BOUNDARY) !== 0)
      output = processErrorBoundaryDirectives(output, context, filePath)
    output = stripRenderFailedMarkers(output)
    refreshAtMask(prev)
  }

  // Process suspense directives (@suspense for coordinating async loading)
  if ((atMask & AT_SUSPENSE) !== 0) {
    const prev = output
    const { processSuspenseDirectives } = getLoadedModule<typeof import('./suspense')>('stx/suspense')
      ?? await importOnce('stx/suspense', () => import('./suspense'))
    output = processSuspenseDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process async component directives (@async for lazy loading)
  if ((atMask & AT_ASYNC) !== 0) {
    const prev = output
    const { processAsyncDirectives } = getLoadedModule<typeof import('./async-components')>('stx/async-components')
      ?? await importOnce('stx/async-components', () => import('./async-components'))
    output = processAsyncDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process keep-alive directives (@keepAlive for caching component state)
  if ((atMask & AT_KEEP_ALIVE) !== 0) {
    const prev = output
    const { processKeepAliveDirectives } = getLoadedModule<typeof import('./keep-alive')>('stx/keep-alive')
      ?? await importOnce('stx/keep-alive', () => import('./keep-alive'))
    output = processKeepAliveDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process virtual scrolling directives (@virtualList, @virtualGrid, @infiniteList)
  if ((atMask & AT_VIRTUAL) !== 0) {
    const prev = output
    const { processVirtualListDirectives, processVirtualGridDirectives, processInfiniteListDirectives } = getLoadedModule<typeof import('./virtual-scrolling')>('stx/virtual-scrolling')
      ?? await importOnce('stx/virtual-scrolling', () => import('./virtual-scrolling'))
    output = processVirtualListDirectives(output, context, filePath)
    output = processVirtualGridDirectives(output, context, filePath)
    output = processInfiniteListDirectives(output, context, filePath)
    refreshAtMask(prev)
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
  }

  // Process partial hydration directives (@client:load, @client:idle, @client:visible, etc.)
  if ((atMask & AT_PARTIAL_HYDRATION) !== 0) {
    const prev = output
    const { processPartialHydrationDirectives, processStaticDirectives } = getLoadedModule<typeof import('./partial-hydration')>('stx/partial-hydration')
      ?? await importOnce('stx/partial-hydration', () => import('./partial-hydration'))
    output = processPartialHydrationDirectives(output, context, filePath)
    output = processStaticDirectives(output)
    refreshAtMask(prev)
  }

  // Process computed directives (@computed, @watch)
  if ((atMask & AT_COMPUTED_WATCH) !== 0) {
    const prev = output
    const { processComputedDirectives, processWatchDirectives } = getLoadedModule<typeof import('./computed')>('stx/computed')
      ?? await importOnce('stx/computed', () => import('./computed'))
    output = processComputedDirectives(output, context, filePath)
    output = processWatchDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process form validation directives (@error, @errors, @hasErrors)
  if ((atMask & AT_ERROR_VAL) !== 0) {
    const prev = output
    const { processFormValidationDirectives } = getLoadedModule<typeof import('./forms-validation')>('stx/forms-validation')
      ?? await importOnce('stx/forms-validation', () => import('./forms-validation'))
    output = processFormValidationDirectives(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process head directives (@head, @title, @meta)
  if (!context.__stx_head_preset && !context.__stx_runtime_head) {
    resetHead()
  }
  let headResult = { content: output, headContent: '' }
  if ((atMask & AT_HEAD_TITLE_META) !== 0) {
    const prev = output
    if (output.includes('@head')) {
      headResult = processHeadDirective(output)
      output = headResult.content
      if (headResult.headContent) {
        context.__stx_head_raw = `${(context.__stx_head_raw as string) || ''}${headResult.headContent}\n`
      }
    }
    if (output.includes('@title'))
      output = processTitleDirective(output, context)
    if (output.includes('@meta'))
      output = processMetaDirective(output, context, filePath)
    refreshAtMask(prev)
  }

  // Process route / auth / csrf / method directives
  if ((atMask & AT_ROUTE_AUTH_CSRF_METHOD) !== 0) {
    const prev = output
    output = processRouteDirectives(output)
    output = processAuthDirectives(output, context)
    output = processCsrfDirectives(output)
    output = processMethodDirectives(output)
    refreshAtMask(prev)
  }

  // Process includes (@include, @partial, @once, @each, etc.)
  if ((atMask & AT_INCLUDES) !== 0) {
    const beforeIncludes = output
    output = await processIncludes(output, context, filePath, opts, dependencies)
    if (output !== beforeIncludes) {
      atMask = scanAtDirectiveMask(output)
      if (output.includes('<') || (atMask & AT_COMP_IMPORT) !== 0) {
        // Second component pass — catch components introduced by @include (e.g. StxLink in sidebar partials)
        const prev = output
        output = await processComponents(output, context, filePath, opts, dependencies)
        refreshAtMask(prev)
        if (shouldYieldDuringRendering()) await yieldDuringRendering()
      }
    }
  }

  // Strip any `@push(...) ... @endpush` markers that survived past include resolution.
  if ((atMask & AT_PUSH) !== 0) {
    const prev = output
    output = output.replace(/@push\s*\(\s*['"][^'"]+['"]\s*\)[\s\S]*?@endpush/g, '')
    refreshAtMask(prev)
  }

  // Process @ref attributes for DOM references
  // Must run AFTER processIncludes so ref= attributes in partials/components are transformed
  if (output.includes('ref="'))
    output = processRefAttributes(output)

  // Process conditionals (@if, @unless, etc.) - AFTER loops to allow loop variables in scope
  if ((atMask & (AT_CONDITIONALS | AT_ISSET_EMPTY | AT_ENV | AT_ROUTE_AUTH_CSRF_METHOD)) !== 0) {
    const prev = output
    output = processConditionals(output, context, filePath)
    refreshAtMask(prev)
  }
  if (context.__stxProcessingDepth === 1)
    output = reportDeferredLoopWarnings(output)
  if (shouldYieldDuringRendering()) await yieldDuringRendering()

  // A server branch can remove the first component instance. Hoist shared
  // definitions only after those branches are resolved.
  if (context.__stxProcessingDepth === 1) {
    const prev = output
    const earlyDeferredStyles = opts.emitStaticFragments ? true : opts.serveDeferredFragments ? 'named' : false
    const duplicateStyleEdits = !opts.middleware?.length && output.includes('<style')
      ? findDuplicateBodyStyleRanges(output, earlyDeferredStyles).map(range => ({
          start: range.start,
          end: range.end,
          replacement: '',
        }))
      : undefined
    output = injectComponentClientFactories(
      output,
      context,
      !opts._nativeHostAttrs && minifiesClientCode(opts.buildMode, opts.minifyClient),
      opts.emitStaticFragments || opts.serveDeferredFragments,
      duplicateStyleEdits,
      sharedClientScripts(context),
    )
    refreshAtMask(prev)
  }

  if ((atMask & AT_ANY) !== 0) {
    if ((atMask & AT_STATUS) !== 0) {
      const prev = output
      output = processStatusDirective(output, context, { filePath, buildMode: opts.buildMode })
      refreshAtMask(prev)
    }
    if ((atMask & AT_ISSET_EMPTY) !== 0) {
      const prev = output
      output = processIssetEmptyDirectives(output, context)
      refreshAtMask(prev)
    }
    if ((atMask & AT_ENV) !== 0) {
      const prev = output
      output = processEnvDirective(output, context)
      refreshAtMask(prev)
    }
    if ((atMask & AT_FORMS) !== 0) {
      const prev = output
      output = processBasicFormDirectives(output, context)
      output = processFormInputDirectives(output, context)
      refreshAtMask(prev)
    }
    if ((atMask & AT_ERROR_VAL) !== 0) {
      const prev = output
      output = processErrorDirective(output, context)
      refreshAtMask(prev)
    }
    if ((atMask & AT_MARKDOWN) !== 0) {
      const prev = output
      output = await processMarkdownFileDirectives(output, context, filePath, opts)
      output = await processMarkdownDirectives(output, context, filePath)
      refreshAtMask(prev)
    }
    if ((atMask & AT_TRANSLATE) !== 0) {
      const prev = output
      output = await processTranslateDirective(output, context, filePath, opts)
      refreshAtMask(prev)
    }
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
    if ((atMask & AT_A11Y) !== 0) {
      const prev = output
      output = processA11yDirectives(output, context, filePath, opts)
      refreshAtMask(prev)
    }
    if ((atMask & AT_HEAD_TITLE_META) !== 0) {
      const prev = output
      output = processMetaDirectives(output, context, filePath, opts)
      refreshAtMask(prev)
    }
    if ((atMask & AT_SEO_STRUCTURED) !== 0) {
      const prev = output
      output = processStructuredData(output, context, filePath)
      output = processSeoDirective(output, context, filePath, opts)
      refreshAtMask(prev)
    }
    if ((atMask & AT_JSON_ONCE_MEMO) !== 0) {
      const prev = output
      output = processJsonDirective(output, context)
      output = processOnceDirective(output)
      output = processMemoDirective(output)
      refreshAtMask(prev)
    }
    if (!opts.skipEventDirectives && (atMask & AT_ANY) !== 0 && output.includes('<')) {
      output = processEventDirectives(output, context, filePath)
    }
  }

  // CSP directives also mint `context.cspNonce` when nonce-based CSP is
  // enabled, even for templates without `@` directives.
  if ((atMask & AT_CSP) !== 0 || (opts.csp?.enabled && opts.csp.useNonce))
    output = processCspDirectives(output, context, filePath, opts)

  // Process reactive directives (x-data, x-model, x-show, etc.) - Alpine-style reactivity
  if (output.includes('<')) {
    output = processReactiveDirectives(output, context, filePath, options.skipSignalsRuntime === true && Number(context.__stxProcessingDepth) > 0)
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
  }

  // Dev warning: detect mixing of Alpine-style (x-data) and signals (state/derived/effect)
  if (opts.debug) {
    const hasXData = /\bx-data\s*=/.test(output)
    const hasSignals = hasSignalsSyntax(template)
    if (hasXData && hasSignals) {
      console.warn(
        `[stx] ${filePath}: Template mixes Alpine-style (x-data) and signals (state/derived/effect) reactivity.\n`
        + `  Both work on the same page, but they manage separate scopes.\n`
        + `  Prefer signals (state/derived/effect) for new components.`,
      )
    }
  }

  // Resolve server-side :attr="expr" bindings (e.g., :src, :href, :class, :disabled)
  if (output.includes('<') && output.includes(':'))
    output = processServerBindings(output, context)

  // Process expressions now (delayed to allow other directives to generate expressions)
  if (output.includes('{{') || output.includes('{!!')) {
    if (output.length < 32768) {
      output = processExpressions(output, context, filePath)
    }
    else {
      output = await processExpressionsChunked(output, context, filePath)
    }
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
  }

  // Add x-cloak to elements containing unresolved {{ }} expressions and/or
  // reactive conditional directives (:if, :show, :for, x-if, x-show, x-for).
  // Fuse both passes into one splice rebuild whenever legacy `$store.prop`
  // template bindings are absent (#1945).
  if (output.includes('<')) {
    const hasMustache = output.includes('{{')
    const needsTemplateBindings = hasMustache && output.includes('$') && /\{\{[^}]*\$\w/.test(output) && /\$\w+\./.test(output)
    const hasConditionalCloak = (output.includes(':') || output.includes('@') || output.includes('x-')) && CONDITIONAL_CLOAK_PRECHECK_RE.test(output)
    if (needsTemplateBindings) {
      output = addCloakToUnresolvedExpressions(output)
      output = processTemplateBindings(output)
      if ((output.includes(':') || output.includes('@') || output.includes('x-')) && CONDITIONAL_CLOAK_PRECHECK_RE.test(output))
        output = addCloakToConditionalDirectives(output)
    }
    else if (hasMustache || hasConditionalCloak) {
      output = addCloakDirectives(output, hasMustache, hasConditionalCloak)
    }
  }

  // Process x-element directives (x-data, x-model, x-text, etc.)
  // Guard on `x-data` / existing x-element runtime instead of `x-`, which matched
  // `x-cloak` and utility classes like `px-4`/`mx-auto` on every page (#1945).
  if (output.includes('x-data') || output.includes('data-stx-x-element-runtime')) {
    const { processXElementDirectives } = getLoadedModule<typeof import('./x-element')>('stx/x-element')
      ?? await importOnce('stx/x-element', () => import('./x-element'))
    output = processXElementDirectives(output)
  }

  // Process STX signals for reactive UI (state, derived, effect, :if, :for, :model, etc.)
  const pageFilePath = (context.__originalFilePath as string | undefined) || filePath
  const hasOutputTags = output.includes('<')
  const hasOutputScripts = hasOutputTags && (output.includes('<script') || output.includes('<SCRIPT'))
  const serverData = hasOutputScripts ? extractBridgeData(context as Record<string, unknown>) : undefined
  const authoredBodies = context.__stxProcessingDepth === 1
    ? context.__stx_authored_page_scripts as Set<string> | undefined
    : undefined
  let pendingEndEdits: RuntimeDocumentEdit[] | null = null
  const pendingSignalState: { removedStarts: ReadonlySet<number> | null } = { removedStarts: null }
  const flushPendingEndEdits = (): void => {
    if (pendingEndEdits !== null && pendingEndEdits.length > 0)
      output = applyRuntimeEdits(output, pendingEndEdits)
    pendingEndEdits = null
    pendingSignalState.removedStarts = null
  }
  const deferSignalsRuntime = context.__stxProcessingDepth === 1 && context.__stx_defer_signals_runtime === true
    ? {
        markPending: () => { context.__stx_pending_signals_runtime = true },
        collectEdits: (edits: RuntimeDocumentEdit[], removedStarts?: ReadonlySet<number>) => {
          if (edits.length > 0) {
            pendingEndEdits = pendingEndEdits === null ? edits.slice() : pendingEndEdits.concat(edits)
            if (removedStarts && removedStarts.size > 0)
              pendingSignalState.removedStarts = removedStarts
          }
        },
      }
    : undefined
  if (hasOutputTags) {
    output = await processSignals(output, opts, pageFilePath, serverData, authoredBodies && {
      authoredBodies,
      collectSource(source) { context.__stx_shared_page_setup = source },
    }, deferSignalsRuntime)
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
  }

  // Apply persisted appearance after signal analysis
  if (output.includes('@appearanceBootstrap')) {
    flushPendingEndEdits()
    output = processAppearanceBootstrapDirective(output, context)
  }

  // Run post-processing middleware
  if (opts.middleware?.length) {
    flushPendingEndEdits()
    output = await runPostProcessingMiddleware(output, context, filePath, opts)
    if (shouldYieldDuringRendering()) await yieldDuringRendering()
  }

  // Auto-discover .webp/.avif siblings next to plain <img src="*.jpg|png">
  // refs and wrap them in <picture>. Opt-in via media.image.autoSiblings —
  // off by default because every render adds an FS stat call per <img>.
  if (opts.media?.image?.autoSiblings) {
    flushPendingEndEdits()
    const publicDir = opts.publicDir || 'public'
    const { rewriteImagesWithSiblings } = await importOnce('stx/image-optimization/auto-sibling', () => import('./image-optimization/auto-sibling'))
    output = await rewriteImagesWithSiblings(output, { publicDir })
  }

  // Auto-inject SEO tags if enabled. When `<head` is absent or head injections
  // are staged with `<title>` already present, `injectSeoTags` leaves `output`
  // untouched so deferred signal/client-script/comment edits stay fused (#1945).
  if (opts.seo?.enabled) {
    if (
      pendingEndEdits !== null
      && context.__stx_seo_staged !== true
      && opts.skipDefaultSeoTags !== true
      && (output.includes('<head>') || output.includes('<head '))
      && (!context.__stx_head_injections || (!output.includes('<title>') && !output.includes('</title>')))
    ) {
      flushPendingEndEdits()
    }
    output = injectSeoTags(output, context, opts)
  }

  // Insert head HTML into the document, creating a <head> when the rendered
  // output has none. A page built through a named layout (and/or an app shell)
  // can emit `<html><body>…` with no <head> at all — once that happens, head
  // meta registered via useHead/useSeoMeta used to be dropped server-side and
  // only applied on the client, which SEO/social crawlers never see. Creating
  // the <head> here makes that meta server-rendered.
  const injectIntoHead = (html: string, snippet: string, replaceExistingTitle = true): string => {
    if (!snippet)
      return html

    // A named layout may already own a fallback <title> while the page adds a
    // higher-precedence @title()/useHead() value. Appending another title to
    // the end of <head> is not enough because browsers use the first one.
    // Replace the layout fallback and remove the incoming title from the
    // remaining snippet so every document still has exactly one.
    const incomingTitle = snippet.match(/<title\b[^>]*>[\s\S]*?<\/title>/i)
    // SVG titles belong to body artwork. A layout fragment may contain one
    // before a document head exists, so search only the actual head region.
    const existingHead = /<head\b[^>]*>[\s\S]*?(?:<\/head\s*>|<body\b|$)/i.exec(html)
    const existingTitle = existingHead ? /<title\b[^>]*>[\s\S]*?<\/title>/i.exec(existingHead[0]) : null
    if (incomingTitle && existingHead && existingTitle) {
      if (replaceExistingTitle) {
        const start = existingHead.index + existingTitle.index
        html = html.slice(0, start) + incomingTitle[0] + html.slice(start + existingTitle[0].length)
      }
      snippet = snippet.replace(incomingTitle[0], '').trim()
      if (!snippet)
        return html
    }

    if (/<\/head>/i.test(html))
      return insertBeforeHeadClose(html, snippet)
    if (/<head\b[^>]*>/i.test(html))
      return html.replace(/(<head\b[^>]*>)/i, `$1\n${snippet}`)
    // Full HTML document with no <head> — e.g. a named layout that emitted
    // `<html><body>…` and dropped its head. Create one right after <html …>.
    // We only do this when an <html> shell is already present; bare fragments
    // are left untouched so the auto-shell path builds their head itself
    // (otherwise we'd double the <title> — see per-page-head #1756).
    if (/<html\b[^>]*>/i.test(html))
      return html.replace(/(<html\b[^>]*>)/i, `$1\n<head>\n${snippet}\n</head>`)
    return html
  }

  // Inject rendered head content from useHead/useSeoMeta calls. A render
  // context explicitly owns its head state, including an intentionally empty
  // config, so it must never fall back to another request's global state.
  const contextHead = context.__stx_runtime_head as any
  const headConfig = contextHead ?? getHeadStatic()
  if (headConfig.title || headConfig.meta?.length || headConfig.link?.length) {
    const renderedHead = renderHead(headConfig)
    if (renderedHead) {
      flushPendingEndEdits()
      output = injectIntoHead(output, renderedHead)
    }
  }

  // Also inject head content from @head directive blocks
  if (headResult.headContent) {
    flushPendingEndEdits()
    output = injectIntoHead(output, headResult.headContent, !headConfig.title)
  }

  // Auto-inject CSP meta tag if enabled
  if (opts.csp?.enabled && opts.csp.addMetaTag) {
    flushPendingEndEdits()
    output = injectCspMetaTag(output, opts.csp as any, context)
  }

  // Auto-inject analytics if enabled (an AnalyticsHQ driver is on unless switched off)
  if (analyticsRequested(opts.analytics)) {
    flushPendingEndEdits()
    output = injectAnalytics(output, opts)
  }

  // Auto-inject heatmap tracking if enabled
  if (opts.heatmap?.enabled) {
    flushPendingEndEdits()
    output = injectHeatmap(output, opts)
  }

  // Auto-inject PWA tags if enabled
  if (opts.pwa?.enabled && opts.pwa.autoInject !== false) {
    flushPendingEndEdits()
    const { injectPwaTags } = getLoadedModule<typeof import('./pwa/inject')>('stx/pwa/inject')
      ?? await importOnce('stx/pwa/inject', () => import('./pwa/inject'))
    output = injectPwaTags(output, opts)
  }

  const hasScripts = output.includes('<') && /<script\b/i.test(output)

  // Auto-inject STX lifecycle runtime if client scripts use STX APIs
  // This provides window.STX with useRefs, el, onKey, activeElement, escapeHtml, etc.
  if (hasScripts && output.includes('STX.')) {
    flushPendingEndEdits()
    const hasClientScripts = /<script\b(?![^>]*\bserver\b)[^>]*>[\s\S]*?<\/script>/i.test(output)
    const hasStxUsage = /\bSTX\.\w+/.test(output)
    const alreadyHasRuntime = /window\.STX\s*=/.test(output)

    if (hasClientScripts && hasStxUsage && !alreadyHasRuntime) {
      const runtimeCode = generateLifecycleRuntime()
      const runtimeScript = `<script data-stx-scoped data-stx-run="once">\n${runtimeCode}\n</script>`

      // Inject in head before other scripts, or at start of body
      if (output.includes('</head>')) {
        const headEndPos = headCloseIndex(output)
        const headSection = output.slice(0, headEndPos)
        const firstScriptPos = headSection.indexOf('<script')

        if (firstScriptPos !== -1) {
          const before = output.slice(0, firstScriptPos)
          const after = output.slice(firstScriptPos)
          output = before + runtimeScript + '\n' + after
        }
        else {
          output = insertBeforeHeadClose(output, runtimeScript)
        }
      }
      else if (output.includes('<body')) {
        output = output.replace(/<body([^>]*)>/, `<body$1>\n${runtimeScript}`)
      }
      else {
        output = runtimeScript + '\n' + output
      }
    }
  }

  // Strip server-only scripts (marked with 'server' attribute).
  if (hasScripts) {
    const serverRemoveRanges: { start: number, end: number }[] = []
    for (const script of scanScriptTags(output)) {
      if (!scriptAttributes(script.attrs).has('server'))
        continue

      const { bodyStart } = script
      const closeStart = findScriptBodyEnd(output, bodyStart)
      if (closeStart === -1)
        continue

      let rangeEnd = closeStart + '</script>'.length
      // Also consume trailing whitespace
      while (rangeEnd < output.length && /\s/.test(output[rangeEnd])) rangeEnd++
      serverRemoveRanges.push({ start: script.start, end: rangeEnd })
    }
    if (serverRemoveRanges.length > 0) {
      if (pendingEndEdits === null)
        pendingEndEdits = []
      for (let ri = 0; ri < serverRemoveRanges.length; ri++) {
        const { start, end } = serverRemoveRanges[ri]
        pendingEndEdits.push({ start, end, text: '' })
      }
    }
  }

  // Process <style scoped> blocks: scope CSS selectors and add scope attributes to elements
  if (output.includes('<') && /<style\b/i.test(output)) {
    if (pendingEndEdits !== null && /<style\s+[^>]*scoped/i.test(output))
      flushPendingEndEdits()
    const scopedResult = processScopedStyles(output, filePath)
    if (scopedResult.hasScoped) {
      output = scopedResult.html
    }
  }

  // Transform client <script> blocks: resolve @stores imports, inject event
  // bindings into the script scope, and auto-wrap in a scoped IIFE.
  const eventBindings = (context.__stx_event_bindings || []) as import('./events').ParsedEvent[]
  let clientScriptsTransformed = false
  if (hasScripts) {
    const clientScriptMatches: { start: number, end: number, attrs: string, content: string }[] = []
    const hasColonDirectives = /\s:[a-z][\w.-]*\s*=/.test(output)
    for (const s of scanScriptTags(output, {
      skipAttrs: /\bsrc\s*=|(?:^|\s)stx-inline(?:\s|=|$)|\bdata-stx-inlined\b|\bdata-stx-scoped\b|\bdata-stx-router\b|\btype\s*=\s*["'](?!(?:text\/javascript|application\/javascript|module)["'])[^"']*["']/,
    })) {
      if (pendingSignalState.removedStarts?.has(s.start))
        continue
      if (scriptAttributes(s.attrs).has('server'))
        continue
      clientScriptMatches.push({ start: s.start, end: s.end, attrs: s.attrs, content: s.body })
    }

    if (clientScriptMatches.length > 0) {
      if (pendingEndEdits === null)
        pendingEndEdits = []
      for (const { start, end, attrs, content } of clientScriptMatches) {
        clientScriptsTransformed = true
        validateClientScript(content, filePath, options.strict, context.__originalFilePath as string | undefined)
        // The page's own path: a page in a layout is composed under the layout's, and its imports are relative to the page.
        const scriptResult = await processClientScript(content, { eventBindings, attrs, hasColonDirectives, templateContent: template, filePath: pageFilePath, projectRoot: process.cwd(), production: minifiesClientCode(options.buildMode, options.minifyClient), serverData })
        pendingEndEdits.push({ start, end, text: scriptResult })
      }
    }
  }
  if (clientScriptsTransformed) {
    context.__stx_event_bindings = []
  }

  // Event bindings nobody consumed.
  if (!clientScriptsTransformed && context.__stxProcessingDepth === 1) {
    const orphaned = (context.__stx_event_bindings || []) as import('./events').ParsedEvent[]
    if (orphaned.length > 0) {
      flushPendingEndEdits()
      const script = generateRuntimeScript(orphaned)
      if (script) {
        const bodyIdx = bodyCloseIndex(output)
        output = bodyIdx === -1 ? output + script : output.slice(0, bodyIdx) + script + '\n' + output.slice(bodyIdx)
      }
      context.__stx_event_bindings = []
    }
  }

  if (output.includes('<') && !opts.skipSignalsRuntime && !context.__stx_pending_signals_runtime) {
    flushPendingEndEdits()
    if (!pageShipsSignalsRuntime(output) && outputNeedsSignalsRuntime(output)) {
      if (context.__stxProcessingDepth === 1 && context.__stx_defer_signals_runtime === true)
        context.__stx_pending_signals_runtime = true
      else
        output = await injectSignalsRuntime(output, opts)
    }
  }

  // Same question, asked of the same finished output: `x-tooltip` had a complete
  // runtime that nothing ever called, so the attribute shipped and no tooltip
  // appeared (#1922). Before the nonce pass below, so CSP still covers it.
  if (output.includes('x-tooltip') || (pendingEndEdits !== null && pendingEndEdits.some(e => e.text.includes('x-tooltip')))) {
    flushPendingEndEdits()
    output = injectTooltipRuntime(output)
  }

  // Nonces must be applied last. Compiler-owned runtime, scoped, analytics,
  // and appearance scripts may be introduced after @csp was processed.
  if (opts.csp?.enabled && opts.csp.useNonce && typeof context.cspNonce === 'string') {
    flushPendingEndEdits()
    output = addNonceToInlineContent(output, context.cspNonce)
  }

  // Fuse deferred signal setup edits, transformed client scripts, and masked
  // HTML comment restoration into one single forward rebuild instead of three
  // consecutive full-document copies (#1945).
  if (pendingEndEdits !== null && pendingEndEdits.length > 0) {
    if (pendingHtmlComments && pendingHtmlComments.length > 0) {
      const COMMENT_PREFIX = '\x00STX_HTML_COMMENT_'
      for (let i = 0; i < pendingEndEdits.length; i++) {
        const edit = pendingEndEdits[i]!
        if (edit.text.includes(COMMENT_PREFIX)) {
          edit.text = edit.text.replace(/\x00STX_HTML_COMMENT_(\d+)\x00/g, (_, idx) => pendingHtmlComments[Number(idx)] ?? '')
        }
      }
      let pos = output.indexOf(COMMENT_PREFIX)
      while (pos !== -1) {
        const end = output.indexOf('\x00', pos + COMMENT_PREFIX.length)
        if (end === -1)
          break
        const idx = Number(output.slice(pos + COMMENT_PREFIX.length, end))
        if (Number.isInteger(idx)) {
          // Skip placeholders inside a range replaced by a script edit.
          let insideEdit = false
          for (let ei = 0; ei < pendingEndEdits.length; ei++) {
            const e = pendingEndEdits[ei]!
            if (e.end > e.start && pos >= e.start && end + 1 <= e.end) {
              insideEdit = true
              break
            }
          }
          if (!insideEdit)
            pendingEndEdits.push({ start: pos, end: end + 1, text: pendingHtmlComments[idx] ?? '' })
        }
        pos = output.indexOf(COMMENT_PREFIX, end + 1)
      }
      pendingHtmlComments.length = 0
    }
    flushPendingEndEdits()
  }

  // Note: Css CSS injection is done at the top level in processDirectives
  // to avoid duplicate injection for includes/layouts/components

  return output
}
