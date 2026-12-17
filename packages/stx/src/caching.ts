import type { RouterScriptFeatures } from 'stx-router'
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
const _cachedRouterVariants = new Map<string, string>()

function serializeRouterFeatures(features?: RouterScriptFeatures): string {
  if (!features) return ''
  return [
    features.screens === false ? '0' : '1',
    features.prefetchData === false ? '0' : '1',
    features.keepPages === false ? '0' : '1',
    features.interceptForms === false ? '0' : '1',
    features.prefetchVisible === false ? '0' : '1',
    features.progress === false ? '0' : '1',
    features.viewTransitions === false ? '0' : '1',
  ].join('')
}

/**
 * Get the router script with module-level caching.
 */
export async function getCachedRouterScript(features?: RouterScriptFeatures): Promise<string> {
  if (!features) {
    if (_cachedRouterScript === null) {
      const { getRouterScript } = await import('stx-router')
      _cachedRouterScript = getRouterScript()
    }
    return _cachedRouterScript!
  }
  const key = serializeRouterFeatures(features)
  let cached = _cachedRouterVariants.get(key)
  if (!cached) {
    const { getRouterScript } = await import('stx-router')
    cached = getRouterScript({ features })
    _cachedRouterVariants.set(key, cached)
  }
  return cached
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

export async function getServeClientAsset(kind: ServeClientAssetKind, debug = false, routerFeatures?: RouterScriptFeatures): Promise<ServeClientAsset> {
  const content = kind === 'runtime'
    ? await getCachedSignalsRuntime(debug)
    : await getCachedRouterScript(routerFeatures)
  const memoKey = kind === 'runtime'
    ? (debug ? 'runtime-debug' : 'runtime')
    : (routerFeatures ? `router:${serializeRouterFeatures(routerFeatures)}` : 'router')
  let memo = _clientAssetHashes[memoKey]
  if (!memo || memo.content !== content) {
    memo = { content, hash: Bun.hash(content).toString(16).padStart(16, '0').slice(0, 16) }
    _clientAssetHashes[memoKey] = memo
  }
  return { content, hash: memo.hash, url: `/_stx/${kind}.${memo.hash}.js` }
}

/**
 * Register a generated runtime or router variant (for example the lean base
 * signals runtime without optional data/overlay extensions) under
 * `/_stx/<kind>.<hash>.js` so `servedClientAssetContent()` and
 * `authorizeServeScripts()` resolve it consistently.
 */
export function registerServeClientAsset(kind: ServeClientAssetKind, memoKey: string, content: string): ServeClientAsset {
  const key = `${kind}:${memoKey}`
  let memo = _clientAssetHashes[key]
  if (!memo || memo.content !== content) {
    memo = { content, hash: Bun.hash(content).toString(16).padStart(16, '0').slice(0, 16) }
    _clientAssetHashes[key] = memo
  }
  return { content: memo.content, hash: memo.hash, url: `/_stx/${kind}.${memo.hash}.js` }
}

/**
 * The runtime or router this process links under `hash`, as the endpoint
 * answers it, or undefined when that is not the one it links now.
 */
export function servedClientAssetContent(kind: ServeClientAssetKind, hash: string): string | undefined {
  for (const [key, memo] of Object.entries(_clientAssetHashes)) {
    const matchesKind = key === kind || key.startsWith(`${kind}:`) || (kind === 'runtime' && key === 'runtime-debug')
    if (matchesKind && memo?.hash === hash) return memo.content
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
/**
 * The disk store is bounded too, but by disuse rather than count. A bundle is
 * served immutably for a year (`sharedScriptCacheControl`) and read back by
 * the CSS extractor (`linkedCssBundles`), so the question is never "how many"
 * but "can anything still reference this one". Serving a bundle marks it live
 * and the sweep refreshes what was served (see `_moduleBundleReads`), so age
 * means disuse rather than insertion order. The byte ceiling spares anything
 * newer than the minimum age, so a
 * build's own output is never swept while that build is still writing it --
 * which is also why the sweep needs no build-versus-serve mode of its own.
 *
 * Without this the store only grew: one app reached 27,375 files and 24GB,
 * 21GB of which no page had read in two days.
 */
const MODULE_BUNDLE_DISK_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const MODULE_BUNDLE_DISK_MIN_AGE_MS = 48 * 60 * 60 * 1000
const MODULE_BUNDLE_DISK_BYTES = 1024 * 1024 * 1024
const MODULE_BUNDLE_SWEEP_INTERVAL_MS = 60 * 60 * 1000
const _moduleBundles = new Map<string, string>()
/**
 * Hashes this process has served or re-registered since the last sweep.
 *
 * A bundle in active use is answered from memory and never touches the disk,
 * so its file would age out while pages still link it -- and the process
 * behind the balancer that does not hold it in memory would answer 404. The
 * sweep refreshes these files first, which keeps the mtime meaning "last time
 * any process served this" without a syscall on the request path.
 */
const _moduleBundleReads = new Set<string>()
let _moduleBundleBytes = 0
let _moduleBundleSweptAt = 0

/** Where module bundles are also written, so every server process can answer. */
function moduleBundleFile(hash: string): string {
  return stateDir(process.cwd(), 'module-bundles', `${hash}.js`)
}

/**
 * Drops bundles nothing has read in `MODULE_BUNDLE_DISK_MAX_AGE_MS`, then
 * oldest first until the store fits `MODULE_BUNDLE_DISK_BYTES`, never touching
 * one newer than `MODULE_BUNDLE_DISK_MIN_AGE_MS`.
 *
 * Throttled per process and best effort throughout: a read-only state
 * directory, or another process sweeping the same directory, leaves the store
 * as it is rather than failing a render.
 */
export function sweepServeModuleBundleDisk(now: number = Date.now()): void {
  if (now - _moduleBundleSweptAt < MODULE_BUNDLE_SWEEP_INTERVAL_MS)
    return
  _moduleBundleSweptAt = now
  try {
    const touched = new Date(now)
    for (const hash of _moduleBundleReads) {
      try {
        fs.utimesSync(moduleBundleFile(hash), touched, touched)
      }
      catch {}
    }
    _moduleBundleReads.clear()
    const dir = path.dirname(moduleBundleFile('0'.repeat(16)))
    const entries: { file: string, mtime: number, size: number }[] = []
    for (const name of fs.readdirSync(dir)) {
      if (!/^[0-9a-f]{16}\.js$/.test(name))
        continue
      const file = path.join(dir, name)
      try {
        const stats = fs.statSync(file)
        entries.push({ file, mtime: stats.mtimeMs, size: stats.size })
      }
      catch {}
    }
    // Oldest first, so one walk serves both the age pass and the byte ceiling.
    entries.sort((left, right) => left.mtime - right.mtime)
    let total = entries.reduce((sum, entry) => sum + entry.size, 0)
    for (const entry of entries) {
      const age = now - entry.mtime
      if (age < MODULE_BUNDLE_DISK_MIN_AGE_MS)
        break
      if (age < MODULE_BUNDLE_DISK_MAX_AGE_MS && total <= MODULE_BUNDLE_DISK_BYTES)
        break
      try {
        fs.unlinkSync(entry.file)
        total -= entry.size
      }
      catch {}
    }
  }
  catch {}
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
  // Checked even when memory already held the hash: a bundle the sweep took
  // while this process kept serving it from memory would otherwise never come
  // back, and another process behind the balancer would answer 404 for it.
  _moduleBundleReads.add(hash)
  try {
    const file = moduleBundleFile(hash)
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, code)
    }
    sweepServeModuleBundleDisk()
  }
  catch {}
  return `/_stx/modules.${hash}.js`
}

/** A module bundle by hash, or undefined for one never rendered on this machine. */
export function getServeModuleBundle(hash: string): string | undefined {
  if (!/^[0-9a-f]{16}$/.test(hash))
    return undefined
  // Either way the read marks the bundle live for the next sweep, so a page
  // served from HTML cached months ago keeps its bundle without re-rendering.
  const cached = _moduleBundles.get(hash)
  if (cached !== undefined) {
    _moduleBundleReads.add(hash)
    return cached
  }
  try {
    const code = fs.readFileSync(moduleBundleFile(hash), 'utf8')
    _moduleBundleReads.add(hash)
    return code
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
