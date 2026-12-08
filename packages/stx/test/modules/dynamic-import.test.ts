/**
 * A module a client script imports only with `import()` (#2332) is served in
 * a registry of its own, fetched when the code first asks for it, instead of
 * in the page's registry, a parser-blocking script in the head.
 *
 * MapsHQ's dashboard playground draws its map once the page is up, yet its
 * one import of ts-maps put the whole library in front of first paint. These
 * render real served pages, then run their scripts in the order the browser
 * would, with a document that loads a script by running the bundle the
 * server would answer for its src.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getServeModuleBundle } from '../../src/caching'
import { hasUserImports } from '../../src/client-script-bundler'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'

// eslint-disable-next-line ts/no-explicit-any
const g = globalThis as any
const hadDocument = 'document' in g
const originalDocument = g.document

afterEach(() => {
  for (const key of ['__stxModules', '__stxModuleBundles', '__evaluations', '__stxImport', '__stxLazyModules', '__stxLazyLoads'])
    delete g[key]
  if (hadDocument)
    g.document = originalDocument
  else
    delete g.document
})

function project(files: Record<string, string>): string {
  const dir = createTempDir('stx-dynamic-import-')
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), content)
  }
  return dir
}

async function render(dir: string, buildMode: 'serve' | 'compile' = 'serve'): Promise<string> {
  const source = await Bun.file(path.join(dir, 'page.stx')).text()
  return processDirectives(source, {}, path.join(dir, 'page.stx'), {
    componentsDir: path.join(dir, 'components'),
    root: dir,
    buildMode,
  } as never, new Set<string>())
}

const bundle = (src: string): string => getServeModuleBundle(src.match(/modules\.([0-9a-f]{16})\.js/)![1]!) ?? ''

/** The text of the page's registry scripts, a linked bundle read from what the server would answer. */
function pageRegistries(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*\bdata-stx-modules(?=[\s>])[^>]*)>([\s\S]*?)<\/script>/g)].map(([, attrs, body]) => {
    const src = attrs!.match(/\bsrc="([^"]+)"/)?.[1]
    return src ? bundle(src) : body!
  })
}

const lazyLoader = (html: string): string | undefined =>
  html.match(/<script\b[^>]*\bdata-stx-lazy-modules\b[^>]*>([\s\S]*?)<\/script>/)?.[1]

// eslint-disable-next-line no-eval
const run = (code: string): unknown => (0, eval)(code)

/** A document whose appended scripts run the bundle their src names, and which counts them. */
function browserDocument(): { loads: string[] } {
  const loads: string[] = []
  g.document = {
    querySelector: () => null,
    createElement: () => ({}),
    head: {
      appendChild(script: { src: string, onload?: () => void, onerror?: () => void }) {
        loads.push(script.src)
        queueMicrotask(() => {
          const code = bundle(script.src)
          if (!code)
            return script.onerror?.()
          run(code)
          script.onload?.()
        })
      },
    },
  }
  return { loads }
}

const observed = (name: string): string =>
  `globalThis.__evaluations = (globalThis.__evaluations || []).concat(${JSON.stringify(name)})
export const instance = { name: ${JSON.stringify(name)} }
`

const idOf = (fragment: string): string => Object.keys(g.__stxModules ?? {}).find(id => id.includes(fragment))
  ?? Object.keys(g.__stxLazyModules ?? {}).find(id => id.includes(fragment))!

/** A component that imports `modules` only once it is told to. */
function lazyComponent(...modules: string[]): string {
  return `<script client>
const names = state('')
async function open() {
  const loaded = await Promise.all([${modules.map(module => `import('../lib/${module}')`).join(', ')}])
  names.set(loaded.map(m => m.instance.name).join(','))
}
</script>
<button @click="open()" x-text="names"></button>
`
}

function page(body: string, pageImport = 'page'): string {
  return `<!doctype html><html><head><title>Lazy</title></head><body>
<script client>
import { instance } from './lib/${pageImport}'
const open = state(instance.name)
</script>
<main><p x-text="open"></p>${body}</main></body></html>`
}

describe('a module imported only with import()', () => {
  it('stays out of the page registry and loads when the code asks for it', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      'components/MapView.stx': lazyComponent('map'),
      'page.stx': page('<MapView />'),
    })
    const html = await render(dir)

    // Bundled, not left for the browser to resolve as written.
    expect(html).not.toMatch(/import\(\s*['"]\.\.\/lib\/map/)
    expect(html).toContain('globalThis.__stxImport(')
    expect(pageRegistries(html).join('\n')).not.toContain('lib/map')

    const { loads } = browserDocument()
    for (const code of pageRegistries(html)) run(code)
    run(lazyLoader(html)!)
    expect(g.__evaluations).toEqual(['page'])
    expect(loads).toEqual([])

    const id = idOf('lib/map')
    const loaded = await g.__stxImport(id)
    expect(loaded.instance.name).toBe('map')
    expect(g.__evaluations).toEqual(['page', 'map'])
    expect(loads).toHaveLength(1)
    expect(loads[0]).toMatch(/^\/_stx\/modules\.[0-9a-f]{16}\.js$/)
  })

  it('is fetched once, however many modules and calls ask, and not again after SPA navigation', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      'lib/chart.ts': observed('chart'),
      'components/MapView.stx': lazyComponent('map'),
      'components/ChartView.stx': lazyComponent('chart', 'map'),
      'page.stx': page('<MapView /><ChartView />'),
    })
    const html = await render(dir)
    expect(pageRegistries(html).join('\n')).not.toMatch(/lib\/(?:map|chart)/)

    const { loads } = browserDocument()
    for (const code of pageRegistries(html)) run(code)
    run(lazyLoader(html)!)
    const [map, chart, again] = await Promise.all([g.__stxImport(idOf('lib/map')), g.__stxImport(idOf('lib/chart')), g.__stxImport(idOf('lib/map'))])
    expect(again).toBe(map)
    expect(chart.instance.name).toBe('chart')
    expect(loads).toHaveLength(1)
    // Each once, in the registry's order.
    expect([...g.__evaluations].sort()).toEqual(['chart', 'map', 'page'])

    // The router runs the next page's scripts; the modules are already here.
    run(lazyLoader(html)!)
    expect(await g.__stxImport(idOf('lib/map'))).toBe(map)
    expect(loads).toHaveLength(1)
    expect(g.__evaluations).toHaveLength(3)
  })

  it('stays in the page registry, one instance, when the page imports it statically too', async () => {
    const dir = project({
      'lib/map.ts': observed('map'),
      'components/MapView.stx': lazyComponent('map'),
      'page.stx': page('<MapView />', 'map'),
    })
    const html = await render(dir)
    expect(lazyLoader(html)).toBeUndefined()
    expect(pageRegistries(html).join('\n')).toContain('lib/map')

    for (const code of pageRegistries(html)) run(code)
    // The component's own fallback answers from the page registry.
    run(html.match(/if \(!globalThis\.__stxImport\) globalThis\.__stxImport = .*;/)![0])
    const id = idOf('lib/map')
    expect(await g.__stxImport(id)).toBe(g.__stxModules[id])
    expect(g.__evaluations).toEqual(['map'])
  })

  it('stays in the page registry when it shares a source file with the page\'s modules', async () => {
    const dir = project({
      'lib/shared.ts': observed('shared'),
      'lib/page.ts': `import { instance as shared } from './shared'\n${observed('page')}export const uses = shared`,
      'lib/map.ts': `import { instance as shared } from './shared'\n${observed('map')}export const uses = shared`,
      'components/MapView.stx': lazyComponent('map'),
      'page.stx': page('<MapView />'),
    })
    const html = await render(dir)
    expect(lazyLoader(html)).toBeUndefined()
    const registry = pageRegistries(html).join('\n')
    expect(registry).toContain('lib/map')
    expect(registry).toContain('lib/page')
  })

  it('stays in the page registry for a static build', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      'components/MapView.stx': lazyComponent('map'),
      'page.stx': page('<MapView />'),
    })
    const html = await render(dir, 'compile')
    expect(lazyLoader(html)).toBeUndefined()
    expect(pageRegistries(html).join('\n')).toContain('lib/map')
  })
})

describe('hasUserImports', () => {
  it('sees a dynamic import of a module, and not of a stylesheet or a URL', () => {
    expect(hasUserImports(`onMount(async () => { const { Map } = await import('ts-maps') })`)).toBe(true)
    expect(hasUserImports(`const m = await import("./lib/map")`)).toBe(true)
    expect(hasUserImports(`await import('ts-maps/styles.css')`)).toBe(false)
    expect(hasUserImports(`await import('https://cdn.example.com/x.js')`)).toBe(false)
    expect(hasUserImports(`await import('stx')`)).toBe(false)
    expect(hasUserImports(`const fn = reimport('ts-maps')`)).toBe(false)
  })
})
