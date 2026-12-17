/**
 * A client loop's rows have a type, and an `:if` on an element narrows.
 *
 * `:for="key in keys()"` is how every client list is written: a loop over a
 * signal read. The checker typed a loop variable only when the iterable was a
 * bare identifier, so these rows were `any`: `{{ key.nmae }}` passed, and
 * indexing a typed record with `key.type` was the one thing that failed, as
 * "expression of type 'any' can't be used to index".
 *
 * Typing the rows makes a guarded read visible: `<p :if="key.owner">` around
 * `{{ key.owner.name }}` is correct markup, and only the `@if` directive
 * narrowed. The attribute form narrows the same way now, on the element that
 * carries it and everything inside.
 */

import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'bun:test'
import { attributeGuardsAt, collectAttributeGuards, collectTemplateBindings } from '../../src/stx-virtual-ts'
import { createTempDir } from '../../src/temp-dir'
import { typecheckStxFiles } from '../../src/typecheck'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'

allowForATypeScriptProgram()

const dir = createTempDir('stx-loop-rows-')

const HEAD = `<script client>
type Kind = 'admin' | 'search'
interface Key { id: number, name: string, type: Kind, owner: { name: string } | null }
const LABELS: Record<Kind, string> = { admin: 'Admin', search: 'Search-only' }
const keys = state<Key[]>([])
const shown = () => keys().filter(key => key.id > 0)
function open(id: number): void { void id }
</script>
`

async function check(name: string, body: string): Promise<Awaited<ReturnType<typeof typecheckStxFiles>>> {
  const file = join(dir, name)
  await Bun.write(file, `${HEAD}\n${body}\n`)
  return typecheckStxFiles([file])
}

afterAll(async () => {
  await Bun.$`rm -rf ${dir}`.quiet().catch(() => {})
})

describe('collectTemplateBindings', () => {
  it('records a zero-argument call as the iterable, and nothing more complex', () => {
    const bindings = collectTemplateBindings('<i :for="key in keys()"></i><i :for="row in rows"></i><i :for="hit in find(query())"></i><i :for="tag in row.tags"></i>')
    const iterable = (name: string): string | undefined => bindings.find(binding => binding.name === name)?.iterable
    expect(iterable('key')).toBe('keys()')
    expect(iterable('row')).toBe('rows')
    expect(iterable('hit')).toBeUndefined()
    expect(iterable('tag')).toBeUndefined()
  })
})

describe('collectAttributeGuards', () => {
  it('guards the element and its contents, but not the condition itself or a sibling', () => {
    const source = '<div><p :if="row.owner" :title="row.owner.name">{{ row.owner.name }}<br><b>x</b></p><i>{{ after }}</i></div>'
    const scopes = collectAttributeGuards(source)
    expect(scopes).toHaveLength(1)
    expect(attributeGuardsAt(scopes, source.indexOf('row.owner"'))).toEqual([])
    expect(attributeGuardsAt(scopes, source.indexOf('row.owner.name"'))).toEqual(['row.owner'])
    expect(attributeGuardsAt(scopes, source.indexOf('{{ row.owner.name') + 3)).toEqual(['row.owner'])
    expect(attributeGuardsAt(scopes, source.indexOf('x</b>'))).toEqual(['row.owner'])
    expect(attributeGuardsAt(scopes, source.indexOf('after'))).toEqual([])
  })

  it('nests, outermost first, and survives same-name children', () => {
    const source = '<div :if="a"><div><div :if="b">{{ inner }}</div>{{ middle }}</div>{{ outer }}</div>{{ none }}'
    const scopes = collectAttributeGuards(source)
    expect(attributeGuardsAt(scopes, source.indexOf('inner'))).toEqual(['a', 'b'])
    expect(attributeGuardsAt(scopes, source.indexOf('middle'))).toEqual(['a'])
    expect(attributeGuardsAt(scopes, source.indexOf('outer'))).toEqual(['a'])
    expect(attributeGuardsAt(scopes, source.indexOf('none'))).toEqual([])
  })
})

describe('rows of a loop over a signal read', () => {
  it('accepts correct reads, including a typed index', async () => {
    const result = await check('ok.stx', '<ul><li :for="key in keys()" :data-id="key.id">{{ key.name }} {{ LABELS[key.type] }}</li></ul>')
    expect(result.diagnostics.map(d => d.message)).toEqual([])
  })

  it('reports a field the row does not have', async () => {
    const result = await check('typo.stx', '<ul><li :for="key in keys()">{{ key.nmae }}</li></ul>')
    expect(result.diagnostics).toHaveLength(1)
    expect(result.diagnostics[0]!.message).toContain('nmae')
  })

  it('types rows of a derived list the same way', async () => {
    const result = await check('derived.stx', '<ul><li :for="key in shown()" @click="open(key.name)">{{ key.id }}</li></ul>')
    expect(result.diagnostics).toHaveLength(1)
    expect(result.diagnostics[0]!.message).toContain('string')
  })

  it('leaves the rows of a list with no row type unchecked', async () => {
    const file = join(dir, 'untyped.stx')
    await Bun.write(file, '<script client>\nconst passkeys = state([])\n</script>\n<ul><li :for="key in passkeys()" :data-id="key.id">{{ key.name }}</li></ul>\n')
    const result = await typecheckStxFiles([file])
    expect(result.diagnostics.map(d => d.message)).toEqual([])
  })

  it('narrows by an :if on the element, for its own bindings and its contents', async () => {
    const result = await check('guard.stx', '<ul><li :for="key in keys()"><p :if="key.owner" :title="key.owner.name">{{ key.owner.name }}</p></li></ul>')
    expect(result.diagnostics.map(d => d.message)).toEqual([])
  })

  it('still reports the same read with no guard', async () => {
    const result = await check('unguarded.stx', '<ul><li :for="key in keys()"><p>{{ key.owner.name }}</p></li></ul>')
    expect(result.diagnostics).toHaveLength(1)
    expect(result.diagnostics[0]!.message).toMatch(/possibly 'null'/)
  })
})
