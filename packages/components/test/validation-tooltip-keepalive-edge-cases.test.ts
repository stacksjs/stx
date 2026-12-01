import { afterEach, describe, expect, it, mock } from 'bun:test'
import { assert, clearErrorHandler, ComponentError, createDebugger, devAssert, errorBoundary, ErrorTypes, handleError, setErrorHandler, warn, wrapErrorHandler } from '../src/utils/error-handling'
import { createComponentPool, createKeepAlive, createLRUCache, createStateManager } from '../src/utils/keep-alive'
import { assertProp, createPropValidator, PropTypes, validateProps, warnProp } from '../src/utils/prop-validation'
import { measureTooltipPosition, tooltipPosition, trackNativePopup } from '../src/utils/tooltip-position'

describe('components utils/prop-validation edge cases', () => {
  it('validates primitive and boundary values including NaN, null, arrays, and functions', () => {
    expect(PropTypes.number.validate(0, 'n', 'C')).toBe(true)
    expect(PropTypes.number.validate(-0, 'n', 'C')).toBe(true)
    expect(PropTypes.number.validate(Number.NaN, 'n', 'C')).toBe(false)
    expect(PropTypes.number.validate('42', 'n', 'C')).toBe(false)

    // object rejects null and arrays
    expect(PropTypes.object.validate({}, 'o', 'C')).toBe(true)
    expect(PropTypes.object.validate(null, 'o', 'C')).toBe(false)
    expect(PropTypes.object.validate([], 'o', 'C')).toBe(false)

    // array accepts only arrays
    expect(PropTypes.array.validate([], 'a', 'C')).toBe(true)
    expect(PropTypes.array.validate({}, 'a', 'C')).toBe(false)

    // any accepts everything including null/undefined/NaN
    expect(PropTypes.any.validate(undefined, 'x', 'C')).toBe(true)
    expect(PropTypes.any.validate(null, 'x', 'C')).toBe(true)
    expect(PropTypes.any.validate(Number.NaN, 'x', 'C')).toBe(true)

    expect(PropTypes.func.validate(() => {}, 'f', 'C')).toBe(true)
    expect(PropTypes.func.validate({}, 'f', 'C')).toBe(false)
  })

  it('validates composed PropTypes: oneOf, oneOfType, arrayOf, shape, instanceOf, custom', () => {
    const size = PropTypes.oneOf(['sm', 'md', 'lg'])
    expect(size.validate('md', 'size', 'Btn')).toBe(true)
    expect(size.validate('xl', 'size', 'Btn')).toBe(false)
    expect(size.message('xl', 'size', 'Btn')).toContain('"sm", "md", "lg"')

    const idType = PropTypes.oneOfType([PropTypes.string, PropTypes.number])
    expect(idType.validate('abc', 'id', 'Btn')).toBe(true)
    expect(idType.validate(123, 'id', 'Btn')).toBe(true)
    expect(idType.validate(true, 'id', 'Btn')).toBe(false)

    const nums = PropTypes.arrayOf(PropTypes.number)
    expect(nums.validate([], 'nums', 'List')).toBe(true)
    expect(nums.validate([1, 2, 3], 'nums', 'List')).toBe(true)
    expect(nums.validate([1, Number.NaN], 'nums', 'List')).toBe(false)
    expect(nums.validate('not-array', 'nums', 'List')).toBe(false)

    const userShape = PropTypes.shape({
      name: PropTypes.string.required,
      age: PropTypes.range(0, 150),
    })
    expect(userShape.validate({ name: 'Ada' }, 'user', 'Card')).toBe(true)
    expect(userShape.validate({ name: 'Ada', age: 36 }, 'user', 'Card')).toBe(true)
    expect(userShape.validate({ age: 36 }, 'user', 'Card')).toBe(false)
    expect(userShape.validate({ name: 'Ada', age: -1 }, 'user', 'Card')).toBe(false)
    expect(userShape.validate(null, 'user', 'Card')).toBe(false)
    expect(userShape.validate([], 'user', 'Card')).toBe(false)

    const dateValidator = PropTypes.instanceOf(Date)
    expect(dateValidator.validate(new Date(), 'd', 'Cal')).toBe(true)
    expect(dateValidator.validate('2026-01-01', 'd', 'Cal')).toBe(false)

    const evenStringMsg = PropTypes.custom(v => typeof v === 'number' && v % 2 === 0, 'Must be even')
    expect(evenStringMsg.validate(4, 'n', 'C')).toBe(true)
    expect(evenStringMsg.validate(3, 'n', 'C')).toBe(false)
    expect(evenStringMsg.message(3, 'n', 'C')).toBe('Must be even')

    const evenFnMsg = PropTypes.custom(v => v === 42, (v, p, c) => `${c}.${p} got ${v}`)
    expect(evenFnMsg.message(7, 'answer', 'Oracle')).toBe('Oracle.answer got 7')
  })

  it('validates min, max, range, pattern, email, and url boundary cases', () => {
    expect(PropTypes.min(5).validate(5, 'n', 'C')).toBe(true)
    expect(PropTypes.min(5).validate(4.999, 'n', 'C')).toBe(false)
    expect(PropTypes.max(10).validate(10, 'n', 'C')).toBe(true)
    expect(PropTypes.max(10).validate(10.001, 'n', 'C')).toBe(false)
    expect(PropTypes.range(0, 100).validate(0, 'n', 'C')).toBe(true)
    expect(PropTypes.range(0, 100).validate(100, 'n', 'C')).toBe(true)
    expect(PropTypes.range(0, 100).validate(101, 'n', 'C')).toBe(false)

    expect(PropTypes.pattern(/^[A-Z]{3}$/).validate('ABC', 'code', 'C')).toBe(true)
    expect(PropTypes.pattern(/^[A-Z]{3}$/).validate('ab', 'code', 'C')).toBe(false)
    expect(PropTypes.pattern(/^[A-Z]{3}$/).validate(123, 'code', 'C')).toBe(false)

    expect(PropTypes.email.validate('a@b.co', 'email', 'C')).toBe(true)
    expect(PropTypes.email.validate('no-at-sign.com', 'email', 'C')).toBe(false)
    expect(PropTypes.email.validate('a b@c.com', 'email', 'C')).toBe(false)
    expect(PropTypes.email.validate(null, 'email', 'C')).toBe(false)

    expect(PropTypes.url.validate('https://example.com/path?x=1', 'href', 'C')).toBe(true)
    expect(PropTypes.url.validate('not a url', 'href', 'C')).toBe(false)
    expect(PropTypes.url.validate(123, 'href', 'C')).toBe(false)
  })

  it('validateProps, createPropValidator, assertProp, and warnProp handle required/optional/throw options', () => {
    const schema = {
      title: PropTypes.string.required,
      count: PropTypes.number,
    }

    const ok = validateProps('Card', { title: 'Hi' }, schema, { logWarnings: false })
    expect(ok).toEqual({ valid: true, errors: [] })

    const missing = validateProps('Card', {}, schema, { logWarnings: false })
    expect(missing.valid).toBe(false)
    expect(missing.errors[0]).toContain('Required prop `title`')

    expect(() => validateProps('Card', { title: 42 }, schema, { throwOnError: true, logWarnings: false }))
      .toThrow('Prop validation failed for `Card`')

    const validateCard = createPropValidator('Card', schema, { logWarnings: false })
    expect(validateCard({ title: 'Ok', count: 'bad' }).valid).toBe(false)

    expect(() => assertProp('hello', PropTypes.string, 'greeting')).not.toThrow()
    expect(() => assertProp(123, PropTypes.string, 'greeting')).toThrow('expected `string`')

    const origWarn = console.warn
    const warnMock = mock(() => {})
    console.warn = warnMock
    try {
      warnProp('ok', PropTypes.string, 'x')
      expect(warnMock).not.toHaveBeenCalled()
      warnProp(99, PropTypes.string, 'x')
      expect(warnMock).toHaveBeenCalledTimes(1)
    }
    finally {
      console.warn = origWarn
    }
  })
})

describe('components utils/tooltip-position edge cases', () => {
  it('flips on every edge when preferred side overflows and opposite side fits', () => {
    const viewport = { width: 400, height: 300 }
    const panel = { width: 100, height: 40 }

    // Top overflows -> flips to bottom
    const fromTop = tooltipPosition({ left: 150, right: 250, top: 10, bottom: 30 }, panel, viewport, 'top')
    expect(fromTop.side).toBe('bottom')
    expect(fromTop.top).toBe(38)

    // Bottom overflows -> flips to top
    const fromBottom = tooltipPosition({ left: 150, right: 250, top: 260, bottom: 290 }, panel, viewport, 'bottom')
    expect(fromBottom.side).toBe('top')
    expect(fromBottom.top).toBe(212)

    // Left overflows -> flips to right
    const fromLeft = tooltipPosition({ left: 10, right: 30, top: 130, bottom: 170 }, panel, viewport, 'left')
    expect(fromLeft.side).toBe('right')
    expect(fromLeft.left).toBe(38)

    // Right overflows -> flips to left
    const fromRight = tooltipPosition({ left: 360, right: 390, top: 130, bottom: 170 }, panel, viewport, 'right')
    expect(fromRight.side).toBe('left')
    expect(fromRight.left).toBe(252)
  })

  it('clamps panel and arrow inside tiny viewports and invalid preferred sides', () => {
    const pos = tooltipPosition(
      { left: 0, right: 10, top: 0, bottom: 10 },
      { width: 80, height: 30 },
      { width: 200, height: 200 },
      'invalid' as unknown as 'top',
    )
    expect(pos.side).toBe('bottom')
    expect(pos.left).toBe(8)
    expect(pos.arrowX).toBeGreaterThanOrEqual(8)
    expect(pos.arrowX).toBeLessThanOrEqual(72)
  })

  it('measureTooltipPosition validates native units/coordinateSpace and subtracts parent origin', async () => {
    const trigger = {
      measure: async () => ({
        x: 100,
        y: 120,
        width: 40,
        height: 20,
        viewportWidth: 400,
        viewportHeight: 400,
        unit: 'points' as const,
        coordinateSpace: 'screenViewport' as const,
      }),
    }
    const parent = {
      measure: async () => ({
        x: 20,
        y: 30,
        width: 300,
        height: 300,
        viewportWidth: 400,
        viewportHeight: 400,
        unit: 'points' as const,
        coordinateSpace: 'screenViewport' as const,
      }),
    }
    const panel = {
      parentElement: parent,
      measure: async () => ({
        x: 0,
        y: 0,
        width: 80,
        height: 30,
        viewportWidth: 400,
        viewportHeight: 400,
        unit: 'points' as const,
        coordinateSpace: 'screenViewport' as const,
      }),
    }

    const rel = await measureTooltipPosition(trigger, panel, 'top', false)
    expect(rel).not.toBeNull()
    expect(rel!.side).toBe('top')
    expect(rel!.left).toBe(60)
    expect(rel!.top).toBe(52)

    // Viewport presentation skips parent origin subtraction
    const abs = await measureTooltipPosition(trigger, panel, 'top', true)
    expect(abs!.left).toBe(80)
    expect(abs!.top).toBe(82)

    // Zero-sized panel returns null
    const zeroPanel = {
      measure: async () => ({
        x: 0,
        y: 0,
        width: 0,
        height: 30,
        viewportWidth: 400,
        viewportHeight: 400,
        unit: 'points' as const,
        coordinateSpace: 'screenViewport' as const,
      }),
    }
    expect(await measureTooltipPosition(trigger, zeroPanel)).toBeNull()

    // Mismatched units throw
    const badUnitPanel = {
      measure: async () => ({
        x: 0,
        y: 0,
        width: 50,
        height: 20,
        viewportWidth: 400,
        viewportHeight: 400,
        unit: 'dp' as const,
        coordinateSpace: 'screenViewport' as const,
      }),
    }
    await expect(measureTooltipPosition(trigger, badUnitPanel)).rejects.toThrow('share viewport dimensions')

    // Native trigger paired with non-native panel throws
    await expect(measureTooltipPosition(trigger, document.createElement('div'))).rejects.toThrow('native viewMeasure')
  })

  it('trackNativePopup deduplicates identical styles, warns once on error, and unsubscribes cleanly', async () => {
    let layoutCb: (() => void) | null = null
    let unsubscribed = false
    const applied: Array<Record<string, unknown>> = []
    const warnings: string[] = []

    const trigger = {
      measure: async () => ({
        x: 100,
        y: 100,
        width: 40,
        height: 20,
        viewportWidth: 400,
        viewportHeight: 400,
        unit: 'points' as const,
        coordinateSpace: 'screenViewport' as const,
      }),
      observeLayout: (cb: () => void) => {
        layoutCb = cb
        return () => {
          unsubscribed = true
        }
      },
    }
    const panel = {
      measure: async () => ({
        x: 0,
        y: 0,
        width: 60,
        height: 20,
        viewportWidth: 400,
        viewportHeight: 400,
        unit: 'points' as const,
        coordinateSpace: 'screenViewport' as const,
      }),
    }

    const stop = trackNativePopup(trigger, panel, 'top', s => applied.push(s), m => warnings.push(m))
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(applied.length).toBe(1)

    // Re-trigger with unchanged bounds -> no duplicate apply
    layoutCb?.()
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(applied.length).toBe(1)

    stop()
    expect(unsubscribed).toBe(true)

    // Error path warns once
    const failingTrigger = {
      measure: async () => {
        throw new Error('bridge unavailable')
      },
    }
    const stopErr = trackNativePopup(failingTrigger, panel, 'top', () => {}, m => warnings.push(m))
    await new Promise(resolve => setTimeout(resolve, 15))
    stopErr()
    expect(warnings.length).toBe(1)
    expect(warnings[0]).toContain('bridge unavailable')
  })
})

describe('components utils/keep-alive edge cases', () => {
  it('enforces LRU eviction, include/exclude RegExp & array filters, lifecycle hooks, and TTL expiry', async () => {
    const events: string[] = []
    const ka = createKeepAlive({
      max: 2,
      ttl: 25,
      include: /^keep-/,
      exclude: ['keep-blocked'],
      hooks: {
        onMount: inst => events.push(`global:mount:${inst.id}`),
        onActivate: inst => events.push(`global:act:${inst.id}`),
        onDeactivate: inst => events.push(`global:deact:${inst.id}`),
        onUnmount: inst => events.push(`global:unmount:${inst.id}`),
      },
    })

    const now = Date.now()
    // Excluded and non-matching types are not cached
    ka.cache('skip1', { id: 'skip1', type: 'other', createdAt: now, lastAccessedAt: now })
    ka.cache('skip2', { id: 'skip2', type: 'keep-blocked', createdAt: now, lastAccessedAt: now })
    expect(ka.size()).toBe(0)

    ka.cache('a', { id: 'a', type: 'keep-a', createdAt: now, lastAccessedAt: now }, {
      onSave: () => ({ scroll: 120 }),
      onRestore: (_inst, state) => events.push(`restore:${state.scroll}`),
    })
    ka.cache('b', { id: 'b', type: 'keep-b', createdAt: now, lastAccessedAt: now })

    // Touch 'a' so 'b' becomes LRU
    expect(ka.get('a')?.id).toBe('a')
    expect(ka.deactivate('a')).toBe(true)
    expect(ka.deactivate('missing')).toBe(false)
    expect(ka.activate('a')?.state).toEqual({ scroll: 120 })
    expect(ka.activate('missing')).toBeNull()

    // Caching 'c' evicts 'b' (LRU)
    ka.cache('c', { id: 'c', type: 'keep-c', createdAt: now, lastAccessedAt: now })
    expect(ka.has('b')).toBe(false)
    expect(ka.has('a')).toBe(true)
    expect(ka.has('c')).toBe(true)
    expect(events).toContain('restore:120')
    expect(events).toContain('global:deact:b')

    const stats = ka.getStats()
    expect(stats.hits).toBe(2)
    expect(stats.misses).toBe(1)
    expect(stats.hitRate).toBeCloseTo(2 / 3)
    expect(ka.keys()).toEqual(['a', 'c'])

    // Wait for TTL expiry and prune
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(ka.prune()).toBe(2)
    expect(ka.size()).toBe(0)
    expect(ka.remove('nonexistent')).toBe(false)

    ka.clear()
    expect(ka.getStats().hits).toBe(0)
    expect(ka.getStats().hitRate).toBe(0)
  })

  it('exercises createLRUCache, createStateManager deep cloning, and createComponentPool maxSize/reset', () => {
    const lru = createLRUCache<number>(2)
    lru.set('a', 1)
    lru.set('b', 2)
    // Refresh 'a' so 'b' is evicted next
    expect(lru.get('a')).toBe(1)
    lru.set('c', 3)
    expect(lru.has('b')).toBe(false)
    expect(lru.keys()).toEqual(['a', 'c'])
    expect(lru.values()).toEqual([1, 3])
    expect(lru.size).toBe(2)
    const pairs: Array<[string, number]> = []
    lru.forEach((v, k) => pairs.push([k, v]))
    expect(pairs).toEqual([['a', 1], ['c', 3]])
    expect(lru.delete('a')).toBe(true)
    lru.clear()
    expect(lru.size).toBe(0)

    const sm = createStateManager()
    const orig = { nested: { count: 1 } }
    sm.save('s1', orig)
    orig.nested.count = 999
    const restored = sm.restore('s1')
    expect(restored).toEqual({ nested: { count: 1 } })
    restored!.nested.count = 555
    expect(sm.restore('s1')).toEqual({ nested: { count: 1 } })
    expect(sm.restore('missing')).toBeNull()
    expect(sm.has('s1')).toBe(true)
    expect(sm.keys()).toEqual(['s1'])
    expect(sm.size).toBe(1)
    expect(sm.remove('s1')).toBe(true)
    sm.clear()

    let created = 0
    const pool = createComponentPool(
      () => ({ id: ++created, dirty: false }),
      { maxSize: 1, reset: item => { item.dirty = false } },
    )
    const i1 = pool.acquire()
    const i2 = pool.acquire()
    i1.dirty = true
    i2.dirty = true
    pool.release(i1)
    // Pool maxSize is 1 -> second release is dropped
    pool.release(i2)
    const reused = pool.acquire()
    expect(reused).toBe(i1)
    expect(reused.dirty).toBe(false)
  })
})

describe('components utils/error-handling edge cases', () => {
  afterEach(() => {
    clearErrorHandler()
  })

  it('formats ComponentError with full context and serializes via toJSON', () => {
    const err = new ComponentError('Dialog', 'Bad prop', {
      prop: 'open',
      received: 'maybe',
      expected: [true, false],
      details: 'Must be boolean',
      docsUrl: 'https://docs.example.com/dialog',
    })

    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('ComponentError')
    expect(err.component).toBe('Dialog')
    expect(err.message).toContain('[Dialog] Bad prop')
    expect(err.message).toContain('Prop: "open"')
    expect(err.message).toContain('Received: "maybe"')
    expect(err.message).toContain('Expected: true, false')
    expect(err.message).toContain('Documentation: https://docs.example.com/dialog')

    const json = err.toJSON()
    expect(json.name).toBe('ComponentError')
    expect(json.component).toBe('Dialog')
    expect(json.context?.prop).toBe('open')
  })

  it('constructs all ErrorTypes factories accurately', () => {
    expect(ErrorTypes.invalidProp('Btn', 'size', 'xl', ['sm', 'lg']).message).toContain('one of the allowed values')
    expect(ErrorTypes.invalidProp('Btn', 'size', 5, 'string').message).toContain('expected type')
    expect(ErrorTypes.requiredProp('Btn', 'label').message).toContain('Required prop "label"')
    expect(ErrorTypes.invalidType('Btn', 'count', 'x', 'number').message).toContain('received string')
    expect(ErrorTypes.componentNotFound('Ghost').message).toContain('Component "Ghost" not found')
    expect(ErrorTypes.invalidChildren('List', 123, 'ListItem[]').message).toContain('Invalid children')
    expect(ErrorTypes.stateUpdate('Counter', 'n', new Error('frozen')).message).toContain('frozen')
    expect(ErrorTypes.eventHandler('Btn', 'click', new Error('kaput')).message).toContain('kaput')
    expect(ErrorTypes.render('Card', new Error('syntax')).message).toContain('syntax')
  })

  it('handleError invokes global handler, survives throwing handler, and respects throwError flag', () => {
    const origError = console.error
    console.error = mock(() => {})
    try {
      const seen: Error[] = []
      setErrorHandler((e) => {
        seen.push(e)
        throw new Error('handler crashed')
      })

      const err = new Error('boom')
      expect(() => handleError(err, { throwError: false, logError: false })).not.toThrow()
      expect(seen).toEqual([err])

      expect(() => handleError(err, { throwError: true, logError: false })).toThrow('boom')
    }
    finally {
      console.error = origError
    }
  })

  it('wrapErrorHandler wraps both sync throws and async rejections, errorBoundary returns fallback', async () => {
    const captured: Error[] = []
    setErrorHandler(e => captured.push(e))
    const origError = console.error
    const origLog = console.log
    const origGroup = console.group
    const origGroupEnd = console.groupEnd
    const origWarn = console.warn
    console.error = mock(() => {})
    console.log = mock(() => {})
    console.group = mock(() => {})
    console.groupEnd = mock(() => {})
    console.warn = mock(() => {})

    try {
      const okFn = wrapErrorHandler((a: number, b: number) => a + b, 'Calc', 'add')
      expect(okFn(2, 3)).toBe(5)

      const syncFail = wrapErrorHandler(() => {
        throw new Error('sync-err')
      }, 'Calc', 'sync')
      expect(() => syncFail()).toThrow('Error in "sync" event handler')

      const asyncFail = wrapErrorHandler(async () => {
        throw new Error('async-err')
      }, 'Calc', 'async')
      await expect(asyncFail()).rejects.toThrow('Error in "async" event handler')

      expect(errorBoundary('Widget', () => 'ok', 'fallback')).toBe('ok')
      expect(errorBoundary('Widget', () => {
        throw new Error('render-boom')
      }, 'fallback')).toBe('fallback')

      expect(() => assert(true, new Error('nope'))).not.toThrow()
      expect(() => assert(false, new Error('failed-assert'))).toThrow('failed-assert')
      expect(() => devAssert(false, new Error('dev-assert'))).toThrow('dev-assert')

      warn('Badge', 'Deprecated prop', { prop: 'old' })
      const dbg = createDebugger('Badge')
      dbg.log('hello')
      dbg.warn('careful')
      dbg.error('fatal')
      expect(captured.length).toBeGreaterThanOrEqual(4)
    }
    finally {
      console.error = origError
      console.log = origLog
      console.group = origGroup
      console.groupEnd = origGroupEnd
      console.warn = origWarn
    }
  })
})
