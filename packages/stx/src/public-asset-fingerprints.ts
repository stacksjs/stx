import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, extname, resolve, sep } from 'node:path'

const aliasPattern = /\.stx-([a-f0-9]{16})(\.[a-z0-9]+)$/i
const assetExtension = /\.(?:avif|css|gif|ico|jpe?g|js|mjs|png|svg|webp|woff2?|ttf|otf)$/i
const alreadyFingerprinted = /[.-][a-f0-9]{8,}\.[a-z0-9]+$/i
const queryOrHashPattern = /[?#]/
const internalPrefixPattern = /^\/(?:_stx|__stx|resources)\//
const httpProtocolPattern = /^https?:\/\//i
const whitespaceSplitPattern = /\s+/
const immutable = 'public, max-age=31536000, immutable'

// The tags a link preview reads its picture from. Crawlers and chat apps keep
// their copy under the URL they were given, and these tags have to carry a full
// address, so a new picture under the old name is not seen until that copy expires.
const socialImages = new Set(['og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src'])
const fingerprintedLinkRels = new Set(['stylesheet', 'icon', 'apple-touch-icon', 'modulepreload'])
const preloadAsTypes = new Set(['image', 'script', 'style'])

type AssetRoot = { directory: string, prefix?: string }
type Publish = (pathname: string, bytes: Buffer) => void
interface PublicAssetFingerprinter {
  /**
   * `host` is the host the page was requested on. Given it, a social image tag
   * that names this site by its full address is fingerprinted like a local path.
   */
  rewrite: (response: Response, host?: string) => Response
  respond: (path: string, head: boolean) => Promise<Response> | undefined
}

function localPath(url: string): string | undefined {
  if (!url.startsWith('/') || url.startsWith('//') || queryOrHashPattern.test(url)) return
  try {
    const pathname = url.includes('%') ? decodeURIComponent(url) : url
    if (pathname.includes('\\') || pathname.includes('\0') || pathname.startsWith('//')
      || pathname.includes('/.')
      || internalPrefixPattern.test(pathname)) return
    return pathname
  }
  catch { return }
}

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}

function isSrcsetSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13
}

/** Walk srcset URL tokens without splitting data URLs or comma-containing filenames. */
function fingerprintSourceSet(value: string, fingerprint: (url: string) => string): string {
  const len = value.length
  let offset = 0
  let copied = 0
  let output = ''
  while (offset < len) {
    while (offset < len) {
      const code = value.charCodeAt(offset)
      if (!isSrcsetSpace(code) && code !== 44) break // ','
      offset++
    }
    const start = offset
    while (offset < len && !isSrcsetSpace(value.charCodeAt(offset))) offset++
    let end = offset
    while (end > start && value.charCodeAt(end - 1) === 44) end--
    const url = value.slice(start, end)
    const hashed = fingerprint(url)
    if (hashed !== url) {
      output += value.slice(copied, start) + hashed
      copied = end
    }
    // A trailing comma terminated a descriptor-less candidate. Otherwise,
    // skip its density or width descriptor up to the next separator.
    if (offset === end) {
      const separator = value.indexOf(',', offset)
      offset = separator === -1 ? len : separator + 1
    }
  }
  return copied === 0 ? value : output + value.slice(copied)
}

/** Resolve exactly what the public mount can serve. A symlink cannot escape its root. */
export function createPublicAssetFingerprinter(roots: AssetRoot[], publish?: Publish): PublicAssetFingerprinter {
  const locations = roots.flatMap(({ directory, prefix }) => {
    try { return [{ directory: realpathSync(directory), prefix: prefix ?? '/' }] }
    catch { return [] }
  })
  const versions = new Map<string, { stamp: string, hash: string }>()

  function asset(pathname: string) {
    for (const { directory, prefix } of locations) {
      if (!pathname.startsWith(prefix)) continue
      try {
        const file = realpathSync(resolve(directory, pathname.slice(prefix.length)))
        if (!file.startsWith(directory + sep)) continue
        const stat = statSync(file, { bigint: true })
        if (!stat.isFile()) continue
        return { file, stamp: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` }
      }
      catch { /* This mount has no such asset. */ }
    }
  }

  function fingerprint(url: string): string {
    const pathname = localPath(url)
    if (!pathname || !assetExtension.test(pathname) || alreadyFingerprinted.test(pathname)) return url
    const source = asset(pathname)
    if (!source) return url
    const previous = versions.get(pathname)
    const ext = extname(pathname)
    if (!url.endsWith(ext)) return url
    const alias = (hash: string) => `${url.slice(0, -ext.length)}.stx-${hash}${ext}`
    if (previous?.stamp === source.stamp) return alias(previous.hash)
    let bytes: Buffer
    try { bytes = readFileSync(source.file) }
    catch { return url }
    const hash = digest(bytes)
    publish?.(pathname.replace(/\.[^.]+$/, `.stx-${hash}${ext}`), bytes)
    versions.set(pathname, { stamp: source.stamp, hash })
    return alias(hash)
  }

  /** A local path, or this site's own address in front of one. Any other host is left alone. */
  function fingerprintOwn(url: string, hostHostname: string | undefined): string {
    if (url.startsWith('/')) return fingerprint(url)
    if (!hostHostname || !httpProtocolPattern.test(url)) return url
    const pathStart = url.indexOf('/', url.indexOf('://') + 3)
    if (pathStart === -1) return url
    try {
      const parsed = new URL(url)
      if (parsed.username || parsed.password || parsed.hostname !== hostHostname) return url
    }
    catch { return url }
    const pathPart = url.slice(pathStart)
    const versioned = fingerprint(pathPart)
    return versioned === pathPart ? url : url.slice(0, pathStart) + versioned
  }

  function respond(path: string, head: boolean): Promise<Response> | undefined {
    if (locations.length === 0 || !path.includes('.stx-')) return
    const pathname = localPath(path)
    const match = pathname && aliasPattern.exec(pathname)
    if (!match || !pathname || !assetExtension.test(pathname)) return
    const original = pathname.slice(0, -match[0].length) + match[2]
    return (async () => {
      const source = asset(original)
      if (source) {
        try {
          // Verify the same bytes sent to the client. A stale URL must never
          // cache the new file under the previous release's immutable name.
          const bytes = await readFile(source.file)
          if (digest(bytes) === match[1])
            return new Response(head ? null : bytes, { headers: {
              'Content-Type': Bun.file(source.file).type || 'application/octet-stream',
              'Content-Length': String(bytes.length),
              'Cache-Control': immutable,
            } })
        }
        catch { /* The original disappeared during a rollout. */ }
      }
      return new Response(head ? null : 'Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
    })()
  }

  function rewrite(response: Response, host?: string): Response {
    // An error page links the same stylesheets as any other. Left unversioned, it would
    // show whatever copy a cache still holds from an earlier release.
    if (locations.length === 0 || response.status === 206 || !response.body || response.bodyUsed
      || !response.headers.get('Content-Type')?.includes('text/html') || response.headers.has('Content-Encoding')) return response

    let hostHostname: string | undefined
    let hostParsed = false
    const resolveHostHostname = (): string | undefined => {
      if (!hostParsed) {
        hostParsed = true
        if (host) {
          try { hostHostname = new URL(`http://${host}`).hostname }
          catch { hostHostname = undefined }
        }
      }
      return hostHostname
    }

    function attribute(element: HTMLRewriterTypes.Element, name: string) {
      const value = element.getAttribute(name)
      if (!value) return
      const versioned = fingerprint(value)
      if (versioned !== value) element.setAttribute(name, versioned)
    }

    function sourceSet(element: HTMLRewriterTypes.Element, name: string) {
      const value = element.getAttribute(name)
      if (!value) return
      const versioned = fingerprintSourceSet(value, fingerprint)
      if (versioned !== value) element.setAttribute(name, versioned)
    }

    const marker = ':not([data-stx-no-fingerprint])'
    const headers = new Headers(response.headers)
    headers.delete('Content-Length')
    headers.delete('ETag')
    return new HTMLRewriter()
      .on(`img${marker},source${marker},script${marker},audio${marker},video${marker}`, {
        element(element) {
          attribute(element, 'src')
          attribute(element, 'poster')
          sourceSet(element, 'srcset')
        },
      })
      .on(`link${marker}`, {
        element(element) {
          const relAttr = element.getAttribute('rel')
          if (!relAttr) return
          const rel = relAttr.toLowerCase().split(whitespaceSplitPattern)
          const as = element.getAttribute('as')?.toLowerCase()
          if (!rel.some(value => fingerprintedLinkRels.has(value))
            && !(rel.includes('preload') && as !== undefined && preloadAsTypes.has(as))) return
          attribute(element, 'href')
          sourceSet(element, 'imagesrcset')
        },
      })
      .on(`meta${marker}`, {
        element(element) {
          const key = (element.getAttribute('property') ?? element.getAttribute('name'))?.toLowerCase()
          const value = key && socialImages.has(key) ? element.getAttribute('content') : undefined
          if (!value) return
          const versioned = fingerprintOwn(value, resolveHostHostname())
          if (versioned !== value) element.setAttribute('content', versioned)
        },
      })
      .transform(new Response(response.body, { status: response.status, statusText: response.statusText, headers }))
  }

  return { rewrite, respond }
}

/** The output already contains the public files under their original URLs. */
export async function fingerprintBuiltPages(outputDir: string, pages: Iterable<string>): Promise<void> {
  const assets = createPublicAssetFingerprinter([{ directory: outputDir }], (pathname, bytes) => {
    const file = resolve(outputDir, `.${pathname}`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  })
  for (const path of pages) {
    const page = Bun.file(path)
    const html = await page.text()
    const transformed = await assets.rewrite(new Response(html, { headers: { 'Content-Type': 'text/html' } })).text()
    if (transformed !== html) await Bun.write(page, transformed)
  }
}
