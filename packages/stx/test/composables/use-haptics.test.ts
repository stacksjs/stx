import { afterEach, describe, expect, it } from 'bun:test'
import { useHaptics } from '../../src/composables/use-haptics'

describe('useHaptics', () => {
  const originalCraft = (globalThis as Record<string, unknown>).craft

  afterEach(() => {
    if (originalCraft === undefined) delete (globalThis as Record<string, unknown>).craft
    else (globalThis as Record<string, unknown>).craft = originalCraft
  })

  it('delegates impact, selection, and notification to native craft.haptics when present', () => {
    const calls: string[] = []
    ;(globalThis as Record<string, unknown>).craft = {
      haptics: {
        impact: (style: string) => calls.push(`impact:${style}`),
        selection: () => calls.push('selection'),
        notification: (style: string) => calls.push(`notification:${style}`),
      },
    }

    const haptics = useHaptics()
    expect(haptics.supported).toBe(true)
    expect(haptics.impact('medium')).toBe(true)
    expect(haptics.selection()).toBe(true)
    expect(haptics.notification('success')).toBe(true)
    expect(calls).toEqual(['impact:medium', 'selection', 'notification:success'])
  })

  it('degrades gracefully when neither Craft haptics nor Web Vibration exist', () => {
    delete (globalThis as Record<string, unknown>).craft
    const haptics = useHaptics()
    expect(haptics.impact('light')).toBe(false)
    expect(haptics.selection()).toBe(false)
    expect(haptics.notification('warning')).toBe(false)
  })
})
