/**
 * A server loop's variables reach the browser expressions that read them.
 *
 * A `:for` (or `@foreach`) over server data is unrolled on the server, and
 * what only the browser can evaluate is left in each row. Those expressions
 * named a loop variable the browser never has:
 *
 *   <option :for="role in roles" :selected="picked() === role">{{ label(role) }}</option>
 *
 * shipped `picked() === role` once per role. The runtime logged an attribute
 * error per row and the binding did nothing. Each row now carries its value.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderTemplate } from '../../src/index'
import { bindLoopValuesForClient, clientLiteral, inlineLoopValues, resetLoopClientValueWarnings, settleElementAttributes } from '../../src/loop-client-values'

const bound = (values: Record<string, unknown>): Map<string, unknown> => new Map(Object.entries(values))

describe('clientLiteral', () => {
  it('writes primitives as themselves', () => {
    expect(clientLiteral(3)).toBe('3')
    expect(clientLiteral(-2)).toBe('(-2)')
    expect(clientLiteral(true)).toBe('true')
    expect(clientLiteral(null)).toBe('null')
    expect(clientLiteral(undefined)).toBe('undefined')
    expect(clientLiteral('admin')).toBe('\'admin\'')
  })

  it('escapes whatever could end an attribute, a tag or an interpolation', () => {
    const literal = clientLiteral('a"b\'c<d>&{{e}}`\\\n')!
    expect(literal).not.toMatch(/["<>&{}`\n]/)
    expect(literal.slice(1, -1)).not.toContain('\'')
    // eslint-disable-next-line no-eval
    expect(eval(literal)).toBe('a"b\'c<d>&{{e}}`\\\n')
  })

  it('writes plain objects and arrays as parsed JSON, and round-trips them', () => {
    const value = { id: 7, tags: ['a', 'b "c"'], nested: { ok: true, none: null } }
    const literal = clientLiteral(value)!
    expect(literal.startsWith('JSON.parse(\'')).toBe(true)
    expect(literal).not.toMatch(/["<>&{}]/)
    // eslint-disable-next-line no-eval
    expect(eval(literal)).toEqual(value)
  })

  it('has no literal for what is not plain data', () => {
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(clientLiteral(() => 1)).toBeNull()
    expect(clientLiteral(new Date(0))).toBeNull()
    expect(clientLiteral(new Map())).toBeNull()
    expect(clientLiteral(cycle)).toBeNull()
    expect(clientLiteral(Number.NaN)).toBeNull()
    expect(clientLiteral({ run() {} })).toBeNull()
  })
})

describe('inlineLoopValues', () => {
  it('replaces a read of the name and nothing else', () => {
    const values = bound({ role: 'admin' })
    expect(inlineLoopValues('picked() === role', values)).toBe('picked() === \'admin\'')
    expect(inlineLoopValues('toggle(role, $event)', values)).toBe('toggle(\'admin\', $event)')
    expect(inlineLoopValues('user.role === \'role\'', values)).toBe('user.role === \'role\'')
    expect(inlineLoopValues('roles().includes(role) ? "role" : `${role}-off`', values)).toBe('roles().includes(\'admin\') ? "role" : `${\'admin\'}-off`')
    expect(inlineLoopValues('rolePicker()', values)).toBe('rolePicker()')
    expect(inlineLoopValues('other()', values)).toBe('other()')
  })

  it('knows an object key from a value, and expands a shorthand', () => {
    const values = bound({ role: 'admin' })
    expect(inlineLoopValues('{ role: role }', values)).toBe('{ role: \'admin\' }')
    expect(inlineLoopValues('save({ role, on: flag() })', values)).toBe('save({ role: \'admin\', on: flag() })')
    expect(inlineLoopValues('[other, role, last]', values)).toBe('[other, \'admin\', last]')
    expect(inlineLoopValues('flag() ? role : fallback', values)).toBe('flag() ? \'admin\' : fallback')
    expect(inlineLoopValues('[...role]', values)).toBe('[...\'admin\']')
  })

  it('follows a member path as far as it is data', () => {
    const values = bound({ row: { id: 7, owner: { name: 'Ann' }, tags: ['x'] } })
    expect(inlineLoopValues('open(row.id)', values)).toBe('open(7)')
    expect(inlineLoopValues('greet(row.owner.name)', values)).toBe('greet(\'Ann\')')
    expect(inlineLoopValues('greet(row?.owner?.name)', values)).toBe('greet(\'Ann\')')
    // A method call belongs to the value before it.
    expect(inlineLoopValues('row.owner.name.toUpperCase()', values)).toBe('\'Ann\'.toUpperCase()')
    expect(inlineLoopValues('row.tags.includes(pick())', values)).toMatch(/^JSON\.parse\('[^']*'\)\.includes\(pick\(\)\)$/)
    // A field the row does not have stays a runtime read of the row.
    expect(inlineLoopValues('row.missing', values)).toMatch(/^JSON\.parse\('[^']*'\)\.missing$/)
  })

  it('refuses when the expression rebinds or writes the name', () => {
    const values = bound({ role: 'admin', row: { id: 1 } })
    expect(inlineLoopValues('roles().filter(role => role !== picked())', values)).toBeNull()
    expect(inlineLoopValues('roles().map((role, i) => role + i)', values)).toBeNull()
    expect(inlineLoopValues('role = picked()', values)).toBeNull()
    expect(inlineLoopValues('row.id = 2', values)).toBeNull()
    expect(inlineLoopValues('role += \'x\'', values)).toBeNull()
    // A parameter of another name is no rebinding.
    expect(inlineLoopValues('roles().filter(r => r !== role)', values)).toBe('roles().filter(r => r !== \'admin\')')
  })

  it('refuses a value with no literal form', () => {
    expect(inlineLoopValues('run(job)', bound({ job: () => 1 }))).toBeNull()
  })
})

describe('bindLoopValuesForClient', () => {
  let warn: ReturnType<typeof spyOn>
  beforeEach(() => {
    resetLoopClientValueWarnings()
    warn = spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => warn.mockRestore())

  it('rewrites reactive attributes, handlers and text bindings', () => {
    const html = '<li :class="{ on: picked() === role }" @click="pick(role)" x-show="shown(role)"><b>{{ label(role) }}</b> {!! mark(role) !!} role</li>'
    expect(bindLoopValuesForClient(html, { role: 'admin' })).toBe(
      '<li :class="{ on: picked() === \'admin\' }" @click="pick(\'admin\')" x-show="shown(\'admin\')"><b>{{ label(\'admin\') }}</b> {!! mark(\'admin\') !!} role</li>',
    )
  })

  it('leaves static attributes, scripts and styles alone', () => {
    const html = '<a href="/role" title="role">x</a><script>const role = pick(role)</script><style>.role { color: red }</style>'
    expect(bindLoopValuesForClient(html, { role: 'admin' })).toBe(html)
  })

  it('keeps an entity-encoded attribute valid', () => {
    const html = '<i :title="role === &quot;admin&quot; &amp;&amp; on() ? role : &quot;&quot;"></i>'
    const out = bindLoopValuesForClient(html, { role: 'a"b' })
    expect(out).toBe('<i :title="\'a\\u0022b\' === &quot;admin&quot; &amp;&amp; on() ? \'a\\u0022b\' : &quot;&quot;"></i>')
  })

  it('rewrites the list of a browser loop, and leaves a name that loop binds itself', () => {
    expect(bindLoopValuesForClient('<p :for="tag in tagsOf(row.id)">{{ tag }}</p>', { row: { id: 4 } }))
      .toBe('<p :for="tag in tagsOf(4)">{{ tag }}</p>')
    const shadowed = '<p :for="row in rows()">{{ name(row) }}</p>'
    expect(bindLoopValuesForClient(shadowed, { row: { id: 4 } })).toBe(shadowed)
  })

  it('reports, once, an expression it cannot rewrite, and leaves it as written', () => {
    const html = '<b @click="run(job)">{{ run(job) }}</b>'
    expect(bindLoopValuesForClient(html, { job: () => 1 }, '/app/page.stx')).toBe(html)
    bindLoopValuesForClient(html, { job: () => 1 }, '/app/page.stx')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('/app/page.stx')
    expect(String(warn.mock.calls[0][0])).toContain('run(job)')
    expect(String(warn.mock.calls[0][0])).toContain('job')
  })
})

describe('a rendered page', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stx-loop-values-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  async function render(source: string): Promise<string> {
    const file = join(dir, 'page.stx')
    writeFileSync(file, source)
    return renderTemplate(file, {})
  }

  const scripts = `<script server>
const roles = ['owner', 'admin']
const rows = [{ id: 1, name: 'Ann' }, { id: 2, name: 'Bo' }]
</script>
<script client>
const picked = state('admin')
function label(role: string) { return role.toUpperCase() }
function open(id: number) { picked.set(String(id)) }
</script>
`

  it('gives each row of a :for over server data its own value', async () => {
    const html = await render(`${scripts}<select><option :for="role in roles" :value="role" :selected="picked() === role">{{ label(role) }}</option></select>`)
    expect(html).toContain(':selected="picked() === \'owner\'"')
    expect(html).toContain(':selected="picked() === \'admin\'"')
    expect(html).toContain('{{ label(\'owner\') }}')
    expect(html).not.toMatch(/picked\(\) === role\b/)
  })

  it('does the same for @foreach, an index, and a nested loop', async () => {
    const html = await render(`${scripts}@foreach(rows as i => row)<div @click="open(row.id)" :data-on="picked() === String(i)">@foreach(roles as role)<i :class="{ on: picked() === role + row.name }"></i>@endforeach</div>@endforeach`)
    expect(html).toContain('@click="open(1)"')
    expect(html).toContain('@click="open(2)"')
    expect(html).toContain(':data-on="picked() === String(0)"')
    expect(html).toContain(':class="{ on: picked() === \'owner\' + \'Ann\' }"')
    expect(html).toContain(':class="{ on: picked() === \'admin\' + \'Bo\' }"')
  })

  it('gives a plain element the attribute its binding evaluated to', async () => {
    const html = await render(`${scripts}<select><option :for="role in roles" :value="role" :selected="picked() === role">{{ label(role) }}</option></select><ul><li :for="row in rows" :data-id="row.id" :hidden="row.id === 2" :aria-current="row.id === 1">{{ row.name }}</li></ul>`)
    expect(html).toContain('<option value="owner" :selected="picked() === \'owner\'">')
    expect(html).toContain('<option value="admin" :selected="picked() === \'admin\'">')
    expect(html).toContain('<li data-id="1" aria-current="true">Ann</li>')
    expect(html).toContain('<li data-id="2" hidden aria-current="false">Bo</li>')
    expect(html.slice(html.indexOf('<select'), html.indexOf('</ul>'))).not.toMatch(/__stx_[\w-]+="[A-Za-z0-9+/=]*"/)
  })

  it('still resolves on the server what the server can', async () => {
    const html = await render(`${scripts}<ul><li :for="row in rows" :data-id="row.id">{{ row.name }}</li></ul>`)
    expect(html).not.toContain(':data-id=')
    expect(html).not.toContain('row.id')
    expect(html).toContain('>Ann</li>')
    expect(html.slice(html.indexOf('<ul'), html.indexOf('</ul>'))).not.toContain('JSON.parse')
  })
})

describe('settleElementAttributes', () => {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), 'utf8').toString('base64')

  it('writes text and numbers as values, escaped, and booleans as presence', () => {
    expect(settleElementAttributes(`<input __stx_value="${encode('a "b" <c> & d')}" __stx_max="${encode(3)}" __stx_disabled="${encode(true)}" __stx_required="${encode(false)}" __stx_title="${encode(null)}">`))
      .toBe('<input value="a &quot;b&quot; &lt;c&gt; &amp; d" max="3" disabled>')
  })

  it('leaves a component its props, and an element a value with no attribute form', () => {
    const card = `<Card __stx_title="${encode('Hi')}" />`
    const custom = `<user-card __stx_user="${encode({ id: 1 })}"></user-card>`
    const list = `<div __stx_items="${encode([1, 2])}"></div>`
    expect(settleElementAttributes(card + custom + list)).toBe(card + custom + list)
  })

  it('reads past a quoted > and leaves script text alone', () => {
    const script = `<script>const s = '<p __stx_id="${encode(1)}">'</script>`
    expect(settleElementAttributes(`<p @click="a > b" __stx_id="${encode(7)}">x</p>${script}`)).toBe(`<p @click="a > b" id="7">x</p>${script}`)
  })
})
