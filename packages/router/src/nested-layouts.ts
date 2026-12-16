import fs from 'node:fs'
import path from 'node:path'

export function resolveLayoutChain(
  routeFilePath: string,
  pagesDir: string,
  layoutExistsCache?: Map<string, boolean>,
): string[] {
  const layouts: string[] = []
  const resolvedPagesDir = path.resolve(pagesDir)
  const pagesPrefix = resolvedPagesDir.endsWith(path.sep)
    ? resolvedPagesDir
    : `${resolvedPagesDir}${path.sep}`
  let dir = path.dirname(path.resolve(routeFilePath))

  // Walk up from the route's directory to the pages root, collecting _layout.stx files
  while (dir === resolvedPagesDir || dir.startsWith(pagesPrefix)) {
    const layoutFile = path.join(dir, '_layout.stx')
    let hasLayout: boolean
    if (layoutExistsCache) {
      const cached = layoutExistsCache.get(dir)
      if (cached !== undefined) {
        hasLayout = cached
      }
      else {
        hasLayout = fs.existsSync(layoutFile)
        layoutExistsCache.set(dir, hasLayout)
      }
    }
    else {
      hasLayout = fs.existsSync(layoutFile)
    }

    if (hasLayout) {
      layouts.unshift(layoutFile) // Prepend so root layout is first
    }

    if (dir === resolvedPagesDir) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  return layouts
}
