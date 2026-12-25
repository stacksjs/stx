import { describe, expect, it } from 'bun:test'
import { mapToNativeComponent } from '../../src/native/compiler/component-mapping'
import { DESKTOP_PALETTES, terminalPaletteFor } from '../../src/native/desktop'
import { NATIVE_EVENT_NAMES } from '../../src/native/event-names'
import { NATIVE_BOOLEAN_PROPS, nativePropName } from '../../src/native/prop-names'

describe('STX universal Terminal primitive & palette helper', () => {
  it('maps terminal tags, props, and events cleanly to the native IR contract', () => {
    expect(mapToNativeComponent('Terminal')).toBe('Terminal')
    expect(mapToNativeComponent('terminal')).toBe('Terminal')
    expect(mapToNativeComponent('NativeTerminal')).toBe('Terminal')

    expect(nativePropName('session-id', 'Terminal')).toBe('sessionId')
    expect(nativePropName('host-id', 'Terminal')).toBe('hostId')
    expect(nativePropName('font-size', 'Terminal')).toBe('fontSize')
    expect(nativePropName('option-as-meta', 'Terminal')).toBe('optionAsMeta')
    expect(nativePropName('mouse-tracking', 'Terminal')).toBe('mouseTracking')
    expect(nativePropName('search-query', 'Terminal')).toBe('searchQuery')
    expect(NATIVE_BOOLEAN_PROPS.has('focused')).toBe(true)
    expect(NATIVE_BOOLEAN_PROPS.has('mouseTracking')).toBe(true)

    expect(NATIVE_EVENT_NAMES['terminal-input']).toBe('onTerminalInput')
    expect(NATIVE_EVENT_NAMES['terminal-key']).toBe('onTerminalKey')
    expect(NATIVE_EVENT_NAMES['terminal-paste']).toBe('onTerminalPaste')
    expect(NATIVE_EVENT_NAMES['terminal-resize']).toBe('onTerminalResize')
    expect(NATIVE_EVENT_NAMES['terminal-mouse']).toBe('onTerminalMouse')
    expect(NATIVE_EVENT_NAMES['terminal-focus']).toBe('onTerminalFocus')
    expect(NATIVE_EVENT_NAMES['file-drop']).toBe('onFileDrop')
    expect(NATIVE_EVENT_NAMES['open-url']).toBe('onOpenUrl')
    expect(NATIVE_EVENT_NAMES['scroll-state']).toBe('onScrollState')
  })

  it('resolves complete 16-color ANSI terminal palettes for all 41 Rex themes', () => {
    expect(DESKTOP_PALETTES.length).toBeGreaterThanOrEqual(41)
    for (const p of DESKTOP_PALETTES) {
      const tp = terminalPaletteFor(p.appearance, p.id)
      expect(tp.background).toBe(p.backgroundHex)
      expect(tp.foreground).toBe(p.foregroundHex)
      expect(tp.cursor).toBe(p.cursorHex)
      expect(tp.ansi.length).toBe(16)
    }
    const fallback = terminalPaletteFor('dark', 'non-existent-theme')
    expect(fallback.background.startsWith('#')).toBe(true)
    expect(fallback.ansi.length).toBe(16)
  })
})
