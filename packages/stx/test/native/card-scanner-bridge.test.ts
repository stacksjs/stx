import { describe, expect, it } from 'bun:test'
import { STXBridge } from '../../src/native/bridge/protocol'
import { installCraftBridge } from '../../src/native/runtime/craft-bridge'

describe('craft.cardScanner bridge (#2386)', () => {
  it('exposes craft.cardScanner.isSupported and scan with sanitized options when capability is present', async () => {
    const sent: any[] = []
    let onMessage: ((raw: string) => void) | null = null
    const nativeBridge: any = {
      platform: 'ios',
      capabilities: ['cardScanner', 'clipboard'],
      postMessage(raw: string) {
        const msg = JSON.parse(raw)
        sent.push(msg)
        if (msg.type === 'API_REQUEST' && msg.payload?.module === 'CardScanner' && msg.payload?.method === 'isSupported') {
          onMessage?.(JSON.stringify({
            type: 'API_RESPONSE',
            correlationId: msg.id,
            payload: {
              version: 1,
              requestId: msg.id,
              data: {
                supported: true,
                fields: ['number', 'expiry', 'cvc'],
                supportsBackSideCvc: true,
              },
            },
          }))
        }
        else if (msg.type === 'API_REQUEST' && msg.payload?.module === 'CardScanner' && msg.payload?.method === 'scan') {
          onMessage?.(JSON.stringify({
            type: 'API_RESPONSE',
            correlationId: msg.id,
            payload: {
              version: 1,
              requestId: msg.id,
              data: {
                cancelled: false,
                number: '4242424242424242',
                expiryMonth: 12,
                expiryYear: 2030,
                cvc: '424',
                capturedFields: ['number', 'expiry', 'cvc'],
                partial: false,
              },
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

    expect(craft.capabilities.cardScanner).toBe(true)
    expect(typeof craft.cardScanner?.isSupported).toBe('function')
    expect(typeof craft.cardScanner?.scan).toBe('function')

    const support = await craft.cardScanner!.isSupported()
    expect(support).toEqual({
      supported: true,
      fields: ['number', 'expiry', 'cvc'],
      supportsBackSideCvc: true,
    })

    const controller = new AbortController()
    const result = await craft.cardScanner!.scan({
      captureCvc: true,
      allowManualFallback: false,
      title: 'Scan payment card',
      backSidePrompt: 'Flip card for CVC',
      signal: controller.signal,
    })

    expect(result).toEqual({
      cancelled: false,
      number: '4242424242424242',
      expiryMonth: 12,
      expiryYear: 2030,
      cvc: '424',
      capturedFields: ['number', 'expiry', 'cvc'],
      partial: false,
    })

    const supportReq = sent.find(m => m.type === 'API_REQUEST' && m.payload?.module === 'CardScanner' && m.payload?.method === 'isSupported')
    expect(supportReq).toBeDefined()
    expect(supportReq.payload.args).toEqual([])
    expect(supportReq.payload.untimed).toBe(true)

    const scanReq = sent.find(m => m.type === 'API_REQUEST' && m.payload?.module === 'CardScanner' && m.payload?.method === 'scan')
    expect(scanReq).toBeDefined()
    expect(scanReq.payload.untimed).toBe(true)
    expect(scanReq.payload.args).toEqual([{
      captureCvc: true,
      allowManualFallback: false,
      title: 'Scan payment card',
      backSidePrompt: 'Flip card for CVC',
    }])
    expect('signal' in scanReq.payload.args[0]).toBe(false)

    protocol.dispose()
  })

  it('forwards AbortSignal cancellation to native API_CANCEL and rejects pre-aborted signals immediately', async () => {
    const sent: any[] = []
    const nativeBridge: any = {
      platform: 'android',
      capabilities: ['cardScanner'],
      postMessage(raw: string) {
        sent.push(JSON.parse(raw))
      },
      onMessage() {},
    }

    const protocol = new STXBridge()
    protocol.initialize(nativeBridge)
    const craft = installCraftBridge(protocol, nativeBridge, {}, {})

    // Pre-aborted signal rejects without posting an API_REQUEST
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(craft.cardScanner!.scan({ signal: preAborted.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(sent).toHaveLength(0)

    // In-flight abort sends API_CANCEL with matching requestId
    const inflight = new AbortController()
    const pending = craft.cardScanner!.scan({ captureCvc: true, signal: inflight.signal })
    const scanReq = sent.find(m => m.type === 'API_REQUEST' && m.payload?.module === 'CardScanner' && m.payload?.method === 'scan')
    expect(scanReq).toBeDefined()

    inflight.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })

    const cancelMsg = sent.find(m => m.type === 'API_CANCEL' && m.payload?.requestId === scanReq.id)
    expect(cancelMsg).toBeDefined()
    expect(cancelMsg.payload.reason).toBe('aborted')

    protocol.dispose()
  })

  it('omits craft.cardScanner when capability is absent', () => {
    const nativeBridge: any = {
      platform: 'android',
      capabilities: ['clipboard', 'qrScanner'],
      postMessage() {},
      onMessage() {},
    }
    const protocol = new STXBridge()
    protocol.initialize(nativeBridge)
    const craft = installCraftBridge(protocol, nativeBridge, {}, {})
    expect(craft.capabilities.cardScanner).toBe(false)
    expect(craft.cardScanner).toBeUndefined()
    protocol.dispose()
  })
})
