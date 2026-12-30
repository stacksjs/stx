/**
 * How wide a workspace's sidebar is. No DOM.
 */

export interface SidebarLimits {
  min: number
  max: number
  /** The width a double click goes back to. */
  initial: number
}

export const SIDEBAR_LIMITS: SidebarLimits = { min: 200, max: 400, initial: 240 }

/** Limits that make sense together, whatever was asked for. */
export function sidebarLimits(limits: Partial<SidebarLimits> = {}): SidebarLimits {
  const positive = (value: unknown, fallback: number): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
  const min = positive(limits.min, SIDEBAR_LIMITS.min)
  const max = Math.max(min, positive(limits.max, SIDEBAR_LIMITS.max))
  return { min, max, initial: Math.min(max, Math.max(min, positive(limits.initial, SIDEBAR_LIMITS.initial))) }
}

/** A width inside the limits, in whole pixels. Anything that is not a width is the width to go back to. */
export function clampSidebarWidth(width: unknown, limits: SidebarLimits = SIDEBAR_LIMITS): number {
  const value = typeof width === 'string' ? Number.parseFloat(width) : width
  if (typeof value !== 'number' || !Number.isFinite(value))
    return limits.initial
  return Math.round(Math.min(limits.max, Math.max(limits.min, value)))
}

/** The width a key on the separator asks for, or null when the key is not one of its own. */
export function sidebarWidthForKey(key: string, width: number, limits: SidebarLimits = SIDEBAR_LIMITS, step = 16, far = false): number | null {
  const stride = far ? step * 5 : step
  switch (key) {
    case 'ArrowLeft': return clampSidebarWidth(width - stride, limits)
    case 'ArrowRight': return clampSidebarWidth(width + stride, limits)
    case 'Home': return limits.min
    case 'End': return limits.max
    case 'Enter': return limits.initial
    default: return null
  }
}
