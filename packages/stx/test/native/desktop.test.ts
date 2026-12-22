import { describe, expect, it } from 'bun:test'
import {
  createDesktopAppearance,
  createDesktopSurfaceTheme,
  createDesktopTheme,
  DESKTOP_PALETTES,
  desktopThemeCssVariables,
  paletteFor,
  sidebarIconColor,
  sidebarIconTile,
  themeOptions,
  themeSwatches,
} from '../../src/native/desktop'

describe('shared Rex desktop theme catalog', () => {
  it('ships all 41 Rex presets (14 light, 27 dark) with valid Display P3 channels', () => {
    const light = themeOptions('light')
    const dark = themeOptions('dark')
    expect(DESKTOP_PALETTES).toHaveLength(41)
    expect(light).toHaveLength(14)
    expect(dark).toHaveLength(27)
    expect(new Set([...light, ...dark].map(o => o.value)).size).toBe(41)

    for (const scheme of ['light', 'dark'] as const) {
      for (const option of themeOptions(scheme)) {
        const p = paletteFor(scheme, option.value)
        expect(p.id).toBe(option.value)
        expect(p.name).toBe(option.label)
        expect(p.appearance).toBe(scheme)
        const theme = createDesktopSurfaceTheme(scheme, p)
        for (const style of [theme.canvas, theme.pane, theme.selection, theme.primary, theme.card]) {
          expect(style.backgroundColor).toMatch(/^color\(display-p3 [\d.]+ [\d.]+ [\d.]+( \/ [\d.]+)?\)$/)
        }
        expect(theme.pane.boxShadow[0]).toMatchObject({ blendMode: scheme === 'dark' ? 'plusDarker' : 'normal' })
        expect(theme.plain.boxShadow).toEqual([])
      }
    }
  })

  it('supports distinct per-app defaults, persistence, cross-window sync and safe fallback', () => {
    const store = new Map<string, string>()
    const sent: Array<{ type: string, scheme: string, id: string }> = []
    const appearance = createDesktopAppearance({
      storagePrefix: 'bughq',
      defaults: { light: 'terracotta-noon', dark: 'oxblood-library' },
      readStorage: key => store.get(key) ?? null,
      writeStorage: (key, value) => { store.set(key, value) },
      notifyOtherWindows: msg => sent.push(msg),
    })

    expect(appearance.selectedTheme('light')).toBe('terracotta-noon')
    expect(appearance.selectedTheme('dark')).toBe('oxblood-library')

    // Missing or cross-scheme IDs fall back to the app's own default without throwing
    expect(appearance.paletteFor('light', 'missing').id).toBe('terracotta-noon')
    expect(appearance.paletteFor('light', 'oxblood-library').id).toBe('terracotta-noon')
    expect(appearance.paletteFor('dark', 'terracotta-noon').id).toBe('oxblood-library')

    // Selecting persists and broadcasts full interface state
    expect(appearance.selectTheme('dark', 'cinder-peak')).toBe('cinder-peak')
    expect(appearance.selectedTheme('dark')).toBe('cinder-peak')
    expect(sent[0]).toMatchObject({ type: 'bughq:theme', scheme: 'dark', id: 'cinder-peak', iconMode: 'theme', appearanceMode: 'system', shortcutHintMode: 'command', sidebarPosition: 'left', tintWindow: true, compactSidebar: false, extendedPalette: false })
    expect(appearance.selectExtendedPalette(true)).toBe(true)
    expect(appearance.selectedExtendedPalette()).toBe(true)
    expect(appearance.selectShortcutHintMode('always')).toBe('always')
    expect(appearance.selectedShortcutHintMode()).toBe('always')
    expect(appearance.selectSidebarPosition('right')).toBe('right')
    expect(appearance.selectedSidebarPosition()).toBe('right')
    expect(appearance.selectCompactSidebar(true)).toBe(true)
    expect(appearance.selectedCompactSidebar()).toBe(true)
    expect(appearance.selectTintWindow(false)).toBe(false)
    expect(appearance.selectedTintWindow()).toBe(false)
    expect(appearance.themeSwatches('light')[0]?.id).toBe('terracotta-noon')
    expect(appearance.themeSwatches('light')[0]?.ansi).toHaveLength(8)
    expect(themeSwatches('dark')).toHaveLength(27)

    // Invalid selection normalizes to default
    expect(appearance.selectTheme('dark', 'non-existent')).toBe('oxblood-library')
    expect(appearance.selectedTheme('dark')).toBe('oxblood-library')

    // Sidebar icons match the active theme by default, share colors when themes match,
    // and support explicit rex-green and monochrome modes
    const path = 'M12 10h16v14H12z'
    const bugLightIcon = appearance.sidebarIconUri(path, 'light', 'terracotta-noon')
    const analyticsLightIcon = appearance.sidebarIconUri(path, 'light', 'porcelain-morning')
    const sameThemeIcon = appearance.sidebarIconUri(path, 'light', 'terracotta-noon')
    expect(bugLightIcon.startsWith('data:image/svg+xml;base64,')).toBe(true)
    expect(bugLightIcon).toBe(sameThemeIcon)
    expect(bugLightIcon).not.toBe(analyticsLightIcon)

    expect(appearance.selectSidebarIconMode('rex-green')).toBe('rex-green')
    expect(appearance.selectedSidebarIconMode()).toBe('rex-green')
    const greenA = appearance.sidebarIconUri(path, 'dark', 'oxblood-library')
    const greenSvg = atob(greenA.replace('data:image/svg+xml;base64,', ''))
    expect(greenSvg).toContain('#7bea84')

    const themeObj = appearance.desktopTheme('light', 'terracotta-noon')
    expect(themeObj.sidebarIcon.backgroundColor).toBe('transparent')
    expect(themeObj.hairline).toBe(themeObj.strokeSubtle)
    expect(themeObj.successTint.backgroundColor).toBe(themeObj.successContainer)
    const lightTileSvg = atob(bugLightIcon.replace('data:image/svg+xml;base64,', ''))
    expect(lightTileSvg).toContain('stop-opacity="0.88"')
    expect(lightTileSvg).toContain('stroke="#fff" stroke-opacity="0.6"')
    const darkTileSvg = atob(greenA.replace('data:image/svg+xml;base64,', ''))
    expect(darkTileSvg).toContain('stop-opacity="0.74"')
  })

  it('keeps every Rex theme sidebar icon color unique and >= 3.0:1 legible on its tile', () => {
    const relLum = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16)
      const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!
    }
    const seen = new Set<string>()
    for (const p of DESKTOP_PALETTES) {
      const color = sidebarIconColor(p, 'theme')
      const key = `${p.appearance}:${color.toLowerCase()}`
      expect(seen.has(key)).toBe(false)
      seen.add(key)
      const tileMid = sidebarIconTile(p.appearance, p)
      const la = relLum(color)
      const lb = relLum(tileMid)
      const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
      expect(ratio).toBeGreaterThanOrEqual(3.5)
    }
  })

  it('generates CSS variables matching both desktop and macOS Settings tokens', () => {
    const vars = desktopThemeCssVariables('dark', 'oxblood-library')
    expect(vars['--stx-desktop-bg-hex']).toBe('#191012')
    expect(vars['--stx-mac-window']).toMatch(/^color\(display-p3 /)
    expect(vars['--stx-mac-accent']).toMatch(/^color\(display-p3 /)
    expect(vars['--stx-desktop-canvas']).toContain('/ 0.72)')
  })

  it('keeps createDesktopTheme backward compatible with custom 6-color palettes', () => {
    const theme = createDesktopTheme('dark', {
      terminalBackground: '#10151c',
      surfaceRaised: '#1c2430',
      content: '#c2cedb',
      contentSecondary: '#7b8a9b',
      controlHover: '#ffffff14',
      controlPressed: '#ffffff20',
    })
    expect(theme.canvas.backgroundColor).toBe('#10151cb8')
    expect(theme.pane.backgroundColor).toBe('#10151ce0')
  })
})
