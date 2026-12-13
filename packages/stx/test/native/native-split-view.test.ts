import { afterEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { compileNativeScreen, mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'

const ui = join(import.meta.dir, '../../../components/src/ui')
const MAC = ['desktop', 'fetch', 'eventStream', 'storage', 'secureStorage', 'clipboard', 'dialog', 'linking', 'haptics', 'notifications']

afterEach(unmountAllNativeScreens)

describe('SplitView primitive and shared SplitPane on native hosts', () => {
  it('compiles SplitView with camelCase split and pane props and resize/collapse events', async () => {
    const source = `<script client>
const resized = state([])
const collapsed = state(false)
window.probe = { resized, collapsed }
</script>
<SplitView
  testID="split"
  orientation="horizontal"
  dividerStyle="thin"
  dividerColor="#444444"
  autosaveName="bughq-issues-split"
  class="flex-1 min-h-0"
  @resize="resized.set($event.sizes || [])"
  @collapse-change="collapsed.set(Boolean($event.collapsed))"
>
  <View testID="left" minSize="260" class="flex-1">
    <Text>List</Text>
  </View>
  <View testID="right" minSize="320" maxSize="640" initialSize="420" collapsible :collapsed="collapsed()" class="flex-col">
    <Text>Inspector</Text>
  </View>
</SplitView>`

    const { code } = await compileNativeScreen(source)
    const screen = mountNativeScreen(code, 'Screen', { platform: 'macos', capabilities: MAC })
    await screen.settle()

    const split = screen.byTestID('split')!
    expect(split.type).toBe('SplitView')
    expect(split.props).toMatchObject({
      orientation: 'horizontal',
      dividerStyle: 'thin',
      dividerColor: '#444444',
      autosaveName: 'bughq-issues-split',
    })
    expect(split.events.onResize).toBeDefined()
    expect(split.events.onCollapseChange).toBeDefined()

    const left = screen.byTestID('left')!
    const right = screen.byTestID('right')!
    expect(left.props).toMatchObject({ minSize: 260 })
    expect(right.props).toMatchObject({
      minSize: 320,
      maxSize: 640,
      initialSize: 420,
      collapsible: true,
      collapsed: false,
    })
  })

  it('compiles the shared @stacksjs/components SplitPane to native SplitView', async () => {
    const source = `<script client>
const ready = state(true)
</script>
<SplitPane testID="shared-split" direction="horizontal" storageKey="issues-split" dividerStyle="thin" class="flex-1 min-h-0">
  <View testID="pane-a" minSize="240"><Text>A</Text></View>
  <View testID="pane-b" minSize="300" initialSize="400"><Text>B</Text></View>
</SplitPane>`

    const { code } = await compileNativeScreen(source, { componentsDir: join(ui, 'split-pane') })
    const screen = mountNativeScreen(code, 'Screen', { platform: 'macos', capabilities: MAC })
    await screen.settle()

    const split = screen.byTestID('shared-split')!
    expect(split.type).toBe('SplitView')
    expect(split.props).toMatchObject({
      orientation: 'horizontal',
      dividerStyle: 'thin',
      autosaveName: 'issues-split',
    })
    expect(screen.byTestID('pane-a')?.props.minSize).toBe(240)
    expect(screen.byTestID('pane-b')?.props.initialSize).toBe(400)
  })
})
