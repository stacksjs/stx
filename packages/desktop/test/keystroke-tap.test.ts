import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { keystrokeTap, type KeystrokeEvent } from '../src/keystroke-tap'
import { findCall, installMockBridge } from './_mock-bridge'

describe('keystrokeTap', () => {
  let bridge: ReturnType<typeof installMockBridge>

  beforeEach(() => {
    bridge = installMockBridge(['keystrokeTap'])
  })
  afterEach(() => {
    bridge.uninstall()
  })

  it('reports available when window.craft.keystrokeTap is present', () => {
    expect(keystrokeTap.isAvailable()).toBe(true)
  })

  it('forwards start, status, and stop to the native keystrokeTap bridge', async () => {
    bridge.whenCalled('keystrokeTap', 'start', { ok: true, active: true })
    bridge.whenCalled('keystrokeTap', 'status', {
      active: true,
      available: true,
      sandboxed: false,
      accessibilityGranted: true,
      inputMonitoringGranted: true,
      secureInput: false,
    })

    expect(await keystrokeTap.start()).toEqual({ ok: true, active: true })
    expect(findCall(bridge.calls, 'keystrokeTap', 'start')).toBeDefined()

    expect(await keystrokeTap.status()).toEqual({
      active: true,
      available: true,
      sandboxed: false,
      accessibilityGranted: true,
      inputMonitoringGranted: true,
      secureInput: false,
    })
    expect(findCall(bridge.calls, 'keystrokeTap', 'status')).toBeDefined()

    await expect(keystrokeTap.stop()).resolves.toBeUndefined()
    expect(findCall(bridge.calls, 'keystrokeTap', 'stop')).toBeDefined()
  })

  it('subscribes to craft:keystroke events including Secure Event Input redactions and unsubscribes cleanly', () => {
    const received: KeystrokeEvent[] = []
    const off = keystrokeTap.onKeystroke((event) => {
      received.push(event)
    })

    window.dispatchEvent(new CustomEvent('craft:keystroke', {
      detail: {
        key: ';',
        keyCode: 0x29,
        modifiers: { cmd: false, ctrl: false, alt: false, shift: false },
        synthetic: false,
        secureInput: false,
        timestamp: 1730000000000,
      },
    }))
    window.dispatchEvent(new CustomEvent('craft:keystroke', {
      detail: {
        key: '',
        synthetic: false,
        secureInput: true,
        timestamp: 1730000000050,
      },
    }))

    expect(received).toHaveLength(2)
    expect(received[0]).toMatchObject({ key: ';', keyCode: 0x29, synthetic: false, secureInput: false })
    expect(received[1]).toEqual({ key: '', synthetic: false, secureInput: true, timestamp: 1730000000050 })

    off()
    window.dispatchEvent(new CustomEvent('craft:keystroke', {
      detail: { key: 'a', keyCode: 0, synthetic: false, secureInput: false },
    }))
    expect(received).toHaveLength(2)
  })
})

describe('keystrokeTap (no bridge)', () => {
  beforeEach(() => {
    delete (window as any).craft
  })

  it('returns safe unavailable responses and no-ops without throwing', async () => {
    expect(keystrokeTap.isAvailable()).toBe(false)

    const started = await keystrokeTap.start()
    expect(started.ok).toBe(false)
    expect(started.active).toBe(false)
    expect(typeof started.reason).toBe('string')
    expect((started.reason ?? '').length).toBeGreaterThan(0)

    await expect(keystrokeTap.stop()).resolves.toBeUndefined()

    expect(await keystrokeTap.status()).toEqual({
      active: false,
      available: false,
      sandboxed: false,
      accessibilityGranted: false,
      inputMonitoringGranted: false,
      secureInput: false,
    })
  })
})
