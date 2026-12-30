import { afterEach, describe, expect, it } from 'bun:test'
import { nativeWindow, preloadSettingsWindow, resetPreloadedWindowsForTests } from '../src/native-window'

const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window')
const origWindow = globalThis.window
const origFetch = globalThis.fetch

afterEach(() => {
  resetPreloadedWindowsForTests()
  if (hadWindow)
    (globalThis as any).window = origWindow
  else
    delete (globalThis as any).window
  ;(globalThis as any).fetch = origFetch
})

describe('nativeWindow.preload and preloadSettingsWindow', () => {
  it('warms route assets via stxRouter.warmRoute, invokes craft.window.preload with hidden:true, and deduplicates by name', async () => {
    const warmedRoutes: string[] = []
    const hostPreloads: any[] = []

    ;(globalThis as any).window = {
      location: { origin: 'http://127.0.0.1:4123' },
      stxRouter: {
        warmRoute: async (url: string) => { warmedRoutes.push(url) },
      },
      craft: {
        window: {
          preload: async (opts: any) => {
            hostPreloads.push(opts)
            return { name: opts.name }
          },
        },
      },
    }

    const first = await preloadSettingsWindow({ pane: 'appearance', storageKey: 'bughq' })
    const second = await preloadSettingsWindow({ pane: 'appearance', storageKey: 'bughq' })

    expect(first).toEqual({ name: 'settings', warmed: true })
    expect(second).toEqual({ name: 'settings', warmed: true })
    expect(warmedRoutes).toEqual(['http://127.0.0.1:4123/settings?pane=appearance'])
    expect(hostPreloads).toHaveLength(1)
    expect(hostPreloads[0]).toMatchObject({
      name: 'settings',
      title: 'Settings',
      url: 'http://127.0.0.1:4123/settings?pane=appearance',
      width: 715,
      height: 640,
      minWidth: 660,
      minHeight: 460,
      titlebarHidden: true,
      webWindowMaterial: true,
      chromeControls: false,
      persistentStorage: true,
      hidden: true,
    })
  })

  it('falls back to same-origin fetch when stxRouter and craft.window.preload are absent', async () => {
    const fetched: string[] = []
    ;(globalThis as any).window = {
      location: { origin: 'http://127.0.0.1:4123' },
    }
    ;(globalThis as any).fetch = async (url: string) => {
      fetched.push(url)
      return new Response('<html></html>')
    }

    const res = await nativeWindow.preload({ name: 'inspector', url: '/inspector' })
    expect(res).toEqual({ name: 'inspector', warmed: true })
    expect(fetched).toEqual(['http://127.0.0.1:4123/inspector'])
  })
})
