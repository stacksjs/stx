import path from 'node:path'
import { FILE_SEGMENT_GUARD } from './file-requests'

const PAGE_EXT_RE = /\.(stx|md)$/
const OPTIONAL_BRACKET_RE = /\[\[([^\]]+)\]\]/g
const REQUIRED_BRACKET_RE = /\[([^\]]+)\]/g
const CATCH_ALL_SPREAD_RE = /:\.\.\.([^/]+)/g

export function filePathToPattern(filePath: string, pagesDir: string): string {
  const relativePath = path.relative(pagesDir, filePath)
  let route = relativePath.replace(PAGE_EXT_RE, '')

  if (path.sep !== '/' && route.includes(path.sep)) {
    route = route.split(path.sep).join('/')
  }

  if (route === 'index') {
    return '/'
  }
  if (route.endsWith('/index')) {
    route = route.slice(0, -6)
  }

  if (route.includes('[')) {
    // Convert [[param]] to :param? (optional) — BEFORE required params
    route = route.replace(OPTIONAL_BRACKET_RE, ':$1?')

    // Convert [param] to :param
    route = route.replace(REQUIRED_BRACKET_RE, ':$1')

    // Convert [...param] to :param* (catch-all)
    if (route.includes(':...')) {
      route = route.replace(CATCH_ALL_SPREAD_RE, ':$1*')
    }
  }

  return `/${route}`
}

/**
 * Compile a route pattern into a regex and the parameter names its capture
 * groups correspond to.
 *
 * Single left-to-right pass, which is the whole point. Doing it as three
 * successive `.replace()` sweeps - optional, then catch-all, then required -
 * collects the names in *sweep* order while the capture groups end up in
 * *pattern* order, and the two disagree the moment one pattern mixes kinds.
 *
 * `/:owner/:repository/tree/:ref/:path*` collected as
 * `[path, owner, repository, ref]` against groups `(owner)(repository)(ref)(path)`,
 * so every value was bound to the wrong name: a repository browser given a URL
 * showed the root of a repository named after the branch. Nothing errored -
 * the regex matched and the page rendered - which is why it reads as a routing
 * mystery rather than an off-by-one.
 */
export interface PatternToRegexOptions {
  /**
   * Compiling a PAGE route: a param that ends the pattern refuses a final
   * segment naming a file (`/:username` does not match `/favicon.ico`; see
   * file-requests.ts). Off for anything else - an API route such as
   * `/api/files/:name` legitimately answers `report.pdf`.
   */
  page?: boolean
}

const OPTIONAL_PARAM_RE = /\/:([^/?*]+)\?/y
const CATCH_ALL_PARAM_RE = /:([^/?*]+)\*/y
const REQUIRED_PARAM_RE = /:([^/?*]+)/y
const LITERAL_ESCAPE_RE = /[.+^${}()|[\]\\*?]/

export function patternToRegex(pattern: string, options: PatternToRegexOptions = {}): { regex: RegExp, params: string[] } {
  const guard = options.page ? FILE_SEGMENT_GUARD : ''
  const params: string[] = []
  let regexStr = ''
  let i = 0
  const len = pattern.length

  while (i < len) {
    const ch = pattern.charCodeAt(i)

    // An optional parameter swallows the slash in front of it, so `/a/:b?`
    // still matches `/a`.
    if (ch === 47 && i + 1 < len && pattern.charCodeAt(i + 1) === 58) { // /:
      OPTIONAL_PARAM_RE.lastIndex = i
      const optional = OPTIONAL_PARAM_RE.exec(pattern)
      if (optional) {
        params.push(optional[1]!)
        const nextIdx = OPTIONAL_PARAM_RE.lastIndex
        const last = nextIdx === len
        regexStr += `(?:/${last ? guard : ''}([^/]+))?`
        i = nextIdx
        continue
      }
    }

    if (ch === 58) { // :
      // A catch-all spans separators; everything else stops at one.
      CATCH_ALL_PARAM_RE.lastIndex = i
      const catchAll = CATCH_ALL_PARAM_RE.exec(pattern)
      if (catchAll) {
        params.push(catchAll[1]!)
        regexStr += '(.+)'
        i = CATCH_ALL_PARAM_RE.lastIndex
        continue
      }

      // In a page route, a param that ends the pattern never captures a file
      // name: `/:username` must not render a page for `/favicon.ico` (see
      // file-requests.ts). A catch-all above is exempt, by design.
      REQUIRED_PARAM_RE.lastIndex = i
      const required = REQUIRED_PARAM_RE.exec(pattern)
      if (required) {
        params.push(required[1]!)
        const nextIdx = REQUIRED_PARAM_RE.lastIndex
        const last = nextIdx === len
        regexStr += `${last ? guard : ''}([^/]+)`
        i = nextIdx
        continue
      }
    }

    // Literal character, escaped so it cannot act as regex syntax.
    const char = pattern[i]!
    regexStr += LITERAL_ESCAPE_RE.test(char) ? `\\${char}` : char
    i += 1
  }

  return { regex: new RegExp(`^${regexStr}$`), params }
}

export function matchRoute(pathname: string, routes: { pattern: string, regex: RegExp, params: string[] }[]): { route: typeof routes[0], params: Record<string, string> } | null {
  const normalizedPath = pathname === '' ? '/' : pathname

  for (let i = 0; i < routes.length; i++) {
    const route = routes[i]
    const match = route.regex.exec(normalizedPath)
    if (match) {
      const params: Record<string, string> = {}
      const routeParams = route.params
      for (let j = 0; j < routeParams.length; j++) {
        params[routeParams[j]] = match[j + 1]
      }
      return { route, params }
    }
  }

  return null
}

/**
 * Compile a *file-style* route path - the one with `[param]` brackets - into a
 * regex and its parameter names.
 *
 * File-based routers keep re-deriving this by hand, and the hand-rolled version
 * is always the same two lines:
 *
 *   paramNames = [...p.matchAll(/\[([^\]]+)\]/g)].map(m => m[1])
 *   regex      = p.replace(/\[([^\]]+)\]/g, '([^/]+)')
 *
 * which is correct for `[id]` and wrong for `[...path]` in two ways at once:
 * the name keeps its dots, so a lookup by `path` finds nothing, and the segment
 * compiles to `([^/]+)`, which cannot span a separator, so any multi-segment
 * URL simply fails to match. Both symptoms, one cause, and neither is obvious
 * from the outside - the route just quietly does not exist.
 *
 * Exported so nothing has to write those two lines again.
 */
export function bracketPathToRegex(routePath: string, options: PatternToRegexOptions = {}): { regex: RegExp, params: string[] } {
  // Reuse the one compiler rather than adding a fourth dialect: convert the
  // bracket spelling to the `:name` spelling, then hand it over.
  let pattern = routePath
  if (pattern.includes('[')) {
    pattern = pattern
      .replace(OPTIONAL_BRACKET_RE, ':$1?')
      .replace(REQUIRED_BRACKET_RE, ':$1')
    if (pattern.includes(':...')) {
      pattern = pattern.replace(CATCH_ALL_SPREAD_RE, ':$1*')
    }
  }

  return patternToRegex(pattern, options)
}
