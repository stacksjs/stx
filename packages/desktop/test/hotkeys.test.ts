import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import {
  formatShortcut,
  getRegisteredHotkeys,
  parseShortcut,
  registerHotkey,
  unregisterAllHotkeys,
  unregisterHotkey,
} from '../src/hotkeys'

interface CraftHotkeysBridge {
  hotkeys?: {
    register?: (id: string, shortcut: string) => Promise<void> | void
    unregister?: (id: string) => Promise<void> | void
  }
}

function setCraftBridge(bridge: CraftHotkeysBridge | undefined): void {
  const win = window as unknown as { craft?: CraftHotkeysBridge }
  if (bridge === undefined)
    delete win.craft
  else
    win.craft = bridge
}

function createKeyEvent(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  // very-happy-dom aliases KeyboardEvent to VirtualEvent, which does not copy
  // KeyboardEventInit fields onto the instance, so assign them explicitly.
  Object.assign(event, {
    key: init.key ?? '',
    code: init.code ?? '',
    metaKey: Boolean(init.metaKey),
    ctrlKey: Boolean(init.ctrlKey),
    shiftKey: Boolean(init.shiftKey),
    altKey: Boolean(init.altKey),
  })
  return event
}

function dispatchKey(init: KeyboardEventInit): KeyboardEvent {
  const event = createKeyEvent(init)
  document.dispatchEvent(event)
  return event
}

afterEach(() => {
  unregisterAllHotkeys()
  setCraftBridge(undefined)
})

// =============================================================================
// 1. parseShortcut
// =============================================================================

describe('parseShortcut', () => {
  test('parses all Meta/Command modifier aliases', () => {
    for (const alias of ['cmd', 'command', 'meta', '⌘', 'CMD', 'Command', 'META']) {
      expect(parseShortcut(`${alias}+k`)).toEqual({
        key: 'k',
        meta: true,
        ctrl: false,
        shift: false,
        alt: false,
      })
    }
  })

  test('parses all Control modifier aliases', () => {
    for (const alias of ['ctrl', 'control', '⌃', 'CTRL', 'Control']) {
      expect(parseShortcut(`${alias}+c`)).toEqual({
        key: 'c',
        meta: false,
        ctrl: true,
        shift: false,
        alt: false,
      })
    }
  })

  test('parses all Shift modifier aliases', () => {
    for (const alias of ['shift', '⇧', 'SHIFT', 'Shift']) {
      expect(parseShortcut(`${alias}+a`)).toEqual({
        key: 'a',
        meta: false,
        ctrl: false,
        shift: true,
        alt: false,
      })
    }
  })

  test('parses all Alt/Option modifier aliases', () => {
    for (const alias of ['alt', 'option', 'opt', '⌥', 'ALT', 'Option', 'OPT']) {
      expect(parseShortcut(`${alias}+x`)).toEqual({
        key: 'x',
        meta: false,
        ctrl: false,
        shift: false,
        alt: true,
      })
    }
  })

  test('resolves cmdorctrl and commandorcontrol based on platform', () => {
    const isDarwin = process.platform === 'darwin'
    for (const alias of ['CmdOrCtrl', 'cmdorctrl', 'CommandOrControl', 'COMMANDORCONTROL']) {
      const parsed = parseShortcut(`${alias}+S`)
      expect(parsed).toEqual({
        key: 's',
        meta: isDarwin,
        ctrl: !isDarwin,
        shift: false,
        alt: false,
      })
    }
  })

  test('handles extra whitespace, mixed case, duplicate modifiers, and empty string', () => {
    expect(parseShortcut('  Cmd  +  Shift +  K  ')).toEqual({
      key: 'k',
      meta: true,
      ctrl: false,
      shift: true,
      alt: false,
    })

    expect(parseShortcut('cTrL+aLt+ShIfT+mEtA+EnTeR')).toEqual({
      key: 'enter',
      meta: true,
      ctrl: true,
      shift: true,
      alt: true,
    })

    expect(parseShortcut('Cmd+Command+Meta+⌘+Shift+⇧+p')).toEqual({
      key: 'p',
      meta: true,
      ctrl: false,
      shift: true,
      alt: false,
    })

    expect(parseShortcut('')).toEqual({
      key: '',
      meta: false,
      ctrl: false,
      shift: false,
      alt: false,
    })
  })

  test('parses standalone key without modifiers and lets last non-modifier token win', () => {
    expect(parseShortcut('Escape')).toEqual({
      key: 'escape',
      meta: false,
      ctrl: false,
      shift: false,
      alt: false,
    })

    expect(parseShortcut('Ctrl+A+B')).toEqual({
      key: 'b',
      meta: false,
      ctrl: true,
      shift: false,
      alt: false,
    })

    // Plus key as target (standalone or with modifiers)
    expect(parseShortcut('+')).toEqual({
      key: '+',
      meta: false,
      ctrl: false,
      shift: false,
      alt: false,
    })
    expect(parseShortcut('Cmd++')).toEqual({
      key: '+',
      meta: true,
      ctrl: false,
      shift: false,
      alt: false,
    })
    expect(parseShortcut('Ctrl + Shift + +')).toEqual({
      key: '+',
      meta: false,
      ctrl: true,
      shift: true,
      alt: false,
    })
  })
})

// =============================================================================
// 2. formatShortcut
// =============================================================================

describe('formatShortcut', () => {
  test('formats all modifiers in canonical ⌃⌥⇧⌘ order with uppercased key', () => {
    const parsed = parseShortcut('Cmd+Shift+Alt+Ctrl+k')
    expect(formatShortcut(parsed)).toBe('⌃⌥⇧⌘K')
  })

  test('formats subsets of modifiers and key-only shortcuts', () => {
    expect(formatShortcut(parseShortcut('Cmd+Shift+p'))).toBe('⇧⌘P')
    expect(formatShortcut(parseShortcut('Ctrl+Alt+Delete'))).toBe('⌃⌥DELETE')
    expect(formatShortcut(parseShortcut('Escape'))).toBe('ESCAPE')
    expect(formatShortcut(parseShortcut(''))).toBe('')
  })
})

// =============================================================================
// 3. Registration, Dispatch, Isolation, Bridge & Listener Lifecycle
// =============================================================================

describe('registerHotkey and keydown dispatch', () => {
  test('matches keydown by event.key case-insensitively', () => {
    const handler = mock(() => {})
    registerHotkey('Cmd+K', handler)

    dispatchKey({ key: 'K', code: 'KeyK', metaKey: true })
    expect(handler).toHaveBeenCalledTimes(1)

    dispatchKey({ key: 'k', code: 'KeyK', metaKey: true })
    expect(handler).toHaveBeenCalledTimes(2)
  })

  test('matches keydown by event.code (e.g. KeyK) when event.key differs due to Option/Alt layout', () => {
    const handler = mock(() => {})
    registerHotkey('Alt+K', handler)

    // On macOS Option+K produces '˚' as event.key while event.code is still 'KeyK'
    dispatchKey({ key: '˚', code: 'KeyK', altKey: true })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  test('matches Space shortcut against spacebar events and ignores events missing code or modifier-only shortcuts', () => {
    const spaceHandler = mock(() => {})
    const plusHandler = mock(() => {})
    const modOnlyHandler = mock(() => {})
    registerHotkey('Cmd+Space', spaceHandler)
    registerHotkey('Cmd++', plusHandler)
    registerHotkey('Cmd', modOnlyHandler)

    dispatchKey({ key: ' ', code: 'Space', metaKey: true })
    expect(spaceHandler).toHaveBeenCalledTimes(1)

    dispatchKey({ key: '+', code: 'Equal', metaKey: true })
    expect(plusHandler).toHaveBeenCalledTimes(1)

    // Modifier-only shortcut with empty key must not match empty-key events
    dispatchKey({ key: '', code: '', metaKey: true })
    expect(modOnlyHandler).not.toHaveBeenCalled()

    // Synthetic event with undefined code/modifiers must not throw
    const bare = new KeyboardEvent('keydown', { bubbles: true, cancelable: true })
    expect(() => document.dispatchEvent(bare)).not.toThrow()
  })

  test('rejects events when any modifier is missing or an extra modifier is held', () => {
    const handler = mock(() => {})
    registerHotkey('Cmd+Shift+P', handler)

    // Missing shift
    dispatchKey({ key: 'p', code: 'KeyP', metaKey: true, shiftKey: false })
    // Missing meta
    dispatchKey({ key: 'p', code: 'KeyP', metaKey: false, shiftKey: true })
    // Extra ctrl
    dispatchKey({ key: 'p', code: 'KeyP', metaKey: true, shiftKey: true, ctrlKey: true })
    // Extra alt
    dispatchKey({ key: 'p', code: 'KeyP', metaKey: true, shiftKey: true, altKey: true })
    // Wrong key
    dispatchKey({ key: 'o', code: 'KeyO', metaKey: true, shiftKey: true })

    expect(handler).not.toHaveBeenCalled()

    // Exact match fires
    dispatchKey({ key: 'p', code: 'KeyP', metaKey: true, shiftKey: true })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  test('calls preventDefault and stopPropagation on match and leaves non-matching events untouched', () => {
    registerHotkey('Ctrl+S', () => {})

    const nonMatch = createKeyEvent({ key: 'a', code: 'KeyA', ctrlKey: true })
    const nonMatchPrevent = spyOn(nonMatch, 'preventDefault')
    const nonMatchStop = spyOn(nonMatch, 'stopPropagation')
    document.dispatchEvent(nonMatch)
    expect(nonMatchPrevent).not.toHaveBeenCalled()
    expect(nonMatchStop).not.toHaveBeenCalled()

    const match = createKeyEvent({ key: 's', code: 'KeyS', ctrlKey: true })
    const matchPrevent = spyOn(match, 'preventDefault')
    const matchStop = spyOn(match, 'stopPropagation')
    document.dispatchEvent(match)
    expect(matchPrevent).toHaveBeenCalledTimes(1)
    expect(matchStop).toHaveBeenCalledTimes(1)
    expect(match.defaultPrevented).toBe(true)
  })

  test('safely isolates a throwing handler without crashing dispatch', () => {
    const badHandler = mock(() => {
      throw new Error('boom')
    })
    registerHotkey('Cmd+E', badHandler)

    expect(() => dispatchKey({ key: 'e', code: 'KeyE', metaKey: true })).not.toThrow()
    expect(badHandler).toHaveBeenCalledTimes(1)
  })

  test('stops after the first matching hotkey when multiple handlers share a shortcut', () => {
    const first = mock(() => {})
    const second = mock(() => {})
    const other = mock(() => {})

    const reg1 = registerHotkey('Cmd+J', first)
    registerHotkey('Cmd+J', second)
    registerHotkey('Cmd+L', other)

    dispatchKey({ key: 'j', code: 'KeyJ', metaKey: true })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    expect(other).not.toHaveBeenCalled()

    // After unregistering first, second now handles it
    reg1.unregister()
    dispatchKey({ key: 'j', code: 'KeyJ', metaKey: true })
    expect(second).toHaveBeenCalledTimes(1)
  })

  test('getRegisteredHotkeys lists registrations and supports unregistering via returned handle', () => {
    const h1 = mock(() => {})
    const h2 = mock(() => {})
    const r1 = registerHotkey('Cmd+1', h1)
    const r2 = registerHotkey('Cmd+2', h2)

    const list = getRegisteredHotkeys()
    expect(list.map(r => r.shortcut)).toEqual(['Cmd+1', 'Cmd+2'])
    expect(list.map(r => r.id)).toEqual([r1.id, r2.id])

    list[0].unregister()
    expect(getRegisteredHotkeys().map(r => r.shortcut)).toEqual(['Cmd+2'])

    dispatchKey({ key: '1', code: 'Digit1', metaKey: true })
    dispatchKey({ key: '2', code: 'Digit2', metaKey: true })
    expect(h1).not.toHaveBeenCalled()
    expect(h2).toHaveBeenCalledTimes(1)

    unregisterHotkey(r2)
    expect(getRegisteredHotkeys()).toEqual([])
  })

  test('attaches document listener once and detaches it when the last hotkey is unregistered', () => {
    const addSpy = spyOn(document, 'addEventListener')
    const removeSpy = spyOn(document, 'removeEventListener')
    try {
      const r1 = registerHotkey('Cmd+A', () => {})
      const r2 = registerHotkey('Cmd+B', () => {})

      const keydownAdds = addSpy.mock.calls.filter(c => c[0] === 'keydown')
      expect(keydownAdds.length).toBe(1)

      // Removing first does not detach listener yet
      r1.unregister()
      expect(removeSpy.mock.calls.filter(c => c[0] === 'keydown').length).toBe(0)

      // Removing last detaches listener
      r2.unregister()
      expect(removeSpy.mock.calls.filter(c => c[0] === 'keydown').length).toBe(1)

      // Registering again re-attaches listener
      registerHotkey('Cmd+C', () => {})
      expect(addSpy.mock.calls.filter(c => c[0] === 'keydown').length).toBe(2)

      unregisterAllHotkeys()
      expect(removeSpy.mock.calls.filter(c => c[0] === 'keydown').length).toBe(2)
    }
    finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })

  test('forwards register and unregister to Craft native bridge and survives rejecting bridge calls', async () => {
    const nativeRegister = mock(async (_id: string, _shortcut: string) => {})
    const nativeUnregister = mock(async (_id: string) => {})
    setCraftBridge({ hotkeys: { register: nativeRegister, unregister: nativeUnregister } })

    const r1 = registerHotkey('Cmd+Shift+K', () => {})
    const r2 = registerHotkey('Cmd+Shift+L', () => {})
    expect(nativeRegister).toHaveBeenCalledTimes(2)
    expect(nativeRegister.mock.calls[0]).toEqual([r1.id, 'Cmd+Shift+K'])
    expect(nativeRegister.mock.calls[1]).toEqual([r2.id, 'Cmd+Shift+L'])

    r1.unregister()
    expect(nativeUnregister).toHaveBeenCalledTimes(1)
    expect(nativeUnregister.mock.calls[0]).toEqual([r1.id])

    unregisterAllHotkeys()
    expect(nativeUnregister).toHaveBeenCalledTimes(2)
    expect(nativeUnregister.mock.calls[1]).toEqual([r2.id])

    // Rejecting Craft bridge must not produce unhandled rejections or break document fallback
    const failingRegister = mock(async () => {
      throw new Error('native register failed')
    })
    const failingUnregister = mock(async () => {
      throw new Error('native unregister failed')
    })
    setCraftBridge({ hotkeys: { register: failingRegister, unregister: failingUnregister } })

    const fallbackHandler = mock(() => {})
    const r3 = registerHotkey('Cmd+M', fallbackHandler)
    await Promise.resolve()

    dispatchKey({ key: 'm', code: 'KeyM', metaKey: true })
    expect(fallbackHandler).toHaveBeenCalledTimes(1)

    expect(() => r3.unregister()).not.toThrow()
    await Promise.resolve()
  })
})
