import { describe, expect, it } from 'bun:test'
import { createNativeHost } from '../../src/native/runtime/native-host'

describe('native host reactive controls', () => {
  it('recomputes disabled: classes when disabled attribute is removed', () => {
    const ops: Array<{ op: string, id?: string, patch?: any }> = []
    const host = createNativeHost({ send: batch => ops.push(...batch), schedule: fn => fn() })
    const button = host.adopt(
      { __stxId: 'btn-1' },
      'Pressable',
      null,
      { props: {}, style: {}, events: {}, children: [], _classes: 'opacity-100 disabled:opacity-40' },
    )
    ops.length = 0

    host.setAttribute(button, 'disabled', true)
    expect(ops.some(op => op.op === 'updateNode' && op.patch?.style?.opacity === 0.4)).toBe(true)

    ops.length = 0
    host.removeAttribute(button, 'disabled')
    expect(ops.some(op => op.op === 'updateNode' && op.patch?.style?.opacity === 1)).toBe(true)
  })

  it('restores controlled Switch value when handler rejects the toggle', () => {
    const ops: Array<{ op: string, id?: string, patch?: any }> = []
    const host = createNativeHost({ send: batch => ops.push(...batch), schedule: fn => fn() })
    const toggle = host.adopt(
      { __stxId: 'sw-1' },
      'Switch',
      null,
      { props: { value: false }, style: {}, events: {}, children: [] },
    )
    host.setAttribute(toggle, 'value', false)
    let called = 0
    host.listen(toggle, 'value-change', () => { called++ })
    const eventId = ops.find(op => op.op === 'updateNode' && op.patch?.events?.onValueChange)?.patch?.events?.onValueChange
    expect(eventId).toBeTruthy()

    ops.length = 0
    host.dispatch(eventId, { value: true })
    expect(called).toBe(1)
    // Native host receives the restored authoritative `false`, never the unconfirmed `true`.
    const valueUpdates = ops.filter(op => op.op === 'updateNode' && op.patch?.props && 'value' in op.patch.props)
    expect(valueUpdates.map(op => op.patch.props.value)).toEqual([false])
  })

  it('preserves explicitSymbol when cloning Icon nodes for :for loops', () => {
    const ops: Array<{ op: string, id?: string, patch?: any }> = []
    const host = createNativeHost({ send: batch => ops.push(...batch), schedule: fn => fn() })
    const root = host.adopt({ __stxId: 'root' }, 'View', null, { props: {}, style: {}, events: {}, children: [] })
    const icon = host.adopt({ __stxId: 'icon-1' }, 'Icon', root, { props: { symbol: 'pawprint.fill' }, style: {}, events: {}, children: [], _classes: 'i-lucide-activity' })
    const cloned = host.clone(icon)
    host.insert(root, cloned)
    ops.length = 0
    host.setAttribute(cloned, 'class', 'i-lucide-heart text-red-500')
    const overwritten = ops.some(op => op.op === 'updateNode' && op.id === cloned.__stxId && op.patch?.props?.symbol && op.patch.props.symbol !== 'pawprint.fill')
    expect(overwritten).toBe(false)
  })
})
