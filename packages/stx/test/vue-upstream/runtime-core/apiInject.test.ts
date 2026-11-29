// Upstream: vuejs/core@009507782 packages/runtime-core/__tests__/apiInject.spec.ts
import { afterEach, describe, expect, it } from 'bun:test'
import { registerVueWarnMatchers, vi } from '../_vue-test-helpers'
registerVueWarnMatchers()

import {
  type InjectionKey,
  type Ref,
  createApp,
  createComponentInstance,
  hasInjectionContext,
  inject,
  provide,
  reactive,
  readonly,
  ref,
  setCurrentInstance,
} from '../../../src'

describe('api: provide/inject', () => {
  afterEach(() => {
    setCurrentInstance(null)
  })

  it('string keys', () => {
    const app = createApp({})
    app.provide('foo', 1)
    expect(app.runWithContext(() => inject('foo'))).toBe(1)
  })

  it('symbol keys', () => {
    const key: InjectionKey<number> = Symbol()
    const app = createApp({})
    app.provide(key, 1)
    const val = app.runWithContext(() => (inject(key) || 1) + 1)
    expect(val).toBe(2)
  })

  it('default values', () => {
    const app = createApp({})
    app.provide('foo', 'foo')
    const result = app.runWithContext(() => {
      const foo = inject('foo', 'fooDefault')
      const bar = inject('bar', 'bar')
      return foo + bar
    })
    expect(result).toBe('foobar')
  })

  it('factory default value with treatDefaultAsFactory', () => {
    const app = createApp({})
    const factory = vi.fn(() => ({ created: true }))
    const fnAsValue = app.runWithContext(() => inject('missing-fn', factory))
    expect(fnAsValue).toBe(factory)
    expect(factory).not.toHaveBeenCalled()

    const created = app.runWithContext(() => inject('missing-factory', factory, true))
    expect(created).toEqual({ created: true })
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('reactivity with refs', () => {
    const count = ref(1)
    const app = createApp({})
    app.provide('count', count)
    const injected = app.runWithContext(() => inject<Ref<number>>('count')!)
    expect(injected.value).toBe(1)
    count.value++
    expect(injected.value).toBe(2)
  })

  it('reactivity with readonly refs', () => {
    const count = ref(1)
    const app = createApp({})
    app.provide('count', readonly(count))
    const injected = app.runWithContext(() => inject<Ref<number>>('count')!)
    ;(injected as any).value++
    expect(injected.value).toBe(1)
    expect(`Set operation on key "value" failed: target is readonly`).toHaveBeenWarned()

    count.value++
    expect(injected.value).toBe(2)
  })

  it('reactivity with objects', () => {
    const rootState = reactive({ count: 1 })
    const app = createApp({})
    app.provide('state', rootState)
    const injected = app.runWithContext(() => inject<typeof rootState>('state')!)
    expect(injected.count).toBe(1)
    rootState.count++
    expect(injected.count).toBe(2)
  })

  it('reactivity with readonly objects', () => {
    const rootState = reactive({ count: 1 })
    const app = createApp({})
    app.provide('state', readonly(rootState))
    const injected = app.runWithContext(() => inject<typeof rootState>('state')!)
    ;(injected as any).count++
    expect(injected.count).toBe(1)
    expect(`Set operation on key "count" failed: target is readonly`).toHaveBeenWarned()

    rootState.count++
    expect(injected.count).toBe(2)
  })

  it('component instance provide/inject', () => {
    const inst = createComponentInstance()
    setCurrentInstance(inst)
    provide('local', 'hello')
    expect(inject('local')).toBe('hello')
    expect(hasInjectionContext()).toBe(true)
  })

  describe('hasInjectionContext', () => {
    it('should be false outside of setup', () => {
      expect(hasInjectionContext()).toBe(false)
    })

    it('should be true within component instance setup', () => {
      const inst = createComponentInstance()
      setCurrentInstance(inst)
      expect(hasInjectionContext()).toBe(true)
    })

    it('should be true within app.runWithContext()', () => {
      createApp({}).runWithContext(() => {
        expect(hasInjectionContext()).toBe(true)
      })
      expect(hasInjectionContext()).toBe(false)
    })
  })
})
