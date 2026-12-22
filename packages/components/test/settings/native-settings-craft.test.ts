import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SETTINGS_NATIVE } from '../../src/ui/settings/native-theme'
import { ContextMenuView } from '../../src/ui/context-menu/view'

describe('native macOS Settings vibrancy and Craft NSMenu delegation', () => {
  it('keeps SettingsWindow native sidebar transparent over NSVisualEffectView material', () => {
    expect(SETTINGS_NATIVE.sidebarMaterial).toBe('sidebar')
    expect(SETTINGS_NATIVE.sidebar).not.toContain('bg-[#f2f1f0]')
    expect(SETTINGS_NATIVE.sidebar).not.toContain('bg-[#2a2a2a]')
  })

  it('wires vibrantSidebar and native theme bindings in SettingsWindow.stx', () => {
    const src = readFileSync(resolve(import.meta.dir, '../../src/ui/settings/SettingsWindow.stx'), 'utf8')
    expect(src).toContain('export const vibrantSidebar = $bool($props.vibrantSidebar, false)')
    expect(src).toContain('data-vibrant-sidebar="true"')
    expect(src).toContain(':root[data-craft-native-sidebar] [data-stx-settings][data-presentation="window"] .stx-settings-sidebar')
    expect(src).toContain('[data-stx-settings][data-vibrant-sidebar="true"] .stx-settings-sidebar')
    expect(src).toContain('useReactiveProp(\'theme\', null)')
  })

  it('delegates Select variant="mac" to craft.menu.popup and reads native Picker values', () => {
    const src = readFileSync(resolve(import.meta.dir, '../../src/ui/select/Select.stx'), 'utf8')
    expect(src).toContain('window.craft.menu.popup')
    expect(src).toContain('positioning: \'popup\'')
    expect(src).toContain('event.nativeEvent.value')
    expect(src).toContain('@mousedown="onMacMouseDown($event)"')
    expect(src).toContain('@keydown="onMacKeyDown($event)"')
  })

  it('delegates ContextMenuView to craft.menu.popup on macOS and fires onOpen/onSelect/onClose', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const calls: any[] = []
    const events: string[] = []
    const prevCraft = (window as any).craft

    ;(window as any).craft = {
      platform: 'macos',
      menu: {
        async popup(options: any) {
          calls.push(options)
          return 'copy'
        },
      },
    }

    try {
      const view = new ContextMenuView(root, {
        apple: true,
        items: [
          { id: 'copy', label: 'Copy', shortcut: 'cmd+c' },
          { separator: true },
          { id: 'delete', label: 'Delete', danger: true },
        ],
      }, {
        onOpen: () => events.push('open'),
        onSelect: detail => events.push(`select:${detail.id}`),
        onClose: detail => events.push(`close:${detail.reason}`),
      })

      expect(view.open({ x: 120, y: 80 })).toBe(true)
      await Promise.resolve()
      await Promise.resolve()

      expect(calls).toHaveLength(1)
      expect(calls[0].positioning).toBe('context')
      expect(calls[0].x).toBe(120)
      expect(calls[0].y).toBe(80)
      expect(calls[0].items).toHaveLength(3)
      expect(calls[0].items[0]).toMatchObject({ id: 'copy', label: 'Copy', enabled: true })
      expect(calls[0].items[1]).toMatchObject({ type: 'separator', separator: true })
      expect(calls[0].items[2]).toMatchObject({ id: 'delete', label: 'Delete', enabled: true, danger: true })
      expect(events).toEqual(['open', 'select:copy', 'close:select'])
      expect(view.isOpen).toBe(false)
      view.destroy()
    }
    finally {
      ;(window as any).craft = prevCraft
      root.remove()
    }
  })

  it('auto-detects Craft macOS platform, supports submenus/checked/disabled items, and cancels stale popups on close', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const calls: any[] = []
    const events: string[] = []
    const resolvers: Array<(value: string | null) => void> = []
    const prevCraft = (window as any).craft

    ;(window as any).craft = {
      platform: 'macos',
      menu: {
        popup(options: any) {
          calls.push(options)
          return new Promise<string | null>(resolve => resolvers.push(resolve))
        },
      },
    }

    try {
      // Notice `apple` is omitted — `window.craft.platform === 'macos'` enables native delegation automatically.
      const view = new ContextMenuView(root, {
        items: [
          { id: 'bold', label: 'Bold', checked: true },
          { id: 'locked', label: 'Locked', disabled: true },
          {
            id: 'share',
            label: 'Share',
            children: [
              { id: 'airdrop', label: 'AirDrop' },
            ],
          },
        ],
      }, {
        onOpen: () => events.push('open'),
        onSelect: detail => events.push(`select:${detail.id}`),
        onClose: detail => events.push(`close:${detail.reason}`),
      })

      expect(view.open({ x: 10, y: 20 })).toBe(true)
      expect(view.isOpen).toBe(true)
      expect(calls[0].items[0]).toMatchObject({ id: 'bold', checked: true, enabled: true })
      expect(calls[0].items[1]).toMatchObject({ id: 'locked', enabled: false })
      expect(calls[0].items[2]).toMatchObject({
        id: 'share',
        type: 'submenu',
        submenu: [{ id: 'airdrop', label: 'AirDrop', enabled: true }],
      })

      // Closing before the host resolves invalidates the stale callback.
      view.close('api', false)
      expect(view.isOpen).toBe(false)
      resolvers[0]('airdrop')
      await Promise.resolve()
      await Promise.resolve()
      expect(events).toEqual(['open', 'close:api'])

      // Re-opening and receiving a disabled item ID ignores selection and closes as outside.
      expect(view.open({ x: 30, y: 40 })).toBe(true)
      resolvers[1]('locked')
      await Promise.resolve()
      await Promise.resolve()
      expect(view.isOpen).toBe(false)
      expect(events).toEqual(['open', 'close:api', 'open', 'close:outside'])

      // Choosing a nested submenu item fires onSelect with the nested item and path.
      expect(view.open({ x: 50, y: 60 })).toBe(true)
      resolvers[2]('airdrop')
      await Promise.resolve()
      await Promise.resolve()
      expect(events).toEqual(['open', 'close:api', 'open', 'close:outside', 'open', 'select:airdrop', 'close:select'])
      view.destroy()
    }
    finally {
      ;(window as any).craft = prevCraft
      root.remove()
    }
  })

  it('preserves DOM fallback in ContextMenuView when craft.menu.popup is absent', () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const prevCraft = (window as any).craft
    delete (window as any).craft
    try {
      const view = new ContextMenuView(root, {
        apple: true,
        items: [{ id: 'inspect', label: 'Inspect' }],
      })
      expect(view.open({ x: 40, y: 50 })).toBe(true)
      expect(view.isOpen).toBe(true)
      expect(root.querySelector('[data-menu-id="inspect"]')).not.toBeNull()
      view.destroy()
    }
    finally {
      ;(window as any).craft = prevCraft
      root.remove()
    }
  })
})
