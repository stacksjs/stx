import { afterEach, describe, expect, it } from 'bun:test'
import { processScriptSetup } from '../../src/signal-processing'

describe('production setup script minification', () => {
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    if (originalNodeEnv === undefined)
      delete process.env.NODE_ENV
    else
      process.env.NODE_ENV = originalNodeEnv
  })

  it('strips comments and whitespace from merged setup scripts in production', async () => {
    const template = `
<script client>
  // Long explanatory comment that should never ship to production visitors
  const count = state(0)
  function increment() {
    count.set(count() + 1)
  }
</script>
<button @click="increment()">{{ count }}</button>
`
    process.env.NODE_ENV = 'development'
    const dev = await processScriptSetup(template, '/tmp/counter.stx')
    expect(dev.setupCode).toContain('merged signal script')

    process.env.NODE_ENV = 'production'
    const prod = await processScriptSetup(template, '/tmp/counter.stx')
    expect(prod.setupCode).not.toContain('merged signal script')
    expect(prod.setupCode!.length).toBeLessThan(dev.setupCode!.length)
    expect(prod.setupCode).toContain('window.__stx_latestSetup=')
  })
})
