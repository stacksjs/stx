/**
 * Which files under a page root are actually public routes.
 *
 * `components/`, `layouts/` and `partials/` under `pagesDir` are building
 * blocks, not pages. They were already filtered out of the generated route
 * manifest and route types — but only there (`codegen.ts`), which meant the
 * manifest and the live route table disagreed: `.stx/routes.ts` said a site had
 * 30 routes while `Router.routes` had 34, and the four extra ones were served,
 * statically built to HTML, and advertised in sitemap.xml as public URLs
 * (stacksjs/stx#1866).
 *
 * One reporting app worked around it structurally — deleting
 * `resources/views/layouts/` so layouts *could not* be routed — which is the
 * kind of fix that only exists because the framework made it necessary.
 *
 * The rule lives here so the scanner and the codegen share it rather than
 * restating it. The codegen's version also only matched a leading segment, so
 * `resources/views/admin/components/x.stx` slipped through it.
 *
 * @module page-routes
 */

/**
 * Directories under a page root whose contents are never public routes.
 *
 * `emails` is here for the same reason as the other three and was missed
 * (stacksjs/stx#1897): a stacks app ships `resources/views/emails/` as a
 * first-class convention, so `GET /emails/welcome` answered with an email
 * template, `navigate('/emails/welcome')` type-checked, and an SSG build wrote
 * it out as HTML and advertised it in sitemap.xml. An email body is rendered
 * and sent, never browsed to.
 *
 * `errors` is deliberately NOT here: `errors/404.stx` and `errors/500.stx` are
 * pages, served by the framework on those statuses.
 */
export const NON_PAGE_DIRS: readonly string[] = ['components', 'layouts', 'partials', 'emails']
const NON_PAGE_DIR_SET = new Set<string>(NON_PAGE_DIRS)

/**
 * True when a path relative to a page root sits inside a non-page directory,
 * at any depth.
 *
 * Accepts either OS-native or POSIX separators.
 */
export function isNonPageRoutePath(relativePath: string): boolean {
  let end = relativePath.length
  while (end > 0) {
    const c = relativePath.charCodeAt(end - 1)
    if (c === 47 || c === 92) end--
    else break
  }
  let segStart = 0
  for (let i = 0; i < end; i++) {
    const c = relativePath.charCodeAt(i)
    if (c === 47 || c === 92) {
      if (i > segStart && NON_PAGE_DIR_SET.has(relativePath.slice(segStart, i)))
        return true
      segStart = i + 1
    }
  }
  return false
}

/**
 * True when a URL pattern points *into* a non-page directory.
 *
 * `/components/foo` and `/admin/components/foo` qualify; bare `/components`
 * does not, and must not — the scanner already skips the directory, so the only
 * way that pattern exists is a real `components.stx` page. Excluding it here
 * would route the page but leave it out of `.stx/routes.ts` and the generated
 * route types, which is the manifest-versus-table disagreement this module was
 * added to end.
 */
export function isNonPageRoutePattern(pattern: string): boolean {
  return isNonPageRoutePath(pattern.charCodeAt(0) === 47 ? pattern.slice(1) : pattern)
}
