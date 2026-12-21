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

  it('reads a source file it shares with the page\'s modules from the page registry, one instance', async () => {
    const dir = project({
      'lib/shared.ts': observed('shared'),
      'lib/page.ts': `import { instance as shared } from './shared'\n${observed('page')}export const uses = shared`,
      'lib/map.ts': `import { instance as shared } from './shared'\n${observed('map')}export const uses = shared`,
      'components/MapView.stx': lazyComponent('map'),
      'page.stx': page('<MapView />'),
    })
    const html = await render(dir)
    // Served apart all the same: one shared helper used to put it back.
    expect(lazyLoader(html)).toBeDefined()
    const registry = pageRegistries(html).join('\n')
    expect(registry).not.toContain('concat("map")')
    expect(registry).toContain('lib/page')

    const { loads } = browserDocument()
    for (const code of pageRegistries(html)) run(code)
    run(lazyLoader(html)!)
    expect([...g.__evaluations].sort()).toEqual(['page', 'shared'])

    const map = await g.__stxImport(idOf('lib/map'))
    expect(loads).toHaveLength(1)
    // The page's instance, not a second copy evaluated with the map.
    expect(map.uses).toBe(g.__stxModules[idOf('lib/page')].uses)
    expect(g.__evaluations.filter((name: string) => name === 'shared')).toHaveLength(1)
    expect(bundle(loads[0]!)).not.toContain('concat("shared")')
  })

  it('keeps only the module that cannot be served apart in the page registry', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      // A registry that reads import.meta has to be a module script, inline.
      'lib/meta.ts': `${observed('meta')}export const here = import.meta.url\n`,
      'components/MapView.stx': lazyComponent('map'),
      'components/MetaView.stx': lazyComponent('meta'),
      'page.stx': page('<MapView /><MetaView />'),
    })
    const html = await render(dir)
    const loader = lazyLoader(html)
    expect(loader).toBeDefined()
    expect(loader).toContain('lib/map')
    expect(loader).not.toContain('lib/meta')
    const registry = pageRegistries(html).join('\n')
    expect(registry).not.toContain('concat("map")')
    expect(registry).toContain('concat("meta")')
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

describe('a local module importing lazily with import() (#2334)', () => {
  it('splits a bare package import() inside a local controller into the lazy registry', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/DemoController.ts': `${observed('controller')}
export async function joinLazy(a: string, b: string) {
  const { join } = await import('pathe')
  return join(a, b)
}
`,
      'components/Demo.stx': `<script client>
import { joinLazy } from '../lib/DemoController'
const out = state('')
async function runDemo() { out.set(await joinLazy('maps', 'v1')) }
</script><button @click="runDemo()" x-text="out"></button>`,
      'page.stx': page('<Demo />'),
    })

    const html = await render(dir)
    const loader = lazyLoader(html)
    expect(loader).toBeDefined()
    expect(loader).toMatch(/s\["npm:pathe"\]="\/_stx\/modules\.[0-9a-f]{16}\.js"/)

    const pageReg = pageRegistries(html).join('\n')
    expect(pageReg).toContain('globalThis.__stxImport("npm:pathe")')
    // The npm package itself must not be bundled into the blocking page registry.
    expect(pageReg).not.toContain('normalizeString')

    const { loads } = browserDocument()
    run(loader!)
    for (const code of pageRegistries(html)) run(code)
    expect([...g.__evaluations].sort()).toEqual(['controller', 'page'])
    expect(loads).toEqual([])

    const ctrl = g.__stxModules[idOf('DemoController')]
    const joined = await ctrl.joinLazy('maps', 'v1')
    expect(joined).toBe('maps/v1')
    expect(loads).toHaveLength(1)
    expect(loads[0]).toMatch(/^\/_stx\/modules\.[0-9a-f]{16}\.js$/)
  })

  it('splits a relative import() deep inside the local module graph and loads it once on first call', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/heavy.ts': observed('heavy'),
      'lib/helpers/loader.ts': `export function loadHeavy() { return import('../heavy') }\n`,
      'lib/DemoController.ts': `import { loadHeavy } from './helpers/loader'\n${observed('controller')}export function mount() { return loadHeavy() }\n`,
      'components/Demo.stx': `<script client>
import { mount } from '../lib/DemoController'
const out = state('')
onMount(() => { void mount().then(m => out.set(m.instance.name)) })
</script><div x-text="out"></div>`,
      'page.stx': page('<Demo />'),
    })

    const html = await render(dir)
    const loader = lazyLoader(html)
    expect(loader).toBeDefined()
    expect(pageRegistries(html).join('\n')).not.toContain('__evaluations || []).concat("heavy")')

    const { loads } = browserDocument()
    run(loader!)
    for (const code of pageRegistries(html)) run(code)
    expect([...g.__evaluations].sort()).toEqual(['controller', 'page'])
    expect(loads).toEqual([])

    const ctrl = g.__stxModules[idOf('DemoController')]
    const loaded = await ctrl.mount()
    expect(loaded.instance.name).toBe('heavy')
    expect(loads).toHaveLength(1)
    expect([...g.__evaluations].sort()).toEqual(['controller', 'heavy', 'page'])
  })

  it('keeps a single instance in the page registry when a local module import() target is also imported statically', async () => {
    const dir = project({
      'lib/map.ts': observed('map'),
      'lib/DemoController.ts': `${observed('controller')}export function mount() { return import('./map') }\n`,
      'components/Demo.stx': `<script client>
import { mount } from '../lib/DemoController'
onMount(() => { void mount() })
</script><div></div>`,
      'page.stx': page('<Demo />', 'map'),
    })

    const html = await render(dir)
    expect(lazyLoader(html)).toBeUndefined()
    for (const code of pageRegistries(html)) run(code)
    const ctrl = g.__stxModules[idOf('DemoController')]
    const loaded = await ctrl.mount()
    expect(loaded).toBe(g.__stxModules[idOf('lib/map')])
    expect([...g.__evaluations].sort()).toEqual(['controller', 'map'])
  })

  it('splits a local module import() target that shares a source file with it, reading that file from the page registry', async () => {
    const dir = project({
      'lib/shared.ts': observed('shared'),
      'lib/page.ts': observed('page'),
      'lib/heavy.ts': `import { instance as shared } from './shared'\n${observed('heavy')}export const uses = shared\n`,
      'lib/DemoController.ts': `import { instance as shared } from './shared'\n${observed('controller')}export const uses = shared\nexport function mount() { return import('./heavy') }\n`,
      'components/Demo.stx': `<script client>
import { mount } from '../lib/DemoController'
onMount(() => { void mount() })
</script><div></div>`,
      'page.stx': page('<Demo />'),
    })

    const html = await render(dir)
    const loader = lazyLoader(html)
    expect(loader).toBeDefined()
    expect(pageRegistries(html).join('\n')).not.toContain('concat("heavy")')
    const { loads } = browserDocument()
    run(loader!)
    for (const code of pageRegistries(html)) run(code)
    const ctrl = g.__stxModules[idOf('DemoController')]
    const loaded = await ctrl.mount()
    expect(loads).toHaveLength(1)
    expect(loaded.uses).toBe(ctrl.uses)
    expect(g.__evaluations.filter((e: string) => e === 'shared')).toHaveLength(1)
  })

  it('registers an import() target that the page registry bundles through another module, one instance', async () => {
    // Tipami's place page: the checkout pin map imports ts-maps statically and
    // the place map imports it with import(). The target could not be served
    // apart, so it stayed with the page, but nothing registered it under its
    // id and the call threw "not registered on this page".
    const dir = project({
      'lib/heavy.ts': observed('heavy'),
      'lib/pin.ts': `import { instance as heavy } from './heavy'\n${observed('pin')}export const uses = heavy\n`,
      'lib/DemoController.ts': `${observed('controller')}export function mount() { return import('./heavy') }\n`,
      'components/Demo.stx': `<script client>
import { mount } from '../lib/DemoController'
onMount(() => { void mount() })
</script><div></div>`,
      'page.stx': page('<Demo />', 'pin'),
    })

    const html = await render(dir)
    const { loads } = browserDocument()
    const loader = lazyLoader(html)
    if (loader)
      run(loader)
    for (const code of pageRegistries(html)) run(code)
    const ctrl = g.__stxModules[idOf('DemoController')]
    const loaded = await ctrl.mount()
    expect(loaded.instance.name).toBe('heavy')
    expect(loaded.instance).toBe(g.__stxModules[idOf('lib/pin')].uses)
    expect(g.__evaluations.filter((e: string) => e === 'heavy')).toHaveLength(1)
    expect(loads).toEqual([])
  })

  it('registers a package import() target that another page module imports statically', async () => {
    const dir = project({
      'node_modules/tiny-geo/package.json': JSON.stringify({ name: 'tiny-geo', version: '1.0.0', type: 'module', main: 'index.js' }),
      'node_modules/tiny-geo/index.js': `${observed('tiny-geo')}export function join(a, b) { return a + '/' + b }\n`,
      'lib/pin.ts': `import { join } from 'tiny-geo'\n${observed('pin')}export const joinStatic = join\n`,
      'lib/DemoController.ts': `${observed('controller')}export async function joinLazy(a: string, b: string) {
  const { join } = await import('tiny-geo')
  return join(a, b)
}
`,
      'components/Demo.stx': `<script client>
import { joinLazy } from '../lib/DemoController'
const out = state('')
async function runDemo() { out.set(await joinLazy('maps', 'v1')) }
</script><button @click="runDemo()" x-text="out"></button>`,
      'page.stx': page('<Demo />', 'pin'),
    })

    // A package id resolves from the working directory, the app's root.
    const cwd = process.cwd()
    process.chdir(dir)
    let html: string
    try {
      html = await render(dir)
    }
    finally {
      process.chdir(cwd)
    }
    const { loads } = browserDocument()
    const loader = lazyLoader(html)
    if (loader)
      run(loader)
    for (const code of pageRegistries(html)) run(code)
    const ctrl = g.__stxModules[idOf('DemoController')]
    expect(await ctrl.joinLazy('maps', 'v1')).toBe('maps/v1')
    expect(g.__stxModules['npm:tiny-geo'].join).toBe(g.__stxModules[idOf('lib/pin')].joinStatic)
    expect(g.__evaluations.filter((e: string) => e === 'tiny-geo')).toHaveLength(1)
    expect(loads).toEqual([])
  })

  it('keeps a local module import() inline in the page registry for a static build', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/heavy.ts': observed('heavy'),
      'lib/DemoController.ts': `${observed('controller')}export function mount() { return import('./heavy') }\n`,
      'components/Demo.stx': `<script client>
import { mount } from '../lib/DemoController'
onMount(() => { void mount() })
</script><div></div>`,
      'page.stx': page('<Demo />'),
    })

    const html = await render(dir, 'compile')
    expect(lazyLoader(html)).toBeUndefined()
    for (const code of pageRegistries(html)) run(code)
    const ctrl = g.__stxModules[idOf('DemoController')]
    const loaded = await ctrl.mount()
    expect(loaded.instance.name).toBe('heavy')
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
