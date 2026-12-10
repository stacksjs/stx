import { afterEach, describe, expect, it } from 'bun:test'
import {
  caffeinate,
  decaffeinate,
  extendCaffeinate,
  formatCompactRemainingTime,
  formatDuration,
  formatElapsedTime,
  getCaffeinateStatus,
  getHostBatteryInfo,
} from '../src/power'

const assertions = () => Bun.spawnSync(['/usr/bin/pmset', '-g', 'assertions']).stdout.toString()
afterEach(() => decaffeinate())

describe('power formatting helpers', () => {
  it('formats singular and plural durations cleanly', () => {
    expect(formatDuration(-1)).toBe('Indefinitely')
    expect(formatDuration(1)).toBe('1 minute')
    expect(formatDuration(5)).toBe('5 minutes')
    expect(formatDuration(60)).toBe('1 hour')
    expect(formatDuration(120)).toBe('2 hours')
    expect(formatDuration(90)).toBe('1h 30m')
  })
})

describe.skipIf(process.platform !== 'darwin')('native power lifecycle', () => {
  it('owns real display and idle assertions and releases them on stop', () => {
    const session = caffeinate()
    expect(session.pid).toBe(process.pid)
    expect(assertions()).toContain('stx: keeping your Mac awake')
    expect(formatCompactRemainingTime(session)).toBe('∞')
    expect(formatElapsedTime(session)).toBe('< 1m')
    decaffeinate()
    expect(getCaffeinateStatus().active).toBe(false)
    expect(assertions()).not.toContain('stx: keeping your Mac awake')
  })

  it('extends an active session without releasing its power assertions', () => {
    expect(extendCaffeinate(15)).toBeNull()
    const session = caffeinate({ duration: 15 })
    const initialEnd = session.endsAt!.getTime()
    const extended = extendCaffeinate(30)
    expect(extended).toBe(session)
    expect(session.endsAt!.getTime() - initialEnd).toBeGreaterThanOrEqual(29 * 60_000)
    expect(formatCompactRemainingTime(session)).toBe('45m')
    expect(assertions()).toContain('stx: keeping your Mac awake')
  })

  it('reads host IOKit battery info cleanly', () => {
    const info = getHostBatteryInfo()
    expect(typeof info.hasBattery).toBe('boolean')
    if (info.hasBattery) {
      expect(info.level).not.toBeNull()
      expect(info.level!).toBeGreaterThanOrEqual(0)
      expect(info.level!).toBeLessThanOrEqual(100)
    }
    else {
      expect(info.level).toBeNull()
      expect(info.state).toBe('noBattery')
    }
  })

  it('releases a timed session before notifying expiration subscribers', async () => {
    const session = caffeinate({ duration: 0.001 })
    let expired = false
    session.onExpire(() => { expired = true })
    await Bun.sleep(150)
    expect(expired).toBe(true)
    expect(session.isActive).toBe(false)
    expect(assertions()).not.toContain('stx: keeping your Mac awake')
    session.stop()
  })

  it('replaces a session and rejects invalid durations without losing it', () => {
    const first = caffeinate()
    const second = caffeinate({ duration: 1 })
    expect(first.isActive).toBe(false)
    expect(second.isActive).toBe(true)
    for (const duration of [0, -2, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => caffeinate({ duration })).toThrow()
    expect(second.isActive).toBe(true)
    decaffeinate(first)
    expect(second.isActive).toBe(true)
  })
})
