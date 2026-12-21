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
      expect(events).toEqual(['open', 'select:copy', 'close:select'])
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
