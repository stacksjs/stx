import { createHash } from 'node:crypto'
import type { ExternalizeHtmlResult } from './build-externalize'
import { scanHtmlTags } from './html-masking'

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
export function deferScripts(html: string, basePath = '/_stx'): ExternalizeHtmlResult {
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
  // Runtime source and HTML comments can mention <template> without opening
  // an inert subtree. Consume raw-text elements before counting real tags.
  for (const match of html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->|<\/?template\b[^>]*>/gi)) {
    if (!/^<\/?template\b/i.test(match[0])) continue
    if (match[0].startsWith('</')) {
      if (depth > 0 && --depth === 0) templates.push([start, match.index! + match[0].length])
    }
    else if (depth++ === 0) start = match.index!
  }
  if (depth > 0) templates.push([start, html.length])
  let bytesInlined = 0
  const output = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (whole, attrs: string, body: string, index: number) => {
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
    if (templates.some(([start, end]) => index >= start && index < end)) return whole
    if (hasSource) return `<script${attrs} defer>${body}</script>`
    if (!body.trim() || hasIntegrity) return whole
    const digest = createHash('sha256').update(body).digest()
    const filename = `modules.${digest.toString('hex').slice(0, 16)}.js`
    if (!seen.has(filename)) {
      seen.add(filename)
      assets.push({ filename, contents: body, contentType: 'text/javascript; charset=utf-8' })
    }
    bytesInlined += body.length
    return `<script${attrs} defer src="${basePath}/${filename}" data-stx-externalized integrity="sha256-${digest.toString('base64')}"></script>`
  })
  return { html: output, assets, bytesInlined }
}
