import { describe, expect, it } from 'bun:test'
import { NATIVE_EVENT_NAMES } from '../../src/native/event-names'
import { NATIVE_BOOLEAN_PROPS, nativePropName } from '../../src/native/prop-names'

describe('nativePropName and NATIVE_BOOLEAN_PROPS', () => {
  it('restores Craft native protocol props lowercased by the HTML parser', () => {
    expect(nativePropName('control-size')).toBe('controlSize')
    expect(nativePropName('controlsize')).toBe('controlSize')
    expect(nativePropName('pressfeedback')).toBe('pressFeedback')
    expect(nativePropName('press-feedback')).toBe('pressFeedback')
    expect(nativePropName('accessibilityactions')).toBe('accessibilityActions')
    expect(nativePropName('accessibilitylanguage')).toBe('accessibilityLanguage')
    expect(nativePropName('accessibilityliveregion')).toBe('accessibilityLiveRegion')
    expect(nativePropName('accessibility-live-region')).toBe('accessibilityLiveRegion')
    expect(nativePropName('iossolid')).toBe('ios_solid')
    expect(nativePropName('ios_solid')).toBe('ios_solid')
  })

  it('marks Craft boolean flags as native boolean props', () => {
    for (const prop of ['ios_solid', 'inverted', 'selectable', 'indeterminate']) {
      expect(NATIVE_BOOLEAN_PROPS.has(prop)).toBe(true)
    }
  })

  it('maps kebab-case accessibility-action to onAccessibilityAction', () => {
    expect(NATIVE_EVENT_NAMES['accessibility-action']).toBe('onAccessibilityAction')
    expect(NATIVE_EVENT_NAMES.accessibilityaction).toBe('onAccessibilityAction')
  })
})
