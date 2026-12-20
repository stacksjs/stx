import { expect, it } from 'bun:test'
import { compileNativeScreen, mountNativeScreen, type NativeNode, type NativeOperation } from '../../src/native/testing'
import { validateTestMutations } from '../../src/native/testing-mutations'

it('rejects cross-parent placement atomically instead of simulating unsupported portals', async () => {
  const { code } = await compileNativeScreen('<div testID="root"><div testID="owner"><button testID="child">Keep</button></div></div>')
  for (const op of ['insertChild', 'moveChild']) {
    const phone = mountNativeScreen(code, 'Screen')
    try {
      await phone.settle()
      const root = phone.byTestID('root')!
      const owner = phone.byTestID('owner')!
      const child = phone.byTestID('child')!
      const before = JSON.stringify([...phone.nodes])
      phone.context.__stxNativeBridge.postMessage(JSON.stringify({ type: 'MUTATE', payload: { batchId: 'invalid-probe', operations: [
        { op: 'updateNode', id: child.id, patch: { props: { testID: 'should-not-apply' } } },
        { op, parentId: root.id, childId: child.id, index: 1 },
      ] } }))
      const error = op === 'insertChild' ? 'NODE_ATTACHED' : 'NOT_A_CHILD'
      await expect(phone.settle()).rejects.toThrow(error)
      expect(phone.mutationErrors).toMatchObject([{ code: error, operationIndex: 1 }])
      expect(JSON.stringify([...phone.nodes])).toBe(before)
      expect(owner.children).toContain(child)
    }
    finally { phone.unmount() }
  }
}, 30_000)

it('validates the entire evolving topology without mutating the input tree', () => {
  const node = (id: string, type = 'View'): NativeNode => ({ id, type, props: {}, style: {}, events: {}, children: [] })
  const root = node('root')
  const a = node('a')
  const b = node('b')
  root.children = [a, b]
  const nodes = new Map([root, a, b].map(value => [value.id, value]))
  const check = (...ops: unknown[]) => validateTestMutations(nodes, ops as NativeOperation[])
  expect(check({ op: 'moveChild', parentId: 'root', childId: 'a', index: 1 })).toBeNull()
  expect(check({ op: 'moveChild', parentId: 'root', childId: 'a', index: 2 })?.code).toBe('INVALID_INDEX')
  expect(check({ op: 'insertChild', parentId: 'a', childId: 'root', index: 0 })?.code).toBe('CYCLE')
  expect(check({ op: 'removeNode', id: 'root' }, { op: 'updateNode', id: 'a', patch: {} })?.code).toBe('UNKNOWN_NODE')
  expect(check(
    { op: 'createNode', id: 'text', node: node('text', 'Text') },
    { op: 'createNode', id: 'new', node: node('new') },
    { op: 'insertChild', parentId: 'text', childId: 'new', index: 0 },
  )?.code).toBe('INVALID_PARENT')
  expect(check(
    { op: 'createNode', id: 'new', node: node('new') },
    { op: 'insertChild', parentId: 'root', childId: 'new', index: 2 },
    { op: 'moveChild', parentId: 'root', childId: 'new', index: 0 },
  )).toBeNull()
  expect(root.children).toEqual([a, b])
  expect(nodes.has('new')).toBe(false)
})

it('lets a shape hold its animation, as Craft does', () => {
  const node = (id: string, type: string): NativeNode => ({ id, type, props: {}, style: {}, events: {}, children: [] })
  const svg = node('svg', 'Svg')
  const path = node('path', 'Path')
  const text = node('text', 'Text')
  svg.children = [path]
  const nodes = new Map([svg, path, text].map(value => [value.id, value]))
  const animate = { op: 'createNode', id: 'move', node: { type: 'Animate', props: {}, style: {}, events: {}, children: [] } }
  expect(validateTestMutations(nodes, [animate, { op: 'insertChild', parentId: 'path', childId: 'move', index: 0 }] as NativeOperation[])).toBeNull()
  expect(validateTestMutations(nodes, [animate, { op: 'insertChild', parentId: 'text', childId: 'move', index: 0 }] as NativeOperation[])?.code).toBe('INVALID_PARENT')
})

it('accepts a detail pane added to an existing native split', async () => {
  const { code } = await compileNativeScreen(`<script client>
const open = state(false)
</script>
<SplitView testID="split">
  <View><Button testID="open" title="Open" @click="open.set(true)" /></View>
  <View :if="open()" testID="detail" minSize="300" />
</SplitView>`)
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  try {
    await screen.settle()
    screen.press(screen.byTestID('open')!)
    await screen.settle()
    expect(screen.byTestID('split')!.children).toContain(screen.byTestID('detail')!)
  }
  finally { screen.unmount() }
})
