import { describe, expect, it } from 'bun:test'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { compileSharedScreenBundle } from '../../src/native/compiler/bundle'
import { mountNativeScreen, type NativeScreenOptions } from '../../src/native/testing'
import { createTempDir } from '../../src/temp-dir'

/**
 * The app-frame components (@stacksjs/components `ui/app-frame`) on a native
 * screen: one component, the layout a phone needs and the one a Mac window
 * needs, from the same props.
 */
const LIBRARY = path.join(import.meta.dir, '../../../components/src/ui/app-frame')

async function mount(source: string, options: NativeScreenOptions = {}) {
  const root = createTempDir('stx-app-frame-')
  await Bun.write(path.join(root, 'stx.config.ts'), 'export default {}')
  for (const file of readdirSync(LIBRARY).filter(name => name.endsWith('.stx')))
    await Bun.write(path.join(root, 'components', file), Bun.file(path.join(LIBRARY, file)))
  const file = path.join(root, 'Screen.stx')
  await Bun.write(file, source)
  const { code } = await compileSharedScreenBundle(file, { root })
  const screen = mountNativeScreen(code, 'Screen', options)
  await screen.settle()
  return screen
}

const sidebar = `<script client>
const rows = state([
  { label: 'Inbox', symbol: 'tray', active: true, closable: true, testId: 'row-inbox' },
  { label: 'Drafts', symbol: 'doc', closable: true, testId: 'row-drafts' },
])
const touch = useMediaQuery('(hover: none)')
const picked = state('')
window.probe = { rows, picked }
</script>
<View>
  <SidebarRow :for="row in rows()" :key="row.testId" :item="row" :theme="{ tint: '#11143f', activeBackground: '#ffffff', touch: touch() }" @select="picked.set('select ' + row.label)" @close="picked.set('close ' + row.label)" @rename="picked.set('rename ' + $event)" />
  <Text>{{ picked() }}</Text>
</View>`

describe('SidebarRow', () => {
  it("draws Arc's 40pt rows for a pointer, with the close button only under it", async () => {
    const screen = await mount(sidebar, { platform: 'macos', viewportWidth: 1280 })
    expect(screen.texts()).toEqual(expect.arrayContaining(['Inbox', 'Drafts']))
    const inbox = screen.byTestID('row-inbox')!
    expect(inbox.style).toMatchObject({ height: 40, backgroundColor: '#ffffff' })
    expect(screen.byTestID('row-drafts')!.style.backgroundColor).toBe('#00000000')
    expect(screen.byTestID('row-drafts-close')).toBeUndefined()
    screen.press(screen.byTestID('row-drafts')!, 'onHoverChange', { hovered: true })
    await screen.settle()
    const close = screen.byTestID('row-drafts-close')!
    screen.press(close)
    await screen.settle()
    expect(screen.texts()).toContain('close Drafts')
  })

  it('grows to the 44pt touch target on a phone and always shows its button', async () => {
    const screen = await mount(sidebar, { platform: 'ios', viewportWidth: 390 })
    expect(screen.byTestID('row-inbox')!.style.height).toBe(44)
    expect(screen.byTestID('row-drafts-close')).toBeDefined()
    screen.press(screen.byTestID('row-drafts')!)
    await screen.settle()
    expect(screen.texts()).toContain('select Drafts')
  })

  it('renames in place and hands back the new text', async () => {
    const screen = await mount(sidebar, { platform: 'macos', viewportWidth: 1280 })
    screen.context.probe.rows.set([{ label: 'Inbox', editing: true, testId: 'row-inbox' }])
    await screen.settle()
    const field = screen.byTestID('row-inbox-rename')!
    screen.type(field, 'Later')
    screen.press(field, 'onSubmitEditing', { text: 'Later' })
    await screen.settle()
    expect(screen.texts()).toContain('rename Later')
  })
})

describe('TileGrid', () => {
  it('fills rows of four and keeps a short last row the same width', async () => {
    const screen = await mount(`<script client>
const tiles = Array.from({ length: 6 }, (_, i) => ({ id: 't' + i, symbol: 'globe', active: i === 0, testId: 'tile-' + i }))
const picked = state('')
</script><View><TileGrid :items="tiles" @select="picked.set($event)" /><Text>{{ 'picked ' + picked() }}</Text></View>`, { platform: 'macos', viewportWidth: 1280 })
    const tiles = screen.all().filter(node => String(node.props.testID ?? '').startsWith('tile-'))
    expect(tiles.length).toBe(6)
    // Two rows of four cells: six tiles and two empty cells holding the width.
    const cells = screen.all().filter(node => node.type === 'View' && node.style?.flex === 1 || node.style?.flexGrow === 1)
    expect(cells.length).toBeGreaterThanOrEqual(8)
    expect(screen.byTestID('tile-0')!.style.height).toBe(47)
    screen.press(screen.byTestID('tile-4')!)
    await screen.settle()
    expect(screen.texts()).toContain('picked t4')
  })
})

describe('AddressField and CommandBar', () => {
  const field = `<script client>const opened = state(0)</script><View><AddressField text="example.com" :controls="true" @open="opened.set(opened() + 1)" /><Text>{{ 'opened ' + opened() }}</Text></View>`

  it("keeps the field's buttons for the pointer on a Mac", async () => {
    const screen = await mount(field, { platform: 'macos', viewportWidth: 1280 })
    expect(screen.byTestID('address-copy')).toBeUndefined()
    screen.press(screen.byTestID('address')!, 'onHoverChange', { hovered: true })
    await screen.settle()
    expect(screen.byTestID('address-copy')).toBeDefined()
    expect(screen.byTestID('site-controls')).toBeDefined()
  })

  it('shows them on a phone, which has no pointer', async () => {
    const screen = await mount(field, { platform: 'ios', viewportWidth: 390 })
    expect(screen.byTestID('address-copy')).toBeDefined()
    screen.press(screen.byTestID('address')!)
    await screen.settle()
    expect(screen.texts()).toContain('opened 1')
  })

  const bar = `<script client>const picked = state(-1)
const results = [{ key: 'a', title: 'Alpha', detail: 'Switch to Tab' }, { key: 'b', title: 'Beta', symbol: 'clock' }]</script>
<View><CommandBar value="al" :results="results" :highlighted="0" @pick="picked.set($event)" /><Text>{{ 'picked ' + picked() }}</Text></View>`

  it('is 680pt in a window and the full width on a phone', async () => {
    const wide = await mount(bar, { platform: 'macos', viewportWidth: 1280 })
    expect(wide.texts()).toEqual(expect.arrayContaining(['Alpha', 'Beta', 'Switch to Tab']))
    const panelWidth = (screen: Awaited<ReturnType<typeof mount>>) => screen.all().find(node => node.props.material === 'hud')?.style.width
    expect(panelWidth(wide)).toBe(680)
    wide.press(wide.byTestID('result-1')!)
    await wide.settle()
    expect(wide.texts()).toContain('picked 1')
    const phone = await mount(bar, { platform: 'ios', viewportWidth: 390 })
    expect(panelWidth(phone)).toBe('94%')
  })

  it('supports dark mode, subtitles, copied state, audio muting, badges, and secondary divider actions', async () => {
    const screen = await mount(`<script client>
const events = state([])
const push = label => events.set([...events(), label])
const row = { label: 'Music', symbol: 'music.note', audible: true, badge: '3', testId: 'row-music' }
const results = [{ key: 'a', title: 'Arc', subtitle: 'arc.net', detail: 'Switch to Tab' }]
</script>
<View>
  <SidebarRow :item="row" :theme="{ tint: '#eef0ff', touch: false }" @mute="push('mute')" />
  <AddressField text="arc.net" :copied="true" :ask="true" badge="125%" @ask="push('ask')" />
  <SidebarDivider action="Clear" secondary-action="Tidy" secondary-test-id="tidy-btn" test-id="clear-btn" @secondary="push('tidy')" @action="push('clear')" />
  <CommandBar value="arc" :results="results" :highlighted="0" :dark="true" />
  <FloatingPanel :dark="true" test-id="dark-panel"><Text>Panel</Text></FloatingPanel>
  <Text>{{ events().join(',') }}</Text>
</View>`, { platform: 'macos', viewportWidth: 1280 })
    expect(screen.texts()).toEqual(expect.arrayContaining(['Music', '3', 'Copied URL', 'arc.net', 'Tidy', 'Clear', 'Panel']))
    screen.press(screen.byTestID('row-music-mute')!)
    screen.press(screen.byTestID('tidy-btn')!)
    screen.press(screen.byTestID('address')!, 'onHoverChange', { hovered: true })
    await screen.settle()
    screen.press(screen.byTestID('address-ask')!)
    await screen.settle()
    expect(screen.texts()).toContain('mute,tidy,ask')
    expect(screen.byTestID('dark-panel')!.style.backgroundColor).toBe('#22242ef2')
  })

  it('resolves native Image primitives inside @stacksjs/components without hitting web Image alt validation', async () => {
    const root = createTempDir('stx-app-frame-pkg-')
    await Bun.write(path.join(root, 'stx.config.ts'), `export default { componentsDir: 'node_modules/@stacksjs/components/src/ui' }`)
    const pkgUi = path.join(root, 'node_modules/@stacksjs/components/src/ui')
    await Bun.write(path.join(root, 'node_modules/@stacksjs/components/package.json'), JSON.stringify({ name: '@stacksjs/components' }))
    await Bun.write(path.join(pkgUi, 'image/Image.stx'), Bun.file(path.join(import.meta.dir, '../../../components/src/ui/image/Image.stx')))
    await Bun.write(path.join(pkgUi, 'app-frame/SidebarRow.stx'), Bun.file(path.join(LIBRARY, 'SidebarRow.stx')))
    const file = path.join(root, 'Screen.stx')
    await Bun.write(file, `<script client>
const row = { label: 'Favicon', image: 'https://example.com/favicon.ico', testId: 'row-fav' }
</script><View><SidebarRow :item="row" :theme="{ tint: '#11143f', touch: false }" /></View>`)
    const { code } = await compileSharedScreenBundle(file, { root })
    const screen = mountNativeScreen(code, 'Screen', { platform: 'macos', viewportWidth: 1280 })
    await screen.settle()
    expect(screen.texts()).toContain('Favicon')
    expect(screen.all().some(node => node.type === 'Image')).toBe(true)
  })

  it('uses Rex-matched plain light/dark borders, shadows, and neutral ink by default', async () => {
    const screen = await mount(`<script client>
const row = { label: 'Window c46139cf', symbol: 'terminal', active: true, testId: 'plain-row' }
</script><View>
  <SidebarRow :item="row" />
  <ContentCard test-id="plain-card"><Text>Shell</Text></ContentCard>
  <ContentCard :dark="true" test-id="plain-card-dark"><Text>Dark</Text></ContentCard>
</View>`, { platform: 'macos', viewportWidth: 1280 })
    const activeRow = screen.byTestID('plain-row')!
    expect(activeRow.style).toMatchObject({
      backgroundColor: '#ffffff',
      borderWidth: 1,
      borderColor: '#0000000f',
      shadowOpacity: 0.05,
      shadowRadius: 6,
    })
    const card = screen.byTestID('plain-card')!
    expect(card.style).toMatchObject({
      backgroundColor: '#ffffff',
      borderWidth: 1,
      borderColor: '#0000000f',
      shadowOpacity: 0.06,
      shadowRadius: 8,
    })
    const darkCard = screen.byTestID('plain-card-dark')!
    expect(darkCard.style).toMatchObject({
      backgroundColor: '#1c1c1e',
      borderWidth: 1,
      borderColor: '#ffffff14',
    })
  })
})
