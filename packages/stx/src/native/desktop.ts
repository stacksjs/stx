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
  tint: { backgroundColor: string }
  warningTint: { backgroundColor: string, borderColor: string }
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

export interface DesktopAppearanceOptions {
  /** Storage key prefix, e.g. `'bughq'` -> `'bughq.desktop.theme.light'`. */
  storagePrefix: string
  /** Distinct light and dark default Rex palette IDs for this product. */
  defaults: DesktopPaletteDefaults
  /** Broadcast message type sent when a window changes theme. Default: `${storagePrefix}:theme`. */
  messageType?: string
  /** Storage reader (Craft storage or localStorage). */
  readStorage?: (key: string) => string | null
  /** Storage writer (Craft storage or localStorage). */
  writeStorage?: (key: string, value: string) => void
  /** Cross-window notifier (e.g. desktop-sync `notifyOtherWindows`). */
  notifyOtherWindows?: (message: { type: string, scheme: DesktopScheme, id: string }) => void
}

export interface DesktopAppearance {
  readonly defaults: Readonly<DesktopPaletteDefaults>
  readonly messageType: string
  storageKey: (scheme: DesktopScheme) => string
  paletteFor: (scheme: DesktopScheme, id: string | null | undefined) => RexDesktopPalette
  themeOptions: (scheme: DesktopScheme) => DesktopThemeOption[]
  selectedTheme: (scheme: DesktopScheme) => string
  selectTheme: (scheme: DesktopScheme, value: string) => string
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
      backgroundColor: blend(p.terminalBackground, dark ? 0.775 : 0.6),
      boxShadow: [
        { offsetX: 0, offsetY: 0, spreadDistance: 1, color: black(dark ? 0.055 : 0.045), blendMode: dark ? 'plusDarker' : 'normal' },
        { offsetX: 0, offsetY: dark ? 4 : 2, blurRadius: dark ? 7 : 20, color: black(dark ? 0.27 : 0.105) },
        { inset: true, offsetX: 0, offsetY: 0, spreadDistance: 1, color: white(dark ? 0.04 : 0.55) },
        ...highlights(0, dark ? 0.04 : 0.88, 1, 0.5),
        ...highlights(5.5, dark ? 0.215 : 1, dark ? 0 : 2.5),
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
      backgroundColor: dark ? blend(p.content, 0.16) : blend(p.surfaceRaised, 0.54),
      borderColor: white(dark ? 0.16 : 0.96),
      boxShadow: [
        { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: black(dark ? 0.01 : 0.06) },
        { offsetX: 0, offsetY: 1, blurRadius: 9, color: black(dark ? 0.015 : 0.085) },
        ...highlights(0, dark ? 0.12 : 0.96, 1),
        ...highlights(5.5, dark ? 0.2 : 1, dark ? 0 : 1.5),
      ],
    },
    plain: { hoverStyle: { backgroundColor: p.controlHover }, pressStyle: { backgroundColor: p.controlPressed }, backgroundColor: 'transparent', borderColor: 'transparent', boxShadow: [] },
    text: { color: p.content },
    secondary: { color: p.contentSecondary },
    sidebarText: { color: blend(p.content, 0.72) },
    caption: { color: blend(p.content, 0.54) },
  }
}

/** Build the complete Rex desktop surface theme (chrome + semantic cards, controls and status tones). */
export function createDesktopSurfaceTheme(scheme: DesktopScheme, p: RexDesktopPalette): DesktopSurfaceTheme {
  return {
    ...p,
    ...createDesktopTheme(scheme, p),
    sidebarIcon: { backgroundColor: scheme === 'dark' ? '#101214' : '#ffffff' },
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
    tint: { backgroundColor: p.accentContainer },
    warningTint: { backgroundColor: p.warningContainer, borderColor: p.strokeSubtle },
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
    readStorage = defaultReadStorage,
    writeStorage = defaultWriteStorage,
    notifyOtherWindows,
  } = options

  const storageKey = (scheme: DesktopScheme) => `${storagePrefix}.desktop.theme.${scheme}`

  const resolvePalette = (scheme: DesktopScheme, id: string | null | undefined) =>
    paletteFor(scheme, id, defaults)

  return {
    defaults: { light: defaults.light, dark: defaults.dark },
    messageType,
    storageKey,
    paletteFor: resolvePalette,
    themeOptions,
    selectedTheme(scheme: DesktopScheme): string {
      return resolvePalette(scheme, readStorage(storageKey(scheme))).id
    },
    selectTheme(scheme: DesktopScheme, value: string): string {
      const id = resolvePalette(scheme, value).id
      writeStorage(storageKey(scheme), id)
      notifyOtherWindows?.({ type: messageType, scheme, id })
      return id
    },
    desktopTheme(scheme: DesktopScheme, id: string | null | undefined): DesktopSurfaceTheme {
      return createDesktopSurfaceTheme(scheme, resolvePalette(scheme, id))
    },
    cssVariables(scheme: DesktopScheme, id: string | null | undefined): Record<string, string> {
      return desktopThemeCssVariables(scheme, id, defaults)
    },
  }
}
