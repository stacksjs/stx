import { describe, expect, it } from 'bun:test'
import { STXBridge } from '../../src/native/bridge/protocol'
import { installCraftBridge } from '../../src/native/runtime/craft-bridge'

describe('craft.qrScanner bridge', () => {
  it('exposes craft.qrScanner.scan as an untimed QRScanner.scan request when capability is present', async () => {
    const sent: any[] = []
    let onMessage: ((raw: string) => void) | null = null
    const nativeBridge: any = {
      platform: 'ios',
      capabilities: ['qrScanner', 'clipboard', 'webSocket'],
      postMessage(raw: string) {
        const msg = JSON.parse(raw)
        sent.push(msg)
        if (msg.type === 'API_REQUEST' && msg.payload?.module === 'QRScanner' && msg.payload?.method === 'scan') {
          onMessage?.(JSON.stringify({
            type: 'API_RESPONSE',
            correlationId: msg.id,
            payload: {
              version: 1,
              requestId: msg.id,
              data: { value: 'remotedesk://pair?id=482910374', format: 'org.iso.QRCode', cancelled: false },
            },
          }))
        }
      },
      onMessage(cb: (raw: string) => void) {
        onMessage = cb
      },
    }

    const protocol = new STXBridge()
    protocol.initialize(nativeBridge)
    const craft = installCraftBridge(protocol, nativeBridge, {}, {})
    expect(craft.capabilities.qrScanner).toBe(true)
    expect(craft.capabilities.webSocket).toBe(true)
    expect(typeof craft.qrScanner?.scan).toBe('function')

    const result = await craft.qrScanner!.scan()
    expect(result).toEqual({
      value: 'remotedesk://pair?id=482910374',
      format: 'org.iso.QRCode',
      cancelled: false,
    })

    const req = sent.find(m => m.type === 'API_REQUEST' && m.payload?.module === 'QRScanner')
    expect(req).toBeDefined()
    expect(req.payload.method).toBe('scan')
    expect(req.payload.untimed).toBe(true)
    protocol.dispose()
  })

  it('omits craft.qrScanner when capability is absent', () => {
    const nativeBridge: any = {
      platform: 'android',
      capabilities: ['clipboard'],
      postMessage() {},
      onMessage() {},
    }
    const protocol = new STXBridge()
    protocol.initialize(nativeBridge)
    const craft = installCraftBridge(protocol, nativeBridge, {}, {})
    expect(craft.capabilities.qrScanner).toBe(false)
    expect(craft.qrScanner).toBeUndefined()
    protocol.dispose()
  })
})
