import { afterEach, describe, expect, it } from 'bun:test'
import {
  createDesktopAppearance,
  DESKTOP_PALETTES,
  paletteFor,
  sidebarIconDataUri,
  terminalPaletteFor,
  themeOptions,
  themeSwatches,
} from '../../src/native/desktop'
import {
  playLaunchSplash,
  preloadNativeSplash,
  resetLaunchSplashClaimForTests,
} from '../../src/native/launch-splash'

afterEach(() => {
  resetLaunchSplashClaimForTests()
})

describe('desktop 41-palette memoization and appearance.warm()', () => {
  it('returns stable memoized options, swatches, themes, CSS variables, and terminal/icon caches', () => {
    const store = new Map<string, string>()
    const appearance = createDesktopAppearance({
      storagePrefix: 'bughq',
      defaults: { light: 'merino-light', dark: 'abyssal-trench' },
      hostAppearance: null,
      readStorage: key => store.get(key) ?? null,
      writeStorage: (key, value) => { store.set(key, value) },
    })

    // Warm populates both schemes eagerly (e.g. during launch splash).
    appearance.warm()

    expect(DESKTOP_PALETTES.length).toBeGreaterThanOrEqual(41)
    expect(themeOptions('light')).toBe(themeOptions('light'))
    expect(themeOptions('dark')).toBe(themeOptions('dark'))

    const darkSwatches1 = appearance.themeSwatches('dark')
    const darkSwatches2 = appearance.themeSwatches('dark')
    expect(darkSwatches1).toBe(darkSwatches2)
    expect(darkSwatches1[0]?.id).toBe('abyssal-trench')
    expect(darkSwatches1[0]?.isDefault).toBe(true)

    const lightSwatches1 = appearance.themeSwatches('light')
    const lightSwatches2 = appearance.themeSwatches('light')
    expect(lightSwatches1).toBe(lightSwatches2)
    expect(lightSwatches1[0]?.id).toBe('merino-light')

    expect(appearance.desktopTheme('dark', 'abyssal-trench')).toBe(appearance.desktopTheme('dark', 'abyssal-trench'))
    expect(appearance.cssVariables('dark', 'abyssal-trench')).toBe(appearance.cssVariables('dark', 'abyssal-trench'))
    expect(themeSwatches('dark', appearance.defaults)).toBe(darkSwatches1)

    const p = paletteFor('dark', 'abyssal-trench')
    const uri1 = sidebarIconDataUri('M4 6h16', 'dark', p, { mode: 'theme', active: true })
    const uri2 = sidebarIconDataUri('M4 6h16', 'dark', p, { mode: 'theme', active: true })
    expect(uri1).toBe(uri2)
    expect(uri1.startsWith('data:image/svg+xml;base64,')).toBe(true)

    expect(terminalPaletteFor('dark', 'abyssal-trench')).toBe(terminalPaletteFor('dark', 'abyssal-trench'))
  })
})

describe('native launch splash preloading', () => {
  it('warms native routes, tabs, secondary Settings window, appearance, and tasks', async () => {
    const events: string[] = []
    const progress = await preloadNativeSplash({
      routes: ['/inbox', { path: '/issues', prepare: () => { events.push('route-prepare:issues') } }],
      tabs: ['today', { id: 'board', route: 'Board', prepare: () => { events.push('tab-prepare:board') } }],
      settingsWindow: { pane: 'appearance', prepare: () => { events.push('settings-prepare') } },
      appearance: { warm: () => { events.push('appearance:warm') } },
      tasks: [() => { events.push('task:sync') }],
    }, {
      craft: {
        navigation: {
          preload: (path) => { events.push(`nav:preload:${path}`) },
          preloadTab: (id) => { events.push(`nav:preloadTab:${id}`) },
        },
        desktop: {
          preloadWindow: (opts) => { events.push(`desktop:preloadWindow:${opts.name}:${opts.route}:${(opts.params as any)?.pane || ''}`) },
        },
      },
      router: {
        warmRoute: (url) => { events.push(`router:warmRoute:${url}`) },
      },
    })

    expect(progress.done).toBe(true)
    expect(progress.timedOut).toBe(false)
    expect(progress.completed).toBe(progress.total)
    expect(events).toContain('appearance:warm')
    expect(events).toContain('nav:preload:/inbox')
    expect(events).toContain('nav:preload:/issues')
    expect(events).toContain('route-prepare:issues')
    expect(events).toContain('nav:preloadTab:today')
    expect(events).toContain('nav:preloadTab:Board')
    expect(events).toContain('tab-prepare:board')
    expect(events).toContain('desktop:preloadWindow:settings:Settings:appearance')
    expect(events).toContain('router:warmRoute:/settings')
    expect(events).toContain('settings-prepare')
    expect(events).toContain('task:sync')
  })

  it('integrates preload plan directly into playLaunchSplash readiness', async () => {
    let warmed = false
    const phases: string[] = []
    const done = new Promise<void>((resolve) => {
      playLaunchSplash((frame) => {
        phases.push(frame.phase)
        if (frame.phase === 'done')
          resolve()
      }, {
        holdFullMs: 20,
        collapseMs: 20,
        minDurationMs: 60,
        maxDurationMs: 500,
        fadeMs: 20,
        preload: {
          tasks: [
            async () => {
              await Bun.sleep(10)
              warmed = true
            },
          ],
        },
      })
    })

    await done
    expect(warmed).toBe(true)
    expect(phases[phases.length - 1]).toBe('done')
  })
})
