import { createHash } from 'node:crypto'
import { parseExpressionAt } from 'acorn'
import type { ExternalizeHtmlResult } from './build-externalize'
import { tagAttributes } from './document-tags'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { everyStaticFragmentRange } from './static-fragments'

const factoryCall = /^window\.__stxComponentFactories\["[a-f\d]{16}"\]\("([\w-]+)"(?:,\s*(?:\/\*stx-values\*\/\s*)?([\s\S]+))?\);$/
const factoryAttributes = new Set(['client', 'data-stx-csp-script', 'data-stx-scoped', 'data-stx-run', 'data-stx-owner'])
const templateTags = new Set(['template'])

/** Combine consecutive eager calls while leaving authored code and fragment boundaries in place. */
function groupFactoryCalls(
  html: string,
  scripts: ReturnType<typeof scanHtmlScriptElements>,
  isInTemplate: (index: number) => boolean,
): Map<number, { attributes: string, source: string } | null> {
  const grouped = new Map<number, { attributes: string, source: string } | null>()
  if (!html.includes('window.__stxComponentFactories[')) return grouped
  const fragments = everyStaticFragmentRange(html)
  const pending: Array<{ start: number, scope: string, source: string }> = []
  let region: number | undefined
  let csp = false

  function flush(): void {
    if (pending.length > 1) {
      const calls = pending.map(({ scope, source }) =>
        `run(${JSON.stringify(`[data-stx-scope="${scope}"]`)}, () => { ${source} });`,
      ).join('\n')
      grouped.set(pending[0]!.start, {
        attributes: ` data-stx-scoped data-stx-run="always" data-stx-factory-group${csp ? ' data-stx-csp-script' : ''}`,
        // Navigation can keep the layout while replacing a page scope. Apply
        // the owner check per call, just as the router does for single scripts.
        source: `(function() {
function run(selector, setup) {
  const root = document.querySelector(selector);
  if (!root || typeof root.__stx_disposers === 'function') return;
  try { setup(); }
  catch (error) { console.error('[stx] component setup failed', error); }
}
${calls}
})();`,
      })
      for (const call of pending.slice(1)) grouped.set(call.start, null)
    }
    pending.length = 0
  }

  for (const script of scripts) {
    if (!script.attrs.includes('data-stx-owner') || isInTemplate(script.start)) {
      flush()
      continue
    }
    const attrs = tagAttributes(script.attrs)
    const source = html.slice(script.bodyStart, script.bodyEnd).trim()
    const match = 'data-stx-scoped' in attrs && attrs['data-stx-run'] === 'always'
      && Object.keys(attrs).every(name => factoryAttributes.has(name)) ? factoryCall.exec(source) : null
    if (!match || match[1] !== attrs['data-stx-owner']) {
      flush()
      continue
    }
    if (match[2]) {
      // The minifier removes the values marker and can emit object keys
      // without quotes. Require one complete array expression in either form.
      try {
        const values = parseExpressionAt(match[2], 0, { ecmaVersion: 'latest' })
        if (values.type !== 'ArrayExpression' || values.end !== match[2].length) {
          flush()
          continue
        }
      }
      catch { flush(); continue }
    }
    // The innermost fragment holding it: a call never joins a group across a nested boundary.
    const nextRegion = fragments.findLast(({ openEnd, closeStart }) => script.start >= openEnd && script.end <= closeStart)?.openEnd
    const nextCsp = 'data-stx-csp-script' in attrs
    if (region !== nextRegion || csp !== nextCsp) flush()
    region = nextRegion
    csp = nextCsp
    pending.push({ start: script.start, scope: match[1]!, source })
  }
  flush()
  return grouped
}

/**
 * Defer a document's classic scripts together, retaining their execution order.
 * Deferring only the runtime breaks inline component setup that depends on it.
 * Extracting setup too lets the parser reach SSR content while scripts download.
 *
 * Run after other asset extraction passes. Write the returned content-addressed
 * assets alongside STX's other assets. Data scripts, modules, authored template
 * scripts, async scripts and explicit pre-paint scripts are left intact. Authored
 * scripts that must execute during parsing opt out with `stx-inline`.
 */
export function deferScripts(html: string, basePath = '/_stx', { scopedOnly = false, sharedScripts }: { scopedOnly?: boolean, sharedScripts?: ReadonlySet<string> } = {}): ExternalizeHtmlResult {
  // A shared page factory is loaded before its inline, request-specific
  // setup. Keep that execution order and keep the initial values in HTML.
  if (html.includes('data-stx-page-factory') && scanHtmlTags(html).some(tag =>
    !tag.closing && tag.name.toLowerCase() === 'script' && /(?:^|\s)data-stx-page-factory(?:\s|=|$)/.test(tag.attributes),
  ))
    return { html, assets: [], bytesInlined: 0 }

  const assets: ExternalizeHtmlResult['assets'] = []
  const seen = new Set<string>()
  const templates: [number, number][] = []
  let depth = 0
  let start = 0
  for (const tag of scanHtmlTags(html, templateTags)) {
    if (tag.closing) {
      if (depth > 0 && --depth === 0) templates.push([start, tag.end])
    }
    else if (depth++ === 0) start = tag.start
  }
  if (depth > 0) templates.push([start, html.length])
  const isInTemplate = (index: number) => templates.some(([start, end]) => index >= start && index < end)
  const scripts = scanHtmlScriptElements(html)
  const grouped = scopedOnly ? undefined : groupFactoryCalls(html, scripts, isInTemplate)
  let bytesInlined = 0
  function externalize(attrs: string, body: string): string | undefined {
    const digest = createHash('sha256').update(body).digest()
    const filename = `modules.${digest.toString('hex').slice(0, 16)}.js`
    if (sharedScripts && !sharedScripts.has(filename)) return undefined
    if (!seen.has(filename)) {
      seen.add(filename)
      assets.push({ filename, contents: body, contentType: 'text/javascript; charset=utf-8' })
    }
    return `<script${attrs} defer src="${basePath}/${filename}" data-stx-externalized integrity="sha256-${digest.toString('base64')}"></script>`
  }
  function rewriteScript(whole: string, attrs: string, body: string, index: number): string {
    if (scopedOnly && !/(?:^|\s)data-stx-scoped(?:\s|=|$)/i.test(attrs)) return whole
    const group = grouped?.get(index)
    if (group !== undefined) {
      bytesInlined += body.length
      return group ? externalize(group.attributes, group.source) ?? whole : ''
    }
    if (/(?:^|\s)(?:async|defer|stx-inline)(?:\s|=|$)|\bdata-stx-(?:color-mode-boot|appearance-bootstrap|theme-guard)\b/i.test(attrs)) return whole
    const type = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    if (type && !['', 'text/javascript', 'application/javascript'].includes((type[1] ?? type[2] ?? type[3] ?? '').toLowerCase().trim())) return whole
    const hasSource = /(?:^|\s)src\s*=/i.test(attrs)
    const hasIntegrity = /(?:^|\s)integrity\s*=/i.test(attrs)
    if (!hasSource && !hasIntegrity && body.trim()
      && /(?:^|\s)data-stx-scoped(?=\s|=|$)/i.test(attrs)
      && /(?:^|\s)data-stx-csp-setup\s*=/i.test(attrs)
      && /(?:^|\s)data-stx-owner\s*=/i.test(attrs)) {
      // The CSP registry already contains this conditional or cloned
      // component's setup. Keep its descriptor beside the markup so the
      // router leaves it for the runtime to hydrate at the component root.
      const descriptor = type ? attrs.replace(type[0], '') : attrs
      bytesInlined += body.length
      return `<script${descriptor} type="application/stx-pending"></script>`
    }
    if (isInTemplate(index)) return whole
    if (hasSource) return `<script${attrs} defer>${body}</script>`
    if (!body.trim() || hasIntegrity) return whole
    const asset = externalize(attrs, body)
    if (!asset) return whole
    bytesInlined += body.length
    return asset
  }
  let cursor = 0
  const output: string[] = []
  for (const script of scripts) {
    const whole = html.slice(script.start, script.end)
    const replacement = rewriteScript(whole, script.attrs, html.slice(script.bodyStart, script.bodyEnd), script.start)
    if (replacement === whole) continue
    output.push(html.slice(cursor, script.start), replacement)
    cursor = script.end
  }
  output.push(html.slice(cursor))
  return { html: output.join(''), assets, bytesInlined }
}

/** Fragment hydration executes scoped scripts, so leave other script tags as they are. */
export function deferFragmentScripts(html: string, basePath: string, sharedScripts?: ReadonlySet<string>): ExternalizeHtmlResult {
  return deferScripts(html, basePath, { scopedOnly: true, sharedScripts })
}
