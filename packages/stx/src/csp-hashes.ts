import { createHash } from 'node:crypto'
import { parseAttributes } from './component-processing'
import { addNonceToInlineContent, generateCspHeader, generateCspMetaTag } from './csp'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import type { CspConfig, CspDirectives } from './types'

const STYLE_TAG_FILTER = new Set(['style'])
const META_TAG_FILTER = new Set(['meta'])
const SCRIPT_STYLE_TAG_FILTER = new Set(['script', 'style'])
const EXECUTABLE_SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript'])
const ISLAND_SRC_RE = /^\/_stx\/islands\/[a-f0-9]{1,16}\.js$/
const ISLAND_INTEGRITY_RE = /^sha384-[A-Za-z0-9+/]{64}$/
const EXTERNALIZED_SRC_RE = /^(?:\/_stx\/(?:runtime(?:-(?:data|overlays))?|router|modules)\.[a-f0-9]{1,16}|\/_stx-fragments\/modules\.[a-f0-9]{16})\.js$/
const EXTERNALIZED_INTEGRITY_RE = /^sha256-[A-Za-z0-9+/]{43}=$/
const HEAD_OPEN_RE = /<head\b[^>]*>/i
const LEADING_CHARSET_RE = /\s*<meta\b[^>]*\bcharset\s*=[^>]*>/iy
const NONCE_CI_RE = /nonce/i
const STYLE_OPEN_CI_RE = /<style\b/i
const SCRIPT_OPEN_CI_RE = /<script\b/i

/** Hash the text the HTML parser sees, including its newline normalization. */
function hash(text: string): string {
  const normalized = (text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text)
  const clean = normalized.includes('\0') ? normalized.replaceAll('\0', '\uFFFD') : normalized
  return `'sha256-${createHash('sha256').update(clean).digest('base64')}'`
}

export function collectCspHashes(html: string): { scripts: string[], styles: string[] } {
  const scripts = new Set<string>()
  const styles = new Set<string>()
  if (html.includes('<script') || SCRIPT_OPEN_CI_RE.test(html)) {
    for (const script of scanHtmlScriptElements(html)) {
      const attrs = Object.fromEntries(parseAttributes(script.attrs).map(attr => [attr.name.toLowerCase(), attr.value]))
      const type = typeof attrs.type === 'string' ? attrs.type.toLowerCase().trim() : ''
      // The island descriptor is inert. Its loader copies this integrity value
      // onto the executable script when the island is first used.
      if (type === 'stx/island' && attrs['data-stx-island']) {
        const source = attrs['data-stx-src']
        const integrity = attrs['data-stx-integrity']
        if (typeof source === 'string' && ISLAND_SRC_RE.test(source)
          && typeof integrity === 'string' && ISLAND_INTEGRITY_RE.test(integrity))
          scripts.add(`'${integrity}'`)
        continue
      }
      if (!EXECUTABLE_SCRIPT_TYPES.has(type)) continue
      if (!('src' in attrs)) {
        scripts.add(hash(html.slice(script.bodyStart, script.bodyEnd)))
        continue
      }
      // Both static extraction passes identify their own content-addressed scripts.
      // External scripts written by the author keep the caller's source policy.
      if ('data-stx-externalized' in attrs && typeof attrs.src === 'string'
        && EXTERNALIZED_SRC_RE.test(attrs.src)
        && typeof attrs.integrity === 'string' && EXTERNALIZED_INTEGRITY_RE.test(attrs.integrity))
        scripts.add(`'${attrs.integrity}'`)
    }
  }
  if (html.includes('<style') || STYLE_OPEN_CI_RE.test(html)) {
    const tags = scanHtmlTags(html, STYLE_TAG_FILTER, () => false)
    for (let i = 0; i < tags.length - 1; i++) {
      if (!tags[i].closing && tags[i + 1].closing) {
        styles.add(hash(html.slice(tags[i].end, tags[i + 1].start)))
        i++
      }
    }
  }
  return { scripts: [...scripts], styles: [...styles] }
}

/** Retain the caller's source policy; add hashes without permitting eval. */
export function hashedCspDirectives(html: string, directives: CspDirectives): CspDirectives {
  const { scripts, styles } = collectCspHashes(html)
  const result = { ...directives }
  const add = (key: 'script-src' | 'style-src', hashes: string[]): void => {
    const sources = result[key] ?? result['default-src'] ?? []
    // CSP ignores unsafe-inline when hashes are present. Do not accidentally
    // revoke a caller's explicit permission for runtime-generated styles.
    if (key === 'style-src' && sources.includes("'unsafe-inline'")) return
    result[key] = [...new Set([...sources.filter(source => source !== "'none'"), ...hashes])]
  }
  add('script-src', scripts)
  add('style-src', styles)
  // When element-specific directives exist, they override their base source.
  for (const [key, hashes] of [['script-src-elem', scripts], ['style-src-elem', styles]] as const) {
    const sources = (result as Record<string, unknown>)[key]
    if (Array.isArray(sources) && !(key === 'style-src-elem' && sources.includes("'unsafe-inline'"))) (result as Record<string, unknown>)[key] = [...new Set([...sources.filter(source => source !== "'none'"), ...hashes])]
  }
  return result
}

export function finalizeCspHashes(html: string, config: Partial<CspConfig>, shared?: CspDirectives, extraHashSources?: readonly string[]): string {
  if (!config.enabled || !config.useHashes) return html
  if (config.useNonce) throw new Error('CSP useHashes and useNonce are mutually exclusive')
  const placeholder = '<!--stx:csp-hashes-->'
  let hasDirective = html.includes(placeholder)
  if (html.includes('data-stx-csp-policy')) {
    const metaTags = scanHtmlTags(html, META_TAG_FILTER, (h, s, e) => h.indexOf('data-stx-csp-policy', s) !== -1 && h.indexOf('data-stx-csp-policy', s) < e)
    for (let i = metaTags.length - 1; i >= 0; i--) {
      const tag = metaTags[i]!
      if (!tag.closing && tag.attributes && parseAttributes(tag.attributes).some(attr => attr.name === 'data-stx-csp-policy')) {
        hasDirective = true
        html = html.slice(0, tag.start) + html.slice(tag.end)
      }
    }
  }
  if (html.includes(placeholder))
    html = html.replaceAll(placeholder, '')
  if ((!config.addMetaTag && !hasDirective) || config.reportOnly) return html
  const hashSource = extraHashSources?.length ? [html, ...extraHashSources].join('\n') : html
  const meta = generateCspMetaTag(shared ?? hashedCspDirectives(hashSource, config.directives ?? {})).replace('<meta ', '<meta data-stx-csp-policy ')
  const head = HEAD_OPEN_RE.exec(html)
  if (!head) return html
  const afterHead = head.index + head[0].length
  LEADING_CHARSET_RE.lastIndex = afterHead
  const charset = LEADING_CHARSET_RE.exec(html)
  const at = afterHead + (charset?.[0].length ?? 0)
  return html.slice(0, at) + meta + html.slice(at)
}

export function hashedCspHeader(html: string, config: Partial<CspConfig>): string {
  return generateCspHeader(hashedCspDirectives(html, config.directives ?? {}))
}

/**
 * The nonce a rendered page's own scripts carry, which is the one its policy
 * has to name: the CSP registry's, else the runtime's. Undefined when the
 * page was rendered without a nonce.
 */
export function documentCspNonce(html: string): string | undefined {
  if (!html.includes('nonce') && !NONCE_CI_RE.test(html))
    return undefined
  let runtimeNonce: string | undefined
  for (const script of scanHtmlScriptElements(html)) {
    const raw = script.attrs
    if (!raw.includes('data-stx-csp') && !raw.includes('data-stx-runtime'))
      continue
    const attrs = Object.fromEntries(parseAttributes(raw).map(attr => [attr.name, attr.value]))
    if (typeof attrs.nonce !== 'string' || !attrs.nonce)
      continue
    if ('data-stx-csp' in attrs)
      return attrs.nonce
    if (runtimeNonce === undefined && 'data-stx-runtime' in attrs)
      runtimeNonce = attrs.nonce
  }
  return runtimeNonce
}

const NONCE_ATTRIBUTE = /(\s)nonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/i

/**
 * Give every script and style that already carries a nonce the page's one.
 *
 * A response has one policy and so one nonce. Markup rendered under another
 * nonce (a component or partial kept from an earlier render, a fragment
 * stamped by its own context) arrives with a nonce the policy does not name,
 * and the browser refuses it. `addNonceToInlineContent` leaves a tag that has
 * a nonce alone, so without this such a script never runs: a component's
 * factory call, for one, and the component stays unhydrated.
 */
export function unifyDocumentNonces(html: string, nonce: string): string {
  if (!html.includes('nonce') && !NONCE_CI_RE.test(html))
    return html
  const parts: string[] = []
  let cursor = 0
  for (const tag of scanHtmlTags(html, SCRIPT_STYLE_TAG_FILTER)) {
    if (tag.closing || !tag.attributes) continue
    if (!tag.attributes.includes('nonce') && !NONCE_CI_RE.test(tag.attributes)) continue
    const attrs = parseAttributes(tag.attributes)
    const current = attrs.find(attr => attr.name.toLowerCase() === 'nonce')
    if (!current || current.value === nonce) continue
    const source = html.slice(tag.start, tag.end)
    const rewritten = source.replace(NONCE_ATTRIBUTE, (_match, space: string) => `${space}nonce="${nonce}"`)
    if (rewritten === source) continue
    parts.push(html.slice(cursor, tag.start), rewritten)
    cursor = tag.end
  }
  if (!parts.length) return html
  parts.push(html.slice(cursor))
  return parts.join('')
}

/** Reconcile compiler authorization after a server adds router/asset scripts. */
export function finalizeCspDocument(html: string, config?: Partial<CspConfig>, extraHashSources?: readonly string[]): string {
  if (!config?.enabled) return html
  if (config.useNonce) {
    const nonce = documentCspNonce(html)
    if (nonce) html = addNonceToInlineContent(unifyDocumentNonces(html, nonce), nonce)
  }
  return finalizeCspHashes(html, config, undefined, extraHashSources)
}
