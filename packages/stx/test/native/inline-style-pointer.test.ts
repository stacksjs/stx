import { describe, expect, it } from 'bun:test'
import { parseNativeStyle } from '../../src/native/compiler/inline-style'

describe('native inline style pointer & transition layers', () => {
  it('accepts transitionDuration, hoverStyle, and pressStyle without diagnostics', () => {
    const diagnostics: Array<{ kind: string, name: string }> = []
    const parsed = parseNativeStyle({
      backgroundColor: '#ffffff0d',
      borderColor: '#ffffff1a',
      borderWidth: 1,
      transitionDuration: 120,
      hoverStyle: { backgroundColor: '#ffffff18', borderColor: '#ffffff36', opacity: 1 },
      pressStyle: { backgroundColor: '#ffffff24', borderColor: '#818cf880', transform: [{ scale: 0.97 }] },
    }, d => diagnostics.push(d))

    expect(diagnostics).toEqual([])
    expect(parsed.transitionDuration).toBe(120)
    expect(parsed.hoverStyle).toEqual({
      backgroundColor: '#ffffff18',
      borderColor: '#ffffff36',
      opacity: 1,
    })
    expect(parsed.pressStyle).toEqual({
      backgroundColor: '#ffffff24',
      borderColor: '#818cf880',
      transform: [{ scale: 0.97 }],
    })
  })
})
