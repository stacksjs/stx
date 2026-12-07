/**
 * Tactile Haptic Feedback (Force Touch trackpad / Taptic Engine).
 *
 * Wraps `window.craft.haptics` (`NSHapticFeedbackManager` on macOS, Taptic
 * Engine on iOS) and degrades silently to no-ops outside a Craft window.
 */
import { hasBridge } from './_bridge'

export type HapticImpactStyle = 'light' | 'medium' | 'heavy'
export type HapticNotificationType = 'success' | 'warning' | 'error'

interface CraftHapticsBridge {
  impact?: (style?: HapticImpactStyle) => Promise<unknown>
  notification?: (type?: HapticNotificationType) => Promise<unknown>
  selection?: () => Promise<unknown>
}

function bridge(): CraftHapticsBridge | null {
  if (!hasBridge('haptics')) return null
  return (window.craft as unknown as { haptics: CraftHapticsBridge }).haptics
}

export interface HapticsAPI {
  readonly available: boolean
  impact: (style?: HapticImpactStyle) => Promise<void>
  notification: (type?: HapticNotificationType) => Promise<void>
  selection: () => Promise<void>
}

export const haptics: HapticsAPI = {
  get available(): boolean {
    return bridge() !== null
  },
  async impact(style: HapticImpactStyle = 'medium'): Promise<void> {
    const fn = bridge()?.impact
    if (typeof fn === 'function') await Promise.resolve(fn(style)).catch(() => {})
  },
  async notification(type: HapticNotificationType = 'success'): Promise<void> {
    const fn = bridge()?.notification
    if (typeof fn === 'function') await Promise.resolve(fn(type)).catch(() => {})
  },
  async selection(): Promise<void> {
    const fn = bridge()?.selection
    if (typeof fn === 'function') await Promise.resolve(fn()).catch(() => {})
  },
}
