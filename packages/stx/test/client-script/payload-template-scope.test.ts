/**
 * A value the server sends with `defineClientPayload` is a template binding,
 * not only a client-script one. The bridge declared `var plans = …` inside the
 * page setup, but the scope the setup returned listed only what the client
 * script declared itself, so `{{ plans.length }}` or `:for="plan in plans"`
 * saw nothing while a function in the script could read it.
 */
import { describe, expect, it } from 'bun:test'
import { extractBridgeData } from '../../src/client-script'
import { processScriptSetup } from '../../src/signal-processing'

const plans = [{ key: 'free' }, { key: 'pro' }]

/** Run the generated setup function and return the scope it hands the template. */
function runSetup(setupCode: string): Record<string, unknown> {
  const body = /<script[^>]*data-stx-page-setup[^>]*>([\s\S]*?)<\/script>/.exec(setupCode)![1]!
  const name = /function (\w+)\(\)/.exec(body)![1]!
  const stx = new Proxy({}, { get: () => (value: unknown) => typeof value === 'function' ? value : () => value })
  const window = { stx } as Record<string, unknown>
  // eslint-disable-next-line no-new-func
  return new Function('window', `${body}\nreturn ${name}();`)(window)
}

describe('defineClientPayload values in the template scope', () => {
  it('exposes a declared payload value the client script only reads inside a function', async () => {
    const template = '<script>const view = state("ready")\nfunction first() { return plans[0].key }</script><main>{{ plans.length }}</main>'
    const { setupCode } = await processScriptSetup(template, undefined, extractBridgeData({ plans, __stxClientPayload: { plans } }))
    const scope = runSetup(setupCode!)
    expect(scope.plans).toEqual(plans)
    expect((scope.first as () => string)()).toBe('free')
  })

  it('exposes a scraped server value the client references', async () => {
    const template = '<script>const count = state(initial)</script><main>{{ initial }}</main>'
    const { setupCode } = await processScriptSetup(template, undefined, extractBridgeData({ initial: 3 }))
    expect(runSetup(setupCode!).initial).toBe(3)
  })

  it('leaves a name the client declares itself to the client', async () => {
    const template = '<script>const plans = state([])</script><main></main>'
    const { setupCode } = await processScriptSetup(template, undefined, extractBridgeData({ plans, __stxClientPayload: { plans } }))
    expect(setupCode).not.toContain('var plans')
  })
})
