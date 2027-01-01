/**
 * Packaging guard for @stacksjs/components (#2394).
 *
 * Every `.stx` helper component rendered by a shipped component must be
 * exported from the package's barrel tree so Bun's build emits its `.stx`
 * asset into `dist/` and consumers on native or web hosts resolve it.
 */
import { describe, expect, it } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const PKG_ROOT = path.resolve(import.meta.dir, '..')
const SRC_ROOT = path.join(PKG_ROOT, 'src')
const DIST_ROOT = path.join(PKG_ROOT, 'dist')

function collectStxFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const full = path.join(current, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
      }
      else if (entry.endsWith('.stx')) {
        out.set(path.basename(entry, '.stx'), full)
      }
    }
  }
  walk(dir)
  return out
}

function collectExportedStxPaths(entryTs: string, visited = new Set<string>()): Set<string> {
  const exported = new Set<string>()
  const normalized = path.resolve(entryTs)
  if (visited.has(normalized) || !existsSync(normalized))
    return exported
  visited.add(normalized)

  const source = readFileSync(normalized, 'utf8')
  const dir = path.dirname(normalized)

  // Match `export { default as X } from './Foo.stx'` and `export * from './dir'`
  for (const match of source.matchAll(/export\s+(?:\*|\{[^}]+\})\s+from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = match[1]!
    if (spec.endsWith('.stx')) {
      exported.add(path.resolve(dir, spec))
      continue
    }
    const candidates = [
      path.resolve(dir, `${spec}.ts`),
      path.resolve(dir, spec, 'index.ts'),
      path.resolve(dir, spec),
    ]
    const target = candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile())
    if (target) {
      for (const nested of collectExportedStxPaths(target, visited))
        exported.add(nested)
    }
  }
  return exported
}

describe('@stacksjs/components dist .stx packaging (#2394)', () => {
  it('exports every .stx component rendered by any shipped .stx component', () => {
    const allStx = new Map<string, string>([
      ...collectStxFiles(path.join(SRC_ROOT, 'ui')),
      ...collectStxFiles(path.join(SRC_ROOT, 'components')),
    ])
    const exportedPaths = collectExportedStxPaths(path.join(SRC_ROOT, 'index.ts'))
    const exportedNames = new Set(
      [...exportedPaths].map(file => path.basename(file, '.stx')),
    )

    const missing: string[] = []
    for (const shippedPath of exportedPaths) {
      const source = readFileSync(shippedPath, 'utf8')
      const referencedTags = new Set([...source.matchAll(/<([A-Z][A-Za-z0-9]+)\b/g)].map(match => match[1]!))
      for (const tag of referencedTags) {
        if (allStx.has(tag) && !exportedNames.has(tag)) {
          missing.push(`${path.relative(PKG_ROOT, shippedPath)} renders unexported <${tag}> (${path.relative(PKG_ROOT, allStx.get(tag)!)})`)
        }
      }
    }

    expect(missing).toEqual([])
    expect(exportedNames.has('SettingsDeferredPane')).toBe(true)
    expect(exportedNames.has('SettingsSidebarBadgeItem')).toBe(true)
    expect(exportedNames.has('LiveSparkline')).toBe(true)
    expect(exportedNames.has('SidebarSections')).toBe(true)
    expect(exportedNames.has('LiveStatCard')).toBe(true)
  })

  it('emits every exported and rendered helper .stx asset into dist/ when built', () => {
    if (!existsSync(path.join(DIST_ROOT, 'index.js'))) {
      const build = Bun.spawnSync([process.execPath, '--bun', 'build.ts'], {
        cwd: PKG_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(build.exitCode, new TextDecoder().decode(build.stderr)).toBe(0)
    }

    const distIndex = readFileSync(path.join(DIST_ROOT, 'index.js'), 'utf8')
    const emittedAssets = new Set(
      [...distIndex.matchAll(/([A-Za-z0-9_]+-[a-z0-9]+\.stx)/g)].map(match => match[1]!),
    )
    const emittedNames = new Set(
      [...emittedAssets].map(asset => asset.replace(/-[a-z0-9]+\.stx$/, '')),
    )

    const exportedUiNames = [...collectExportedStxPaths(path.join(SRC_ROOT, 'index.ts'))]
      .filter(file => file.startsWith(path.join(SRC_ROOT, 'ui') + path.sep))
      .map(file => path.basename(file, '.stx'))
      .sort()

    const missingInDist: string[] = []
    for (const name of exportedUiNames) {
      if (!emittedNames.has(name)) {
        missingInDist.push(`${name} (missing from dist/index.js)`)
        continue
      }
      const asset = [...emittedAssets].find(entry => entry.startsWith(`${name}-`))
      if (!asset || !existsSync(path.join(DIST_ROOT, asset)))
        missingInDist.push(`${name} (missing dist/${asset})`)
    }
    expect(missingInDist).toEqual([])
    expect(emittedNames.has('SettingsDeferredPane')).toBe(true)
    expect(emittedNames.has('SettingsSidebarBadgeItem')).toBe(true)
    expect(emittedNames.has('LiveSparkline')).toBe(true)
    expect(emittedNames.has('SidebarSections')).toBe(true)
    expect(emittedNames.has('LiveStatCard')).toBe(true)
  })
})
