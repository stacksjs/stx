/**
 * A partial is checked inside the templates that include it (template-hosts.ts).
 *
 * Its markup reads the including page's server values and client signals at
 * runtime. Checked as a page of its own, every one of those names was
 * "Cannot find name" on markup that renders.
 */
import { afterAll, describe, expect, it } from 'bun:test'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDir } from '../../src/temp-dir'
import { hostChains, objectLiteralKeys, staticTemplateEdges, templateDirectories } from '../../src/template-hosts'
import { typecheckStxFiles } from '../../src/typecheck'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'

allowForATypeScriptProgram()

const root = createTempDir('stx-template-hosts-')
afterAll(() => rm(root, { recursive: true, force: true }))

/** A fresh project with `views/` and `partials/`, and the files given. */
async function project(name: string, files: Record<string, string>): Promise<{ dir: string, path: (file: string) => string }> {
  const dir = join(root, name)
  await mkdir(join(dir, 'views'), { recursive: true })
  await mkdir(join(dir, 'partials'), { recursive: true })
  for (const [file, text] of Object.entries(files))
    await Bun.write(join(dir, file), text)
  return { dir, path: file => join(dir, file) }
}

async function errorsIn(dir: string, files: string[]) {
  const result = await typecheckStxFiles(files, { partialsDir: join(dir, 'partials'), layoutsDir: join(dir, 'views/layouts') })
  expect(result.failure).toBeUndefined()
  return result.diagnostics
    .filter(d => d.category === 'error')
    .map(d => ({ file: d.file.slice(dir.length + 1), line: d.line, message: d.message }))
}

describe('a partial', () => {
  it('reads the client signals and server values of the page that includes it', async () => {
    const { dir, path } = await project('signals', {
      'session.ts': 'export function createSession(make: <T>(value: T) => { (): T, set: (value: T) => void }) {\n  return { loading: make(false), receipt: make<{ name: string } | null>(null), load: () => {} }\n}\n',
      'partials/table.stx': `<p x-show="loading()">Loading</p>
<p>{{ receipt()?.name }}</p>
<button @click="load()">{{ label }}</button>`,
      'views/t.stx': `<script server>
const label = 'Open'
</script>
@include('table')
<script client>
import { createSession } from '../session'
const { loading, receipt, load } = createSession(state)
</script>`,
    })
    expect(await errorsIn(dir, [path('partials/table.stx'), path('views/t.stx')])).toEqual([])
  })

  it('still reports a real fault, once, with the type the page gives', async () => {
    const { dir, path } = await project('fault', {
      'partials/row.stx': `<p>{{ receipt()?.nmae }}</p>\n<p>{{ nowhere }}</p>`,
      'views/a.stx': `@include('row')\n<script client>\nconst receipt = state<{ name: string } | null>(null)\n</script>`,
      'views/b.stx': `@include('row')\n<script client>\nconst receipt = state<{ name: string } | null>(null)\n</script>`,
    })
    // Only the partial is named: its hosts are found beside it.
    expect(await errorsIn(dir, [path('partials/row.stx')])).toEqual([
      { file: 'partials/row.stx', line: 1, message: `Property 'nmae' does not exist on type '{ name: string; }'.` },
      { file: 'partials/row.stx', line: 2, message: `Cannot find name 'nowhere'.` },
    ])
  })

  it('names the host when only some of them get it wrong', async () => {
    const { dir, path } = await project('differ', {
      'partials/title.stx': '<h1>{{ heading.toUpperCase() }}</h1>',
      'views/good.stx': `<script server>\nconst heading = 'Menu'\n</script>\n@include('title')`,
      'views/bad.stx': `<script server>\nconst heading = 42\n</script>\n@include('title')`,
    })
    const errors = await errorsIn(dir, [path('partials/title.stx')])
    expect(errors).toHaveLength(1)
    expect(errors[0]!.message).toStartWith(`Property 'toUpperCase' does not exist on type 'number'.`)
    expect(errors[0]!.message).toContain('rendered inside')
    expect(errors[0]!.message).toContain('views/bad.stx')
    expect(errors[0]!.message).not.toContain('views/good.stx')
  })

  it('takes the data an @include passes, over the page\'s own name', async () => {
    const { dir, path } = await project('data', {
      'partials/badge.stx': '<span>{{ count.toFixed(0) }} {{ tone.toUpperCase() }}</span>',
      'views/p.stx': `<script server>\nconst count = 'not a number'\nconst tone = 'warm'\n</script>\n@include('badge', { count: 3 })`,
    })
    expect(await errorsIn(dir, [path('partials/badge.stx')])).toEqual([])
  })

  it('is checked through a partial that includes it', async () => {
    const { dir, path } = await project('nested', {
      'partials/inner.stx': '<b>{{ total().toFixed(2) }} {{ caption }}</b>',
      'partials/outer.stx': `<script server>\nconst caption = 'Total'\n</script>\n@include('inner')`,
      'views/cart.stx': `@include('outer')\n<script client>\nconst total = state(12.5)\n</script>`,
    })
    expect(await errorsIn(dir, [path('partials/inner.stx'), path('partials/outer.stx')])).toEqual([])
  })

  it('keeps its own loop binding and script names over the page\'s', async () => {
    const { dir, path } = await project('own', {
      'partials/list.stx': `<script server>\nconst rows = [{ title: 'a' }]\n</script>\n@foreach(rows as row)<li>{{ row.title.toUpperCase() }}</li>@endforeach`,
      'views/l.stx': `<script server>\nconst rows = 5\nconst row = 7\n</script>\n@include('list')`,
    })
    expect(await errorsIn(dir, [path('partials/list.stx')])).toEqual([])
  })

  it('says so when a host\'s scripts cannot be read as one scope, and checks the rest', async () => {
    const { dir, path } = await project('broken-host', {
      'partials/flag.stx': '<p>{{ ready().nope }}</p>',
      'views/ok.stx': `@include('flag')\n<script client>\nconst ready = state(true)\n</script>`,
      // An export cannot sit in the function body a host scope is read through.
      'views/odd.stx': `@include('flag')\n<script client>\nconst ready = state(true)\nexport default { name: 'odd' }\n</script>`,
    })
    const result = await typecheckStxFiles([path('partials/flag.stx')], { partialsDir: join(dir, 'partials') })
    expect(result.diagnostics.map(d => [d.category, d.message])).toEqual([
      ['warning', `Not checked inside ${path('views/odd.stx')}: that template's scripts could not be read as one scope.`],
      ['error', `Property 'nope' does not exist on type 'boolean'.`],
    ])
  })

  it('that nothing includes is still checked on its own', async () => {
    const { dir, path } = await project('orphan', {
      'partials/orphan.stx': '<p>{{ nobodyDeclaresThis }}</p>',
    })
    expect(await errorsIn(dir, [path('partials/orphan.stx')])).toEqual([
      { file: 'partials/orphan.stx', line: 1, message: `Cannot find name 'nobodyDeclaresThis'.` },
    ])
  })
})

describe('finding hosts', () => {
  it('reads static include, extends and layout directives with their data', () => {
    const file = '/app/resources/views/page.stx'
    const directories = templateDirectories(file)
    expect(directories).toEqual({ partials: '/app/resources/partials', layouts: '/app/resources/views/layouts' })
    const edges = staticTemplateEdges(`@extends('main')\n@include('head', { title: 'x' })\n@include(name)\n<script>// @include('ignored')</script>`, file, directories)
    expect(edges.map(edge => [edge.kind, edge.target, edge.args])).toEqual([
      ['extends', '/app/resources/views/layouts/main.stx', undefined],
      ['include', '/app/resources/partials/head.stx', `{ title: 'x' }`],
      ['include', undefined, undefined],
    ])
  })

  it('follows a chain of hosts and drops the edge that would repeat one', () => {
    const hosts = new Map([
      ['/p/inner.stx', [{ host: '/p/outer.stx', kind: 'include' as const }]],
      ['/p/outer.stx', [{ host: '/v/a.stx', kind: 'include' as const }, { host: '/p/inner.stx', kind: 'include' as const }]],
    ])
    expect(hostChains('/p/inner.stx', hosts).map(chain => chain.map(edge => edge.host))).toEqual([
      ['/p/outer.stx', '/v/a.stx'],
    ])
  })

  it('reads the keys of an include\'s data', () => {
    expect(objectLiteralKeys(`{ a: 1, b, 'c': f(1, 2), ...rest, d() { return 1 } }`)).toEqual(['a', 'b', 'c', 'd'])
    expect(objectLiteralKeys('props')).toEqual([])
  })
})

describe('layout hosts in published framework views', () => {
  it('checks nested dashboard and storefront layouts in their page scopes', async () => {
    const files = {
      'views/dashboard/orders/index.stx': "<script server>const total = 7</script>\n@extends('layouts/default')",
      'views/dashboard/layouts/default.stx': '<h1>{{ total.toFixed(2) }}</h1>',
      'resources/views/cart.stx': "<script server>const buyer = 'Guest'</script>\n@layout('layouts/storefront.stx')",
      'resources/layouts/storefront.stx': '<p>{{ buyer.toUpperCase() }}</p>',
    }
    const { dir, path } = await project('published', files)
    expect(await errorsIn(dir, Object.keys(files).map(path))).toEqual([])
    const single = await typecheckStxFiles([path('views/dashboard/layouts/default.stx')], {
      partialsDir: path('dashboard/partials'),
    })
    expect(single.failure).toBeUndefined()
    expect(single.diagnostics.filter(d => d.category === 'error')).toEqual([])
    await Bun.write(path('resources/layouts/storefront.stx'), '<p>{{ buyer.toFixed(2) }}</p>')
    const errors = await errorsIn(dir, Object.keys(files).map(path))
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toContain("Property 'toFixed' does not exist on type")
  })

  it('prefers a direct layout, then configuration, then the nearest layouts directory', async () => {
    const { path } = await project('priority', {
      'views/dashboard/layouts/default.stx': 'local',
      'custom/default.stx': 'configured',
      'views/dashboard/layouts/guest.stx': 'guest',
    })
    const target = (file: string, name: string) => staticTemplateEdges(`@extends('${name}')`, path(file), templateDirectories(path(file), undefined, path('custom')))[0].target
    expect(target('views/dashboard/index.stx', 'layouts/default')).toBe(path('views/dashboard/layouts/default.stx'))
    expect(target('views/dashboard/orders/index.stx', 'layouts/default')).toBe(path('custom/default.stx'))
    expect(target('views/dashboard/orders/index.stx', 'layouts/guest')).toBe(path('views/dashboard/layouts/guest.stx'))
  })

  it('keeps the diagnostic for an absent layout', async () => {
    const { dir, path } = await project('absent', {
      'views/cart.stx': "@extends('layouts/missing')",
      'partials/title.stx': '<script server>interface InheritedContext { title: string }</script>',
    })
    const errors = await errorsIn(dir, [path('views/cart.stx'), path('partials/title.stx')])
    expect(errors.some(error => error.message.includes('Inherited context target cannot be resolved: layouts/missing'))).toBe(true)
  })

  it('checks partials included from a host that imports re-exported types via import type or inline type', async () => {
    const { dir, path } = await project('reexported-types', {
      'lib/types.ts': 'export interface Replay { ticks: number }\nexport const VERSION = 3\n',
      'lib/barrel.ts': "export { VERSION } from './types'\nexport type { Replay } from './types'\n",
      'views/play.stx': `<script client>
import { VERSION, type Replay } from '../lib/barrel'
import type { Replay as ReplayCopy } from '../lib/barrel'
const current: Replay = { ticks: VERSION }
const copy: ReplayCopy = current
</script>
@include('../partials/hud')
`,
      'partials/hud.stx': '<p>{{ current.ticks + copy.ticks }}</p>',
    })
    const result = await typecheckStxFiles([path('views/play.stx'), path('partials/hud.stx')], {
      partialsDir: path('partials'),
      layoutsDir: path('views/layouts'),
    })
    expect(result.failure).toBeUndefined()
    expect(result.diagnostics.filter(d => d.category === 'error')).toEqual([])
    expect(result.diagnostics.filter(d => d.message.includes('could not be read as one scope'))).toEqual([])
  })

  it('preserves annotated let union types assigned inside callbacks for included partials', async () => {
    const { path } = await project('annotated-let-union', {
      'views/play.stx': `<script client>
interface Controller { pause: () => void }
let game: Controller | null = null
setTimeout(() => { game = { pause() {} } }, 0)
</script>
@include('../partials/controls')
`,
      'partials/controls.stx': '<button @click="game?.pause()">Pause</button>',
    })
    const result = await typecheckStxFiles([path('views/play.stx'), path('partials/controls.stx')], {
      partialsDir: path('partials'),
      layoutsDir: path('views/layouts'),
    })
    expect(result.failure).toBeUndefined()
    expect(result.diagnostics.filter(d => d.category === 'error')).toEqual([])
  })
})
