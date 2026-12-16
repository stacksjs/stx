import type { Route, RouteMatch, RouterConfig } from './types'
import fs from 'node:fs'
import path from 'node:path'
import { generateRouteManifest, generateRouteTypes } from './codegen'
import { filePathToPattern, patternToRegex } from './matcher'
import { resolveLayoutChain } from './nested-layouts'
import { NON_PAGE_DIRS } from './page-routes'

const NON_PAGE_DIR_SET = new Set(NON_PAGE_DIRS)

function scanDirectory(dir: string, extensionSet: ReadonlySet<string>): string[] {
  const files: string[] = []

  if (!fs.existsSync(dir)) {
    return files
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true })

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)

    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) {
        continue
      }
      // Building blocks, not pages. Skipped at scan time so they are absent
      // from the route table itself — otherwise they get served, statically
      // built to HTML, and listed in sitemap.xml as public URLs (#1866).
      if (NON_PAGE_DIR_SET.has(entry.name)) {
        continue
      }
      files.push(...scanDirectory(fullPath, extensionSet))
    }
    else if (entry.isFile()) {
      const ext = path.extname(entry.name)
      if (extensionSet.has(ext)) {
        // Skip layout files from being routes themselves
        if (entry.name.startsWith('_') && entry.name !== '_layout.stx') {
          continue
        }
        // Don't register _layout.stx as a route
        if (entry.name === '_layout.stx') {
          continue
        }
        files.push(fullPath)
      }
    }
  }

  return files
}

function compareRoutes(a: Route, b: Route): number {
  if (!a.isDynamic && b.isDynamic) return -1
  if (a.isDynamic && !b.isDynamic) return 1

  const aCatchAll = /:\w+\*/.test(a.pattern)
  const bCatchAll = /:\w+\*/.test(b.pattern)
  if (!aCatchAll && bCatchAll) return -1
  if (aCatchAll && !bCatchAll) return 1

  const aOptional = /:\w+\?/.test(a.pattern)
  const bOptional = /:\w+\?/.test(b.pattern)
  if (!aOptional && bOptional) return -1
  if (aOptional && !bOptional) return 1

  const aSegments = a.pattern.split('/').length
  const bSegments = b.pattern.split('/').length
  if (aSegments !== bSegments) return bSegments - aSegments
  return a.pattern.localeCompare(b.pattern)
}

export class Router {
  routes: Route[]
  private staticRoutes = new Map<string, Route>()
  private dynamicRoutes: Route[] = []
  private pagesDir: string
  private pagesDirs: string[]
  private config: RouterConfig

  constructor(baseDir: string, config: RouterConfig = {}) {
    this.config = config

    // Resolve the stack of page roots. `pagesDirs` wins when both are
    // set; otherwise fall back to the single-root `pagesDir`. Each
    // entry is resolved relative to `baseDir`.
    const rawDirs = (config.pagesDirs && config.pagesDirs.length > 0)
      ? config.pagesDirs
      : [config.pagesDir || 'pages']
    this.pagesDirs = rawDirs.map(d => path.resolve(baseDir, d))
    // For backwards compatibility, `pagesDir` keeps pointing at the
    // first root — that's the user-facing root for codegen output.
    this.pagesDir = this.pagesDirs[0]

    const extensionSet = new Set(config.extensions || ['.stx'])

    // Resolved against `baseDir` like the roots, compared as real paths so a
    // symlinked spelling of the same directory still matches, and matched as
    // a file or a directory prefix.
    const canonical = (entry: string): string => {
      const resolved = path.resolve(baseDir, entry)
      try {
        return fs.realpathSync(resolved)
      }
      catch {
        return resolved
      }
    }
    const excluded = (config.exclude ?? [])
      .filter(entry => typeof entry === 'string' && entry.trim() !== '')
      .map(canonical)
    const isExcluded = (file: string): boolean => {
      if (excluded.length === 0)
        return false
      const real = canonical(file)
      return excluded.some(root => real === root || real.startsWith(`${root}${path.sep}`))
    }

    // Scan each root and bucket files by their resulting URL pattern.
    // Earlier roots win, so a user's `resources/views/cart.stx` shadows
    // the framework's `storage/framework/defaults/resources/views/cart.stx`.
    const seenPatterns = new Set<string>()
    this.routes = []
    for (const dir of this.pagesDirs) {
      const files = scanDirectory(dir, extensionSet).filter(file => !isExcluded(file))
      const localPatterns = new Map<string, string>()
      for (const filePath of files) {
        const pattern = filePathToPattern(filePath, dir)
        const identity = config.pagesDirs ? pattern.replace(/:[\w]+/g, ':param') : pattern
        if (config.pagesDirs && localPatterns.has(identity))
          throw new Error(`Conflicting layer pages for ${pattern}: ${localPatterns.get(identity)} and ${filePath}`)
        localPatterns.set(identity, filePath)
        if (seenPatterns.has(identity))
          continue
        seenPatterns.add(identity)

        const { regex, params } = patternToRegex(pattern, { page: true })
        const layouts = config.layouts !== false ? resolveLayoutChain(filePath, dir) : []

        this.routes.push({
          pattern,
          regex,
          params,
          filePath,
          isDynamic: params.length > 0,
          layout: layouts.length > 0 ? layouts[layouts.length - 1] : undefined,
        })
      }
    }

    // Sort: static before dynamic, non-catch-all before catch-all, required before optional, more segments first
    this.routes.sort(compareRoutes)
    this.rebuildRouteIndex()

    // Generate type declarations and route manifest into the state directory,
    // unless the caller only came to read the routes.
    if (config.emit !== false) {
      const stxDir = path.resolve(baseDir, config.stateDir || process.env.STX_DIR?.trim() || '.stx')
      generateRouteTypes(this.routes, stxDir)
      generateRouteManifest(this.routes, stxDir, this.pagesDir)
    }
  }

  private rebuildRouteIndex(): void {
    this.staticRoutes.clear()
    this.dynamicRoutes = []
    for (let i = 0; i < this.routes.length; i++) {
      const route = this.routes[i]
      if (!route.isDynamic && route.params.length === 0 && route.regex.flags === '' && route.regex.test(route.pattern)) {
        if (!this.staticRoutes.has(route.pattern))
          this.staticRoutes.set(route.pattern, route)
      }
      else {
        this.dynamicRoutes.push(route)
      }
    }
  }

  match(pathname: string): RouteMatch | null {
    const normalizedPath = pathname === '' ? '/' : pathname

    // O(1) fast path for static routes (compareRoutes always ranks static routes before dynamic routes)
    const staticRoute = this.staticRoutes.get(normalizedPath)
    if (staticRoute) {
      return { route: staticRoute, params: {} }
    }

    for (let i = 0; i < this.dynamicRoutes.length; i++) {
      const route = this.dynamicRoutes[i]
      const m = route.regex.exec(normalizedPath)
      if (m) {
        const params: Record<string, string> = {}
        const routeParams = route.params
        for (let j = 0; j < routeParams.length; j++) {
          params[routeParams[j]] = m[j + 1]
        }
        return { route, params }
      }
    }

    return null
  }

  resolve(name: string, params?: Record<string, string>): string {
    const route = this.routes.find(r => r.pattern === name || r.filePath.includes(name))
    if (!route) return '#not-found'

    if (!params)
      return route.pattern

    const resolved = route.pattern.replace(/(\/?):([^/?*]+)([?*])?/g, (full, leadingSlash: string, paramName: string, modifier?: string) => {
      if (!Object.prototype.hasOwnProperty.call(params, paramName))
        return modifier === '?' ? '' : full
      const value = params[paramName]
      if (modifier === '*') {
        return `${leadingSlash}${value.split('/').map(s => encodeURIComponent(s)).join('/')}`
      }
      return `${leadingSlash}${encodeURIComponent(value)}`
    })
    return resolved || '/'
  }

  addRoute(route: Route): void {
    this.routes.push(route)
    this.routes.sort(compareRoutes)
    this.rebuildRouteIndex()
  }

  getLayout(route: Route): string | null {
    return route.layout ?? null
  }
}

export function createRouter(baseDir: string, config?: RouterConfig): Router {
  return new Router(baseDir, config)
}

export function findErrorPage(pagesDir: string, statusCode: number): string | null {
  const candidates = [`${statusCode}.stx`, 'error.stx']
  for (const candidate of candidates) {
    const filePath = path.join(pagesDir, candidate)
    if (fs.existsSync(filePath)) return filePath
  }
  return null
}

export function formatRoutes(routes: Route[], baseDir: string): string[] {
  return routes.map((route) => {
    const relativePath = path.relative(baseDir, route.filePath)
    const dynamicLabel = route.isDynamic ? ' (dynamic)' : ''
    return `${route.pattern} → ${relativePath}${dynamicLabel}`
  })
}
