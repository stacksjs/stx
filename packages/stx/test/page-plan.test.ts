import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderView } from '../src/build-views'
import * as tsCss from '../src/dev-server/ts-css'
import { dropPersistedMemos, savePersistedMemos } from '../src/persisted-memo'
import { clearRenderMemos } from '../src/render-memo'
import { setStateDir, stateDirName } from '../src/state-dir'
import type { StxOptions } from '../src/types'

let dir = ''
let state = ''
const previousState = stateDirName()

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stx-page-plan-')))
  state = path.join(dir, 'state')
})
afterAll(() => {
  setStateDir(previousState)
  fs.rmSync(dir, { recursive: true, force: true })
})

function write(name: string, source: string): string {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, source)
  return file
}

const plansWritten = (): number => fs.existsSync(path.join(state, 'page-plans')) ? fs.readdirSync(path.join(state, 'page-plans')).filter(name => name.endsWith('.json')).length : 0

function render(file: string, props: Record<string, unknown>, pagePlans: boolean, options: Partial<StxOptions> = {}): Promise<string> {
  return renderView(file, props, { buildMode: 'serve', externalizePageSetup: true, partialsDir: path.join(dir, 'partials'), componentsDir: path.join(dir, 'components'), stateDir: state, ...options, pagePlans })
}

/** The document a reader gets: which generated file holds what, and spaces inside tags, may differ. */
function visible(html: string): string {
  return html
    .replace(/<script\b[^>]*data-stx-csp[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/<link data-css="generated"[^>]*>/g, '')
    .replace(/\/_stx\/modules\.[0-9a-f]+\./g, '/_stx/modules.')
    .replace(/<[a-z][^>]*>/gi, tag => tag.replace(/\s+/g, ' ').replace(/ (\/?>)$/, '$1'))
    .replace(/\s*\n\s*/g, '\n')
}

/** Render with and without a plan, for each set of props, and compare. */
async function expectSame(file: string, requests: Array<Record<string, unknown>>, full: Array<Record<string, unknown>> = [], options: Partial<StxOptions> = {}, written = 1): Promise<string[]> {
  const pages: string[] = []
  const before = plansWritten()
  for (const props of requests) {
    const warned = spyOn(console, 'warn').mockImplementation(() => {})
    const planned = await render(file, props, true, { ...options, debug: true })
    const fullRenders = warned.mock.calls.filter(([message]) => /plan:/.test(String(message)))
    warned.mockRestore()
    if (!full.includes(props)) expect(fullRenders).toEqual([])
    else expect(fullRenders).toHaveLength(1)
    expect(visible(planned)).toBe(visible(await render(file, props, false, { ...options, debug: true })))
    expect(planned).not.toContain('stxzqmark')
    pages.push(planned)
  }
  expect(plansWritten()).toBe(before + written)
  return pages
}

const page = (body: string, script = ''): string => `<script server>\n${script}\n</script>\n<!DOCTYPE html>\n<html lang="en">\n<head><title>Plan</title></head>\n<body>\n${body}\n</body>\n</html>\n`

describe('page plans', () => {
  it('fills in values, branches and loops as a full render does', async () => {
    const file = write('basics.stx', page(`
      <h1 title="{{ title }}">{{ title.toUpperCase() }}</h1>
      @if(items.length > 2)<p>many</p>@elseif(items.length)<p>few</p>@else<p>none</p>@endif
      <ul>
        @foreach(items as item)
          <li @if(item.done)data-done@endif data-n="{{ loop.index }}">{{ loop.first ? 'first ' : '' }}{{ item.name }}
            @foreach(item.tags as i => tag)<b>{{ i }}:{{ tag }}</b>@endforeach
          </li>
        @endforeach
      </ul>
      <p>{{ missing }}</p>`, 'export const title = $props.title\nexport const items = $props.items\nexport const missing = null'))
    const pages = await expectSame(file, [
      { title: 'One', items: [] },
      { title: 'A "quoted" <b>', items: [{ name: 'x & y', done: true, tags: ['a', 'b'] }] },
      { title: '{{ 6 * 7 }}', items: [{ name: '1', tags: [] }, { name: '2', done: true, tags: ['c'] }, { name: '3', tags: [] }] },
    ])
    expect(pages[2]).toContain('<p>many</p>')
    expect(pages[1]).toContain('x &amp; y')
  })

  it('writes SEO tags from the page data, and from a title it writes itself', async () => {
    const titled = write('seo.stx', page('<p>{{ description }}</p>', 'export const title = $props.title\nexport const description = $props.description'))
    const [first, second] = await expectSame(titled, [{ title: 'Tom & "Jerry"', description: 'a' }, { title: 'Other', description: 'b' }])
    expect(first).toContain('og:title" content="Tom &amp; &quot;Jerry&quot;"')
    expect(second).toContain('og:description" content="b"')
    const own = write('seo-own.stx', page('<p>x</p>', 'export const thread = $props.thread').replace('<title>Plan</title>', '<title>{{ thread }} - Buddy</title>'))
    const [, last] = await expectSame(own, [{ thread: 'One & two' }, { thread: 'Three' }])
    expect(last).toContain('og:title" content="Three - Buddy"')
  })

  it('expands partials, with their variables, wherever they are included', async () => {
    write('partials/row.stx', '<li class="row">{{ label }} of {{ owner }}@if(extra) ({{ extra }})@endif</li>')
    write('partials/note.stx', '<p>note for {{ owner }}</p>')
    const file = write('partials.stx', page(`
      <ul>@foreach(rows as row)@include('row', { label: row.name, extra: row.extra })@endforeach</ul>
      @includeWhen(owner !== 'nobody', 'note')
      @includeUnless(owner !== 'nobody', 'note')`, 'export const owner = $props.owner\nexport const rows = $props.rows'))
    const pages = await expectSame(file, [
      { owner: 'nobody', rows: [] },
      { owner: 'Ada', rows: [{ name: 'a' }, { name: 'b', extra: 'x' }] },
    ])
    expect(pages[1]).toContain('note for Ada')
  })

  it('resolves the bindings the server owns and leaves the browser its own', async () => {
    const file = write('bindings.stx', page(`
      <a :href="link" :class="{ active: isActive, 'px-2': true }" :hidden="!isActive" :title="undefinedTitle">go</a>
      <button @click="add({{ step }})" :disabled="count() > {{ limit }}" :aria-label="count() + ' of {{ step }}'">{{ count() }}</button>
      <template :for="n in many()"><i :data-n="n">{{ n }}</i></template>
      <script client>
        const count = state(0)
        const many = state([])
        function add(by) { count.set(count() + by) }
      </script>`, `export const link = $props.link
      export const isActive = $props.isActive
      export const step = $props.step
      export const limit = 10
      export const undefinedTitle = undefined
      defineClientPayload({ step })`))
    const pages = await expectSame(file, [
      { link: '/a?b=1&c=2', isActive: true, step: 1 },
      { link: 'javascript:alert(1)', isActive: false, step: 7 },
    ])
    expect(pages[1]).toContain('@click="add(7)"')
    // The expression only this request has comes with this request.
    expect(pages[1]).toMatch(/data-stx-request[\s\S]*add\(7\)/)
    expect(pages[1]).not.toContain('href="javascript:')
  })

  it('publishes the client payload of each request', async () => {
    const file = write('payload.stx', page(`
      <p :text="label()"></p>
      <script client>
        const label = state(user.name)
      </script>`, 'export const user = $props.user\ndefineClientPayload({ user })'))
    const [first, second] = await expectSame(file, [{ user: { name: 'Ada</script>' } }, { user: { name: 'Grace' } }])
    expect(second).toContain('Grace')
    expect(second).not.toContain('Ada')
    expect(first).not.toContain('Ada</script>')
  })

  it('renders components again only when their data changes', async () => {
    write('components/Badge.stx', '<script server>\nexport const rows = $props.rows || []\n</script>\n<div class="badge">@foreach(rows as row)<b>{{ row }}</b>@endforeach</div>')
    const file = write('components.stx', page('<Badge :rows="rows" />\n<p>{{ name }}</p>', 'export const rows = $props.rows\nexport const name = $props.name'))
    await expectSame(file, [{ rows: ['a'], name: 'x' }, { rows: ['a'], name: 'y' }, { rows: ['b', 'c'], name: 'y' }])
  })

  it('keeps what components rendered last for the next start, when an app asks for it', async () => {
    write('components/Kept.stx', '<div class="kept">@foreach(rows as row)<b>{{ row }}</b>@endforeach</div>')
    const file = write('kept-parts.stx', page('<Kept :rows="rows" />\n<p>{{ name }}</p>', 'export const rows = $props.rows\nexport const name = $props.name'))
    const folder = path.join(state, 'page-components')
    await render(file, { rows: ['a'], name: 'x' }, true)
    expect(fs.existsSync(folder)).toBe(false)

    const options = { keepRenderedComponents: true }
    const first = await render(file, { rows: ['a'], name: 'x' }, true, options)
    const [name] = fs.readdirSync(folder)
    const stored = path.join(folder, name!)
    expect(fs.statSync(stored).mode & 0o777).toBe(0o600)
    const restart = (): void => {
      fs.writeFileSync(stored, fs.readFileSync(stored, 'utf8').replace('<b>a</b>', '<b>from disk</b>'))
      clearRenderMemos()
    }
    restart()
    expect(await render(file, { rows: ['a'], name: 'x' }, true, options)).toBe(first.replace('<b>a</b>', '<b>from disk</b>'))
    // Other data, and another version of the component, are rendered.
    restart()
    expect(await render(file, { rows: ['b'], name: 'x' }, true, options)).toContain('<b>b</b>')
    await render(file, { rows: ['a'], name: 'x' }, true, options)
    write('components/Kept.stx', '<div class="kept newer">@foreach(rows as row)<b>{{ row }}</b>@endforeach</div>')
    restart()
    const newer = await render(file, { rows: ['a'], name: 'x' }, true, options)
    expect(newer).toContain('newer')
    expect(newer).toContain('<b>a</b>')
  })

  it('keeps what components rendered for each kind of data a page is given', async () => {
    write('components/Turns.stx', '<div class="turns"><b>{{ shown }}</b></div>')
    const file = write('turns.stx', page('<Turns :shown="shown" />', 'export const shown = $props.shown'))
    const folder = path.join(state, 'page-components')
    const before = new Set(fs.existsSync(folder) ? fs.readdirSync(folder) : [])
    const kept = (): string[] => fs.readdirSync(folder).filter(name => !before.has(name))
    const options = { keepRenderedComponents: true }
    for (const shown of ['open', 'closed']) await render(file, { shown }, true, options)
    expect(kept()).toHaveLength(2)
    for (const name of kept()) {
      const stored = path.join(folder, name)
      fs.writeFileSync(stored, fs.readFileSync(stored, 'utf8').replace(/<b>(open|closed)<\/b>/, '<b>$1 from disk</b>'))
    }
    clearRenderMemos()
    for (const shown of ['open', 'closed', 'open']) expect(await render(file, { shown }, true, options)).toContain(`<b>${shown} from disk</b>`)

    // Data that keeps changing leaves only the last few.
    for (let count = 0; count < 9; count++) await render(file, { shown: `number ${count}` }, true, options)
    expect(kept()).toHaveLength(4)
    clearRenderMemos()
    expect(await render(file, { shown: 'open' }, true, options)).toContain('<b>open</b>')
  })

  it('gives the page the styles and scripts of components only one request has', async () => {
    for (const name of ['First', 'Second', 'Third']) {
      write(`components/${name}.stx`, `<div class="${name.toLowerCase()}"><button @click="press()">{{ pressed() ? 'on' : 'off' }}</button></div>
<script client>
const pressed = state(false)
function press() { pressed.set(pressed() ? false : '${name}') }
</script>
<style scoped>.${name.toLowerCase()} { color: red }</style>`)
    }
    write('components/Shelf.stx', `<script server>
export const parts = $props.parts || []
</script>
<section>@if(parts.includes(1))<First />@endif @if(parts.includes(2))<Second />@endif @if(parts.includes(3))<Third />@endif</section>`)
    const file = write('shelf.stx', page('<Shelf :parts="parts" /><p :text="count()"></p>\n<script client>\nconst count = state(0)\n</script>', 'export const parts = $props.parts\ndefineClientPayload({})'))
    const requests = [{ parts: [2] }, { parts: [1, 2, 3] }, { parts: [] }, { parts: [3] }]
    const warned = spyOn(console, 'warn').mockImplementation(() => {})
    for (const props of requests) {
      const planned = await render(file, props, true, { debug: true })
      const full = await render(file, props, false)
      const stylesOf = (html: string): string[] => [...html.matchAll(/<style data-stx-scoped[^>]*>\s*([\s\S]*?)<\/style>/g)].map(([, css]) => /\.(first|second|third)/.exec(css!)?.[1] ?? '').filter(Boolean)
      const wanted = stylesOf(full)
      expect(wanted).toHaveLength(props.parts.length)
      // The first request's own styles stay on the page. The rest are the full render's, in its order.
      expect(stylesOf(planned)).toEqual(['first', 'second', 'third'].filter(name => name === 'second' || wanted.includes(name)))
      const factories = [...full.matchAll(/__stxComponentFactories[^"]*"([0-9a-f]{16})"/g)].map(([, id]) => id!)
      expect(factories).toHaveLength(props.parts.length)
      const linked = [...planned.matchAll(/\/_stx\/modules\.([0-9a-f]+)\.js/g)].map(([, hash]) => fs.readFileSync(path.join(state, 'module-bundles', `${hash}.js`), 'utf8')).join('')
      for (const id of factories) expect(linked).toContain(`factories["${id}"]`)
    }
    const fullRenders = warned.mock.calls.filter(([message]) => /plan:/.test(String(message)))
    warned.mockRestore()
    expect(fullRenders).toEqual([])
  })

  it('keeps the stylesheet complete for classes that come with a request', async () => {
    const file = write('styles.stx', page('<p class="{{ tone }}" id="p">x</p>@if(big)<p class="text-4xl">big</p>@endif', 'export const tone = $props.tone\nexport const big = $props.big'))
    const stylesheet = (html: string): string => fs.readFileSync(path.join(state, 'css-assets', `${/css\.([0-9a-f]+)\.css/.exec(html)![1]}.css`), 'utf8')
    const first = await render(file, { tone: 'text-red-500', big: false }, true)
    expect(stylesheet(first)).toContain('.text-red-500')
    // A branch this request does not show is still styled.
    expect(stylesheet(first)).toContain('.text-4xl')
    const second = await render(file, { tone: 'text-emerald-600', big: true }, true)
    expect(stylesheet(second)).toContain('.text-emerald-600')
    expect(stylesheet(second)).toContain('.text-red-500')
    const third = await render(file, { tone: 'thread-12', big: true }, true)
    expect(/css\.[0-9a-f]+/.exec(third)![0]).toBe(/css\.[0-9a-f]+/.exec(second)![0])
  })

  it('knows which of many new classes have a style', async () => {
    const file = write('many-styles.stx', page('<p class="p-1 {{ names }}">x</p>', 'export const names = $props.names'))
    const stylesheet = (html: string): string => fs.readFileSync(path.join(state, 'css-assets', `${/css\.([0-9a-f]+)\.css/.exec(html)![1]}.css`), 'utf8')
    const link = (html: string): string => /css\.[0-9a-f]+/.exec(html)![0]
    const first = await render(file, { names: 'text-xs' }, true)
    // `w-1` and `text-x` only start as a class with a rule does.
    const unstyled = await render(file, { names: 'thread-7 text-x my_row 7up' }, true)
    expect(link(unstyled)).toBe(link(first))
    const styled = stylesheet(await render(file, { names: 'thread-8 w-1/2 w-1.5 -mt-2 !mt-3 bg-[#f7f5f1]/92 hover:underline 2xl:grid' }, true))
    for (const selector of ['.w-1\\/2', '.w-1\\.5', '.-mt-2', '.\\!mt-3', '.bg-\\[\\#f7f5f1\\]\\/92', '.hover\\:underline', '.\\32 xl\\:grid']) expect(styled).toContain(selector)
    expect(styled).not.toContain('thread-8')
  })

  it('remembers after a restart which classes have a style', async () => {
    const file = write('known-styles.stx', page('<p class="p-1 {{ names }}">x</p>', 'export const names = $props.names'))
    const first = await render(file, { names: 'thread-70 block i-nowhere-none' }, true)
    const generated = spyOn(tsCss, 'generateCss')
    try {
      const restart = (): void => {
        clearRenderMemos()
        savePersistedMemos()
        dropPersistedMemos()
      }
      restart()
      expect(await render(file, { names: 'thread-70 block' }, true)).toBe(first.replace(' i-nowhere-none', ''))
      expect(generated).not.toHaveBeenCalled()
      // Its set may have been installed since.
      restart()
      await render(file, { names: 'i-nowhere-none' }, true)
      expect(generated).toHaveBeenCalled()
    }
    finally { generated.mockRestore() }
  })

  it('compiles a page again for another CSS engine', async () => {
    const file = write('engine.stx', page('<p class="p-2">engine {{ n }}</p>', 'export const n = $props.n'))
    await render(file, { n: 1 }, true)
    const folder = path.join(state, 'page-plans')
    for (const name of fs.readdirSync(folder)) {
      const plan = path.join(folder, name)
      fs.writeFileSync(plan, fs.readFileSync(plan, 'utf8').replace('>engine ', '>from disk '))
    }
    clearRenderMemos()
    expect(await render(file, { n: 2 }, true)).toContain('from disk 2')
    const upgraded = spyOn(tsCss, 'getCssEngineStamp').mockReturnValue('@stacksjs/ts-css@99.0.0#0')
    try {
      clearRenderMemos()
      expect(await render(file, { n: 3 }, true)).toContain('engine 3')
    }
    finally { upgraded.mockRestore() }
  })

  it('makes a plan again for another state directory', async () => {
    const file = write('moved-state.stx', page('<p class="text-red-500">{{ name }}</p>', 'export const name = $props.name'))
    const other = path.join(dir, 'other-state')
    for (const stateDir of [state, other, state]) {
      const html = await render(file, { name: 'x' }, true, { stateDir })
      expect(fs.existsSync(path.join(stateDir, 'css-assets', `${/css\.([0-9a-f]+)\.css/.exec(html)![1]}.css`))).toBe(true)
    }
    expect(fs.readdirSync(path.join(other, 'page-plans'))).toHaveLength(1)
  })

  it('keeps the plans used last on disk, and no more than it needs', async () => {
    const plansDir = path.join(state, 'page-plans')
    fs.mkdirSync(plansDir, { recursive: true })
    const old = Array.from({ length: 200 }, (_, i) => path.join(plansDir, `old${i}.json`))
    old.forEach((name, i) => {
      fs.writeFileSync(name, '{}')
      fs.utimesSync(name, new Date(1000 + i * 1000), new Date(1000 + i * 1000))
    })
    const before = new Set(fs.readdirSync(plansDir))
    await render(write('swept.stx', page('<p>{{ n }}</p>', 'export const n = $props.n')), { n: 1 }, true)
    const after = fs.readdirSync(plansDir)
    expect(after).toHaveLength(128)
    expect(after.filter(name => !before.has(name))).toHaveLength(1)
    expect(fs.existsSync(old[0]!)).toBe(false)
    expect(fs.existsSync(old[199]!)).toBe(true)
    for (const name of old) fs.rmSync(name, { force: true })
  })

  it('evaluates blocks and lists that have functions in them', async () => {
    const file = write('arrows.stx', page(`@if(items.some(item => item.done))<b>some done</b>@endif
@if(items.every((item, at) => at < 2 || item.done))<b>the rest too</b>@else<b>not all</b>@endif
@foreach(items.filter(item => !item.done) as left)<p>{{ left.name }}</p>@endforeach`, 'export const items = $props.items'))
    const item = (name: string, done: boolean): Record<string, unknown> => ({ name, done })
    await expectSame(file, [{ items: [item('a', true), item('b', false)] }, { items: [] }, { items: [item('a', false), item('b', false), item('c', false)] }])
  })

  it('copies an object once for all the conditions that read it', async () => {
    const file = write('copies.stx', `<main>${Array.from({ length: 12 }, (_, n) => `@if(thread.count > ${n} && thread.open)<p>${n}</p>@endif`).join('')}</main>`)
    const thread = (reads: { count: number }): Record<string, unknown> => ({ count: 7, get open() { reads.count++; return true } })
    await expectSame(file, [{ thread: thread({ count: 0 }) }])
    const reads = { count: 0 }
    expect(await render(file, { thread: thread(reads) }, true)).toContain('<p>6</p>')
    expect(reads.count).toBeLessThan(4)
  })

  it('does not show one condition what another did to its values', async () => {
    const reversed = `@if(order.items.reverse()[0] === 3)<p>reversed</p>@endif`
    const file = write('changes.stx', `<main>${reversed}${reversed}@if(order.items.pop() === 3)<p>last</p>@endif@if(order.items.length === 3 && order.items[0] === 1)<p>whole</p>@endif</main>`)
    const [page] = await expectSame(file, [{ order: { items: [1, 2, 3] } }])
    expect(page).toContain('<p>reversed</p><p>reversed</p><p>last</p><p>whole</p>')
  })

  it('fills in a partial that has a client script', async () => {
    write('partials/bell.stx', `<script client>
const ringing = state(false)
const places = useLocalStorage('places', source)
</script>
<div class="bell" data-room="{{ room }}">
  @if(loud)<b>{{ room }} is loud</b>@endif
  <button @click="ringing.set(!ringing())" :text="ringing() ? 'Stop' : 'Ring'"></button><i>{{ places() }}</i>
</div>`)
    const file = write('bell-page.stx', page(`@if(open)@include('bell')@endif
<p :text="count()"></p><p>{{ room }}</p>
<script client>
const count = state(first)
</script>`, 'export const room = $props.room\nexport const loud = $props.loud\nexport const open = $props.open !== false\ndefineClientPayload({ source: $props.source, first: 1 })'))
    await expectSame(file, [
      { room: 'Hall', loud: false, source: ['a'] },
      { room: 'Attic <3', loud: true, source: ['b', 'c'] },
      { room: 'Hall', loud: true, source: [] },
    ])
  })

  it('has only the scripts and head tags whose conditions hold', async () => {
    write('partials/chime.stx', `<script client>
const chimes = state(0)
</script>
<button @click="chimes.set(chimes() + 1)" :text="chimes()"></button>`)
    const body = `@if(preload)
  <link rel="modulepreload" href="{{ preload }}">
@endif
<main><p :text="total()">{{ kind }}</p>
@if(items.length > 1)<b>many</b>@else<b>few</b>@endif
@if(chime)@include('chime')@endif</main>
@if(kind === 'poll')
<script client>
const total = state(1)
useInterval(() => total.set(total() + 1), 3000)
</script>
@elseif(items.some(item => item.open))
<script client>
const total = state(first)
</script>
@else
<script client>
const total = state(3)
</script>
@endif`
    const file = write('scripts.stx', `<script server>
export const kind = $props.kind
export const items = $props.items
export const chime = $props.chime
export const preload = $props.preload
defineClientPayload({ first: 2 })
</script>
${body}`)
    const requests = [
      { kind: 'poll', items: [], chime: false, preload: '' },
      { kind: 'list', items: [{ open: false }, { open: true }], chime: true, preload: '/_stx/codec.1.js' },
      { kind: 'list', items: [{ open: true }], chime: false, preload: '/_stx/codec.2.js' },
      { kind: 'none', items: [{ open: false }], chime: true, preload: '' },
    ]
    await expectSame(file, requests, [], {}, requests.length)
    const polls = await Promise.all(requests.map(async props => (await render(file, props, true)).includes('useInterval(() =>')))
    expect(polls).toEqual([true, false, false, false])
  })

  it('notices a partial that gets a script after a restart', async () => {
    write('partials/plain.stx', '<p>plain</p>')
    const file = write('gets-script.stx', page('@if(n > 1)@include(\'plain\')@endif\n@if(n > 0)<style>.own{color:red}</style>@endif', 'export const n = $props.n'))
    await expectSame(file, [{ n: 1 }, { n: 2 }])
    write('partials/plain.stx', '<p>plain</p>\n<script>document.title = \'from the partial\'</script>')
    clearRenderMemos()
    const [without, scripted] = await expectSame(file, [{ n: 1 }, { n: 2 }], [], {}, 2)
    const linked = (html: string): number => html.match(/\/_stx\/modules\./g)?.length ?? 0
    expect(linked(scripted!)).toBeGreaterThan(linked(without!))
  })

  it('does not plan a script that a list repeats', async () => {
    const file = write('listed.stx', page(`@foreach(items as item)<p>{{ item }}</p>@if(item > 1)<script client>
const seen = state(1)
</script>@endif@endforeach`, 'export const items = $props.items\ndefineClientPayload({})'))
    const requests = [{ items: [1, 2] }]
    await expectSame(file, requests, requests, {}, 0)
  })

  it('notices an edited partial, and an edited page', async () => {
    write('partials/edited.stx', '<p>before {{ n }}</p>')
    const file = write('edited.stx', page('@include(\'edited\')', 'export const n = $props.n'))
    expect(await render(file, { n: 1 }, true)).toContain('before 1')
    const partial = write('partials/edited.stx', '<p>after {{ n }}</p>')
    fs.utimesSync(partial, new Date(), new Date(Date.now() + 5000))
    expect(await render(file, { n: 2 }, true)).toContain('after 2')
    write('edited.stx', page('@include(\'edited\')<hr id="new">', 'export const n = $props.n'))
    expect(await render(file, { n: 3 }, true)).toContain('id="new"')
  })

  it('reads its plan back after a restart, and not one of another version of a file', async () => {
    write('partials/kept.stx', '<p>kept {{ n }}</p>')
    const file = write('kept.stx', page('@include(\'kept\')', 'export const n = $props.n'))
    const first = await render(file, { n: 1 }, true)
    const folder = path.join(state, 'page-plans')
    const newest = fs.readdirSync(folder).map(name => path.join(folder, name)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]!
    fs.writeFileSync(newest, fs.readFileSync(newest, 'utf8').replace('<p>kept ', '<p>from disk '))
    clearRenderMemos()
    expect(await render(file, { n: 2 }, true)).toContain('from disk 2')
    write('partials/kept.stx', '<p>newer {{ n }}</p>')
    clearRenderMemos()
    expect(await render(file, { n: 1 }, true)).toBe(first.replace('kept', 'newer'))
  })

  it('uses plans an app was shipped with, wherever it keeps its state', async () => {
    const file = write('shipped.stx', page('<p class="p-2">shipped {{ n }}</p>', 'export const n = $props.n'))
    await render(file, { n: 1 }, true)
    const elsewhere = path.join(dir, 'other-state')
    fs.cpSync(state, elsewhere, { recursive: true })
    for (const name of fs.readdirSync(path.join(elsewhere, 'page-plans'))) {
      const plan = path.join(elsewhere, 'page-plans', name)
      fs.writeFileSync(plan, fs.readFileSync(plan, 'utf8').replace('>shipped ', '>from the app '))
    }
    clearRenderMemos()
    expect(await render(file, { n: 2 }, true, { stateDir: elsewhere })).toContain('from the app 2')
  })

  it('answers requests that arrive together', async () => {
    const file = write('together.stx', page('<p class="{{ tone }}">{{ n }}</p>', 'export const n = $props.n\nexport const tone = $props.tone'))
    const pages = await Promise.all([1, 2, 3, 4].map(n => render(file, { n, tone: `mt-${n * 4}` }, true)))
    pages.forEach((html, i) => expect(html).toContain(`<p class="mt-${(i + 1) * 4}">${i + 1}</p>`))
  })

  describe('renders in full', () => {
    const cases: Array<[why: string, body: string, script?: string]> = [
      ['a directive that reads more than the page is given', '@csrf<p>{{ n }}</p>'],
      ['a loop the plan does not know', '@forelse(list as x)<p>{{ x }}</p>@empty<p>none</p>@endforelse'],
      ['escaped braces', '<p>@{{ n }} {{ n }}</p>'],
      ['server values written into a script', '<p>{{ n }}</p><script client>const x = {{ n }}</script>'],
      ['a component in a loop', '@foreach(list as x)<Chip :label="x" />@endforeach'],
      ['blocks that overlap a tag', '<p @if(n > 1)class="a">@endif x</p>'],
    ]
    for (const [why, body, script = ''] of cases) {
      it(why, async () => {
        write('components/Chip.stx', '<i>{{ label }}</i>')
        const file = write(`full-${Bun.hash(why).toString(36)}.stx`, page(body, `export const n = $props.n\nexport const list = $props.list\n${script}`))
        const before = plansWritten()
        const props = { n: 2, list: ['a', 'b'] }
        expect(visible(await render(file, props, true))).toBe(visible(await render(file, props, false)))
        expect(plansWritten()).toBe(before)
      })
    }

    it('one request whose raw value the pipeline would process', async () => {
      const file = write('raw.stx', page('<div>{!! html !!}</div>', 'export const html = $props.html'))
      const styled = { html: '<style>.raw { color: red }</style><b>y</b>' }
      await expectSame(file, [{ html: '<b class="p-2">x</b> ref=main' }, styled], [styled])
    })
  })
})
