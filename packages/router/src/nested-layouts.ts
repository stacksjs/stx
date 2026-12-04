import fs from 'node:fs'
import path from 'node:path'

export function resolveLayoutChain(routeFilePath: string, pagesDir: string): string[] {
  const layouts: string[] = []
  const resolvedPagesDir = path.resolve(pagesDir)
  const pagesPrefix = resolvedPagesDir.endsWith(path.sep)
    ? resolvedPagesDir
    : `${resolvedPagesDir}${path.sep}`
  let dir = path.dirname(path.resolve(routeFilePath))

  // Walk up from the route's directory to the pages root, collecting _layout.stx files
  while (dir === resolvedPagesDir || dir.startsWith(pagesPrefix)) {
    const layoutFile = path.join(dir, '_layout.stx')
    if (fs.existsSync(layoutFile)) {
      layouts.unshift(layoutFile) // Prepend so root layout is first
    }

    if (dir === resolvedPagesDir) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }

  return layouts
}
