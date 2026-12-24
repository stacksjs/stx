import type { LaunchSplashFrame } from '../../src/native/desktop'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { playLaunchSplash } from '../../src/native/desktop'

/** A clock the test moves itself, so a busy main thread can be reproduced exactly. */
interface Timer { id: number, at: number, every: number | null, run: () => void }
const real = { now: Date.now, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval }
let now = 0
let timers: Timer[] = []
let nextId = 1

beforeEach(() => {
  now = 0
  timers = []
  const add = (run: () => void, ms: number, every: number | null) => {
    timers.push({ id: nextId, at: now + ms, every, run })
    return nextId++
  }
  const remove = (id: number) => { timers = timers.filter(timer => timer.id !== id) }
  Date.now = () => now
  Object.assign(globalThis, {
    setTimeout: (run: () => void, ms = 0) => add(run, ms, null),
    setInterval: (run: () => void, ms = 0) => add(run, ms, ms),
    clearTimeout: remove,
    clearInterval: remove,
  })
})

afterEach(() => {
  Date.now = real.now
  Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval })
})

function advanceTo(end: number): void {
  for (;;) {
    const due = timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
    if (!due) break
    now = Math.max(now, due.at)
    if (due.every === null) timers = timers.filter(timer => timer !== due)
    else due.at = now + due.every
    due.run()
  }
  now = Math.max(now, end)
}

/** The main thread is busy until `ms`: nothing runs, then everything overdue does. */
function blockUntil(ms: number): void {
  now = ms
}

function phasesOf(frames: LaunchSplashFrame[]): string[] {
  return frames.map(frame => frame.phase).filter((phase, index, all) => phase !== all[index - 1])
}

describe('playLaunchSplash', () => {
  it('plays each phase once and ends done', () => {
    const frames: LaunchSplashFrame[] = []
    playLaunchSplash(frame => frames.push(frame))
    advanceTo(6000)
    expect(phasesOf(frames)).toEqual(['full', 'collapse', 'icon', 'fade', 'done'])
    expect(timers).toEqual([])
  })

  it('ends done when a slow first render starts the collapse late', () => {
    for (const busy of [900, 1700, 2300, 2400, 2550, 2599, 3000, 5000]) {
      now = 0
      timers = []
      const frames: LaunchSplashFrame[] = []
      playLaunchSplash(frame => frames.push(frame))
      blockUntil(busy)
      advanceTo(busy + 6000)
      const phases = phasesOf(frames)
      expect({ busy, last: phases.at(-1) }).toEqual({ busy, last: 'done' })
      // Once it fades, nothing draws an earlier phase over it.
      expect({ busy, after: phases.slice(phases.indexOf('fade')) }).toEqual({ busy, after: ['fade', 'done'] })
      expect(timers).toEqual([])
    }
  })
})
