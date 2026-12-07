import { afterEach, describe, expect, it } from 'bun:test'
import {
  app,
  chooseFolder,
  createSwipeNavigator,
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
})
