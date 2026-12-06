import { describe, expect, it } from 'bun:test'
import { ref, watch } from '../../src/reactivity'
import { processReactiveDirectives } from '../../src/reactive'

describe('requestAnimationFrame guards', () => {
  it('falls back to setTimeout when requestAnimationFrame disappears before the nested afterRender frame', async () => {
    const originalRaf = globalThis.requestAnimationFrame
    const queued: FrameRequestCallback[] = []
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      queued.push(cb)
      return queued.length
    }) as typeof requestAnimationFrame

    try {
      const count = ref(0)
      const observed: number[] = []
      const stop = watch(count, (next) => {
        observed.push(next)
      }, { flush: 'post' })

      count.value = 1
      await Promise.resolve()
      expect(queued.length).toBe(1)

      // Simulate DOM shim teardown before the outer rAF callback executes.
      ;(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = undefined
      expect(() => queued[0]!(0)).not.toThrow()

      await new Promise(resolve => setTimeout(resolve, 15))
      expect(observed).toEqual([1])
      stop()
    }
    finally {
      globalThis.requestAnimationFrame = originalRaf
    }
  })

  it('guards $nextTick in the reactive runtime when requestAnimationFrame is unavailable', () => {
    const html = processReactiveDirectives('<div x-data="{ count: 0 }"><span x-text="count"></span></div>')
    expect(html).toContain('typeof requestAnimationFrame === \'function\' ? requestAnimationFrame(fn) : setTimeout(fn, 0)')
    expect(html).not.toContain('function(fn) { requestAnimationFrame(fn); }')
  })
})
