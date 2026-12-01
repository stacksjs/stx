import type { StxOptions } from './types'
import fs from 'node:fs'
import path from 'node:path'
import { clearComponentCache, fileExists } from './utils'
import { clearRenderMemos } from './render-memo'
import { cacheEngineFingerprint } from './engine-fingerprint'
import { stateDir } from './state-dir'

/**
 * Cache entry structure
 */
interface CacheEntry {
  output: string
  mtime: number
  dependencies: Set<string>
}

// Memory cache for compiled templates
export const templateCache: Map<string, CacheEntry> = new Map()

// ── Dev Mode In-Memory Caches ──
// These caches persist across requests in the dev server process.
// They're invalidated by mtime checks, not by full cache clears.

/**
 * File content cache — avoids re-reading unchanged files from disk.
 * Key: absolute file path, Value: { content, mtime }
 */
const fileContentCache = new Map<string, { content: string, mtime: number }>()

/**
 * Read a file with mtime-based caching.
 * Returns cached content if file hasn't been modified since last read.
 *
 * Race-safe: stats → reads → re-stats. If the mtime moved between the
 * initial stat and the read, the content we just got may not match the
 * mtime we'd cache it under, so we retry up to 3 times. Without this,
 * a writer flushing the file between our stat() and our read() would
 * have us cache the *new* content under the *old* mtime — and the
 * subsequent invalidation never fires because the cached mtime already
 * "matches" the new file mtime on the next cache-hit check.
 */
export async function readFileCached(filePath: string): Promise<string> {
  const MAX_ATTEMPTS = 3
  let lastErr: unknown

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const stats1 = await fs.promises.stat(filePath)
      const mtime1 = stats1.mtime.getTime()

      const cached = fileContentCache.get(filePath)
      if (cached && cached.mtime === mtime1) {
        return cached.content
      }

      const content = await Bun.file(filePath).text()

      // Re-stat after read; if the file was rewritten in between, the
      // content we just read may correspond to a *newer* mtime than the
      // one we observed first. Cache under the post-read mtime so the
      // next mtime-changed write actually invalidates us.
      const stats2 = await fs.promises.stat(filePath)
      const mtime2 = stats2.mtime.getTime()

      if (mtime2 !== mtime1) {
        // The file moved under us — we can't be sure `content` and
        // `mtime2` correspond. Retry to get a consistent snapshot.
        continue
      }

      fileContentCache.set(filePath, { content, mtime: mtime2 })
      return content
    }
    catch (err) {
      lastErr = err
      // ENOENT / permission errors aren't worth retrying
      break
    }
  }

  fileContentCache.delete(filePath)
  throw new Error(`File not found: ${filePath}${lastErr ? ` (${(lastErr as Error).message})` : ''}`)
}

/**
 * Invalidate a specific file from the content cache.
 * Called by HMR when a file changes.
 */
export function invalidateFileCache(filePath: string): void {
  fileContentCache.delete(filePath)
}

/**
 * Invalidate all files matching a pattern from the content cache.
 */
export function invalidateFileCacheByDir(dirPath: string): void {
  for (const key of fileContentCache.keys()) {
    if (key.startsWith(dirPath)) {
      fileContentCache.delete(key)
    }
  }
}

/**
 * Cached signals runtime string.
 * This never changes between edits — only regenerated on stx package update.
 */
let _cachedSignalsRuntime: string | null = null
let _cachedSignalsRuntimeDev: string | null = null

/** The two runtime generators caching depends on (subset of `./signals`). */
type SignalsGenerators = Pick<
  typeof import('./signals'),
  'generateSignalsRuntime' | 'generateSignalsRuntimeDev'
>

/**
 * Test-only override for the signals generators.
 *
 * Tests that need to count generations (to tell a cache hit from a regenerate)
 * must NOT use Bun's `mock.module('./signals', …)`: it's process-global, isn't
 * restored at file boundaries, and import resolution happens during collection
 * — so the stub leaks into every signals test file loaded afterwards, replacing
 * the real runtime. This plain-module-state seam is set/cleared by a function
 * call within `afterAll`, so it never escapes the test that uses it.
 *
 * @internal
 */
let _signalsGeneratorsOverride: SignalsGenerators | null = null

/** @internal test-only — inject (or, with `null`, restore) the signals generators. */
export function __setSignalsGeneratorsForTest(generators: SignalsGenerators | null): void {
  _signalsGeneratorsOverride = generators
}

/**
 * Get the signals runtime with module-level caching.
 * The runtime is identical for every page and never changes during a dev session.
 */
export async function getCachedSignalsRuntime(debug = false): Promise<string> {
  const signals = _signalsGeneratorsOverride ?? await import('./signals')
  if (debug) {
    // In debug mode, always regenerate to avoid stale runtime issues
    return signals.generateSignalsRuntimeDev()
  }
  if (_cachedSignalsRuntime === null) {
    _cachedSignalsRuntime = signals.generateSignalsRuntime()
  }
  return _cachedSignalsRuntime!
}

/**
 * Cached router script string.
 */
let _cachedRouterScript: string | null = null

/**
 * Get the router script with module-level caching.
 */
export async function getCachedRouterScript(): Promise<string> {
  if (_cachedRouterScript === null) {
    const { getRouterScript } = await import('stx-router')
    _cachedRouterScript = getRouterScript()
  }
  return _cachedRouterScript!
}

/** A shared client script as serve mode references and serves it. */
export interface ServeClientAsset {
  content: string
  /** 16 hex characters, the same width the serve path uses for CSS. */
  hash: string
  /** `/_stx/<kind>.<hash>.js` */
  url: string
}

export type ServeClientAssetKind = 'runtime' | 'router'

/** Last content hashed per kind, so a render does not rehash ~100KB it hashed already. */
const _clientAssetHashes: Record<string, { content: string, hash: string }> = {}

/**
 * The signals runtime or the router, with the content-addressed URL serve mode
 * links it under.
 *
 * Both used to be served at fixed URLs (`/_stx/runtime.js`, `/_stx/router.js`)
 * with an hour's cache and a day of stale-while-revalidate. A fix to either one
 * then took hours to reach anybody: a CDN in front (Cloudflare raises a short
 * max-age to its own four-hour default) and every browser kept serving the old
 * file under the unchanged URL, so freshly rendered HTML ran against the
 * previous release's router. Naming the file after its content makes every
 * change a new URL, and lets an unchanged one be cached forever.
 *
 * The page and the endpoint both go through here, so the hash a page links to
 * is always the hash of what the endpoint returns for it.
 */
export async function getServeClientAsset(kind: ServeClientAssetKind, debug = false): Promise<ServeClientAsset> {
  const content = kind === 'runtime'
    ? await getCachedSignalsRuntime(debug)
    : await getCachedRouterScript()
  const memoKey = kind === 'runtime' && debug ? 'runtime-debug' : kind
  let memo = _clientAssetHashes[memoKey]
  if (!memo || memo.content !== content) {
    memo = { content, hash: Bun.hash(content).toString(16).padStart(16, '0').slice(0, 16) }
    _clientAssetHashes[memoKey] = memo
  }
  return { content, hash: memo.hash, url: `/_stx/${kind}.${memo.hash}.js` }
}

/**
 * The runtime or router this process links under `hash`, as the endpoint
 * answers it, or undefined when that is not the one it links now.
 */
export function servedClientAssetContent(kind: ServeClientAssetKind, hash: string): string | undefined {
  for (const key of kind === 'runtime' ? ['runtime', 'runtime-debug'] : [kind]) {
    const memo = _clientAssetHashes[key]
    if (memo?.hash === hash) return memo.content
  }
  return undefined
}

/**
 * Page module bundles (#1957) by content hash, for serve mode to answer at
 * `/_stx/modules.<hash>.js`.
 *
 * Inlined, a page's bundle travelled in its HTML and in every SPA fragment of
 * it: a phone re-downloaded and re-parsed up to ~250KB on each navigation and
 * could cache none of it. As a file named by its content, it is fetched once
 * and cached for good; a page reached again, or one sharing its modules, costs
 * nothing. Bounded by count and UTF-16 bytes, oldest first: a long dev session
 * with HMR mints new hashes. One oversized newest bundle may exceed the byte
 * budget to preserve its in-memory fallback when the state directory is read-only.
 */
const MODULE_BUNDLE_LIMIT = 500
const MODULE_BUNDLE_BYTES = 32 * 1024 * 1024
const _moduleBundles = new Map<string, string>()
let _moduleBundleBytes = 0

/** Where module bundles are also written, so every server process can answer. */
function moduleBundleFile(hash: string): string {
  return stateDir(process.cwd(), 'module-bundles', `${hash}.js`)
}

/** Registers a module bundle and returns the URL a page links it under. */
export function registerServeModuleBundle(code: string): string {
  const hash = Bun.hash(code).toString(16).padStart(16, '0').slice(0, 16)
  const previous = _moduleBundles.get(hash)
  const known = previous !== undefined
  if (known) {
    _moduleBundles.delete(hash)
    _moduleBundleBytes -= previous.length * 2
  }
  _moduleBundles.set(hash, code)
  // Budget UTF-16 bytes conservatively: 500 large bundles are not a bounded
  // footprint. Evicted immutable bundles remain available from the disk store.
  // Retain one oversized newest bundle so read-only state directories still
  // have the same in-memory fallback for the page that was just rendered.
  _moduleBundleBytes += code.length * 2
  while (_moduleBundles.size > 1 && (_moduleBundles.size > MODULE_BUNDLE_LIMIT || _moduleBundleBytes > MODULE_BUNDLE_BYTES)) {
    const oldest = _moduleBundles.keys().next().value as string
    _moduleBundleBytes -= _moduleBundles.get(oldest)!.length * 2
    _moduleBundles.delete(oldest)
  }
  // On disk too: behind a load balancer the page can be rendered by one
  // process and its bundle requested from another. Best effort; memory still
  // answers for this process when the disk cannot be written.
  if (!known) {
    try {
      const file = moduleBundleFile(hash)
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, code)
      }
    }
    catch {}
  }
  return `/_stx/modules.${hash}.js`
}

/** A module bundle by hash, or undefined for one never rendered on this machine. */
export function getServeModuleBundle(hash: string): string | undefined {
  if (!/^[0-9a-f]{16}$/.test(hash))
    return undefined
  const cached = _moduleBundles.get(hash)
  if (cached !== undefined)
    return cached
  try {
    return fs.readFileSync(moduleBundleFile(hash), 'utf8')
  }
  catch {
    return undefined
  }
}

/**
 * Clear all dev caches. Called during full rebuild or HMR reset.
 */
export function clearDevCaches(): void {
  fileContentCache.clear()
  clearComponentCache()
  clearRenderMemos()
  _cachedSignalsRuntime = null
  _cachedSignalsRuntimeDev = null
  _cachedRouterScript = null
}

function createCacheOptionsSignature(options: StxOptions): string {
  const signature = {
    debug: options.debug === true,
    middleware: (options.middleware ?? []).map(middleware => ({
      name: middleware.name,
      timing: middleware.timing,
      handler: String(middleware.handler),
    })),
    customDirectives: (options.customDirectives ?? []).map(directive => ({
      name: directive.name,
      hasEndTag: directive.hasEndTag === true,
      rawParams: directive.rawParams === true,
      handler: String(directive.handler),
    })),
  }

  return new Bun.CryptoHasher('sha1')
    .update(JSON.stringify(signature))
    .digest('hex')
}

export { cacheEngineFingerprint } from './engine-fingerprint'

/**
 * Check if a cached version of the template is available and valid
 */
export async function checkCache(filePath: string, options: StxOptions): Promise<string | null> {
  try {
    // Ensure cache directory exists
    if (!options.cachePath) return null
    const cachePath = path.resolve(options.cachePath)
    const cacheFile = path.join(cachePath, `${hashFilePath(filePath)}.html`)
    const metaFile = path.join(cachePath, `${hashFilePath(filePath)}.meta.json`)

    // Check if cache files exist
    if (!await fileExists(cacheFile) || !await fileExists(metaFile))
      return null

    // Read metadata
    const metaContent = await Bun.file(metaFile).text()
    const meta = JSON.parse(metaContent)

    // Check if cache version matches
    if (meta.cacheVersion !== options.cacheVersion)
      return null

    // Rendered by another stx: its output is not this one's to serve.
    if (meta.engine !== cacheEngineFingerprint())
      return null

    if (meta.optionsSignature !== createCacheOptionsSignature(options))
      return null

    // Check if source file has been modified
    const stats = await fs.promises.stat(filePath)
    if (stats.mtime.getTime() > meta.mtime)
      return null

    // Check if any dependencies have been modified
    for (const dep of meta.dependencies) {
      if (await fileExists(dep)) {
        const depStats = await fs.promises.stat(dep)
        if (depStats.mtime.getTime() > meta.mtime)
          return null
      }
      else {
        // Dependency doesn't exist anymore, invalidate cache
        return null
      }
    }

    // Cache is valid, return the cached output
    return await Bun.file(cacheFile).text()
  }
  catch (err) {
    // On any error, just return null to regenerate the template
    console.warn(`Cache error for ${filePath}:`, err)
    return null
  }
}

/**
 * Cache the processed template
 */
export async function cacheTemplate(
  filePath: string,
  output: string,
  dependencies: Set<string>,
  options: StxOptions,
): Promise<void> {
  try {
    // Ensure cache directory exists
    if (!options.cachePath) return
    const cachePath = path.resolve(options.cachePath)
    await fs.promises.mkdir(cachePath, { recursive: true })

    const cacheFile = path.join(cachePath, `${hashFilePath(filePath)}.html`)
    const metaFile = path.join(cachePath, `${hashFilePath(filePath)}.meta.json`)

    // Get file stats
    const stats = await fs.promises.stat(filePath)

    // Write the processed template
    await Bun.write(cacheFile, output)

    // Write metadata
    const meta = {
      sourcePath: filePath,
      mtime: stats.mtime.getTime(),
      dependencies: Array.from(dependencies),
      cacheVersion: options.cacheVersion,
      engine: cacheEngineFingerprint(),
      optionsSignature: createCacheOptionsSignature(options),
      generatedAt: Date.now(),
    }

    await Bun.write(metaFile, JSON.stringify(meta, null, 2))

    // Also store in memory cache
    templateCache.set(filePath, {
      output,
      mtime: stats.mtime.getTime(),
      dependencies,
    })
  }
  catch (err) {
    console.warn(`Failed to cache template ${filePath}:`, err)
  }
}

/**
 * Hash length for cache filenames.
 * 16 hex characters = 64 bits of entropy, providing:
 * - Sufficient collision resistance for typical project sizes (millions of files)
 * - Short enough for readable cache filenames
 * - Fast lookup in filesystem
 */
const CACHE_HASH_LENGTH = 16

/**
 * Create a hash of the file path for cache filenames
 *
 * Uses SHA-1 (fast, collision-resistant enough for cache keys) truncated to
 * CACHE_HASH_LENGTH characters. The truncated hash still provides strong
 * uniqueness guarantees for cache file identification.
 *
 * @param filePath - Absolute path to the template file
 * @returns A 16-character hex string suitable for use as a filename
 */
export function hashFilePath(filePath: string): string {
  const hash = new Bun.CryptoHasher('sha1').update(filePath).digest('hex')
  return hash.substring(0, CACHE_HASH_LENGTH)
}
