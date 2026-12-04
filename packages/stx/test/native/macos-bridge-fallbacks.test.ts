import { describe, expect, test } from 'bun:test'
import { installCraftBridge } from '../../src/native/runtime/craft-bridge'
import { STXBridge } from '../../src/native/bridge/protocol'

describe('macOS craft-bridge fallbacks and navigation capability', () => {
  test('falls back browser.open to Linking.openURL and share to Clipboard.write on macOS when host omits those capabilities', async () => {
    const calls: Array<{ module: string, method: string, args: unknown[] }> = []
    let onMessage: ((raw: string) => void) | null = null
    const nativeBridge = {
      platform: 'macos',
      capabilities: ['desktop', 'linking', 'clipboard'],
      postMessage(raw: string) {
        const msg = JSON.parse(raw)
        if (msg.type === 'API_REQUEST') {
          calls.push({ module: msg.payload.module, method: msg.payload.method, args: msg.payload.args })
          queueMicrotask(() => {
            onMessage?.(JSON.stringify({
              type: 'API_RESPONSE',
              correlationId: msg.id,
              payload: { data: true },
            }))
          })
        }
      },
      onMessage(cb: (raw: string) => void) {
        onMessage = cb
      },
    }
    const protocol = new STXBridge()
    protocol.initialize(nativeBridge as any)
    const craft = installCraftBridge(protocol, nativeBridge as any, {} as any, { routeName: 'Home' })

    expect(craft.capabilities.navigation).toBe(false)
    const opened = await craft.browser.open('https://tipami.org/terms')
    expect(opened).toEqual({ ok: true, url: 'https://tipami.org/terms' })
    const shared = await craft.share({ title: 'Tipami', url: 'https://tipami.org/places/demo' })
    expect(shared).toBe(true)
    expect(calls).toEqual([
      { module: 'Linking', method: 'openURL', args: ['https://tipami.org/terms'] },
      { module: 'Clipboard', method: 'write', args: ['https://tipami.org/places/demo'] },
    ])
  })

  test('advertises navigation capability when macOS host provides it', () => {
    const nativeBridge = {
      platform: 'macos',
      capabilities: ['desktop', 'navigation', 'browser', 'share'],
      postMessage() {},
      onMessage() {},
    }
    const protocol = new STXBridge()
    protocol.initialize(nativeBridge as any)
    const craft = installCraftBridge(protocol, nativeBridge as any, {} as any, { routeName: 'Home' })
    expect(craft.capabilities.navigation).toBe(true)
    expect(craft.capabilities.browser).toBe(true)
    expect(craft.capabilities.share).toBe(true)
  })
})
