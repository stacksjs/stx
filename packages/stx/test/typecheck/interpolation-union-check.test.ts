import { describe, expect, it } from 'bun:test'
import { INTERPOLATION_PLACEHOLDER, substituteInterpolations } from '../../src/stx-virtual-ts'

describe('substituteInterpolations in directive expressions', () => {
  it('replaces quoted literals containing interpolations with the any-typed placeholder to avoid TS2367/TS2345', () => {
    expect(substituteInterpolations("quality() === '{{ item.id }}' ? 'on' : 'off'"))
      .toBe(`quality() === ${INTERPOLATION_PLACEHOLDER} ? 'on' : 'off'`)

    expect(substituteInterpolations('setQuality("{{ item.id }}")'))
      .toBe(`setQuality(${INTERPOLATION_PLACEHOLDER})`)

    expect(substituteInterpolations("a === '{{ x }}' && b === '{{ y }}'"))
      .toBe(`a === ${INTERPOLATION_PLACEHOLDER} && b === ${INTERPOLATION_PLACEHOLDER}`)
  })

  it('leaves plain string literals intact while still substituting bare interpolations', () => {
    expect(substituteInterpolations("mode() === 'balanced'")).toBe("mode() === 'balanced'")
    expect(substituteInterpolations('photos()[{{ idx }}]')).toBe(`photos()[${INTERPOLATION_PLACEHOLDER}]`)
    expect(substituteInterpolations('raw({!! payload !!})')).toBe(`raw(${INTERPOLATION_PLACEHOLDER})`)
  })
})
