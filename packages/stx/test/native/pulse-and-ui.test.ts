import { describe, expect, test } from 'bun:test'
import { NATIVE_BOOLEAN_PROPS, nativePropName } from '../../src/native/prop-names'
import { nativeUi } from '../../src/native/ui'

describe('STX native UI tokens and pulse prop', () => {
  test('registers pulse as a canonical boolean native prop', () => {
    expect(nativePropName('pulse')).toBe('pulse')
    expect(NATIVE_BOOLEAN_PROPS.has('pulse')).toBe(true)
  })

  test('exposes native skeleton, badge, avatar, and social auth role tokens', () => {
    expect(nativeUi.skeleton).toContain('bg-surface-sunken')
    expect(nativeUi.badgeSuccess).toContain('bg-success-soft')
    expect(nativeUi.avatar).toContain('rounded-full')
    expect(nativeUi.socialApple).toContain('min-h-[50px]')
    expect(nativeUi.socialGoogle).toContain('border-line')
  })
})
