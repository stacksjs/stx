import { expect, it } from 'bun:test'
import { createDesktopTheme } from '../../src/native/desktop'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'

it('renders a desktop layout with an independent palette and interactive sidebar', async () => {
  const theme = createDesktopTheme('dark', {
    terminalBackground: '#141820',
    surfaceRaised: '#181f28',
    content: '#c3cdec',
    contentSecondary: '#c0c3c6',
    controlHover: '#eeeeee10',
    controlPressed: '#eeeeee22',
  })
  const { code } = await compileNativeScreen(`<script client>
const theme = ${JSON.stringify(theme)}
const title = state('Library')
const showing = state(true)
const links = [{ id: 'files', name: 'Files', symbol: 'folder' }]
</script>
<DesktopWindow testID="window">
  <DesktopLayout :style="theme.canvas">
    <DesktopSidebar testID="rail">
      <DesktopSidebarHeader testID="header"><Text>Catalog</Text></DesktopSidebarHeader>
      <DesktopSidebarList>
        <DesktopSidebarItem :for="link in links" :key="link.id" :testID="link.id" :style="title() === link.name ? theme.selection : theme.plain" @click="title.set(link.name)">
          <DesktopSidebarIcon :symbol="link.symbol" testID="symbol" />
          <DesktopSidebarLabel :text="link.name" />
        </DesktopSidebarItem>
      </DesktopSidebarList>
      <DesktopSidebarFooter testID="footer" />
    </DesktopSidebar>
    <DesktopPane testID="pane" :style="theme.pane">
      <DesktopToolbar testID="tools">
        <DesktopToolbarIcon symbol="folder" />
        <DesktopToolbarTitle testID="caption" :text="title()" />
      </DesktopToolbar>
      <DesktopPage testID="fixed" scroll="false"><Text>Details</Text></DesktopPage>
      <DesktopPage testID="page"><Text>Collection</Text></DesktopPage>
    </DesktopPane>
    <DesktopDismissLayer :if="showing()" testID="outside" @click="showing.set(false)" />
    <DesktopSidebarPopover :if="showing()" testID="popover" :style="theme.popover">
      <Text>Switch collection</Text>
    </DesktopSidebarPopover>
  </DesktopLayout>
</DesktopWindow>`, { minify: true })
  const screen = mountNativeScreen(code, 'Screen', { platform: 'macos' })
  try {
    await screen.settle()
    const node = (id: string) => screen.byTestID(id)!
    expect(node('window').props.material).toBe('header')
    expect(node('rail').style.width).toBe(240)
    expect(node('header').style.height).toBe(46)
    expect(node('footer').style.height).toBe(50)
    expect(node('tools').style.height).toBe(34)
    expect(node('files').type).toBe('Pressable')
    expect(node('symbol').props.symbol).toBe('folder')
    expect(node('fixed').type).toBe('View')
    expect(node('page').type).toBe('ScrollView')
    expect(node('pane').style.boxShadow?.[0]?.blendMode).toBe('plusDarker')
    expect(node('files').style.boxShadow).toEqual([])
    expect(screen.texts()).toContain('Library')
    expect(node('outside').style).toMatchObject({ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 10 })
    expect(node('popover').style).toMatchObject({ position: 'absolute', top: 78, left: 10, width: 220, zIndex: 20, backgroundColor: '#181f28' })
    expect(screen.texts()).toContain('Switch collection')
    screen.press(node('outside'))
    await screen.settle()
    expect(screen.texts()).not.toContain('Switch collection')
    screen.press(node('files'))
    await screen.settle()
    expect(screen.texts()).not.toContain('Library')
    expect(node('files').style.boxShadow).toEqual(theme.selection.boxShadow)
  }
  finally { screen.unmount() }
})
