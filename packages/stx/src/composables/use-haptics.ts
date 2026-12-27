export type HapticImpactStyle = 'light' | 'medium' | 'heavy' | 'soft' | 'rigid'
export type HapticNotificationStyle = 'success' | 'warning' | 'error'

export interface HapticsControls {
  /** Whether a native Craft haptics host or Web Vibration API is available. */
  readonly supported: boolean
  /** Trigger a physical impact tap (Craft native UIImpactFeedbackGenerator / Android HapticFeedback, with Vibration fallback). */
  impact: (style?: HapticImpactStyle) => boolean
  /** Trigger a subtle selection tick (ideal for tabs, toggles, and map tools). */
  selection: () => boolean
  /** Trigger a semantic notification pulse (victory, error, warning). */
  notification: (style?: HapticNotificationStyle) => boolean
}

interface CraftHapticsBridge {
  craft?: {
    haptics?: {
      impact?: (style: string) => void
      selection?: () => void
      notification?: (style: string) => void
    }
  }
}

const IMPACT_MS: Record<HapticImpactStyle, number> = {
  light: 8,
  soft: 8,
  medium: 14,
  rigid: 16,
  heavy: 24,
}

const NOTIFY_PATTERN: Record<HapticNotificationStyle, number[]> = {
  success: [12, 40, 18],
  warning: [16, 40, 16],
  error: [22, 35, 22, 35, 28],
}

/**
 * Cross-platform tactile feedback composable for STX web and native Craft screens.
 * Calls native `globalThis.craft.haptics` when running in iOS/Android Craft hosts,
 * falling back cleanly to `navigator.vibrate` on supporting mobile browsers.
 */
export function useHaptics(): HapticsControls {
  const host = (): NonNullable<CraftHapticsBridge['craft']>['haptics'] | undefined =>
    (globalThis as unknown as CraftHapticsBridge).craft?.haptics

  const hasVibrate = (): boolean =>
    typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'

  return {
    get supported(): boolean {
      const h = host()
      return !!(h && (h.impact || h.selection || h.notification)) || hasVibrate()
    },
    impact(style: HapticImpactStyle = 'light'): boolean {
      const h = host()
      if (h?.impact) {
        try { h.impact(style); return true }
        catch { return false }
      }
      if (hasVibrate()) {
        try { return !!navigator.vibrate(IMPACT_MS[style] ?? 10) }
        catch { return false }
      }
      return false
    },
    selection(): boolean {
      const h = host()
      if (h?.selection) {
        try { h.selection(); return true }
        catch { return false }
      }
      if (h?.impact) {
        try { h.impact('light'); return true }
        catch { return false }
      }
      if (hasVibrate()) {
        try { return !!navigator.vibrate(6) }
        catch { return false }
      }
      return false
    },
    notification(style: HapticNotificationStyle = 'success'): boolean {
      const h = host()
      if (h?.notification) {
        try { h.notification(style); return true }
        catch { return false }
      }
      if (hasVibrate()) {
        try { return !!navigator.vibrate(NOTIFY_PATTERN[style] ?? [14]) }
        catch { return false }
      }
      return false
    },
  }
}
