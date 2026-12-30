import { afterEach, describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { compileNativeScreen, mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'

afterEach(unmountAllNativeScreens)

describe('native first RENDER sends hydrated host snapshot (#2384)', () => {
  it('excludes :if-false subtrees from the first RENDER and avoids initial removeNode churn', async () => {
    const { code } = await compileNativeScreen(`
      <script client>
        const showHidden = state(false)
        const label = state('Ready')
        window.probe = { showHidden, label }
      </script>
      <View testID="root">
        <Text testID="title" :text="label()" />
        <View :if="showHidden()" testID="gated-wrapper">
          <Text testID="gated-child">Never on first frame</Text>
          <View testID="gated-nested"><Text>Deep hidden child</Text></View>
        </View>
      </View>
    `)

    const screen = mountNativeScreen(code, 'Screen', { platform: 'macos', capabilities: ['desktop'] })
    await screen.settle()

    const firstRender = screen.messages.find(message => message.type === 'RENDER')
    expect(firstRender).toBeDefined()
    const renderJson = JSON.stringify(firstRender!.payload.document)

    // Hydrated value is present directly in the first RENDER
    expect(renderJson).toContain('Ready')
    // False :if subtree is absent from the first RENDER document
    expect(renderJson).not.toContain('gated-wrapper')
    expect(renderJson).not.toContain('gated-child')
    expect(renderJson).not.toContain('Never on first frame')

    // No initial removeNode mutations for the gated subtree
    const initialRemoveOps = screen.messages
      .filter(message => message.type === 'MUTATE')
      .flatMap(message => message.payload?.operations ?? [])
      .filter((op: { op?: string }) => op.op === 'removeNode')
    expect(initialRemoveOps).toEqual([])

    // Toggling the signal true later inserts the subtree cleanly via MUTATE
    screen.context.probe.showHidden.set(true)
    await screen.settle()
    expect(screen.byTestID('gated-wrapper')).toBeDefined()
    expect(screen.byTestID('gated-child')).toBeDefined()
    expect(screen.mutationErrors).toEqual([])
  })

  it('keeps deferred <SettingsPane defer> bodies out of the very first RENDER frame (#2384, #2382)', async () => {
    const settingsDir = resolve(import.meta.dir, '../../../components/src/ui/settings')
    const { code } = await compileNativeScreen(`
      @import('SettingsWindow', '${settingsDir}/SettingsWindow.stx')
      @import('SettingsSidebarGroup', '${settingsDir}/SettingsSidebarGroup.stx')
      @import('SettingsSidebarItem', '${settingsDir}/SettingsSidebarItem.stx')
      @import('SettingsPane', '${settingsDir}/SettingsPane.stx')
      <SettingsWindow id="prefs" title="Settings">
        <template #sidebar>
          <SettingsSidebarGroup>
            <SettingsSidebarItem id="general" label="General" symbol="gearshape.fill" />
            <SettingsSidebarItem id="themes" label="Themes" symbol="paintbrush.fill" />
          </SettingsSidebarGroup>
        </template>
        <SettingsPane id="general" title="General" active>
          <Text testID="general-body">General body</Text>
        </SettingsPane>
        <SettingsPane id="themes" title="Themes" defer>
          <View testID="heavy-themes-gallery">
            <Text testID="swatch-marker">Swatch Gallery</Text>
          </View>
        </SettingsPane>
      </SettingsWindow>
    `)

    const screen = mountNativeScreen(code, 'Screen', { platform: 'macos', capabilities: ['desktop'] })
    await screen.settle()

    const firstRender = screen.messages.find(message => message.type === 'RENDER')
    expect(firstRender).toBeDefined()
    const renderJson = JSON.stringify(firstRender!.payload.document)
    expect(renderJson).toContain('general-body')
    expect(renderJson).not.toContain('heavy-themes-gallery')
    expect(renderJson).not.toContain('swatch-marker')
    expect(screen.mutationErrors).toEqual([])
  }, 30_000)
})
