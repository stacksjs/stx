import { afterEach, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { compileNativeScreen, mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'

afterEach(unmountAllNativeScreens)

for (const initial of ['channels', 'missing', '']) {
  it(`selects the initial native pane before emitting or updating the model (${initial || 'none'}, #2293)`, async () => {
    const directory = resolve(import.meta.dir, '../../../components/src/ui/settings')
    const { code } = await compileNativeScreen(`
      @import('SettingsWindow', '${directory}/SettingsWindow.stx')
      @import('SettingsSidebarItem', '${directory}/SettingsSidebarItem.stx')
      @import('SettingsPane', '${directory}/SettingsPane.stx')
      <script client>
        const pane = state('general')
        const heard = []
        window.probe = { pane, heard }
      </script>
      <SettingsWindow storageKey="initial" initialPane="${initial}" v-model:pane="pane" @pane="heard.push($event.id)">
        <template #sidebar>
          <SettingsSidebarItem id="general" label="General" />
          <SettingsSidebarItem id="channels" label="Channels" />
        </template>
        <SettingsPane id="general"><Text>General</Text></SettingsPane>
        <SettingsPane id="channels"><Text>Channels</Text></SettingsPane>
      </SettingsWindow>`)
    const screen = mountNativeScreen(code, 'Screen', {
      platform: 'macos', capabilities: ['desktop', 'storage'],
      storage: { 'stx.localStorage:stx:settings:initial': 'general' },
    })
    await screen.settle()
    const expected = initial === 'channels' ? 'channels' : 'general'
    expect(screen.context.probe.heard).toEqual([expected])
    expect(screen.context.probe.pane()).toBe(expected)
    expect(screen.stored['stx.localStorage:stx:settings:initial']).toBe(expected)
    expect(screen.all().filter(node => node.props['data-settings-pane'] && node.style.display !== 'none').map(node => node.props['data-settings-pane'])).toEqual([expected])
    const other = expected === 'general' ? 'channels' : 'general'
    const item = screen.find(node => node.props['data-settings-item'] === other)!
    screen.press(item)
    await screen.settle()
    expect(screen.context.probe.pane()).toBe(other)
    expect(screen.context.probe.heard).toEqual([expected, other])
  })
}
