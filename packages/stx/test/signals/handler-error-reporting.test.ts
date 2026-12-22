/**
 * An error thrown by an event handler reaches `window`, as it does from a
 * plain `onclick`. The runtime catches it so that one bad handler cannot stop
 * the others, and used to leave only a console warning: an error reporter
 * listening for `error` events never heard of a bug behind a button.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { generateSignalsRuntime, generateSignalsRuntimeDev } from '../../src/signals'
import { installNodeConstants, shimAttributes } from '../../test-utils/dom-runtime-shim'

// eslint-disable-next-line ts/no-explicit-any
declare const window: any
// eslint-disable-next-line ts/no-explicit-any
declare const document: any

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30))

let booted = 0
async function boot(markup: string, scope: Record<string, unknown>): Promise<void> {
  const name = `throwing_handler_${++booted}`
  window[`__stx_setup_${name}`] = () => scope
  document.body.innerHTML = `<main data-stx="__stx_setup_${name}">${markup}</main>`
  shimAttributes(document.body)
  document.dispatchEvent(new window.Event('DOMContentLoaded'))
  await settle()
}

for (const [build, runtime] of [['development', generateSignalsRuntimeDev], ['production', generateSignalsRuntime]] as const) {
  describe(`an error in an event handler (${build} runtime)`, () => {
    const reported: unknown[] = []
    let before: unknown
    let warn: ReturnType<typeof spyOn>

    beforeAll(() => {
      installNodeConstants()
      globalThis.MutationObserver = window.MutationObserver
      before = window.reportError
      warn = spyOn(console, 'warn').mockImplementation(() => {})
      // eslint-disable-next-line no-new-func
      new Function(runtime())()
    })
    afterAll(() => {
      window.reportError = before
      warn.mockRestore()
    })
    beforeEach(() => {
      reported.length = 0
      warn.mockClear()
      window.reportError = (error: unknown) => reported.push(error)
    })

    it('is reported to the window, once, with the warning that names the expression', async () => {
      const bug = new Error('bug behind a button')
      const count = window.stx.state(0)
      await boot('<button data-fail @click="fail(count)">go</button>', { count, fail: () => { throw bug } })
      document.querySelector('[data-fail]').click()
      expect(reported).toEqual([bug])
      expect(warn.mock.calls.filter((call: unknown[]) => call[0] === '[STX] Handler error:')).toEqual([['[STX] Handler error:', 'fail(count)', bug]])
    })

    it('leaves the other handlers working', async () => {
      const ran: string[] = []
      await boot('<button data-fail @click="missing.property()">a</button><button data-ok @click="ok()">b</button>', { missing: null, ok: () => ran.push('ok') })
      document.querySelector('[data-fail]').click()
      document.querySelector('[data-ok]').click()
      expect(reported).toHaveLength(1)
      expect(reported[0]).toBeInstanceOf(TypeError)
      expect(ran).toEqual(['ok'])
    })

    it('still only warns where the host has no reportError', async () => {
      window.reportError = undefined
      await boot('<button data-fail @click="fail()">go</button>', { fail: () => { throw new Error('quiet') } })
      expect(() => document.querySelector('[data-fail]').click()).not.toThrow()
      expect(warn.mock.calls.some((call: unknown[]) => call[0] === '[STX] Handler error:')).toBe(true)
    })
  })
}
