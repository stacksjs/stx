import { describe, expect, it, spyOn } from 'bun:test'
import { evaluateExpression } from '../src/expressions'
import {
  configureSafeEvaluator,
  createSafeContext,
  createSafeFunction,
  evaluateCompiledExpression,
  resetSafeEvaluatorConfig,
  safeEvaluate,
  safeEvaluateCondition,
} from '../src/safe-evaluator'
import { warnUnbalancedTags } from '../src/template-tag-balance'

/**
 * Two hot paths, made cheaper without changing what they answer
 * (stacksjs/stacks#3035): a context key's dangerous-name verdict is worked
 * out once and remembered, and parameters are put in canonical order by code
 * unit rather than by locale.
 */

describe('dangerous context keys, remembered', () => {
  it('drops the same keys on every call, and keeps the ones that only look alike', () => {
    const context = { constructor: 1, prototype: 2, __proto__x: 3, prototypeName: 4, ok: 5, evaluation: 6 }
    for (let call = 0; call < 3; call++) {
      const safe = createSafeContext(context)
      expect(Object.hasOwn(safe, 'constructor')).toBe(false)
      expect(Object.hasOwn(safe, 'prototype')).toBe(false)
      expect(Object.hasOwn(safe, '__proto__x')).toBe(false)
      // Word boundaries: these contain a dangerous word but are not one.
      expect(safe.prototypeName).toBe(4)
      expect(safe.evaluation).toBe(6)
      expect(safe.ok).toBe(5)
    }
  })
})

describe('parameter order', () => {
  it('evaluates the same expression correctly whatever order the keys arrive in', () => {
    const forward = createSafeFunction('a - b', ['a', 'b'])
    const reversed = createSafeFunction('a - b', ['b', 'a'])
    expect(forward(5, 2)).toBe(3)
    expect(reversed(2, 5)).toBe(3)
  })

  it('keeps upper- and lower-case names apart, where code-unit and locale order differ', () => {
    // Code-unit order puts `Bx` before `ax`; a locale compare puts `ax` first.
    // Either is canonical; what matters is that each value reaches its name.
    const keys = ['ax', 'Bx', 'bx', 'Ax']
    const evaluate = createSafeFunction('`${Ax}${Bx}${ax}${bx}`', keys)
    expect(evaluate('a', 'B', 'b', 'A')).toBe('ABab')
  })
})

describe('candidate-identifier evaluation on wide and edge-case contexts', () => {
  it('evaluates wide contexts without touching or sanitizing unrelated properties', () => {
    const wide = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`pageValue${i}`, i]))
    let unrelatedGetterCalled = false

    for (let i = 0; i < 5; i++) {
      const ctx: Record<string, unknown> = { ...wide, row: { enabled: i % 2 === 0, price: 10 + i } }
      Object.defineProperty(ctx, 'unrelatedTrap', {
        enumerable: true,
        get() {
          unrelatedGetterCalled = true
          return 'trap'
        },
      })
      expect(safeEvaluateCondition('row.enabled && pageValue42 === 42', ctx)).toBe(i % 2 === 0)
      expect(safeEvaluate<number>('row.price + pageValue10', ctx)).toBe(20 + i)
      expect(evaluateExpression('row.enabled ? "yes" : "no"', ctx)).toBe(i % 2 === 0 ? 'yes' : 'no')
    }
    expect(unrelatedGetterCalled).toBe(false)
  })

  it('handles template literals, regexes with quotes, arrow fns, typeof, own-undefined, non-enumerables, and >30 identifiers', () => {
    expect(safeEvaluate<string>('`Hello ${name}!`', { name: 'STX' })).toBe('Hello STX!')
    expect(safeEvaluate<boolean>('/\'/.test(text)', { text: 'it\'s' })).toBe(true)
    expect(safeEvaluate<number>('items.filter(x => x > min).length', { items: [1, 5, 8], min: 3 })).toBe(2)
    expect(safeEvaluate<string>('typeof missingName', {})).toBe('undefined')
    expect(safeEvaluate<string>('typeof presentName', { presentName: 42 })).toBe('number')

    // Explicit own `undefined` is defined (not a missing identifier), while absent keys fail closed
    expect(safeEvaluateCondition('!flag && ok', { flag: undefined, ok: true })).toBe(true)
    expect(safeEvaluateCondition('!flag && ok', { ok: true })).toBe(false)

    // Inherited and non-enumerable properties are not bound from context
    const protoCtx = Object.create({ inherited: true }) as Record<string, unknown>
    protoCtx.ok = true
    expect(safeEvaluateCondition('inherited && ok', protoCtx)).toBe(false)

    const nonEnumCtx: Record<string, unknown> = { ok: true }
    Object.defineProperty(nonEnumCtx, 'secret', { value: true, enumerable: false })
    expect(safeEvaluateCondition('secret && ok', nonEnumCtx)).toBe(false)

    // Null-prototype contexts work identically
    const nullProto = Object.assign(Object.create(null), { a: 7, b: 5 })
    expect(safeEvaluate<number>('a * b', nullProto)).toBe(35)
    expect(evaluateCompiledExpression('a - b', nullProto)).toBe(2)

    // >30 distinct identifiers take the general candidate array path cleanly
    const manyCtx = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`v${i}`, 1]))
    const manyExpr = Array.from({ length: 35 }, (_, i) => `v${i}`).join(' + ')
    expect(safeEvaluate<number>(manyExpr, manyCtx)).toBe(35)
    expect(evaluateCompiledExpression(manyExpr, manyCtx)).toBe(35)

    // Number.isNaN / Number.isFinite defaults, context overrides, safe constructors, and bracket guards
    expect(safeEvaluate<boolean>('isNaN("nope")', {})).toBe(false)
    expect(safeEvaluate<boolean>('isFinite("42")', {})).toBe(false)
    expect(safeEvaluate<boolean>('isNaN("nope")', { isNaN: () => true })).toBe(true)
    expect(safeEvaluate<number>('new Date(ts).getUTCFullYear()', { ts: Date.UTC(2026, 0, 1) })).toBe(2026)

    try {
      configureSafeEvaluator({ allowBracketNotation: true })
      expect(safeEvaluate<string>('obj[k]', { obj: { ok: 'yes' }, k: 'ok' })).toBe('yes')
      expect(safeEvaluate('obj[k]', { obj: {}, k: 'constructor' })).toBeUndefined()
      expect(safeEvaluate('obj[k]', { obj: {}, k: '__proto__' })).toBeUndefined()
    }
    finally {
      resetSafeEvaluatorConfig()
    }
  })

  it('caches clean balanced templates in warnUnbalancedTags while still warning on unbalanced markup', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const clean = '<div><h1>{{ title }}</h1><p>Balanced</p></div>'
      warnUnbalancedTags(clean, 'clean-balance-cache-test.stx')
      warnUnbalancedTags(clean, 'clean-balance-cache-test.stx')
      expect(warn).not.toHaveBeenCalled()

      const broken = '<div><section><p>Unclosed section</div>'
      warnUnbalancedTags(broken, 'broken-balance-cache-test.stx')
      expect(warn).toHaveBeenCalledTimes(1)
    }
    finally {
      warn.mockRestore()
    }
  })
})
