/**
 * A module only deferred islands import stays out of the page's eager
 * registry and arrives when the first of those islands hydrates.
 *
 * An island's setup does not run until its trigger fires, yet everything it
 * imported was bundled into the page registry, a parser-blocking script in
 * the head. On MapsHQ's coverage page that was the whole of ts-maps, 1.5 MB,
 * downloaded and run before first paint for a map below the fold marked
 * `client="visible"`. These render real served pages, then run the page's
 * registry and an island's registry in the order the browser would.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getServeModuleBundle } from '../../src/caching'
import { SIGNALS_LAZY_HYDRATION_RUNTIME } from '../../src/client/signals-lazy-hydration-runtime'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'

// eslint-disable-next-line ts/no-explicit-any
const g = globalThis as any

afterEach(() => {
  delete g.__stxModules
  delete g.__stxModuleBundles
  delete g.__evaluations
})

function project(files: Record<string, string>): string {
  const dir = createTempDir('stx-island-modules-')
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

/** The island-only registry each island names, by island class. */
function islandSources(html: string): Record<string, string | undefined> {
  const found: Record<string, string | undefined> = {}
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*\btype="stx\/island"[^>]*)>([\s\S]*?)<\/script>/g)) {
    const name = body!.match(/m0 = window\.__stxModules\["[^"]*lib\/(\w+)/)?.[1] ?? body!.match(/lib\/(\w+)/)?.[1] ?? '?'
    found[name] = attrs!.match(/\bdata-stx-island-modules="([^"]+)"/)?.[1]
  }
  return found
}

// eslint-disable-next-line no-eval
const run = (code: string): unknown => (0, eval)(code)

const observed = (name: string): string =>
  `globalThis.__evaluations = (globalThis.__evaluations || []).concat(${JSON.stringify(name)})
export const instance = { name: ${JSON.stringify(name)} }
`

function component(...modules: string[]): string {
  return `<script client>
${modules.map((module, at) => `import { instance as m${at} } from '../lib/${module}'`).join('\n')}
const names = state([${modules.map((_, at) => `m${at}.name`).join(', ')}].join(','))
</script>
<p x-text="names"></p>
`
}

function page(body: string): string {
  return `<!doctype html><html><head><title>Islands</title></head><body>
<script client>
import { instance } from './lib/page'
const open = state(instance.name)
</script>
<main><p x-text="open"></p>${body}</main></body></html>`
}

describe('modules only deferred islands read', () => {
  it('stay out of the page registry and register when the island hydrates', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      'components/MapView.stx': component('map'),
      'page.stx': page('<MapView client="visible" />'),
    })
    const html = await render(dir)

    expect(pageRegistries(html).join('\n')).not.toContain('lib/map')
    for (const code of pageRegistries(html)) run(code)
    expect(g.__evaluations).toEqual(['page'])

    const src = islandSources(html).map
    expect(src).toMatch(/^\/_stx\/modules\.[0-9a-f]{16}\.js$/)
    run(bundle(src!))
    expect(g.__evaluations).toEqual(['page', 'map'])
    expect(Object.keys(g.__stxModules).filter(id => id.includes('lib/map'))).toHaveLength(1)
  })

  it('keep one instance of a module the page and an island both read', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      'components/MapView.stx': component('page', 'map'),
      'page.stx': page('<MapView client="visible" />'),
    })
    const html = await render(dir)
    const src = islandSources(html).page
    expect(bundle(src!)).not.toContain('lib/page')
    for (const code of pageRegistries(html)) run(code)
    const instance = Object.entries(g.__stxModules).find(([id]) => id.includes('lib/page'))![1]
    run(bundle(src!))
    expect(g.__evaluations).toEqual(['page', 'map'])
    expect(Object.entries(g.__stxModules).find(([id]) => id.includes('lib/page'))![1]).toBe(instance)
  })

  it('share one registry between islands, so a module two of them read runs once', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      'lib/chart.ts': observed('chart'),
      'components/MapView.stx': component('map'),
      'components/ChartView.stx': component('chart', 'map'),
      'page.stx': page('<MapView client="visible" /><ChartView client="idle" />'),
    })
    const html = await render(dir)
    const sources = islandSources(html)
    expect(sources.map).toBeDefined()
    expect(sources.chart).toBe(sources.map)
    expect(pageRegistries(html).join('\n')).not.toMatch(/lib\/(?:map|chart)/)
  })

  it('stay in the page for an island hydrated at load and for a static build', async () => {
    const files = {
      'lib/page.ts': observed('page'),
      'lib/map.ts': observed('map'),
      'components/MapView.stx': component('map'),
    }
    const eager = await render(project({ ...files, 'page.stx': page('<MapView />') }))
    expect(pageRegistries(eager).join('\n')).toContain('lib/map')
    expect(eager).not.toContain('data-stx-island-modules')

    const compiled = await render(project({ ...files, 'page.stx': page('<MapView client="visible" />') }), 'compile')
    expect(pageRegistries(compiled).join('\n')).toContain('lib/map')
    expect(compiled).not.toContain('data-stx-island-modules')
  })
})

describe('the hydration runtime', () => {
  it('loads an island\'s registry once, before the island sets up', () => {
    expect(SIGNALS_LAZY_HYDRATION_RUNTIME).toContain('data-stx-island-modules')
    // Requested once per bundle; later islands wait on the same load.
    expect(SIGNALS_LAZY_HYDRATION_RUNTIME).toMatch(/islandModuleLoads\[src\]/)
    expect(SIGNALS_LAZY_HYDRATION_RUNTIME.indexOf('loadIslandModules(modulesSrc, setupIsland)'))
      .toBeGreaterThan(SIGNALS_LAZY_HYDRATION_RUNTIME.indexOf('var setupIsland = function()'))
  })
})
