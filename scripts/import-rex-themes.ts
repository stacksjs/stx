#!/usr/bin/env bun
// Refresh packages/stx/src/native/palettes.ts from the installed Rex.app design tokens.
import { readFileSync, writeFileSync } from 'node:fs'

const source = '/Applications/Rex.app/Contents/Resources/SuperUI_SuperDesignTokens.bundle/Contents/Resources/themes.json'
const roles = [
  'terminalBackground', 'surfaceSubtle', 'surfaceRaised', 'strokeSubtle', 'stroke',
  'controlHover', 'controlPressed', 'content', 'contentSecondary',
  'accent', 'accentSolid', 'accentOnSolid', 'accentContainer',
  'danger', 'dangerContainer', 'success', 'successContainer', 'warning', 'warningContainer',
] as const

interface SourceTheme {
  id: string
  name: string
  appearance: 'light' | 'dark'
  source: { background: string, foreground: string, cursor: string }
  semantic: Record<string, { colorSpace: string, red: number, green: number, blue: number, alpha: number }>
}

const themes: SourceTheme[] = JSON.parse(readFileSync(source, 'utf8'))
const lightIds: string[] = []
const darkIds: string[] = []

function formatChannel(value: number): string {
  if (Math.abs(value) < 1e-9) return '0'
  return Number(value.toFixed(6)).toString().includes('e')
    ? value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
    : String(Number(value.toFixed(6)))
}

const palettes = themes.map(({ id, name, appearance, source: src, semantic }) => {
  if (appearance === 'light') lightIds.push(id)
  else darkIds.push(id)
  const entries = roles.map((role) => {
    const color = semantic[role]
    if (color?.colorSpace !== 'display-p3' || ![color.red, color.green, color.blue, color.alpha].every(Number.isFinite))
      throw new Error(`Invalid Display P3 color for ${id}.${role}`)
    const r = formatChannel(color.red)
    const g = formatChannel(color.green)
    const b = formatChannel(color.blue)
    const a = color.alpha === 1 ? '' : ` / ${formatChannel(color.alpha)}`
    return [role, `color(display-p3 ${r} ${g} ${b}${a})`]
  })
  return {
    id,
    name,
    appearance,
    backgroundHex: src.background,
    foregroundHex: src.foreground,
    cursorHex: src.cursor,
    ...Object.fromEntries(entries),
  }
})

const out = [
  '// Generated from /Applications/Rex.app/Contents/Resources/SuperUI_SuperDesignTokens.bundle/Contents/Resources/themes.json',
  '// All 41 Rex design-token themes (14 light, 27 dark) with Display P3 semantic channels and sRGB source metadata.',
  '',
  `export type DesktopScheme = 'light' | 'dark'`,
  '',
  'export interface RexDesktopPalette {',
  '  readonly id: string',
  '  readonly name: string',
  '  readonly appearance: DesktopScheme',
  '  readonly backgroundHex: string',
  '  readonly foregroundHex: string',
  '  readonly cursorHex: string',
  ...roles.map(role => `  readonly ${role}: string`),
  '}',
  '',
  'export type DesktopLightPaletteId =',
  ...lightIds.map(id => `  | '${id}'`),
  '',
  'export type DesktopDarkPaletteId =',
  ...darkIds.map(id => `  | '${id}'`),
  '',
  'export type DesktopPaletteId = DesktopLightPaletteId | DesktopDarkPaletteId',
  '',
  `export const DESKTOP_PALETTES: readonly RexDesktopPalette[] = ${JSON.stringify(palettes, null, 2)} as const`,
  '',
].join('\n')

writeFileSync(new URL('../packages/stx/src/native/palettes.ts', import.meta.url), out)
console.log(`Updated palettes.ts with ${palettes.length} Rex themes (${lightIds.length} light, ${darkIds.length} dark).`)
