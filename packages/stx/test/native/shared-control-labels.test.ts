import { afterEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { defaultConfig } from '../../src/config'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'
import { boot, closeBrowser, find, settle } from '../router/spa-harness'

const checkbox = join(import.meta.dir, '../../../components/src/ui/checkbox/Checkbox.stx')
const toggle = join(import.meta.dir, '../../../components/src/ui/switch/Switch.stx')
const settingsRow = join(import.meta.dir, '../../../components/src/ui/settings/SettingsRow.stx')
const source = `@import('Checkbox', '${checkbox}')
@import('Switch', '${toggle}')
<script client>
const label = state('')
const shown = state(true)
window.probe = { label, shown }
</script>
<section :if="shown">
  <Checkbox id="consent" :label="label" required />
  <Switch :label="label" />
</section>`

afterEach(closeBrowser)

describe.each([false, true])('shared control labels (minify=%s)', (minify) => {
  it('names native physical controls, updates visible text and does not render a screen-reader-only duplicate', async () => {
    const { code } = await compileNativeScreen(source, { minify })
    const phone = mountNativeScreen(code)
    try {
      await phone.settle()
      const checkbox = () => phone.ofType('Checkbox')[0]!
      // The platform switch natively (Switch.stx), unnamed until a label or accessible name is supplied (#2358).
      const toggle = () => phone.ofType('Switch')[0]!
      expect(toggle().props.accessibilityLabel ?? null).toBeNull()
      expect(phone.ofType('Text').some(node => node.children.includes('Toggle switch'))).toBe(false)
      phone.context.probe.label.set('Receive updates')
      await phone.settle()
      expect(checkbox().props.accessibilityLabel).toBe('Receive updates')
      expect(toggle().props.accessibilityLabel).toBe('Receive updates')
      expect(phone.ofType('Text').filter(node => node.children.includes('Receive updates'))).toHaveLength(2)
      expect(phone.all().find(node => node.props.for === 'consent')!.style.flexDirection).toBe('row')
      phone.context.probe.shown.set(false)
      await phone.settle()
      phone.context.probe.label.set('Account notices')
      phone.context.probe.shown.set(true)
      await phone.settle()
      expect(checkbox().props.accessibilityLabel).toBe('Account notices')
      expect(toggle().props.accessibilityLabel).toBe('Account notices')
      phone.context.probe.label.set('')
      await phone.settle()
      expect(checkbox().props.accessibilityLabel ?? null).toBeNull()
      expect(toggle().props.accessibilityLabel ?? null).toBeNull()
      expect(phone.ofType('Text').some(node => node.children.includes('Account notices'))).toBe(false)
      expect(phone.mutationErrors).toEqual([])
      phone.unmount()
      const count = phone.messages.length
      phone.context.probe.label.set('After teardown')
      await phone.settle()
      expect(phone.messages).toHaveLength(count)
    }
    finally { phone.unmount() }
  }, 30_000)

  it('keeps browser names and visible labels aligned, including late labels and removal', async () => {
    const root = createTempDir('stx-control-labels-')
    const html = await processDirectives(`<!DOCTYPE html><html><head></head><body>${source}</body></html>`, {}, join(root, 'Screen.stx'), {
      ...defaultConfig, root, cache: false, buildMode: undefined, debug: !minify,
    }, new Set())
    const browser = await boot({ documents: new Map([['/', html]]), dispose: async () => {} }, '/')
    await settle()
    const checkbox = () => find(browser, '#consent')
    const toggle = () => find(browser, 'button[role="switch"]')
    const visible = () => find(browser, 'label[for="consent"]')
    expect(toggle().getAttribute('aria-label')).toBeNull()
    expect(toggle().querySelector('.sr-only')).toBeNull()
    browser.window.probe.label.set('Receive updates')
    await settle()
    expect(checkbox().getAttribute('aria-label')).toBe('Receive updates')
    expect(toggle().getAttribute('aria-label')).toBe('Receive updates')
    expect(visible().textContent).toContain('Receive updates')
    expect(visible().textContent).toContain('*')
    browser.window.probe.shown.set(false)
    await settle()
    browser.window.probe.label.set('Account notices')
    browser.window.probe.shown.set(true)
    await settle()
    expect(checkbox().getAttribute('aria-label')).toBe('Account notices')
    expect(toggle().getAttribute('aria-label')).toBe('Account notices')
    expect(visible().textContent).toContain('Account notices')
    browser.window.probe.label.set('')
    await settle()
    expect(checkbox().getAttribute('aria-label')).toBeNull()
    expect(toggle().getAttribute('aria-label')).toBeNull()
    expect(visible()).toBeNull()
    expect(browser.errors).toEqual([])
  }, 30_000)
})

describe('Switch accessible name without visible label (#2358)', () => {
  const namedSource = `@import('Switch', '${toggle}')
@import('SettingsRow', '${settingsRow}')
<script client>
const rowTitle = state('Open at login')
const dynamicAria = state('Live switch')
const dynamicA11y = state('Native live switch')
window.probe = { rowTitle, dynamicAria, dynamicA11y }
</script>
<div>
  <Switch testID="bare" />
  <Switch testID="aria" aria-label="Airplane mode" />
  <Switch testID="a11y" accessibilityLabel="Focus mode" />
  <Switch testID="dyn-aria" :aria-label="dynamicAria" />
  <Switch testID="dyn-a11y" :accessibilityLabel="dynamicA11y" />
  <SettingsRow :label="rowTitle" setting="login">
    <Switch testID="row-unnamed" variant="mac" />
  </SettingsRow>
  <SettingsRow label="Launch" setting="launch">
    <Switch testID="row-named" variant="mac" aria-label="Start on boot" />
  </SettingsRow>
</div>`

  it('uses aria-label / accessibilityLabel without drawing text and lets SettingsRow name unnamed switches on native', async () => {
    const { code } = await compileNativeScreen(namedSource)
    const phone = mountNativeScreen(code, 'Screen', { platform: 'macos' })
    try {
      await phone.settle()
      const byId = (id: string) => phone.ofType('Switch').find(node => node.props.testID === id)!
      expect(byId('bare').props.accessibilityLabel ?? null).toBeNull()
      expect(byId('aria').props.accessibilityLabel).toBe('Airplane mode')
      expect(byId('a11y').props.accessibilityLabel).toBe('Focus mode')
      expect(byId('dyn-aria').props.accessibilityLabel).toBe('Live switch')
      expect(byId('dyn-a11y').props.accessibilityLabel).toBe('Native live switch')
      expect(byId('row-unnamed').props.accessibilityLabel).toBe('Open at login')
      expect(byId('row-named').props.accessibilityLabel).toBe('Start on boot')

      // Only the two SettingsRow headings are drawn visibly — zero duplicate Switch labels.
      const drawnText = phone.ofType('Text').map(node => node.children.join('')).filter(Boolean)
      expect(drawnText).toEqual(['Open at login', 'Launch'])

      phone.context.probe.rowTitle.set('Start at sign-in')
      phone.context.probe.dynamicAria.set('Updated live switch')
      phone.context.probe.dynamicA11y.set('Updated native switch')
      await phone.settle()
      expect(byId('row-unnamed').props.accessibilityLabel).toBe('Start at sign-in')
      expect(byId('dyn-aria').props.accessibilityLabel).toBe('Updated live switch')
      expect(byId('dyn-a11y').props.accessibilityLabel).toBe('Updated native switch')
      expect(byId('row-named').props.accessibilityLabel).toBe('Start on boot')
      expect(phone.mutationErrors).toEqual([])
    }
    finally {
      phone.unmount()
    }
  }, 30_000)

  it('uses aria-label / accessibilityLabel without drawing text and lets SettingsRow name unnamed switches in browser', async () => {
    const root = createTempDir('stx-switch-a11y-')
    const html = await processDirectives(`<!DOCTYPE html><html><head></head><body>${namedSource}</body></html>`, {}, join(root, 'Screen.stx'), {
      ...defaultConfig, root, cache: false, buildMode: undefined, debug: true,
    }, new Set())
    const browser = await boot({ documents: new Map([['/', html]]), dispose: async () => {} }, '/')
    await settle()
    const switches = Array.from(browser.window.document.querySelectorAll('button[role="switch"]')) as HTMLElement[]
    expect(switches).toHaveLength(7)
    expect(switches[0]!.getAttribute('aria-label')).toBeNull()
    expect(switches[1]!.getAttribute('aria-label')).toBe('Airplane mode')
    expect(switches[2]!.getAttribute('aria-label')).toBe('Focus mode')
    expect(switches[3]!.getAttribute('aria-label')).toBe('Live switch')
    expect(switches[4]!.getAttribute('aria-label')).toBe('Native live switch')

    // SettingsRow names the unnamed switch via aria-labelledby and leaves the explicitly named one alone.
    const unnamedInRow = switches[5]!
    const labelId = unnamedInRow.getAttribute('aria-labelledby')
    expect(labelId).toBeTruthy()
    expect(browser.window.document.getElementById(labelId!)?.textContent?.trim()).toBe('Open at login')
    expect(unnamedInRow.getAttribute('aria-label')).toBeNull()

    const namedInRow = switches[6]!
    expect(namedInRow.getAttribute('aria-label')).toBe('Start on boot')
    expect(namedInRow.hasAttribute('aria-labelledby')).toBe(false)

    // None of the aria-label / accessibilityLabel switches drew a visible label span.
    const visibleSwitchSpans = Array.from(browser.window.document.querySelectorAll('label > span')).filter(el => el.textContent?.trim())
    expect(visibleSwitchSpans).toEqual([])

    browser.window.probe.dynamicAria.set('Updated live switch')
    browser.window.probe.dynamicA11y.set('Updated native switch')
    await settle()
    expect(switches[3]!.getAttribute('aria-label')).toBe('Updated live switch')
    expect(switches[4]!.getAttribute('aria-label')).toBe('Updated native switch')
    expect(browser.errors).toEqual([])
  }, 30_000)
})
