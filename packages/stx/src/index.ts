// ============================================================
// STX Core Exports
// Note: Some modules have overlapping exports. If you need specific
// items, import directly from the module (e.g., import { x } from 'stx/reactivity')
// ============================================================

// Explicit re-exports to resolve wildcard ambiguities
export { type BuildResult } from './build-optimizer'
export { bodyCloseIndex, headCloseIndex, insertBeforeBodyClose, insertBeforeHeadClose, routerDisabledForDocument } from './document-tags'
export { findSfcTemplateBlock, isClientTemplateTag } from './sfc-template'
export { mutationResponse } from './mutation-response'
export { useServerData } from './server-data'
export { useRuntimeConfig, useServerRuntimeConfig } from './runtime-config-server'
export type { RuntimeConfigDefaults, PublicRuntimeConfig } from './runtime-config-types'
export { useSearchParams, type SearchParamsRef, type SearchParamsCommitOptions } from './composables/use-router'
export { useBroadcastStream, type BroadcastStreamFrame, type BroadcastStreamClientOptions, type BroadcastStreamError } from './composables/use-broadcast-stream'
export { clearServerData } from './composables/use-fetch'
export { generateOfflineWorker, OFFLINE_REGISTER_SCRIPT, OFFLINE_WORKER_PATH, type OfflineAppConfig } from './offline/app-service-worker'
// Exported for servers as well as the static build: SSR inlines the runtime
// once per *request*, which is the same waste in a worse form.
export { deferScripts } from './build-defer-scripts'
export { collectCspHashes, documentCspNonce, hashedCspHeader, hashedCspDirectives, finalizeCspDocument, unifyDocumentNonces } from './csp-hashes'
export { finalizeStaticCsp } from './csp-build'
export { LAZY_ISLAND_RUNTIME_LOADER, lazyIslandRuntime } from './lazy-island-runtime'
export type { LazyIslandRuntimeResult } from './lazy-island-runtime'
export {
  authorizeServeScripts,
  getServeLeanRuntimeAsset,
  prepareLazyIslandRuntime,
  prepareServePageAssets,
  splitServeRuntimeExtensions,
  type SplitServeRuntimeOptions,
  type SplitServeRuntimeResult,
} from './serve-page-assets'
export { loadServeCssGroups, reuseServeCssGroup, serveCssGroupHashes } from './serve-css-groups'
export { prepareRequestFragments, staticFragmentRanges, type PrepareRequestFragmentsOptions } from './static-fragments'
export { createRequestFragmentStore } from './request-fragment-store'
export { createPublicAssetFingerprinter } from './public-asset-fingerprints'
export { EXTERNALIZED_ASSET_DIR, externalizeHtml, externalizeSharedAssets, type ExternalizedAsset, type ExternalizeHtmlOptions, type ExternalizeHtmlResult, type ExternalizeResult, type ExternalizeSharedAssetsOptions } from './build-externalize'
export {
  assertEs2019Compatible,
  downlevelBuiltOutputToEs2019,
  downlevelJsToEs2019,
  isLegacyEs2019Target,
  normalizeBrowserJsTarget,
  rewriteBuiltOutputToRelativePaths,
  type BrowserJsTarget,
} from './legacy-js-target'
export { analyzeBuiltSiteFeatures, routerFeaturesFromConfig, stripDestructuredRuntimeHeaders, type AnalyzeBuiltSiteOptions, type AnalyzedSiteFeatures } from './build-features'
export { externalizeRepeatedAssets } from './build-externalize-repeated'
export { type ComponentInstance } from './reactivity'
export { type HydrationOptions } from './hydration'
// `CookieOptions` is the user-facing type for the `useCookie()` composable —
// the most common consumer path. The route-middleware module (re-exported from
// stx-router) and the SSR module each have their own internal `CookieOptions`
// shapes with different field sets; those are kept private to their modules
// to avoid silently shadowing the user-facing one. Surfaced by stacksjs/stx#1707.
export { type CookieOptions } from './composables/use-cookie'
// Storage composables were reachable ONLY via the './composables' subpath, so
// `import { useLocalStorage } from '@stacksjs/stx'` failed with TS2614 while
// `state`/`derived` imported fine — and a `functions/` composable (which the
// docs recommend for anything with persistence) had to reach for the subpath,
// where the same identifier used to return a different shape. See #1797.
export {
  clearStorage,
  getStorageKeys,
  getStorageSize,
  type StorageRef,
  type StorageType,
  forgetKeptState,
  KEPT_STATE_PREFIX,
  keptState,
  type KeptStateOptions,
  useLocalStorage,
  useSessionStorage,
  useStorage,
  type UseStorageOptions,
} from './composables/use-storage'
// Data kept per account and refreshed behind: the module twin of
// window.stx.cachedQuery / setKeptScope / flushKeptState.
export {
  cachedQuery,
  type CachedQuery,
  type CachedQueryOptions,
  flushKeptState,
  type KeptScope,
  setKeptScope,
} from './composables/use-cached-query'
// One request for every caller: the module twin of window.stx.sharedRequest.
export { sharedRequest, type SharedRequest, type SharedRequestOptions } from './shared-request'
// View composers were unreachable: `runComposers` is wired into the render
// pipeline (process.ts:1206) and runs on every render, but the two functions that
// PUT anything in the registry were never exported, so the registry was always
// empty and the whole layer was dead weight. The module's own docblock tells you
// to `import { composer } from 'stx'`, which threw. The existing test suite
// imported from './view-composers' directly, so nothing exercised the public
// surface and the gap stayed invisible. See #1860.
export {
  clearComposers,
  composer,
  composerPattern,
  runComposers,
  type ViewComposerCallback,
} from './view-composers'
// useForm and the `v` validator builder shipped unreachable: the module's
// docblock says `import { useForm, v } from 'stx'` (forms-validation.ts:9),
// and that import threw. process.ts reached the module lazily for directive
// processing only, so the form primitive itself had no way in. See #1856.
//
// `defineForm` is the deprecated pre-#1843 spelling, exported alongside so an
// app does not have to rename in the same release it upgrades in.
export {
  defineForm,
  useForm,
  v,
  Validator,
  type ValidatorFn,
  type AsyncValidatorFn,
  type ValidatorRule,
  type FieldState,
  type FormState,
} from './forms-validation'
export { formatSize, getTotalSize } from './deploy'
export { type ImageRenderResult, type ImageVariant, type ProcessedImage, clearImageCache, getFallbackVariant, getMimeType, groupVariantsByFormat, optimizeImage, processImage } from './image-optimization'
export { type AnalysisResult } from './analyzer'
export { type AnalyzeOptions, type ChunkInfo } from './production-build'
// generateReport moved to stx/visual-testing
export { fileExists } from './utils'
// `CompressionOptions` is declared twice — the response compressor's options
// (`./compression`, what a server tunes) and the production build's
// (`./production-build`). A wildcard collision exports NEITHER, so the
// user-facing one is named explicitly here; the build's is reachable from the
// `stx/production-build` subpath.
export { type CompressionOptions } from './compression'
export { type StreamingConfig } from './types'
export { type Middleware } from './ssr'

// Re-export the Icon-collection preloader so dev servers (e.g.
// bun-plugin-stx/serve) can warm the @iconify/json cache at boot. Without
// it the IconBuiltin returns a "collection not loaded" placeholder on
// the first render of every page after server start.
export { preloadIconCollection } from './builtins'
// Build-time image placeholders for <StxImage>. Exported so a build (or a
// long-lived server) can warm them before anything renders.
export {
  clearImagePlaceholders,
  getImagePlaceholder,
  placeholdersWarmed,
  setImagePlaceholder,
  warmImagePlaceholders,
  type ImagePlaceholder,
} from './builtins/image-placeholder'
export {
  clearImageDeliveryCatalog,
  deliveredImage,
  getImageDelivery,
  prepareImageDelivery,
  type DeliveredImage,
} from './builtins/image-delivery'

// Core functionality - these are the primary modules
export * from './reactivity'
export * from './head'
export * from './page-response'
export * from './route-middleware'
export * from './runtime'
export * from './forms'

// Core modules
export * from './env'
export { getPublicEnv, getPublicEnvDefine } from './public-env'
export * from './a11y'
export * from './analytics'
export * from './analyzer'
export * from './animation'
export * from './appearance-bootstrap'
export * from './assets'
export * from './app-shell'
export * from './async-components'
export * from './auth'
export * from './build'
export * from './build-assets'
export * from './build-id'
export * from './build-mode-detector'
export * from './build-optimizer'
export * from './broadcasting'
export * from './caching'
export * from './components'
export * from './component-library'
export * from './color-mode-boot'
export * from './config'
// craft-bridge, craft-compiler, craft-components, craft-ssr, native-build
// moved to stx/craft
export * from './csp'
export * from './custom-directives'
// database moved to stx/database
export * from './defer'
export * from './deploy'
export * from './compression'
export * from './dev-server'
export * from './document-shell'
export * from './fragment-container'
// DevTools entry points. Exported selectively rather than with a wildcard:
// devtools.ts also exports registerStore, which would collide with
// state-management's function of the same name. Their own docblock says
// `import { enableDevTools } from 'stx'`, and that import threw — so devtools
// could not be turned on from the package entry at all. See #1873.
export { disableDevTools, enableDevTools } from './devtools'
// composables.ts:161 documents `import { onUpdate } from 'stx'`; it was
// reachable only through the stx/composables subpath.
export { onUpdate } from './composables'
export * from './directive-api'
export * from './docs'
export * from './edge-runtime'
export * from './screenshot'
export * from './screenshot-flow'
export * from './error-handling'
export * from './events'
export * from './expressions'
export * from './formatter'
export * from './heatmap'
export * from './hot-reload'
export * from './i18n'
export * from './includes'
export * from './init'
export * from './interactive'
export * from './keep-alive'
export * from './loops'
export * from './markdown'
export * from './middleware'
export * from './page-action'
export * from './parser'
export * from './manifest'
export * from './placeholder'
export * from './process'
export * from './production-build'
export * from './production-builder'
export * from './production-server'
export * from './route-rules'
export { createServerApi, discoverServerApi, generateApiTypes } from './server-api'
export type { ServerApiOptions, ServerApiRoute } from './server-api'
export { defineApiHandler } from './api-handler'
export type { ApiHandlerContext } from './api-handler'
export * from './release'
export * from './router'
export * from './scaffolding'
export * from './script-classifier'
export * from './seo'
export * from './serve'
export * from './spa-nav'
export * from './page-head'
// Where stx keeps its generated state (`.stx/` by default, configurable)
export * from './state-dir'
export * from './style-scoping'
export * from './template-compiler'
export * from './template-hydrator'
export * from './streaming'
export * from './suspense'
export * from './teleport'
export * from './toast-flash'
export * from './transitions'
export * from './type-checker'
// Type-checking the TypeScript inside .stx script blocks, and the CLI behind
// `stx typecheck` (#1852). Distinct from ./type-checker, which is a bespoke
// checker for template EXPRESSIONS.
export * from './typecheck'
export * from './web-components'
export * from './virtual-scrolling'
export * from './partial-hydration'
export * from './hydration-runtime'
export * from './client'
export * from './loading-indicator'
export * from './reactive-bindings'
export * from './client-helpers'
export * from './client-script'
// The guard a bundler plugin puts around a render it has to do inside a loader.
export { isWithinBundlerCallback, withinBundlerCallback } from './client-script-bundler'
// For an error reporter to upload the maps of the scripts a server has served.
export { clientSourceMapsEnabled, projectTemplates, readMinifiedScripts, servedBundleFiles, servedBundleSourceMap } from './bundle-source-maps'
export type { MinifiedScript, ProjectTemplate } from './bundle-source-maps'
/*
 * The authoring surface, as data.
 *
 * `STX_RUNTIME_GLOBALS` is what a client script gets as bare identifiers, and
 * it is the answer to "which names are ambient in an stx template" - a question
 * every consuming framework has to answer to type its own templates. It was
 * reachable only by deep path, so consumers kept their own copies of the list
 * and those copies drifted: Stacks shipped a declaration naming 405 browser
 * globals of which 291 did not exist, because the tool that wrote it had been
 * run once and never again.
 *
 * The list is already the single source of truth in here, guarded by
 * `runtime-globals.test.ts` against the real `window.stx`. Exporting it means a
 * consumer can derive from the same guarded list instead of transcribing it.
 */
export * from './runtime-globals'
export * from './strip-literals'
export * from './resolve-stx-targets'
export * from './cookie-serialize'
export * from './cli-flags'
export * from './component-hmr'
export * from './hydration'
// ssg moved to stx/ssg
export * from './ssr'
// State management — explicit exports to avoid conflicts with runtime.ts and reactivity.ts
export {
  createStore,
  defineStore,
  getStore,
  getStoreNames,
  hasStore,
  registerStoresClient,
  useStore,
} from './state-management'
export type { Store, StoreOptions, StoreRegistry, PersistOptions, DefineStoreOptions } from './state-management'
// visual-testing moved to stx/visual-testing
export * from './image-optimization'
export * from './media'
// bundle-analyzer moved to stx/bundle-analyzer
export * from './build-views'
export * from './signals'
export * from './spa-shell'

// Vue compatibility, server bindings, and JSX support
export * from './vue-template'
export { processServerBindings } from './server-bindings'
export { provide, inject, hasInjectionContext, setGlobalProvide, defineEmits, defineExpose, defineSlots, nextTick, onErrorCaptured, handleError, useSlots, useAttrs, createProvideContext, generateCompositionRuntime } from './composition-api'
export type { StxComponentInstance, EmitFn, InjectionKey } from './composition-api'
export { useModel } from './component-model'
export type { ModelSignal, ModelOptions, ModelModifiers } from './component-model'
export { jsx, jsxs, jsxDEV, Fragment, renderToString, renderToStream, renderToDOM, Show, For, Portal, h, escapeHtml, escapeHtmlComment, normalizeClass, normalizeStyle, normalizeProps, parseStringStyle, stringifyStyle, mergeProps } from './jsx-runtime'
export type { VNode } from './jsx-runtime'
export { createApp, createApp as createStxApp, defineCustomElement } from './app'
export type { StxApp, StxApp as App, StxAppPlugin, StxPluginInput, StxAppConfig } from './app'
export * from './dynamic-components'
export { definePlugin, pluginManager } from './plugin-system'
export type { StxPlugin, PluginContext, PluginSetupContext } from './plugin-system'

// These modules are exported first to establish their types
export * from './render'
export { extractClassNames, generateCss, getCssConfigFingerprint, getCssServeAsset, injectCss } from './dev-server/ts-css'

// One css merge shared by every render path (#1867)
export { deepMergeThemes, mergeCssConfig, type MergedCssConfig, renderFontCSS } from './ts-css-config'

// Opt-in shared interaction baseline, link shortcuts, transition freeze, and audit helpers (#2389)
export {
  auditInteractionSnapshot,
  CSS_EASE_IN_OUT,
  DEFAULT_INTERACTIONS_CONFIG,
  FREEZE_TRANSITIONS_CSS,
  freezeTransitionsCss,
  INTERACTION_LAYER_NAME,
  INTERACTION_SHORTCUTS,
  INTERACTIVE_CONTROL_SELECTOR,
  INTERACTIVE_TRANSITION_PROPERTIES,
  interactionBaselineCSS,
  interactionShortcuts,
  interactionsPreset,
  REDUCED_MOTION_TRANSITION_PROPERTIES,
  resolveInteractionsConfig,
  TAILWIND_EASE_IN_OUT,
  type InteractionAuditIssue,
  type InteractionAuditOptions,
  type InteractionAuditResult,
  type InteractionStyleSnapshot,
  type InteractionsConfig,
  type InteractionsOption,
  type ResolvedInteractionsConfig,
} from './interactions'

// Dev-mode invalidation for the store/composable bundles (#1877)
export { clearStoreCache, getStoreScript } from './store-loader'
export { clearComposableCache } from './composable-loader'

// Generated union of layouts on disk (#1879)
export { discoverLayoutNames, generateLayoutTypes, LAYOUT_TYPES_FILE, renderLayoutTypes } from './layout-types'

// Typed route paths (#1887). Without this export the generated augmentation is
// dangling again, for exactly the reason `stx/routes` was.
export {
  $path,
  type CheckHref,
  type KnownRoutes,
  type RouteHref,
  type RouteParams,
  type RoutePath,
  type RoutePattern,
  type RoutePatternUsedAsHref,
  type UnknownRoute,
} from './route-types'
export { runDoctor, formatDoctorReport, findPantryPackage } from './doctor'
export type { DoctorCheck, DoctorReport, DoctorOptions, CheckStatus } from './doctor'
export {
  applyLocaleHead,
  applyTranslations,
  buildAlternateLinks,
  buildLangPickerScript,
  buildStaticSite,
  defineSiteConfig,
  generateRobots,
  generateSitemap,
  // injectRouterScript intentionally NOT re-exported here — it would collide
  // with the canonical runtime-injection one (re-exported via `./render` →
  // `./process` → `./runtime-injection`). The site-builder version hardcodes
  // `container:'body'` for static-site builds and would silently override
  // the dev-server's main-container injection. Static-site callers should
  // import it directly from '@stacksjs/stx/site-builder' or the explicit
  // module path if needed.
  injectSeo,
  injectThemeBootstrap,
  localizePath,
  resolveI18n,
  stampLocaleLayoutGroup,
  stripLocalePrefix,
  translate,
  type BuildOptions,
  type BuildResult as SiteBuildResult,
  type PageMeta,
  type ResolvedI18n,
  type RouterOptions,
  type SiteConfig,
  type SiteI18nOptions,
  type SiteRouterOptions,
  type SiteSeo,
  type SiteSocial,
  type SiteThemeOptions,
  type SitemapEntry,
  type ThemeOptions,
} from './site-builder'
export * from './utils'
export * from './slots'

// Testing module - has overlapping 'render' export with ssr
// Import from stx/testing directly if needed
// export * from './testing'

// Server components - has overlapping exports (RenderResult, clearComponentCache)
// Import from stx/server-components directly if needed
// export * from './server-components'

// stx-strict footgun linter (stacksjs/stx#1744)
export { lintStxStrict } from './strict-lint'
export type { StxStrictDiagnostic, StxStrictOptions, StxStrictRuleId } from './strict-lint'

// Official Pickier plugin for STX reactivity, DOM-selector, event-listener, and attribute-wrapping rules
export { createStxPickierPlugin, stxPickierPlugin, stxRecommendedPluginRules } from './pickier-plugin'
export type {
  StxPickierLintIssue,
  StxPickierPlugin,
  StxPickierRuleContext,
  StxPickierRuleMeta,
  StxPickierRuleModule,
} from './pickier-plugin'

// Types module - note: PropType is also in props, import from stx/props if needed
export * from './types'

// Props module — surfaces the user-facing typed-props API (stacksjs/stx#1740).
// Selective re-export avoids overlap with `./types`' string-union `PropType`
// (different shape) and `./composition-api`'s `defineEmits` / `EmitFn` (the
// canonical events API — props.ts has dead duplicates kept only for
// internal back-compat). For `PropType<T>` (constructor union) and the props
// flavour of `defineEmits` / `EmitFn`, import from 'stx/props' directly.
export {
  arrayOf,
  defineProps,
  definePropsWithValidation,
  oneOf,
  optional,
  processComponentProps,
  prop,
  required,
  shape,
  validated,
  withDefaults,
} from './props'
export type {
  ExtractPropTypes,
  PropOptions,
  PropsDefinition,
  PropValidationError,
  PropValidationResult,
} from './props'

// Default export for the stx module
export default {}
export { isMarkdownPath, type MarkdownRenderer, type MarkdownView, protectCodeBlocks, renderMarkdownView } from './markdown-view'
