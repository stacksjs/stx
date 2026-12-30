import type { STXBoxShadow } from './compiler/ir'
import type { DesktopSidebarBadge } from './desktop-shell'
import type {
  DesktopDarkPaletteId,
  DesktopLightPaletteId,
  DesktopPaletteId,
  DesktopScheme,
  RexDesktopPalette,
} from './palettes'
import { DESKTOP_PALETTES } from './palettes'

export type {
  DesktopDarkPaletteId,
  DesktopLightPaletteId,
  DesktopPaletteId,
  DesktopScheme,
  RexDesktopPalette,
}
export { DESKTOP_PALETTES }
export * from './desktop-shell'
export * from './launch-splash'

/** Opaque Display P3 or six-digit hex colors for surfaces and text. */
export interface DesktopPalette {
  terminalBackground: string
  surfaceRaised: string
  content: string
  contentSecondary: string
  controlHover: string
  controlPressed: string
  sidebarBackground?: string
  paneBackground?: string
}

export interface DesktopTheme {
  canvas: { backgroundColor: string }
  pane: { backgroundColor: string, boxShadow: STXBoxShadow[] }
  popover: { backgroundColor: string, borderColor: string, boxShadow: STXBoxShadow[] }
  selection: { backgroundColor: string, borderColor: string, borderWidth: number, boxShadow: STXBoxShadow[] }
  plain: {
    hoverStyle: { backgroundColor: string }
    pressStyle: { backgroundColor: string }
    backgroundColor: string
    borderColor: string
    boxShadow: STXBoxShadow[]
  }
  text: { color: string }
  secondary: { color: string }
  sidebarText: { color: string }
  caption: { color: string }
}

/** Full Rex-aligned desktop surface theme combining chrome, controls and semantic roles. */
export interface DesktopSurfaceTheme extends RexDesktopPalette, DesktopTheme {
  sidebarIcon: { backgroundColor: string }
  card: { backgroundColor: string, borderColor: string, boxShadow: STXBoxShadow[] }
  field: { backgroundColor: string, borderColor: string, color: string }
  button: { backgroundColor: string, borderColor: string, boxShadow: STXBoxShadow[] }
  primary: { backgroundColor: string, borderColor: string }
  onPrimary: { color: string }
  line: { borderColor: string }
  track: { backgroundColor: string }
  link: { color: string }
  selected: { backgroundColor: string, borderColor: string }
  dangerTint: { backgroundColor: string, borderColor: string }
  successTint: { backgroundColor: string, borderColor: string }
  tint: { backgroundColor: string }
  warningTint: { backgroundColor: string, borderColor: string }
  infoTint: { backgroundColor: string, borderColor: string }
  hairline: string
  dotMuted: { backgroundColor: string }
  dotSuccess: { backgroundColor: string }
  dotWarning: { backgroundColor: string }
  dotDanger: { backgroundColor: string }
  dotInfo: { backgroundColor: string }
  good: { color: string }
  alert: { color: string }
  caution: { color: string }
  infoText: { color: string }
  ring: { backgroundColor: string, borderColor: string }
  ringGood: { backgroundColor: string, borderColor: string }
}

export interface DesktopPaletteDefaults {
  light: DesktopLightPaletteId | string
  dark: DesktopDarkPaletteId | string
}

export interface DesktopThemeOption {
  label: string
  value: string
}

export type DesktopSidebarIconMode = 'theme' | 'rex-green' | 'monochrome'
export type DesktopAppearanceMode = 'system' | 'light' | 'dark'
export type DesktopShortcutHintMode = 'command' | 'always' | 'never'
export type DesktopSidebarPosition = 'left' | 'right'

export interface DesktopThemeSwatch {
  id: string
  name: string
  appearance: DesktopScheme
  isDefault: boolean
  backgroundHex: string
  foregroundHex: string
  cursorHex: string
  selectionHex: string
  selectionTextHex: string
  accentSolid: string
  accentRing: string
  ansi: readonly string[]
}

export interface DesktopTerminalPalette {
  background: string
  foreground: string
  cursor: string
  selectionBackground: string
  selectionForeground: string
  ansi: readonly string[]
}

function shiftHexBrightness(hex: string, delta: number): string {
  const clean = hex.replace(/^#/, '')
  if (clean.length !== 6) return hex
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  const r = clamp(Number.parseInt(clean.slice(0, 2), 16) + delta)
  const g = clamp(Number.parseInt(clean.slice(2, 4), 16) + delta)
  const b = clamp(Number.parseInt(clean.slice(4, 6), 16) + delta)
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
}

const terminalPaletteCache = new Map<string, DesktopTerminalPalette>()

/** Resolve a terminal's background, foreground, cursor, selection, and 16 ANSI colors from any of the 41 Rex palettes. */
export function terminalPaletteFor(
  scheme: DesktopScheme,
  id: string | null | undefined,
): DesktopTerminalPalette {
  const target = (id || '').trim()
  const key = `${scheme}|${target}`
  const cached = terminalPaletteCache.get(key)
  if (cached)
    return cached
  const match = (target ? PALETTE_BY_ID.get(target) : undefined)
    ?? FIRST_PALETTE_BY_SCHEME[scheme]
    ?? DESKTOP_PALETTES[0]!
  const base = match.ansi.slice(0, 8)
  const delta = match.appearance === 'dark' ? 28 : -24
  const ansi: string[] = match.ansi.length >= 16
    ? match.ansi.slice(0, 16)
    : [...base, ...base.map(hex => shiftHexBrightness(hex, delta))]
  const resolved: DesktopTerminalPalette = {
    background: match.backgroundHex,
    foreground: match.foregroundHex,
    cursor: match.cursorHex,
    selectionBackground: match.selectionBackgroundHex,
    selectionForeground: match.selectionForegroundHex,
    ansi,
  }
  terminalPaletteCache.set(key, resolved)
  return resolved
}

export interface DesktopSidebarIconOption {
  label: string
  value: DesktopSidebarIconMode
}

export const SIDEBAR_ICON_MODE_OPTIONS: ReadonlyArray<DesktopSidebarIconOption> = [
  { label: 'Match Active Theme', value: 'theme' },
  { label: 'Classic Rex Green', value: 'rex-green' },
  { label: 'Monochrome', value: 'monochrome' },
]

export const APPEARANCE_MODE_OPTIONS: ReadonlyArray<{ label: string, value: DesktopAppearanceMode }> = [
  { label: 'System', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
]

export const SHORTCUT_HINT_MODE_OPTIONS: ReadonlyArray<{ label: string, value: DesktopShortcutHintMode }> = [
  { label: 'When holding ⌘', value: 'command' },
  { label: 'Always', value: 'always' },
  { label: 'Never', value: 'never' },
]

export const SIDEBAR_POSITION_OPTIONS: ReadonlyArray<{ label: string, value: DesktopSidebarPosition }> = [
  { label: 'Left', value: 'left' },
  { label: 'Right', value: 'right' },
]

export const DESKTOP_INTERFACE_OPTIONS = {
  appearanceModes: APPEARANCE_MODE_OPTIONS,
  sidebarIconModes: SIDEBAR_ICON_MODE_OPTIONS,
  shortcutHintModes: SHORTCUT_HINT_MODE_OPTIONS,
  sidebarPositions: SIDEBAR_POSITION_OPTIONS,
} as const

/** Top, middle and bottom of a sidebar badge's lit face, and the edge around it. */
export interface DesktopBadgeTones {
  top: string
  middle: string
  bottom: string
  edge: string
}

export interface DesktopBrandColors {
  accent: string
  /** The accent under text: buttons. Keep `accentOnSolid` readable on it. */
  accentSolid: string
  accentOnSolid: string
  /** The accent as a tint behind content. */
  accentContainer: string
  /** The rim of a selected tinted surface. */
  accentBorder: string
  sidebarBackground?: string
  paneBackground?: string
}

/**
 * An app's own colors, drawn on its two default themes only. A person who picks
 * another theme gets that theme, with graphite badges.
 */
export interface DesktopBrand {
  badge: Readonly<Record<DesktopScheme, DesktopBadgeTones>>
  colors?: Readonly<Partial<Record<DesktopScheme, DesktopBrandColors>>>
}

/** Every appearance choice a window follows, read or received as one value. */
export interface DesktopLook {
  appearanceMode: DesktopAppearanceMode
  light: string
  dark: string
  iconMode: DesktopSidebarIconMode
  shortcutHintMode: DesktopShortcutHintMode
  compactSidebar: boolean
  tintWindow: boolean
}

export interface DesktopSidebarBadgeOptions {
  mode?: DesktopSidebarIconMode
  viewBox?: string
  strokeWidth?: number
}

/**
 * The native host's app-wide appearance, such as Craft's `craft.desktop.appearance`,
 * iOS's `craft.app.setAppearance`, or web's `craft.window.setAppearance`.
 * Pinning it makes native chrome (AppKit / UIKit tab bar, status bar, keyboard, sheets)
 * and every `dark:` class follow the app.
 */
export interface DesktopHostAppearance {
  set: (mode: DesktopAppearanceMode) => unknown
}

export interface DesktopAppearanceOptions {
  /** Storage key prefix, e.g. `'bughq'` -> `'bughq.desktop.theme.light'`. */
  storagePrefix: string
  /**
   * Where a chosen System, Light or Dark mode is pinned natively. Default: Craft's
   * `craft.desktop.appearance`, `craft.app.setAppearance`, or `craft.window.setAppearance`
   * when present on the host. Pass `null` to leave the host alone.
   */
  hostAppearance?: DesktopHostAppearance | null
  /** Distinct light and dark default Rex palette IDs for this product. */
  defaults: DesktopPaletteDefaults
  /** Broadcast message type sent when a window changes theme. Default: `${storagePrefix}:theme`. */
  messageType?: string
  /** Default sidebar icon color mode. Default: `'theme'` (distinct per theme, shared when themes match). */
  defaultIconMode?: DesktopSidebarIconMode
  /** The app's own colors, on its default themes. */
  brand?: DesktopBrand
  /** `raised` outlines cards and controls; `wash` draws them as flat washes of ink. Default: `'raised'`. */
  surfaces?: 'raised' | 'wash'
  /** Storage reader (Craft storage or localStorage). */
  readStorage?: (key: string) => string | null
  /** Storage writer (Craft storage or localStorage). */
  writeStorage?: (key: string, value: string) => void
  /** Cross-window notifier (e.g. desktop-sync `notifyOtherWindows`). */
  notifyOtherWindows?: (message: {
    type: string
    scheme: DesktopScheme
    id: string
    iconMode?: DesktopSidebarIconMode
    appearanceMode?: DesktopAppearanceMode
    extendedPalette?: boolean
    shortcutHintMode?: DesktopShortcutHintMode
    tintWindow?: boolean
    compactSidebar?: boolean
    sidebarPosition?: DesktopSidebarPosition
  }) => void
}

export interface DesktopAppearance {
  readonly defaults: Readonly<DesktopPaletteDefaults>
  readonly messageType: string
  readonly sidebarIconModeOptions: ReadonlyArray<DesktopSidebarIconOption>
  readonly interfaceOptions: typeof DESKTOP_INTERFACE_OPTIONS
  storageKey: (scheme: DesktopScheme) => string
  paletteFor: (scheme: DesktopScheme, id: string | null | undefined) => RexDesktopPalette
  themeOptions: (scheme: DesktopScheme) => DesktopThemeOption[]
  themeSwatches: (scheme: DesktopScheme) => DesktopThemeSwatch[]
  selectedTheme: (scheme: DesktopScheme) => string
  selectTheme: (scheme: DesktopScheme, value: string) => string
  selectedSidebarIconMode: () => DesktopSidebarIconMode
  selectSidebarIconMode: (mode: DesktopSidebarIconMode | string) => DesktopSidebarIconMode
  selectedAppearanceMode: () => DesktopAppearanceMode
  selectAppearanceMode: (mode: DesktopAppearanceMode | string) => DesktopAppearanceMode
  selectedExtendedPalette: () => boolean
  selectExtendedPalette: (enabled: boolean) => boolean
  selectedShortcutHintMode: () => DesktopShortcutHintMode
  selectShortcutHintMode: (mode: DesktopShortcutHintMode | string) => DesktopShortcutHintMode
  selectedTintWindow: () => boolean
  selectTintWindow: (enabled: boolean) => boolean
  selectedCompactSidebar: () => boolean
  selectCompactSidebar: (enabled: boolean) => boolean
  selectedSidebarPosition: () => DesktopSidebarPosition
  selectSidebarPosition: (pos: DesktopSidebarPosition | string) => DesktopSidebarPosition
  sidebarIconUri: (
    pathData: string,
    scheme: DesktopScheme,
    id: string | null | undefined,
    opts?: { mode?: DesktopSidebarIconMode, active?: boolean },
  ) => string
  desktopTheme: (scheme: DesktopScheme, id: string | null | undefined) => DesktopSurfaceTheme
  cssVariables: (scheme: DesktopScheme, id: string | null | undefined) => Record<string, string>
  /** Every saved choice, for a window's first draw. */
  look: () => DesktopLook
  /** The choices another window just changed, or null when the message is about something else. */
  lookFromMessage: (message: Record<string, unknown>) => Partial<DesktopLook> | null
  /** The small screen beside a sidebar label, in the brand's colors on a default theme. */
  sidebarBadge: (path: string, scheme: DesktopScheme, id: string | null | undefined, options?: DesktopSidebarBadgeOptions) => DesktopSidebarBadge
  /**
   * Pre-populate default themes, 41-palette theme options, visual swatch cards,
   * and CSS variables (e.g. during launch splash) so opening Settings feels instant.
   */
  warm: (schemes?: readonly DesktopScheme[]) => void
  /** Phone theme styles (`:style` objects) with WCAG-readable status colors (#2383). */
  mobileAppearance: (schemeOrDark: DesktopScheme | boolean, id?: string | null) => MobileAppearanceTheme
  /**
   * Subscribe to appearance changes (local `select*` calls and iOS
   * `craft.navigation.onAppear` storage re-reads). Returns an unsubscribe function.
   */
  onAppearanceChange: (listener: (look: DesktopLook) => void) => () => void
  /** Re-read saved appearance choices from storage and notify listeners if anything changed. */
  refreshLook: () => DesktopLook
}

export interface MobileStatusColors {
  success: string
  warning: string
  danger: string
  info: string
}

/**
 * Mobile / phone native surface theme built from any of the 41 Rex palettes,
 * ready to bind directly with `:style` on iOS and Android screens (#2383).
 */
export interface MobileAppearanceTheme {
  readonly id: string
  readonly name: string
  readonly scheme: DesktopScheme
  readonly dark: boolean
  readonly palette: RexDesktopPalette
  /** Contrast-checked status colors (>= 4.6:1 over canvas, card, subtle, and tinted pill surfaces). */
  readonly statusColors: MobileStatusColors
  canvas: { backgroundColor: string }
  card: { backgroundColor: string, borderColor: string }
  subtle: { backgroundColor: string }
  field: { backgroundColor: string, borderColor: string, color: string }
  chip: { backgroundColor: string, borderColor: string }
  chipSelected: { backgroundColor: string, borderColor: string }
  button: { backgroundColor: string, borderColor: string }
  primary: { backgroundColor: string, borderColor: string }
  onPrimary: { color: string }
  text: { color: string }
  secondary: { color: string }
  line: { borderColor: string }
  hairline: string
  link: { color: string }
  selected: { backgroundColor: string, borderColor: string }
  successTint: { backgroundColor: string, borderColor: string }
  warningTint: { backgroundColor: string, borderColor: string }
  dangerTint: { backgroundColor: string, borderColor: string }
  infoTint: { backgroundColor: string, borderColor: string }
  successText: { color: string }
  warningText: { color: string }
  dangerText: { color: string }
  infoText: { color: string }
  good: { color: string }
  caution: { color: string }
  alert: { color: string }
  dotMuted: { backgroundColor: string }
  dotSuccess: { backgroundColor: string }
  dotWarning: { backgroundColor: string }
  dotDanger: { backgroundColor: string }
  dotInfo: { backgroundColor: string }
}

export const DEFAULT_DESKTOP_PALETTES: Readonly<DesktopPaletteDefaults> = {
  light: 'merino-light',
  dark: 'abyssal-trench',
}

// Keep the source gamut when blending the pane and selection over AppKit's backdrop.
function blend(color: string, opacity: number): string {
  if (/^#[0-9a-f]{6}$/i.test(color))
    return color + Math.round(opacity * 255).toString(16).padStart(2, '0')
  return color.replace(/\)$/, ` / ${opacity})`)
}

interface ParsedColorChannels {
  r: number
  g: number
  b: number
  a: number
  space: 'p3' | 'srgb'
}

const DISPLAY_P3_RE = /^color\(display-p3\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/i
const HEX_COLOR_RE = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i

function parseColorChannels(color: string): ParsedColorChannels | null {
  const p3 = DISPLAY_P3_RE.exec(color.trim())
  if (p3) {
    return {
      r: Number.parseFloat(p3[1]!),
      g: Number.parseFloat(p3[2]!),
      b: Number.parseFloat(p3[3]!),
      a: p3[4] === undefined ? 1 : Math.max(0, Math.min(1, Number.parseFloat(p3[4]))),
      space: 'p3',
    }
  }
  const hex = HEX_COLOR_RE.exec(color.trim())
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16)
    const alpha = hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1
    return {
      r: ((n >> 16) & 255) / 255,
      g: ((n >> 8) & 255) / 255,
      b: (n & 255) / 255,
      a: alpha,
      space: 'srgb',
    }
  }
  return null
}

function formatColorChannels(r: number, g: number, b: number, space: 'p3' | 'srgb'): string {
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
  if (space === 'p3') {
    const fmt = (v: number) => Number(clamp01(v).toFixed(4)).toString()
    return `color(display-p3 ${fmt(r)} ${fmt(g)} ${fmt(b)})`
  }
  const byte = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')
  return `#${byte(r)}${byte(g)}${byte(b)}`
}

function compositeChannels(fg: ParsedColorChannels, bg: ParsedColorChannels): ParsedColorChannels {
  const a = fg.a
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
    space: bg.space,
  }
}

const statusColorCache = new Map<string, string>()

/**
 * Move a palette's semantic status color (`success`, `warning`, `danger`,
 * `info`) toward `ink` only as far as needed so it achieves at least
 * `minRatio` (default 4.6:1) contrast against every background surface and an
 * optional tinted pill `container` (#2383).
 */
export function ensureReadableStatusColor(
  color: string,
  ink: string,
  surfaces: readonly string[],
  container?: string,
  minRatio = 4.6,
): string {
  const cacheKey = `${color}|${ink}|${surfaces.join(',')}|${container ?? ''}|${minRatio}`
  const cached = statusColorCache.get(cacheKey)
  if (cached !== undefined)
    return cached

  const fg = parseColorChannels(color)
  const target = parseColorChannels(ink)
  if (!fg || !target || fg.space !== target.space)
    return color

  const baseSurfaces: ParsedColorChannels[] = []
  for (const surface of surfaces) {
    const parsed = parseColorChannels(surface)
    if (!parsed || parsed.space !== fg.space)
      continue
    if (parsed.a < 1 && baseSurfaces.length > 0)
      baseSurfaces.push(compositeChannels(parsed, baseSurfaces[0]!))
    else
      baseSurfaces.push({ ...parsed, a: 1 })
  }
  if (baseSurfaces.length === 0)
    return color

  const backgrounds: ParsedColorChannels[] = [...baseSurfaces]
  if (container) {
    const pill = parseColorChannels(container)
    if (pill && pill.space === fg.space) {
      if (pill.a < 1) {
        for (const base of baseSurfaces)
          backgrounds.push(compositeChannels(pill, base))
      }
      else {
        backgrounds.push({ ...pill, a: 1 })
      }
    }
  }

  const contrastAt = (t: number): number => {
    const r = fg.r + (target.r - fg.r) * t
    const g = fg.g + (target.g - fg.g) * t
    const b = fg.b + (target.b - fg.b) * t
    const mixed: ParsedColorChannels = { r, g, b, a: fg.a, space: fg.space }
    let lowest = Number.POSITIVE_INFINITY
    for (const bg of backgrounds) {
      const ratio = contrastOverSurface(mixed, bg, fg.a)
      if (ratio < lowest)
        lowest = ratio
    }
    return lowest
  }

  let resolved: string
  if (contrastAt(0) >= minRatio) {
    resolved = color
  }
  else if (contrastAt(1) < minRatio) {
    resolved = formatColorChannels(target.r, target.g, target.b, fg.space)
  }
  else {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2
      if (contrastAt(mid) >= minRatio)
        hi = mid
      else
        lo = mid
    }
    const r = fg.r + (target.r - fg.r) * hi
    const g = fg.g + (target.g - fg.g) * hi
    const b = fg.b + (target.b - fg.b) * hi
    resolved = formatColorChannels(r, g, b, fg.space)
  }

  if (statusColorCache.size >= 1024)
    statusColorCache.clear()
  statusColorCache.set(cacheKey, resolved)
  return resolved
}

function normalizeSchemeInput(schemeOrDark: DesktopScheme | boolean): DesktopScheme {
  if (typeof schemeOrDark === 'boolean')
    return schemeOrDark ? 'dark' : 'light'
  return schemeOrDark === 'dark' ? 'dark' : 'light'
}

function linearizeChannel(channel: number): number {
  const c = Math.max(0, Math.min(1, channel))
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function relativeLuminance(r: number, g: number, b: number, space: 'p3' | 'srgb'): number {
  const lr = linearizeChannel(r)
  const lg = linearizeChannel(g)
  const lb = linearizeChannel(b)
  return space === 'p3'
    ? 0.2289745640697488 * lr + 0.6917385218365064 * lg + 0.079286914093745 * lb
    : 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
}

function contrastOverSurface(fg: ParsedColorChannels, bg: ParsedColorChannels, alpha: number): number {
  const r = fg.r * alpha + bg.r * (1 - alpha)
  const g = fg.g * alpha + bg.g * (1 - alpha)
  const b = fg.b * alpha + bg.b * (1 - alpha)
  const l1 = relativeLuminance(r, g, b, fg.space)
  const l2 = relativeLuminance(bg.r, bg.g, bg.b, bg.space)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

const contrastAlphaCache = new Map<string, number>()

/**
 * Pick the lowest opacity at or above `floor` that keeps `foreground` at least
 * `minRatio` (default WCAG AA 4.5:1) against every surface it sits on (#2368).
 */
function minContrastAlpha(
  foreground: string,
  surfaces: readonly string[],
  floor: number,
  minRatio = 4.5,
): number {
  const key = `${foreground}|${surfaces.join(',')}|${floor}|${minRatio}`
  const cached = contrastAlphaCache.get(key)
  if (cached !== undefined)
    return cached

  const fg = parseColorChannels(foreground)
  if (!fg)
    return floor
  const parsedSurfaces: ParsedColorChannels[] = []
  for (const surface of surfaces) {
    const bg = parseColorChannels(surface)
    if (!bg || bg.space !== fg.space)
      return floor
    parsedSurfaces.push(bg)
  }
  const passes = (alpha: number) => parsedSurfaces.every(bg => contrastOverSurface(fg, bg, alpha) >= minRatio)
  let resolved: number
  if (passes(floor)) {
    resolved = floor
  }
  else if (!passes(1)) {
    resolved = 1
  }
  else {
    let lo = floor
    let hi = 1
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2
      if (passes(mid))
        hi = mid
      else
        lo = mid
    }
    resolved = Math.min(1, Math.ceil(hi * 100) / 100)
  }
  if (contrastAlphaCache.size >= 512)
    contrastAlphaCache.clear()
  contrastAlphaCache.set(key, resolved)
  return resolved
}

const PALETTE_BY_SCHEME_AND_ID = new Map<string, RexDesktopPalette>()
const PALETTE_BY_ID = new Map<string, RexDesktopPalette>()
const FIRST_PALETTE_BY_SCHEME: Record<DesktopScheme, RexDesktopPalette> = {
  light: DESKTOP_PALETTES.find(item => item.appearance === 'light')!,
  dark: DESKTOP_PALETTES.find(item => item.appearance === 'dark')!,
}
for (const item of DESKTOP_PALETTES) {
  PALETTE_BY_SCHEME_AND_ID.set(`${item.appearance}|${item.id}`, item)
  if (!PALETTE_BY_ID.has(item.id))
    PALETTE_BY_ID.set(item.id, item)
}

const THEME_OPTIONS_CACHE: Record<DesktopScheme, DesktopThemeOption[]> = {
  light: DESKTOP_PALETTES.filter(item => item.appearance === 'light').map(item => ({ label: item.name, value: item.id })),
  dark: DESKTOP_PALETTES.filter(item => item.appearance === 'dark').map(item => ({ label: item.name, value: item.id })),
}

const themeSwatchesCache = new Map<string, DesktopThemeSwatch[]>()

/** Look up a Rex palette for `scheme`, falling back cleanly to `defaults[scheme]`. */
export function paletteFor(
  scheme: DesktopScheme,
  id: string | null | undefined,
  defaults: DesktopPaletteDefaults = DEFAULT_DESKTOP_PALETTES,
): RexDesktopPalette {
  if (id) {
    const exact = PALETTE_BY_SCHEME_AND_ID.get(`${scheme}|${id}`)
    if (exact)
      return exact
  }
  return PALETTE_BY_SCHEME_AND_ID.get(`${scheme}|${defaults[scheme]}`)
    ?? PALETTE_BY_SCHEME_AND_ID.get(`${scheme}|${DEFAULT_DESKTOP_PALETTES[scheme]}`)
    ?? FIRST_PALETTE_BY_SCHEME[scheme]
}

/** List all Rex theme picker options for `light` (14) or `dark` (27). */
export function themeOptions(scheme: DesktopScheme): DesktopThemeOption[] {
  return THEME_OPTIONS_CACHE[scheme]
}

/** List all Rex visual swatch cards for `light` (14) or `dark` (27), placing the default first. */
export function themeSwatches(
  scheme: DesktopScheme,
  defaults: DesktopPaletteDefaults = DEFAULT_DESKTOP_PALETTES,
): DesktopThemeSwatch[] {
  const defaultId = defaults[scheme]
  const key = `${scheme}|${defaultId}`
  const cached = themeSwatchesCache.get(key)
  if (cached)
    return cached

  const built = DESKTOP_PALETTES
    .filter(item => item.appearance === scheme)
    .map(item => ({
      id: item.id,
      name: item.name,
      appearance: item.appearance,
      isDefault: item.id === defaultId,
      backgroundHex: item.backgroundHex,
      foregroundHex: item.foregroundHex,
      cursorHex: item.cursorHex,
      selectionHex: item.selectionBackgroundHex,
      selectionTextHex: item.selectionForegroundHex,
      accentSolid: item.accentSolid,
      accentRing: item.accentRing,
      ansi: item.ansi,
    }))
    .sort((a, b) => (a.isDefault === b.isDefault ? a.name.localeCompare(b.name) : a.isDefault ? -1 : 1))
  themeSwatchesCache.set(key, built)
  return built
}

/** Shared desktop chrome. Apps own their palette storage and navigation state. */
export function createDesktopTheme(scheme: DesktopScheme, p: DesktopPalette): DesktopTheme {
  const dark = scheme === 'dark'
  const black = (opacity: number) => blend('color(display-p3 0 0 0)', opacity)
  const white = (opacity: number) => blend('color(display-p3 1 1 1)', opacity)
  const sidebarBase = p.sidebarBackground ?? p.terminalBackground
  const paneBase = p.paneBackground ?? p.terminalBackground
  // Horizontal highlights extend farther into the pane than the side rim.
  const highlights = (blurRadius: number, opacity: number, depth = 0, side = 0) => [-1, 1].map(direction => ({
    inset: true,
    offsetX: side ? direction * side : 0,
    offsetY: direction * (blurRadius + depth),
    spreadDistance: blurRadius ? -blurRadius : 0,
    blurRadius,
    color: white(opacity),
  }))
  return {
    // Harmonized Rex sidebar canvas: keeps the window in one cohesive palette instead of cold white vs warm pane.
    canvas: { backgroundColor: blend(sidebarBase, dark ? 0.72 : 0.78) },
    pane: {
      backgroundColor: blend(paneBase, dark ? 0.88 : 0.96),
      boxShadow: [
        // Crisp outer hairline + delicate Rex-matched ambient elevation
        { offsetX: 0, offsetY: 0, spreadDistance: dark ? 0.75 : 0.5, color: black(dark ? 0.28 : 0.08), blendMode: dark ? 'plusDarker' : 'normal' },
        { offsetX: 0, offsetY: dark ? 4 : 1.5, blurRadius: dark ? 14 : 10, color: black(dark ? 0.34 : 0.06) },
        // Cool glass specular inner rim highlight matching Rex.app's floating rounded pane
        { inset: true, offsetX: 0, offsetY: 0, spreadDistance: dark ? 0.75 : 0.5, color: white(dark ? 0.12 : 0.86) },
        ...highlights(0, dark ? 0.1 : 0.8, 0.5, 0.5),
        ...highlights(dark ? 6 : 4, dark ? 0.16 : 0.55, dark ? 0 : 1),
      ],
    },
    popover: {
      backgroundColor: p.surfaceRaised,
      borderColor: dark ? white(0.14) : black(0.1),
      boxShadow: [
        { offsetX: 0, offsetY: 1, blurRadius: 3, color: black(0.12) },
        { offsetX: 0, offsetY: 6, blurRadius: 18, color: black(dark ? 0.34 : 0.16) },
      ],
    },
    selection: {
      borderWidth: 0.75,
      // Rex.app liquid-glass active sidebar pill: crisp elevated contrast against recessed inactive rows.
      backgroundColor: dark ? white(0.16) : white(0.92),
      borderColor: dark ? white(0.24) : black(0.1),
      boxShadow: [
        { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: black(dark ? 0.14 : 0.05) },
        { offsetX: 0, offsetY: 2, blurRadius: dark ? 6 : 4, color: black(dark ? 0.28 : 0.08) },
        ...highlights(0, dark ? 0.24 : 0.94, 0.5),
      ],
    },
    plain: { hoverStyle: { backgroundColor: p.controlHover }, pressStyle: { backgroundColor: p.controlPressed }, backgroundColor: 'transparent', borderColor: 'transparent', boxShadow: [] },
    text: { color: p.content },
    secondary: { color: p.contentSecondary },
    sidebarText: { color: blend(p.content, minContrastAlpha(p.content, [sidebarBase, paneBase], dark ? 0.62 : 0.68)) },
    caption: { color: blend(p.content, minContrastAlpha(p.content, [sidebarBase, paneBase], dark ? 0.56 : 0.54)) },
  }
}

function encodeBase64Ascii(input: string): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < input.length; i += 3) {
    const a = input.charCodeAt(i)
    const b = i + 1 < input.length ? input.charCodeAt(i + 1) : 0
    const c = i + 2 < input.length ? input.charCodeAt(i + 2) : 0
    const triplet = (a << 16) | (b << 8) | c
    out += chars[(triplet >> 18) & 63]
    out += chars[(triplet >> 12) & 63]
    out += i + 1 < input.length ? chars[(triplet >> 6) & 63] : '='
    out += i + 2 < input.length ? chars[triplet & 63] : '='
  }
  return out
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m)
    return null
  const n = Number.parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

function mixRgb(rgb: [number, number, number], target: [number, number, number], amount: number): [number, number, number] {
  return [
    rgb[0] + (target[0] - rgb[0]) * amount,
    rgb[1] + (target[1] - rgb[1]) * amount,
    rgb[2] + (target[2] - rgb[2]) * amount,
  ]
}

/**
 * Exact Rex.app outer metallic bezel + white cushion frame style
 * (22×18 pt outer, 0.75pt silver rim, pure white inner cushion mat, subtle floating shadow).
 */
export function sidebarIconFrameStyle(
  scheme: DesktopScheme,
  active = false,
): Record<string, unknown> {
  if (scheme === 'dark') {
    return {
      backgroundColor: '#282c32',
      borderColor: active ? '#ffffff66' : '#ffffff48',
      borderWidth: 0.75,
      boxShadow: [
        { offsetX: 0, offsetY: 1, blurRadius: 2.5, color: '#00000080' },
        { inset: true, offsetX: 0, offsetY: 0.75, blurRadius: 0.5, color: '#ffffff24' },
      ],
    }
  }
  return {
    backgroundColor: '#ffffff',
    borderColor: active ? '#c4c7cd' : '#d2d5da',
    borderWidth: 0.75,
    boxShadow: [{ offsetX: 0, offsetY: 1, blurRadius: 2, color: '#00000022' }],
  }
}

/**
 * Exact Rex.app inner 18×14 pt glossy mini-screen style (1.286 aspect ratio).
 * Deep obsidian-slate recessed glass cavity so luminous glyphs pop sharply,
 * matching Rex.app's dark mini-display contrast.
 */
export function sidebarIconScreenStyle(
  scheme: DesktopScheme,
  p?: RexDesktopPalette,
  opts: { mode?: DesktopSidebarIconMode, active?: boolean, tintHex?: string } = {},
): Record<string, unknown> {
  const mode = opts.mode ?? 'theme'
  const active = opts.active ?? false
  const dark = scheme === 'dark'
  if (mode === 'rex-green' || mode === 'monochrome' || !opts.tintHex) {
    const bgRgb = p ? parseHexRgb(p.backgroundHex) : null
    const top = bgRgb && mode === 'theme'
      ? toHex(...mixRgb(dark ? [68, 73, 81] : [96, 100, 108], bgRgb, dark ? 0.14 : 0.04))
      : (dark ? '#454a52' : '#60646c')
    const mid = bgRgb && mode === 'theme'
      ? toHex(...mixRgb(dark ? [39, 43, 48] : [58, 62, 70], bgRgb, dark ? 0.16 : 0.04))
      : (dark ? '#272b30' : '#3a3e46')
    const bot = bgRgb && mode === 'theme'
      ? toHex(...mixRgb(dark ? [23, 26, 30] : [38, 41, 48], bgRgb, dark ? 0.18 : 0.05))
      : (dark ? '#171a1e' : '#262930')
    return {
      gradientDirection: 'to-b',
      gradientFrom: top,
      gradientVia: mid,
      gradientTo: bot,
      borderColor: dark ? '#0d0f12' : '#2c2f36',
      borderWidth: 0.5,
      boxShadow: [
        { inset: true, offsetX: 0, offsetY: 1, blurRadius: 1, color: active ? '#ffffff5c' : '#ffffff46' },
        { inset: true, offsetX: 0, offsetY: -1, blurRadius: 1.5, color: '#00000073' },
      ],
    }
  }
  const base = parseHexRgb(opts.tintHex) ?? [190, 30, 30]
  return {
    gradientDirection: 'to-b',
    gradientFrom: toHex(...mixRgb(base, [255, 255, 255], dark ? 0.24 : 0.22)),
    gradientVia: toHex(...mixRgb(base, [0, 0, 0], dark ? 0.08 : 0.0)),
    gradientTo: toHex(...mixRgb(base, [0, 0, 0], dark ? 0.44 : 0.34)),
    borderColor: toHex(...mixRgb(base, [0, 0, 0], dark ? 0.58 : 0.44)),
    borderWidth: 0.5,
    boxShadow: [
      { inset: true, offsetX: 0, offsetY: 1, blurRadius: 1, color: '#ffffff56' },
      { inset: true, offsetX: 0, offsetY: -1, blurRadius: 1.5, color: '#00000066' },
    ],
  }
}

/** Crisp beveled glass tile backing for Rex-style sidebar mini-screen icons. */
export function sidebarIconTile(scheme: DesktopScheme, p?: RexDesktopPalette): string {
  const dark = scheme === 'dark'
  const base: [number, number, number] = dark ? [36, 39, 45] : [50, 54, 62]
  if (!p)
    return toHex(...base)
  const bg = parseHexRgb(p.backgroundHex) ?? base
  return toHex(...mixRgb(base, bg, dark ? 0.18 : 0.05))
}

const sidebarIconColorCache = new Map<string, string>()

/** Pick a crisp, luminous, WCAG-legible glyph color for a Rex beveled sidebar mini-screen tile. */
export function sidebarIconColor(
  p: RexDesktopPalette,
  mode: DesktopSidebarIconMode = 'theme',
): string {
  if (mode === 'rex-green')
    return p.appearance === 'dark' ? '#7bea84' : '#8ef796'
  if (mode === 'monochrome')
    return p.appearance === 'dark' ? '#f1f5f9' : '#f8fafc'
  const cacheKey = `${p.appearance}|${p.cursorHex}`
  const cached = sidebarIconColorCache.get(cacheKey)
  if (cached)
    return cached
  const base = parseHexRgb(p.cursorHex) ?? [123, 234, 132]
  const dark = p.appearance === 'dark'
  const tileMid: [number, number, number] = dark ? [36, 39, 45] : [50, 54, 62]
  const relLum = (rgb: [number, number, number]) => {
    const ch = (v: number) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2])
  }
  const contrastAgainstTile = (rgb: [number, number, number]) => {
    const la = relLum(rgb)
    const lb = relLum(tileMid)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
  }
  // Keep strong saturation (never chalky pastel): boost max channel cleanly first, then lift gently toward white.
  let rgb: [number, number, number] = [...base]
  const maxC = Math.max(rgb[0], rgb[1], rgb[2])
  if (maxC > 0 && maxC < 245) {
    const boost = Math.min(255 / maxC, dark ? 1.55 : 1.85)
    rgb = [
      Math.min(255, rgb[0] * boost),
      Math.min(255, rgb[1] * boost),
      Math.min(255, rgb[2] * boost),
    ]
  }
  const minRatio = dark ? 5.8 : 4.8
  let step = 0
  while (contrastAgainstTile(rgb) < minRatio && step < 18) {
    rgb = mixRgb(rgb, [255, 255, 255], dark ? 0.11 : 0.09)
    step++
  }
  const resolved = toHex(...rgb)
  sidebarIconColorCache.set(cacheKey, resolved)
  return resolved
}

const sidebarIconUriCache = new Map<string, string>()

/**
 * Generate a Rex.app-style beveled mini-screen SVG data URI tinted to match
 * the active Rex theme (or `'rex-green'` / `'monochrome'`).
 * Light mode uses Rex's soft slate-graphite frosted tile rather than harsh black.
 */
export function sidebarIconDataUri(
  pathData: string,
  scheme: DesktopScheme,
  p: RexDesktopPalette,
  opts: { mode?: DesktopSidebarIconMode, active?: boolean } = {},
): string {
  const mode = opts.mode ?? 'theme'
  const active = opts.active ?? false
  const cacheKey = `${scheme}|${p.id}|${mode}|${active ? 1 : 0}|${pathData}`
  const cached = sidebarIconUriCache.get(cacheKey)
  if (cached)
    return cached
  const dark = scheme === 'dark'
  const stroke = sidebarIconColor(p, mode)
  const bgRgb = parseHexRgb(p.backgroundHex) ?? (dark ? [22, 24, 28] : [245, 245, 247])
  // Rich beveled glass backing matching crisp Rex.app sidebar tiles:
  // deep neutral-slate glass with crisp white outer halo in light mode,
  // deep translucent obsidian with crisp silver inner bevel in dark mode.
  const top = dark
    ? toHex(...mixRgb([62, 66, 74], bgRgb, 0.16))
    : toHex(...mixRgb([78, 84, 94], bgRgb, 0.05))
  const mid = dark
    ? toHex(...mixRgb([36, 39, 45], bgRgb, 0.18))
    : toHex(...mixRgb([50, 54, 62], bgRgb, 0.05))
  const bot = dark
    ? toHex(...mixRgb([22, 24, 29], bgRgb, 0.22))
    : toHex(...mixRgb([36, 40, 46], bgRgb, 0.06))
  const opTop = dark ? '0.74' : '0.88'
  const opMid = dark ? '0.78' : '0.9'
  const opBot = dark ? '0.86' : '0.94'
  const outerStrokeOpacity = dark ? '0.42' : '0.24'
  const bevelTop = dark ? '0.34' : '0.52'
  const bevelBot = dark ? '0.09' : '0.18'
  const glyphOpacity = active ? '1' : (dark ? '0.9' : '0.95')
  const haloRect = dark
    ? ''
    : `<rect x="1.25" y="1.25" width="37.5" height="31.5" rx="9.25" fill="none" stroke="#fff" stroke-opacity="0.6" stroke-width="0.9"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 34" width="40" height="34">`
    + `<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${top}" stop-opacity="${opTop}"/><stop offset=".48" stop-color="${mid}" stop-opacity="${opMid}"/><stop offset="1" stop-color="${bot}" stop-opacity="${opBot}"/></linearGradient>`
    + `<linearGradient id="b" x2="0" y2="1"><stop stop-color="#fff" stop-opacity="${bevelTop}"/><stop offset=".68" stop-color="#fff" stop-opacity="${bevelBot}"/></linearGradient></defs>`
    + haloRect
    + `<rect x="2" y="2" width="36" height="30" rx="8.5" fill="url(#g)" stroke="#000" stroke-opacity="${outerStrokeOpacity}" stroke-width="0.85"/>`
    + `<rect x="2.7" y="2.7" width="34.6" height="28.6" rx="7.9" fill="none" stroke="url(#b)" stroke-width="0.85"/>`
    + `<path d="${pathData}" fill="none" stroke="${stroke}" stroke-opacity="${glyphOpacity}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
    + `</svg>`
  const uri = `data:image/svg+xml;base64,${encodeBase64Ascii(svg)}`
  if (sidebarIconUriCache.size >= 512)
    sidebarIconUriCache.clear()
  sidebarIconUriCache.set(cacheKey, uri)
  return uri
}

/** Build the complete Rex desktop surface theme (chrome + semantic cards, controls and status tones). */
export function createDesktopSurfaceTheme(scheme: DesktopScheme, p: RexDesktopPalette): DesktopSurfaceTheme {
  const dark = scheme === 'dark'
  const black = (opacity: number) => blend('color(display-p3 0 0 0)', opacity)
  return {
    ...p,
    ...createDesktopTheme(scheme, p),
    sidebarIcon: { backgroundColor: 'transparent' },
    // Elevated crisp cards & tactile buttons (no muddy translucent brown/grey controlHover smudges).
    card: {
      backgroundColor: p.surfaceRaised,
      borderColor: p.strokeSubtle,
      boxShadow: dark
        ? [{ offsetX: 0, offsetY: 1, blurRadius: 3, color: black(0.24) }]
        : [{ offsetX: 0, offsetY: 0.5, blurRadius: 2, color: black(0.04) }],
    },
    field: { backgroundColor: p.surfaceRaised, borderColor: p.stroke, color: p.content },
    button: {
      backgroundColor: p.surfaceRaised,
      borderColor: p.stroke,
      boxShadow: dark
        ? [{ offsetX: 0, offsetY: 1, blurRadius: 2, color: black(0.2) }]
        : [{ offsetX: 0, offsetY: 0.5, blurRadius: 1.5, color: black(0.05) }],
    },
    primary: { backgroundColor: p.accentSolid, borderColor: p.accentSolid },
    onPrimary: { color: p.accentOnSolid },
    line: { borderColor: p.strokeSubtle },
    track: { backgroundColor: p.surfaceSubtle },
    link: { color: p.accent },
    selected: { backgroundColor: p.accentContainer, borderColor: p.accent },
    dangerTint: { backgroundColor: p.dangerContainer, borderColor: blend(p.danger, dark ? 0.34 : 0.22) },
    successTint: { backgroundColor: p.successContainer, borderColor: blend(p.success, dark ? 0.32 : 0.22) },
    tint: { backgroundColor: p.accentContainer },
    warningTint: { backgroundColor: p.warningContainer, borderColor: blend(p.warning, dark ? 0.34 : 0.24) },
    infoTint: { backgroundColor: blend(p.info, dark ? 0.16 : 0.1), borderColor: blend(p.info, dark ? 0.34 : 0.22) },
    hairline: p.strokeSubtle,
    dotMuted: { backgroundColor: p.contentSecondary },
    dotSuccess: { backgroundColor: p.success },
    dotWarning: { backgroundColor: p.warning },
    dotDanger: { backgroundColor: p.danger },
    dotInfo: { backgroundColor: p.info },
    good: { color: p.success },
    alert: { color: p.danger },
    caution: { color: p.warning },
    infoText: { color: p.info },
    ring: { backgroundColor: p.surfaceRaised, borderColor: p.accentSolid },
    ringGood: { backgroundColor: p.surfaceRaised, borderColor: p.success },
  }
}

/**
 * Build a phone / mobile native surface theme from a Rex palette, ensuring all
 * four semantic status colors (`success`, `warning`, `danger`, `info`) meet
 * 4.6:1 WCAG contrast over the palette's surfaces and tinted status pills (#2383).
 */
export function createMobileAppearance(
  schemeOrDark: DesktopScheme | boolean,
  p: RexDesktopPalette,
  brandColors?: DesktopBrandColors,
): MobileAppearanceTheme {
  const scheme = normalizeSchemeInput(schemeOrDark)
  const dark = scheme === 'dark'
  const accent = brandColors?.accent ?? p.accent
  const accentSolid = brandColors?.accentSolid ?? p.accentSolid
  const accentOnSolid = brandColors?.accentOnSolid ?? p.accentOnSolid
  const accentContainer = brandColors?.accentContainer ?? p.accentContainer
  const accentBorder = brandColors?.accentBorder ?? accent

  const surfaces = [p.terminalBackground, p.surfaceRaised, p.surfaceSubtle]
  const infoContainer = blend(p.info, dark ? 0.16 : 0.1)
  const statusColors: MobileStatusColors = {
    success: ensureReadableStatusColor(p.success, p.content, surfaces, p.successContainer),
    warning: ensureReadableStatusColor(p.warning, p.content, surfaces, p.warningContainer),
    danger: ensureReadableStatusColor(p.danger, p.content, surfaces, p.dangerContainer),
    info: ensureReadableStatusColor(p.info, p.content, surfaces, infoContainer),
  }

  return {
    id: p.id,
    name: p.name,
    scheme,
    dark,
    palette: p,
    statusColors,
    canvas: { backgroundColor: p.terminalBackground },
    card: { backgroundColor: p.surfaceRaised, borderColor: p.strokeSubtle },
    subtle: { backgroundColor: p.surfaceSubtle },
    field: { backgroundColor: p.surfaceRaised, borderColor: p.stroke, color: p.content },
    chip: { backgroundColor: p.surfaceSubtle, borderColor: p.strokeSubtle },
    chipSelected: { backgroundColor: accentContainer, borderColor: accentBorder },
    button: { backgroundColor: p.surfaceRaised, borderColor: p.stroke },
    primary: { backgroundColor: accentSolid, borderColor: accentSolid },
    onPrimary: { color: accentOnSolid },
    text: { color: p.content },
    secondary: { color: p.contentSecondary },
    line: { borderColor: p.strokeSubtle },
    hairline: p.strokeSubtle,
    link: { color: accent },
    selected: { backgroundColor: accentContainer, borderColor: accentBorder },
    successTint: { backgroundColor: p.successContainer, borderColor: blend(p.success, dark ? 0.32 : 0.22) },
    warningTint: { backgroundColor: p.warningContainer, borderColor: blend(p.warning, dark ? 0.34 : 0.24) },
    dangerTint: { backgroundColor: p.dangerContainer, borderColor: blend(p.danger, dark ? 0.34 : 0.22) },
    infoTint: { backgroundColor: infoContainer, borderColor: blend(p.info, dark ? 0.34 : 0.22) },
    successText: { color: statusColors.success },
    warningText: { color: statusColors.warning },
    dangerText: { color: statusColors.danger },
    infoText: { color: statusColors.info },
    good: { color: statusColors.success },
    caution: { color: statusColors.warning },
    alert: { color: statusColors.danger },
    dotMuted: { backgroundColor: p.contentSecondary },
    dotSuccess: { backgroundColor: statusColors.success },
    dotWarning: { backgroundColor: statusColors.warning },
    dotDanger: { backgroundColor: statusColors.danger },
    dotInfo: { backgroundColor: statusColors.info },
  }
}

const standaloneMobileThemeCache = new Map<string, MobileAppearanceTheme>()

/**
 * Resolve a Rex palette for a phone screen into `:style`-ready canvas, card,
 * field, chip, primary button, and readable status styles (#2383).
 * Accepts either `(dark: boolean, themeId?)` or `(scheme: 'light' | 'dark', themeId?)`.
 */
export function mobileAppearance(
  schemeOrDark: DesktopScheme | boolean,
  id?: string | null,
  defaults: DesktopPaletteDefaults = DEFAULT_DESKTOP_PALETTES,
): MobileAppearanceTheme {
  const scheme = normalizeSchemeInput(schemeOrDark)
  const p = paletteFor(scheme, id, defaults)
  const key = `${scheme}|${p.id}`
  const cached = standaloneMobileThemeCache.get(key)
  if (cached)
    return cached
  const built = createMobileAppearance(scheme, p)
  if (standaloneMobileThemeCache.size >= 128)
    standaloneMobileThemeCache.clear()
  standaloneMobileThemeCache.set(key, built)
  return built
}

type DesktopWashSurfaces = Pick<DesktopSurfaceTheme, 'card' | 'button' | 'track' | 'line' | 'selection'> & { field: Omit<DesktopSurfaceTheme['field'], 'color'> }

function washSurfaces(dark: boolean): DesktopWashSurfaces {
  const ink = (opacity: number) => blend(dark ? 'color(display-p3 1 1 1)' : 'color(display-p3 0 0 0)', opacity)
  return {
    card: { backgroundColor: ink(dark ? 0.045 : 0.03), borderColor: 'transparent', boxShadow: [] },
    button: { backgroundColor: ink(dark ? 0.09 : 0.055), borderColor: 'transparent', boxShadow: [] },
    field: { backgroundColor: ink(dark ? 0.06 : 0.04), borderColor: 'transparent' },
    track: { backgroundColor: ink(dark ? 0.08 : 0.055) },
    line: { borderColor: ink(dark ? 0.09 : 0.07) },
    // The active row: a glass capsule, brightest along its top and bottom rims.
    // Its hairline is a shadow because Rex draws it outside the 30 pt fill.
    selection: {
      borderWidth: 0,
      backgroundColor: dark ? '#ffffff24' : '#f7f8f9f2',
      borderColor: 'transparent',
      boxShadow: dark
        ? [
            { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: '#ffffff2e' },
            { offsetX: 0, offsetY: 1, blurRadius: 5, color: '#00000040' },
            { inset: true, offsetX: 0, offsetY: 1, blurRadius: 1, color: '#ffffff33' },
            { inset: true, offsetX: 0, offsetY: -1, blurRadius: 1, color: '#ffffff14' },
          ]
        : [
            { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: '#00000014' },
            { offsetX: 0, offsetY: 1, blurRadius: 5, color: '#00000014' },
            { inset: true, offsetX: 0, offsetY: 3.5, blurRadius: 4, color: '#ffffff' },
            { inset: true, offsetX: 0, offsetY: -3.5, blurRadius: 4, color: '#ffffff' },
          ],
    },
  }
}

const WASH_SURFACES: Readonly<Record<DesktopScheme, DesktopWashSurfaces>> = { light: washSurfaces(false), dark: washSurfaces(true) }

/**
 * Rex.app's surfaces, measured from its window at @2x. Groups are a flat wash of
 * ink with no outline, controls are a stronger wash of the same ink, and only
 * dividers draw a line. Being washes, they sit correctly on all 41 themes.
 */
export function washDesktopTheme(theme: DesktopSurfaceTheme, scheme: DesktopScheme): DesktopSurfaceTheme {
  const surfaces = WASH_SURFACES[scheme]
  return { ...theme, ...surfaces, field: { ...surfaces.field, color: theme.field.color } }
}

/** Puts an app's own colors on a theme: its links, buttons, tints and, if given, its window. */
export function brandDesktopTheme(theme: DesktopSurfaceTheme, scheme: DesktopScheme, colors: DesktopBrandColors): DesktopSurfaceTheme {
  const { accent, accentSolid, accentOnSolid, accentContainer, accentBorder } = colors
  const sidebarBackground = colors.sidebarBackground ?? theme.sidebarBackground
  const paneBackground = colors.paneBackground ?? theme.paneBackground
  const dark = scheme === 'dark'
  const surfacesChanged = Boolean(colors.sidebarBackground || colors.paneBackground)
  return {
    ...theme,
    accent,
    accentSolid,
    accentOnSolid,
    accentContainer,
    accentRing: accentSolid,
    sidebarBackground,
    paneBackground,
    canvas: colors.sidebarBackground ? { backgroundColor: blend(sidebarBackground, dark ? 0.72 : 0.9) } : theme.canvas,
    pane: colors.paneBackground ? { ...theme.pane, backgroundColor: blend(paneBackground, dark ? 0.88 : 0.96) } : theme.pane,
    sidebarText: surfacesChanged
      ? { color: blend(theme.content, minContrastAlpha(theme.content, [sidebarBackground, paneBackground], dark ? 0.62 : 0.68)) }
      : theme.sidebarText,
    caption: surfacesChanged
      ? { color: blend(theme.content, minContrastAlpha(theme.content, [sidebarBackground, paneBackground], dark ? 0.56 : 0.54)) }
      : theme.caption,
    primary: { backgroundColor: accentSolid, borderColor: accentSolid },
    onPrimary: { color: accentOnSolid },
    link: { color: accent },
    selected: { backgroundColor: accentContainer, borderColor: accentBorder },
    tint: { backgroundColor: accentContainer },
    ring: { ...theme.ring, borderColor: accentSolid },
  }
}

/** Rex's graphite screen: lit along the top, flat from the middle down. */
export const GRAPHITE_BADGE: Readonly<Record<DesktopScheme, DesktopBadgeTones>> = {
  light: { top: '#5a5b5f', middle: '#36383c', bottom: '#2a2c30', edge: '#1f2125' },
  dark: { top: '#505156', middle: '#303236', bottom: '#25272b', edge: '#16181b' },
}

/**
 * Rex.app's sidebar badge, measured from its window at @2x: a 20x16 pt white mat
 * with 5.75 pt corners, a soft neutral half-point rim, and an 18x14 pt screen
 * with 4.1 pt corners. The two corners are concentric, and nothing drops below.
 */
const BADGE_FRAMES: Readonly<Record<DesktopScheme, Record<string, unknown>>> = {
  light: {
    backgroundColor: '#ffffff',
    borderRadius: 5.75,
    boxShadow: [
      { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: '#0000001c' },
      { offsetX: 0, offsetY: 0, spreadDistance: 1, color: '#0000000d' },
    ],
  },
  dark: {
    backgroundColor: '#ffffff2e',
    borderRadius: 5.75,
    boxShadow: [
      { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: '#00000059' },
      { offsetX: 0, offsetY: 0, spreadDistance: 1, color: '#00000033' },
    ],
  },
}

function badgeScreen(tones: DesktopBadgeTones): Record<string, unknown> {
  return {
    gradientDirection: 'to-b',
    gradientFrom: tones.top,
    gradientVia: tones.middle,
    gradientTo: tones.bottom,
    borderRadius: 4.1,
    boxShadow: [
      // The screen is 18.3x14.3 pt; the last fraction is this fringe.
      { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: `${tones.edge}47` },
      // A dark lip first, the sheen just inside it, then the sides falling away.
      { inset: true, offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: `${tones.edge}80` },
      { inset: true, offsetX: 0, offsetY: 1.5, blurRadius: 1, color: '#ffffff40' },
      { inset: true, offsetX: 0, offsetY: 0, blurRadius: 2.5, color: `${tones.edge}cc` },
    ],
  }
}

/** Export CSS custom properties so web dashboards and Settings windows match the exact Rex theme. */
export function desktopThemeCssVariables(
  scheme: DesktopScheme,
  id: string | null | undefined,
  defaults: DesktopPaletteDefaults = DEFAULT_DESKTOP_PALETTES,
  theme?: DesktopSurfaceTheme,
): Record<string, string> {
  const p = theme ?? paletteFor(scheme, id, defaults)
  const chrome = theme ?? createDesktopTheme(scheme, p)
  return {
    '--stx-desktop-canvas': chrome.canvas.backgroundColor,
    '--stx-desktop-pane': chrome.pane.backgroundColor,
    '--stx-desktop-bg': p.terminalBackground,
    '--stx-desktop-bg-hex': p.backgroundHex,
    '--stx-desktop-surface': p.surfaceSubtle,
    '--stx-desktop-surface-raised': p.surfaceRaised,
    '--stx-desktop-stroke-subtle': p.strokeSubtle,
    '--stx-desktop-stroke': p.stroke,
    '--stx-desktop-hover': p.controlHover,
    '--stx-desktop-pressed': p.controlPressed,
    '--stx-desktop-content': p.content,
    '--stx-desktop-content-secondary': p.contentSecondary,
    '--stx-desktop-accent': p.accent,
    '--stx-desktop-accent-solid': p.accentSolid,
    '--stx-desktop-accent-on-solid': p.accentOnSolid,
    '--stx-desktop-accent-container': p.accentContainer,
    '--stx-desktop-danger': p.danger,
    '--stx-desktop-danger-container': p.dangerContainer,
    '--stx-desktop-success': p.success,
    '--stx-desktop-success-container': p.successContainer,
    '--stx-desktop-warning': p.warning,
    '--stx-desktop-warning-container': p.warningContainer,
    '--stx-mac-window': p.paneBackground,
    '--stx-mac-sidebar': p.sidebarBackground,
    '--stx-mac-card': p.surfaceRaised,
    '--stx-mac-ink': p.content,
    '--stx-mac-ink-secondary': p.contentSecondary,
    '--stx-mac-accent': p.accentSolid,
    '--stx-mac-accent-ink': p.accentOnSolid,
    '--stx-mac-separator': p.strokeSubtle,
    '--stx-mac-hover': p.controlHover,
    '--stx-mac-danger': p.danger,
  }
}

function defaultReadStorage(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined')
      return localStorage.getItem(key)
  }
  catch {}
  return null
}

/**
 * Craft's host appearance, looked up per call because a window installs `craft` after
 * modules load. Prefers `craft.desktop.appearance.set` on macOS desktop, then
 * `craft.app.setAppearance` on native iOS, then `craft.window.setAppearance` on web (#2372).
 */
function craftHostAppearance(): DesktopHostAppearance | null {
  const craft = (globalThis as {
    craft?: {
      desktop?: { appearance?: Partial<DesktopHostAppearance> }
      app?: { setAppearance?: (mode: DesktopAppearanceMode) => unknown }
      window?: { setAppearance?: (mode: DesktopAppearanceMode) => unknown }
    }
  }).craft
  const appearance = craft?.desktop?.appearance
  if (appearance && typeof appearance.set === 'function')
    return appearance as DesktopHostAppearance
  if (craft?.app && typeof craft.app.setAppearance === 'function')
    return { set: mode => craft.app!.setAppearance!(mode) }
  if (craft?.window && typeof craft.window.setAppearance === 'function')
    return { set: mode => craft.window!.setAppearance!(mode) }
  return null
}

function defaultWriteStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined')
      localStorage.setItem(key, value)
  }
  catch {}
}

/**
 * Create a per-app Rex appearance helper backed by the shared 41-theme catalog.
 * Apps pass only their distinct default light/dark palette IDs and storage hooks.
 */
export function createDesktopAppearance(options: DesktopAppearanceOptions): DesktopAppearance {
  const {
    storagePrefix,
    defaults,
    messageType = `${storagePrefix}:theme`,
    defaultIconMode = 'theme',
    readStorage = defaultReadStorage,
    writeStorage = defaultWriteStorage,
    notifyOtherWindows,
    brand,
    surfaces = 'raised',
  } = options

  const storageKey = (scheme: DesktopScheme) => `${storagePrefix}.desktop.theme.${scheme}`
  const iconModeKey = `${storagePrefix}.desktop.sidebarIconMode`
  const appearanceModeKey = `${storagePrefix}.desktop.appearanceMode`
  const extendedPaletteKey = `${storagePrefix}.desktop.extendedPalette`
  const shortcutHintModeKey = `${storagePrefix}.desktop.shortcutHintMode`
  const tintWindowKey = `${storagePrefix}.desktop.tintWindow`
  const compactSidebarKey = `${storagePrefix}.desktop.compactSidebar`
  const sidebarPositionKey = `${storagePrefix}.desktop.sidebarPosition`

  const normalizeIconMode = (value: string | null | undefined): DesktopSidebarIconMode =>
    value === 'rex-green' || value === 'monochrome' || value === 'theme' ? value : defaultIconMode
  const normalizeAppearanceMode = (value: string | null | undefined): DesktopAppearanceMode =>
    value === 'light' || value === 'dark' || value === 'system' ? value : 'system'

  // AppKit draws its own text, and resolves every `dark:` class, by the host's
  // appearance rather than by the theme a window paints. Pinning the host keeps a
  // light pane from getting dark mode's white ink while macOS itself is dark.
  const pinHost = (mode: DesktopAppearanceMode): void => {
    const host = options.hostAppearance === undefined ? craftHostAppearance() : options.hostAppearance
    if (!host)
      return
    try {
      const pending = host.set(mode)
      if (pending instanceof Promise)
        pending.catch(() => {})
    }
    catch {}
  }
  // A Light or Dark choice saved before the host was pinned still has to reach it.
  // System is never pushed here, so a host pinned on its own keeps that pin.
  const savedMode = readStorage(appearanceModeKey)
  if (savedMode === 'light' || savedMode === 'dark')
    pinHost(savedMode)

  const normalizeShortcutHintMode = (value: string | null | undefined): DesktopShortcutHintMode =>
    value === 'always' || value === 'never' || value === 'command' ? value : 'command'
  const normalizeSidebarPosition = (value: string | null | undefined): DesktopSidebarPosition =>
    value === 'right' || value === 'left' ? value : 'left'
  const readBool = (key: string, fallback: boolean): boolean => {
    const raw = readStorage(key)
    return raw === '1' || raw === 'true' ? true : raw === '0' || raw === 'false' ? false : fallback
  }

  const resolvePalette = (scheme: DesktopScheme, id: string | null | undefined) =>
    paletteFor(scheme, id, defaults)

  // A window asks for its theme on every draw: build each one once.
  const themes = new Map<string, DesktopSurfaceTheme>()
  const mobileThemes = new Map<string, MobileAppearanceTheme>()
  const cssVarsCache = new Map<string, Record<string, string>>()
  const themeFor = (scheme: DesktopScheme, id: string | null | undefined): DesktopSurfaceTheme => {
    const p = resolvePalette(scheme, id)
    const key = `${scheme}|${p.id}`
    const known = themes.get(key)
    if (known)
      return known
    let theme = createDesktopSurfaceTheme(scheme, p)
    if (surfaces === 'wash')
      theme = washDesktopTheme(theme, scheme)
    const colors = brand?.colors?.[scheme]
    if (colors && p.id === resolvePalette(scheme, null).id)
      theme = brandDesktopTheme(theme, scheme, colors)
    themes.set(key, theme)
    return theme
  }
  const mobileThemeFor = (schemeOrDark: DesktopScheme | boolean, id?: string | null): MobileAppearanceTheme => {
    const scheme = normalizeSchemeInput(schemeOrDark)
    const p = resolvePalette(scheme, id)
    const key = `${scheme}|${p.id}`
    const known = mobileThemes.get(key)
    if (known)
      return known
    const colors = p.id === resolvePalette(scheme, null).id ? brand?.colors?.[scheme] : undefined
    const built = createMobileAppearance(scheme, p, colors)
    mobileThemes.set(key, built)
    return built
  }
  const cssVarsFor = (scheme: DesktopScheme, id: string | null | undefined): Record<string, string> => {
    const p = resolvePalette(scheme, id)
    const key = `${scheme}|${p.id}`
    let vars = cssVarsCache.get(key)
    if (!vars) {
      vars = desktopThemeCssVariables(scheme, p.id, defaults, themeFor(scheme, p.id))
      cssVarsCache.set(key, vars)
    }
    return vars
  }

  const readLookSnapshot = (): DesktopLook => ({
    appearanceMode: normalizeAppearanceMode(readStorage(appearanceModeKey)),
    light: resolvePalette('light', readStorage(storageKey('light'))).id,
    dark: resolvePalette('dark', readStorage(storageKey('dark'))).id,
    iconMode: normalizeIconMode(readStorage(iconModeKey)),
    shortcutHintMode: normalizeShortcutHintMode(readStorage(shortcutHintModeKey)),
    compactSidebar: readBool(compactSidebarKey, false),
    tintWindow: readBool(tintWindowKey, true),
  })

  const looksEqual = (a: DesktopLook, b: DesktopLook): boolean =>
    a.appearanceMode === b.appearanceMode
    && a.light === b.light
    && a.dark === b.dark
    && a.iconMode === b.iconMode
    && a.shortcutHintMode === b.shortcutHintMode
    && a.compactSidebar === b.compactSidebar
    && a.tintWindow === b.tintWindow

  const changeListeners = new Set<(next: DesktopLook) => void>()
  let lastLook = readLookSnapshot()
  let lookSignal: { (): DesktopLook, set: (next: DesktopLook) => void } | null = null
  let hookedNav: unknown = null
  let hookedNavUnsub: (() => void) | null = null

  const ensureLookSignal = () => {
    if (lookSignal)
      return lookSignal
    const g = globalThis as {
      state?: <T>(initial: T) => { (): T, set: (next: T) => void }
      stx?: { state?: <T>(initial: T) => { (): T, set: (next: T) => void } }
    }
    const createSignal = typeof g.state === 'function'
      ? g.state
      : typeof g.stx?.state === 'function'
        ? g.stx.state
        : null
    if (createSignal)
      lookSignal = createSignal<DesktopLook>(lastLook)
    return lookSignal
  }

  const publishLook = (next: DesktopLook): void => {
    lastLook = next
    lookSignal?.set(next)
    for (const listener of [...changeListeners]) {
      try { listener(next) }
      catch {}
    }
  }

  const refreshLook = (): DesktopLook => {
    const fresh = readLookSnapshot()
    if (!looksEqual(lastLook, fresh))
      publishLook(fresh)
    return lastLook
  }

  const ensureNavAppearHook = (): void => {
    const nav = (globalThis as {
      craft?: { navigation?: { onAppear?: (cb: () => unknown) => (() => void) } }
    }).craft?.navigation
    if (!nav || typeof nav.onAppear !== 'function')
      return
    if (nav === hookedNav)
      return
    try { hookedNavUnsub?.() }
    catch {}
    hookedNav = nav
    hookedNavUnsub = nav.onAppear(() => {
      refreshLook()
    })
  }

  const badgeScreens = new Map<DesktopBadgeTones, Record<string, unknown>>()
  const screenFor = (tones: DesktopBadgeTones): Record<string, unknown> => {
    let screen = badgeScreens.get(tones)
    if (!screen)
      badgeScreens.set(tones, screen = badgeScreen(tones))
    return screen
  }

  const broadcast = (scheme: DesktopScheme, id: string, extra: Partial<Parameters<NonNullable<DesktopAppearanceOptions['notifyOtherWindows']>>[0]> = {}) => {
    notifyOtherWindows?.({
      type: messageType,
      scheme,
      id,
      iconMode: normalizeIconMode(readStorage(iconModeKey)),
      appearanceMode: normalizeAppearanceMode(readStorage(appearanceModeKey)),
      extendedPalette: readBool(extendedPaletteKey, false),
      shortcutHintMode: normalizeShortcutHintMode(readStorage(shortcutHintModeKey)),
      tintWindow: readBool(tintWindowKey, true),
      compactSidebar: readBool(compactSidebarKey, false),
      sidebarPosition: normalizeSidebarPosition(readStorage(sidebarPositionKey)),
      ...extra,
    })
  }

  return {
    defaults: { light: defaults.light, dark: defaults.dark },
    messageType,
    sidebarIconModeOptions: SIDEBAR_ICON_MODE_OPTIONS,
    interfaceOptions: DESKTOP_INTERFACE_OPTIONS,
    storageKey,
    paletteFor: resolvePalette,
    themeOptions,
    themeSwatches: (scheme: DesktopScheme) => themeSwatches(scheme, defaults),
    selectedTheme(scheme: DesktopScheme): string {
      return resolvePalette(scheme, readStorage(storageKey(scheme))).id
    },
    selectTheme(scheme: DesktopScheme, value: string): string {
      const id = resolvePalette(scheme, value).id
      writeStorage(storageKey(scheme), id)
      broadcast(scheme, id)
      refreshLook()
      return id
    },
    selectedSidebarIconMode(): DesktopSidebarIconMode {
      return normalizeIconMode(readStorage(iconModeKey))
    },
    selectSidebarIconMode(mode: DesktopSidebarIconMode | string): DesktopSidebarIconMode {
      const next = normalizeIconMode(mode)
      writeStorage(iconModeKey, next)
      const light = resolvePalette('light', readStorage(storageKey('light'))).id
      broadcast('light', light, { iconMode: next })
      refreshLook()
      return next
    },
    selectedAppearanceMode(): DesktopAppearanceMode {
      return normalizeAppearanceMode(readStorage(appearanceModeKey))
    },
    selectAppearanceMode(mode: DesktopAppearanceMode | string): DesktopAppearanceMode {
      const next = normalizeAppearanceMode(mode)
      writeStorage(appearanceModeKey, next)
      pinHost(next)
      const activeScheme: DesktopScheme = next === 'dark' ? 'dark' : 'light'
      broadcast(activeScheme, resolvePalette(activeScheme, readStorage(storageKey(activeScheme))).id, { appearanceMode: next })
      refreshLook()
      return next
    },
    selectedExtendedPalette(): boolean {
      return readBool(extendedPaletteKey, false)
    },
    selectExtendedPalette(enabled: boolean): boolean {
      writeStorage(extendedPaletteKey, enabled ? '1' : '0')
      const light = resolvePalette('light', readStorage(storageKey('light'))).id
      broadcast('light', light, { extendedPalette: enabled })
      refreshLook()
      return enabled
    },
    selectedShortcutHintMode(): DesktopShortcutHintMode {
      return normalizeShortcutHintMode(readStorage(shortcutHintModeKey))
    },
    selectShortcutHintMode(mode: DesktopShortcutHintMode | string): DesktopShortcutHintMode {
      const next = normalizeShortcutHintMode(mode)
      writeStorage(shortcutHintModeKey, next)
      const light = resolvePalette('light', readStorage(storageKey('light'))).id
      broadcast('light', light, { shortcutHintMode: next })
      refreshLook()
      return next
    },
    selectedTintWindow(): boolean {
      return readBool(tintWindowKey, true)
    },
    selectTintWindow(enabled: boolean): boolean {
      writeStorage(tintWindowKey, enabled ? '1' : '0')
      const light = resolvePalette('light', readStorage(storageKey('light'))).id
      broadcast('light', light, { tintWindow: enabled })
      refreshLook()
      return enabled
    },
    selectedCompactSidebar(): boolean {
      return readBool(compactSidebarKey, false)
    },
    selectCompactSidebar(enabled: boolean): boolean {
      writeStorage(compactSidebarKey, enabled ? '1' : '0')
      const light = resolvePalette('light', readStorage(storageKey('light'))).id
      broadcast('light', light, { compactSidebar: enabled })
      refreshLook()
      return enabled
    },
    selectedSidebarPosition(): DesktopSidebarPosition {
      return normalizeSidebarPosition(readStorage(sidebarPositionKey))
    },
    selectSidebarPosition(pos: DesktopSidebarPosition | string): DesktopSidebarPosition {
      const next = normalizeSidebarPosition(pos)
      writeStorage(sidebarPositionKey, next)
      const light = resolvePalette('light', readStorage(storageKey('light'))).id
      broadcast('light', light, { sidebarPosition: next })
      refreshLook()
      return next
    },
    sidebarIconUri(
      pathData: string,
      scheme: DesktopScheme,
      id: string | null | undefined,
      opts: { mode?: DesktopSidebarIconMode, active?: boolean } = {},
    ): string {
      const p = resolvePalette(scheme, id)
      const mode = opts.mode ?? normalizeIconMode(readStorage(iconModeKey))
      return sidebarIconDataUri(pathData, scheme, p, { mode, active: opts.active })
    },
    desktopTheme(scheme: DesktopScheme, id: string | null | undefined): DesktopSurfaceTheme {
      return themeFor(scheme, id)
    },
    mobileAppearance(schemeOrDark: DesktopScheme | boolean, id?: string | null): MobileAppearanceTheme {
      return mobileThemeFor(schemeOrDark, id)
    },
    cssVariables(scheme: DesktopScheme, id: string | null | undefined): Record<string, string> {
      return cssVarsFor(scheme, id)
    },
    look(): DesktopLook {
      ensureNavAppearHook()
      const sig = ensureLookSignal()
      const fresh = readLookSnapshot()
      if (!looksEqual(lastLook, fresh)) {
        lastLook = fresh
        if (sig)
          sig.set(fresh)
      }
      return sig ? sig() : fresh
    },
    onAppearanceChange(listener: (look: DesktopLook) => void): () => void {
      ensureNavAppearHook()
      changeListeners.add(listener)
      return () => {
        changeListeners.delete(listener)
      }
    },
    refreshLook,
    lookFromMessage(message: Record<string, unknown>): Partial<DesktopLook> | null {
      if (message.type !== messageType)
        return null
      const { scheme, id, appearanceMode, iconMode, shortcutHintMode, compactSidebar, tintWindow } = message
      return {
        ...((scheme === 'light' || scheme === 'dark') && typeof id === 'string' ? { [scheme]: resolvePalette(scheme, id).id } : {}),
        ...(typeof appearanceMode === 'string' ? { appearanceMode: normalizeAppearanceMode(appearanceMode) } : {}),
        ...(typeof iconMode === 'string' ? { iconMode: normalizeIconMode(iconMode) } : {}),
        ...(typeof shortcutHintMode === 'string' ? { shortcutHintMode: normalizeShortcutHintMode(shortcutHintMode) } : {}),
        ...(typeof compactSidebar === 'boolean' ? { compactSidebar } : {}),
        ...(typeof tintWindow === 'boolean' ? { tintWindow } : {}),
      }
    },
    sidebarBadge(path, scheme, id, { mode = normalizeIconMode(readStorage(iconModeKey)), viewBox = '0 0 24 24', strokeWidth = 2.15 } = {}): DesktopSidebarBadge {
      const p = resolvePalette(scheme, id)
      const branded = brand && mode === 'theme' && p.id === resolvePalette(scheme, null).id
      return {
        path,
        viewBox,
        strokeWidth,
        frame: BADGE_FRAMES[scheme],
        screen: screenFor(branded ? brand.badge[scheme] : GRAPHITE_BADGE[scheme]),
        stroke: branded ? '#ffffff' : mode === 'theme' ? sidebarIconColor(p, mode) : mode === 'monochrome' ? '#f1f5f9' : '#a3efa1',
      }
    },
    warm(schemes: readonly DesktopScheme[] = ['light', 'dark']): void {
      for (const scheme of schemes) {
        const selectedId = resolvePalette(scheme, readStorage(storageKey(scheme))).id
        themeOptions(scheme)
        themeSwatches(scheme, defaults)
        themeFor(scheme, selectedId)
        mobileThemeFor(scheme, selectedId)
        cssVarsFor(scheme, selectedId)
      }
    },
  }
}
