import { expect, it } from 'bun:test'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'

it.each([false, true])('retains keyed multi-node native template rows and their event handlers (minify=%s)', async (minify) => {
  const { code } = await compileNativeScreen(`<script client>
const rows = state([{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }])
window.fragmentProbe = { rows, taps: [] }
</script><section testID="root" class="flex-row"><template :for="item in rows()" :key="item.id">
<button :testID="item.id" @click="window.fragmentProbe.taps.push(item.id)">{{ item.name }}</button>
<input :testID="item.id + '-input'" :value="item.name" />
</template></section>`, { minify })
  const phone = mountNativeScreen(code)
  try {
    await phone.settle()
    const before = ['a', 'a-input', 'b', 'b-input'].map(id => phone.byTestID(id)!.id)
    expect(phone.byTestID('root')!.children.filter(child => typeof child !== 'string').map(child => child.id)).toEqual(before)
    phone.context.fragmentProbe.rows.set([{ id: 'b', name: 'Updated' }, { id: 'a', name: 'Last' }])
    await phone.settle()
    expect(['a', 'a-input', 'b', 'b-input'].map(id => phone.byTestID(id)!.id)).toEqual(before)
    expect(phone.byTestID('b-input')!.props.value).toBe('Updated')
    phone.press(phone.byTestID('b')!)
    expect(phone.context.fragmentProbe.taps).toEqual(['b'])
    phone.context.fragmentProbe.rows.set([])
    await phone.settle()
    expect(phone.byTestID('a')).toBeUndefined()
    expect(phone.mutationErrors).toEqual([])
  }
  finally { phone.unmount() }
}, 30_000)

it('preserves loop variables across every root of a multi-root @foreach body, including same-tag siblings (#2371)', async () => {
  const { code } = await compileNativeScreen(`<script client>
const groups = state([
  { header: 'Warm', swatches: [{ name: 'Red' }, { name: 'Amber' }] },
  { header: 'Cool', swatches: [{ name: 'Blue' }] },
])
</script>
<view testID="root">
  @foreach(groups() as group)
    <view><text :text="group.header"></text></view>
    <view>
      @foreach(group.swatches as sw)
        <text :text="sw.name"></text>
      @endforeach
    </view>
  @endforeach
</view>`)
  const phone = mountNativeScreen(code)
  try {
    await phone.settle()
    expect(phone.texts()).toEqual(['Warm', 'Red', 'Amber', 'Cool', 'Blue'])
    expect(phone.mutationErrors).toEqual([])
  }
  finally { phone.unmount() }
}, 30_000)

it('renders and toggles @foreach placed directly under @else without merging bindings (#2373)', async () => {
  const { code } = await compileNativeScreen(`<script client>
const loading = state(false)
const items = state([{ title: 'First' }, { title: 'Second' }])
function toggleLoading() { loading.set(!loading()) }
function clearItems() { items.set([]) }
function restoreItems() { items.set([{ title: 'Third' }]) }
</script>
<view testID="root">
  <button @press="toggleLoading()" testID="toggle">Toggle</button>
  <button @press="clearItems()" testID="clear">Clear</button>
  <button @press="restoreItems()" testID="restore">Restore</button>
  @if(loading() || items().length === 0)
    <text>Nothing here</text>
  @else
    @foreach(items() as item)
      <view><text :text="item.title"></text></view>
    @endforeach
  @endif
</view>`, { minify: true })
  const phone = mountNativeScreen(code)
  try {
    await phone.settle()
    expect(phone.texts()).toEqual(['Toggle', 'Clear', 'Restore', 'First', 'Second'])
    phone.press(phone.byTestID('toggle')!)
    await phone.settle()
    expect(phone.texts()).toEqual(['Toggle', 'Clear', 'Restore', 'Nothing here'])
    phone.press(phone.byTestID('toggle')!)
    await phone.settle()
    expect(phone.texts()).toEqual(['Toggle', 'Clear', 'Restore', 'First', 'Second'])
    phone.press(phone.byTestID('clear')!)
    await phone.settle()
    expect(phone.texts()).toEqual(['Toggle', 'Clear', 'Restore', 'Nothing here'])
    phone.press(phone.byTestID('restore')!)
    await phone.settle()
    expect(phone.texts()).toEqual(['Toggle', 'Clear', 'Restore', 'Third'])
    expect(phone.mutationErrors).toEqual([])
  }
  finally { phone.unmount() }
}, 30_000)
