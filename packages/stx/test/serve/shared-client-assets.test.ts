import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getServeModuleBundle } from '../../src/caching'
import { authoredBindings } from '../../src/csp-precompile'
import { processDirectives } from '../../src/process'
import { prepareLazyIslandRuntime, prepareServePageAssets } from '../../src/serve-page-assets'
import { createTempDir } from '../../src/temp-dir'

let dir: string
/** Enough distinct bindings for a registry worth a file. */
const rows = (name: string, count = 60) => Array.from({ length: count }, (_, i) => `<b :class="${name}() === ${i} ? 'authored-${name}-${i}' : ''" @click="${name}.set(${i})">{{ ${name}() + ${i} }}</b>`).join('\n')

const page = `<script server>const greeting = request.greeting; const admin = request.admin; const starting = request.starting</script>
<!doctype html><html><head><title>Shared</title></head><body>
@include('nav')
<main>
  <i id="greeting" :title="'{{ greeting }}' + count()">{{ greeting }}</i>
  <button id="add" @click="count.set(count() + 1)">{{ count() }}</button>
  ${rows('count')}
  <Meter :start="starting" />
</main>
<script client>const count = state(0)</script>
</body></html>`

const nav = `<script client>
const navOpen = state(false)
const navLabel = derived(() => navOpen() ? 'nav is open' : 'nav is closed')
const navGreeting = greeting
</script>
<nav><button id="nav" @click="navOpen.set(!navOpen())">{{ navLabel() }}</button><u id="nav-greeting">{{ navGreeting }}</u>
${Array.from({ length: 200 }, (_, i) => `<b :data-n="navOpen() ? 'nav-authored-${i}' : ''"></b>`).join('\n')}</nav>`

const meter = `<script server>const start = $props.start</script>
<script client>
const initial = {{ start }}
const level = state(initial)
</script>
<div><output class="level">{{ level() }}</output><button class="raise" @click="level.set(level() + 1)">+</button></div>`

beforeAll(() => {
  dir = createTempDir('stx-shared-client-')
  writeFileSync(join(dir, 'page.stx'), page)
  writeFileSync(join(dir, 'nav.stx'), nav)
  writeFileSync(join(dir, 'Meter.stx'), meter)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

interface PageData { greeting: string, admin?: boolean, starting?: number }

const shared = { buildMode: 'serve', externalizePageSetup: true, autoShell: true, cache: false } as const
async function render(data: PageData, options: Record<string, unknown> = {}, template = page, file = 'page.stx'): Promise<string> {
  return processDirectives(template, { request: { starting: 0, ...data }, __filename: join(dir, file) }, join(dir, file), {
    ...shared, partialsDir: dir, componentsDir: dir, ...options,
  } as any, new Set())
}
const links = (html: string): string[] => [...html.matchAll(/<script\b[^>]*\bsrc="\/_stx\/modules\.([0-9a-f]{16})\.js"/g)].map(match => match[1]!)
const linkedCode = (html: string): string => links(html).map(hash => getServeModuleBundle(hash)).join('\n')
const inlineRegistry = (html: string): string => /<script data-stx-csp [^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''

describe('client code shared between requests', () => {
  it('links the expressions a template was written with', async () => {
    const html = await render({ greeting: 'hello' })
    const code = linkedCode(html)
    expect(code).toContain('authored-count-59')
    expect(code).toContain('nav-authored-199')
    expect(inlineRegistry(html)).not.toContain('authored-count-')
    expect(inlineRegistry(html)).not.toContain('nav-authored-')
    // The registry's own links come before every script that could read it.
    expect(html.indexOf('/_stx/modules.')).toBeLessThan(html.indexOf('data-stx-runtime'))
  })

  it('keeps what a request wrote into an expression in its own document', async () => {
    const html = await render({ greeting: 'private-request-value' })
    expect(inlineRegistry(html)).toContain('private-request-value')
    expect(links(html).length).toBeGreaterThan(0)
    expect(linkedCode(html)).not.toContain('private-request-value')
  })

  it('links the same files for one template whatever the request supplies', async () => {
    const first = await render({ greeting: 'first', starting: 1 })
    const second = await render({ greeting: 'second', starting: 2 })
    expect(links(first).length).toBeGreaterThan(0)
    expect(links(second)).toEqual(links(first))
    expect(second).not.toBe(first)
  })

  it('keeps a template\'s own file the same when its data shows or hides a detail', async () => {
    const template = `<script server>const admin = request.admin</script><html><head></head><body>${rows('count')}
@if(admin)<b :title="'only an admin ' + count()"></b>@endif<script client>const count = state(0)</script></body></html>`
    writeFileSync(join(dir, 'detail.stx'), template)
    const visitor = await render({ greeting: '' }, {}, template, 'detail.stx')
    const admin = await render({ greeting: '', admin: true }, {}, template, 'detail.stx')
    expect(links(visitor)).toHaveLength(1)
    expect(links(admin)).toEqual(links(visitor))
    // A visitor's files do not say what an admin would have been shown.
    expect(linkedCode(visitor)).not.toContain('only an admin')
    expect(inlineRegistry(admin)).toContain('only an admin')
  })

  it('shares the setup of partials and components, passing them this request\'s values', async () => {
    const html = await render({ greeting: 'nav-request-value', starting: 7341 })
    const code = linkedCode(html)
    expect(code).toContain('nav is closed')
    expect(html).not.toContain('nav is closed')
    expect(code).not.toContain('nav-request-value')
    expect(code).not.toContain('7341')
    // Nothing of this instance names itself in a file every page reads.
    expect(code).not.toMatch(/stx_scope_nav_\d/)
    expect(html.match(/window\.__stxComponentFactories\["[0-9a-f]{16}"\]\("/g)!.length).toBe(2)
  })

  it('keeps a setup script a value was written into inline', async () => {
    writeFileSync(join(dir, 'written.stx'), `<script client>const secret = state('{{ greeting }}'); const written = "authored setup"</script><p>{{ secret() }}</p>`)
    writeFileSync(join(dir, 'Typed.stx'), `<script client>const label = state('{{ greeting }}'); const typed = "authored component"</script><p>{{ label() }}</p>`)
    const template = `<script server>const greeting = request.greeting</script><html><head></head><body>@include('written')<Typed :greeting="greeting" />${rows('count')}<script client>const count = state(0)</script></body></html>`
    const html = await render({ greeting: 'written-request-value' }, {}, template)
    expect(html).toContain('authored setup')
    expect(html).toContain('authored component')
    expect(linkedCode(html)).not.toContain('written-request-value')
  })

  it('shares nothing from a template it cannot read', async () => {
    const html = await render({ greeting: 'hello' }, {}, `<html><head></head><body>${rows('count')}<script client>const count = state(0)</script></body></html>`, 'only-in-memory.stx')
    expect(links(html)).toEqual([])
    expect(inlineRegistry(html)).toContain('authored-count-59')
  })

  it('reads a template again once it changes', async () => {
    const file = join(dir, 'edited.stx')
    const template = (name: string) => `<html><head></head><body>${rows(name)}<script client>const ${name} = state(0)</script></body></html>`
    writeFileSync(file, template('before'))
    expect(linkedCode(await render({ greeting: '' }, {}, template('before'), 'edited.stx'))).toContain('authored-before-1')
    writeFileSync(file, template('after'))
    utimesSync(file, new Date(), new Date(Date.now() + 5000))
    const html = await render({ greeting: '' }, {}, template('after'), 'edited.stx')
    expect(linkedCode(html)).toContain('authored-after-1')
    expect(inlineRegistry(html)).not.toContain('authored-after-1')
  })

  it('leaves the document as it was without the option, in a static build and under a policy', async () => {
    for (const options of [
      { externalizePageSetup: undefined },
      { externalizePageSetup: undefined, csp: { enabled: true, precompile: true, useHashes: true, directives: {} } },
    ]) {
      const html = await render({ greeting: 'hello' }, options)
      expect(links(html)).toEqual([])
      expect(inlineRegistry(html)).toContain('authored-count-59')
      expect(html).toContain('nav is closed')
      expect(html).not.toContain('data-stx-request')
    }
    for (const options of [
      { csp: { enabled: true, precompile: true, useHashes: true, directives: {} } },
      { csp: { enabled: true, precompile: true, useNonce: true, directives: {} } },
      { buildMode: 'compile' },
    ]) {
      const nonce = (html: string) => html.replace(/nonce="[^"]+"|'nonce-[^']+'/g, 'nonce')
      expect(nonce(await render({ greeting: 'hello' }, options))).toBe(nonce(await render({ greeting: 'hello' }, { ...options, externalizePageSetup: undefined })))
    }
  })

  it('keeps the request\'s own registry in the document when other scripts become files', async () => {
    // Nothing here has a shared setup, so the page is still deferred.
    const template = `<script server>const greeting = request.greeting</script><html><head></head><body><i :title="'{{ greeting }}' + count()"></i>${rows('count')}<script client>const count = state(0)</script></body></html>`
    writeFileSync(join(dir, 'deferred.stx'), template)
    const html = prepareServePageAssets(await render({ greeting: 'deferred-request-value' }, {}, template, 'deferred.stx'))
    expect(inlineRegistry(html)).toContain('deferred-request-value')
    expect(links(html).length).toBeGreaterThan(1)
    expect(linkedCode(html)).not.toContain('deferred-request-value')
    expect(html).toMatch(/<script[^>]*data-stx-modules[^>]*src="[^"]+"[^>]* defer>/)
  })

  it('keeps the request\'s own registry in the document while the runtime waits for an island', async () => {
    writeFileSync(join(dir, 'Later.stx'), `<script client>const later = state(0)</script><div><i :title="'{{ greeting }}' + later()"></i>${rows('later')}</div>`)
    const template = `<script server>const greeting = request.greeting</script><html><head></head><body><Later client="interaction" :greeting="greeting" /></body></html>`
    const rendered = await render({ greeting: 'island-request-value' }, {}, template)
    const html = prepareLazyIslandRuntime(rendered)
    expect(html).toContain('data-stx-lazy-runtime')
    expect(html).toMatch(/type="stx\/lazy" data-stx-lazy-src="\/_stx\/modules\.[0-9a-f]{16}\.js"/)
    expect(inlineRegistry(html)).toContain('island-request-value')
    expect(linkedCode(rendered)).toContain('authored-later-1')
    expect(linkedCode(rendered)).not.toContain('island-request-value')
  })
})

it('reads a template\'s expressions under the keys the page looks them up by', () => {
  const bindings = authoredBindings(`<script server>const x = '<p :title="fromAString">'</script>
    <a :title="label" @click="open = !open" x-model="query" :for="row in rows()">{{ total | currency }}</a><i :title="'{{ name }}'"></i>`)
  expect(bindings.get('return label')).toBe('return (label)')
  expect(bindings.has('reactive:open = !open')).toBe(true)
  expect(bindings.has('event:open = !open')).toBe(true)
  expect(bindings.has('model:query')).toBe(true)
  expect(bindings.has('return (rows())')).toBe(true)
  expect(bindings.has('return (total)')).toBe(true)
  expect(bindings.has('return (fromAString)')).toBe(false)
})

it('loads whichever module of the renderer comes first', async () => {
  // The server and the CLI enter it at different places, and a value read
  // while an import cycle is still loading is not there yet.
  const entries = ['utils', 'expressions', 'includes', 'process', 'shared-client-scripts', 'serve-shared-client', 'csp-precompile', 'dev-server']
  const failures: string[] = []
  for (const entry of entries) {
    const child = Bun.spawn([process.execPath, '-e', `await import(${JSON.stringify(join(import.meta.dir, '../../src', entry))}); process.exit(0)`], { stdout: 'ignore', stderr: 'pipe' })
    const error = await new Response(child.stderr).text()
    if (await child.exited !== 0) failures.push(`${entry}: ${error}`)
  }
  expect(failures).toEqual([])
}, 30_000)
