/**
 * A component in the rows of a :for, built while the :if around the loop is
 * hidden, is hydrated with its row's scope and shows when the :if does.
 *
 * Seen on a calendar screen that starts over for another account: the reset
 * hides the list (its :if goes false) and empties it, the refetch fills it
 * again while it is still hidden, and only then does the :if show it. The
 * loop builds the new rows off the page and hydrates their components there,
 * and the :if, which bound its subtree on the first show, does not walk it
 * again. The component hydration walk had begun to leave every root that was
 * off the page to an owning branch (#2302); for these rows there was none,
 * so they came back without their component's props, state or handlers.
 */
import { afterEach, expect, it } from 'bun:test'
import { boot, closeBrowser, layout, page, renderApp, settle } from './spa-harness'

afterEach(closeBrowser)

const BADGE = `<script>
interface Props { label?: string }
const { label = '' } = defineProps<Props>()
</script>
<script client>
const name = useReactiveProp('label', '')
const taps = state(0)
// What the page was doing when the row mounted, and whether it was on it.
const at = () => name() + ':' + window.PHASE + ':' + !!document.querySelector('section')
onMount(() => { (window.MOUNTS = window.MOUNTS || []).push(at()) })
onDestroy(() => { (window.DESTROYS = window.DESTROYS || []).push(at()) })
</script>
<button type="button" class="badge" @click="taps.update(value => value + 1)"><span class="label">{{ name }}</span> <span class="taps">{{ taps }}</span></button>
`

it('hydrates a component in rows a :for built while its :if was hidden', async () => {
  const app = await renderApp({
    'layouts/default.stx': layout(''),
    'components/Badge.stx': BADGE,
    'views/list.stx': page('default', `<script client>
const shown = state(true)
const rows = state([{ id: 1 }])
window.PHASE = 'boot'
window.RESET = () => { window.PHASE = 'reset'; shown.set(false); rows.set([]) }
window.FILL = () => { window.PHASE = 'fill'; rows.set([{ id: 2 }]) }
window.SHOW = () => { window.PHASE = 'show'; shown.set(true) }
</script>
<section :if="shown">
  <ul>
    <li :for="row in rows" :key="row.id" :data-row="row.id"><Badge :label="'row ' + row.id" /></li>
  </ul>
</section>`),
  }, { '/list': 'views/list.stx' })
  try {
    const browser = await boot(app, '/list')
    expect(browser.document.querySelector('.label')?.textContent).toBe('row 1')

    browser.window.RESET()
    await settle()
    browser.window.FILL()
    await settle()
    browser.window.SHOW()
    await settle()

    const row = browser.document.querySelector('[data-row="2"]')
    expect(row).not.toBeNull()
    expect(row.querySelector('.label')?.textContent).toBe('row 2')
    // Built off the page, row 2 mounts when the :if puts it on the page, not
    // while it is hidden: a component that measures, focuses or claims a key
    // in onMount would do that unseen and not again when shown.
    expect(browser.window.MOUNTS).toEqual(['row 1:boot:true', 'row 2:show:true'])
    const badge = row.querySelector('.badge')
    badge.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    await settle()
    expect(row.querySelector('.taps')?.textContent).toBe('1')
    expect(browser.errors).toEqual([])
  }
  finally { await app.dispose() }
})

it('owes no onDestroy to a row built and removed while its :if was hidden', async () => {
  const app = await renderApp({
    'layouts/default.stx': layout(''),
    'components/Badge.stx': BADGE,
    'views/list.stx': page('default', `<script client>
const shown = state(true)
const rows = state([{ id: 1 }])
window.PHASE = 'boot'
window.RESET = () => { window.PHASE = 'reset'; shown.set(false); rows.set([]) }
window.FILL = () => { window.PHASE = 'fill'; rows.set([{ id: 2 }]) }
window.REPLACE = () => { window.PHASE = 'replace'; rows.set([{ id: 3 }]) }
window.SHOW = () => { window.PHASE = 'show'; shown.set(true) }
</script>
<section :if="shown">
  <ul>
    <li :for="row in rows" :key="row.id" :data-row="row.id"><Badge :label="'row ' + row.id" /></li>
  </ul>
</section>`),
  }, { '/list': 'views/list.stx' })
  try {
    const browser = await boot(app, '/list')
    browser.window.RESET()
    await settle()
    browser.window.FILL()
    await settle()
    browser.window.REPLACE()
    await settle()
    browser.window.SHOW()
    await settle()

    expect(browser.document.querySelector('[data-row="2"]')).toBeNull()
    expect(browser.document.querySelector('[data-row="3"] .label')?.textContent).toBe('row 3')
    // Row 1 mounted and was released when the :if hid it; row 2 never
    // mounted, so it is not unmounted either.
    expect(browser.window.MOUNTS).toEqual(['row 1:boot:true', 'row 3:show:true'])
    const destroys = (browser.window.DESTROYS ?? []).filter((entry: string) => entry.startsWith('row '))
    expect(destroys).toEqual(['row 1:reset:true'])
    expect(browser.errors).toEqual([])
  }
  finally { await app.dispose() }
})
