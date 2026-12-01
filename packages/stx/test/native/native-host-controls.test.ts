import { describe, expect, it } from 'bun:test'
import { compileClassStyles } from '../../src/native/compiler/utilities-to-style'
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

  it('clears class-derived numberOfLines when line-clamp is removed and supports line-clamp-none', () => {
    const ops: Array<{ op: string, id?: string, patch?: any }> = []
    const host = createNativeHost({ send: batch => ops.push(...batch), schedule: fn => fn() })
    const label = host.adopt({ __stxId: 'txt-1' }, 'Text', null, { props: {}, style: {}, events: {}, children: [], _classes: 'text-sm' })
    ops.length = 0

    host.setAttribute(label, 'class', 'line-clamp-2 text-sm')
    expect(ops.some(op => op.op === 'updateNode' && op.patch?.props?.numberOfLines === 2)).toBe(true)

    ops.length = 0
    host.setAttribute(label, 'class', 'text-sm')
    expect(ops.some(op => op.op === 'updateNode' && op.patch?.props?.numberOfLines === null)).toBe(true)

    // Explicit numberOfLines prop must not be cleared when class changes
    host.setAttribute(label, 'numberOfLines', 3)
    ops.length = 0
    host.setAttribute(label, 'class', 'text-base')
    expect(ops.some(op => op.op === 'updateNode' && op.patch?.props?.numberOfLines === null)).toBe(false)

    const compiled = compileClassStyles('line-clamp-none border-b-[#ff0000] h-1/2 opacity-[0.35]')
    expect(compiled.numberOfLines).toBe(0)
    expect(compiled.unknown).toEqual([])
    expect(compiled.style.borderBottomColor).toBe('#ff0000')
    expect(compiled.style.height).toBe('50%')
    expect(compiled.style.opacity).toBe(0.35)
  })

  it('syncs Slider and DatePicker values back to the native host on value-change', () => {
    const ops: Array<{ op: string, id?: string, patch?: any }> = []
    const host = createNativeHost({ send: batch => ops.push(...batch), schedule: fn => fn() })
    const slider = host.adopt({ __stxId: 'sl-1' }, 'Slider', null, { props: { value: 0.2 }, style: {}, events: {}, children: [] })
    host.listen(slider, 'value-change', () => {})
    const eventId = ops.find(op => op.op === 'updateNode' && op.patch?.events?.onValueChange)?.patch?.events?.onValueChange
    expect(eventId).toBeTruthy()
    ops.length = 0
    host.dispatch(eventId, { value: 0.8 })
    expect(ops.some(op => op.op === 'updateNode' && op.id === 'sl-1' && op.patch?.props?.value === 0.8)).toBe(true)
  })

  it('does not latch explicitSymbol when setting Icon name attribute', () => {
    const ops: Array<{ op: string, id?: string, patch?: any }> = []
    const host = createNativeHost({ send: batch => ops.push(...batch), schedule: fn => fn() })
    const icon = host.adopt({ __stxId: 'ic-2' }, 'Icon', null, { props: {}, style: {}, events: {}, children: [] })
    host.setAttribute(icon, 'name', 'heart')
    ops.length = 0
    host.setAttribute(icon, 'class', 'i-lucide-activity')
    expect(ops.some(op => op.op === 'updateNode' && op.id === 'ic-2' && op.patch?.props?.iconify === 'i-lucide-activity')).toBe(true)
  })
})
