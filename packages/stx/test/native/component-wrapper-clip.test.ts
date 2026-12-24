import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import { compileSharedScreenBundle } from '../../src/native/compiler/bundle'
import { mountNativeScreen } from '../../src/native/testing'
import { createTempDir } from '../../src/temp-dir'

// A component's wrapper is `display: contents` on the web: it has no box, so it
// cannot clip. A native host draws it as a view, and craft's macOS views clip
// unless told otherwise, which cut the ring off a selected row.
describe('the view around a component', () => {
  it('does not clip what the component draws outside its own edges', async () => {
    const root = createTempDir('stx-wrapper-clip-')
    await Bun.write(path.join(root, 'stx.config.ts'), 'export default {}')
    await Bun.write(path.join(root, 'components', 'Row.stx'), `<script client>
const label = useReactiveProp('label', '')
</script><Pressable class="ring-1"><Text>{{ label() }}</Text></Pressable>`)
    const file = path.join(root, 'Screen.stx')
    // The empty Views have the same (no) classes as the wrappers, on both sides
    // of them, so they would share a remembered style with one.
    await Bun.write(file, `<script client>
const items = state([{ id: 'a' }, { id: 'b' }])
window.probe = { items }
</script><View testID="page"><View testID="before"></View><Row label="alone" /><Row :for="item in items()" :key="item.id" :label="item.id" /><View testID="after"></View></View>`)
    const { code } = await compileSharedScreenBundle(file, { root })
    const screen = mountNativeScreen(code, 'Screen')
    try {
      const wrappers = () => screen.all().filter(node => node.props && 'data-stx-component-wrapper' in node.props && node.children?.some((child: any) => child?.type === 'Pressable'))
      await screen.settle()
      expect(wrappers().map(node => node.style?.overflow)).toEqual(['visible', 'visible', 'visible'])
      screen.context.probe.items.set([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
      await screen.settle()
      expect(wrappers().map(node => node.style?.overflow)).toEqual(['visible', 'visible', 'visible', 'visible'])
      for (const id of ['page', 'before', 'after'])
        expect({ id, overflow: screen.byTestID(id)!.style?.overflow }).toEqual({ id, overflow: undefined })
      expect(screen.mutationErrors).toEqual([])
    }
    finally { screen.unmount() }
  }, 30_000)
})
