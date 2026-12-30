/**
 * A keyed loop's rows reach the native host with their `:key`.
 *
 * Craft's FlatList identifies a row by `node.key`, then `props.key`, then
 * `testID`, then the protocol id. The shared loop worked out each row's key
 * to reconcile it, but never handed it to the host, so every `:for` row was
 * created with no key and the list knew its rows only as `n163`, `n164`, ...
 * (hq.training's workouts list, a `:for`/`:key` row directly inside `<List>`).
 */
import { afterEach, expect, it } from 'bun:test'
import { join } from 'node:path'
import { compileNativeScreen, mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'
import { firstRender, renderedNodes } from '../../test-utils/first-render'

const ui = join(import.meta.dir, '../../../components/src/ui')

afterEach(() => unmountAllNativeScreens())

type Created = { op: string, id?: string, node?: { key?: string, props?: Record<string, unknown> } }
type Phone = ReturnType<typeof mountNativeScreen>
/**
 * Every key a node was created with on the host: the rows of the first
 * render (stacksjs/stx#2384) and every row a later mutation created.
 */
const createdKeys = (phone: Phone) => [
  ...renderedNodes(firstRender(phone.messages)).filter(node => node.key !== undefined).map(node => node.key),
  ...(phone.operations() as Created[])
    .filter(operation => operation.op === 'createNode' && operation.node?.key !== undefined)
    .map(operation => operation.node!.key),
]

it.each(['ios', 'android'] as const)('creates each :for row with its key on %s, including rows added later', async (platform) => {
  const { code } = await compileNativeScreen(`<script client>
const people = state([{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }])
function profileKey(person) { return 'person:' + person.id }
globalThis.keyProbe = { people }
</script><section data-native="FlatList"><button :for="person in people" :key="profileKey(person)" :testID="person.id" :text="person.name"></button></section>`, { name: 'KeyedRows', minify: true })
  const phone = mountNativeScreen(code, 'KeyedRows', { platform })
  await phone.settle()
  expect(phone.byTestID('a')!.key).toBe('person:a')
  expect(phone.byTestID('b')!.key).toBe('person:b')
  const originalIds = ['a', 'b'].map(id => phone.byTestID(id)!.id)

  phone.context.keyProbe.people.set([{ id: 'c', name: 'New' }, { id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }])
  await phone.settle()
  expect(phone.byTestID('c')!.key).toBe('person:c')
  phone.context.keyProbe.people.set([{ id: 'b', name: 'Updated' }, { id: 'c', name: 'New' }, { id: 'a', name: 'Last' }])
  await phone.settle()
  expect(['a', 'b'].map(id => phone.byTestID(id)!.id)).toEqual(originalIds)
  expect(['a', 'b', 'c'].map(id => phone.byTestID(id)!.key)).toEqual(['person:a', 'person:b', 'person:c'])
  // A reused row keeps the node, and so the key, it was created with.
  expect(createdKeys(phone).sort()).toEqual(['person:a', 'person:b', 'person:c'])
  expect(phone.mutationErrors).toEqual([])
})

it('creates the rows of a <List> with their keys, beside its keyed header', async () => {
  const { code } = await compileNativeScreen(`@import('List', '${ui}/list/List.stx')
<script client>
const entries = state([{ key: 'w-1', title: 'Tempo' }, { key: 'w-2', title: 'Long run' }])
</script>
<List className="flex-1" testID="workouts">
  <div key="head" listRole="header"><p>This week</p></div>
  <div :for="entry in entries" :key="entry.key"><p :text="entry.title"></p></div>
</List>`, { name: 'Workouts' })
  const phone = mountNativeScreen(code, 'Workouts', { platform: 'ios' })
  await phone.settle()
  const list = phone.byTestID('workouts')!
  expect(list.type).toBe('FlatList')
  const rowKeys = list.children
    .filter(child => typeof child !== 'string')
    .map(child => phone.nodes.get((child as { id: string }).id)!)
    .map(node => node.key ?? node.props.key)
  expect(rowKeys).toEqual(['head', 'w-1', 'w-2'])
  expect(phone.texts()).toEqual(expect.arrayContaining(['Tempo', 'Long run']))
})

it('gives a repeated key to its first row only', async () => {
  const { code } = await compileNativeScreen(`<script client>
const rows = state([{ id: 'x', n: 1 }, { id: 'x', n: 2 }])
globalThis.duplicateProbe = { rows }
</script><section data-native="FlatList"><p :for="row in rows" :key="row.id" :testID="'row-' + row.n" :text="row.n"></p></section>`, { name: 'Repeated', minify: true })
  const phone = mountNativeScreen(code, 'Repeated', { platform: 'ios', globals: { console: { ...console, warn: () => {} } } })
  await phone.settle()
  expect(phone.byTestID('row-1')!.key).toBe('x')
  expect(phone.byTestID('row-2')!.key).toBeUndefined()
  const firstId = phone.byTestID('row-1')!.id
  phone.context.duplicateProbe.rows.set([{ id: 'x', n: 3 }])
  await phone.settle()
  expect(phone.byTestID('row-3')!.id).toBe(firstId)
  expect(phone.byTestID('row-3')!.key).toBe('x')
  phone.context.duplicateProbe.rows.set([{ id: 'x', n: 4 }, { id: 'x', n: 5 }])
  await phone.settle()
  expect(phone.byTestID('row-4')!.key).toBe('x')
  expect(phone.byTestID('row-5')!.key).toBeUndefined()
  expect(createdKeys(phone)).toEqual(['x'])
  expect(phone.mutationErrors).toEqual([])
})

it('gives a generic single-root template row its numeric key', async () => {
  // The nested loop requires generic cloning rather than a native row plan.
  const { code } = await compileNativeScreen(`<script client>
const rows = state([{ id: 0, labels: ['first'] }, { id: 42, labels: ['second'] }])
</script><section data-native="FlatList"><template :for="row in rows" :key="row.id">
<div :testID="'row-' + row.id"><p :for="label in row.labels" :text="label"></p></div>
</template></section>`, { name: 'GenericKeys', minify: true })
  const phone = mountNativeScreen(code, 'GenericKeys')
  await phone.settle()
  expect(phone.byTestID('row-0')!.key).toBe('0')
  expect(phone.byTestID('row-42')!.key).toBe('42')
  expect(createdKeys(phone).sort()).toEqual(['0', '42'])
  expect(phone.texts()).toEqual(expect.arrayContaining(['first', 'second']))
  expect(phone.mutationErrors).toEqual([])
})

it('keeps node identities for unkeyed rows and multi-root template rows', async () => {
  const { code } = await compileNativeScreen(`<script client>
const rows = state([{ id: 'a' }, { id: 'b' }])
</script><section data-native="FlatList">
<p :for="row in rows" :testID="'unkeyed-' + row.id" :text="row.id"></p>
<template :for="row in rows" :key="row.id"><p :testID="'first-' + row.id">First</p><p :testID="'second-' + row.id">Second</p></template>
</section>`, { name: 'FragmentKeys' })
  const phone = mountNativeScreen(code, 'FragmentKeys')
  await phone.settle()
  const nodes = ['unkeyed-a', 'unkeyed-b', 'first-a', 'second-a', 'first-b', 'second-b'].map(id => phone.byTestID(id)!)
  expect(nodes.every(node => node && node.key === undefined)).toBe(true)
  expect(new Set(nodes.map(node => node.id)).size).toBe(6)
  expect(createdKeys(phone)).toEqual([])
  expect(phone.mutationErrors).toEqual([])
})
