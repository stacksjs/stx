/* eslint-disable style/max-statements-per-line */
/**
 * Headwind to Native Style Compiler
 *
 * Converts Headwind/Tailwind utility classes to native style objects
 * that can be consumed by iOS (UIKit), Android, and web renderers.
 */

import { DENSITY_FONT_SIZES, DENSITY_SPACING, SEMANTIC_TOKENS, SHAPE_TOKENS, tokenVariable } from '../../theme-tokens'
import type { NativeStyleVariables } from './style-variables'
import { nativeDensitySpacing, nativeDensityType, nativeShapeRadius } from './design-tokens'
import type { STXAnimationSpec, STXStyle } from './ir'
import { parseGridTrackList } from './grid-position'
import { activeNativeStyleConfig, nativeBreakpoint, nativeShortcut, nativeThemeColor, nativeThemeFont } from './style-config'
import type { NativeStylesheetRules } from './stylesheet-rules'
import { parseNativeStyle } from './inline-style'

// ============================================================================
// Color Palette (Tailwind v3 colors)
// ============================================================================

const colors: Record<string, Record<string, string> | string> = {
  transparent: 'transparent',
  current: 'currentColor',
  black: '#000000',
  white: '#ffffff',

  slate: {
    50: '#f8fafc', 100: '#f1f5f9', 200: '#e2e8f0', 300: '#cbd5e1',
    400: '#94a3b8', 500: '#64748b', 600: '#475569', 700: '#334155',
    800: '#1e293b', 900: '#0f172a', 950: '#020617',
  },
  gray: {
    50: '#f9fafb', 100: '#f3f4f6', 200: '#e5e7eb', 300: '#d1d5db',
    400: '#9ca3af', 500: '#6b7280', 600: '#4b5563', 700: '#374151',
    800: '#1f2937', 900: '#111827', 950: '#030712',
  },
  zinc: {
    50: '#fafafa', 100: '#f4f4f5', 200: '#e4e4e7', 300: '#d4d4d8',
    400: '#a1a1aa', 500: '#71717a', 600: '#52525b', 700: '#3f3f46',
    800: '#27272a', 900: '#18181b', 950: '#09090b',
  },
  red: {
    50: '#fef2f2', 100: '#fee2e2', 200: '#fecaca', 300: '#fca5a5',
    400: '#f87171', 500: '#ef4444', 600: '#dc2626', 700: '#b91c1c',
    800: '#991b1b', 900: '#7f1d1d', 950: '#450a0a',
  },
  orange: {
    50: '#fff7ed', 100: '#ffedd5', 200: '#fed7aa', 300: '#fdba74',
    400: '#fb923c', 500: '#f97316', 600: '#ea580c', 700: '#c2410c',
    800: '#9a3412', 900: '#7c2d12', 950: '#431407',
  },
  amber: {
    50: '#fffbeb', 100: '#fef3c7', 200: '#fde68a', 300: '#fcd34d',
    400: '#fbbf24', 500: '#f59e0b', 600: '#d97706', 700: '#b45309',
    800: '#92400e', 900: '#78350f', 950: '#451a03',
  },
  yellow: {
    50: '#fefce8', 100: '#fef9c3', 200: '#fef08a', 300: '#fde047',
    400: '#facc15', 500: '#eab308', 600: '#ca8a04', 700: '#a16207',
    800: '#854d0e', 900: '#713f12', 950: '#422006',
  },
  green: {
    50: '#f0fdf4', 100: '#dcfce7', 200: '#bbf7d0', 300: '#86efac',
    400: '#4ade80', 500: '#22c55e', 600: '#16a34a', 700: '#15803d',
    800: '#166534', 900: '#14532d', 950: '#052e16',
  },
  emerald: {
    50: '#ecfdf5', 100: '#d1fae5', 200: '#a7f3d0', 300: '#6ee7b7',
    400: '#34d399', 500: '#10b981', 600: '#059669', 700: '#047857',
    800: '#065f46', 900: '#064e3b', 950: '#022c22',
  },
  teal: {
    50: '#f0fdfa', 100: '#ccfbf1', 200: '#99f6e4', 300: '#5eead4',
    400: '#2dd4bf', 500: '#14b8a6', 600: '#0d9488', 700: '#0f766e',
    800: '#115e59', 900: '#134e4a', 950: '#042f2e',
  },
  cyan: {
    50: '#ecfeff', 100: '#cffafe', 200: '#a5f3fc', 300: '#67e8f9',
    400: '#22d3ee', 500: '#06b6d4', 600: '#0891b2', 700: '#0e7490',
    800: '#155e75', 900: '#164e63', 950: '#083344',
  },
  sky: {
    50: '#f0f9ff', 100: '#e0f2fe', 200: '#bae6fd', 300: '#7dd3fc',
    400: '#38bdf8', 500: '#0ea5e9', 600: '#0284c7', 700: '#0369a1',
    800: '#075985', 900: '#0c4a6e', 950: '#082f49',
  },
  lime: {
    50: '#f7fee7', 100: '#ecfccb', 200: '#d9f99d', 300: '#bef264',
    400: '#a3e635', 500: '#84cc16', 600: '#65a30d', 700: '#4d7c0f',
    800: '#3f6212', 900: '#365314', 950: '#1a2e05',
  },
  fuchsia: {
    50: '#fdf4ff', 100: '#fae8ff', 200: '#f5d0fe', 300: '#f0abfc',
    400: '#e879f9', 500: '#d946ef', 600: '#c026d3', 700: '#a21caf',
    800: '#86198f', 900: '#701a75', 950: '#4a044e',
  },
  neutral: {
    50: '#fafafa', 100: '#f5f5f5', 200: '#e5e5e5', 300: '#d4d4d4',
    400: '#a3a3a3', 500: '#737373', 600: '#525252', 700: '#404040',
    800: '#262626', 900: '#171717', 950: '#0a0a0a',
  },
  stone: {
    50: '#fafaf9', 100: '#f5f5f4', 200: '#e7e5e4', 300: '#d6d3d1',
    400: '#a8a29e', 500: '#78716c', 600: '#57534e', 700: '#44403c',
    800: '#292524', 900: '#1c1917', 950: '#0c0a09',
  },
  blue: {
    50: '#eff6ff', 100: '#dbeafe', 200: '#bfdbfe', 300: '#93c5fd',
    400: '#60a5fa', 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8',
    800: '#1e40af', 900: '#1e3a8a', 950: '#172554',
  },
  indigo: {
    50: '#eef2ff', 100: '#e0e7ff', 200: '#c7d2fe', 300: '#a5b4fc',
    400: '#818cf8', 500: '#6366f1', 600: '#4f46e5', 700: '#4338ca',
    800: '#3730a3', 900: '#312e81', 950: '#1e1b4b',
  },
  violet: {
    50: '#f5f3ff', 100: '#ede9fe', 200: '#ddd6fe', 300: '#c4b5fd',
    400: '#a78bfa', 500: '#8b5cf6', 600: '#7c3aed', 700: '#6d28d9',
    800: '#5b21b6', 900: '#4c1d95', 950: '#2e1065',
  },
  purple: {
    50: '#faf5ff', 100: '#f3e8ff', 200: '#e9d5ff', 300: '#d8b4fe',
    400: '#c084fc', 500: '#a855f7', 600: '#9333ea', 700: '#7e22ce',
    800: '#6b21a8', 900: '#581c87', 950: '#3b0764',
  },
  pink: {
    50: '#fdf2f8', 100: '#fce7f3', 200: '#fbcfe8', 300: '#f9a8d4',
    400: '#f472b6', 500: '#ec4899', 600: '#db2777', 700: '#be185d',
    800: '#9d174d', 900: '#831843', 950: '#500724',
  },
  rose: {
    50: '#fff1f2', 100: '#ffe4e6', 200: '#fecdd3', 300: '#fda4af',
    400: '#fb7185', 500: '#f43f5e', 600: '#e11d48', 700: '#be123c',
    800: '#9f1239', 900: '#881337', 950: '#4c0519',
  },
}

// ============================================================================
// Spacing Scale
// ============================================================================

const spacing: Record<string, number> = {
  px: 1,
  0: 0,
  0.5: 2,
  1: 4,
  1.5: 6,
  2: 8,
  2.5: 10,
  3: 12,
  3.5: 14,
  4: 16,
  5: 20,
  6: 24,
  7: 28,
  8: 32,
  9: 36,
  10: 40,
  11: 44,
  12: 48,
  14: 56,
  16: 64,
  20: 80,
  24: 96,
  28: 112,
  32: 128,
  36: 144,
  40: 160,
  44: 176,
  48: 192,
  52: 208,
  56: 224,
  60: 240,
  64: 256,
  72: 288,
  80: 320,
  96: 384,
}

// ============================================================================
// Font Sizes
// ============================================================================

const fontSizes: Record<string, number> = {
  xs: 12,
  sm: 14,
  base: 16,
  lg: 18,
  xl: 20,
  '2xl': 24,
  '3xl': 30,
  '4xl': 36,
  '5xl': 48,
  '6xl': 60,
  '7xl': 72,
  '8xl': 96,
  '9xl': 128,
}

// ============================================================================
// Border Radius
// ============================================================================

const borderRadius: Record<string, number> = {
  none: 0,
  sm: 2,
  DEFAULT: 4,
  md: 6,
  lg: 8,
  xl: 12,
  '2xl': 16,
  '3xl': 24,
  full: 9999,
}

// ============================================================================
// Helper Functions
// ============================================================================

function resolveColor(colorClass: string): string | undefined {
  // An opacity modifier: `emerald-500/10`, `[#0f172a]/80`. The renderers read
  // `#rrggbbaa`, so the alpha becomes the last two hex digits.
  const slash = colorClass.lastIndexOf('/')
  // `slate-900/[0.04]` ends in a bracket too: it is an alpha when the slash
  // comes after the colour, not inside an arbitrary `[#hex]`.
  if (slash > 0 && (!colorClass.endsWith(']') || /\/\[[\d.]+%?\]$/.test(colorClass))) {
    const base = resolveColor(colorClass.slice(0, slash))
    const amount = colorClass.slice(slash + 1)
    const alpha = /^\[(.+)\]$/.test(amount) ? Number.parseFloat(amount.slice(1, -1)) * (amount.includes('%') ? 1 : 100) : Number.parseFloat(amount)
    if (!base || !Number.isFinite(alpha)) return undefined
    return withAlpha(base, alpha / 100)
  }

  // Handle special cases
  if (colorClass === 'transparent') return 'transparent'
  if (colorClass === 'current') return 'currentColor'
  if (colorClass === 'black') return '#000000'
  if (colorClass === 'white') return '#ffffff'

  // Handle palette colors (e.g., "blue-500", "gray-900")
  const dash = colorClass.indexOf('-')
  if (dash > 0 && colorClass.indexOf('-', dash + 1) === -1) {
    const colorName = colorClass.slice(0, dash)
    const shade = colorClass.slice(dash + 1)
    const palette = Object.hasOwn(colors, colorName) ? colors[colorName] : undefined
    if (palette && typeof palette === 'object' && Object.hasOwn(palette, shade)) {
      return palette[shade]
    }
  }

  // Handle hex colors (e.g., "[#ff0000]")
  if (colorClass.startsWith('[') && colorClass.endsWith(']')) {
    const inner = colorClass.slice(1, -1)
    // Only if it is shaped like a color. An arbitrary LENGTH reaching here is
    // how `text-[11px]` used to compile to `color: "11px"` -- an invalid color
    // that also lost the font size it was asking for.
    return /^(#|rgba?\(|hsla?\(|[a-z]+$)/i.test(inner) ? inner : undefined
  }

  return undefined
}

/**
 * A palette reference (`emerald-600`, `white`) or a bracketed colour as the
 * hex a native host reads, or undefined. The web palette is oklch, which
 * neither host parses, so an app's role answers resolve here for a phone.
 */
export function nativePaletteColor(reference: string): string | undefined {
  return resolveColor(reference.trim())
}

/** `#rgb`/`#rrggbb` (or a palette name already resolved to one) with an alpha. */
function withAlpha(color: string, alpha: number): string | undefined {
  if (color === 'transparent') return color
  let hex = color.startsWith('#') ? color.slice(1) : ''
  if (hex.length === 3) hex = hex.split('').map(digit => digit + digit).join('')
  if (hex.length === 8) hex = hex.slice(0, 6)
  if (hex.length !== 6) return undefined
  const byte = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
  return `#${hex}${byte.toString(16).padStart(2, '0')}`
}

/** `[12px]`, `[0.5rem]`, `[-0.02em]` (an em is relative to `fontSize`, default 16). */
function arbitraryLength(value: string, emBase = 16): number | undefined {
  if (!value.startsWith('[') || !value.endsWith(']')) return undefined
  const inner = value.slice(1, -1)
  const number = Number.parseFloat(inner)
  if (!Number.isFinite(number)) return undefined
  if (inner.endsWith('rem')) return number * 16
  if (inner.endsWith('em')) return number * emBase
  return number
}

function resolveSpacing(value: string): number | undefined {
  // Handle arbitrary values (e.g., "[20px]", "[1.5rem]")
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1)
    // `[78%]` is not 78 points. Hosts take a percentage only as a size (see
    // resolveSize), so here it is a value this function does not have.
    if (inner.endsWith('%')) return undefined
    const length = inner.endsWith('rem')
      ? Number.parseFloat(inner) * 16
      : Number.parseFloat(inner)
    // `h-[calc(100%-2rem)]` parsed to NaN and was assigned anyway, so the IR
    // carried `"height": null`. A value this function cannot read is a value
    // it does not have.
    return Number.isFinite(length) ? length : undefined
  }

  return (Object.hasOwn(spacing, value) ? spacing[value] : undefined) ?? nativeDensitySpacing(value)
}

/**
 * A box size: `w-`, `h-`, `size-`, `min-`/`max-` bounds. Like spacing, except
 * an arbitrary percentage stays a percentage of the parent, so `max-w-[78%]`
 * reaches the host as `'78%'`. It used to read as 78 points, which squeezed a
 * shrink-to-fit chat bubble until its words broke mid-way.
 */
function resolveSize(value: string): number | string | undefined {
  const percent = /^\[(-?\d*\.?\d+)%\]$/.exec(value)
  if (percent) return `${Number.parseFloat(percent[1])}%`
  return resolveSpacing(value)
}

// ============================================================================
// Class Parsers
// ============================================================================

// eslint-disable-next-line pickier/no-unused-vars
type ClassParser = (value: string, style: STXStyle) => boolean

const classParsers: Record<string, ClassParser> = {
  // Display
  flex: (_, style) => { style.display = 'flex'; return true },
  // A normal-flow block uses the native stack's visible layout, like an
  // unstyled div. In particular `hidden dark:block` must become visible.
  block: (_, style) => { style.display = 'flex'; return true },
  hidden: (_, style) => { style.display = 'none'; return true },
  // Craft's native stack lays out an equal-column grid (`gridColumns`).
  grid: (_, style) => { style.display = 'grid'; return true },

  // Flex direction
  'flex-row': (_, style) => { style.flexDirection = 'row'; return true },
  'flex-col': (_, style) => { style.flexDirection = 'column'; return true },
  'flex-row-reverse': (_, style) => { style.flexDirection = 'row-reverse'; return true },
  'flex-col-reverse': (_, style) => { style.flexDirection = 'column-reverse'; return true },

  // Flex wrap
  'flex-wrap': (_, style) => { style.flexWrap = 'wrap'; return true },
  'flex-nowrap': (_, style) => { style.flexWrap = 'nowrap'; return true },
  'flex-wrap-reverse': (_, style) => { style.flexWrap = 'wrap-reverse'; return true },

  // Flex grow/shrink
  // The web's `flex: 1 1 0%`: grow, shrink and start from nothing, so siblings
  // share a row instead of the widest one pushing the rest off screen.
  'flex-1': (_, style) => { style.flex = 1; style.flexGrow = 1; style.flexShrink = 1; style.flexBasis = 0; return true },
  'flex-auto': (_, style) => { style.flexGrow = 1; style.flexShrink = 1; return true },
  'flex-initial': (_, style) => { style.flexGrow = 0; style.flexShrink = 1; return true },
  'flex-none': (_, style) => { style.flexGrow = 0; style.flexShrink = 0; return true },
  'grow': (_, style) => { style.flexGrow = 1; return true },
  'grow-0': (_, style) => { style.flexGrow = 0; return true },
  'shrink': (_, style) => { style.flexShrink = 1; return true },
  'shrink-0': (_, style) => { style.flexShrink = 0; return true },

  // Flex/grid order. Keep the Tailwind-compatible sentinels and let the
  // arbitrary parser below cover negative and project-specific integer ranks.
  'order-first': (_, style) => { style.order = -9999; return true },
  'order-last': (_, style) => { style.order = 9999; return true },
  'order-none': (_, style) => { style.order = 0; return true },

  // Justify content
  'justify-start': (_, style) => { style.justifyContent = 'flex-start'; return true },
  'justify-center': (_, style) => { style.justifyContent = 'center'; return true },
  'justify-end': (_, style) => { style.justifyContent = 'flex-end'; return true },
  'justify-between': (_, style) => { style.justifyContent = 'space-between'; return true },
  'justify-around': (_, style) => { style.justifyContent = 'space-around'; return true },
  'justify-evenly': (_, style) => { style.justifyContent = 'space-evenly'; return true },

  // Align items
  'items-start': (_, style) => { style.alignItems = 'flex-start'; return true },
  'items-center': (_, style) => { style.alignItems = 'center'; return true },
  'items-end': (_, style) => { style.alignItems = 'flex-end'; return true },
  'items-stretch': (_, style) => { style.alignItems = 'stretch'; return true },
  'items-baseline': (_, style) => { style.alignItems = 'baseline'; return true },

  // Align self
  'self-auto': (_, style) => { style.alignSelf = 'auto'; return true },
  'self-start': (_, style) => { style.alignSelf = 'flex-start'; return true },
  'self-center': (_, style) => { style.alignSelf = 'center'; return true },
  'self-end': (_, style) => { style.alignSelf = 'flex-end'; return true },
  'self-stretch': (_, style) => { style.alignSelf = 'stretch'; return true },
  'self-baseline': (_, style) => { style.alignSelf = 'baseline'; return true },
  'min-w-0': (_, style) => { style.minWidth = 0; return true },
  'aspect-square': (_, style) => { style.aspectRatio = 1; return true },
  'aspect-video': (_, style) => { style.aspectRatio = 16 / 9; return true },
  'border-solid': (_, style) => { style.borderStyle = 'solid'; return true },
  'border-dashed': (_, style) => { style.borderStyle = 'dashed'; return true },
  'border-dotted': (_, style) => { style.borderStyle = 'dotted'; return true },
  // Markers a `group-hover:`/`peer-*` variant reads on the web: nothing to draw.
  'group': () => true,
  'peer': () => true,
  'inset-0': (_, style) => { style.top = 0; style.right = 0; style.bottom = 0; style.left = 0; return true },
  // A block centred in its column on the web: natively, the same box centred
  // by its parent (a native host has no auto margins).
  'mx-auto': (_, style) => { style.alignSelf = 'center'; return true },
  // Pinned to the viewport on the web; natively the screen is the scroller's
  // parent, so the nearest positioned box is the honest stand-in.
  'fixed': (_, style) => { style.position = 'absolute'; return true },
  'sticky': () => true,
  // Read by a screen reader, not seen: a 1pt clipped box VoiceOver still reaches.
  'sr-only': (_, style) => { style.position = 'absolute'; style.width = 1; style.height = 1; style.overflow = 'hidden'; return true },
  // Inline flow and text wrapping: native text wraps and boxes lay out by flex.
  'inline': () => true,
  'inline-block': () => true,
  'contents': () => true,
  'align-top': () => true,
  'align-middle': () => true,
  'align-bottom': () => true,
  'align-baseline': () => true,
  'align-text-top': () => true,
  'whitespace-normal': () => true,
  'whitespace-pre': () => true,
  'whitespace-pre-line': () => true,
  'whitespace-pre-wrap': () => true,
  'whitespace-nowrap': () => true,
  'break-words': () => true,
  'break-all': () => true,
  'break-normal': () => true,
  'object-cover': () => true,
  'object-contain': () => true,
  'object-fill': () => true,
  'object-none': () => true,
  'object-scale-down': () => true,
  'object-center': () => true,
  'tracking-tighter': (_, style) => { style.letterSpacing = -0.8; return true },
  'tracking-tight': (_, style) => { style.letterSpacing = -0.4; return true },
  'tracking-normal': (_, style) => { style.letterSpacing = 0; return true },
  'tracking-wide': (_, style) => { style.letterSpacing = 0.4; return true },
  'tracking-wider': (_, style) => { style.letterSpacing = 0.8; return true },
  'tracking-widest': (_, style) => { style.letterSpacing = 1.6; return true },
  // Tabular figures keep numeric displays (clocks, timers, counters) aligned as digits change.
  'tabular-nums': (_, style) => { style.fontVariant = ['tabular-nums']; return true },
  'inline-flex': (_, style) => { style.display = 'flex'; return true },
  'truncate': () => true,

  // Position
  relative: (_, style) => { style.position = 'relative'; return true },
  absolute: (_, style) => { style.position = 'absolute'; return true },

  // Pointer targeting
  'pointer-events-none': (_, style) => { style.pointerEvents = 'none'; return true },
  'pointer-events-auto': (_, style) => { style.pointerEvents = 'auto'; return true },

  // Overflow
  'overflow-visible': (_, style) => { style.overflow = 'visible'; return true },
  'overflow-hidden': (_, style) => { style.overflow = 'hidden'; return true },
  'overflow-clip': (_, style) => { style.overflow = 'hidden'; return true },
  'overflow-scroll': (_, style) => { style.overflow = 'scroll'; return true },
  // The axis is the node type's: html-to-ir makes a sideways scroller a
  // horizontal ScrollView, and a ScrollView already scrolls vertically.
  'overflow-x-auto': () => true,
  'overflow-x-scroll': () => true,
  'overflow-y-auto': () => true,
  'overflow-y-scroll': () => true,

  // Font weight
  'font-sans': (_, style) => { style.fontFamily = nativeThemeFont('sans') ?? 'sans-serif'; return true },
  'font-serif': (_, style) => { style.fontFamily = nativeThemeFont('serif') ?? 'serif'; return true },
  'font-mono': (_, style) => { style.fontFamily = nativeThemeFont('mono') ?? 'monospace'; return true },
  'font-rounded': (_, style) => { style.fontFamily = 'rounded'; return true },
  'font-thin': (_, style) => { style.fontWeight = '100'; return true },
  'font-extralight': (_, style) => { style.fontWeight = '200'; return true },
  'font-light': (_, style) => { style.fontWeight = '300'; return true },
  'font-normal': (_, style) => { style.fontWeight = '400'; return true },
  'font-medium': (_, style) => { style.fontWeight = '500'; return true },
  'font-semibold': (_, style) => { style.fontWeight = '600'; return true },
  'font-bold': (_, style) => { style.fontWeight = 'bold'; return true },
  'font-extrabold': (_, style) => { style.fontWeight = '800'; return true },
  'font-black': (_, style) => { style.fontWeight = '900'; return true },

  // Font style
  italic: (_, style) => { style.fontStyle = 'italic'; return true },
  'not-italic': (_, style) => { style.fontStyle = 'normal'; return true },

  // Text align
  'text-left': (_, style) => { style.textAlign = 'left'; return true },
  'text-center': (_, style) => { style.textAlign = 'center'; return true },
  'text-right': (_, style) => { style.textAlign = 'right'; return true },
  'text-justify': (_, style) => { style.textAlign = 'justify'; return true },

  // Text transform
  uppercase: (_, style) => { style.textTransform = 'uppercase'; return true },
  lowercase: (_, style) => { style.textTransform = 'lowercase'; return true },
  capitalize: (_, style) => { style.textTransform = 'capitalize'; return true },
  'normal-case': (_, style) => { style.textTransform = 'none'; return true },

  // Text decoration
  underline: (_, style) => { style.textDecorationLine = 'underline'; return true },
  'line-through': (_, style) => { style.textDecorationLine = 'line-through'; return true },
  'no-underline': (_, style) => { style.textDecorationLine = 'none'; return true },
}

// ============================================================================
// Pattern-Based Parsers
// ============================================================================

function parseBackgroundColor(className: string, style: STXStyle): boolean {
  if (!className.startsWith('bg-')) return false
  const colorClass = className.slice(3)
  const color = resolveColor(colorClass)
  if (color) {
    style.backgroundColor = color
    return true
  }
  return false
}

function parseTextColor(className: string, style: STXStyle): boolean {
  if (!className.startsWith('text-')) return false
  const value = className.slice(5)

  const density = nativeDensityType(value)
  if (density) {
    Object.assign(style, density)
    return true
  }

  // Check if it's a font size
  if (fontSizes[value]) {
    style.fontSize = fontSizes[value]
    return true
  }

  // An arbitrary length is a font size, not a color: `text-[11px]`.
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1)
    if (/^-?[\d.]+(?:px|r?em)?$/.test(inner)) {
      const size = inner.endsWith('rem') || inner.endsWith('em')
        ? Number.parseFloat(inner) * 16
        : Number.parseFloat(inner)
      if (Number.isFinite(size)) {
        style.fontSize = size
        return true
      }
    }
  }

  // Otherwise it's a color
  const color = resolveColor(value)
  if (color) {
    style.color = color
    return true
  }
  return false
}

/**
 * A linear gradient: `bg-gradient-to-{t,tr,r,br,b,bl,l,tl}` (or `bg-linear-to-*`)
 * for its direction and `from-*`, `via-*`, `to-*` for its colours. Each class
 * sets its own part; the renderer draws once the direction and both ends are
 * there.
 */
const GRADIENT_DIRECTIONS = new Set(['t', 'tr', 'r', 'br', 'b', 'bl', 'l', 'tl'])
function parseGradient(className: string, style: STXStyle): boolean {
  const direction = /^bg-(?:gradient|linear)-to-([a-z]+)$/.exec(className)
  if (direction && GRADIENT_DIRECTIONS.has(direction[1])) {
    style.gradientDirection = `to-${direction[1]}`
    return true
  }
  const stop = /^(from|via|to)-(.+)$/.exec(className)
  if (!stop) return false
  const color = resolveColor(stop[2])
  if (!color) return false
  if (stop[1] === 'from') style.gradientFrom = color
  else if (stop[1] === 'via') style.gradientVia = color
  else style.gradientTo = color
  return true
}

/**
 * A vector shape's paint: `fill-*` and `stroke-*` colours, `fill-none` /
 * `stroke-none`, and `stroke-0`..`stroke-8` widths (svg.ts).
 */
function parseVectorPaint(className: string, style: STXStyle): boolean {
  for (const property of ['fill', 'stroke'] as const) {
    const prefix = `${property}-`
    if (!className.startsWith(prefix)) continue
    const value = className.slice(prefix.length)
    if (value === 'none') {
      style[property] = 'none'
      return true
    }
    if (property === 'stroke' && /^\d+(?:\.\d+)?$/.test(value)) {
      style.strokeWidth = Number.parseFloat(value)
      return true
    }
    if (property === 'stroke' && /^\[\d+(?:\.\d+)?(?:px)?\]$/.test(value)) {
      style.strokeWidth = Number.parseFloat(value.slice(1))
      return true
    }
    const color = resolveColor(value)
    if (color) {
      style[property] = color
      return true
    }
  }
  return false
}

function parsePadding(className: string, style: STXStyle): boolean {
  // p-{size}
  if (className.startsWith('p-')) {
    const size = resolveSpacing(className.slice(2))
    if (size !== undefined) {
      style.padding = size
      return true
    }
  }
  // px-{size}
  if (className.startsWith('px-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.paddingHorizontal = size
      return true
    }
  }
  // py-{size}
  if (className.startsWith('py-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.paddingVertical = size
      return true
    }
  }
  // pt-{size}
  if (className.startsWith('pt-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.paddingTop = size
      return true
    }
  }
  // pr-{size}
  if (className.startsWith('pr-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.paddingRight = size
      return true
    }
  }
  // pb-{size}
  if (className.startsWith('pb-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.paddingBottom = size
      return true
    }
  }
  // pl-{size}
  if (className.startsWith('pl-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.paddingLeft = size
      return true
    }
  }
  return false
}

function parseMargin(className: string, style: STXStyle): boolean {
  if (/^-(?:m|mx|my|mt|mr|mb|ml)-/.test(className)) {
    const positive: STXStyle = {}
    if (!parseMargin(className.slice(1), positive)) return false
    const entries = Object.entries(positive)
    if (entries.some(([, value]) => typeof value !== 'number')) return false
    for (const [key, value] of entries) (style as Record<string, unknown>)[key] = -(value as number)
    return true
  }
  // m-{size}
  if (className.startsWith('m-')) {
    const size = resolveSpacing(className.slice(2))
    if (size !== undefined) {
      style.margin = size
      return true
    }
  }
  // mx-{size}
  if (className.startsWith('mx-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.marginHorizontal = size
      return true
    }
  }
  // my-{size}
  if (className.startsWith('my-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.marginVertical = size
      return true
    }
  }
  // mt-{size}
  if (className.startsWith('mt-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.marginTop = size
      return true
    }
  }
  // mr-{size}
  if (className.startsWith('mr-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.marginRight = size
      return true
    }
  }
  // mb-{size}
  if (className.startsWith('mb-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.marginBottom = size
      return true
    }
  }
  // ml-{size}
  if (className.startsWith('ml-')) {
    const size = resolveSpacing(className.slice(3))
    if (size !== undefined) {
      style.marginLeft = size
      return true
    }
  }
  return false
}

function parseWidth(className: string, style: STXStyle): boolean {
  if (!className.startsWith('w-')) return false
  const value = className.slice(2)

  if (value === 'full') {
    style.width = '100%'
    return true
  }
  if (value === 'screen') {
    style.width = '100%' // Use 100% for native
    return true
  }
  if (value === 'auto') {
    style.width = 'auto'
    return true
  }

  // Fractional widths
  const widthFraction = /^(\d+)\/(\d+)$/.exec(value)
  if (widthFraction) {
    const num = Number(widthFraction[1])
    const denom = Number(widthFraction[2])
    if (denom > 0) {
      const percent = (num / denom) * 100
      if (Number.isFinite(percent)) {
        style.width = `${percent}%`
        return true
      }
    }
    return false
  }

  const size = resolveSize(value)
  if (size !== undefined) {
    style.width = size
    return true
  }

  return false
}

function parseFlexBasis(className: string, style: STXStyle): boolean {
  if (!className.startsWith('basis-')) return false
  const value = className.slice(6)

  if (value === 'full') {
    style.flexBasis = '100%'
    return true
  }
  if (value === 'auto') {
    style.flexBasis = 'auto'
    return true
  }

  const fraction = /^(\d+)\/(\d+)$/.exec(value)
  if (fraction) {
    const num = Number(fraction[1])
    const denom = Number(fraction[2])
    if (denom > 0) {
      const percent = (num / denom) * 100
      if (Number.isFinite(percent)) {
        style.flexBasis = `${percent}%`
        return true
      }
    }
    return false
  }

  const size = resolveSize(value)
  if (size !== undefined) {
    style.flexBasis = size
    return true
  }

  return false
}

function parseHeight(className: string, style: STXStyle): boolean {
  if (!className.startsWith('h-')) return false
  const value = className.slice(2)

  if (value === 'full') {
    style.height = '100%'
    return true
  }
  if (value === 'screen') {
    style.height = '100%'
    return true
  }
  if (value === 'auto') {
    style.height = 'auto'
    return true
  }

  // Fractional heights
  const heightFraction = /^(\d+)\/(\d+)$/.exec(value)
  if (heightFraction) {
    const num = Number(heightFraction[1])
    const denom = Number(heightFraction[2])
    if (denom > 0) {
      const percent = (num / denom) * 100
      if (Number.isFinite(percent)) {
        style.height = `${percent}%`
        return true
      }
    }
    return false
  }

  const size = resolveSize(value)
  if (size !== undefined) {
    style.height = size
    return true
  }

  return false
}

function parseBorderRadius(className: string, style: STXStyle): boolean {
  if (className === 'rounded') {
    style.borderRadius = borderRadius.DEFAULT
    return true
  }
  if (!className.startsWith('rounded-')) return false
  const value = className.slice(8) // Remove 'rounded-'
  if (value === '') return false
  const corner = /^(?:(tl|tr|bl|br|t|b|l|r)-)?(.+)$/.exec(value)!
  const radius = borderRadius[corner[2]] ?? nativeShapeRadius(corner[2]) ?? arbitraryLength(corner[2])
  // An unrecognized directional token must not silently become rounded (4px).
  if (radius === undefined) return false
  const corners: Record<string, Array<keyof STXStyle>> = {
    t: ['borderTopLeftRadius', 'borderTopRightRadius'],
    b: ['borderBottomLeftRadius', 'borderBottomRightRadius'],
    l: ['borderTopLeftRadius', 'borderBottomLeftRadius'],
    r: ['borderTopRightRadius', 'borderBottomRightRadius'],
    tl: ['borderTopLeftRadius'],
    tr: ['borderTopRightRadius'],
    bl: ['borderBottomLeftRadius'],
    br: ['borderBottomRightRadius'],
  }
  for (const key of corner[1] ? corners[corner[1]] : ['borderRadius' as keyof STXStyle])
    (style as Record<string, unknown>)[key] = radius
  return true
}

function parseBorderWidth(className: string, style: STXStyle): boolean {
  const match = /^border(?:-([trblxy]))?(?:-(\d+|\[[^\]]+\]))?$/.exec(className)
  if (!match) return false
  const [, side = '', value] = match
  let width = value === undefined ? 1 : Number(value)
  if (value?.startsWith('[')) {
    // Validate the entire length: parseFloat would accept malformed "2junkpx".
    // Percentages/variables and font-relative em widths need further context.
    const length = /^\[(\d+(?:\.\d+)?|\.\d+)(px|rem)?\]$/.exec(value)
    if (!length) return false
    width = Number(length[1]) * (length[2] === 'rem' ? 16 : 1)
  }
  if (!Number.isFinite(width) || width < 0) return false
  const keys: Record<string, Array<keyof STXStyle>> = {
    '': ['borderWidth'],
    t: ['borderTopWidth'],
    r: ['borderRightWidth'],
    b: ['borderBottomWidth'],
    l: ['borderLeftWidth'],
    x: ['borderLeftWidth', 'borderRightWidth'],
    y: ['borderTopWidth', 'borderBottomWidth'],
  }
  for (const key of keys[side]) (style as Record<string, unknown>)[key] = width
  return true
}

function parseBorderColor(className: string, style: STXStyle): boolean {
  const match = /^border-(?:([trblxy])-)?(.+)$/.exec(className)
  if (!match) return false
  const [, side = '', colorClass] = match
  const color = resolveColor(colorClass)
  if (!color) return false
  const keys: Record<string, Array<keyof STXStyle>> = {
    '': ['borderColor'],
    t: ['borderTopColor'],
    r: ['borderRightColor'],
    b: ['borderBottomColor'],
    l: ['borderLeftColor'],
    x: ['borderLeftColor', 'borderRightColor'],
    y: ['borderTopColor', 'borderBottomColor'],
  }
  for (const key of keys[side]) (style as Record<string, unknown>)[key] = color
  return true
}

function parseOpacity(className: string, style: STXStyle): boolean {
  const match = /^opacity-(?:\[(\d*(?:\.\d+)?)(%?)\]|(\d+(?:\.\d+)?))$/.exec(className)
  if (!match) return false
  const raw = match[1] !== undefined
    ? (match[2] === '%' ? Number(match[1]) / 100 : Number(match[1]))
    : Number(match[3]) / 100
  if (!Number.isFinite(raw)) return false
  style.opacity = Math.max(0, Math.min(1, raw))
  return true
}

/** `tracking-[-0.02em]` and `leading-[18px]`, `leading-5`, `leading-tight`. */
function parseTypography(className: string, style: STXStyle, fontSize: number): boolean {
  if (className.startsWith('tracking-[')) {
    const value = arbitraryLength(className.slice(9), fontSize)
    if (value === undefined) return false
    style.letterSpacing = value
    return true
  }
  if (className.startsWith('leading-')) {
    const value = className.slice(8)
    const size = fontSize
    const ratios: Record<string, number> = { none: 1, tight: 1.25, snug: 1.375, normal: 1.5, relaxed: 1.625, loose: 2 }
    const length = value.startsWith('[')
      ? (/^\[[\d.]+\]$/.test(value) ? Number.parseFloat(value.slice(1, -1)) * size : arbitraryLength(value, size))
      : ratios[value] !== undefined ? ratios[value] * size : spacing[value]
    if (length === undefined || !Number.isFinite(length)) return false
    style.lineHeight = length
    return true
  }
  return false
}

/** `grid-cols-3`: equal columns, as Craft's native grid draws them. */
/** `top-2`, `-left-1`, `inset-x-3`, `inset-y-0`, `right-[6px]`: offsets in points (a host reads no percentages here). */
function parseOffset(className: string, style: STXStyle): boolean {
  const match = /^(-?)(inset-x|inset-y|inset|top|right|bottom|left)-(.+)$/.exec(className)
  if (!match) return false
  const raw = match[3]
  const bracket = /^\[(-?[\d.]+)px\]$/.exec(raw)
  const amount = bracket ? Number(bracket[1]) : spacing[raw]
  if (amount === undefined || !Number.isFinite(amount)) return false
  const value = match[1] ? -amount : amount
  const sides = match[2] === 'inset' ? ['top', 'right', 'bottom', 'left'] : match[2] === 'inset-x' ? ['left', 'right'] : match[2] === 'inset-y' ? ['top', 'bottom'] : [match[2]]
  for (const side of sides) (style as Record<string, unknown>)[side] = value
  return true
}

function parseGridUtilities(className: string, style: STXStyle): boolean {
  // `grid-cols-[240px_1.5fr_1fr]` or `grid-cols-5`
  const colTracks = /^grid-cols-\[(.+)\]$/.exec(className)
  if (colTracks) {
    const parsed = parseGridTrackList(colTracks[1])
    if (parsed) {
      style.gridColumnTracks = parsed
      style.gridColumns = parsed.length
      return true
    }
    style.gridColumns = colTracks[1].split('_').filter(Boolean).length
    return true
  }
  const cols = /^grid-cols-(\d+)$/.exec(className)
  if (cols) {
    style.gridColumns = Number(cols[1])
    return true
  }

  // `grid-rows-[auto_1fr_1fr]` or `grid-rows-4`
  const rowTracks = /^grid-rows-\[(.+)\]$/.exec(className)
  if (rowTracks) {
    const parsed = parseGridTrackList(rowTracks[1])
    if (parsed) {
      style.gridRowTracks = parsed
      style.gridRows = parsed.length
      return true
    }
    style.gridRows = rowTracks[1].split('_').filter(Boolean).length
    return true
  }
  const rows = /^grid-rows-(\d+)$/.exec(className)
  if (rows) {
    style.gridRows = Number(rows[1])
    return true
  }

  // `col-span-N`, `col-span-full`, `col-start-N`, `col-end-N`
  if (className === 'col-span-full') {
    style.gridColumnStart = 1
    style.gridColumnEnd = -1
    return true
  }
  const colSpan = /^col-span-(\d+)$/.exec(className)
  if (colSpan) { style.gridColumnSpan = Number(colSpan[1]); return true }
  const colStart = /^col-start-(\d+)$/.exec(className)
  if (colStart) { style.gridColumnStart = Number(colStart[1]); return true }
  const colEnd = /^col-end-(\d+)$/.exec(className)
  if (colEnd) { style.gridColumnEnd = Number(colEnd[1]); return true }

  // `row-span-N`, `row-span-full`, `row-start-N`, `row-end-N`
  if (className === 'row-span-full') {
    style.gridRowStart = 1
    style.gridRowEnd = -1
    return true
  }
  const rowSpan = /^row-span-(\d+)$/.exec(className)
  if (rowSpan) { style.gridRowSpan = Number(rowSpan[1]); return true }
  const rowStart = /^row-start-(\d+)$/.exec(className)
  if (rowStart) { style.gridRowStart = Number(rowStart[1]); return true }
  const rowEnd = /^row-end-(\d+)$/.exec(className)
  if (rowEnd) { style.gridRowEnd = Number(rowEnd[1]); return true }

  // `justify-items-*` & `place-self-*`
  const justifyItems = /^justify-items-(start|center|end|stretch)$/.exec(className)
  if (justifyItems) { style.justifyItems = justifyItems[1] as STXStyle['justifyItems']; return true }
  const placeSelf = /^place-self-(auto|start|center|end|stretch)$/.exec(className)
  if (placeSelf) { style.placeSelf = placeSelf[1] as STXStyle['placeSelf']; return true }

  return false
}

const BACKDROP_BLUR_RADII: Record<string, number> = {
  'backdrop-blur-none': 0,
  'backdrop-blur-xs': 4,
  'backdrop-blur-sm': 8,
  'backdrop-blur': 12,
  'backdrop-blur-md': 16,
  'backdrop-blur-lg': 24,
  'backdrop-blur-xl': 32,
  'backdrop-blur-2xl': 40,
  'backdrop-blur-3xl': 64,
}

function parseBackdropAndMaterial(className: string, style: STXStyle): boolean {
  if (Object.hasOwn(BACKDROP_BLUR_RADII, className)) {
    const radius = BACKDROP_BLUR_RADII[className]!
    style.backdropBlur = radius
    if (radius > 0 && !style.material) style.material = 'ultraThin'
    return true
  }
  const mat = /^material-(glass|ultraThin|thin|regular|thick|hud|sidebar|header|popover)$/.exec(className)
  if (mat) {
    style.material = mat[1] as STXStyle['material']
    return true
  }
  return false
}

const NATIVE_ANIMATIONS: Record<string, STXAnimationSpec> = {
  'animate-pulse': { name: 'pulse', durationMs: 2000, iterationCount: 'infinite', easing: 'easeInOut' },
  'animate-spin': { name: 'spin', durationMs: 1000, iterationCount: 'infinite', easing: 'linear' },
  'animate-ping': { name: 'ping', durationMs: 1200, iterationCount: 'infinite', easing: 'easeInOut' },
  'animate-bounce': { name: 'bounce', durationMs: 1000, iterationCount: 'infinite', easing: 'spring' },
  'animate-shimmer': { name: 'shimmer', durationMs: 1600, iterationCount: 'infinite', easing: 'linear' },
}

function parseNativeAnimation(className: string, style: STXStyle): boolean {
  if (Object.hasOwn(NATIVE_ANIMATIONS, className)) {
    style.animation = { ...NATIVE_ANIMATIONS[className]! }
    return true
  }
  return false
}

/** `size-5` is `w-5 h-5`. */
function parseSize(className: string, style: STXStyle): boolean {
  if (!className.startsWith('size-')) return false
  const value = className.slice(5)
  const size = value === 'full' ? '100%' : resolveSize(value)
  if (size === undefined) return false
  style.width = size
  style.height = size
  return true
}

/** `min-h-[44px]`, `max-w-sm`, `min-w-full`: the bounds flex layout keeps a box within. */
const MAX_WIDTHS: Record<string, number> = { xs: 320, sm: 384, md: 448, lg: 512, xl: 576, '2xl': 672, '3xl': 768, '4xl': 896, '5xl': 1024, '6xl': 1152, '7xl': 1280 }
function parseMinMax(className: string, style: STXStyle): boolean {
  const match = /^(min|max)-(w|h)-(.+)$/.exec(className)
  if (!match) return false
  const [, bound, axis, value] = match
  const size = value === 'full' || value === 'screen'
    ? '100%'
    : value === 'none'
      ? undefined
      : (axis === 'w' && bound === 'max' && MAX_WIDTHS[value]) || resolveSize(value)
  if (size === undefined && value !== 'none') return false
  const key = `${bound}${axis === 'w' ? 'Width' : 'Height'}` as 'minWidth' | 'maxWidth' | 'minHeight' | 'maxHeight'
  if (size === undefined) delete style[key]
  else style[key] = size
  return true
}

/** `top-0`, `left-[12px]`, `-top-1`. */
function parsePosition(className: string, style: STXStyle): boolean {
  const match = /^(-?)(top|right|bottom|left)-(.+)$/.exec(className)
  if (!match) return false
  const size = match[3] === 'full' ? '100%' : resolveSpacing(match[3])
  if (size === undefined) return false
  ;(style as Record<string, unknown>)[match[2]] = typeof size === 'number' && match[1] ? -size : size
  return true
}

/** Host translations are logical points, never percentages of an unknown box. */
function parseTranslation(className: string, style: STXStyle): boolean {
  const match = /^(-?)translate-(x|y)-(.+)$/.exec(className)
  if (!match) return false
  const token = match[3]
  let value: number | undefined
  if (token.startsWith('[')) {
    const length = /^\[([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em)?\]$/.exec(token)
    if (!length) return false
    value = Number(length[1]) * (length[2]?.endsWith('em') ? 16 : 1)
  }
  else value = resolveSpacing(token)
  if (value === undefined || !Number.isFinite(value)) return false
  if (match[1]) value = -value
  const key = match[2] === 'x' ? 'translateX' : 'translateY'
  const step = key === 'translateX' ? { translateX: value } : { translateY: value }
  style.transform = [...(style.transform ?? []).filter(previous => !(key in previous)), step]
  return true
}

/** `space-y-3` lays children out the way `gap` does on a native stack. */
function parseSpace(className: string, style: STXStyle): boolean {
  const match = /^space-(x|y)-(.+)$/.exec(className)
  if (!match) return false
  const size = resolveSpacing(match[2])
  if (size === undefined) return false
  style.gap = size
  return true
}

function parseGap(className: string, style: STXStyle): boolean {
  if (className.startsWith('gap-')) {
    const size = resolveSpacing(className.slice(4))
    if (size !== undefined) {
      style.gap = size
      return true
    }
  }
  if (className.startsWith('gap-x-')) {
    const size = resolveSpacing(className.slice(6))
    if (size !== undefined) {
      style.columnGap = size
      return true
    }
  }
  if (className.startsWith('gap-y-')) {
    const size = resolveSpacing(className.slice(6))
    if (size !== undefined) {
      style.rowGap = size
      return true
    }
  }
  return false
}

/** One platform shadow per card; both maintained hosts render these style fields. */
function parseShadow(className: string, style: STXStyle): boolean {
  const presets: Record<string, [number, number, number, number]> = {
    'shadow-none': [0, 0, 0, 0],
    'shadow-xs': [1, 1, 0.05, 1],
    'shadow-sm': [2, 1, 0.1, 2],
    shadow: [3, 2, 0.12, 3],
    'shadow-md': [6, 4, 0.15, 4],
    'shadow-lg': [10, 6, 0.18, 8],
    'shadow-xl': [16, 10, 0.2, 12],
    'shadow-2xl': [24, 16, 0.25, 18],
  }
  const preset = presets[className]
  if (!preset) return false
  const [radius, offset, opacity, elevation] = preset
  Object.assign(style, { shadowColor: '#000000', shadowOpacity: opacity, shadowRadius: radius, shadowOffset: { width: 0, height: offset }, elevation })
  return true
}

// ============================================================================
// Main Compiler Function
// ============================================================================

export interface ClassStyles {
  /** The style for the light appearance (and every appearance without `dark:`). */
  style: STXStyle
  /** What `dark:` classes change on top of `style`, when there are any. */
  dark?: STXStyle
  /** Text-input focus styles, applied only after the host reports focus. */
  focus?: { style: STXStyle, dark?: STXStyle }
  /** Focus reported by this node or a descendant text input. */
  focusWithin?: { style: STXStyle, dark?: STXStyle }
  /** Platform-specific style layers (`tvos:`, `macos:`, `ios:`, `android:`, `native:`). */
  platforms?: Partial<Record<'ios' | 'android' | 'macos' | 'tvos' | 'native', { style: STXStyle, dark?: STXStyle }>>
  /** Classes nothing understood, for a compile warning. */
  unknown: string[]
  /**
   * Each line-height in these layers that no `leading-*` asked for, with the
   * font size whose `text-*` utility brought it: `[fontSize, lineHeight]`.
   * That line box belongs to that size. The host drops it where the size was
   * replaced by another layer, and on a control that draws one centred line
   * (`impliedLeadingApplies`).
   */
  impliedLeading?: Array<[number, number]>
  /** `truncate` is one line, `line-clamp-3` three: a Text prop, not a style. */
  numberOfLines?: number
  /** The Iconify class in the list (`i-lucide-sun`), for an `<Icon>`. */
  icon?: string
  /** `object-cover`/`object-contain`: an Image's or Video's resizeMode prop, not a style. */
  resizeMode?: string
  /**
   * `sm:`/`md:`/`lg:`... layers, smallest first: each applies on a screen at
   * least `min` points wide, over the base style and every smaller layer.
   */
  responsive?: Array<{ min: number, max?: number, style: STXStyle, dark?: STXStyle }>
  /** What `disabled:` classes change, for a control the host reports disabled. */
  disabled?: { style: STXStyle, dark?: STXStyle }
  /**
   * What `aria-selected:`, `aria-pressed:`, `aria-checked:` and
   * `aria-expanded:` classes change, by the attribute each one reads: they
   * apply while the node's attribute is `"true"`, as Tailwind's variants
   * select `[aria-selected="true"]`.
   */
  states?: Record<string, { style: STXStyle, dark?: STXStyle }>
  /**
   * `divide-y` / `divide-x` and their colour, as the border each child after
   * the first draws (the host applies it: a phone has no sibling selector).
   */
  divide?: { style: STXStyle, dark?: STXStyle }
  /**
   * What `hover:` and `active:` classes change, for a host with a pointer
   * (`pointer: true`, a Mac). The host applies them itself, so hovering costs
   * no round trip; a phone never gets them.
   */
  pointer?: { hover?: { style: STXStyle, dark?: STXStyle }, active?: { style: STXStyle, dark?: STXStyle } }
}

/**
 * A `divide-*` utility as the border it puts on a child: `divide-y` is that
 * child's `border-t`, `divide-x-2` its `border-l-2`, `divide-line` its
 * `border-line`. `divide-*-reverse` orders a reversed flex row, which a
 * native host has no need of.
 */
function divideAsBorder(name: string): string | null {
  const rule = /^divide-(?:(y|x)(?:-(.+))?|(.+))$/.exec(name)
  if (!rule) return null
  if (rule[2] === 'reverse') return ''
  if (rule[1]) return `border-${rule[1] === 'y' ? 't' : 'l'}${rule[2] ? `-${rule[2]}` : ''}`
  return `border-${rule[3]}`
}

/** ARIA state variants a native node can carry: its attribute is on the node, so the layer can follow it. */
export const NATIVE_STATE_VARIANTS = new Set(['aria-selected', 'aria-pressed', 'aria-checked', 'aria-expanded'])

/**
 * Variants with no meaning on a touch screen: a pointer hovering, a link
 * visited, a pressed flash (the host's own press feedback stands in). The web
 * keeps them; a native host accepts and ignores them rather than flag every
 * shared view that has a hover state.
 */
const POINTER_ONLY_VARIANTS = new Set(['hover', 'group-hover', 'peer-hover', 'active', 'group-active', 'visited', 'placeholder', 'selection', 'print', 'motion-safe'])

/**
 * Utilities for the browser's own behaviour: transitions and CSS animations
 * (a skeleton's pulse; natively the shape stays and the keyframes go),
 * cursors, scrolling and scroll anchoring, outline resets.
 */
const WEB_ONLY_UTILITY = /^(?:transition(?:-[a-z]+)?|animate-(?!pulse$|spin$|ping$|bounce$|shimmer$)\S+|scroll-[mp][trblxyse]?-\S+|snap-\S+|overscroll-\S+|duration-\S+|ease-\S+|delay-\S+|will-change-\S+|cursor-\S+|select-(?:none|text|all|auto)|outline-none|outline-0|appearance-none|scroll-smooth|scroll-auto|antialiased|subpixel-antialiased|touch-\S+|resize(?:-\S+)?|isolate|contain-\S+)$/

/** A focus ring is the browser's keyboard cue; native controls draw the platform's own focus. */
function isFocusRing(parts: string[], utility: string): boolean {
  return parts.some(variant => /^(?:group-|peer-)?focus(?:-visible|-within)?$/.test(variant)) && /^(?:ring|outline)(?:-|$)/.test(utility)
}

/** The browser's own behaviour, or a variant a touch screen never enters. A focus variant beside it keeps it diagnostic. */
function isWebOnly(parts: string[], utility: string): boolean {
  const focusing = parts.some(variant => variant.startsWith('focus'))
  return WEB_ONLY_UTILITY.test(utility) || (!focusing && parts.some(variant => POINTER_ONLY_VARIANTS.has(variant)))
}

/**
 * The authored classes a touch host drops on purpose -- `hover:`, `transition`,
 * `cursor-*`, a focus ring -- as the compiler drops them (stacksjs/ts-css#38).
 * They are not unknown: the web keeps them and native has nothing to do with
 * them. The build names them once per screen, so nothing vanishes silently.
 */
export function ignoredOnTouch(classes: string, rules?: NativeStylesheetRules): string[] {
  const ignored = new Set<string>()
  for (const authored of classes.split(/\s+/).filter(Boolean)) {
    if (rules && Object.hasOwn(rules, authored)) continue
    for (const token of expandShortcuts(authored)) {
      const parts = splitVariants(token)
      const utility = parts.pop()!
      if (isFocusRing(parts, utility) || isWebOnly(parts, utility)) ignored.add(authored === token ? token : `${authored} (${token})`)
    }
  }
  return [...ignored]
}

/** `a:b:[c:d]:e` → ['a', 'b', '[c:d]', 'e']: colons inside brackets are the value's. */
function splitVariants(token: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < token.length; index++) {
    const char = token[index]
    if (char === '[') depth++
    else if (char === ']') depth = Math.max(0, depth - 1)
    else if (char === ':' && depth === 0) {
      parts.push(token.slice(start, index))
      start = index + 1
    }
  }
  parts.push(token.slice(start))
  return parts
}

/** Each shortcut replaced by its classes, its variants carried onto every one of them. */
function expandShortcuts(token: string, seen: Set<string> = new Set()): string[] {
  const parts = splitVariants(token)
  const utility = parts[parts.length - 1]!
  const shortcut = seen.has(utility) ? undefined : nativeShortcut(utility)
  if (shortcut === undefined) return [token]
  const prefix = parts.slice(0, -1).map(part => `${part}:`).join('')
  const inner = new Set(seen).add(utility)
  return shortcut.split(/\s+/).filter(Boolean).flatMap(name => expandShortcuts(`${prefix}${name}`, inner))
}

/**
 * The class list as styles, with `dark:` variants kept apart.
 *
 * `focus:` is opt-in for hosts that report it (currently TextInput). Other
 * variants remain diagnostic, including focus-visible: focus alone does not
 * establish keyboard modality. Unsupported rings are never faked as borders.
 * With `appearance`, semantic token defaults are resolved in the ordinary
 * style, leaving `dark` for selectors with explicit appearance specificity.
 */
/**
 * Tailwind's durations: `transition` alone is 150ms, `duration-300` is 300ms.
 * A pointer host animates a style change over it (`transitionDuration`, in ms).
 */
function transitionMilliseconds(utility: string): number | undefined {
  if (/^transition(?:-(?:all|colors|opacity|shadow|transform))?$/.test(utility)) return 150
  if (utility === 'transition-none') return 0
  const duration = /^duration-(\d+)$/.exec(utility)
  return duration ? Number(duration[1]) : undefined
}

type ClassStyleOptions = { focus?: boolean, focusWithin?: boolean, rules?: NativeStylesheetRules, appearance?: 'light' | 'dark', pointer?: boolean }

// A screen compiles the same class lists node after node, and each node more
// than once (when it is adopted, for its style, for its dividers). A class list
// costs about a millisecond in the native engine, most of a launch, yet the
// result depends only on the classes, the variables in scope, the stylesheet
// rules and the flags, and every caller only reads it. So it is remembered per
// variables map and rules object (both shared down a tree whose nodes declare
// none of their own), then per class list and flags.
// Per style config first: a project's colours, shortcuts and breakpoints change
// what a class means, and one process can compile for more than one project.
/**
 * One utility's native style, as the build resolved it through ts-css
 * (stacksjs/ts-css#38).
 *
 * `em` holds what is relative to the font size -- a unitless line-height, an
 * em letter-spacing -- as multiples of it, because the size is only known once
 * the whole class list is: `leading-tight` is 17.5 beside `text-sm` and 20
 * beside `text-base`. Applying it is a multiply, so the device needs no engine.
 */
export interface LeafEntry {
  style: STXStyle
  em?: { lineHeight?: number, letterSpacing?: number }
  /**
   * The Display P3 value of each colour in `style` that sRGB clamps, keyed by
   * the hex it ships as. The style itself stays sRGB, which every host draws;
   * a host that reports `displayP3Colors` swaps these in as the screen is sent
   * (runtime/wide-colors.ts), so nothing a host cannot draw is ever emitted.
   */
  p3?: Record<string, string>
}

/** Resolve one variant-free utility, or undefined to leave it to the parsers below. */
export type NativeLeaf = (utility: string, fontSize: number) => STXStyle | undefined

/** An entry's style at a font size. Shared by the build and the device, so they cannot drift. */
export function applyLeafEntry(entry: LeafEntry, fontSize: number): STXStyle {
  if (!entry.em)
    return entry.style
  const style: STXStyle = { ...entry.style }
  if (entry.em.lineHeight !== undefined) style.lineHeight = entry.em.lineHeight * fontSize
  if (entry.em.letterSpacing !== undefined) style.letterSpacing = entry.em.letterSpacing * fontSize
  return style
}

/** A leaf that looks entries up: the build's resolver, or the table a screen ships with. */
export function leafFromEntries(entryOf: (utility: string) => LeafEntry | undefined): NativeLeaf {
  return (utility, fontSize) => {
    const entry = entryOf(utility)
    return entry === undefined ? undefined : applyLeafEntry(entry, fontSize)
  }
}

/**
 * The leaf in force. The build sets one backed by ts-css; a device sets one
 * backed by the table its screens ship. Unset, every utility goes to the
 * parsers below, as before.
 */
let currentLeaf: NativeLeaf | undefined

/** Use `leaf` for every native class resolution from now on. */
export function setNativeLeaf(leaf: NativeLeaf | undefined): void {
  currentLeaf = leaf
}

/** The leaf in force, so a caller can wrap it and put it back. */
export function activeNativeLeaf(): NativeLeaf | undefined {
  return currentLeaf
}

/** Run `work` with `leaf` in force, then put back what was there. */
export async function withNativeLeaf<T>(leaf: NativeLeaf | undefined, work: () => Promise<T>): Promise<T> {
  const before = currentLeaf
  currentLeaf = leaf
  try {
    return await work()
  }
  finally {
    currentLeaf = before
  }
}

/**
 * Where the build's leaf gets its entries, so a screen's class table can record
 * the ones it used and ship them: the device resolves the same utilities from
 * that record, with no engine. Unset outside a native build.
 */
let currentEntries: ((utility: string) => LeafEntry | undefined) | undefined

/** The entry source in force during a native build, if any. */
export function activeLeafEntries(): ((utility: string) => LeafEntry | undefined) | undefined {
  return currentEntries
}

/** Run `work` resolving utilities from `entryOf`, as the native build does. */
export async function withLeafEntries<T>(entryOf: ((utility: string) => LeafEntry | undefined) | undefined, work: () => Promise<T>): Promise<T> {
  const before = currentEntries
  currentEntries = entryOf
  try {
    return await withNativeLeaf(entryOf ? leafFromEntries(entryOf) : currentLeaf, work)
  }
  finally {
    currentEntries = before
  }
}

const classStyleCache = new WeakMap<object, WeakMap<object, WeakMap<object, WeakMap<object, Map<string, ClassStyles>>>>>()
const NONE = {}

function classStylesFor(variables: NativeStyleVariables | undefined, rules: NativeStylesheetRules | undefined): Map<string, ClassStyles> {
  // A list compiled under one leaf is not valid under another: the leaf
  // decides what a utility resolves to.
  const config = activeNativeStyleConfig()
  let byLeaf = classStyleCache.get(config)
  if (!byLeaf) classStyleCache.set(config, byLeaf = new WeakMap())
  let byVariables = byLeaf.get(currentLeaf ?? NONE)
  if (!byVariables) byLeaf.set(currentLeaf ?? NONE, byVariables = new WeakMap())
  let byRules = byVariables.get(variables ?? NONE)
  if (!byRules) byVariables.set(variables ?? NONE, byRules = new WeakMap())
  let byClasses = byRules.get(rules ?? NONE)
  if (!byClasses) byRules.set(rules ?? NONE, byClasses = new Map())
  return byClasses
}

/** How a class list and its flags are remembered: the build's class table uses the same keys. */
export function classStyleKey(classes: string, options: Omit<ClassStyleOptions, 'rules'> = {}): string {
  return `${options.focus ? 1 : 0}${options.focusWithin ? 1 : 0}${options.pointer ? 1 : 0}${options.appearance ?? ''}|${classes}`
}

/** Remember class lists compiled elsewhere (the build's class table) as if they had been compiled here. */
export function seedClassStyles(variables: NativeStyleVariables | undefined, rules: NativeStylesheetRules | undefined, entries: Iterable<[string, ClassStyles]>): void {
  const byClasses = classStylesFor(variables, rules)
  for (const [key, compiled] of entries) if (!byClasses.has(key)) byClasses.set(key, compiled)
}

const DENSITY_SPACING_KEYS = Object.keys(DENSITY_SPACING)
const THEMED_COLOR_RE = /^(bg|text|border(?:-[trblxy])?|from|via|to|fill|stroke|divide|decoration|caret|accent)-(.+?)(\/[^\s]+)?$/
const VAR_FALLBACK_RE = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+?)\s*)?\)$/
const COLOR_VALUE_RE = /^(?:#[0-9a-f]{3,8}|rgba?\(.+\)|hsla?\(.+\))$/i
const SEMANTIC_ROLE_RE = /^(text|bg|border|ring)-([a-z-]+)(\/[^\s]+)?$/
const ROUNDED_SHAPE_RE = /^rounded-(?:(tl|tr|bl|br|t|b|l|r)-)?(.+)$/
const FOCUSED_VARIANT_RE = /^(dark:)?(focus|focus-within):(dark:)?(.+)$/
const PLATFORM_VARIANT_RE = /^(dark:)?(tvos|macos|ios|android|native):(dark:)?(.+)$/
const OBJECT_FIT_RE = /^object-(cover|contain|fill|none|scale-down)$/
const LINE_CLAMP_RE = /^line-clamp-(\d+)$/
const ICONIFY_FULL_RE = /^i-[a-z0-9]+-[a-z0-9-]+$/
const ICONIFY_PREFIX_RE = /^i-[a-z0-9]+-/
const LINE_CLAMP_OR_NONE_RE = /^line-clamp-(?:\d+|none)$/
const FOCUS_UNSUPPORTED_PROP_RE = /^(?:dark:)?(?:truncate|line-clamp-\d+|i-[a-z0-9]+-.+)$/
const ASPECT_RATIO_RE = /^aspect-\[(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))?\]$/
const Z_ARB_RE = /^z-\[(-?\d+)\]$/
const Z_NUM_RE = /^z-(\d+)$/
const ORDER_ARB_RE = /^order-\[(-?\d+)\]$/
const ORDER_NUM_RE = /^order-(-?\d+)$/
const WHITESPACE_SPLIT_RE = /\s+/

const compoundRulesCache = new WeakMap<NativeStylesheetRules, Array<{ key: string, parts: string[] }>>()

function getCompoundRules(rules: NativeStylesheetRules): Array<{ key: string, parts: string[] }> {
  let cached = compoundRulesCache.get(rules)
  if (cached) return cached
  cached = []
  for (const key of Object.keys(rules)) {
    if (key.includes('.')) {
      cached.push({ key, parts: key.split('.') })
    }
  }
  cached.sort((a, b) => a.parts.length - b.parts.length)
  compoundRulesCache.set(rules, cached)
  return cached
}

/**
 * The style a class list gives, with its dark, focus, pointer, width and state
 * layers. Remembered: callers must treat the result as read-only.
 */
export function compileClassStyles(classes: string, variables?: NativeStyleVariables, options: ClassStyleOptions = {}): ClassStyles {
  const byClasses = classStylesFor(variables, options.rules)
  const key = classStyleKey(classes, options)
  let compiled = byClasses.get(key)
  if (!compiled) {
    // A dev server compiles every edit's class lists in one process: bound growth without flushing warm entries.
    if (byClasses.size >= 4096) {
      const oldest = byClasses.keys().next().value
      if (oldest !== undefined) byClasses.delete(oldest)
    }
    byClasses.set(key, compiled = compileClassList(classes, variables, options))
  }
  return compiled
}

function compileClassList(classes: string, variables: NativeStyleVariables | undefined, options: ClassStyleOptions): ClassStyles {
  // Group the authored classes by the layer they belong to. Each group then
  // compiles as a plain class list (dark and focus kept inside it), and an
  // unknown class is reported by the name the author wrote.
  const groups = new Map<string, { min?: number, max?: number, disabled?: boolean, state?: string, pointerState?: 'hover' | 'active', classes: string[], authored: Map<string, string> }>()
  let transition: number | undefined
  let duration: number | undefined
  const group = (key: string, init: { min?: number, max?: number, disabled?: boolean, state?: string, pointerState?: 'hover' | 'active' }) => {
    let existing = groups.get(key)
    if (!existing) {
      existing = { ...init, classes: [], authored: new Map() }
      groups.set(key, existing)
    }
    return existing
  }
  const base = group('base', {})
  // The page's own class rules (`.panel-title`), applied under the utilities.
  const singleRules: string[] = []
  const compoundRules: string[] = []
  const authoredClasses = classes.split(WHITESPACE_SPLIT_RE).filter(Boolean)
  // Compound rules (`.card.card-flush`) apply where every class is present, after single ones.
  if (options.rules) {
    const candidates = getCompoundRules(options.rules)
    if (candidates.length > 0) {
      const present = new Set(authoredClasses)
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i]!
        if (candidate.parts.every(name => present.has(name))) compoundRules.push(candidate.key)
      }
    }
  }
  for (const authored of authoredClasses) {
    if (options.rules && Object.hasOwn(options.rules, authored)) { singleRules.push(authored); continue }
    for (const token of expandShortcuts(authored)) {
      const parts = splitVariants(token)
      const utility = parts.pop()!
      if (isFocusRing(parts, utility)) continue
      // A pointer host keeps `hover:`/`active:` (alone) as layers of their own, and animates over `transition`/`duration-*`.
      if (options.pointer && parts.length === 0 && transitionMilliseconds(utility) !== undefined) {
        if (utility.startsWith('duration-')) duration = transitionMilliseconds(utility)
        else transition = transitionMilliseconds(utility)
        continue
      }
      // `dark:` may ride along (`dark:hover:bg-black/40`); the layer keeps it, as the disabled and state layers do.
      const pointerVariants = parts.filter(variant => variant !== 'dark')
      const pointerState = options.pointer && pointerVariants.length === 1 && parts.length - pointerVariants.length <= 1 && (pointerVariants[0] === 'hover' || pointerVariants[0] === 'active') ? pointerVariants[0] as 'hover' | 'active' : undefined
      if (pointerState && !WEB_ONLY_UTILITY.test(utility)) {
        const layer = group(`pointer:${pointerState}`, { pointerState })
        const kept = parts.includes('dark') ? `dark:${utility}` : utility
        layer.classes.push(kept)
        if (!layer.authored.has(kept)) layer.authored.set(kept, authored === token ? token : `${authored} (${token})`)
        continue
      }
      if (isWebOnly(parts, utility)) continue
      let min: number | undefined
      let max: number | undefined
      let disabled = false
      let state: string | undefined
      const kept: string[] = []
      for (const variant of parts) {
        const width = nativeBreakpoint(variant)
        // `max-md:` is below md, as Tailwind's max-width variant reads.
        const below = variant.startsWith('max-') ? nativeBreakpoint(variant.slice(4)) : undefined
        if (width !== undefined && min === undefined) min = width
        else if (below !== undefined && max === undefined) max = below - 0.02
        else if (variant === 'disabled' && !disabled) disabled = true
        else if (NATIVE_STATE_VARIANTS.has(variant) && state === undefined) state = variant
        else kept.push(variant)
      }
      const stripped = [...kept, utility].join(':')
      const ranged = min !== undefined || max !== undefined
      const target = disabled ? group(`disabled`, { disabled: true }) : state ? group(`state:${state}`, { state }) : ranged ? group(`range:${min ?? 0}:${max ?? ''}`, { min: min ?? 0, max }) : groups.get('base')!
      // A width layer under `disabled:` or a state is rare enough to stay
      // diagnostic, as is a state under `disabled:`.
      if ((disabled || state) && (ranged || (disabled && state))) {
        groups.get('base')!.authored.set(token, authored)
        groups.get('base')!.classes.push(token)
        continue
      }
      target.classes.push(stripped)
      if (!target.authored.has(stripped)) target.authored.set(stripped, authored === token ? token : `${authored} (${token})`)
    }
  }
  const ruleNames = [...singleRules, ...compoundRules]
  const authoredNames = (layer: { authored: Map<string, string> }, names: string[]) => names.map(name => layer.authored.get(name) ?? name)
  const result = compileLayer(base.classes.join(' '), variables, options)
  const ruleResponsive = new Map<string, { min: number, max?: number, style: STXStyle, dark?: STXStyle }>()
  if (ruleNames.length) {
    const parse = (css: string | undefined): STXStyle => css ? parseNativeStyle(css, () => {}, { inheritedVariables: variables }) : {}
    let light: STXStyle = {}
    let dark: STXStyle = {}
    for (const name of ruleNames) {
      const rule = options.rules![name]!
      light = { ...light, ...parse(rule.light) }
      dark = { ...dark, ...parse(rule.dark) }
      for (const layer of rule.responsive ?? []) {
        const key = `${layer.min}:${layer.max ?? ''}`
        const entry = ruleResponsive.get(key) ?? { min: layer.min, ...(layer.max === undefined ? {} : { max: layer.max }), style: {} }
        entry.style = { ...entry.style, ...parse(layer.light) }
        if (layer.dark) entry.dark = { ...entry.dark, ...parse(layer.dark) }
        ruleResponsive.set(key, entry)
      }
    }
    result.style = { ...light, ...result.style }
    if (Object.keys(dark).length) result.dark = { ...dark, ...result.dark }
  }
  result.unknown = authoredNames(base, result.unknown)
  const responsive: NonNullable<ClassStyles['responsive']> = []
  for (const layer of groups.values()) {
    if (layer === base) continue
    const compiled = compileLayer(layer.classes.join(' '), variables, { appearance: options.appearance })
    result.unknown = [...new Set([...result.unknown, ...authoredNames(layer, compiled.unknown)])]
    if (compiled.impliedLeading) (result.impliedLeading ??= []).push(...compiled.impliedLeading)
    const entry = { style: compiled.style, ...(compiled.dark ? { dark: compiled.dark } : {}) }
    if (layer.pointerState) (result.pointer ??= {})[layer.pointerState] = entry
    else if (layer.disabled) result.disabled = entry
    else if (layer.state) (result.states ??= {})[layer.state] = entry
    else responsive.push({ min: layer.min ?? 0, ...(layer.max === undefined ? {} : { max: layer.max }), ...entry })
  }
  // A rule's width layer sits under the utilities' layer of the same width.
  for (const layer of ruleResponsive.values()) {
    const existing = responsive.find(entry => entry.min === layer.min && entry.max === layer.max)
    if (existing) {
      existing.style = { ...layer.style, ...existing.style }
      if (layer.dark || existing.dark) existing.dark = { ...layer.dark, ...existing.dark }
    }
    else responsive.push(layer)
  }
  if (responsive.length) result.responsive = responsive.sort((a, b) => a.min - b.min || (a.max ?? Infinity) - (b.max ?? Infinity))
  // `duration-*` alone sets the time a `transition` would use; `transition` alone uses 150ms.
  if (transition !== undefined && transition > 0) result.style = { ...result.style, transitionDuration: duration ?? transition } as STXStyle
  return result
}

/** One layer's classes, with `dark:` and focus variants kept apart. */
function compileLayer(classes: string, variables?: NativeStyleVariables, options: { focus?: boolean, focusWithin?: boolean, appearance?: 'light' | 'dark' } = {}): ClassStyles {
  const plain: string[] = []
  const dark: string[] = []
  const semanticDark: string[] = []
  const unsupported: string[] = []
  const focusLayers = {
    focus: { classes: [] as string[], originals: new Map<string, string[]>() },
    focusWithin: { classes: [] as string[], originals: new Map<string, string[]>() },
  }
  const platformLayers: Partial<Record<'ios' | 'android' | 'macos' | 'tvos' | 'native', { classes: string[], originals: Map<string, string[]> }>> = {}
  const originals = new Map<string, Set<string>>()
  function roleClasses(name: string, scheme: 'light' | 'dark', needDarkPair: boolean): { primary: string[], darkDiff?: string[] } | undefined {
    // The app's theme colours (`bg-hq-action`), as the arbitrary value the
    // parsers read. A `var(--x, fallback)` reads the screen's variable first.
    const themed = THEMED_COLOR_RE.exec(name)
    const themeValue = themed && nativeThemeColor(themed[2])
    if (themed && themeValue) {
      const variable = VAR_FALLBACK_RE.exec(themeValue)
      const value = variable ? variables?.get(variable[1]) ?? variable[2] : themeValue
      if (value && COLOR_VALUE_RE.test(value)) return { primary: [`${themed[1]}-[${value.replace(WHITESPACE_SPLIT_RE, '')}]${themed[3] || ''}`] }
    }
    const match = SEMANTIC_ROLE_RE.exec(name)
    const role = match && Object.hasOwn(SEMANTIC_TOKENS, match[2]) ? SEMANTIC_TOKENS[match[2]] : undefined
    if (role) {
      const override = variables?.get(tokenVariable(match![2]))
      const primary = [`${match![1]}-${override === undefined ? role[scheme] : `[${override}]`}${match![3] || ''}`]
      if (needDarkPair && override === undefined && role.dark !== role[scheme]) {
        return { primary, darkDiff: [`${match![1]}-${role.dark}${match![3] || ''}`] }
      }
      return { primary }
    }
    if (name.startsWith('rounded-')) {
      const shape = ROUNDED_SHAPE_RE.exec(name)
      if (shape && Object.hasOwn(SHAPE_TOKENS, shape[2])) {
        const radius = nativeShapeRadius(shape[2], variables)
        return radius === undefined ? undefined : { primary: [`rounded-${shape[1] ? `${shape[1]}-` : ''}[${radius}px]`] }
      }
    }
    if (name.startsWith('text-')) {
      const type = name.slice(5)
      if (Object.hasOwn(DENSITY_FONT_SIZES, type)) {
        const density = nativeDensityType(type, variables)
        return density && { primary: [`text-[${density.fontSize}px]`, `leading-[${density.lineHeight}px]`] }
      }
    }
    for (let i = 0; i < DENSITY_SPACING_KEYS.length; i++) {
      const token = DENSITY_SPACING_KEYS[i]!
      if (!name.endsWith(`-${token}`)) continue
      const length = nativeDensitySpacing(token, variables)
      return length === undefined ? undefined : { primary: [`${name.slice(0, -token.length)}[${length}px]`] }
    }
    return { primary: [name] }
  }
  function remember(translated: string, original: string): string {
    let set = originals.get(translated)
    if (!set) {
      set = new Set()
      originals.set(translated, set)
    }
    set.add(original)
    return translated
  }
  const dividers: string[] = []
  const dividerOriginals = new Map<string, string>()
  const primaryScheme = options.appearance ?? 'light'
  const needSemanticDark = options.appearance === undefined
  for (const name of classes.split(WHITESPACE_SPLIT_RE)) {
    if (!name) continue
    const darkDivide = name.startsWith('dark:') ? name.slice(5) : name
    const border = divideAsBorder(darkDivide)
    if (border !== null) {
      const translated = border && `${name === darkDivide ? '' : 'dark:'}${border}`
      if (translated) {
        dividers.push(translated)
        dividerOriginals.set(translated, name)
      }
      continue
    }
    if (name.includes(':')) {
      const focused = FOCUSED_VARIANT_RE.exec(name)
      const focusKey = focused?.[2] === 'focus' ? 'focus' : 'focusWithin'
      if (focused && options[focusKey] && !(focused[1] && focused[3])) {
        const translated = `${focused[1] || focused[3] ? 'dark:' : ''}${focused[4]}`
        const layer = focusLayers[focusKey]
        layer.classes.push(translated)
        const existing = layer.originals.get(translated)
        if (existing) existing.push(name)
        else layer.originals.set(translated, [name])
        continue
      }
      const plat = PLATFORM_VARIANT_RE.exec(name)
      if (plat && !(plat[1] && plat[3])) {
        const platKey = plat[2] as 'ios' | 'android' | 'macos' | 'tvos' | 'native'
        const translated = `${plat[1] || plat[3] ? 'dark:' : ''}${plat[4]}`
        const layer = (platformLayers[platKey] ??= { classes: [], originals: new Map<string, string[]>() })
        layer.classes.push(translated)
        const existing = layer.originals.get(translated)
        if (existing) existing.push(name)
        else layer.originals.set(translated, [name])
        continue
      }
      if (name.startsWith('dark:')) {
        const translated = roleClasses(name.slice(5), 'dark', false)
        if (!translated) unsupported.push(name)
        else {
          for (const value of translated.primary) dark.push(remember(value, name))
        }
        continue
      }
      if (!name.startsWith('[')) {
        unsupported.push(name)
        continue
      }
    }
    const resolved = roleClasses(name, primaryScheme, needSemanticDark)
    if (!resolved) { unsupported.push(name); continue }
    for (const value of resolved.primary) plain.push(remember(value, name))
    if (resolved.darkDiff) {
      for (const value of resolved.darkDiff) semanticDark.push(remember(value, name))
    }
  }
  const unknown: string[] = []
  // A semantic token changes its default value with the appearance, but
  // does not acquire the extra selector specificity of an authored dark:
  // utility. Keep the two apart when resolving the runtime cascade.
  const style = compileHeadwindToStyle(plain, unknown)
  const result: ClassStyles = { style, unknown }
  if (impliedLeading && style.lineHeight === impliedLeading[1]) result.impliedLeading = [impliedLeading]
  const darkClasses = [...(options.appearance === undefined ? semanticDark : []), ...dark]
  if (darkClasses.length) {
    result.dark = compileHeadwindToStyle(darkClasses, unknown)
    if (impliedLeading && result.dark.lineHeight === impliedLeading[1]) (result.impliedLeading ??= []).push(impliedLeading)
  }
  // A dark x translation replaces x, not the entire light transform array.
  if (style.transform && result.dark?.transform) {
    const overridden = new Set(result.dark.transform.flatMap(step => Object.keys(step)))
    result.dark.transform = [...style.transform.filter(step => !Object.keys(step).some(key => overridden.has(key))), ...result.dark.transform]
  }
  for (const name of plain) {
    if (name === 'truncate' || name === 'whitespace-nowrap') result.numberOfLines = 1
    else if (name === 'line-clamp-none') result.numberOfLines = 0
    else if (name.startsWith('object-')) {
      const fit = OBJECT_FIT_RE.exec(name)
      if (fit) {
        const mode = fit[1]
        result.resizeMode = mode === 'fill' ? 'stretch' : mode === 'none' ? 'center' : mode === 'scale-down' ? 'contain' : mode
      }
    }
    else if (name.startsWith('line-clamp-')) {
      const clamp = LINE_CLAMP_RE.exec(name)
      if (clamp) result.numberOfLines = Number(clamp[1])
    }
    else if (!result.icon && name.startsWith('i-') && ICONIFY_FULL_RE.test(name)) {
      result.icon = name
    }
  }
  const authoredUnknown = unknown.flatMap(name => [...originals.get(name) ?? [name]])
  result.unknown = [...new Set([...authoredUnknown.filter(name => !LINE_CLAMP_OR_NONE_RE.test(name)), ...unsupported])]
  if (dividers.length) {
    const divided = compileLayer(dividers.join(' '), variables, { appearance: options.appearance })
    result.divide = { style: divided.style, ...(divided.dark ? { dark: divided.dark } : {}) }
    result.unknown = [...new Set([...result.unknown, ...divided.unknown.map(name => dividerOriginals.get(name) ?? name)])]
  }
  for (const key of ['focus', 'focusWithin'] as const) {
    const layer = focusLayers[key]
    if (!layer.classes.length) continue
    const focused = compileLayer(layer.classes.join(' '), variables, { appearance: options.appearance })
    result[key] = { style: focused.style, dark: focused.dark }
    result.unknown = [...new Set([...result.unknown, ...focused.unknown.flatMap(name => layer.originals.get(name) ?? [name])])]
    // These classes set node props, not style fields; a focus style layer
    // cannot implement them. Keep them visible rather than accepting a no-op.
    for (const name of layer.classes) {
      if (FOCUS_UNSUPPORTED_PROP_RE.test(name))
        result.unknown.push(...layer.originals.get(name)!)
    }
  }
  for (const [platKey, layer] of Object.entries(platformLayers) as Array<['ios' | 'android' | 'macos' | 'tvos' | 'native', { classes: string[], originals: Map<string, string[]> }]>) {
    if (!layer || !layer.classes.length) continue
    const compiled = compileLayer(layer.classes.join(' '), variables, { appearance: options.appearance, focus: options.focus, focusWithin: options.focusWithin })
    result.platforms ??= {}
    result.platforms[platKey] = { style: compiled.style, ...(compiled.dark ? { dark: compiled.dark } : {}) }
    result.unknown = [...new Set([...result.unknown, ...compiled.unknown.flatMap(name => layer.originals.get(name) ?? [name])])]
  }
  return result
}

/**
 * The colours a native host can draw.
 *
 * Both hosts parse `#rgb[a]`, `#rrggbb[aa]`, `rgb()`/`rgba()` and
 * `transparent`, and nothing else. Anything else is not rejected: iOS hands it
 * to a hex parser that reads from the first character, so `oklch(...)`,
 * `color(display-p3 ...)` or `var(...)` draws a near-black blue, and Android
 * throws inside a handler that swallows it and leaves the host's default. So a
 * colour in any other form never leaves this compiler: the class that produced
 * it is reported unknown instead. sRGB is the contract even for a host that
 * draws Display P3: the P3 value travels beside the hex (`LeafEntry.p3`) and
 * is swapped in only on the way to a host that reports `displayP3Colors`.
 */
// `rgb()` must be numbers, comma- or space-separated with an optional alpha:
// an arbitrary value's underscores are not spaces here, and `rgb(1_2_3)` is
// not a colour any parser reads.
const CHANNEL = String.raw`-?(?:\d+\.?\d*|\.\d+)%?`
const NATIVE_COLOR = new RegExp(String.raw`^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\(\s*${CHANNEL}(?:\s*,\s*|\s+)${CHANNEL}(?:\s*,\s*|\s+)${CHANNEL}(?:\s*[,/]\s*${CHANNEL})?\s*\)|transparent)$`, 'i')

export const COLOR_KEYS = ['color', 'backgroundColor', 'borderColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'textDecorationColor', 'shadowColor', 'tintColor', 'fill', 'stroke', 'gradientFrom', 'gradientVia', 'gradientTo'] as const

/** Whether a native host draws `value` as written. */
export function isNativeColor(value: unknown): boolean {
  return typeof value === 'string' && NATIVE_COLOR.test(value.trim())
}

/**
 * SVG paint also takes `none` and `currentColor`: the native SVG renderer reads
 * them itself (an icon's `fill="none" stroke="currentColor"` is the common
 * case), so they never reach the colour parser. Nowhere else are they colours.
 */
const PAINT_KEYWORD = /^(?:none|currentcolor)$/i
const PAINT_KEYS: ReadonlySet<string> = new Set(['fill', 'stroke'])

function isNativePaint(key: string, value: unknown): boolean {
  return isNativeColor(value) || (PAINT_KEYS.has(key) && typeof value === 'string' && PAINT_KEYWORD.test(value.trim()))
}

/**
 * Undo any colour the last class set that no host can draw, updating `prevColors`
 * in-place for valid changes and returning whether all color updates were valid.
 */
function keepNativeColorsInPlace(style: STXStyle, prevColors: unknown[]): boolean {
  let kept = true
  const record = style as Record<string, unknown>
  for (let i = 0; i < COLOR_KEYS.length; i++) {
    const key = COLOR_KEYS[i]
    const value = record[key]
    if (value === prevColors[i]) continue
    if (value === undefined || isNativePaint(key, value)) {
      prevColors[i] = value
      continue
    }
    kept = false
    if (prevColors[i] === undefined) delete record[key]
    else record[key] = prevColors[i]
  }
  return kept
}

/** The line-height the last compiled list took from a `text-*` size, and that size. */
let impliedLeading: [number, number] | undefined

/**
 * Whether a line-height a `text-*` size brought still belongs on a node.
 *
 * On the web `text-sm` sets a 20px line box and a later `text-[17px]` leaves
 * it there, which a page absorbs. A native label is laid out to that box: a
 * 17pt line in the 20pt box of the size it replaced is cramped, and a field or
 * a button draws one line centred in its own height, where a fixed line box
 * shifts the text and stops the control growing with the reader's text size.
 * So the implied line-height holds only for the size that brought it, and
 * never for a single-line control. A `leading-*` the author wrote always holds.
 */
export function impliedLeadingApplies(implied: ReadonlyArray<readonly [number, number]> | undefined, style: { fontSize?: unknown, lineHeight?: unknown }, singleLineControl: boolean): boolean {
  if (!implied || typeof style.lineHeight !== 'number') return true
  const pairs = implied.filter(pair => pair[1] === style.lineHeight)
  if (!pairs.length) return true
  return !singleLineControl && pairs.some(pair => pair[0] === style.fontSize)
}

export function compileHeadwindToStyle(classes: string | string[], unknown?: string[]): STXStyle {
  const style: STXStyle = {}
  impliedLeading = undefined
  const classNames = Array.isArray(classes) ? classes : classes.split(WHITESPACE_SPLIT_RE).filter(Boolean)
  // Unitless leading and em tracking use the final font size, including a
  // size utility later in the list. Absolute leading retains its own units.
  const typography: STXStyle = {}
  for (const className of classNames) {
    if (!className.startsWith('text-')) continue
    // The leaf reads the app's own theme, so its size wins where it has one.
    const sized = currentLeaf?.(className, 16)?.fontSize
    if (typeof sized === 'number') typography.fontSize = sized
    else parseTextColor(className, typography)
  }
  const fontSize = typeof typography.fontSize === 'number' ? typography.fontSize : 16

  // One class at a time, so a colour no native host can draw is traced back
  // to the class that produced it and reported, never passed through.
  const applyClass = (className: string): void => {
      // An Iconify class names the glyph of an <Icon>, not a style.
      if (className.startsWith('i-') && ICONIFY_PREFIX_RE.test(className)) return

      // ts-css, where the leaf can map every declaration (stacksjs/ts-css#38).
      const resolved = currentLeaf?.(className, fontSize)
      if (resolved !== undefined) {
        // A size that brings no line box of its own ends the one an earlier
        // size brought; a size that brings one, or a `leading-*`, sets it.
        if (typeof resolved.fontSize === 'number') {
          if (resolved.lineHeight === undefined && impliedLeading) delete style.lineHeight
          impliedLeading = typeof resolved.lineHeight === 'number' ? [resolved.fontSize, resolved.lineHeight] : undefined
        }
        else if (resolved.lineHeight !== undefined) impliedLeading = undefined
        Object.assign(style, resolved)
        return
      }

      // Try exact match parsers first (guard against Object.prototype keys)
      const exactParser = Object.hasOwn(classParsers, className) ? classParsers[className] : undefined
      if (exactParser) {
        exactParser('', style)
        return
      }

      // Try pattern-based parsers
      if (parseShadow(className, style)) return
      if (parseGradient(className, style)) return
      if (parseBackgroundColor(className, style)) return
      if (parseVectorPaint(className, style)) return
      if (parseTextColor(className, style)) return
      if (parsePadding(className, style)) return
      if (parseMargin(className, style)) return
      if (parseWidth(className, style)) return
      if (parseHeight(className, style)) return
      if (parseFlexBasis(className, style)) return
      if (parseBorderRadius(className, style)) return
      if (parseBorderWidth(className, style)) return
      if (parseBorderColor(className, style)) return
      if (parseOpacity(className, style)) return
      if (parseGap(className, style)) return
      const leadingBefore = style.lineHeight
      if (parseTypography(className, style, fontSize)) {
        if (style.lineHeight !== leadingBefore) impliedLeading = undefined
        return
      }
      if (parseSize(className, style)) return
      if (parseMinMax(className, style)) return
      if (parseGridUtilities(className, style)) return
      if (parseBackdropAndMaterial(className, style)) return
      if (parseNativeAnimation(className, style)) return
      // `aspect-[16/9]`, `aspect-[4/3]`, `aspect-[1.5]`: the ratio, as `aspect-square` is one.
      if (className.startsWith('aspect-[')) {
        const ratio = ASPECT_RATIO_RE.exec(className)
        if (ratio) {
          const width = Number(ratio[1])
          const height = ratio[2] === undefined ? 1 : Number(ratio[2])
          if (width > 0 && height > 0) { style.aspectRatio = width / height; return }
        }
      }
      if (className.startsWith('z-')) {
        if (className === 'z-auto') return
        const layer = Z_ARB_RE.exec(className) ?? Z_NUM_RE.exec(className)
        if (layer) { style.zIndex = Number(layer[1]); return }
      }
      if (parseOffset(className, style)) return
      if (className.startsWith('order-')) {
        const order = ORDER_ARB_RE.exec(className) ?? ORDER_NUM_RE.exec(className)
        if (order) {
          style.order = Number(order[1])
          return
        }
      }
      if (parsePosition(className, style)) return
      if (parseTranslation(className, style)) return
      if (parseSpace(className, style)) return

      unknown?.push(className)
      // Unknown class - log warning in development. `process` is absent in the
      // JavaScriptCore bundle, which runs this same function for `:class`.
      if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'development') {
        console.warn(`[STX Native] Unknown Headwind class: ${className}`)
      }
  }

  const prevColors = new Array<unknown>(COLOR_KEYS.length)
  for (let i = 0; i < classNames.length; i++) {
    const className = classNames[i]!
    applyClass(className)
    if (!keepNativeColorsInPlace(style, prevColors) && !unknown?.includes(className))
      unknown?.push(className)
  }

  return style
}

// ============================================================================
// Exports
// ============================================================================

export { colors, spacing, fontSizes, borderRadius }
