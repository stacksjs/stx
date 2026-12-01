/**
 * A module only a deferred fragment imports stays out of the page's eager
 * registry and travels with the fragment instead (stacksjs/stx#2296).
 *
 * The page registry was built from the whole rendered page before its
 * fragments were taken out, so Postline's Composer downloaded and ran its
 * scheduling controls' DateTimePicker locale module before anyone opened
 * them. These render real pages and run their scripts in document order, the
 * page first and each fragment when it opens, as the browser would.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getServeModuleBundle } from '../../src/caching'
import { processDirectives } from '../../src/process'
import { staticFragmentRanges } from '../../src/static-fragments'
import { createTempDir } from '../../src/temp-dir'

// eslint-disable-next-line ts/no-explicit-any
const g = globalThis as any

afterEach(() => {
  delete g.__stxModules
  delete g.__stxModuleBundles
  delete g.__evaluations
})

function project(files: Record<string, string>): string {
  const dir = createTempDir('stx-2296-')
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), content)
  }
  return dir
}

type Mode = 'static' | 'served' | 'plain'

async function render(dir: string, mode: Mode, page = 'page.stx'): Promise<string> {
  const source = await Bun.file(path.join(dir, page)).text()
  return processDirectives(source, {}, path.join(dir, page), {
    componentsDir: path.join(dir, 'components'),
    root: dir,
    buildMode: mode === 'served' ? 'serve' : 'compile',
    ...(mode === 'static' ? { emitStaticFragments: true } : mode === 'served' ? { serveDeferredFragments: true } : {}),
  } as never, new Set<string>())
}

/** The text of every registry script in `html`, a linked bundle read from what the server would answer. */
function registries(html: string): string[] {
  const found: string[] = []
  for (const match of html.matchAll(/<script\b([^>]*\bdata-stx-modules\b[^>]*)>([\s\S]*?)<\/script>/g)) {
    const linked = match[1]!.match(/\bsrc="\/_stx\/modules\.([0-9a-f]{16})\.js"/)
    found.push(linked ? getServeModuleBundle(linked[1]!) ?? '' : match[2]!)
  }
  return found
}

/** The page without its deferred fragments' contents, and each fragment's contents. */
function split(html: string): { page: string, fragments: string[] } {
  const ranges = staticFragmentRanges(html)
  let page = ''
  let cursor = 0
  for (const { openEnd, closeStart } of ranges) {
    page += html.slice(cursor, openEnd)
    cursor = closeStart
  }
  page += html.slice(cursor)
  return { page, fragments: ranges.map(({ openEnd, closeStart }) => html.slice(openEnd, closeStart)) }
}

/** Run the registry scripts of a piece of the page, in order. */
function run(html: string): void {
  // eslint-disable-next-line no-eval
  for (const code of registries(html)) (0, eval)(code)
}

const observed = (name: string): string =>
  `globalThis.__evaluations = (globalThis.__evaluations || []).concat(${JSON.stringify(name)})
export const instance = { name: ${JSON.stringify(name)} }
`

function reader(file: string, ...modules: string[]): string {
  return `<script client>
${modules.map((module, at) => `import { instance as m${at} } from '../lib/${module}'`).join('\n')}
const names = state([${modules.map((_, at) => `m${at}.name`).join(', ')}].join(','))
</script>
<p class="${file}" x-text="names"></p>
`
}

function page(body: string): string {
  return `<!doctype html><html><head><title>Fragments</title></head><body>
<script client>
import { instance } from './lib/page'
const open = state(instance.name)
</script>
<main><p x-text="open"></p>${body}</main></body></html>`
}

describe.each(['static', 'served'] as const)('modules only a deferred fragment reads (%s)', (mode) => {
  it('stay out of the page registry and register, once, when the fragment opens', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/locale.ts': observed('locale'),
      'components/Scheduling.stx': reader('scheduling', 'locale'),
      'page.stx': page('<section data-stx-defer-fragment="scheduling"><Scheduling /></section>'),
    })
    const html = await render(dir, mode)
    const { page: eager, fragments } = split(html)

    expect(registries(eager).join('\n')).not.toContain('lib/locale')
    run(eager)
    expect(g.__evaluations).toEqual(['page'])

    // The fragment carries its registry ahead of the script reading it.
    expect(fragments).toHaveLength(1)
    const first = fragments[0]!.search(/<script\b/)
    expect(fragments[0]!.slice(first)).toMatch(/^<script\b[^>]*data-stx-deferred-modules/)
    run(fragments[0]!)
    expect(g.__evaluations).toEqual(['page', 'locale'])
    expect(Object.keys(g.__stxModules).filter(id => id.includes('lib/locale'))).toHaveLength(1)

    // Opened again (a revisit, a second pane carrying the same bundle): once.
    run(fragments[0]!)
    expect(g.__evaluations).toEqual(['page', 'locale'])
  })

  it('keeps one instance of a module the page and a fragment both read', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/locale.ts': observed('locale'),
      'components/Scheduling.stx': reader('scheduling', 'page', 'locale'),
      'page.stx': page('<section data-stx-defer-fragment="scheduling"><Scheduling /></section>'),
    })
    const { page: eager, fragments } = split(await render(dir, mode))
    expect(registries(fragments[0]!).join('\n')).not.toContain('lib/page')
    run(eager)
    const instance = Object.entries(g.__stxModules).find(([id]) => id.includes('lib/page'))![1]
    run(fragments[0]!)
    expect(g.__evaluations).toEqual(['page', 'locale'])
    expect(Object.entries(g.__stxModules).find(([id]) => id.includes('lib/page'))![1]).toBe(instance)
  })

  it('runs a module two fragments share once, whichever opens first', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'lib/locale.ts': observed('locale'),
      'lib/channels.ts': observed('channels'),
      'components/Scheduling.stx': reader('scheduling', 'locale'),
      'components/Channels.stx': reader('channels', 'locale', 'channels'),
      'page.stx': page(`<section data-stx-defer-fragment="scheduling"><Scheduling /></section>
<section data-stx-defer-fragment="channels"><Channels /></section>`),
    })
    const { page: eager, fragments } = split(await render(dir, mode))
    expect(registries(eager).join('\n')).not.toMatch(/lib\/(?:locale|channels)/)
    run(eager)
    run(fragments[1]!)
    expect([...g.__evaluations].sort()).toEqual(['channels', 'locale', 'page'])
    run(fragments[0]!)
    expect([...g.__evaluations].sort()).toEqual(['channels', 'locale', 'page'])
  })

  it('leaves a fragment that reads only page modules without a registry of its own', async () => {
    const dir = project({
      'lib/page.ts': observed('page'),
      'components/Summary.stx': reader('summary', 'page'),
      'page.stx': page('<section data-stx-defer-fragment="summary"><Summary /></section>'),
    })
    const { fragments } = split(await render(dir, mode))
    expect(fragments[0]).not.toContain('data-stx-deferred-modules')
  })

  it('keeps a deferred module with the page when it shares a source file with the page\'s modules', async () => {
    // Two bundles would each carry the shared file, and with it two instances
    // of whatever state it keeps.
    const dir = project({
      'lib/session.ts': observed('session'),
      'lib/page.ts': `import { instance as session } from './session'\n${observed('page')}export const sessionName = session.name\n`,
      'lib/locale.ts': `import { instance as session } from './session'\n${observed('locale')}export const sessionName = session.name\n`,
      'components/Scheduling.stx': reader('scheduling', 'locale'),
      'page.stx': page('<section data-stx-defer-fragment="scheduling"><Scheduling /></section>'),
    })
    const html = await render(dir, mode)
    expect(html).not.toContain('data-stx-deferred-modules')
    const { page: eager } = split(html)
    expect(registries(eager).join('\n')).toContain('lib/locale')
    run(eager)
    expect(g.__evaluations.filter((name: string) => name === 'session')).toHaveLength(1)
  })
})

it('builds one registry for the whole page when nothing is taken out of it', async () => {
  const dir = project({
    'lib/page.ts': observed('page'),
    'lib/locale.ts': observed('locale'),
    'components/Scheduling.stx': reader('scheduling', 'locale'),
    'page.stx': page('<section data-stx-defer-fragment="scheduling"><Scheduling /></section>'),
  })
  const html = await render(dir, 'plain')
  expect(html).not.toContain('data-stx-deferred-modules')
  run(html)
  expect(new Set(g.__evaluations)).toEqual(new Set(['page', 'locale']))
})

it('leaves an unnamed fragment with the page under request serving, where it is not taken out', async () => {
  const dir = project({
    'lib/page.ts': observed('page'),
    'lib/locale.ts': observed('locale'),
    'components/Scheduling.stx': reader('scheduling', 'locale'),
    'page.stx': page('<section data-stx-defer-fragment><Scheduling /></section>'),
  })
  const html = await render(dir, 'served')
  expect(html).not.toContain('data-stx-deferred-modules')
  run(html)
  expect(new Set(g.__evaluations)).toEqual(new Set(['page', 'locale']))
})
