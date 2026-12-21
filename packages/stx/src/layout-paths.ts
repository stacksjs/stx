import fs from 'node:fs'
import path from 'node:path'

/** A layout reference may already include the conventional directory name. */
export function layoutBase(directory: string, name: string): string {
  return path.join(directory, name.startsWith('layouts/') ? name.slice(8) : name)
}

/** The renderer and the static host graph must walk the same directories. */
export function nearestLayoutsDir(directory: string): string | undefined {
  let current = path.resolve(directory)
  const root = process.cwd()
  for (let depth = 0; depth < 10; depth++) {
    const candidate = path.join(current, 'layouts')
    try {
      if (fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory())
        return candidate
    }
    catch {
      // Continue past an inaccessible directory.
    }
    const parent = path.dirname(current)
    if (parent === current || parent.length < root.length)
      break
    current = parent
  }
}
