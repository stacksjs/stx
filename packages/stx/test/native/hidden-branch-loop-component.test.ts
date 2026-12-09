/**
 * A component in the rows of a :for, built while the :if around the list is
 * hidden, is hydrated with its row's scope and is there when the :if shows.
 *
 * A calendar screen that starts over for another account resets its data:
 * the list's :if goes false and its rows go. The refetch fills the list while
 * the :if is still false, so the :for builds the new rows off the page, and
 * the :if, which bound its subtree on its first show, does not walk it again.
 * The component hydration walk had begun to leave every root off the page to
 * an owning branch (#2302); for these rows there was none, and the SwipeRow
 * and everything in its slot never appeared.
 */
import { afterEach, expect, it } from 'bun:test'
import { join } from 'node:path'
import { compileSharedScreenBundle } from '../../src/native/compiler/bundle'
import { mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'
import { createTempDir } from '../../src/temp-dir'

afterEach(() => unmountAllNativeScreens())

const screen = `<script client>
const loading = state(false)
const byDay = state({ d: [{ id: 1 }] })
const picked = state('')
const days = derived(() => Object.keys(byDay()))
function cards(day) { return byDay()[day] || [] }
function reset() {
  byDay.set({})
  loading.set(true)
}
function refetched() {
  byDay.set({ d: [{ id: 2 }] })
}
</script>
<div>
  <div :if="!loading() && days().length">
    <div :for="day in days()" :key="day">
      <div :for="card in cards(day)" :key="card.id">
        <SwipeRow :testID="'swipe-' + card.id" :actions="[{ id: 'remove', label: 'Remove' }]" @action="picked.set(card.id + ':' + $event)">
          <button type="button" :testID="'open-' + card.id">Open {{ card.id }}</button>
        </SwipeRow>
      </div>
    </div>
  </div>
  <button type="button" testID="reset" @click="reset()">Reset</button>
  <button type="button" testID="refetched" @click="refetched()">Refetched</button>
  <button type="button" testID="loaded" @click="loading.set(false)">Loaded</button>
  <p testID="picked" :text="picked()"></p>
</div>`

it('shows a component in rows a :for built while its already-bound :if was hidden', async () => {
  const root = createTempDir('stx-hidden-branch-rows-')
  const file = join(root, 'Screen.stx')
  await Bun.write(join(root, 'stx.config.ts'), `export default { plugins: ${JSON.stringify([join(import.meta.dir, '../../../components/stx-plugin.ts')])} }`)
  await Bun.write(file, screen)
  const { code } = await compileSharedScreenBundle(file, { root })
  for (const platform of ['ios', 'android'] as const) {
    const phone = mountNativeScreen(code, 'Screen', { platform })
    await phone.settle()
    expect(phone.byTestID('swipe-1')).toBeDefined()
    expect(phone.byTestID('open-1')).toBeDefined()

    phone.press(phone.byTestID('reset')!)
    await phone.settle()
    expect(phone.byTestID('swipe-1')).toBeUndefined()
    phone.press(phone.byTestID('refetched')!)
    await phone.settle()
    phone.press(phone.byTestID('loaded')!)
    await phone.settle()

    expect(phone.byTestID('swipe-2')).toBeDefined()
    expect(phone.byTestID('open-2')).toBeDefined()
    expect(phone.byTestID('swipe-1')).toBeUndefined()
    // The row's own scope: its action names its own card.
    phone.press(phone.byTestID('swipe-2-remove')!)
    await phone.settle()
    expect(phone.byTestID('picked')?.children).toContain('2:remove')
    phone.unmount()
  }
})
