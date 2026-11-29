// Upstream: vuejs/core@009507782 packages/runtime-core/__tests__/apiCreateApp.spec.ts
import { describe, expect, test } from 'bun:test'
import { registerVueWarnMatchers, vi } from '../_vue-test-helpers'
registerVueWarnMatchers()

import {
  type InjectionKey,
  createApp,
  hasInjectionContext,
  inject,
} from '../../../src'

describe('api: createApp', () => {
  test('version', () => {
    const app = createApp({})
    expect(typeof app.version).toBe('string')
    expect(app.version.length).toBeGreaterThan(0)
  })

  test('provide & runWithContext', () => {
    const app = createApp({})
    app.provide('foo', 1)
    app.provide('bar', 2)

    expect(app.runWithContext(() => inject('foo'))).toBe(1)
    expect(app.runWithContext(() => inject('bar'))).toBe(2)

    // nested runWithContext restores outer app context
    const childApp = createApp({})
    childApp.provide('foo', 99)

    const outerResult = app.runWithContext(() => {
      expect(childApp.runWithContext(() => inject('foo'))).toBe(99)
      return inject('foo')
    })
    expect(outerResult).toBe(1)

    // context is restored to false after runWithContext exits
    expect(hasInjectionContext()).toBe(false)
  })

  test('provide with InjectionKey symbol & isolation between apps', () => {
    const key: InjectionKey<string> = Symbol('theme')
    const app1 = createApp({})
    const app2 = createApp({})
    app1.provide(key, 'dark')
    app2.provide(key, 'light')

    expect(app1.runWithContext(() => inject(key))).toBe('dark')
    expect(app2.runWithContext(() => inject(key))).toBe('light')
  })

  test('use plugin (object with install and function plugin, deduplicated)', () => {
    const app = createApp({})
    const installA = vi.fn()
    const pluginA = { install: installA }
    const pluginB = vi.fn()

    expect(app.use(pluginA, 'opt1')).toBe(app)
    expect(app.use(pluginA, 'opt2')).toBe(app)
    expect(installA).toHaveBeenCalledTimes(1)
    expect(installA).toHaveBeenCalledWith(app, 'opt1')

    expect(app.use(pluginB, 42)).toBe(app)
    expect(app.use(pluginB, 99)).toBe(app)
    expect(pluginB).toHaveBeenCalledTimes(1)
    expect(pluginB).toHaveBeenCalledWith(app, 42)
  })

  test('component registration & retrieval', () => {
    const app = createApp({})
    const FooBar = () => 'foobar!'
    expect(app.component('FooBar', FooBar)).toBe(app)
    expect(app.component('FooBar')).toBe(FooBar)
  })

  test('directive registration & retrieval', () => {
    const app = createApp({})
    const dir = { mounted: vi.fn() }
    expect(app.directive('focus', dir)).toBe(app)
    expect(app.directive('focus')).toBe(dir)
  })

  test('config.globalProperties', () => {
    const app = createApp({})
    app.config.globalProperties.$msg = 'hello'
    expect(app.config.globalProperties.$msg).toBe('hello')
  })
})
