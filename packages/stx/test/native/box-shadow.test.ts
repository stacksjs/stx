import { describe, expect, it } from 'bun:test'
import { parseNativeStyle, parseNativeStyleLayers } from '../../src/native/compiler/inline-style'

describe('native box shadows', () => {
  it('snapshots stacked outer and inset shadows in paint order, including P3 alpha', () => {
    const color = 'color(display-p3 0.1 0.2 0.3 / 0.3)'
    const outer = { offsetX: -1, offsetY: 2, blurRadius: 12, spreadDistance: -2, color }
    const inner = { offsetX: 0, offsetY: 0.5, color: '#fff', inset: true }
    const input = { boxShadow: [outer, inner] }
    const parsed = parseNativeStyle(input)
    expect(parsed).toEqual(input)
    outer.blurRadius = 4
    expect(parsed.boxShadow?.[0]?.blurRadius).toBe(12)
    expect(parseNativeStyleLayers([input, { boxShadow: [] }], undefined, diagnostic => { throw new Error(diagnostic.name) }).styles).toEqual([input, { boxShadow: [] }])
    expect(parseNativeStyle({ 'box-shadow': [inner] })).toEqual({ boxShadow: [inner] })
  })

  it('retains independent blend modes across cached appearance changes', () => {
    const rim = { offsetX: 0, offsetY: 0, spreadDistance: 1, blendMode: 'plusDarker' }
    const inner = { offsetX: 0, offsetY: 1, inset: true, blendMode: 'plusLighter' }
    const style = { boxShadow: [rim, inner] }
    const first = parseNativeStyle(style)
    expect(first).toEqual(style)
    rim.blendMode = 'normal'
    expect(parseNativeStyle(style)).toEqual(style)
    expect(first.boxShadow?.[0]?.blendMode).toBe('plusDarker')
    for (const blendMode of ['invalid', null, 0, []])
      expect(parseNativeStyle({ boxShadow: [inner, { ...rim, blendMode }] })).toEqual({})
  })

  it('rejects malformed layers atomically without dropping unrelated styles', () => {
    const valid = { offsetX: 1, offsetY: 0 }
    for (const bad of [null, {}, { offsetX: Infinity }, { offsetY: NaN }, { blurRadius: -1 }, { spreadDistance: Infinity }, { inset: 1 }, { color: 7 }]) {
      const layer = bad && Object.keys(bad).length ? { ...valid, ...bad } : bad
      expect(parseNativeStyle({ opacity: 0.6, boxShadow: [valid, layer] })).toEqual({ opacity: 0.6 })
    }
  })
})
