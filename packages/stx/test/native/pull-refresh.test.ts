import { describe, expect, it } from 'bun:test'
import { useNativePullRefresh, type NativeCraft } from '../../src/native'
import type { StxOptions } from '../../src/types'

describe('useNativePullRefresh', () => {
  it('sets refreshing true during load and resets to false when resolved', async () => {
    let finish!: () => void
    let calls = 0
    const { refreshing, onRefresh } = useNativePullRefresh(async () => {
      calls++
      await new Promise<void>(resolve => { finish = resolve })
    })

    expect(refreshing()).toBe(false)
    const pending = onRefresh()
    expect(refreshing()).toBe(true)
    expect(calls).toBe(1)

    finish()
    await pending
    expect(refreshing()).toBe(false)
  })

  it('guards against concurrent refresh calls and shares the active promise', async () => {
    let finish!: () => void
    let calls = 0
    const { refreshing, onRefresh } = useNativePullRefresh(async () => {
      calls++
      await new Promise<void>(resolve => { finish = resolve })
    })

    const first = onRefresh()
    const second = onRefresh()
    expect(second).toBe(first)
    expect(calls).toBe(1)
    expect(refreshing()).toBe(true)

    finish()
    await Promise.all([first, second])
    expect(refreshing()).toBe(false)

    // After settling, another refresh runs normally.
    let secondFinish!: () => void
    const nextRun = onRefresh()
    // load is called again
    expect(calls).toBe(2)
    finish()
    secondFinish = finish
    secondFinish()
    await nextRun
    expect(refreshing()).toBe(false)
  })

  it('always resets refreshing to false in finally when load rejects', async () => {
    let calls = 0
    const { refreshing, onRefresh } = useNativePullRefresh(async () => {
      calls++
      throw new Error('Network offline')
    })

    await expect(onRefresh()).rejects.toThrow('Network offline')
    expect(refreshing()).toBe(false)
    expect(calls).toBe(1)

    // Subsequent refresh is allowed after an error.
    await expect(onRefresh()).rejects.toThrow('Network offline')
    expect(refreshing()).toBe(false)
    expect(calls).toBe(2)
  })
})

describe('StxOptions and NativeCraft type additions', () => {
  it('accepts defaultViews on StxOptions and accessibility.announce on NativeCraft', () => {
    const allDefaults: StxOptions = { defaultViews: true }
    const filteredDefaults: StxOptions = { defaultViews: ['404', 'maintenance'] }
    const craftA11y: NativeCraft['accessibility'] = {
      announce: async (_message: string) => {},
    }

    expect(allDefaults.defaultViews).toBe(true)
    expect(filteredDefaults.defaultViews).toEqual(['404', 'maintenance'])
    expect(typeof craftA11y?.announce).toBe('function')
  })
})
