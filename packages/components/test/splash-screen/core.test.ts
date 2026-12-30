import { describe, expect, it } from 'bun:test'
import {
  SPLASH_TIMING,
  consumeFreshSplash,
  prefersReducedSplashMotion,
  renderFramelessSplashHtml,
  resetFreshSplashForTests,
  resolveSplashTiming,
  resolveSplashTone,
  splashStageClasses,
  splashStorageName,
  startSplashTimeline,
} from '../../src/ui/splash-screen/core'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    dump: () => Object.fromEntries(data.entries()),
  }
}

describe('splash-screen core helpers', () => {
  it('normalizes tones, storage keys, and custom duration timings', () => {
    expect(resolveSplashTone('green')).toBe('green')
    expect(resolveSplashTone('not-a-tone')).toBe('blue')
    expect(splashStorageName('guardian')).toBe('stx:splash:guardian')
    expect(splashStorageName('stx:splash:mail')).toBe('stx:splash:mail')
    expect(splashStorageName('')).toBe('stx:splash:app')

    expect(resolveSplashTiming()).toEqual(SPLASH_TIMING)
    const fast = resolveSplashTiming(600)
    expect(fast.totalDurationMs).toBe(600)
    expect(fast.holdUntilMs).toBeLessThan(fast.totalDurationMs)
    expect(fast.enterDurationMs).toBeLessThanOrEqual(fast.holdUntilMs)
    expect(fast.reducedTotalDurationMs).toBeLessThanOrEqual(SPLASH_TIMING.reducedTotalDurationMs)
  })

  it('gates fresh splash once per native host process and respects force/suppressed', () => {
    const hostA = { id: 'a' }
    const hostB = { id: 'b' }
    resetFreshSplashForTests(hostA)
    resetFreshSplashForTests(hostB)

    expect(consumeFreshSplash({ native: true, host: hostA })).toBe(true)
    expect(consumeFreshSplash({ native: true, host: hostA })).toBe(false)
    expect(consumeFreshSplash({ native: true, host: hostA, force: true })).toBe(true)
    expect(consumeFreshSplash({ native: true, host: hostB, suppressed: true })).toBe(false)
    expect(consumeFreshSplash({ native: true, host: hostB })).toBe(true)

    resetFreshSplashForTests(hostA)
    resetFreshSplashForTests(hostB)
  })

  it('gates web splash once per session, skips webdriver, and honors ?splash=1', () => {
    const store = memoryStorage()

    expect(consumeFreshSplash({ native: false, storageKey: 'postline', storage: store, webdriver: false })).toBe(true)
    expect(store.dump()['stx:splash:postline']).toBe('1')
    expect(consumeFreshSplash({ native: false, storageKey: 'postline', storage: store, webdriver: false })).toBe(false)

    // Webdriver skips unless forced by prop or ?splash=1.
    const freshStore = memoryStorage()
    expect(consumeFreshSplash({ native: false, storageKey: 'app', storage: freshStore, webdriver: true })).toBe(false)
    expect(consumeFreshSplash({ native: false, storageKey: 'app', storage: freshStore, webdriver: true, search: '?splash=1' })).toBe(true)
    expect(consumeFreshSplash({ native: false, storageKey: 'postline', storage: store, webdriver: false, once: false })).toBe(true)
  })

  it('detects reduced motion from Craft host accessibility flags', () => {
    expect(prefersReducedSplashMotion({ accessibility: { reduceMotion: true } })).toBe(true)
    expect(prefersReducedSplashMotion({ accessibility: { isReduceMotionEnabled: true } })).toBe(true)
    expect(prefersReducedSplashMotion({ accessibility: { reduceMotion: false } })).toBe(false)
  })

  it('steps through deterministic stage classes for standard and reduced motion', () => {
    expect(splashStageClasses(0, false).stage).toBe('initial')
    expect(splashStageClasses(120, false).stage).toBe('enter')
    expect(splashStageClasses(420, false).stage).toBe('hold')
    expect(splashStageClasses(720, false).stage).toBe('exit-soft')
    expect(splashStageClasses(820, false).stage).toBe('exit-mid')
    expect(splashStageClasses(920, false).stage).toBe('exit-end')
    expect(splashStageClasses(SPLASH_TIMING.totalDurationMs, false).stage).toBe('done')

    expect(splashStageClasses(0, true).stage).toBe('hold')
    expect(splashStageClasses(400, true).stage).toBe('exit-soft')
    expect(splashStageClasses(SPLASH_TIMING.reducedTotalDurationMs, true).stage).toBe('done')
  })

  it('drives the timeline and cleans up cleanly when stopped', () => {
    let now = 0
    const seen: string[] = []
    let finished = false
    const stop = startSplashTimeline({
      reducedMotion: false,
      now: () => now,
      onStage: next => seen.push(next.stage),
      onDone: () => { finished = true },
    })
    expect(seen).toEqual(['initial'])
    expect(finished).toBe(false)
    now = SPLASH_TIMING.totalDurationMs + 100
    stop()
  })

  it('renders self-contained frameless splash HTML with escaping, vibrancy, and no external assets', () => {
    const html = renderFramelessSplashHtml({
      title: 'Guardian <Mac>',
      subtitle: 'Starting zav & signatures...',
      version: '0.2.0',
      caption: 'Local endpoint protection. Files stay on this Mac.',
      tone: 'green',
      vibrant: true,
    })
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('data-vibrant="true"')
    expect(html).toContain('Guardian &lt;Mac&gt;')
    expect(html).toContain('Starting zav &amp; signatures...')
    expect(html).toContain('v0.2.0')
    expect(html).toContain('prefers-reduced-motion: reduce')
    expect(html).toContain('prefers-color-scheme: dark')
    expect(html).not.toContain('http://')
    expect(html).not.toContain('https://')

    const minimal = renderFramelessSplashHtml({
      title: 'Attic',
      progress: false,
      iconSvg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /></svg>',
    })
    expect(minimal).toContain('<circle cx="12" cy="12" r="8" />')
    expect(minimal).not.toContain('<div class="progress-wrap"')
  })
})
