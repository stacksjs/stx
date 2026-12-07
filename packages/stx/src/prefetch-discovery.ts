import { escapeAttr } from './builtins/escape'
import { headCloseIndex, tagAttributes } from './document-tags'
import { scanAtElementPosition } from './html-masking'

export interface PrefetchDataEndpoint {
  url: string
  method?: 'GET' | 'POST'
  body?: Record<string, unknown>
}

const MAX_DISCOVERED_ENDPOINTS = 8

/**
 * Path segments that indicate a write, side effect, or external network call.
 * Automatic discovery skips these so hovering a link never mutates state,
 * deletes data, logs a user out, or phones home behind their back.
 */
const MUTATING_PATH_RE = /(?:^|\/)(?:delete|remove|clean|kill|purge|shred|erase|toggle|create|save|reset|revoke|logout|signout|login|signin|install|uninstall|cancel|stop|start|run|exec|apply|set|clear|empty|protect|unprotect|export|send|submit|share|grant|write|upload|add|move|rename|close|quit|relaunch|check-updates|self-update|activity-visit|bughq-error)(?:$|\/|-|_)/i

/**
 * Function names that clearly belong to user-triggered actions rather than
 * initial page loads. `fetch()` calls inside these are skipped during static
 * POST discovery.
 */
const ACTION_FN_RE = /\b(?:async\s+)?(?:function\s+)?(?:do[A-Z]\w*|(?:handle|on)[A-Z]\w*|(?:delete|remove|clean|kill|purge|shred|erase|toggle|create|save|submit|reset|revoke|install|uninstall|cancel|stop|start|run|apply|clear|empty|protect|export|send|share|grant|write|upload)\w*)\s*(?:\([^)]*\)|\s*=\s*(?:async\s*)?\([^)]*\)\s*=>)\s*\{/g

const NO_PREFETCH_RE = /(?:\/\/|\/\*)\s*@no-prefetch\b/i

function isSafeRelativeApiUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false
  if (trimmed.includes('${') || /\s/.test(trimmed)) return false
  // Only warm API / JSON data endpoints automatically, never arbitrary page routes or static assets.
  if (!/^\/api(?:\/|$|\?)/.test(trimmed) && !trimmed.endsWith('.json')) return false
  if (MUTATING_PATH_RE.test(trimmed.split('?')[0]!)) return false
  return true
}

function normalizeDeclaredUrl(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null
  if (trimmed.includes('${') || /\s/.test(trimmed)) return null
  return trimmed
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function parseStaticJsonObject(source: string): Record<string, unknown> | undefined {
  const trimmed = source.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  }
  catch {
    // Allow simple JS object literals with unquoted keys / single quotes, e.g. `{ sizes: true }`
    const jsonish = trimmed
      .replace(/'([^'\\]*)'/g, '"$1"')
      .replace(/([{,]\s*)([a-zA-Z_$][\w$]*)(\s*:)/g, '$1"$2"$3')
      .replace(/,\s*([}\]])/g, '$1')
    try {
      const parsed = JSON.parse(jsonish)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : undefined
    }
    catch {
      return undefined
    }
  }
}

/** Find `[start, end)` character spans of action/mutation functions so we ignore POSTs inside them. */
function findActionFunctionSpans(code: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  ACTION_FN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ACTION_FN_RE.exec(code)) !== null) {
    const openBrace = code.indexOf('{', match.index + match[0].length - 1)
    if (openBrace === -1) continue
    let depth = 1
    let i = openBrace + 1
    let quote: string | null = null
    while (i < code.length && depth > 0) {
      const ch = code[i]!
      if (quote) {
        if (ch === '\\') { i += 2; continue }
        if (ch === quote) quote = null
      }
      else if (ch === '\'' || ch === '"' || ch === '`') {
        quote = ch
      }
      else if (ch === '/' && code[i + 1] === '/') {
        const nl = code.indexOf('\n', i + 2)
        i = nl === -1 ? code.length : nl + 1
        continue
      }
      else if (ch === '/' && code[i + 1] === '*') {
        const end = code.indexOf('*/', i + 2)
        i = end === -1 ? code.length : end + 2
        continue
      }
      else if (ch === '{') {
        depth++
      }
      else if (ch === '}') {
        depth--
      }
      i++
    }
    spans.push([openBrace, i])
  }
  return spans
}

function insideAnySpan(index: number, spans: Array<[number, number]>): boolean {
  for (const [start, end] of spans) {
    if (index >= start && index < end) return true
  }
  return false
}

function hasNoPrefetchBefore(code: string, index: number): boolean {
  // Only match `@no-prefetch` on the immediately preceding comment(s)/line before
  // this call, never bleeding across an earlier statement.
  const lookback = code.slice(Math.max(0, index - 160), index)
  const trimmed = lookback.trimEnd()
  const lines = trimmed.split('\n')
  const prevLine = lines.length >= 2 ? lines[lines.length - 2]! : ''
  const sameLine = lines[lines.length - 1] ?? ''
  return NO_PREFETCH_RE.test(sameLine) || (NO_PREFETCH_RE.test(prevLine) && !/[;{}]/.test(sameLine))
}

/** Extract the balanced argument list starting at the opening `(` of a call expression. */
function extractCallArgs(code: string, openParenIndex: number): string | null {
  if (code[openParenIndex] !== '(') return null
  let depth = 1
  let i = openParenIndex + 1
  let quote: string | null = null
  while (i < code.length && depth > 0) {
    const ch = code[i]!
    if (quote) {
      if (ch === '\\') { i += 2; continue }
      if (ch === quote) quote = null
    }
    else if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch
    }
    else if (ch === '(') {
      depth++
    }
    else if (ch === ')') {
      depth--
      if (depth === 0) return code.slice(openParenIndex + 1, i)
    }
    i++
  }
  return null
}

function splitTopLevelArgs(argsStr: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i]!
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = null
    }
    else if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch
    }
    else if (ch === '(' || ch === '{' || ch === '[') {
      depth++
    }
    else if (ch === ')' || ch === '}' || ch === ']') {
      depth--
    }
    else if (ch === ',' && depth === 0) {
      parts.push(argsStr.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = argsStr.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function parseStringLiteral(expr: string): string | null {
  const trimmed = expr.trim()
  if (trimmed.length < 2) return null
  const quote = trimmed[0]
  if ((quote !== '\'' && quote !== '"' && quote !== '`') || trimmed[trimmed.length - 1] !== quote)
    return null
  const inner = trimmed.slice(1, -1)
  if (quote === '`' && inner.includes('${')) return null
  // Reject concatenated expressions like `'/api/' + name`
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\') { i++; continue }
    if (inner[i] === quote) return null
  }
  return inner
}

function scanCodeForEndpoints(code: string, add: (ep: PrefetchDataEndpoint) => void): void {
  const actionSpans = findActionFunctionSpans(code)

  // 1. useFetch('/api/...') / useQuery('/api/...')
  const hookRe = /\b(?:useFetch|useQuery)\s*\(/g
  let match: RegExpExecArray | null
  while ((match = hookRe.exec(code)) !== null) {
    if (hasNoPrefetchBefore(code, match.index)) continue
    const openIdx = match.index + match[0].length - 1
    const rawArgs = extractCallArgs(code, openIdx)
    if (!rawArgs) continue
    const args = splitTopLevelArgs(rawArgs)
    const url = args[0] ? parseStringLiteral(args[0]) : null
    if (!url || !isSafeRelativeApiUrl(url)) continue
    const opts = args[1] || ''
    if (/\bimmediate\s*:\s*false\b/.test(opts) || /\bprefetch\s*:\s*false\b/.test(opts)) continue
    const methodMatch = /\bmethod\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/i.exec(opts)
    const method = methodMatch ? methodMatch[1]!.toUpperCase() : 'GET'
    if (method !== 'GET' && method !== 'POST') continue
    if (method === 'POST' && insideAnySpan(match.index, actionSpans)) continue
    let body: Record<string, unknown> | undefined
    const bodyMatch = /\bbody\s*:\s*(?:JSON\.stringify\s*\(\s*)?(\{[\s\S]*?\})/.exec(opts)
    if (bodyMatch) body = parseStaticJsonObject(bodyMatch[1]!)
    add(method === 'POST' ? { url, method: 'POST', ...(body ? { body } : {}) } : { url })
  }

  // 2. fetch('/api/...')
  const fetchRe = /\bfetch\s*\(/g
  while ((match = fetchRe.exec(code)) !== null) {
    // Skip method calls like `obj.fetch(`
    const before = code[match.index - 1]
    if (before === '.') continue
    if (hasNoPrefetchBefore(code, match.index)) continue
    const openIdx = match.index + match[0].length - 1
    const rawArgs = extractCallArgs(code, openIdx)
    if (!rawArgs) continue
    const args = splitTopLevelArgs(rawArgs)
    const url = args[0] ? parseStringLiteral(args[0]) : null
    if (!url || !isSafeRelativeApiUrl(url)) continue
    const opts = args[1] || ''
    const methodMatch = /\bmethod\s*:\s*['"](GET|POST|PUT|PATCH|DELETE)['"]/i.exec(opts)
    const method = methodMatch ? methodMatch[1]!.toUpperCase() : 'GET'
    if (method !== 'GET' && method !== 'POST') continue
    if (insideAnySpan(match.index, actionSpans)) continue
    let body: Record<string, unknown> | undefined
    if (method === 'POST') {
      const bodyMatch = /\bbody\s*:\s*(?:JSON\.stringify\s*\(\s*)?(\{[\s\S]*?\})/.exec(opts)
      if (bodyMatch) {
        body = parseStaticJsonObject(bodyMatch[1]!)
        // If there's a dynamic non-object body expression, skip prefetching it.
      }
      else if (/\bbody\s*:/.test(opts)) {
        continue
      }
    }
    add(method === 'POST' ? { url, method: 'POST', ...(body ? { body } : {}) } : { url })
  }

  // 3. Common helper calls inside page scripts: _api('/api/...', {}), post('/api/...', {})
  const helperRe = /\b(?:_api|post)\s*\(/g
  while ((match = helperRe.exec(code)) !== null) {
    const before = code[match.index - 1]
    if (before === '.') continue
    if (hasNoPrefetchBefore(code, match.index)) continue
    if (insideAnySpan(match.index, actionSpans)) continue
    const openIdx = match.index + match[0].length - 1
    const rawArgs = extractCallArgs(code, openIdx)
    if (!rawArgs) continue
    const args = splitTopLevelArgs(rawArgs)
    const url = args[0] ? parseStringLiteral(args[0]) : null
    if (!url || !isSafeRelativeApiUrl(url)) continue
    let body: Record<string, unknown> | undefined
    if (args[1]) {
      body = parseStaticJsonObject(args[1])
      if (!body) continue
    }
    add({ url, method: 'POST', ...(body ? { body } : {}) })
  }
}

function parseDeclaredAttribute(raw: string, add: (ep: PrefetchDataEndpoint) => void): void {
  const value = decodeBasicEntities(raw).trim()
  if (!value) return
  if (value.startsWith('[') || value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value)
      const list = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of list) {
        if (typeof item === 'string') {
          const url = normalizeDeclaredUrl(item)
          if (url) add({ url })
        }
        else if (item && typeof item === 'object' && typeof item.url === 'string') {
          const url = normalizeDeclaredUrl(item.url)
          if (!url) continue
          const method = String(item.method || 'GET').toUpperCase()
          if (method !== 'GET' && method !== 'POST') continue
          const body = item.body && typeof item.body === 'object' && !Array.isArray(item.body)
            ? item.body as Record<string, unknown>
            : undefined
          add(method === 'POST' ? { url, method: 'POST', ...(body ? { body } : {}) } : { url })
        }
      }
      return
    }
    catch {
      return
    }
  }
  for (const part of value.split(',')) {
    const url = normalizeDeclaredUrl(part)
    if (url) add({ url })
  }
}

/**
 * Inspect rendered page HTML and discover read-only API endpoints that the page
 * requests on load, plus any explicit declarative `data-stx-prefetch-data` or
 * `<link rel="prefetch" as="fetch">` hints.
 *
 * Returns an ordered, deduplicated list (at most 8 entries). Never includes
 * external origins or mutating endpoints discovered automatically.
 */
export function discoverPrefetchEndpoints(html: string): PrefetchDataEndpoint[] {
  if (!html || /\bdata-stx-no-prefetch-data\b/i.test(html))
    return []

  const results: PrefetchDataEndpoint[] = []
  const seen = new Set<string>()
  const add = (ep: PrefetchDataEndpoint): void => {
    if (results.length >= MAX_DISCOVERED_ENDPOINTS) return
    const method = ep.method === 'POST' ? 'POST' : 'GET'
    const key = `${method}:${ep.url}:${ep.body ? JSON.stringify(ep.body) : ''}`
    if (seen.has(key)) return
    seen.add(key)
    results.push(method === 'POST'
      ? { url: ep.url, method: 'POST', ...(ep.body ? { body: ep.body } : {}) }
      : { url: ep.url })
  }

  // 1. Declarative <link rel="prefetch" as="fetch" href="..."> and data-stx-prefetch-data="..."
  const tagRe = /<(?:link\b[^>]*rel\s*=\s*["']prefetch["'][^>]*|[a-z][\w-]*\b[^>]*data-stx-prefetch-data\s*=\s*(?:"[^"]*"|'[^']*')[^>]*)>/giy
  for (const { token } of scanAtElementPosition(html, (source, index) => {
    tagRe.lastIndex = index
    return tagRe.exec(source) ? tagRe.lastIndex : -1
  })) {
    const attrs = tagAttributes(token)
    if (typeof attrs['data-stx-prefetch-data'] === 'string') {
      parseDeclaredAttribute(attrs['data-stx-prefetch-data'], add)
    }
    if (/^<link\b/i.test(token)
      && (attrs.rel || '').toLowerCase() === 'prefetch'
      && (attrs.as || '').toLowerCase() === 'fetch'
      && attrs.href) {
      const url = normalizeDeclaredUrl(decodeBasicEntities(attrs.href))
      if (url) {
        const method = (attrs['data-method'] || 'GET').toUpperCase()
        const body = attrs['data-body'] ? parseStaticJsonObject(decodeBasicEntities(attrs['data-body'])) : undefined
        if (method === 'POST') add({ url, method: 'POST', ...(body ? { body } : {}) })
        else if (method === 'GET') add({ url })
      }
    }
  }

  // 2. Reactive x-data / data-stx-xdata / x-init / data-stx-xinit attributes
  const attrRe = /\b(?:x-data|data-stx-xdata|x-init|data-stx-xinit)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = attrRe.exec(html)) !== null) {
    const raw = attrMatch[1] ?? attrMatch[2] ?? ''
    if (!raw || (!raw.includes('/api') && !raw.includes('.json'))) continue
    scanCodeForEndpoints(decodeBasicEntities(raw), add)
  }

  // 3. Inline page <script> blocks (skip STX runtime / router / reactive runtime blocks)
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let scriptMatch: RegExpExecArray | null
  while ((scriptMatch = scriptRe.exec(html)) !== null) {
    const attrs = scriptMatch[1] || ''
    const body = scriptMatch[2] || ''
    if (/\bsrc\s*=/i.test(attrs)) continue
    if (/\bdata-stx-(?:reactive|router|runtime|signals|modules|owned-routes)\b/i.test(attrs)) continue
    if (body.includes('__stxRouter') || body.includes('__stx_reactive') || body.includes('__stxSignalsRuntime')) continue
    if (!body.includes('/api') && !body.includes('.json')) continue
    scanCodeForEndpoints(body, add)
  }

  return results
}

/**
 * Inject a compact `<meta name="stx-prefetch-data" content="...">` tag into the
 * document `<head>` when read-only API endpoints are discovered and the page
 * did not already declare its own `stx-prefetch-data` meta tag.
 */
export function injectPrefetchEndpoints(html: string): string {
  if (!html || /<meta\b[^>]*name\s*=\s*["']stx-prefetch-data["']/i.test(html))
    return html

  const endpoints = discoverPrefetchEndpoints(html)
  if (endpoints.length === 0)
    return html

  const endOfHead = headCloseIndex(html)
  if (endOfHead === -1)
    return html

  const metaTag = `<meta name="stx-prefetch-data" content="${escapeAttr(JSON.stringify(endpoints))}">\n`
  return html.slice(0, endOfHead) + metaTag + html.slice(endOfHead)
}
