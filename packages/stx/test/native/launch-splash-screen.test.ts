import type { NativeAnimationTimeline } from '../../src/native/runtime/craft'
import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import { compileSharedScreenBundle } from '../../src/native/compiler/bundle'
import { computeLaunchSplashVisuals } from '../../src/native/desktop'
import { mountNativeScreen, waitFor } from '../../src/native/testing'
import { createTempDir } from '../../src/temp-dir'

const glyphs = [
  { char: 'H', base: [255, 123, 130] as const, muted: [128, 38, 45] as const, x: 0, cx: 14 },
  { char: 'Q', base: [255, 247, 247] as const, muted: [110, 48, 56] as const, x: 28, cx: 43 },
]
const look = { scheme: 'dark' as const, backgroundHex: '#19181a', darkStartRgb: [62, 14, 20] as const, glyphs, stageWidth: 248 }
const timing = { holdFullMs: 40, collapseMs: 60, fadeMs: 40 }

async function mountSplash(options: { capabilities?: string[], native?: (module: string, method: string, args: unknown[]) => unknown }) {
  const root = createTempDir('stx-launch-splash-')
  await Bun.write(path.join(root, 'stx.config.ts'), 'export default {}')
  await Bun.write(path.join(root, 'components', 'NativeLaunchSplash.stx'), Bun.file(path.join(import.meta.dir, '../../../components/src/ui/transition/NativeLaunchSplash.stx')))
  const file = path.join(root, 'Screen.stx')
  await Bun.write(file, `<script client>
import { useLaunchSplash } from '${path.join(import.meta.dir, '../../src/native/desktop')}'
const launch = useLaunchSplash(() => (${JSON.stringify(look)}))
const splash = derived(() => launch.visuals())
const page = derived(() => splash().dashboardStyle({ backgroundColor: '#19181a' }))
onMount(() => launch.play({ holdFullMs: 40, collapseMs: 60, fadeMs: 40, minDurationMs: 300, maxDurationMs: 900 }))
</script><View><View testID="page" :style="page()"></View><NativeLaunchSplash :splash="splash()" baseBgClass="bg-[#3e0e14]" :stageWidth="248" :wordmarkWidth="162" /></View>`)
  const { code } = await compileSharedScreenBundle(file, { root })
  return mountNativeScreen(code, 'Screen', options)
}

/** A track's value at `at` (0..1), as Core Animation works it out. */
function valueAt(timeline: NativeAnimationTimeline, target: string, key: 'opacity' | 'translateX' | 'scale', at: number): number {
  const frames = timeline.tracks.find(track => track.target === target)!.keyframes.filter(frame => frame[key] !== undefined)
  const next = frames.findIndex(frame => frame.offset >= at)
  if (next === -1) return frames.at(-1)![key]!
  if (next === 0) return frames[0]![key]!
  const [a, b] = [frames[next - 1]!, frames[next]!]
  return a[key]! + (b[key]! - a[key]!) * (at - a.offset) / (b.offset - a.offset)
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - ((-2 * t + 2) ** 3) / 2)
const easeOut = (t: number) => 1 - (1 - t) ** 3
const channels = (hex: string) => [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16))

describe('the timeline of the launch splash', () => {
  it('shows what the drawn frames show, at every moment', () => {
    const at = (collapse: number, exit: number) => computeLaunchSplashVisuals({ ...look, phase: 'collapse', collapse, opacity: 1 - exit, exit })
    const full = { holdFullMs: 750, collapseMs: 660, fadeMs: 390 }
    const intro = at(0, 0).timeline('intro', full)
    const outro = at(1, 0).timeline('outro', full)
    expect([intro.duration, outro.duration]).toEqual([1.41, 0.39])
    for (let step = 1; step < 97; step++) {
      const t = step / 97
      const moment = (750 + 660 * t) / 1410
      const drawn = at(easeInOut(t), 0)
      expect(Math.abs(valueAt(intro, 'launch-mark', 'translateX', moment) - drawn.iconLeft)).toBeLessThan(0.55)
      expect(Math.abs(86 + valueAt(intro, 'launch-wordmark', 'translateX', moment) - drawn.wordmarkLeft)).toBeLessThan(0.55)
      for (const [index, glyph] of glyphs.entries()) {
        const under = valueAt(intro, `launch-glyph-${index}`, 'opacity', moment)
        const over = valueAt(intro, `launch-glyph-${index}-muted`, 'opacity', moment)
        const visible = over + (1 - over) * under
        const wanted = drawn.glyphStyles[index]!
        expect(Math.abs(visible - wanted.opacity)).toBeLessThan(0.03)
        const colour = channels(wanted.color)
        for (let channel = 0; channel < 3; channel++)
          expect(Math.abs(over * glyph.muted[channel]! + (1 - over) * under * glyph.base[channel]! - colour[channel]! * wanted.opacity)).toBeLessThan(8)
      }
      const exit = easeOut(t)
      expect(valueAt(outro, 'launch-intro', 'opacity', t)).toBeCloseTo(1 - exit, 2)
      expect(valueAt(outro, 'launch-exit', 'opacity', t)).toBeCloseTo((1 - exit) ** 1.35, 2)
      expect(Math.abs(valueAt(outro, 'launch-exit-icon', 'scale', t) * 116 - at(1, exit).iconExitSize)).toBeLessThan(0.6)
    }
    const backgrounds = outro.tracks.find(track => track.target === 'launch-intro')!.keyframes.map(frame => frame.backgroundColor)
    expect([backgrounds[0], backgrounds.at(-1)]).toEqual(['#3e0e14', '#19181a'])
  })

  it('stays within what a host plays', () => {
    const { tracks } = computeLaunchSplashVisuals({ ...look, glyphs: Array.from({ length: 12 }, () => glyphs[0]!), phase: 'full', collapse: 0, opacity: 1, exit: 0 })
      .timeline('intro', { ...timing, collapseMs: 60_000 })
    expect(tracks.length).toBeLessThanOrEqual(128)
    expect(Math.max(...tracks.map(track => track.keyframes.length))).toBeLessThanOrEqual(256)
  })
})

describe('<NativeLaunchSplash>', () => {
  it('rests while the system plays it, sending no frames', async () => {
    const played: NativeAnimationTimeline[] = []
    const missing: string[] = []
    const screen = await mountSplash({
      capabilities: ['desktop', 'animation', 'animationTimeline'],
      native: async (module, method, args) => {
        if (`${module}.${method}` !== 'Animation.play') return undefined
        const timeline = args[0] as NativeAnimationTimeline
        played.push(timeline)
        // Every view it moves is there, laid out, by the time it is asked for.
        for (const { target } of timeline.tracks) {
          const view = screen.byTestID(target)
          if (!view || view.style?.display === 'none') missing.push(target)
        }
        await Bun.sleep(timeline.duration * 1000)
        return true
      },
    })
    try {
      await waitFor(() => played.length === 1, 'the intro')
      expect(screen.byTestID('launch-glyph-1')!.style.left).toBe(26)
      const resting = JSON.stringify(['launch-intro', 'launch-mark', 'launch-glyph-0'].map(id => screen.byTestID(id)!.style))
      expect(screen.byTestID('page')!.style.opacity).toBe(0)
      // Both are laid out at once, so the moving copy lies over the picture instead of stacking under it.
      const above = (id: string) => screen.all().find(node => node.children?.some(child => typeof child !== 'string' && child.id === screen.byTestID(id)!.id))!
      expect([above('launch-lockup').props.testID, above('launch-sweep').style.position]).toEqual(['launch-intro', 'absolute'])
      await waitFor(() => played.length === 2, 'the outro')
      expect(JSON.stringify(['launch-intro', 'launch-mark', 'launch-glyph-0'].map(id => screen.byTestID(id)!.style))).toBe(resting)
      expect(screen.byTestID('page')!.style.opacity).toBe(1)
      await waitFor(() => !screen.byTestID('launch-intro'), 'the splash to go')
      expect(missing).toEqual([])
      expect(screen.messages.filter(message => message.type === 'MUTATE').length).toBeLessThan(6)
      expect(screen.mutationErrors).toEqual([])
    }
    finally { screen.unmount() }
  }, 30_000)

  it('draws the frames itself when the system cannot, and always ends', async () => {
    for (const options of [{}, { capabilities: ['animation', 'animationTimeline'], native: (module: string) => (module === 'Animation' ? false : undefined) }]) {
      const screen = await mountSplash(options)
      try {
        await waitFor(() => screen.byTestID('launch-mark')?.style.left === 84, 'the icon to reach the middle')
        await waitFor(() => !screen.byTestID('launch-intro'), 'the splash to go')
        expect(screen.byTestID('page')!.style.opacity).toBe(1)
        expect(screen.mutationErrors).toEqual([])
      }
      finally { screen.unmount() }
    }
  }, 30_000)

  it('lets a sweep that started late finish before it goes', async () => {
    const order: string[] = []
    let sweptAt = 0
    let restedMs = 0
    const screen = await mountSplash({
      capabilities: ['animation', 'animationTimeline'],
      // A busy Mac draws the first frame long after the screen asked for it, past the splash's own time limit.
      native: async (module, _method, args) => {
        if (module !== 'Animation') return undefined
        const timeline = args[0] as NativeAnimationTimeline
        const part = timeline.tracks.some(track => track.target === 'launch-mark') ? 'intro' : 'outro'
        order.push(`${part} starts`)
        if (part === 'outro') restedMs = performance.now() - sweptAt
        await Bun.sleep(part === 'intro' ? 950 : timeline.duration * 1000)
        order.push(`${part} ends`)
        if (part === 'intro') sweptAt = performance.now()
        return true
      },
    })
    try {
      await waitFor(() => !screen.byTestID('launch-intro'), 'the splash to go')
      expect(order).toEqual(['intro starts', 'intro ends', 'outro starts', 'outro ends'])
      // 300 at the least in all, less the 100 the lockup and the sweep take.
      expect(restedMs).toBeGreaterThan(190)
    }
    finally { screen.unmount() }
  }, 30_000)

  it('goes even if the system never says it has finished', async () => {
    const screen = await mountSplash({
      capabilities: ['animation', 'animationTimeline'],
      native: module => (module === 'Animation' ? new Promise(() => {}) : undefined),
    })
    try {
      await waitFor(() => !screen.byTestID('launch-intro'), 'the splash to go')
      expect(screen.byTestID('page')!.style.opacity).toBe(1)
    }
    finally { screen.unmount() }
  }, 30_000)
})
