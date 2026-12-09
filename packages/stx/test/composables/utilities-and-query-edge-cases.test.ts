import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  cachedQuery,
  flushKeptState,
  keptStore,
  queryCache,
  resetKeptState,
  setKeptScope,
} from '../../src/composables/use-cached-query'
import { defineForm, useForm } from '../../src/composables/use-form'
import type {
  QueryRefetchOptions,
  UseMutationOptions,
  UseMutationResult,
  UseQueryOptions,
  UseQueryResult,
} from '../../src/composables/use-query'
import {
  refDebounced,
  useDebounce,
  useDebouncedValue,
  useDebounceFn,
  useInterval,
  useThrottle,
  useThrottleFn,
  useTimeout,
  useTimeoutFn,
} from '../../src/composables/use-timer'
import {
  useAsync,
  useClickOutside,
  useCounter,
  useFocus,
  useToggle,
} from '../../src/composables/use-utilities'
import { v } from '../../src/forms-validation'
import { effect, state } from '../../src/signals-api'

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

interface GlobalWithOnDestroy {
  onDestroy?: (fn: () => void) => void
  window?: Window & typeof globalThis
}

function captureOnDestroy(): { callbacks: Array<() => void>, restore: () => void } {
  const g = globalThis as unknown as GlobalWithOnDestroy
  const prev = g.onDestroy
  const callbacks: Array<() => void> = []
  g.onDestroy = (fn: () => void) => {
    callbacks.push(fn)
  }
  return {
    callbacks,
    restore: () => {
      if (prev === undefined)
        delete g.onDestroy
      else
        g.onDestroy = prev
    },
  }
}

describe('use-utilities composables', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  describe('useToggle', () => {
    it('defaults to false and toggles cleanly', () => {
      const [ref, toggle, set] = useToggle()
      expect(ref.value).toBe(false)
      toggle()
      expect(ref.value).toBe(true)
      toggle()
      expect(ref.value).toBe(false)
      set(true)
      expect(ref.value).toBe(true)
    })

    it('accepts an initial true value and only notifies on actual changes', () => {
      const [ref, toggle, set] = useToggle(true)
      const seen: boolean[] = []
      const unsub = ref.subscribe(val => seen.push(val))

      expect(ref.value).toBe(true)
      set(true)
      expect(seen).toEqual([])

      set(false)
      expect(seen).toEqual([false])

      toggle()
      expect(seen).toEqual([false, true])

      unsub()
      toggle()
      expect(seen).toEqual([false, true])
      expect(ref.value).toBe(false)
    })
  })

  describe('useCounter', () => {
    it('supports inc, dec, set, reset, and default bounds', () => {
      const counter = useCounter()
      expect(counter.count).toBe(0)

      counter.inc()
      expect(counter.count).toBe(1)

      counter.inc(4)
      expect(counter.count).toBe(5)

      counter.dec()
      expect(counter.count).toBe(4)

      counter.dec(10)
      expect(counter.count).toBe(-6)

      counter.set(42)
      expect(counter.count).toBe(42)

      counter.reset()
      expect(counter.count).toBe(0)
    })

    it('clamps initial, inc, dec, set, and reset within min/max bounds', () => {
      const counter = useCounter(20, { min: 0, max: 10 })
      expect(counter.count).toBe(10)

      const seen: number[] = []
      const unsub = counter.subscribe(n => seen.push(n))

      counter.inc(5)
      expect(counter.count).toBe(10)

      counter.dec(15)
      expect(counter.count).toBe(0)

      counter.set(7)
      expect(counter.count).toBe(7)

      counter.set(-100)
      expect(counter.count).toBe(0)

      counter.reset()
      expect(counter.count).toBe(10)

      expect(seen).toEqual([10, 0, 7, 0, 10])
      unsub()
      counter.dec(2)
      expect(seen).toEqual([10, 0, 7, 0, 10])
    })
  })

  describe('useClickOutside', () => {
    it('fires handler only for clicks outside an Element target and cleans up via remove()', () => {
      const container = document.createElement('div')
      const inner = document.createElement('button')
      const outside = document.createElement('div')
      container.appendChild(inner)
      document.body.appendChild(container)
      document.body.appendChild(outside)

      let calls = 0
      const ref = useClickOutside(container, () => {
        calls++
      })

      container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      inner.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      expect(calls).toBe(0)

      outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      expect(calls).toBe(1)

      ref.remove()
      outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      expect(calls).toBe(1)
    })

    it('resolves string CSS selectors and ignores missing elements', () => {
      const dropdown = document.createElement('div')
      dropdown.id = 'dropdown-menu'
      const outside = document.createElement('span')
      document.body.appendChild(dropdown)
      document.body.appendChild(outside)

      let calls = 0
      const ref = useClickOutside('#dropdown-menu', () => {
        calls++
      })
      const missingRef = useClickOutside('#non-existent', () => {
        calls += 100
      })

      outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      expect(calls).toBe(1)

      dropdown.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      expect(calls).toBe(1)

      ref.remove()
      missingRef.remove()
    })

    it('registers auto-cleanup with globalThis.onDestroy', () => {
      const { callbacks, restore } = captureOnDestroy()
      try {
        const el = document.createElement('div')
        const outside = document.createElement('div')
        document.body.appendChild(el)
        document.body.appendChild(outside)

        let calls = 0
        useClickOutside(el, () => {
          calls++
        })
        expect(callbacks.length).toBe(1)

        outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
        expect(calls).toBe(1)

        callbacks[0]()
        outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
        expect(calls).toBe(1)
      }
      finally {
        restore()
      }
    })

    it('returns a no-op stub when window is undefined (SSR)', () => {
      const g = globalThis as unknown as GlobalWithOnDestroy
      const origWindow = g.window
      Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true, writable: true })
      try {
        const ref = useClickOutside('#anything', () => {})
        expect(typeof ref.remove).toBe('function')
        expect(() => ref.remove()).not.toThrow()
      }
      finally {
        Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true })
      }
    })
  })

  describe('useFocus', () => {
    it('tracks focus and blur events, supports programmatic focus/blur, and unsubscribes', () => {
      const { callbacks, restore } = captureOnDestroy()
      try {
        const input = document.createElement('input')
        input.id = 'focus-target'
        document.body.appendChild(input)

        const focusRef = useFocus('#focus-target')
        const seen: boolean[] = []
        const unsub = focusRef.subscribe(val => seen.push(val))

        expect(focusRef.isFocused).toBe(false)

        input.dispatchEvent(new Event('focus'))
        expect(focusRef.isFocused).toBe(true)
        // Duplicate focus should not re-notify
        input.dispatchEvent(new Event('focus'))
        expect(seen).toEqual([true])

        input.dispatchEvent(new Event('blur'))
        expect(focusRef.isFocused).toBe(false)
        expect(seen).toEqual([true, false])

        let focusCalled = false
        let blurCalled = false
        input.focus = () => { focusCalled = true }
        input.blur = () => { blurCalled = true }
        focusRef.focus()
        focusRef.blur()
        expect(focusCalled).toBe(true)
        expect(blurCalled).toBe(true)

        unsub()
        input.dispatchEvent(new Event('focus'))
        expect(seen).toEqual([true, false])

        // Cleanup via onDestroy removes listeners
        expect(callbacks.length).toBe(1)
        callbacks[0]()
        input.dispatchEvent(new Event('blur'))
        expect(focusRef.isFocused).toBe(true)
      }
      finally {
        restore()
      }
    })

    it('handles missing selector targets and SSR safely', () => {
      const missing = useFocus('#does-not-exist')
      expect(missing.isFocused).toBe(false)
      expect(() => missing.focus()).not.toThrow()
      expect(() => missing.blur()).not.toThrow()

      const g = globalThis as unknown as GlobalWithOnDestroy
      const origWindow = g.window
      Object.defineProperty(globalThis, 'window', { value: undefined, configurable: true, writable: true })
      try {
        const ssrFocus = useFocus('#ssr')
        expect(ssrFocus.isFocused).toBe(false)
        const unsub = ssrFocus.subscribe(() => {})
        expect(() => ssrFocus.focus()).not.toThrow()
        expect(() => ssrFocus.blur()).not.toThrow()
        expect(() => unsub()).not.toThrow()
      }
      finally {
        Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true })
      }
    })
  })

  describe('useAsync', () => {
    it('tracks idle -> loading -> success and passes arguments through', async () => {
      const ref = useAsync(async (a: number, b: number) => a + b)
      const snapshots: Array<{ state: string, data: number | null, error: Error | null }> = []
      const unsub = ref.subscribe(snap => snapshots.push({ ...snap }))

      expect(ref.state).toBe('idle')
      expect(ref.isLoading).toBe(false)
      expect(ref.data).toBeNull()
      expect(ref.error).toBeNull()

      const result = await ref.execute(3, 4)
      expect(result).toBe(7)
      expect(ref.state).toBe('success')
      expect(ref.isLoading).toBe(false)
      expect(ref.data).toBe(7)
      expect(ref.error).toBeNull()
      expect(snapshots.map(s => s.state)).toEqual(['loading', 'success'])

      unsub()
    })

    it('handles Error and non-Error rejections and clears error on retry', async () => {
      let attempt = 0
      const ref = useAsync(async () => {
        attempt++
        if (attempt === 1)
          throw new Error('boom')
        if (attempt === 2)
          throw 'string-failure'
        return 'ok'
      })

      const first = await ref.execute()
      expect(first).toBeNull()
      expect(ref.state).toBe('error')
      expect(ref.error).toBeInstanceOf(Error)
      expect(ref.error?.message).toBe('boom')

      const second = await ref.execute()
      expect(second).toBeNull()
      expect(ref.error).toBeInstanceOf(Error)
      expect(ref.error?.message).toBe('string-failure')

      const third = await ref.execute()
      expect(third).toBe('ok')
      expect(ref.state).toBe('success')
      expect(ref.error).toBeNull()
      expect(ref.data).toBe('ok')
    })

    it('executes immediately when options.immediate is true', async () => {
      const ref = useAsync(async () => 'ready', { immediate: true })
      expect(ref.state).toBe('loading')
      expect(ref.isLoading).toBe(true)
      await wait(10)
      expect(ref.state).toBe('success')
      expect(ref.data).toBe('ready')
    })
  })
})

describe('use-query contract types', () => {
  it('supports typed UseQueryOptions, UseQueryResult, UseMutationOptions, and UseMutationResult shapes', async () => {
    const queryOptions: UseQueryOptions<{ count: number }> = {
      initialData: { count: 0 },
      staleTime: 1000,
      cacheTime: 5000,
      cacheKey: 'stats',
      headers: () => ({ 'x-test': '1' }),
      hydrate: true,
      revalidateOnMount: false,
      transform: raw => raw as { count: number },
      refetchOnFocus: false,
      refetchInterval: 0,
      immediate: true,
      enabled: () => true,
      stopOnError: true,
      suspense: false,
      keep: 'stats',
      scope: 'acct-1',
    }
    const refetchOpts: QueryRefetchOptions = { background: true }

    const dataSig = state<{ count: number } | null>(queryOptions.initialData ?? null)
    const loadingSig = state(false)
    const fetchingSig = state(false)
    const errorSig = state<string | null>(null)
    const staleSig = state(false)

    const queryResult: UseQueryResult<{ count: number }> = {
      data: dataSig,
      loading: loadingSig,
      isFetching: fetchingSig,
      error: errorSig,
      isStale: staleSig,
      refetch: async (opts?: QueryRefetchOptions) => {
        if (!opts?.background)
          loadingSig.set(true)
        fetchingSig.set(true)
        dataSig.set({ count: 2 })
        loadingSig.set(false)
        fetchingSig.set(false)
      },
      invalidate: async () => {
        staleSig.set(true)
        await queryResult.refetch(refetchOpts)
        staleSig.set(false)
      },
    }

    await queryResult.invalidate()
    expect(queryResult.data()).toEqual({ count: 2 })
    expect(queryResult.loading()).toBe(false)
    expect(queryResult.isFetching()).toBe(false)
    expect(queryResult.isStale()).toBe(false)

    const mutationOptions: UseMutationOptions<string> = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      optimisticData: () => 'pending',
      invalidateQueries: ['stats'],
    }
    const mutData = state<string | null>(null)
    const mutLoading = state(false)
    const mutError = state<string | null>(null)

    const mutationResult: UseMutationResult<string> = {
      data: mutData,
      loading: mutLoading,
      error: mutError,
      mutate: async () => {
        const optimistic = typeof mutationOptions.optimisticData === 'function'
          ? mutationOptions.optimisticData({})
          : mutationOptions.optimisticData ?? null
        mutData.set(optimistic)
        return 'saved'
      },
      reset: () => {
        mutData.set(null)
        mutLoading.set(false)
        mutError.set(null)
      },
    }

    expect(await mutationResult.mutate({ ok: true })).toBe('saved')
    expect(mutationResult.data()).toBe('pending')
    mutationResult.reset()
    expect(mutationResult.data()).toBeNull()
  })
})

describe('use-cached-query composable', () => {
  beforeEach(() => {
    resetKeptState()
    window.localStorage?.clear()
  })

  afterEach(() => {
    resetKeptState()
    window.localStorage?.clear()
  })

  it('returns singleton keptStore and queryCache until resetKeptState() is called', () => {
    const store1 = keptStore()
    const store2 = keptStore()
    expect(store1).toBe(store2)

    const cache1 = queryCache()
    const cache2 = queryCache()
    expect(cache1).toBe(cache2)

    resetKeptState()
    expect(keptStore()).not.toBe(store1)
    expect(queryCache()).not.toBe(cache1)
  })

  it('returns the same CachedQuery for repeated keys and honors staleTime, invalidate, refresh, and set', async () => {
    setKeptScope('user-1')
    let calls = 0

    const q1 = cachedQuery<number[]>('items', {
      initial: [],
      staleTime: 60_000,
      load: async () => {
        calls++
        return [calls]
      },
    })
    const q2 = cachedQuery<number[]>('items')
    expect(q1).toBe(q2)
    expect(q1.key).toBe('items')
    expect(q1.data()).toEqual([])

    const first = await q1.load()
    expect(first).toEqual([1])
    expect(q1.data()).toEqual([1])
    expect(q1.updatedAt()).toBeGreaterThan(0)
    expect(calls).toBe(1)

    // Within staleTime, load() reuses cached value without refetching
    const cached = await q1.load()
    expect(cached).toEqual([1])
    expect(calls).toBe(1)

    // invalidate() forces the next load() to fetch
    q1.invalidate()
    const afterInvalidate = await q1.load()
    expect(afterInvalidate).toEqual([2])
    expect(calls).toBe(2)

    // refresh() bypasses staleTime directly
    const refreshed = await q1.refresh()
    expect(refreshed).toEqual([3])
    expect(calls).toBe(3)

    // set() accepts direct value and updater function
    q1.set([10, 20])
    expect(q1.data()).toEqual([10, 20])
    q1.set(prev => [...prev, 30])
    expect(q1.data()).toEqual([10, 20, 30])

    await flushKeptState()
  })

  it('supports url + custom fetch + transform and records/clears errors', async () => {
    setKeptScope('user-2')
    let shouldFail = true

    const q = cachedQuery<{ total: number }>('summary', {
      url: '/api/summary',
      initial: { total: 0 },
      fetch: async () => {
        if (shouldFail)
          return new Response('server error', { status: 500, statusText: 'Internal Server Error' })
        return new Response(JSON.stringify({ rawCount: 42 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
      transform: (raw: { rawCount: number }) => ({ total: raw.rawCount }),
    })

    await q.load()
    expect(q.error()).toBeTruthy()
    expect(q.data()).toEqual({ total: 0 })

    shouldFail = false
    await q.refresh()
    expect(q.error()).toBeNull()
    expect(q.data()).toEqual({ total: 42 })
  })

  it('isolates kept state by scope and disables keeping when scope is false', async () => {
    setKeptScope('acct-a')
    const qA = cachedQuery<string>('profile', {
      initial: 'anon',
      load: async () => 'alice',
    })
    await qA.load()
    await flushKeptState()
    expect(qA.data()).toBe('alice')

    setKeptScope('acct-b')
    expect(queryCache().scope()).toBe('acct-b')

    setKeptScope(false)
    expect(queryCache().keyFor('profile')).toBeNull()
  })
})

describe('use-timer composables', () => {
  describe('useDebounce / useDebounceFn', () => {
    it('exports useDebounceFn as the exact alias of useDebounce', () => {
      expect(useDebounceFn).toBe(useDebounce)
    })

    it('coalesces rapid calls, supports pending/cancel/flush, and registers onDestroy cleanup', async () => {
      const { callbacks, restore } = captureOnDestroy()
      try {
        const calls: string[] = []
        const debounced = useDebounce((val: string) => calls.push(val), 40)

        expect(debounced.pending()).toBe(false)
        debounced('a')
        debounced('b')
        debounced('c')
        expect(debounced.pending()).toBe(true)
        expect(calls).toEqual([])

        await wait(60)
        expect(debounced.pending()).toBe(false)
        expect(calls).toEqual(['c'])

        // flush invokes immediately
        debounced('flushed')
        expect(debounced.pending()).toBe(true)
        debounced.flush()
        expect(debounced.pending()).toBe(false)
        expect(calls).toEqual(['c', 'flushed'])
        // second flush is a no-op
        debounced.flush()
        expect(calls).toEqual(['c', 'flushed'])

        // cancel aborts pending call
        debounced('cancelled')
        debounced.cancel()
        expect(debounced.pending()).toBe(false)
        await wait(60)
        expect(calls).toEqual(['c', 'flushed'])

        // onDestroy cancels pending timer
        debounced('destroyed')
        expect(callbacks.length).toBe(1)
        callbacks[0]()
        expect(debounced.pending()).toBe(false)
        await wait(60)
        expect(calls).toEqual(['c', 'flushed'])
      }
      finally {
        restore()
      }
    })
  })

  describe('useDebouncedValue / refDebounced', () => {
    it('exports refDebounced as alias and updates after delay only when value changes', async () => {
      expect(refDebounced).toBe(useDebouncedValue)

      let source = 'initial'
      const ref = useDebouncedValue(() => source, 25)
      const seen: string[] = []
      const unsub = ref.subscribe(v => seen.push(v))

      expect(ref.value).toBe('initial')
      source = 'updated'

      await wait(50)
      expect(ref.value).toBe('updated')
      expect(seen).toEqual(['updated'])

      unsub()
    })

    it('does not notify when getter value is unchanged and cleans up onDestroy', async () => {
      const { callbacks, restore } = captureOnDestroy()
      try {
        let source = 'same'
        const ref = useDebouncedValue(() => source, 25)
        const seen: string[] = []
        ref.subscribe(v => seen.push(v))

        await wait(45)
        expect(seen).toEqual([])

        source = 'changed'
        const ref2 = useDebouncedValue(() => source, 40)
        const seen2: string[] = []
        ref2.subscribe(v => seen2.push(v))
        source = 'changed-again'
        // Trigger cleanup before timer fires
        expect(callbacks.length).toBe(2)
        callbacks[1]()
        await wait(60)
        expect(seen2).toEqual([])
      }
      finally {
        restore()
      }
    })
  })

  describe('useThrottle / useThrottleFn', () => {
    it('exports useThrottleFn alias, fires leading + trailing calls, and supports cancel', async () => {
      expect(useThrottleFn).toBe(useThrottle)

      const calls: number[] = []
      const throttled = useThrottle((n: number) => calls.push(n), 40)

      // Leading edge fires immediately
      throttled(1)
      expect(calls).toEqual([1])

      // Within limit: schedules trailing call (first queued call captures its args)
      throttled(2)
      throttled(3)
      expect(calls).toEqual([1])

      await wait(60)
      expect(calls).toEqual([1, 2])

      // After limit passes, next call fires immediately again
      await wait(50)
      throttled(4)
      expect(calls).toEqual([1, 2, 4])

      // Cancel drops scheduled trailing call
      throttled(5)
      throttled.cancel()
      await wait(60)
      expect(calls).toEqual([1, 2, 4])
    })
  })

  describe('useInterval', () => {
    it('increments counter, supports pause/resume/reset/subscribe, and immediate option', async () => {
      const interval = useInterval(25, { immediate: true })
      const seen: number[] = []
      const unsub = interval.subscribe(n => seen.push(n))

      try {
        // immediate fires tick synchronously on creation
        expect(interval.counter).toBe(1)

        await wait(65)
        expect(interval.counter).toBeGreaterThanOrEqual(2)
        expect(seen.length).toBeGreaterThanOrEqual(1)

        interval.pause()
        // Calling pause twice is a safe no-op
        interval.pause()
        const pausedAt = interval.counter
        await wait(50)
        expect(interval.counter).toBe(pausedAt)

        // reset zeroes counter and resumes (immediate fires tick -> 1)
        interval.reset()
        expect(interval.counter).toBe(1)

        // Calling resume while already running is a safe no-op
        interval.resume()
        expect(interval.counter).toBe(1)
      }
      finally {
        unsub()
        interval.pause()
      }
    })

    it('supports callback-first signature useInterval(fn, delay) and onDestroy cleanup', async () => {
      const { callbacks, restore } = captureOnDestroy()
      const ticks: number[] = []
      const interval = useInterval(count => ticks.push(count), 20)
      try {
        const deadline = Date.now() + 500
        while (ticks.length < 2 && Date.now() < deadline) {
          await wait(10)
        }
        expect(ticks.length).toBeGreaterThanOrEqual(2)
        expect(ticks[0]).toBe(1)

        expect(callbacks.length).toBe(1)
        callbacks[0]()
        const countAfterDestroy = ticks.length
        await wait(45)
        expect(ticks.length).toBe(countAfterDestroy)
      }
      finally {
        interval.pause()
        restore()
      }
    })
  })

  describe('useTimeout / useTimeoutFn', () => {
    it('exports useTimeoutFn alias, auto-starts, fires callback, and supports stop/start', async () => {
      expect(useTimeoutFn).toBe(useTimeout)

      let fired = 0
      const timeout = useTimeout(() => { fired++ }, 30)
      const states: boolean[] = []
      const unsub = timeout.subscribe(pending => states.push(pending))

      try {
        expect(timeout.isPending).toBe(true)

        // Stop before firing
        timeout.stop()
        expect(timeout.isPending).toBe(false)
        expect(states).toEqual([false])

        await wait(50)
        expect(fired).toBe(0)

        // Restart and let it complete
        timeout.start()
        expect(timeout.isPending).toBe(true)
        await wait(55)
        expect(timeout.isPending).toBe(false)
        expect(fired).toBe(1)
        expect(states).toEqual([false, true, false])
      }
      finally {
        unsub()
        timeout.stop()
      }
    })
  })
})

describe('use-form composable', () => {
  it('exposes defineForm as an exact alias for useForm', () => {
    expect(defineForm).toBe(useForm)
  })

  it('initializes values from initialValues or validator defaults and exposes plain-object proxy traps', () => {
    const form = useForm(
      {
        email: v.required().email(),
        role: v.default('member'),
      },
      { email: 'ada@example.com' },
    )

    expect(form.values.email).toBe('ada@example.com')
    expect(form.values.role).toBe('member')
    expect(Object.keys(form.values)).toEqual(['email', 'role'])
    expect({ ...form.values }).toEqual({ email: 'ada@example.com', role: 'member' })
    expect(JSON.parse(JSON.stringify(form.values))).toEqual({ email: 'ada@example.com', role: 'member' })
    expect('email' in form.values).toBe(true)
    expect('unknown' in form.values).toBe(false)

    // Dynamic property set and delete traps on the signalRecord proxy
    const dynamicValues = form.values as Record<string, unknown>
    dynamicValues.extra = 123
    expect(dynamicValues.extra).toBe(123)
    expect('extra' in dynamicValues).toBe(true)
    delete dynamicValues.extra
    expect('extra' in dynamicValues).toBe(false)
    expect(dynamicValues.extra).toBeUndefined()
  })

  it('tracks fine-grained per-field signal reactivity', () => {
    const form = useForm(
      {
        email: v.required().email(),
        password: v.required().min(8),
      },
      { email: 'a@b.com', password: 'secretpassword' },
    )

    let emailRuns = 0
    let passwordRuns = 0
    const stopEmail = effect(() => {
      void form.values.email
      emailRuns++
    })
    const stopPassword = effect(() => {
      void form.values.password
      passwordRuns++
    })

    try {
      expect(emailRuns).toBe(1)
      expect(passwordRuns).toBe(1)

      form.setFieldValue('email', 'new@b.com')
      expect(emailRuns).toBe(2)
      expect(passwordRuns).toBe(1)

      form.setFieldValue('password', 'anotherpassword')
      expect(emailRuns).toBe(2)
      expect(passwordRuns).toBe(2)
    }
    finally {
      stopEmail()
      stopPassword()
    }
  })

  it('validates fields synchronously and asynchronously, tracks state flags, and resets cleanly', async () => {
    const form = useForm({
      username: v.required().async(async (val) => {
        await wait(15)
        return val === 'taken' ? 'Username already taken' : true
      }),
      age: v.number().between(18, 100),
    })

    expect(form.isDirty).toBe(false)
    expect(form.isValid).toBe(true)
    expect(form.isValidating).toBe(false)

    form.setValues({ username: 'taken', age: 16 })
    expect(form.isDirty).toBe(true)
    expect(form.dirty.username).toBe(true)
    expect(form.dirty.age).toBe(true)

    const validationPromise = form.validate()
    expect(form.isValidating).toBe(true)
    const valid = await validationPromise
    expect(valid).toBe(false)
    expect(form.isValidating).toBe(false)
    expect(form.isValid).toBe(false)
    expect(form.errors.username).toEqual(['Username already taken'])
    expect(form.errors.age.length).toBeGreaterThan(0)

    const fieldState = form.getFieldState('username')
    expect(fieldState).toEqual({
      value: 'taken',
      errors: ['Username already taken'],
      touched: false,
      dirty: true,
      valid: false,
      validating: false,
    })

    // setFieldTouched(true) marks touched and triggers validation
    form.setFieldValue('age', 25)
    form.setFieldTouched('age', true)
    await wait(5)
    expect(form.touched.age).toBe(true)
    expect(form.errors.age).toEqual([])

    // setFieldTouched(false) untouches without throwing
    form.setFieldTouched('age', false)
    expect(form.touched.age).toBe(false)

    // reset restores defaults and clears flags/errors
    form.reset()
    expect(form.values.username).toBe('')
    expect(form.errors.username).toEqual([])
    expect(form.isDirty).toBe(false)
    expect(form.isValid).toBe(true)
    expect(form.touched.age).toBe(false)
  })

  it('handleSubmit prevents default, marks all fields touched, validates, and submits a non-reactive snapshot', async () => {
    const form = useForm(
      {
        email: v.required().email(),
        name: v.required(),
      },
      { email: 'bad-email', name: '' },
    )

    const submitted: Array<Record<string, unknown>> = []
    const submitHandler = form.handleSubmit(async (vals) => {
      submitted.push(vals)
    })

    let prevented = false
    const fakeEvent = {
      preventDefault() {
        prevented = true
      },
    } as unknown as Event

    // Invalid submission should NOT invoke onSubmit
    await submitHandler(fakeEvent)
    expect(prevented).toBe(true)
    expect(form.touched.email).toBe(true)
    expect(form.touched.name).toBe(true)
    expect(submitted).toEqual([])

    // Valid submission invokes onSubmit with plain snapshot
    form.setValues({ email: 'good@example.com', name: 'Ada' })
    await submitHandler()
    expect(submitted).toEqual([{ email: 'good@example.com', name: 'Ada' }])

    // Mutating form afterwards does not mutate the previously submitted snapshot
    form.setFieldValue('name', 'Changed')
    expect(submitted[0].name).toBe('Ada')
  })
})
