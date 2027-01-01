import { describe, expect, it } from 'bun:test'
import type { DesktopBrand } from '../../src/native/desktop'
import {
  createDesktopAppearance,
  createDesktopInterface,
  createDesktopToolbarController,
  desktopInterfaceCommand,
  desktopInterfaceMenu,
  desktopPaneInsets,
  desktopPointerZone,
  desktopTabIconMode,
  desktopToolbarStyle,
  dressDesktopTheme,
  parseDesktopInterface,
  withDesktopOpacity,
} from '../../src/native/desktop'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'

const brand: DesktopBrand = {
  badge: {
    light: { top: '#111111', middle: '#222222', bottom: '#333333', edge: '#444444' },
    dark: { top: '#555555', middle: '#666666', bottom: '#777777', edge: '#888888' },
  },
  colors: {
    light: { accent: '#3e46bf', accentSolid: '#3e46bf', accentOnSolid: '#ffffff', accentContainer: '#eeeffe', accentBorder: '#3e46bf3d', sidebarBackground: '#fdfdfd' },
  },
}

function app() {
  const store = new Map<string, string>()
  const sent: Array<Record<string, unknown>> = []
  const io = {
    storagePrefix: 'demo',
    readStorage: (key: string) => store.get(key) ?? null,
    writeStorage: (key: string, value: string) => { store.set(key, value) },
    notifyOtherWindows: (message: object) => { sent.push(message as Record<string, unknown>) },
  }
  const appearance = createDesktopAppearance({ ...io, defaults: { light: 'merino-light', dark: 'ink-meridian' }, surfaces: 'wash', brand })
  const shell = createDesktopInterface({ ...io, sidebarPosition: { selected: appearance.selectedSidebarPosition, select: appearance.selectSidebarPosition } })
  return { store, sent, appearance, shell }
}

describe('a branded desktop appearance', () => {
  it('draws the brand on the default theme and leaves a chosen theme alone', () => {
    const { appearance } = app()
    const own = appearance.desktopTheme('light', 'merino-light')
    expect(own.primary.backgroundColor).toBe('#3e46bf')
    expect(own.onPrimary.color).toBe('#ffffff')
    expect(own.link.color).toBe('#3e46bf')
    expect(own.canvas.backgroundColor).toBe('#fdfdfde6')
    expect(appearance.cssVariables('light', 'merino-light')['--stx-mac-accent']).toBe('#3e46bf')

    const chosen = appearance.desktopTheme('light', 'peach-veranda')
    expect(chosen.primary.backgroundColor).toBe(appearance.paletteFor('light', 'peach-veranda').accentSolid)
    // No colors were given for dark: only its badges are the brand's.
    expect(appearance.desktopTheme('dark', null).primary.backgroundColor).toBe(appearance.paletteFor('dark', null).accentSolid)
  })

  it('draws cards and controls as flat washes on every theme, and builds each theme once', () => {
    const { appearance } = app()
    for (const scheme of ['light', 'dark'] as const) {
      for (const { value } of appearance.themeOptions(scheme)) {
        const theme = appearance.desktopTheme(scheme, value)
        expect(theme.card).toMatchObject({ borderColor: 'transparent', boxShadow: [] })
        expect(theme.button.borderColor).toBe('transparent')
        expect(theme.field.color).toBe(appearance.paletteFor(scheme, value).content)
        expect(appearance.desktopTheme(scheme, value)).toBe(theme)
      }
    }
  })

  it('leaves an app that asks for neither exactly as it was', () => {
    const plain = createDesktopAppearance({ storagePrefix: 'plain', defaults: { light: 'merino-light', dark: 'ink-meridian' }, readStorage: () => null })
    expect(plain.desktopTheme('light', null).card.borderColor).not.toBe('transparent')
    expect(plain.sidebarBadge('M0 0', 'light', null).screen.gradientFrom).toBe('#5a5b5f')
  })

  it('lights a badge in the brand only on its default theme and in theme mode', () => {
    const { appearance } = app()
    const at = (id: string, mode?: 'theme' | 'monochrome' | 'rex-green') => appearance.sidebarBadge('M1 1', 'light', id, { mode })
    expect(at('merino-light')).toMatchObject({ path: 'M1 1', viewBox: '0 0 24 24', stroke: '#ffffff', screen: { gradientFrom: '#111111' } })
    expect(at('peach-veranda').screen.gradientFrom).toBe('#5a5b5f')
    expect(at('merino-light', 'monochrome')).toMatchObject({ stroke: '#f1f5f9', screen: { gradientFrom: '#5a5b5f' } })
    expect(at('merino-light', 'rex-green').stroke).toBe('#a3efa1')
  })

  it('hands every choice made in Settings to the other window', () => {
    const { appearance, sent } = app()
    expect(appearance.look()).toEqual({ appearanceMode: 'system', light: 'merino-light', dark: 'ink-meridian', iconMode: 'theme', shortcutHintMode: 'command', compactSidebar: false, tintWindow: true })
    let main = appearance.look()
    const change = (act: () => unknown) => {
      act()
      main = { ...main, ...appearance.lookFromMessage(sent.at(-1)!) }
      expect(main).toEqual(appearance.look())
    }
    change(() => appearance.selectAppearanceMode('dark'))
    change(() => appearance.selectTheme('dark', 'cinder-peak'))
    change(() => appearance.selectTheme('light', 'peach-veranda'))
    change(() => appearance.selectSidebarIconMode('monochrome'))
    change(() => appearance.selectShortcutHintMode('always'))
    change(() => appearance.selectCompactSidebar(true))
    change(() => appearance.selectTintWindow(false))
    expect(main).toEqual({ appearanceMode: 'dark', light: 'peach-veranda', dark: 'cinder-peak', iconMode: 'monochrome', shortcutHintMode: 'always', compactSidebar: true, tintWindow: false })
    expect(appearance.lookFromMessage({ type: 'demo:interface' })).toBeNull()
  })
})

describe('interface preferences', () => {
  it('saves each change, tells the other window, and drops only what it cannot read', () => {
    const { shell, store, sent } = app()
    expect(shell.load()).toEqual({ style: 'glass', paneMaterial: 'glass', layout: 'left', behavior: 'always', showIcons: true, iconColor: 'always', fillTabs: false })
    shell.save({ layout: 'above' })
    shell.save({ behavior: 'hover', fillTabs: true })
    expect(shell.load()).toMatchObject({ layout: 'above', behavior: 'hover', fillTabs: true })
    expect(shell.fromMessage(sent.at(-1)!)).toEqual(shell.load())
    expect(shell.fromMessage({ type: 'demo:theme' })).toBeNull()
    store.set(shell.storageKey, '{broken')
    expect(shell.load().layout).toBe('left')
    expect(parseDesktopInterface({ layout: 'sideways', behavior: 'hidden' })).toMatchObject({ layout: 'left', behavior: 'hidden' })
  })

  it('keeps the older sidebar position in step, both ways', () => {
    const { shell, store, appearance } = app()
    shell.save({ layout: 'right' })
    expect(appearance.selectedSidebarPosition()).toBe('right')
    store.delete(shell.storageKey)
    expect(shell.load().layout).toBe('right')
  })

  it('checks the current choices in the View menu and turns each command into its change', () => {
    const items = desktopInterfaceMenu(parseDesktopInterface({ layout: 'below', behavior: 'hover', style: 'classic' }))
    expect(items.filter(item => item.checked).map(item => item.id)).toEqual(['layout-below', 'behavior-hover', 'style-classic'])
    for (const item of items.filter(item => 'checked' in item))
      expect(desktopInterfaceCommand(String(item.id))).not.toBeNull()
    expect(desktopInterfaceCommand('layout-nowhere')).toBeNull()
    expect(desktopInterfaceCommand('refresh')).toBeNull()
  })
})

describe('the window around the page', () => {
  it('insets the pane on the docked side only, and pins the toolbar there', () => {
    expect(desktopPaneInsets('left')).toEqual({ marginTop: 8, marginLeft: 240, marginRight: 8, marginBottom: 8 })
    expect(desktopPaneInsets('above').marginTop).toBe(46)
    expect(desktopPaneInsets(null)).toEqual({ marginTop: 8, marginLeft: 8, marginRight: 8, marginBottom: 8 })
    const theme = app().appearance.desktopTheme('light', null)
    expect(desktopToolbarStyle(theme, 'light', { layout: 'right', behavior: 'always' })).toEqual({ position: 'absolute', zIndex: 15, top: 0, bottom: 0, right: 0 })
    expect(desktopToolbarStyle(theme, 'light', { layout: 'below', behavior: 'hover' })).toMatchObject({ bottom: 0, left: 0, right: 0, backgroundColor: theme.popover.backgroundColor })
  })

  it('finds the pointer on the edge, over the toolbar or on the page', () => {
    const at = (layout: Parameters<typeof desktopPointerZone>[0], x: number, y: number) => desktopPointerZone(layout, { width: 1180, height: 760, x, y })
    expect([at('above', 600, 5), at('above', 600, 40), at('above', 600, 47)]).toEqual(['edge', 'toolbar', 'page'])
    expect([at('right', 1175, 300), at('right', 1000, 300), at('right', 900, 300)]).toEqual(['edge', 'toolbar', 'page'])
  })

  it('is see-through in Glass and opaque in Classic, for hex and Display P3 colors', () => {
    const { appearance } = app()
    for (const scheme of ['light', 'dark'] as const) {
      const theme = appearance.desktopTheme(scheme, null)
      const glass = dressDesktopTheme(theme, scheme, { style: 'glass', paneMaterial: 'glass', tint: true })
      const classic = dressDesktopTheme(theme, scheme, { style: 'classic', paneMaterial: 'glass', tint: true })
      expect(glass.canvas.backgroundColor).not.toBe(theme.sidebarBackground)
      expect(classic.canvas.backgroundColor).toBe(theme.sidebarBackground)
      expect(classic.pane.backgroundColor).toBe(theme.paneBackground)
      expect(classic.selection.boxShadow).toEqual([])
      expect(dressDesktopTheme(theme, scheme, { style: 'glass', paneMaterial: 'glass', tint: true })).toBe(glass)
      const untinted = dressDesktopTheme(theme, scheme, { style: 'glass', paneMaterial: 'glass', tint: false })
      expect(untinted.canvas).not.toEqual(glass.canvas)
      expect(untinted.pane).toEqual(glass.pane)
    }
    expect(withDesktopOpacity('#3e46bf', 0.5)).toBe('#3e46bf80')
    expect(withDesktopOpacity('#3e46bf80', 1)).toBe('#3e46bf')
    expect(withDesktopOpacity('color(display-p3 1 1 1 / 0.9)', 0.5)).toBe('color(display-p3 1 1 1 / 0.5)')
  })

  it('colors tab icons always, on the active tab, or never', () => {
    expect(desktopTabIconMode('theme', 'always', false)).toBe('theme')
    expect(desktopTabIconMode('theme', 'active', false)).toBe('monochrome')
    expect(desktopTabIconMode('rex-green', 'never', true)).toBe('monochrome')
  })
})

describe('showing and hiding the toolbar', () => {
  const page = { width: 1180, height: 760, x: 600, y: 400 }
  const edge = { ...page, x: 2 }
  const over = { ...page, x: 120 }
  function toolbar(behavior: 'always' | 'hover' | 'hidden') {
    const at = { shown: false, held: false, behavior }
    const control = createDesktopToolbarController({ prefs: () => ({ layout: 'left', behavior: at.behavior }), shown: () => at.shown, setShown: (shown) => { at.shown = shown }, held: () => at.held, hideDelay: 5 })
    control.reset()
    return { at, control }
  }

  it('follows the pointer under Show on hover, and stays while something on it is open', async () => {
    const { at, control } = toolbar('hover')
    expect(at.shown).toBe(false)
    control.pointerMoved(page)
    expect(at.shown).toBe(false)
    control.pointerMoved(edge)
    expect(at.shown).toBe(true)
    control.pointerMoved(page)
    control.pointerMoved(over)
    await Bun.sleep(20)
    expect(at.shown).toBe(true)

    at.held = true
    control.pointerMoved(page)
    await Bun.sleep(20)
    expect(at.shown).toBe(true)
    at.held = false
    control.released()
    await Bun.sleep(20)
    expect(at.shown).toBe(false)

    control.pointerMoved(edge)
    control.pointerLeft()
    await Bun.sleep(20)
    expect(at.shown).toBe(false)
  })

  it('answers only its own command when hidden or always shown', async () => {
    for (const behavior of ['always', 'hidden'] as const) {
      const { at, control } = toolbar(behavior)
      expect(at.shown).toBe(behavior === 'always')
      control.toggle()
      expect(at.shown).toBe(behavior === 'hidden')
      at.shown = false
      control.pointerMoved(edge)
      expect(at.shown).toBe(false)
      control.show()
      control.pointerLeft()
      await Bun.sleep(20)
      expect(at.shown).toBe(true)
    }
  })

  it('starts over when the behavior changes, and leaves no timer behind', async () => {
    const { at, control } = toolbar('hover')
    control.pointerMoved(edge)
    control.pointerLeft()
    at.behavior = 'always'
    control.reset()
    await Bun.sleep(20)
    expect(at.shown).toBe(true)
    at.behavior = 'hover'
    control.pointerLeft()
    control.dispose()
    await Bun.sleep(20)
    expect(at.shown).toBe(true)
  })
})

it('draws the same links as sidebar rows and as tabs, live, and says which was chosen', async () => {
  const { appearance } = app()
  const theme = appearance.desktopTheme('light', null)
  const badge = appearance.sidebarBadge('M4 4h6v6H4z', 'light', null)
  const { code } = await compileNativeScreen(`<script client>
const theme = ${JSON.stringify(theme)}
const badge = ${JSON.stringify(badge)}
const active = state('one')
const hinting = state(false)
const compact = state(false)
const pages = derived(() => ['one', 'two'].map((id, i) => ({ id, label: 'Page ' + id, selected: active() === id, badge: i ? null : badge, hint: hinting() ? '⌘' + (i + 1) : '', count: i ? '12' : '', compact: compact(), current: i === 1 })))
</script>
<DesktopWindow><DesktopLayout>
  <DesktopSidebar>
    <DesktopSidebarSwitcher testID="switcher" accessibilityLabel="Switch team" @click="compact.set(true)"><Text>Acme</Text></DesktopSidebarSwitcher>
    <DesktopSidebarHeading testID="heading" :text="'Workspace'" />
    <DesktopSidebarList><DesktopNavItem :for="page in pages()" :key="page.id" :item="page" :theme="theme" @select="active.set(page.id)" /></DesktopSidebarList>
    <DesktopSidebarFooter><DesktopToolbarButton testID="hint" size="large" title="Show hints" symbol="command" @click="hinting.set(true)" /></DesktopSidebarFooter>
  </DesktopSidebar>
  <DesktopTopbar testID="topbar"><DesktopNavItem :for="page in pages()" :key="page.id" variant="tab" :item="page" :theme="theme" @select="active.set(page.id)" /></DesktopTopbar>
</DesktopLayout></DesktopWindow>`, { minify: true })
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  try {
    await screen.settle()
    const node = (id: string) => screen.byTestID(id)!
    expect(node('nav-one').props.accessibilityState).toEqual({ selected: true })
    expect(node('nav-one').style.backgroundColor).toBe(theme.selection.backgroundColor)
    expect(node('nav-two').props.accessibilityLabel).toBe('Page two, 12, current')
    expect(JSON.stringify(node('nav-one'))).toContain('M4 4h6v6H4z')
    expect(JSON.stringify(node('nav-two'))).not.toContain('M4 4h6v6H4z')
    expect(node('topbar').style.height).toBe(46)
    expect(screen.texts()).toContain('Workspace')

    screen.press(node('tab-two'))
    await screen.settle()
    expect(node('nav-one').props.accessibilityState).toEqual({ selected: false })
    expect(node('nav-two').props.accessibilityState).toEqual({ selected: true })
    expect(node('nav-one').style.boxShadow).toEqual([])

    expect(node('hint').props).toMatchObject({ iconOnly: true, symbol: 'command', title: 'Show hints' })
    screen.press(node('hint'))
    screen.press(node('switcher'))
    await screen.settle()
    expect(screen.texts().filter(text => text === '⌘2')).toHaveLength(2)
    expect(screen.texts()).not.toContain('12')
    expect(node('nav-one').style.height).toBe(26)
    expect(node('tab-one').style.height).toBe(30)
    expect(screen.mutationErrors).toEqual([])
  }
  finally { screen.unmount() }
})

it('colors a badge by its meaning in the theme, and follows both as they change', async () => {
  const { appearance } = app()
  const [light, dark] = [appearance.desktopTheme('light', null), appearance.desktopTheme('dark', null)]
  const { code } = await compileNativeScreen(`<script client>
const themes = ${JSON.stringify([light, dark])}
const dark = state(false)
const late = state(false)
</script>
<View>
  <DesktopBadge testID="due" :theme="themes[dark() ? 1 : 0]" :tone="late() ? 'danger' : 'neutral'" :label="late() ? 'Overdue' : 3" />
  <DesktopBadge testID="project" :theme="themes[0]" tone="accent" dotColor="#10b981" symbol="folder" label="APP" :mono="true" />
  <Button testID="late" title="Late" @click="late.set(true)" />
  <Button testID="dark" title="Dark" @click="dark.set(true)" />
</View>`, { minify: true })
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  try {
    await screen.settle()
    expect(screen.texts()).toEqual(expect.arrayContaining(['3', 'APP']))
    expect(screen.byTestID('due')!.style.backgroundColor).toBe(light.button.backgroundColor)
    expect(screen.byTestID('project')!.style.backgroundColor).toBe('#eeeffe')
    expect(JSON.stringify(screen.byTestID('project'))).toContain('#10b981')
    screen.press(screen.byTestID('late')!)
    await screen.settle()
    expect(screen.texts()).toContain('Overdue')
    expect(screen.byTestID('due')!.style.backgroundColor).toBe(light.dangerTint.backgroundColor)
    screen.press(screen.byTestID('dark')!)
    await screen.settle()
    expect(screen.byTestID('due')!.style.backgroundColor).toBe(dark.dangerTint.backgroundColor)
    expect(screen.mutationErrors).toEqual([])
  }
  finally { screen.unmount() }
})

it('keeps the selected tab of a strip in view, and lets tabs share the bar instead', async () => {
  const theme = app().appearance.desktopTheme('light', null)
  const { code } = await compileNativeScreen(`<script client>
const theme = ${JSON.stringify(theme)}
const active = state('one')
const fill = state(false)
const pages = derived(() => ['one', 'two', 'three'].map(id => ({ id, label: 'Page ' + id, selected: active() === id, fill: fill() })))
</script>
<DesktopTopbar>
  <DesktopTabStrip testID="strip" class="opacity-90" :items="pages()" :theme="theme" @select="active.set($event)" />
  <Button testID="fill" title="Fill" @click="fill.set(!fill())" />
</DesktopTopbar>`, { minify: true })
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  const scroller = () => screen.find(node => node.type === 'ScrollView')
  try {
    await screen.settle()
    expect(screen.byTestID('strip')!.style).toMatchObject({ opacity: 0.9, flexGrow: 1 })
    expect(scroller()!.props).toMatchObject({ horizontal: true, scrollTarget: { id: 'tab-one' } })
    screen.press(screen.byTestID('tab-three')!)
    await screen.settle()
    expect(scroller()!.props.scrollTarget).toMatchObject({ id: 'tab-three' })
    expect(screen.byTestID('tab-three')!.props.accessibilityState).toEqual({ selected: true })

    screen.press(screen.byTestID('fill')!)
    await screen.settle()
    expect(scroller()).toBeUndefined()
    expect(screen.byTestID('tab-one')!.style).toMatchObject({ flexGrow: 1, flexBasis: 0 })
    screen.press(screen.byTestID('tab-one')!)
    await screen.settle()
    expect(screen.byTestID('tab-one')!.props.accessibilityState).toEqual({ selected: true })
    expect(screen.mutationErrors).toEqual([])
  }
  finally { screen.unmount() }
})

it('keeps a style that spreads a value of the screen', async () => {
  const { code } = await compileNativeScreen(`<script client>
const theme = state({ cta: { backgroundColor: '#4a52d6' } })
const plain = { opacity: 0.5 }
</script>
<View>
  <View testID="call" :style="{ ...theme().cta, borderRadius: 8 }" />
  <View testID="name" :style="{ ...plain, borderRadius: 8 }" />
  <Button testID="recolor" title="Recolor" @click="theme.set({ cta: { backgroundColor: '#242b75' } })" />
</View>`, { minify: true })
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  try {
    await screen.settle()
    expect(screen.byTestID('call')!.style).toEqual({ backgroundColor: '#4a52d6', borderRadius: 8 })
    expect(screen.byTestID('name')!.style).toEqual({ opacity: 0.5, borderRadius: 8 })
    screen.press(screen.byTestID('recolor')!)
    await screen.settle()
    expect(screen.byTestID('call')!.style).toEqual({ backgroundColor: '#242b75', borderRadius: 8 })
  }
  finally { screen.unmount() }
})

it('binds a row whose loop variable has the name of a prop', async () => {
  const theme = app().appearance.desktopTheme('light', null)
  const { code } = await compileNativeScreen(`<script client>
const theme = ${JSON.stringify(theme)}
const items = state([{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }])
const chosen = state('')
</script>
<View>
  <DesktopNavItem :for="item in items()" :key="item.id" :item="item" :theme="theme" @select="chosen.set(item.id)" />
  <Text testID="chosen" :text="'Chose ' + chosen()" />
  <Button testID="rename" title="Rename" @click="items.set(items().map(item => ({ ...item, label: item.label + '!' })))" />
</View>`, { minify: true })
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  try {
    await screen.settle()
    expect(screen.byTestID('nav-a')!.props.accessibilityLabel).toBe('Alpha')
    // A long name is cut off in the row, so the whole of it is in the tooltip.
    expect(screen.byTestID('nav-a')!.props.tooltip).toBe('Alpha')
    screen.press(screen.byTestID('nav-b')!)
    screen.press(screen.byTestID('rename')!)
    await screen.settle()
    expect(screen.texts()).toEqual(expect.arrayContaining(['Alpha!', 'Beta!', 'Chose b']))
    expect(screen.byTestID('nav-a')!.props.tooltip).toBe('Alpha!')
    expect(screen.mutationErrors).toEqual([])
  }
  finally { screen.unmount() }
})

it('makes a sidebar item a button, so Tab and VoiceOver reach it', async () => {
  const { code } = await compileNativeScreen(`<script client>
const opened = state('')
</script>
<DesktopWindow><DesktopLayout>
  <DesktopSidebar>
    <DesktopSidebarList>
      <DesktopSidebarItem testID="row" @click="opened.set('realtime')"><DesktopSidebarLabel :text="'Realtime'" /></DesktopSidebarItem>
      <DesktopSidebarItem testID="named" accessibilityLabel="Realtime, 37 live" @click="opened.set('live')"><DesktopSidebarLabel :text="'Realtime'" /></DesktopSidebarItem>
    </DesktopSidebarList>
  </DesktopSidebar>
</DesktopLayout></DesktopWindow>`, { minify: true })
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  try {
    await screen.settle()
    expect(screen.byTestID('row')!.props.accessibilityRole).toBe('button')
    expect(screen.byTestID('named')!.props).toMatchObject({ accessibilityRole: 'button', accessibilityLabel: 'Realtime, 37 live' })
    expect(screen.mutationErrors).toEqual([])
  }
  finally { screen.unmount() }
})
