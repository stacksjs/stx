import type { STXBoxShadow } from './compiler/ir'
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

/** Opaque Display P3 or six-digit hex colors for surfaces and text. */
export interface DesktopPalette {
  terminalBackground: string
  surfaceRaised: string
  content: string
  contentSecondary: string
  controlHover: string
  controlPressed: string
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
  card: { backgroundColor: string, borderColor: string }
  field: { backgroundColor: string, borderColor: string, color: string }
  button: { backgroundColor: string, borderColor: string }
  primary: { backgroundColor: string, borderColor: string }
  onPrimary: { color: string }
  line: { borderColor: string }
  track: { backgroundColor: string }
  link: { color: string }
  selected: { backgroundColor: string, borderColor: string }
  dangerTint: { backgroundColor: string }
  successTint: { backgroundColor: string, borderColor: string }
  tint: { backgroundColor: string }
  warningTint: { backgroundColor: string, borderColor: string }
  hairline: string
  dotMuted: { backgroundColor: string }
  dotSuccess: { backgroundColor: string }
  dotWarning: { backgroundColor: string }
  dotDanger: { backgroundColor: string }
  good: { color: string }
  alert: { color: string }
  caution: { color: string }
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

export interface DesktopSidebarIconOption {
  label: string
  value: DesktopSidebarIconMode
}

export const SIDEBAR_ICON_MODE_OPTIONS: ReadonlyArray<DesktopSidebarIconOption> = [
  { label: 'Match Active Theme', value: 'theme' },
  { label: 'Classic Rex Green', value: 'rex-green' },
  { label: 'Monochrome', value: 'monochrome' },
]

export interface DesktopAppearanceOptions {
  /** Storage key prefix, e.g. `'bughq'` -> `'bughq.desktop.theme.light'`. */
  storagePrefix: string
  /** Distinct light and dark default Rex palette IDs for this product. */
  defaults: DesktopPaletteDefaults
  /** Broadcast message type sent when a window changes theme. Default: `${storagePrefix}:theme`. */
  messageType?: string
  /** Default sidebar icon color mode. Default: `'theme'` (distinct per theme, shared when themes match). */
  defaultIconMode?: DesktopSidebarIconMode
  /** Storage reader (Craft storage or localStorage). */
  readStorage?: (key: string) => string | null
  /** Storage writer (Craft storage or localStorage). */
  writeStorage?: (key: string, value: string) => void
  /** Cross-window notifier (e.g. desktop-sync `notifyOtherWindows`). */
  notifyOtherWindows?: (message: { type: string, scheme: DesktopScheme, id: string, iconMode?: DesktopSidebarIconMode }) => void
}

export interface DesktopAppearance {
  readonly defaults: Readonly<DesktopPaletteDefaults>
  readonly messageType: string
  readonly sidebarIconModeOptions: ReadonlyArray<DesktopSidebarIconOption>
  storageKey: (scheme: DesktopScheme) => string
  paletteFor: (scheme: DesktopScheme, id: string | null | undefined) => RexDesktopPalette
  themeOptions: (scheme: DesktopScheme) => DesktopThemeOption[]
  selectedTheme: (scheme: DesktopScheme) => string
  selectTheme: (scheme: DesktopScheme, value: string) => string
  selectedSidebarIconMode: () => DesktopSidebarIconMode
  selectSidebarIconMode: (mode: DesktopSidebarIconMode | string) => DesktopSidebarIconMode
  sidebarIconUri: (
    pathData: string,
    scheme: DesktopScheme,
    id: string | null | undefined,
    opts?: { mode?: DesktopSidebarIconMode, active?: boolean },
  ) => string
  desktopTheme: (scheme: DesktopScheme, id: string | null | undefined) => DesktopSurfaceTheme
  cssVariables: (scheme: DesktopScheme, id: string | null | undefined) => Record<string, string>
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

/** Look up a Rex palette for `scheme`, falling back cleanly to `defaults[scheme]`. */
export function paletteFor(
  scheme: DesktopScheme,
  id: string | null | undefined,
  defaults: DesktopPaletteDefaults = DEFAULT_DESKTOP_PALETTES,
): RexDesktopPalette {
  const exact = id
    ? DESKTOP_PALETTES.find(item => item.appearance === scheme && item.id === id)
    : undefined
  if (exact)
    return exact
  const fallback = DESKTOP_PALETTES.find(item => item.appearance === scheme && item.id === defaults[scheme])
  if (fallback)
    return fallback
  return DESKTOP_PALETTES.find(item => item.appearance === scheme && item.id === DEFAULT_DESKTOP_PALETTES[scheme])
    ?? DESKTOP_PALETTES.find(item => item.appearance === scheme)!
}

/** List all Rex theme picker options for `light` (14) or `dark` (27). */
export function themeOptions(scheme: DesktopScheme): DesktopThemeOption[] {
  return DESKTOP_PALETTES
    .filter(item => item.appearance === scheme)
    .map(item => ({ label: item.name, value: item.id }))
}

/** Shared desktop chrome. Apps own their palette storage and navigation state. */
export function createDesktopTheme(scheme: DesktopScheme, p: DesktopPalette): DesktopTheme {
  const dark = scheme === 'dark'
  const black = (opacity: number) => blend('color(display-p3 0 0 0)', opacity)
  const white = (opacity: number) => blend('color(display-p3 1 1 1)', opacity)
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
    canvas: { backgroundColor: blend(p.terminalBackground, dark ? 0.44 : 0.14) },
    pane: {
      backgroundColor: blend(p.terminalBackground, dark ? 0.775 : 0.68),
      boxShadow: [
        // Crisp outer hairline + delicate Rex-matched ambient elevation
        { offsetX: 0, offsetY: 0, spreadDistance: dark ? 0.75 : 0.5, color: black(dark ? 0.24 : 0.055), blendMode: dark ? 'plusDarker' : 'normal' },
        { offsetX: 0, offsetY: dark ? 4 : 1.5, blurRadius: dark ? 12 : 11, color: black(dark ? 0.3 : 0.052) },
        // Cool glass specular inner rim highlight matching Rex.app's floating rounded pane
        { inset: true, offsetX: 0, offsetY: 0, spreadDistance: dark ? 0.75 : 0.5, color: white(dark ? 0.11 : 0.78) },
        ...highlights(0, dark ? 0.095 : 0.76, dark ? 0.5 : 0.5, 0.5),
        ...highlights(dark ? 6 : 4, dark ? 0.16 : 0.54, dark ? 0 : 1),
      ],
    },
    popover: {
      backgroundColor: p.surfaceRaised,
      borderColor: dark ? white(0.12) : black(0.1),
      boxShadow: [
        { offsetX: 0, offsetY: 1, blurRadius: 3, color: black(0.12) },
        { offsetX: 0, offsetY: 6, blurRadius: 18, color: black(dark ? 0.32 : 0.16) },
      ],
    },
    selection: {
      borderWidth: 0.5,
      // Rex.app active sidebar pill: quiet frosted capsule over translucent vibrancy (not opaque white plastic)
      backgroundColor: dark ? blend(p.content, 0.14) : blend(p.content, 0.048),
      borderColor: dark ? white(0.16) : black(0.06),
      boxShadow: [
        { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: black(dark ? 0.05 : 0.025) },
        { offsetX: 0, offsetY: 0.5, blurRadius: 2.5, color: black(dark ? 0.09 : 0.03) },
        ...highlights(0, dark ? 0.12 : 0.65, 0.5),
      ],
    },
    plain: { hoverStyle: { backgroundColor: p.controlHover }, pressStyle: { backgroundColor: p.controlPressed }, backgroundColor: 'transparent', borderColor: 'transparent', boxShadow: [] },
    text: { color: p.content },
    secondary: { color: p.contentSecondary },
    sidebarText: { color: blend(p.content, dark ? 0.74 : 0.68) },
    caption: { color: blend(p.content, dark ? 0.54 : 0.5) },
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

/** Pick a crisp, luminous, WCAG-legible glyph color for a Rex beveled sidebar mini-screen tile. */
export function sidebarIconColor(
  p: RexDesktopPalette,
  mode: DesktopSidebarIconMode = 'theme',
): string {
  if (mode === 'rex-green')
    return p.appearance === 'dark' ? '#7bea84' : '#96f79d'
  if (mode === 'monochrome')
    return p.appearance === 'dark' ? '#e5e7eb' : '#f8fafc'
  const base = parseHexRgb(p.cursorHex) ?? [123, 234, 132]
  const dark = p.appearance === 'dark'
  const luma = (0.2126 * base[0] + 0.7152 * base[1] + 0.0722 * base[2]) / 255
  const tileMid: [number, number, number] = dark ? [40, 43, 48] : [95, 99, 105]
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
  // Preserve each theme's hue by boosting chroma first, then gently tinting toward
  // crisp luminous white until the glyph hits >= 3.2:1 (light) / >= 4.2:1 (dark).
  let rgb: [number, number, number] = [...base]
  const maxC = Math.max(rgb[0], rgb[1], rgb[2])
  if (maxC > 0 && luma < (dark ? 0.58 : 0.72)) {
    const boost = Math.min(255 / maxC, dark ? 1.45 : 1.75)
    rgb = [
      Math.min(255, rgb[0] * boost),
      Math.min(255, rgb[1] * boost),
      Math.min(255, rgb[2] * boost),
    ]
  }
  const minRatio = dark ? 4.2 : 3.05
  let step = 0
  while (contrastAgainstTile(rgb) < minRatio && step < 18) {
    rgb = mixRgb(rgb, [255, 255, 255], dark ? 0.14 : 0.1)
    step++
  }
  return toHex(...rgb)
}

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
  const dark = scheme === 'dark'
  const stroke = sidebarIconColor(p, mode)
  const bgRgb = parseHexRgb(p.backgroundHex) ?? (dark ? [22, 24, 28] : [245, 245, 247])
  // Semi-transparent theme-tinted beveled glass backing matching real Rex.app sidebar tiles:
  // soft cool slate-gray glass with crisp outer white halo in light mode,
  // deep translucent charcoal with crisp silver inner bevel in dark mode.
  const top = dark
    ? toHex(...mixRgb([72, 76, 82], bgRgb, 0.18))
    : toHex(...mixRgb([125, 129, 135], bgRgb, 0.08))
  const mid = dark
    ? toHex(...mixRgb([40, 43, 48], bgRgb, 0.22))
    : toHex(...mixRgb([95, 99, 105], bgRgb, 0.1))
  const bot = dark
    ? toHex(...mixRgb([24, 26, 30], bgRgb, 0.26))
    : toHex(...mixRgb([80, 84, 90], bgRgb, 0.12))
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
  return `data:image/svg+xml;base64,${encodeBase64Ascii(svg)}`
}

/** Build the complete Rex desktop surface theme (chrome + semantic cards, controls and status tones). */
export function createDesktopSurfaceTheme(scheme: DesktopScheme, p: RexDesktopPalette): DesktopSurfaceTheme {
  return {
    ...p,
    ...createDesktopTheme(scheme, p),
    sidebarIcon: { backgroundColor: 'transparent' },
    card: { backgroundColor: p.controlHover, borderColor: p.strokeSubtle },
    field: { backgroundColor: p.surfaceRaised, borderColor: p.stroke, color: p.content },
    button: { backgroundColor: p.controlPressed, borderColor: p.strokeSubtle },
    primary: { backgroundColor: p.accentSolid, borderColor: p.accentSolid },
    onPrimary: { color: p.accentOnSolid },
    line: { borderColor: p.strokeSubtle },
    track: { backgroundColor: p.controlPressed },
    link: { color: p.accent },
    selected: { backgroundColor: p.accentContainer, borderColor: p.accent },
    dangerTint: { backgroundColor: p.dangerContainer },
    successTint: { backgroundColor: p.successContainer, borderColor: p.strokeSubtle },
    tint: { backgroundColor: p.accentContainer },
    warningTint: { backgroundColor: p.warningContainer, borderColor: p.strokeSubtle },
    hairline: p.strokeSubtle,
    dotMuted: { backgroundColor: p.contentSecondary },
    dotSuccess: { backgroundColor: p.success },
    dotWarning: { backgroundColor: p.warning },
    dotDanger: { backgroundColor: p.danger },
    good: { color: p.success },
    alert: { color: p.danger },
    caution: { color: p.warning },
  }
}

/** Export CSS custom properties so web dashboards and Settings windows match the exact Rex theme. */
export function desktopThemeCssVariables(
  scheme: DesktopScheme,
  id: string | null | undefined,
  defaults: DesktopPaletteDefaults = DEFAULT_DESKTOP_PALETTES,
): Record<string, string> {
  const p = paletteFor(scheme, id, defaults)
  const chrome = createDesktopTheme(scheme, p)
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
    '--stx-mac-window': p.terminalBackground,
    '--stx-mac-sidebar': p.surfaceSubtle,
    '--stx-mac-card': p.controlHover,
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
  } = options

  const storageKey = (scheme: DesktopScheme) => `${storagePrefix}.desktop.theme.${scheme}`
  const iconModeKey = `${storagePrefix}.desktop.sidebarIconMode`

  const normalizeIconMode = (value: string | null | undefined): DesktopSidebarIconMode =>
    value === 'rex-green' || value === 'monochrome' || value === 'theme' ? value : defaultIconMode

  const resolvePalette = (scheme: DesktopScheme, id: string | null | undefined) =>
    paletteFor(scheme, id, defaults)

  return {
    defaults: { light: defaults.light, dark: defaults.dark },
    messageType,
    sidebarIconModeOptions: SIDEBAR_ICON_MODE_OPTIONS,
    storageKey,
    paletteFor: resolvePalette,
    themeOptions,
    selectedTheme(scheme: DesktopScheme): string {
      return resolvePalette(scheme, readStorage(storageKey(scheme))).id
    },
    selectTheme(scheme: DesktopScheme, value: string): string {
      const id = resolvePalette(scheme, value).id
      writeStorage(storageKey(scheme), id)
      notifyOtherWindows?.({ type: messageType, scheme, id, iconMode: normalizeIconMode(readStorage(iconModeKey)) })
      return id
    },
    selectedSidebarIconMode(): DesktopSidebarIconMode {
      return normalizeIconMode(readStorage(iconModeKey))
    },
    selectSidebarIconMode(mode: DesktopSidebarIconMode | string): DesktopSidebarIconMode {
      const next = normalizeIconMode(mode)
      writeStorage(iconModeKey, next)
      const light = resolvePalette('light', readStorage(storageKey('light'))).id
      notifyOtherWindows?.({ type: messageType, scheme: 'light', id: light, iconMode: next })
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
      return createDesktopSurfaceTheme(scheme, resolvePalette(scheme, id))
    },
    cssVariables(scheme: DesktopScheme, id: string | null | undefined): Record<string, string> {
      return desktopThemeCssVariables(scheme, id, defaults)
    },
  }
}
