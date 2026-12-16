/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Module for internationalization (i18n) support
 *
 * Features:
 * - Translation file loading (JSON, YAML, JS)
 * - Lazy loading with deduplication
 * - Background preloading for multiple locales
 * - Nested key access (e.g., 'messages.welcome')
 * - Parameter replacement (e.g., ':name' → 'John')
 * - Basic pluralization support
 * - ICU MessageFormat support
 * - Translation caching with invalidation
 *
 * ## Lazy Loading
 *
 * Translations are loaded lazily with request deduplication:
 * ```ts
 * // Multiple simultaneous calls share the same promise
 * const [t1, t2] = await Promise.all([
 *   loadTranslation('en', options),
 *   loadTranslation('en', options), // Reuses same request
 * ])
 * ```
 *
 * ## Background Preloading
 *
 * Preload translations in the background:
 * ```ts
 * // Fire and forget - doesn't block
 * preloadTranslationsBackground({
 *   locales: ['en', 'es', 'fr', 'de'],
 *   parallel: true,
 *   onLocaleLoaded: (locale) => console.log(`${locale} ready`)
 * }, options)
 *
 * // Later, check if loaded or wait
 * if (isLoaded('es')) {
 *   const translations = getTranslationSync('es')
 * }
else {
 *   await waitForLocale('es', 5000) // Wait up to 5s
 * }
 * ```
 *
 * ## Pluralization
 *
 * Use the `|` separator to define plural forms:
 * ```yaml
 * items: "One item|:count items"
 * ```
 *
 * Or for more complex pluralization:
 * ```yaml
 * apples: "{0} No apples|{1} One apple|[2,*] :count apples"
 * ```
 *
 * ## Cache Management
 *
 * The translation cache can be managed via:
 * - `clearTranslationCache()` - Clear all cached translations
 * - `clearTranslationCache('en')` - Clear specific locale
 * - `getTranslationCacheStats()` - Get cache statistics
 */

import { escapeInterpolatedHtmlValue } from './expressions'
import type { I18nConfig, StxOptions } from './types'
import path from 'node:path'
import { ErrorCodes, inlineError } from './error-handling'
import { safeEvaluateObject } from './safe-evaluator'

/**
 * Signature of ts-i18n's `loadLocale`. Returns the merged translation tree for
 * a locale, or `undefined` when no file exists for it.
 */
type LoadLocaleFn = (
  locale: string,
  options: { translationsDir: string, defaultLocale?: string, sources?: Array<'ts' | 'yaml' | 'json'> },
) => Promise<Record<string, any> | undefined>

// Resolution state for the optional @stacksjs/ts-i18n dependency:
//   undefined → not yet attempted, null → attempted and unavailable.
let resolvedLoadLocale: LoadLocaleFn | null | undefined

/**
 * Resolve ts-i18n's `loadLocale` lazily and at most once.
 *
 * The dependency is linked via a machine-specific `file:` path until it's
 * published to npm, so on machines where it isn't installed we must NOT crash
 * at module load — doing so would poison every test file that transitively
 * imports the stx entry. A guarded dynamic import returns `null` when the
 * package is absent, and `loadTranslationInternal` falls back to the built-in
 * file loader below.
 */
async function resolveLoadLocale(): Promise<LoadLocaleFn | null> {
  if (resolvedLoadLocale !== undefined)
    return resolvedLoadLocale
  try {
    const mod = await import('@stacksjs/ts-i18n')
    resolvedLoadLocale = (mod.loadLocale ?? null) as LoadLocaleFn | null
  }
  catch {
    resolvedLoadLocale = null
  }
  return resolvedLoadLocale
}

// =============================================================================
// Configuration
// =============================================================================

// Default i18n configuration
export const defaultI18nConfig: I18nConfig = {
  defaultLocale: 'en',
  locale: 'en',
  translationsDir: 'translations',
  format: 'yaml',
  fallbackToKey: true,
  cache: true,
}

// =============================================================================
// Cache Management
// =============================================================================

/**
 * Cache entry with metadata
 */
interface TranslationCacheEntry {
  translations: Record<string, any>
  loadedAt: number
  locale: string
}

/**
 * Loading state for async translation loading
 */
type LoadingState = 'idle' | 'loading' | 'loaded' | 'error'

/**
 * Pending load tracking for deduplication
 */
interface PendingLoad {
  promise: Promise<Record<string, any>>
  state: LoadingState
  error?: Error
}

/**
 * Preload configuration
 */
export interface PreloadConfig {
  /** Locales to preload */
  locales: string[]
  /** Whether to load in parallel (true) or sequentially (false) */
  parallel?: boolean
  /** Priority order - higher priority locales load first in sequential mode */
  priority?: Record<string, number>
  /** Callback when a locale finishes loading */
  onLocaleLoaded?: (locale: string) => void
  /** Callback when all locales are loaded */
  onComplete?: () => void
  /** Callback on error */
  onError?: (locale: string, error: Error) => void
}

/**
 * Cache for translation files with metadata
 */
const translationsCache: Record<string, TranslationCacheEntry> = {}

/**
 * Track pending loads to prevent duplicate requests
 */
const pendingLoads: Record<string, PendingLoad> = {}

/**
 * Loading state for each locale
 */
const loadingStates: Record<string, LoadingState> = {}

/**
 * Clear the translation cache
 * @param locale - Optional locale to clear. If not provided, clears all.
 */
export function clearTranslationCache(locale?: string): void {
  if (locale) {
    delete translationsCache[locale]
  }
  else {
    // Clear all entries
    for (const key of Object.keys(translationsCache)) {
      delete translationsCache[key]
    }
  }
}

/**
 * Get translation cache statistics
 */
export function getTranslationCacheStats(): {
  size: number
  locales: string[]
  entries: Array<{ locale: string, loadedAt: Date, keyCount: number }>
} {
  const entries = Object.entries(translationsCache).map(([locale, entry]) => ({
    locale,
    loadedAt: new Date(entry.loadedAt),
    keyCount: countKeys(entry.translations),
  }))

  return {
    size: Object.keys(translationsCache).length,
    locales: Object.keys(translationsCache),
    entries,
  }
}

/**
 * Count total keys in a nested object
 */
function countKeys(obj: Record<string, any>, count = 0): number {
  for (const value of Object.values(obj)) {
    count++
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      count = countKeys(value, count)
    }
  }
  return count
}

/**
 * Check if a cache entry is stale (older than maxAge milliseconds)
 */
function isCacheStale(entry: TranslationCacheEntry, maxAge: number = 0): boolean {
  if (maxAge <= 0)
    return false // No max age, never stale
  return Date.now() - entry.loadedAt > maxAge
}

// =============================================================================
// Lazy Loading & Preloading
// =============================================================================

/**
 * Get the loading state for a locale
 *
 * @param locale - The locale to check
 * @returns The current loading state
 */
export function getLoadingState(locale: string): LoadingState {
  if (translationsCache[locale]) {
    return 'loaded'
  }
  return loadingStates[locale] || 'idle'
}

/**
 * Check if a locale is currently being loaded
 *
 * @param locale - The locale to check
 * @returns True if the locale is currently loading
 */
export function isLoading(locale: string): boolean {
  return loadingStates[locale] === 'loading'
}

/**
 * Check if a locale has been loaded (cached)
 *
 * @param locale - The locale to check
 * @returns True if the locale is loaded and cached
 */
export function isLoaded(locale: string): boolean {
  return !!translationsCache[locale]
}

/**
 * Preload translations for specified locales in the background.
 * This is non-blocking and returns immediately.
 *
 * @param config - Preload configuration
 * @param options - stx options with i18n configuration
 * @returns A promise that resolves when all preloading is complete
 *
 * @example
 * // Preload common locales in parallel
 * preloadTranslations({
 *   locales: ['en', 'es', 'fr', 'de'],
 *   parallel: true,
 *   onLocaleLoaded: (locale) => console.log(`${locale} ready`),
 *   onComplete: () => console.log('All translations loaded')
 * }, options)
 *
 * @example
 * // Preload with priority (user's locale first)
 * preloadTranslations({
 *   locales: ['en', 'es', 'fr', 'de'],
 *   parallel: false,
 *   priority: { 'es': 10, 'en': 5 }, // Spanish first, then English
 * }, options)
 */
export async function preloadTranslations(
  config: PreloadConfig,
  options: StxOptions,
): Promise<void> {
  const { locales, parallel = true, priority = {}, onLocaleLoaded, onComplete, onError } = config

  // Sort locales by priority if in sequential mode
  const sortedLocales = parallel
    ? locales
    : [...locales].sort((a, b) => (priority[b] || 0) - (priority[a] || 0))

  if (parallel) {
    // Load all locales in parallel
    const promises = sortedLocales.map(async (locale) => {
      try {
        await loadTranslationLazy(locale, options)
        onLocaleLoaded?.(locale)
      }
      catch (error) {
        onError?.(locale, error instanceof Error ? error : new Error(String(error)))
      }
    })

    await Promise.all(promises)
  }
  else {
    // Load sequentially with priority
    for (const locale of sortedLocales) {
      try {
        await loadTranslationLazy(locale, options)
        onLocaleLoaded?.(locale)
      }
      catch (error) {
        onError?.(locale, error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  onComplete?.()
}

/**
 * Start preloading translations in the background without blocking.
 * This function returns immediately and loads in the background.
 *
 * @param config - Preload configuration
 * @param options - stx options with i18n configuration
 *
 * @example
 * // Fire and forget background preloading
 * preloadTranslationsBackground({
 *   locales: ['en', 'es', 'fr'],
 *   parallel: true
 * }, options)
 * // Execution continues immediately
 */
export function preloadTranslationsBackground(
  config: PreloadConfig,
  options: StxOptions,
): void {
  // Use queueMicrotask to defer without blocking
  queueMicrotask(() => {
    preloadTranslations(config, options).catch((error) => {
      if (options.debug) {
        console.error('Background preload error:', error)
      }
    })
  })
}

/**
 * Lazy load a translation file with deduplication.
 * If a load is already in progress for this locale, returns the existing promise.
 * This prevents multiple simultaneous loads of the same locale.
 *
 * @param locale - Locale code (e.g., 'en', 'fr', 'de')
 * @param options - stx options with i18n configuration
 * @returns Promise resolving to translation dictionary
 *
 * @example
 * // Multiple calls during loading period share the same promise
 * const p1 = loadTranslationLazy('en', options)
 * const p2 = loadTranslationLazy('en', options)
 * // p1 === p2 (same promise instance)
 */
export async function loadTranslationLazy(
  locale: string,
  options: StxOptions,
): Promise<Record<string, any>> {
  // If already cached, return immediately
  const i18nConfig = { ...defaultI18nConfig, ...options.i18n }
  if (i18nConfig.cache && translationsCache[locale]) {
    const entry = translationsCache[locale]
    const maxAge = (options.i18n as any)?.cacheMaxAge ?? 0
    if (!isCacheStale(entry, maxAge)) {
      return entry.translations
    }
  }

  // If already loading, return existing promise (deduplication)
  if (pendingLoads[locale]?.state === 'loading') {
    return pendingLoads[locale].promise
  }

  // Start new load
  loadingStates[locale] = 'loading'

  const loadPromise = loadTranslationInternal(locale, options)
    .then((translations) => {
      loadingStates[locale] = 'loaded'
      delete pendingLoads[locale]
      return translations
    })
    .catch((error) => {
      loadingStates[locale] = 'error'
      pendingLoads[locale] = {
        promise: loadPromise,
        state: 'error',
        error: error instanceof Error ? error : new Error(String(error)),
      }
      throw error
    })

  pendingLoads[locale] = {
    promise: loadPromise,
    state: 'loading',
  }

  return loadPromise
}

/**
 * Get a translation synchronously if already cached, otherwise return undefined.
 * This is useful for non-blocking render patterns where you want to show
 * a fallback while translations load.
 *
 * @param locale - Locale code
 * @returns Cached translations or undefined if not loaded
 *
 * @example
 * const translations = getTranslationSync('en')
 * if (translations) {
 *   // Use translations
 * }
else {
 *   // Show loading state or fallback
 *   loadTranslationLazy('en', options).then(handleLoaded)
 * }
 */
export function getTranslationSync(locale: string): Record<string, any> | undefined {
  return translationsCache[locale]?.translations
}

/**
 * Get translation with automatic loading.
 * Returns cached translations immediately if available,
 * otherwise loads them and returns.
 *
 * This is the recommended async API for most use cases.
 *
 * @param locale - Locale code
 * @param options - stx options
 * @returns Promise resolving to translations
 */
export async function getTranslationAsync(
  locale: string,
  options: StxOptions,
): Promise<Record<string, any>> {
  // Fast path: return from cache if available
  const cached = getTranslationSync(locale)
  if (cached) {
    return cached
  }

  // Slow path: load and cache
  return loadTranslationLazy(locale, options)
}

/**
 * Wait for a locale to finish loading.
 * Useful when you've started a background preload and need to wait for it.
 *
 * @param locale - Locale to wait for
 * @param timeoutMs - Optional timeout in milliseconds
 * @returns Promise that resolves when loaded, or rejects on timeout/error
 *
 * @example
 * preloadTranslationsBackground({ locales: ['en', 'es'] }, options)
 * // ... later
 * await waitForLocale('en', 5000) // Wait up to 5 seconds
 */
export async function waitForLocale(
  locale: string,
  timeoutMs?: number,
): Promise<Record<string, any>> {
  // Already loaded
  if (translationsCache[locale]) {
    return translationsCache[locale].translations
  }

  // Currently loading
  if (pendingLoads[locale]) {
    if (timeoutMs) {
      return Promise.race([
        pendingLoads[locale].promise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Timeout waiting for locale: ${locale}`)), timeoutMs),
        ),
      ])
    }
    return pendingLoads[locale].promise
  }

  // Not loading - this locale hasn't been requested
  throw new Error(`Locale "${locale}" is not loading. Call loadTranslationLazy first.`)
}

/**
 * Get all currently loading locales
 *
 * @returns Array of locale codes currently being loaded
 */
export function getLoadingLocales(): string[] {
  return Object.entries(loadingStates)
    .filter(([_, state]) => state === 'loading')
    .map(([locale]) => locale)
}

/**
 * Cancel pending translation loads (clears pending state).
 * Note: This doesn't actually abort HTTP requests, but clears tracking state.
 *
 * @param locale - Optional locale to cancel. If not provided, cancels all.
 */
export function cancelPendingLoads(locale?: string): void {
  if (locale) {
    delete pendingLoads[locale]
    delete loadingStates[locale]
  }
  else {
    for (const key of Object.keys(pendingLoads)) {
      delete pendingLoads[key]
    }
    for (const key of Object.keys(loadingStates)) {
      delete loadingStates[key]
    }
  }
}

// =============================================================================
// Translation Loading (Internal)
// =============================================================================

/**
 * Internal translation loading logic (extracted from loadTranslation)
 */
async function loadTranslationInternal(
  locale: string,
  options: StxOptions,
): Promise<Record<string, any>> {
  const i18nConfig = {
    ...defaultI18nConfig,
    ...options.i18n,
  }

  // Determine the path to the translations directory. Relative translation dirs
  // belong to the consuming project, not to the installed @stacksjs/stx package
  // directory.
  const translationsDir = path.isAbsolute(i18nConfig.translationsDir)
    ? i18nConfig.translationsDir
    : path.resolve(options.root || process.cwd(), i18nConfig.translationsDir)

  try {
    // Delegate file discovery + parsing to the shared @stacksjs/ts-i18n loader
    // when it's available (full Bun.YAML parsing, JSON, and TS/JS modules; flat
    // `<locale>.<ext>` plus nested `<locale>/**` namespaces). When the package
    // isn't installed, fall back to the built-in single-file loader below. stx
    // keeps caching, lazy dedup, and the runtime layer
    // (interpolation/pluralization/ICU/@translate) on top either way.
    const loadLocale = await resolveLoadLocale()

    const tree = loadLocale
      ? await loadLocale(locale, {
          translationsDir,
          defaultLocale: i18nConfig.defaultLocale,
          sources: formatToSources(i18nConfig.format),
        })
      : await loadTranslationFromFile(locale, i18nConfig, translationsDir)

    // No file for this locale: fall back to the default locale once, else empty.
    //
    // Remembered like a file that was found. An app with no translations
    // directory asked for it again on every render, and every component and
    // partial renders through here: hq.training's coach calendar made 21
    // failed imports of a translations/en.yaml that does not exist per
    // request, each one a module-resolution error thrown and caught.
    if (tree === undefined) {
      const fallback = locale !== i18nConfig.defaultLocale
        ? await loadTranslationInternal(i18nConfig.defaultLocale, options)
        : {}
      if (i18nConfig.cache)
        translationsCache[locale] = { translations: fallback, loadedAt: Date.now(), locale }
      return fallback
    }

    const translations = tree as Record<string, any>

    // Cache the translations if caching is enabled
    if (i18nConfig.cache) {
      translationsCache[locale] = {
        translations,
        loadedAt: Date.now(),
        locale,
      }
    }

    return translations
  }
  catch (error) {
    if (options.debug) {
      console.error(`Error loading translation file for locale "${locale}":`, error)
    }

    // On a parse error (or any load failure), fall back to the default locale.
    if (locale !== i18nConfig.defaultLocale) {
      return loadTranslationInternal(i18nConfig.defaultLocale, options)
    }

    // Return empty object if the default locale also can't be loaded.
    return {}
  }
}

/**
 * Built-in single-file translation loader used when @stacksjs/ts-i18n isn't
 * installed. Loads `<translationsDir>/<locale>.<ext>` via Bun's native module
 * import (JS/TS/JSON/YAML), falling back to a manual read + minimal YAML/JSON
 * parse. Returns `undefined` when no file exists for the locale (so the caller
 * can fall back to the default locale), matching `loadLocale`'s semantics.
 */
async function loadTranslationFromFile(
  locale: string,
  i18nConfig: Required<I18nConfig>,
  translationsDir: string,
): Promise<Record<string, any> | undefined> {
  const translationFile = path.join(translationsDir, `${locale}${getFileExtension(i18nConfig.format)}`)

  try {
    // Bun imports JS/TS/JSON/YAML modules natively.
    const imported = await import(translationFile)
    return imported.default || imported
  }
  catch (importError) {
    // Fallback: read and parse the file manually.
    try {
      const fileContent = await Bun.file(translationFile).text()
      if (i18nConfig.format === 'yaml' || i18nConfig.format === 'yml')
        return parseSimpleYaml(fileContent)
      if (i18nConfig.format === 'json')
        return JSON.parse(fileContent)
      // For JS/TS files an import failure is fatal — there's no manual parse.
      throw importError
    }
    catch {
      // No readable file for this locale.
      return undefined
    }
  }
}

/**
 * Get the translation file extension for a configured format.
 */
function getFileExtension(format: string): string {
  switch (format) {
    case 'yaml':
      return '.yaml'
    case 'yml':
      return '.yml'
    case 'js':
      return '.js'
    case 'ts':
      return '.ts'
    case 'json':
    default:
      return '.json'
  }
}

/**
 * Minimal YAML parser for the built-in fallback loader (nested maps + scalar
 * values). Only used when @stacksjs/ts-i18n is absent and Bun's native YAML
 * import didn't apply.
 */
function parseSimpleYaml(content: string): Record<string, any> {
  const result: Record<string, any> = {}
  const lines = content.split('\n')
  const stack: Array<{ obj: Record<string, any>, indent: number }> = [{ obj: result, indent: -1 }]

  for (const rawLine of lines) {
    // Skip empty lines and comments
    const line = rawLine.replace(/#.*$/, '').trimEnd()
    if (!line.trim())
      continue

    // Calculate indentation
    const indent = line.search(/\S/)
    if (indent === -1)
      continue

    // Pop stack to find the correct parent
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
      stack.pop()
    }

    const currentObj = stack[stack.length - 1].obj

    // Parse key: value
    const match = line.match(/^(\s*)(\S[^:]*):\s*(.*)$/)
    if (match) {
      const [, , key, rawValue] = match
      const trimmedKey = key.trim()
      const trimmedValue = rawValue.trim()

      if (trimmedValue === '') {
        // This is a nested object
        currentObj[trimmedKey] = {}
        stack.push({ obj: currentObj[trimmedKey], indent })
      }
      else {
        // This is a simple value
        currentObj[trimmedKey] = parseYamlValue(trimmedValue)
      }
    }
  }

  return result
}

/**
 * Parse a YAML scalar value (strings, numbers, booleans, null).
 */
function parseYamlValue(value: string): string | number | boolean | null {
  // Remove quotes
  if ((value.startsWith('\'') && value.endsWith('\'')) || (value.startsWith('"') && value.endsWith('"'))) {
    return value.slice(1, -1)
  }

  // Check for boolean / null
  const lowerValue = value.toLowerCase()
  if (lowerValue === 'true' || lowerValue === 'yes')
    return true
  if (lowerValue === 'false' || lowerValue === 'no')
    return false
  if (lowerValue === 'null' || lowerValue === '~')
    return null

  // Check for number
  const num = Number(value)
  if (!Number.isNaN(num) && value !== '')
    return num

  // Return as string
  return value
}

/**
 * Map stx's i18n `format` config to ts-i18n's `sources` list.
 * `yaml`/`yml` → YAML, `js`/`ts` → TS/JS modules, `json` (default) → JSON.
 */
function formatToSources(format: string): Array<'ts' | 'yaml' | 'json'> {
  switch (format) {
    case 'yaml':
    case 'yml':
      return ['yaml']
    case 'js':
    case 'ts':
      return ['ts']
    case 'json':
    default:
      return ['json']
  }
}

// =============================================================================
// Translation Loading (Public API)
// =============================================================================

/**
 * Load a translation file.
 *
 * This is the main entry point for loading translations. It uses lazy loading
 * with deduplication internally, so multiple calls for the same locale will
 * share the same promise.
 *
 * For more control over loading behavior, see:
 * - `loadTranslationLazy()` - Explicit lazy loading with deduplication
 * - `preloadTranslations()` - Preload multiple locales
 * - `getTranslationSync()` - Get cached translations without loading
 * - `getTranslationAsync()` - Get with automatic loading
 *
 * @param locale - Locale code (e.g., 'en', 'fr', 'de')
 * @param options - stx options with i18n configuration
 * @returns Translation dictionary
 */
export async function loadTranslation(
  locale: string,
  options: StxOptions,
): Promise<Record<string, any>> {
  // Delegate to lazy loading implementation for deduplication
  return loadTranslationLazy(locale, options)
}

/**
 * Select the appropriate plural form based on count.
 *
 * Supports two formats:
 * 1. Simple: "One item|:count items" (index 0 for count=1, index 1 otherwise)
 * 2. Complex: "{0} No apples|{1} One apple|[2,*] :count apples"
 *    - {n} matches exact count
 *    - [min,max] matches range (use * for infinity)
 *
 * @param forms - Array of plural form strings
 * @param count - The count to use for selection
 * @returns The selected plural form
 */
function selectPluralForm(forms: string[], count: number): string {
  // Check for complex format with explicit ranges/exact matches
  for (const form of forms) {
    const trimmed = form.trim()

    // Check for exact match: {n}
    const exactMatch = trimmed.match(/^\{(\d+)\}\s*(.*)$/)
    if (exactMatch) {
      const exactCount = Number.parseInt(exactMatch[1], 10)
      if (count === exactCount) {
        return exactMatch[2]
      }
      continue
    }

    // Check for range match: [min,max] or [min,*]
    const rangeMatch = trimmed.match(/^\[(\d+),(\d+|\*)\]\s*(.*)$/)
    if (rangeMatch) {
      const min = Number.parseInt(rangeMatch[1], 10)
      const max = rangeMatch[2] === '*' ? Number.POSITIVE_INFINITY : Number.parseInt(rangeMatch[2], 10)
      if (count >= min && count <= max) {
        return rangeMatch[3]
      }
      continue
    }
  }

  // Simple format: first form for count=1, second form otherwise
  if (forms.length === 2) {
    return count === 1 ? forms[0].trim() : forms[1].trim()
  }

  // For more than 2 forms without explicit ranges, use index-based selection
  // Index 0 = 0, Index 1 = 1, Index 2 = 2+
  if (count < forms.length) {
    return forms[count].trim()
  }

  return forms[forms.length - 1].trim()
}

// =============================================================================
// ICU MessageFormat Support
// =============================================================================

/**
 * ICU MessageFormat parser and formatter
 *
 * Supports:
 * - Simple replacement: {name}
 * - Plural: {count, plural, =0{none} one{# item} other{# items}}
 * - Select: {gender, select, male{He} female{She} other{They}}
 * - SelectOrdinal: {pos, selectordinal, one{#st} two{#nd} few{#rd} other{#th}}
 * - Number formatting: {amount, number}
 * - Date formatting: {date, date, short|medium|long|full}
 *
 * @example
 * formatICU('{count, plural, =0{No items} one{# item} other{# items}}', { count: 5 })
 * // => '5 items'
 *
 * @example
 * formatICU('{gender, select, male{He} female{She} other{They}} liked this', { gender: 'female' })
 * // => 'She liked this'
 */
export function formatICU(message: string, params: Record<string, unknown> = {}): string {
  return parseICUMessage(message, params)
}

/**
 * Parse and format an ICU message
 */
function parseICUMessage(message: string, params: Record<string, unknown>): string {
  let result = ''
  let i = 0

  while (i < message.length) {
    if (message[i] === '{') {
      // Find the matching closing brace
      const endIndex = findMatchingBrace(message, i)
      if (endIndex === -1) {
        result += message[i]
        i++
        continue
      }

      const placeholder = message.slice(i + 1, endIndex)
      result += formatICUPlaceholder(placeholder, params)
      i = endIndex + 1
    }
    else if (message[i] === '\'' && i + 1 < message.length) {
      // Handle escaped characters in ICU format
      if (message[i + 1] === '\'') {
        result += '\''
        i += 2
      }
      else if (message[i + 1] === '{' || message[i + 1] === '}') {
        // Escaped brace
        result += message[i + 1]
        i += 2
      }
      else {
        result += message[i]
        i++
      }
    }
    else {
      result += message[i]
      i++
    }
  }

  return result
}

/**
 * Find matching closing brace, accounting for nested braces
 */
function findMatchingBrace(message: string, start: number): number {
  let depth = 0
  for (let i = start; i < message.length; i++) {
    if (message[i] === '{') {
      depth++
    }
    else if (message[i] === '}') {
      depth--
      if (depth === 0) {
        return i
      }
    }
  }
  return -1
}

/**
 * Format a single ICU placeholder
 */
function formatICUPlaceholder(placeholder: string, params: Record<string, unknown>): string {
  const parts = splitICUParts(placeholder)

  if (parts.length === 0) {
    return `{${placeholder}}`
  }

  const varName = parts[0].trim()
  const value = params[varName]

  // Simple replacement: {name}
  if (parts.length === 1) {
    return value !== undefined ? String(value) : `{${varName}}`
  }

  const formatType = parts[1].trim().toLowerCase()

  switch (formatType) {
    case 'plural':
      return formatICUPlural(value, parts.slice(2).join(','), params)
    case 'select':
      return formatICUSelect(value, parts.slice(2).join(','))
    case 'selectordinal':
      return formatICUSelectOrdinal(value, parts.slice(2).join(','))
    case 'number':
      return formatICUNumber(value, parts[2]?.trim())
    case 'date':
      return formatICUDate(value, parts[2]?.trim())
    case 'time':
      return formatICUTime(value, parts[2]?.trim())
    default:
      return value !== undefined ? String(value) : `{${placeholder}}`
  }
}

/**
 * Split ICU placeholder into parts, respecting nested braces
 */
function splitICUParts(placeholder: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0

  for (let i = 0; i < placeholder.length; i++) {
    const char = placeholder[i]
    if (char === '{') {
      depth++
      current += char
    }
    else if (char === '}') {
      depth--
      current += char
    }
    else if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
    }
    else {
      current += char
    }
  }

  if (current) {
    parts.push(current)
  }

  return parts
}

/**
 * Format ICU plural
 */
function formatICUPlural(value: unknown, options: string, params: Record<string, unknown>): string {
  const count = Number(value) || 0
  const parsedOptions = parseICUOptions(options)

  // Check for exact match first (=0, =1, =2, etc.)
  const exactKey = `=${count}`
  if (parsedOptions[exactKey]) {
    return formatICUPluralContent(parsedOptions[exactKey], count, params)
  }

  // Get plural category
  const category = getPluralCategory(count)
  if (parsedOptions[category]) {
    return formatICUPluralContent(parsedOptions[category], count, params)
  }

  // Fallback to 'other'
  if (parsedOptions.other) {
    return formatICUPluralContent(parsedOptions.other, count, params)
  }

  return String(count)
}

/**
 * Format plural content, replacing # with the count
 */
function formatICUPluralContent(content: string, count: number, params: Record<string, unknown>): string {
  const replaced = content.replace(/#/g, String(count))
  return parseICUMessage(replaced, params)
}

/**
 * Get CLDR plural category for a number (simplified English rules)
 */
function getPluralCategory(n: number): string {
  const absN = Math.abs(n)
  const i = Math.floor(absN)
  const v = String(n).includes('.') ? String(n).split('.')[1].length : 0

  // English plural rules (simplified)
  if (i === 1 && v === 0) {
    return 'one'
  }
  return 'other'
}

/**
 * Format ICU select
 */
function formatICUSelect(value: unknown, options: string): string {
  const key = String(value || '')
  const parsedOptions = parseICUOptions(options)

  if (parsedOptions[key]) {
    return parsedOptions[key]
  }

  // Fallback to 'other'
  return parsedOptions.other || String(value)
}

/**
 * Format ICU selectordinal
 */
function formatICUSelectOrdinal(value: unknown, options: string): string {
  const count = Number(value) || 0
  const parsedOptions = parseICUOptions(options)

  // Get ordinal category
  const category = getOrdinalCategory(count)
  if (parsedOptions[category]) {
    return parsedOptions[category].replace(/#/g, String(count))
  }

  // Fallback to 'other'
  if (parsedOptions.other) {
    return parsedOptions.other.replace(/#/g, String(count))
  }

  return String(count)
}

/**
 * Get CLDR ordinal category (simplified English rules)
 */
function getOrdinalCategory(n: number): string {
  const absN = Math.abs(n)
  const mod10 = absN % 10
  const mod100 = absN % 100

  if (mod10 === 1 && mod100 !== 11) {
    return 'one' // 1st, 21st, 31st...
  }
  if (mod10 === 2 && mod100 !== 12) {
    return 'two' // 2nd, 22nd, 32nd...
  }
  if (mod10 === 3 && mod100 !== 13) {
    return 'few' // 3rd, 23rd, 33rd...
  }
  return 'other' // 4th, 5th, 11th, 12th, 13th...
}

/**
 * Parse ICU options string like "one{# item} other{# items}"
 */
function parseICUOptions(options: string): Record<string, string> {
  const result: Record<string, string> = {}
  const regex = /(\w+|=\d+)\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g

  let match = regex.exec(options)
  while (match !== null) {
    result[match[1]] = match[2]
    match = regex.exec(options)
  }

  return result
}

const ICU_FORMAT_RE = /\{[^}]+,\s*(?:plural|select|selectordinal|number|date|time)\s*,/
const icuNumberFormatCache = new Map<string, Intl.NumberFormat>()
const icuDateFormatCache = new Map<string, Intl.DateTimeFormat>()
const icuTimeFormatCache = new Map<string, Intl.DateTimeFormat>()

function getCachedIcuNumberFormat(style: 'default' | 'currency'): Intl.NumberFormat {
  let fmt = icuNumberFormatCache.get(style)
  if (!fmt) {
    fmt = style === 'currency'
      ? new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
      : new Intl.NumberFormat()
    icuNumberFormatCache.set(style, fmt)
  }
  return fmt
}

function getCachedIcuDateFormat(style: 'short' | 'medium' | 'long' | 'full'): Intl.DateTimeFormat {
  let fmt = icuDateFormatCache.get(style)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(undefined, { dateStyle: style })
    icuDateFormatCache.set(style, fmt)
  }
  return fmt
}

function getCachedIcuTimeFormat(style: 'short' | 'medium' | 'long' | 'full'): Intl.DateTimeFormat {
  let fmt = icuTimeFormatCache.get(style)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(undefined, { timeStyle: style })
    icuTimeFormatCache.set(style, fmt)
  }
  return fmt
}

/**
 * Format ICU number
 */
function formatICUNumber(value: unknown, style?: string): string {
  const num = Number(value)
  if (Number.isNaN(num)) {
    return String(value)
  }

  switch (style) {
    case 'integer':
      return getCachedIcuNumberFormat('default').format(Math.floor(num))
    case 'percent':
      return `${(num * 100).toFixed(0)}%`
    case 'currency':
      return getCachedIcuNumberFormat('currency').format(num)
    default:
      return getCachedIcuNumberFormat('default').format(num)
  }
}

/**
 * Format ICU date
 */
function formatICUDate(value: unknown, style?: string): string {
  const date = value instanceof Date ? value : new Date(String(value))
  if (Number.isNaN(date.getTime())) {
    return String(value)
  }

  const dateStyle: 'short' | 'medium' | 'long' | 'full'
    = style === 'short' || style === 'medium' || style === 'long' || style === 'full'
      ? style
      : 'medium'

  return getCachedIcuDateFormat(dateStyle).format(date)
}

/**
 * Format ICU time
 */
function formatICUTime(value: unknown, style?: string): string {
  const date = value instanceof Date ? value : new Date(String(value))
  if (Number.isNaN(date.getTime())) {
    return String(value)
  }

  const timeStyle: 'short' | 'medium' | 'long' | 'full'
    = style === 'short' || style === 'medium' || style === 'long' || style === 'full'
      ? style
      : 'short'

  return getCachedIcuTimeFormat(timeStyle).format(date)
}

/**
 * Check if a message uses ICU format
 */
export function isICUFormat(message: string): boolean {
  // ICU format typically has {var, type, ...} patterns
  return message.includes('{') && ICU_FORMAT_RE.test(message)
}

// =============================================================================
// Translation Functions
// =============================================================================

/**
 * Get a translation by key with parameter replacement and pluralization.
 *
 * Supports both Laravel-style (:param, |plural) and ICU MessageFormat.
 *
 * @param key - Dot-notation key (e.g., 'messages.welcome')
 * @param translations - Translation dictionary
 * @param fallbackToKey - Return key if translation not found
 * @param params - Parameters for replacement (use 'count' for pluralization)
 * @returns The translated string
 *
 * @example
 * // Simple parameter replacement
 * getTranslation('greeting', { greeting: 'Hello :name' }, true, { name: 'John' })
 * // => 'Hello John'
 *
 * @example
 * // Pluralization (Laravel-style)
 * getTranslation('items', { items: 'One item|:count items' }, true, { count: 5 })
 * // => '5 items'
 *
 * @example
 * // ICU MessageFormat
 * getTranslation('items', { items: '{count, plural, one{# item} other{# items}}' }, true, { count: 5 })
 * // => '5 items'
 */
export function getTranslation(
  key: string,
  translations: Record<string, any>,
  fallbackToKey: boolean = true,
  params: Record<string, any> = {},
): string {
  let value: any = translations
  if (value !== undefined && value !== null) {
    if (!key.includes('.')) {
      value = Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined
    }
    else {
      // Split the key by dots to access nested properties
      const parts = key.split('.')
      for (let i = 0; i < parts.length; i++) {
        if (value === undefined || value === null || typeof value !== 'object') {
          value = undefined
          break
        }
        const part = parts[i]!
        value = Object.prototype.hasOwnProperty.call(value, part) ? value[part] : undefined
      }
    }
  }

  // If translation not found, fallback to key if enabled
  if (value === undefined || value === null) {
    return fallbackToKey ? key : ''
  }

  let result = String(value)

  // Check if message uses ICU MessageFormat
  if (isICUFormat(result)) {
    return formatICU(result, params)
  }

  // Handle Laravel-style pluralization if value contains | separator and count is provided
  if (result.includes('|') && 'count' in params) {
    const count = Number(params.count)
    const forms = result.split('|')
    result = selectPluralForm(forms, count)
  }

  // Replace :parameter style placeholders (Laravel-style)
  if (result.includes(':')) {
    for (const paramKey in params) {
      if (!Object.prototype.hasOwnProperty.call(params, paramKey))
        continue
      const token = `:${paramKey}`
      if (result.includes(token)) {
        const replacement = String(params[paramKey])
        result = result.replaceAll(token, () => replacement)
      }
    }
  }

  return result
}

// =============================================================================
// Text Direction
// =============================================================================

/**
 * Language subtags whose DEFAULT script is right-to-left.
 *
 * Keyed by the ISO 639 language subtag rather than by full locale, because
 * direction is a property of the writing system: `ar` and `ar-EG` differ in
 * region, not in which of these two lists the language belongs to.
 *
 * Membership follows CLDR's default script per language, so languages that are
 * usually written in Latin today are absent even where an Arabic-script
 * orthography also exists — Hausa (Ajami) and Kurmanji Kurdish are the ones
 * people expect to find here. Those are reached by their script subtag
 * (`ha-Arab`) or by the language that actually denotes the RTL variety
 * (`ckb` for Sorani), which is what keeps `ku` and `ha` from mis-flipping every
 * page that uses them in their ordinary Latin form.
 */
const RTL_LANGUAGES: ReadonlySet<string> = new Set([
  'ar', // Arabic
  'arc', // Aramaic
  'ckb', // Central Kurdish (Sorani)
  'dv', // Divehi
  'fa', // Persian
  'he', // Hebrew
  'khw', // Khowar
  'ks', // Kashmiri
  'nqo', // N'Ko
  'prs', // Dari
  'ps', // Pashto
  'sd', // Sindhi
  'syr', // Syriac
  'ug', // Uyghur
  'ur', // Urdu
  'uz-af', // Uzbek (Afghanistan)
  'yi', // Yiddish
])

/**
 * Script subtags written right-to-left.
 *
 * An explicit script wins over the language default in both directions, which
 * is the only way to tell `pa-Guru` from `pa-Arab`, or Ajami Hausa (`ha-Arab`)
 * from the Latin orthography that `ha` alone means.
 */
const RTL_SCRIPTS: ReadonlySet<string> = new Set([
  'adlm',
  'arab',
  'aran',
  'hebr',
  'nkoo',
  'rohg',
  'syrc',
  'thaa',
  'yezi',
])

/** Text direction of a document or element. */
export type TextDirection = 'ltr' | 'rtl'

/**
 * Resolve the writing direction of a BCP 47 locale tag.
 *
 * An explicit script subtag decides on its own; otherwise the language subtag
 * does. Anything unrecognised is `'ltr'`, which is both the CSS initial value
 * and the safer guess.
 *
 * @example
 * getLocaleDirection('en')        // 'ltr'
 * getLocaleDirection('ar-EG')     // 'rtl'
 * getLocaleDirection('ha-Arab')   // 'rtl' — script overrides the language
 * getLocaleDirection('fa-Latn')   // 'ltr' — and in the other direction too
 */
export function getLocaleDirection(locale: string | undefined | null): TextDirection {
  if (!locale)
    return 'ltr'

  const subtags = locale.trim().toLowerCase().replace(/_/g, '-').split('-')
  const language = subtags[0]
  if (!language)
    return 'ltr'

  // A four-letter subtag in second position is a script (BCP 47 ordering).
  const script = subtags[1]?.length === 4 ? subtags[1] : undefined
  if (script)
    return RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr'

  // `uz-af` is the one region-qualified entry, so check the two-subtag form
  // before falling back to the bare language.
  if (subtags.length > 1 && RTL_LANGUAGES.has(`${language}-${subtags[1]}`))
    return 'rtl'

  return RTL_LANGUAGES.has(language) ? 'rtl' : 'ltr'
}

/**
 * Whether a locale is written right-to-left.
 *
 * @example
 * isRtlLocale('he')  // true
 * isRtlLocale('en')  // false
 */
export function isRtlLocale(locale: string | undefined | null): boolean {
  return getLocaleDirection(locale) === 'rtl'
}

/**
 * Process @translate directive
 */
// eslint-disable-next-line pickier/no-unused-vars
export async function processTranslateDirective(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
): Promise<string> {
  let output = template

  // Match @translate(...) ... @endtranslate blocks without crossing another @translate(...) call
  const fixedTranslateRegex = /@translate\(\s*['"]([^'"]+)['"]\s*(?:,\s*(\{[^}]*\})\s*)?\)((?:(?!@translate\s*\()[\s\S])*?)@endtranslate/g

  // Get the i18n configuration
  const i18nConfig = {
    ...defaultI18nConfig,
    ...options.i18n,
  }

  // Load translations for the current locale
  // eslint-disable-next-line ts/no-top-level-await
  const translations = await loadTranslation(i18nConfig.locale, options)

  // Add translations to context for use in expressions
  context.__translations = translations
  context.__locale = i18nConfig.locale
  context.__i18nConfig = i18nConfig

  // Process @translate with content blocks first
  // eslint-disable-next-line ts/no-top-level-await
  output = await replaceAsync(output, fixedTranslateRegex, async (_match, key, paramsStr, content, _offset) => {
    try {
      // Parse parameters if provided
      let params: Record<string, any> = {}
      if (paramsStr) {
        try {
          // Try multiple approaches to parse the object
          const approaches = [
            // Direct JSON parsing
            () => JSON.parse(paramsStr),
            // Parse with wrapper
            () => {
              const jsonStr = `{"data":${paramsStr}}`
              const parsed = JSON.parse(jsonStr)
              return typeof parsed.data === 'object' ? parsed.data : {}
            },
            // Safe evaluation approach
            () => {
              return safeEvaluateObject(paramsStr, context)
            },
          ]

          // Try each approach until one works
          for (const approach of approaches) {
            try {
              params = approach()
              if (Object.keys(params).length > 0) {
                break
              }
            }
            catch {
              // Continue to next approach
            }
          }
        }
        catch (error) {
          if (options.debug) {
            console.error(`Error parsing parameters for @translate directive:`, error)
          }
        }
      }

      // Get the translation
      const translation = getTranslation(key, translations, i18nConfig.fallbackToKey, params)

      // Return the translation or fallback to the content if no translation found
      return translation ? escapeInterpolatedHtmlValue(output, _offset, translation, false, _match.length) : content.trim()
    }
    catch (error) {
      if (options.debug) {
        console.error(`Error processing @translate directive:`, error)
      }

      return inlineError('Translate', `Error in @translate('${key}'): ${error instanceof Error ? error.message : String(error)}`, ErrorCodes.EVALUATION_ERROR)
    }
  })

  // Process inline @translate directive
  const inlineTranslateRegex = /@translate\(\s*['"]([^'"]+)['"]\s*(?:,\s*(\{[^}]+\})\s*)?\)/g

  // Fix for potential template transformation issues
  if (options.debug) {
    console.warn(`Processing translations in template. Sections: ${output.includes('<h2>Translation with Parameters</h2>') ? 'Parameters section found' : 'Parameters section missing'}`)

    // Check which matching expressions are found
    const matches = [...output.matchAll(inlineTranslateRegex)]
    console.warn(`Found ${matches.length} @translate matches`)
    matches.forEach((m, i) => console.warn(`Match ${i}: ${m[0]}, Key: ${m[1]}, Params: ${m[2] || 'none'}`))
  }

  // Create a safer regex that doesn't consume too much content
  // The original regex /@translate\(\s*['"]([^'"]+)['"]\s*(?:,\s*(\{[^}]+\})\s*)?\)/g could be too greedy
  const fixedInlineTranslateRegex = /@translate\(\s*['"]([^'"]+)['"]\s*(?:,\s*(\{[^}]*\})\s*)?\)/g

  // eslint-disable-next-line ts/no-top-level-await
  output = await replaceAsync(output, fixedInlineTranslateRegex, async (_match, key, paramsStr, _offset) => {
    try {
      // Parse parameters if provided
      let params: Record<string, any> = {}
      if (paramsStr) {
        try {
          // Try multiple approaches to parse the object
          const approaches = [
            // Direct JSON parsing
            () => JSON.parse(paramsStr),
            // Parse with wrapper
            () => {
              const jsonStr = `{"data":${paramsStr}}`
              const parsed = JSON.parse(jsonStr)
              return typeof parsed.data === 'object' ? parsed.data : {}
            },
            // Safe evaluation approach
            () => {
              return safeEvaluateObject(paramsStr, context)
            },
          ]

          // Try each approach until one works
          for (const approach of approaches) {
            try {
              params = approach()
              if (Object.keys(params).length > 0) {
                break
              }
            }
            catch {
              // Continue to next approach
            }
          }
        }
        catch (error) {
          if (options.debug) {
            console.error(`Error parsing parameters for @translate directive:`, error)
          }
        }
      }

      // Get the translation
      return escapeInterpolatedHtmlValue(output, _offset, getTranslation(key, translations, i18nConfig.fallbackToKey, params), false, _match.length)
    }
    catch (error) {
      if (options.debug) {
        console.error(`Error processing @translate directive:`, error)
      }

      return inlineError('Translate', `Error in @translate('${key}'): ${error instanceof Error ? error.message : String(error)}`, ErrorCodes.EVALUATION_ERROR)
    }
  })

  return output
}

// Helper for async replacements in regex
async function replaceAsync(
  str: string,
  regex: RegExp,
  asyncFn: (
    match: string,
    ...groups: any[]
  ) => Promise<string>,
): Promise<string> {
  const promises: Promise<{ match: string, replacement: string }>[] = []
  str.replace(regex, (match, ...args) => {
    const promise = asyncFn(match, ...args).then(replacement => ({
      match,
      replacement,
    }))
    promises.push(promise)
    return match
  })

  const results = await Promise.all(promises)
  return results.reduce(
    (str, { match, replacement }) => str.replace(match, () => replacement),
    str,
  )
}

/**
 * Create a translation filter for expressions
 */
export function createTranslateFilter(
  translations: Record<string, any>,
  fallbackToKey: boolean = true,
): (value: string, params?: Record<string, any>) => string {
  return (value: string, params: Record<string, any> = {}) => {
    return getTranslation(value, translations, fallbackToKey, params)
  }
}
