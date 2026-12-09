/**
 * A Picker drawn as a scroll wheel: `display="wheels"`.
 *
 * `menu` (the default) is the pop-up button a Picker has always been;
 * `wheels` asks the host for the platform's own wheel (a single-component
 * UIPickerView on iOS), the way DatePicker's `display` already does. The
 * prop reaches the host under the key `display`, written on a
 * `<select data-native="Picker">` or a `<Picker>`, or bound, and the web
 * still draws a plain select.
 */
import { afterEach, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import type { STXNode } from '../../src/native/compiler/ir'
import type { PickerProps } from '../../src/native/components/primitives'
import { BrowserScreenRenderer } from '../../src/native/runtime/browser-renderer'
import { compileNativeScreen, mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'
import { renderWeb } from './shared-native-web'

afterEach(unmountAllNativeScreens)

it('is a typed prop', () => {
  const props: PickerProps = { items: [{ value: 40, label: '40' }], display: 'wheels' }
  const menu: PickerProps = { items: [], display: 'menu' }
  expect(props.display).toBe('wheels')
  expect(menu.display).toBe('menu')
})

it('reaches the iOS host as `display`, written, bound and left out, and changes arrive as value and index', async () => {
  const { code } = await compileNativeScreen(`<script client>
const bpm = state('60')
const style = state('wheels')
window.probe = { bpm, style }
</script>
<section>
  <select testID="written" data-native="Picker" display="wheels" :value="bpm" @change="bpm.set(String($event.value))">
    <option value="40">40</option>
    <option value="60">60</option>
    <option value="250">250</option>
  </select>
  <Picker testID="element" display="wheels" :items="[{ value: 40, label: '40' }, { value: 250, label: '250' }]" />
  <Picker testID="bound" :display="style()" :items="[{ value: 1, label: '1' }]" />
  <select testID="menu" data-native="Picker"><option value="a">A</option></select>
</section>`)
  const phone = mountNativeScreen(code, 'Screen', { platform: 'ios' })
  await phone.settle()

  const written = phone.byTestID('written')!
  expect(written.type).toBe('Picker')
  expect(written.props.display).toBe('wheels')
  // The attribute is a prop, not a CSS display.
  expect(written.style.display).not.toBe('wheels')
  expect(phone.byTestID('element')!.type).toBe('Picker')
  expect(phone.byTestID('element')!.props.display).toBe('wheels')
  expect(phone.byTestID('element')!.props.items).toEqual([{ value: 40, label: '40' }, { value: 250, label: '250' }])
  expect(phone.byTestID('bound')!.props.display).toBe('wheels')
  // Left out, the host draws its menu: nothing is sent.
  expect(phone.byTestID('menu')!.props.display).toBeUndefined()

  phone.press(written, 'onValueChange', { value: '250', index: 2 })
  await phone.settle()
  expect(phone.context.probe.bpm()).toBe('250')
  expect(phone.byTestID('written')!.props.value).toBe('250')
  expect(phone.byTestID('written')!.props.display).toBe('wheels')

  phone.context.probe.style.set('menu')
  await phone.settle()
  expect(phone.byTestID('bound')!.props.display).toBe('menu')
  expect(phone.mutationErrors).toEqual([])
}, 30_000)

it('draws a wheels Picker as a plain select in the browser renderer', () => {
  const window = new Window()
  const container = window.document.createElement('div')
  window.document.body.appendChild(container)
  const events: Array<{ id: string, payload: Record<string, unknown> }> = []
  const renderer = new BrowserScreenRenderer(container as unknown as HTMLElement, { event: (id, payload) => events.push({ id, payload }) })
  const picker: STXNode = { id: 'bpm', type: 'Picker', children: [], style: {}, events: { onValueChange: 'pick' }, props: { display: 'wheels', value: '60', items: [{ value: '40', label: '40' }, { value: '60', label: '60' }, { value: '250', label: '250' }] } }
  renderer.render({ id: 'root', type: 'View', children: [picker], props: {}, events: {}, style: {} })
  const select = container.querySelector<HTMLSelectElement>('select')!
  expect(select).not.toBeNull()
  expect([...select.options].map(option => option.value)).toEqual(['40', '60', '250'])
  expect(select.value).toBe('60')
  expect(select.style.display).not.toBe('wheels')
  select.value = '250'
  select.dispatchEvent(new window.Event('change'))
  expect(events).toEqual([{ id: 'pick', payload: { value: '250', text: '250' } }])
})

it('keeps a plain select with its options on the web', async () => {
  const html = await renderWeb(`<select data-native="Picker" display="wheels" name="bpm">
  <option value="40">40</option>
  <option value="250">250</option>
</select>`)
  expect(html).toContain('<select')
  expect(html).toContain('<option value="40">40</option>')
  expect(html).toContain('<option value="250">250</option>')
})
