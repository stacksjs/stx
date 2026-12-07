import { describe, expect, it, mock } from 'bun:test'
import { processJsDirectives, processTsDirectives } from '../../src/js-ts'
import { createDependencyTracker } from '../../src/reactive-dependencies'
import { canWrapReactive, createReactiveProxy, isLockedReactiveProperty, toRaw } from '../../src/reactive-target'

describe('reactive-dependencies edge cases', () => {
  it('tracks subscribers without duplication and clears them from every source set', () => {
    const tracker = createDependencyTracker()
    const s1 = new Set<() => void>()
    const s2 = new Set<() => void>()
    const subA = () => {}
    const subB = () => {}

    // Clearing untracked subscriber is a safe no-op
    tracker.clear(subA)

    tracker.track(subA, s1)
    tracker.track(subA, s1) // duplicate ignored
    tracker.track(subA, s2)
    tracker.track(subB, s1)

    expect(s1.size).toBe(2)
    expect(s2.size).toBe(1)

    tracker.clear(subA)
    expect(s1.has(subA)).toBe(false)
    expect(s2.has(subA)).toBe(false)
    expect(s1.has(subB)).toBe(true)

    // Re-tracking after clear works cleanly
    tracker.track(subA, s2)
    expect(s2.has(subA)).toBe(true)
  })
})

describe('reactive-target edge cases', () => {
  it('canWrapReactive accepts plain objects, null-proto objects, arrays, and collections; rejects primitives, frozen, __v_skip, and class instances', () => {
    expect(canWrapReactive({})).toBe(true)
    expect(canWrapReactive(Object.create(null))).toBe(true)
    expect(canWrapReactive([])).toBe(true)
    expect(canWrapReactive(new Map())).toBe(true)
    expect(canWrapReactive(new Set())).toBe(true)
    expect(canWrapReactive(new WeakMap())).toBe(true)
    expect(canWrapReactive(new WeakSet())).toBe(true)

    expect(canWrapReactive(null)).toBe(false)
    expect(canWrapReactive(undefined)).toBe(false)
    expect(canWrapReactive(42)).toBe(false)
    expect(canWrapReactive('str')).toBe(false)
    expect(canWrapReactive(Object.freeze({ a: 1 }))).toBe(false)
    expect(canWrapReactive(Object.preventExtensions({ a: 1 }))).toBe(false)
    expect(canWrapReactive({ __v_skip: true })).toBe(false)
    expect(canWrapReactive(new Date())).toBe(false)
    expect(canWrapReactive(/abc/)).toBe(false)
    class Custom {}
    expect(canWrapReactive(new Custom())).toBe(false)
  })

  it('isLockedReactiveProperty distinguishes non-configurable non-writable properties', () => {
    const obj: Record<string, unknown> = { normal: 1 }
    Object.defineProperty(obj, 'locked', { value: { a: 1 }, writable: false, configurable: false })
    Object.defineProperty(obj, 'readonlyConfigurable', { value: 2, writable: false, configurable: true })
    Object.defineProperty(obj, 'writableNonConfigurable', { value: 3, writable: true, configurable: false })

    expect(isLockedReactiveProperty(obj, 'locked')).toBe(true)
    expect(isLockedReactiveProperty(obj, 'normal')).toBe(false)
    expect(isLockedReactiveProperty(obj, 'readonlyConfigurable')).toBe(false)
    expect(isLockedReactiveProperty(obj, 'writableNonConfigurable')).toBe(false)
    expect(isLockedReactiveProperty(obj, 'missing')).toBe(false)
  })

  it('createReactiveProxy tracks/notifies plain objects, arrays (push/splice/length/includes), Map, Set, and shallow mode', () => {
    let tracking = true
    let notifications = 0
    let batchDepth = 0
    const reactive = createReactiveProxy(
      canWrapReactive,
      isLockedReactiveProperty,
      () => tracking,
      () => ({
        track: () => {},
        notify: () => { notifications++ },
      }),
      (fn) => {
        batchDepth++
        try { fn() }
        finally { batchDepth-- }
      },
      toRaw,
      false,
    )

    // Plain object nested wrapping, identity caching, __v_raw, has, ownKeys, delete
    const raw = { nested: { count: 1 }, list: [{ id: 1 }] }
    const proxy = reactive(raw)
    expect(reactive(raw)).toBe(proxy)
    expect(reactive(proxy)).toBe(proxy)
    expect((proxy as unknown as Record<string, unknown>).__v_isReactive).toBe(true)
    expect((proxy as unknown as Record<string, unknown>).__v_raw).toBe(raw)

    // Read tracks, write notifies, identical write does NOT notify
    expect(proxy.nested.count).toBe(1)
    const before = notifications
    proxy.nested.count = 1
    expect(notifications).toBe(before)
    proxy.nested.count = 2
    expect(notifications).toBeGreaterThan(before)

    // Array identity methods match raw element even when passed reactive element (or vice versa)
    const itemProxy = proxy.list[0]
    expect(proxy.list.includes(itemProxy)).toBe(true)
    expect(proxy.list.indexOf(raw.list[0])).toBe(0)
    proxy.list.push({ id: 2 })
    expect(proxy.list.length).toBe(2)
    proxy.list.length = 0
    expect(proxy.list.length).toBe(0)

    // Reactive Map and Set
    const map = reactive(new Map<string, { v: number }>())
    map.set('a', { v: 1 })
    expect(map.size).toBe(1)
    expect(map.has('a')).toBe(true)
    expect((map.get('a') as unknown as Record<string, unknown>).__v_isReactive).toBe(true)
    expect([...map.keys()]).toEqual(['a'])
    expect([...map.entries()].length).toBe(1)
    expect(map.delete('a')).toBe(true)
    expect(map.delete('a')).toBe(false)
    map.set('b', { v: 2 })
    map.clear()
    expect(map.size).toBe(0)

    const set = reactive(new Set<{ k: number }>())
    const elem = { k: 1 }
    set.add(elem)
    expect(set.size).toBe(1)
    expect(set.has(elem)).toBe(true)
    set.forEach((v) => {
      expect((v as unknown as Record<string, unknown>).__v_isReactive).toBe(true)
    })
    set.clear()
    expect(set.size).toBe(0)

    // Shallow proxy does not wrap nested objects
    const shallow = createReactiveProxy(
      canWrapReactive,
      isLockedReactiveProperty,
      () => tracking,
      () => ({ track: () => {}, notify: () => {} }),
      fn => fn(),
      toRaw,
      true,
    )
    const s = shallow({ inner: { x: 1 } })
    expect((s.inner as unknown as Record<string, unknown>).__v_isReactive).toBeUndefined()
    expect(batchDepth).toBe(0)
    tracking = false
  })
})

describe('js-ts directives edge cases', () => {
  it('executes @js blocks, exposes declared variables to context, isolates global, and strips blocks', async () => {
    const ctx: Record<string, unknown> = { seed: 10 }
    const tpl = 'Before@js\nconst doubled = seed * 2\nglobal.shared = "isolated"\n@endjsAfter'
    const out = await processJsDirectives(tpl, ctx, 'page.stx')
    expect(out).toBe('BeforeAfter')
    expect(ctx.doubled).toBe(20)
    expect(ctx.shared).toBe('isolated')
    // Must not leak onto globalThis
    expect((globalThis as Record<string, unknown>).shared).toBeUndefined()
  })

  it('strips TypeScript annotations in @ts blocks and strips errored blocks gracefully without throwing', async () => {
    const ctx: Record<string, unknown> = {}
    const tsTpl = [
      'Start',
      '@ts',
      'interface Item { id: number }',
      'type Label = string;',
      'const count: number = 3',
      'const label: Label = ("hi" as string)',
      '@endts',
      'End',
    ].join('\n')

    const out = await processTsDirectives(tsTpl, ctx, 'typed.stx')
    expect(out.trim()).toBe('Start\n\nEnd')
    expect(ctx.count).toBe(3)
    expect(ctx.label).toBe('hi')

    // Runtime error in @js block is caught and block is still stripped
    const origError = console.error
    console.error = mock(() => {})
    try {
      const errOut = await processJsDirectives('A@js throw new Error("boom") @endjsB', {}, 'err.stx')
      expect(errOut).toBe('AB')
    }
    finally {
      console.error = origError
    }
  })
})
