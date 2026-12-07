import { afterEach, describe, expect, it } from 'bun:test'
import {
  app,
  chooseFolder,
  confirmAction,
  createSwipeNavigator,
  enableNativeInteractions,
  fileDrop,
  gestures,
  haptics,
  nativeTray,
  nativeWindow,
  notifications,
  powerState,
  quickLook,
  requestFolderAccess,
  revokeFolderAccess,
  saveTextFile,
  standardMenus,
  system,
} from '../src/browser'

const origWindow = globalThis.window
const origFetch = globalThis.fetch

afterEach(() => {
  ;(globalThis as any).window = origWindow
  ;(globalThis as any).fetch = origFetch
})

function mockWindow(craft: Record<string, any> = {}) {
  const listeners = new Map<string, Set<(e: any) => void>>()
  const win: any = {
    craft,
    addEventListener(type: string, fn: (e: any) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: (e: any) => void) {
      listeners.get(type)?.delete(fn)
    },
    dispatchEvent(event: { type: string, detail?: any }) {
      for (const fn of listeners.get(event.type) || []) fn(event)
      return true
    },
  }
  ;(globalThis as any).window = win
  return win
}

describe('@stacksjs/desktop/browser native wrappers expansion', () => {
  it('exports system from @stacksjs/desktop/browser', () => {
    expect(typeof system.accentColor).toBe('function')
    expect(typeof system.reduceTransparency).toBe('function')
    expect(typeof system.increaseContrast).toBe('function')
    expect(typeof system.openPreferences).toBe('function')
  })

  it('wraps haptics and degrades cleanly outside Craft', async () => {
    mockWindow({})
    expect(haptics.available).toBe(false)
    await haptics.selection()
    await haptics.impact('heavy')
    await haptics.notification('success')

    const calls: string[] = []
    mockWindow({
      haptics: {
        selection: async () => { calls.push('selection') },
        impact: async (s: string) => { calls.push(`impact:${s}`) },
        notification: async (t: string) => { calls.push(`notify:${t}`) },
      },
    })
    expect(haptics.available).toBe(true)
    await haptics.selection()
    await haptics.impact('light')
    await haptics.notification('warning')
    expect(calls).toEqual(['selection', 'impact:light', 'notify:warning'])
  })

  it('wraps quickLook with string, array, toggle, and close support', () => {
    const seen: any[] = []
    mockWindow({
      nativeUI: {
        showQuickLook: (opts: any) => seen.push(['show', opts]),
        toggleQuickLook: (opts: any) => seen.push(['toggle', opts]),
        closeQuickLook: () => seen.push(['close']),
      },
    })
    expect(quickLook.available).toBe(true)
    expect(quickLook.show(['/tmp/a.png', '/tmp/b.png'], 1)).toBe(true)
    expect(quickLook.toggle('/tmp/c.pdf')).toBe(true)
    quickLook.close()
    expect(seen).toEqual([
      ['show', { files: [{ id: '/tmp/a.png', path: '/tmp/a.png', title: 'a.png' }, { id: '/tmp/b.png', path: '/tmp/b.png', title: 'b.png' }], currentIndex: 1 }],
      ['toggle', { files: [{ id: '/tmp/c.pdf', path: '/tmp/c.pdf', title: 'c.pdf' }], currentIndex: 0 }],
      ['close'],
    ])
  })

  it('accumulates trackpad swipe gestures once per gesture and ignores momentum', () => {
    const dirs: string[] = []
    let now = 1000
    const nav = createSwipeNavigator(d => dirs.push(d), { threshold: 100, cooldownMs: 400, now: () => now })
    nav({ axis: 'horizontal', phase: 'began', deltaX: 0 })
    nav({ axis: 'horizontal', phase: 'changed', deltaX: 60 })
    nav({ axis: 'horizontal', phase: 'changed', deltaX: 60 })
    nav({ axis: 'horizontal', phase: 'changed', deltaX: 80 }) // already triggered
    nav({ axis: 'horizontal', phase: 'ended', deltaX: 0 })
    nav({ axis: 'horizontal', phase: 'changed', deltaX: -120, momentum: true }) // momentum ignored
    now = 1600
    nav({ axis: 'horizontal', phase: 'began', deltaX: 0 })
    nav({ axis: 'horizontal', phase: 'changed', deltaX: -130 })
    expect(dirs).toEqual(['back', 'forward'])
  })

  it('wraps fileDrop and notifications.onClick / getPermissionStatus', async () => {
    const win = mockWindow({
      notifications: { getPermissionStatus: async () => 'authorized' },
    })
    const drops: string[][] = []
    const clicks: string[] = []
    const offDrop = fileDrop.onDrop(p => drops.push(p))
    const offClick = notifications.onClick(e => clicks.push(e.notificationId))

    win.dispatchEvent({ type: 'craft:fileDrop', detail: { paths: ['/Users/chris/Desktop', ''] } })
    win.dispatchEvent({ type: 'craft:notification:click', detail: { notificationId: 'n-42' } })
    expect(drops).toEqual([['/Users/chris/Desktop']])
    expect(clicks).toEqual(['n-42'])
    expect(await notifications.getPermissionStatus()).toBe('granted')

    offDrop()
    offClick()
  })

  it('wraps powerState, app.relaunch, nativeWindow alwaysOnTop & sidebar collapse', async () => {
    let floating = false
    let sidebarCollapsed = false
    let relaunched = false
    mockWindow({
      power: { thermalState: async () => 'Serious', isLowPowerMode: async () => true },
      app: { relaunch: async () => { relaunched = true } },
      window: {
        setAlwaysOnTop: async (v: boolean) => { floating = v },
        isAlwaysOnTop: async () => floating,
        setWebSidebarCollapsed: async (v: boolean) => { sidebarCollapsed = v },
      },
    })

    expect(await powerState.get()).toEqual({ thermalState: 'serious', lowPowerMode: true })
    expect(app.available).toBe(true)
    expect(await app.relaunch()).toBe(true)
    expect(relaunched).toBe(true)

    await nativeWindow.setAlwaysOnTop(true)
    expect(await nativeWindow.isAlwaysOnTop()).toBe(true)
    await nativeWindow.setWebSidebarCollapsed(true)
    expect(sidebarCollapsed).toBe(true)
  })

  it('extends standardMenus.app with checkForUpdates, relaunch, and extraItems', () => {
    const m = standardMenus.app('SystemCleaner', {
      settings: () => {},
      checkForUpdates: () => {},
      relaunch: () => {},
      extraItems: [{ label: 'Diagnostics' }],
    })
    const labels = m.items.map(i => (i.separator ? '---' : i.label))
    expect(labels).toEqual([
      'About SystemCleaner',
      '---',
      'Settings…',
      'Check for Updates…',
      'Relaunch SystemCleaner',
      'Diagnostics',
      '---',
      'Hide SystemCleaner',
      'Hide Others',
      'Show All',
      '---',
      'Quit SystemCleaner',
    ])
  })

  it('normalizes nativeTray menu items and loads icon from URL', async () => {
    let menuPayload: any = null
    let iconPayload = ''
    mockWindow({
      tray: {
        setIcon: async (v: string) => { iconPayload = v },
        setTitle: async () => {},
        setTooltip: async () => {},
        setMenu: async (items: any) => { menuPayload = items },
      },
    })
    ;(globalThis as any).fetch = async () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })

    await nativeTray.setIconFromUrl('/images/tray.png')
    expect(iconPayload).toBe('data:image/png;base64,iVBORw==')

    await nativeTray.setMenu([{ title: 'Open', action: 'open' }, { separator: true }])
    expect(menuPayload).toEqual([
      { title: 'Open', label: 'Open', action: 'open' },
      { type: 'separator' },
    ])
  })

  it('supports chooseFolder, saveTextFile, requestFolderAccess, and revokeFolderAccess', async () => {
    let written: [string, string] | null = null
    mockWindow({
      dialog: {
        showOpenDialog: async () => ({ canceled: false, filePaths: ['/Users/chris/Projects'] }),
        showSaveDialog: async () => ({ canceled: false, filePath: '/tmp/report.txt' }),
        requestFolderAccess: async () => ({ canceled: false, path: '/Users/chris' }),
        revokeFolderAccess: async (p: string) => ({ canceled: false, path: p }),
      },
      fs: {
        writeFile: async (p: string, content: string) => { written = [p, content] },
      },
    })

    expect(await chooseFolder({ title: 'Pick folder' })).toBe('/Users/chris/Projects')
    expect(await saveTextFile({ defaultPath: 'report.txt', content: 'hello' })).toEqual({ saved: true, path: '/tmp/report.txt' })
    expect(written).toEqual(['/tmp/report.txt', 'hello'])
    expect(await requestFolderAccess({ title: 'Home' })).toEqual({ canceled: false, path: '/Users/chris' })
    expect(await revokeFolderAccess('/Users/chris')).toEqual({ canceled: false, path: '/Users/chris' })
  })

  it('exposes gestures.available cleanly', () => {
    mockWindow({})
    expect(gestures.available).toBe(false)
    mockWindow({ gestures: { onSwipe: () => () => {} } })
    expect(gestures.available).toBe(true)
  })

  it('deduplicates concurrent notifications.requestPermission calls and resolves deep-link routes on click/action', async () => {
    let permissionCalls = 0
    let resolvePerm: ((v: boolean) => void) | null = null
    let shownPayload: any = null
    const win = mockWindow({
      notifications: {
        show: async (opts: any) => { shownPayload = opts },
        requestPermission: () => {
          permissionCalls++
          return new Promise<boolean>((resolve) => { resolvePerm = resolve })
        },
      },
    })

    // Coalesces concurrent permission prompts into a single native call.
    const p1 = notifications.requestPermission()
    const p2 = notifications.requestPermission()
    expect(permissionCalls).toBe(1)
    resolvePerm!(true)
    expect(await Promise.all([p1, p2])).toEqual([true, true])

    // Stores route against notification id and attaches it on click/action.
    await notifications.show({ title: 'Cleanup done', route: '/app/junk' })
    expect(typeof shownPayload.id).toBe('string')
    expect(shownPayload.route).toBe('/app/junk')

    const clicks: any[] = []
    const actions: any[] = []
    const offClick = notifications.onClick(e => clicks.push(e))
    const offAction = notifications.onAction(e => actions.push(e))

    // Even if native omits route in detail (older Craft build), client lookup resolves it.
    win.dispatchEvent({ type: 'craft:notification:click', detail: { notificationId: shownPayload.id } })
    // Native route + data pass straight through when present.
    win.dispatchEvent({ type: 'craft:notification:action', detail: { notificationId: shownPayload.id, actionId: 'open', route: '/app/junk', data: { freed: 42 } } })

    offClick()
    offAction()

    expect(clicks).toEqual([{ notificationId: shownPayload.id, id: shownPayload.id, route: '/app/junk' }])
    expect(actions).toEqual([{ notificationId: shownPayload.id, actionId: 'open', route: '/app/junk', data: { freed: 42 } }])
  })

  it('wires declarative Quick Look, drag-out, hotkeys, and window shortcuts via enableNativeInteractions()', () => {
    const qlCalls: any[] = []
    const dragged: string[] = []
    let closed = 0
    let backs = 0
    let forwards = 0

    // Keep real DOM window/document from bunfig preload, just attach craft bridge.
    ;(origWindow as any).craft = {
      nativeUI: {
        showQuickLook: (opts: any) => { qlCalls.push(['show', opts.files.map((f: any) => f.path), opts.currentIndex]) },
        toggleQuickLook: (opts: any) => { qlCalls.push(['toggle', opts.files.map((f: any) => f.path), opts.currentIndex]) },
        closeQuickLook: () => { qlCalls.push(['close']) },
      },
      dragOut: {
        start: async (paths: string[]) => { dragged.push(...paths) },
      },
      window: {
        close: async () => { closed++ },
      },
    }

    const root = document.createElement('div')
    root.innerHTML = `
      <div data-native-quicklook-group>
        <div id="ql1" data-native-quicklook="/tmp/a.png">A</div>
        <div id="ql2" data-native-quicklook="/tmp/b.png">B</div>
      </div>
      <div id="drag1" data-native-draggable data-native-path="/tmp/report.pdf">Drag</div>
      <button id="scanBtn" data-hotkey="alt+s">Scan</button>
      <input id="search" type="search" value="hello" />
    `
    document.body.appendChild(root)

    let scanClicks = 0
    document.getElementById('scanBtn')!.addEventListener('click', () => { scanClicks++ })

    const dispose = enableNativeInteractions({
      onBack: () => { backs++ },
      onForward: () => { forwards++ },
      dragRegions: false,
      historySwipe: false,
    })

    try {
      // Double-click inside group opens Quick Look gallery at clicked index.
      document.getElementById('ql2')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      expect(qlCalls[0]).toEqual(['show', ['/tmp/a.png', '/tmp/b.png'], 1])

      // Route navigation closes Quick Look.
      window.dispatchEvent(new CustomEvent('stx:navigate'))
      expect(qlCalls[1]).toEqual(['close'])

      // Drag start triggers native Finder drag-out.
      document.getElementById('drag1')!.dispatchEvent(new Event('dragstart', { bubbles: true, cancelable: true }))
      expect(dragged).toEqual(['/tmp/report.pdf'])

      // Declarative [data-hotkey] clicks matching button.
      const keyEvent = (init: Record<string, unknown>) =>
        Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), {
          key: '',
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          ...init,
        })
      document.dispatchEvent(keyEvent({ key: 's', altKey: true }))
      expect(scanClicks).toBe(1)

      // Escape inside search clears value first.
      const search = document.getElementById('search') as HTMLInputElement
      search.dispatchEvent(keyEvent({ key: 'Escape' }))
      expect(search.value).toBe('')

      // Navigation & close shortcuts.
      const isMac = `${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase().includes('mac')
      document.dispatchEvent(keyEvent(isMac ? { key: '[', metaKey: true } : { key: 'ArrowLeft', altKey: true }))
      document.dispatchEvent(keyEvent(isMac ? { key: ']', metaKey: true } : { key: 'ArrowRight', altKey: true }))
      document.dispatchEvent(keyEvent(isMac ? { key: 'w', metaKey: true } : { key: 'w', ctrlKey: true }))
      expect(backs).toBe(1)
      expect(forwards).toBe(1)
      expect(closed).toBe(1)
    }
    finally {
      dispose()
      root.remove()
      delete (origWindow as any).craft
    }
  })

  it('confirmAction plays destructive haptics and enforces optional biometric confirmation', async () => {
    const events: string[] = []
    mockWindow({
      haptics: {
        impact: (style: string) => { events.push(`impact:${style}`) },
        notification: (type: string) => { events.push(`notify:${type}`) },
      },
      dialog: {
        showMessageBox: async (opts: any) => {
          events.push(`box:${opts.type}:${opts.buttons.join('/')}:default=${opts.defaultButton}`)
          return { response: 0 }
        },
      },
      biometric: {
        isAvailable: async () => true,
        evaluate: async (reason: string) => {
          events.push(`bio:${reason}`)
          return { success: true }
        },
      },
    })

    const ok = await confirmAction({
      title: 'Empty Trash?',
      message: 'This permanently deletes 12 items.',
      confirmLabel: 'Empty Trash',
      destructive: true,
      requireBiometric: true,
    })
    expect(ok).toBe(true)
    expect(events).toEqual([
      'impact:medium',
      'box:warning:Empty Trash/Cancel:default=1',
      'bio:Empty Trash?',
      'notify:success',
    ])
  })

  it('notifications.notifyIfAway respects elapsed threshold and macOS Focus mode', async () => {
    const shown: any[] = []
    let isFocused = false
    mockWindow({
      notifications: {
        show: async (opts: any) => { shown.push(opts) },
      },
      focus: {
        getStatus: async () => ({ isFocused }),
      },
    })

    // Too quick (< 4000ms) -> suppressed.
    expect(await notifications.notifyIfAway({ title: 'Fast', elapsedMs: 500, force: true })).toBe(false)
    expect(shown).toHaveLength(0)

    // macOS Focus / DND active -> suppressed.
    isFocused = true
    expect(await notifications.notifyIfAway({ title: 'During DND', elapsedMs: 10000, force: true })).toBe(false)
    expect(shown).toHaveLength(0)

    // Focus off & elapsed >= 4000ms -> delivered with route.
    isFocused = false
    expect(await notifications.notifyIfAway({ title: 'Scan Done', elapsedMs: 12000, route: '/app/disk', force: true })).toBe(true)
    expect(shown).toHaveLength(1)
    expect(shown[0].route).toBe('/app/disk')
  })

  it('nativeWindow.open resolves relative paths against window.location.origin', async () => {
    let openedOpts: any = null
    const win = mockWindow({
      window: {
        open: async (opts: any) => { openedOpts = opts; return { name: opts.name } },
      },
    })
    win.location = { origin: 'http://127.0.0.1:43123' }

    await nativeWindow.open({ name: 'settings', url: '/app/settings?pane=updates' })
    expect(openedOpts.url).toBe('http://127.0.0.1:43123/app/settings?pane=updates')
  })

  it('wires declarative accessible menus and modifier shortcut-hint reveal in enableNativeInteractions()', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <div data-menu-root>
        <button id="menuBtn" data-menu-trigger="profile" aria-expanded="false">Account</button>
        <div id="menuList" data-menu-content="profile" hidden>
          <button id="mi1" role="menuitem">Settings</button>
          <button id="mi2" role="menuitem">Quit</button>
        </div>
      </div>
      <nav id="sidebar" data-shortcut-hints></nav>
    `
    document.body.appendChild(root)

    const dispose = enableNativeInteractions({
      dragRegions: false,
      historySwipe: false,
    })

    const keyEvent = (type: string, init: Record<string, unknown>) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        key: '',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        ...init,
      })

    try {
      const btn = document.getElementById('menuBtn')!
      const menu = document.getElementById('menuList')!
      const sidebar = document.getElementById('sidebar')!

      // Click opens menu, Escape closes it.
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      expect(menu.hidden).toBe(false)
      expect(btn.getAttribute('aria-expanded')).toBe('true')

      document.dispatchEvent(keyEvent('keydown', { key: 'Escape' }))
      expect(menu.hidden).toBe(true)
      expect(btn.getAttribute('aria-expanded')).toBe('false')

      // Holding modifier toggles data-shortcuts-visible on [data-shortcut-hints].
      const isMac = `${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase().includes('mac')
      document.dispatchEvent(keyEvent('keydown', isMac ? { key: 'Meta', metaKey: true } : { key: 'Control', ctrlKey: true }))
      expect(sidebar.hasAttribute('data-shortcuts-visible')).toBe(true)
      document.dispatchEvent(keyEvent('keyup', isMac ? { key: 'Meta', metaKey: false } : { key: 'Control', ctrlKey: false }))
      expect(sidebar.hasAttribute('data-shortcuts-visible')).toBe(false)
    }
    finally {
      dispose()
      root.remove()
    }
  })
})
