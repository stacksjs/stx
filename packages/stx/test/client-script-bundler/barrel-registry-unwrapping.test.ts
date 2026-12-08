/**
 * Pure re-export barrels unwrap to their owning modules in the page registry
 * (stacksjs/stx#2333).
 *
 * Registering a barrel whole (`import * as ... from '@stacksjs/stx/composables'`)
 * pulls in every module it re-exports (~50 modules / ~38 KB gzipped). Unwrapping
 * pure re-export barrels registers only the modules a page actually imports, and
 * maps package targets back to their canonical exported subpath so a module
 * imported through the barrel by one component and through its subpath by
 * another shares one registry entry and evaluates once.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getServeModuleBundle } from '../../src/caching'
import { parsePureBarrel } from '../../src/client-barrel-resolver'
import { registeredModuleIdsIn } from '../../src/client-module-registry'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'

// eslint-disable-next-line ts/no-explicit-any
const g = globalThis as any
const win = g.window
const STX_PKG_DIR = path.resolve(import.meta.dir, '../..')

afterEach(() => {
  delete g.__stxModules
  delete g.__stxModuleBundles
  delete win.__probe
  delete win.__evalCount
  delete win.__barrelSideEffect
})

function project(files: Record<string, string>): string {
  const dir = createTempDir('stx-2333-')
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), content)
  }
  return dir
}

async function renderIn(dir: string, page = 'page.stx'): Promise<string> {
  const prevCwd = process.cwd()
  process.chdir(dir)
  try {
    const source = await Bun.file(path.join(dir, page)).text()
    return await processDirectives(
      source,
      {},
      path.join(dir, page),
      { componentsDir: path.join(dir, 'components'), root: dir, buildMode: 'serve' },
      new Set<string>(),
    )
  }
  finally {
    process.chdir(prevCwd)
  }
}

function servedRegistryCode(html: string): string {
  const hash = html.match(/\/_stx\/modules\.([0-9a-f]{16})\.js/)?.[1]
  return hash ? getServeModuleBundle(hash) ?? '' : ''
}

function execute(html: string): void {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const bundle = match[1].match(/\bsrc="\/_stx\/modules\.([0-9a-f]{16})\.js"/)
    if (bundle) {
      const code = getServeModuleBundle(bundle[1])
      if (code === undefined)
        throw new Error(`module bundle ${bundle[1]} was linked but never registered`)
      // eslint-disable-next-line no-eval
      ;(0, eval)(code)
      continue
    }
    if (/\bsrc=/.test(match[1]))
      continue
    // eslint-disable-next-line no-eval
    ;(0, eval)(match[2])
  }
}

describe('parsePureBarrel (#2333)', () => {
  it('parses pure re-export barrels including aliases, types, and namespace/star re-exports', () => {
    const parsed = parsePureBarrel(`
      'use strict';
      // Comment mentioning const x = 1;
      /* Block comment */
      export type { FooType } from './types'
      export type * from './more-types'
      export {
        alpha,
        beta as renamedBeta,
        type InlineType,
        type OtherType as AliasType,
        default as DefaultThing,
      } from './a.js';
      export * as ns from './ns.js'
      export * from './wild.js'
    `)
    expect(parsed).not.toBeNull()
    expect(parsed!.named.get('alpha')).toEqual({ source: './a.js', imported: 'alpha' })
    expect(parsed!.named.get('renamedBeta')).toEqual({ source: './a.js', imported: 'beta' })
    expect(parsed!.named.get('DefaultThing')).toEqual({ source: './a.js', imported: 'default' })
    expect(parsed!.named.get('ns')).toEqual({ source: './ns.js', imported: '*' })
    expect(parsed!.named.has('InlineType')).toBe(false)
    expect(parsed!.stars).toEqual(['./wild.js'])
  })

  it('rejects files with executable statements, side-effect imports, or local exports', () => {
    expect(parsePureBarrel('import "./init.js"\nexport { a } from "./a.js"')).toBeNull()
    expect(parsePureBarrel('const x = 1\nexport { a } from "./a.js"')).toBeNull()
    expect(parsePureBarrel('export const x = 1\nexport { a } from "./a.js"')).toBeNull()
    expect(parsePureBarrel('export { a } from "./a.js"\nexport default 42')).toBeNull()
    expect(parsePureBarrel('export { a }')).toBeNull()
    expect(parsePureBarrel('// empty')).toBeNull()
  })
})

describe('pure re-export barrel unwrapping in the page registry (#2333)', () => {
  it('registers only use-keyboard when importing useHotkey from @stacksjs/stx/composables', async () => {
    // Requires the built dist/composables directory (present after `bun run build`).
    if (!existsSync(path.join(STX_PKG_DIR, 'dist/composables/index.js')))
      return

    const dir = project({
      'components/ShortcutBar.stx': `<div id="shortcut"></div>
<script client>
import { useHotkey } from '@stacksjs/stx/composables'
window.__probe = typeof useHotkey
</script>
`,
      'page.stx': '<ShortcutBar />\n',
    })
    mkdirSync(path.join(dir, 'node_modules/@stacksjs'), { recursive: true })
    symlinkSync(STX_PKG_DIR, path.join(dir, 'node_modules/@stacksjs/stx'))

    const html = await renderIn(dir)
    const ids = registeredModuleIdsIn(html)
    expect(ids).toEqual(['npm:@stacksjs/stx/composables/use-keyboard'])

    const registry = servedRegistryCode(html)
    expect(registry.length).toBeGreaterThan(0)
    expect(registry).not.toContain('useBreathPacer')
    expect(registry).not.toContain('useAmbientSound')
    expect(registry).not.toContain('useEyeDropper')
    expect(registry).not.toContain('useGeolocation')
    // A single composable + its dependencies stays a few KB gzipped instead of ~38 KB.
    expect(Bun.gzipSync(registry).byteLength).toBeLessThan(6 * 1024)

    execute(html)
    expect(win.__probe).toBe('function')
  })

  it('unwraps re-exports across parent directories inside @stacksjs/stx/composables to their canonical subpath', async () => {
    if (!existsSync(path.join(STX_PKG_DIR, 'dist/composables/index.js')))
      return

    const dir = project({
      'components/SharedLoader.stx': `<div></div>
<script client>
import { sharedRequest } from '@stacksjs/stx/composables'
window.__probe = typeof sharedRequest
</script>
`,
      'page.stx': '<SharedLoader />\n',
    })
    mkdirSync(path.join(dir, 'node_modules/@stacksjs'), { recursive: true })
    symlinkSync(STX_PKG_DIR, path.join(dir, 'node_modules/@stacksjs/stx'))

    const html = await renderIn(dir)
    expect(registeredModuleIdsIn(html)).toEqual(['npm:@stacksjs/stx/shared-request'])
    execute(html)
    expect(win.__probe).toBe('function')
  })

  it('evaluates a package module once when imported through the barrel by one component and by subpath by another', async () => {
    const dir = project({
      'node_modules/demo-kit/package.json': JSON.stringify({
        name: 'demo-kit',
        type: 'module',
        exports: {
          './composables': { import: './dist/composables/index.js' },
          './composables/*': { import: './dist/composables/*.js' },
        },
      }),
      'node_modules/demo-kit/dist/composables/index.js': [
        'export { bump } from "./counter.js";',
        'export { heavyUnused } from "./heavy-unused.js";',
      ].join('\n'),
      'node_modules/demo-kit/dist/composables/counter.js': [
        'window.__evalCount = (window.__evalCount || 0) + 1;',
        'let n = 0;',
        'export function bump() { return ++n; }',
      ].join('\n'),
      'node_modules/demo-kit/dist/composables/heavy-unused.js': [
        'export const HEAVY_SENTINEL = "SHOULD_NOT_BE_SHIPPED_2333";',
        'export function heavyUnused() { return HEAVY_SENTINEL; }',
      ].join('\n'),
      'components/FromBarrel.stx': `<div>barrel</div>
<script client>
import { bump } from 'demo-kit/composables'
window.__probe = window.__probe || []
window.__probe.push(['barrel', bump()])
</script>
`,
      'components/FromSubpath.stx': `<div>subpath</div>
<script client>
import { bump } from 'demo-kit/composables/counter'
window.__probe = window.__probe || []
window.__probe.push(['subpath', bump()])
</script>
`,
      'page.stx': '<FromBarrel />\n<FromSubpath />\n',
    })

    const html = await renderIn(dir)
    expect(registeredModuleIdsIn(html)).toEqual(['npm:demo-kit/composables/counter'])
    expect(servedRegistryCode(html)).not.toContain('SHOULD_NOT_BE_SHIPPED_2333')

    execute(html)
    expect(win.__evalCount).toBe(1)
    expect(win.__probe).toEqual([['barrel', 1], ['subpath', 2]])
  })

  it('unwraps chained local barrels, aliases, export *, and export * as ns while keeping one instance', async () => {
    const dir = project({
      'lib/leaf.ts': [
        'window.__evalCount = (window.__evalCount || 0) + 1',
        'let count = 0',
        'export function increment() { return ++count }',
      ].join('\n'),
      'lib/star-leaf.ts': 'export const STAR_VALUE = "from-star"\n',
      'lib/unused.ts': 'export const UNUSED_LOCAL = "LOCAL_UNUSED_MARKER_2333"\n',
      'lib/inner.ts': [
        'export { increment as step } from "./leaf"',
        'export * from "./star-leaf"',
      ].join('\n'),
      'lib/index.ts': [
        'export { step as advance, STAR_VALUE } from "./inner"',
        'export * as leafNs from "./leaf"',
        'export { UNUSED_LOCAL } from "./unused"',
      ].join('\n'),
      'components/ReaderA.stx': `<div>a</div>
<script client>
import { advance, STAR_VALUE, leafNs } from '../lib'
window.__probe = window.__probe || []
window.__probe.push(['a', advance(), STAR_VALUE, leafNs.increment()])
</script>
`,
      'components/ReaderB.stx': `<div>b</div>
<script client>
import { increment } from '../lib/leaf'
window.__probe = window.__probe || []
window.__probe.push(['b', increment()])
</script>
`,
      'page.stx': '<ReaderA />\n<ReaderB />\n',
    })

    const html = await renderIn(dir)
    expect(registeredModuleIdsIn(html)).toEqual(['lib/leaf.ts', 'lib/star-leaf.ts'])
    expect(servedRegistryCode(html)).not.toContain('LOCAL_UNUSED_MARKER_2333')

    execute(html)
    expect(win.__evalCount).toBe(1)
    expect(win.__probe).toEqual([
      ['a', 1, 'from-star', 2],
      ['b', 3],
    ])
  })

  it('does not unwrap barrels with top-level code or namespace imports of the barrel', async () => {
    const dir = project({
      'lib/a.ts': 'export const a = "A"\n',
      'lib/b.ts': 'export const b = "B"\n',
      'lib/impure-barrel.ts': [
        'window.__barrelSideEffect = true',
        'export { a } from "./a"',
        'export { b } from "./b"',
      ].join('\n'),
      'lib/pure-barrel.ts': [
        'export { a } from "./a"',
        'export { b } from "./b"',
      ].join('\n'),
      'components/ImpureReader.stx': `<div>impure</div>
<script client>
import { a } from '../lib/impure-barrel'
window.__probe = window.__probe || []
window.__probe.push(['impure', a])
</script>
`,
      'components/NamespaceReader.stx': `<div>ns</div>
<script client>
import * as all from '../lib/pure-barrel'
window.__probe = window.__probe || []
window.__probe.push(['ns', all.a, all.b])
</script>
`,
      'page.stx': '<ImpureReader />\n<NamespaceReader />\n',
    })

    const html = await renderIn(dir)
    expect(registeredModuleIdsIn(html)).toEqual(['lib/impure-barrel.ts', 'lib/pure-barrel.ts'])

    execute(html)
    expect(win.__barrelSideEffect).toBe(true)
    expect(win.__probe).toEqual([
      ['impure', 'A'],
      ['ns', 'A', 'B'],
    ])
  })
})
