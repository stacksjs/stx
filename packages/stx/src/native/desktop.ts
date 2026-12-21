import type { STXBoxShadow } from './compiler/ir'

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

// Keep the source gamut when blending the pane and selection over AppKit's backdrop.
function blend(color: string, opacity: number): string {
  if (/^#[0-9a-f]{6}$/i.test(color))
    return color + Math.round(opacity * 255).toString(16).padStart(2, '0')
  return color.replace(/\)$/, ` / ${opacity})`)
}

/** Shared desktop chrome. Apps own their palette storage and navigation state. */
export function createDesktopTheme(scheme: 'light' | 'dark', p: DesktopPalette): DesktopTheme {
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
