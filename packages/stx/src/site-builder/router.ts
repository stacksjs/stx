/**
 * SPA-style router injection for static stx sites.
 *
 * Builds static HTML for each page (so SEO crawlers see the real page,
 * initial loads render instantly) AND injects the canonical stx-router
 * script that intercepts `<a>` clicks at runtime, swaps `<head>` styles
 * to prevent FOUC, and runs the existing nprogress-style loading bar.
 *
 * The router lives in the `stx-router` package; we resolve it lazily so
 * site-builder doesn't pull it in for non-SPA builds.
 */

import { insertBeforeBodyClose, routerDisabledForDocument } from '../document-tags'
import type { SiteRouterOptions } from './types'

export type RouterOptions = SiteRouterOptions

let _cachedRouterScript: string | null = null

async function getRouterScript(): Promise<string> {
  if (_cachedRouterScript !== null) return _cachedRouterScript
  try {
    const mod = await import('stx-router') as { getRouterScript?: () => string }
    if (typeof mod.getRouterScript === 'function')
      _cachedRouterScript = mod.getRouterScript()
    else
      _cachedRouterScript = ''
  }
  catch {
    _cachedRouterScript = ''
  }
  return _cachedRouterScript
}

/**
 * Inject the stx SPA router into HTML. The script is appended just
 * before `</body>` (or at the end of the document if there is no body
 * close). Configuration from `options` is exposed as
 * `window.__stxRouterConfig` ahead of the runtime so the runtime picks
 * it up on init.
 */
export async function injectRouterScript(html: string, options?: RouterOptions): Promise<string> {
  if (options?.enabled === false || routerDisabledForDocument(html)) return html

  const script = await getRouterScript()
  if (!script) return html

  // Static-site builds are full SPAs — every page is built and
  // reachable through the same client. Intercept same-origin links and
  // swap only `<main>` so nav/footer/lang chrome stays put between pages.
  const merged = { interceptAllLinks: true, container: 'main', ...options }

  const configBlock = `<script>window.__stxRouterConfig=${JSON.stringify(merged)};</script>\n`

  const block = `${configBlock}<script data-stx-router>${script}</script>`

  return insertBeforeBodyClose(html, block)
}
