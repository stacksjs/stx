/**
 * `x-no-cloak` is a marker for the server's cloak pass and has no value. The
 * runtime took it for a binding of an attribute named `no-cloak` and compiled
 * its empty value, `return ()`. That never parses, so it was never cached and
 * every element tried again. Under a policy without `unsafe-eval` each attempt
 * was a `script-src` violation: 24 on one register page.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { classifyAttribute } from '../../src/binding-manifest'
import { generateSignalsRuntimeDev } from '../../src/signals'
import { installNodeConstants, shimAttributes } from '../../test-utils/dom-runtime-shim'

// eslint-disable-next-line ts/no-explicit-any
declare const window: any
// eslint-disable-next-line ts/no-explicit-any
declare const document: any

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30))
const NativeFunction = globalThis.Function
let booted = 0
let compiled: string[] = []

async function boot(markup: string, scope: Record<string, unknown>): Promise<void> {
  const name = `no_cloak_${++booted}`
  window[`__stx_setup_${name}`] = () => scope
  document.body.innerHTML = `<main data-stx="__stx_setup_${name}">${markup}</main>`
  shimAttributes(document.body)
  document.dispatchEvent(new window.Event('DOMContentLoaded'))
  await settle()
}

describe('x-no-cloak in the browser', () => {
  beforeEach(() => {
    installNodeConstants()
    globalThis.MutationObserver = window.MutationObserver
    delete window.__stx_host
    // eslint-disable-next-line no-new-func
    new Function(generateSignalsRuntimeDev())()
    compiled = []
    globalThis.Function = new Proxy(NativeFunction, {
      construct(target, args) {
        compiled.push(String(args.at(-1)))
        return Reflect.construct(target, args)
      },
    })
  })

  afterEach(() => {
    globalThis.Function = NativeFunction
  })

  it('is not compiled as an expression', async () => {
    const shown = window.stx.state(true)
    await boot('<p data-id="probe" :show="shown()" x-no-cloak :text="shown() ? \'yes\' : \'no\'">yes</p>', { shown })

    // The bindings beside it did compile, so the probe sees what the runtime does.
    expect(compiled.some(body => body.includes('shown()'))).toBe(true)
    expect(compiled.filter(body => /^return \(\s*\)$/.test(body))).toEqual([])
  })

  it('is not a binding in the manifest either', () => {
    expect(classifyAttribute('x-no-cloak')).toBeNull()
    expect(classifyAttribute('x-cloak')).toBeNull()
  })

  it('leaves no attribute named after it, and the bindings beside it work', async () => {
    const shown = window.stx.state(true)
    await boot('<p data-id="probe" x-no-cloak :text="shown() ? \'yes\' : \'no\'">yes</p>', { shown })
    const probe = document.querySelector('[data-id="probe"]')

    expect(probe.hasAttribute('no-cloak')).toBe(false)
    shown.set(false)
    await settle()
    expect(probe.textContent).toBe('no')
  })
})
