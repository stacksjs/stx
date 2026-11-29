/**
 * Shared test harness for running upstream `vuejs/core` specs against `stx`.
 *
 * Provides Vue's Vitest warning matchers (`toHaveBeenWarned`,
 * `toHaveBeenWarnedLast`, `toHaveBeenWarnedTimes`) and `vi.fn()` on top of
 * `bun:test` so upstream assertions can run verbatim.
 */

import { afterEach, beforeEach, expect, mock, spyOn } from 'bun:test'

declare module 'bun:test' {
  interface Matchers<T> {
    toHaveBeenWarned(): void
    toHaveBeenWarnedLast(): void
    toHaveBeenWarnedTimes(n: number): void
  }
}

let warnSpy: ReturnType<typeof spyOn> | null = null
const asserted = new Set<string>()
let matchersRegistered = false

function formatWarnArgs(args: unknown[]): string {
  return args.map(a => (typeof a === 'string' ? a : String(a))).join(' ')
}

export function registerVueWarnMatchers(): void {
  if (!matchersRegistered) {
    matchersRegistered = true
    expect.extend({
      toHaveBeenWarned(received: unknown) {
        const expected = String(received)
        asserted.add(expected)
        const calls = warnSpy ? warnSpy.mock.calls.map(formatWarnArgs) : []
        const pass = calls.some(msg => msg.includes(expected))
        return {
          pass,
          message: () => pass
            ? `Expected "${expected}" NOT to have been warned, but it was.`
            : `Expected "${expected}" to have been warned.\nReceived warnings:\n${calls.map(c => `  - ${c}`).join('\n') || '  (none)'}`,
        }
      },
      toHaveBeenWarnedLast(received: unknown) {
        const expected = String(received)
        asserted.add(expected)
        const calls = warnSpy ? warnSpy.mock.calls.map(formatWarnArgs) : []
        const last = calls[calls.length - 1] ?? ''
        const pass = last.includes(expected)
        return {
          pass,
          message: () => pass
            ? `Expected last warning NOT to contain "${expected}".`
            : `Expected last warning to contain "${expected}".\nLast warning: "${last}"\nAll warnings:\n${calls.map(c => `  - ${c}`).join('\n') || '  (none)'}`,
        }
      },
      toHaveBeenWarnedTimes(received: unknown, n: number) {
        const expected = String(received)
        asserted.add(expected)
        const calls = warnSpy ? warnSpy.mock.calls.map(formatWarnArgs) : []
        const count = calls.filter(msg => msg.includes(expected)).length
        const pass = count === n
        return {
          pass,
          message: () => `Expected "${expected}" to have been warned ${n} time(s), received ${count}.\nAll warnings:\n${calls.map(c => `  - ${c}`).join('\n') || '  (none)'}`,
        }
      },
    })
  }

  beforeEach(() => {
    asserted.clear()
    warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy?.mockRestore()
    warnSpy = null
  })
}

export const vi = {
  fn: mock,
}
