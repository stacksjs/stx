/**
 * The generated Mac theme and the shared stylesheet every control uses.
 */
import { describe, expect, it } from 'bun:test'
import { Glob } from 'bun'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { MAC_DARK, MAC_LIGHT, MAC_METRICS, macThemeCss } from '../src/utils/mac-theme'

const SRC = resolve(import.meta.dir, '../src')
const THEME = resolve(SRC, 'theme/macos.css')
const components = [...new Glob('**/*.stx').scanSync({ cwd: SRC })].sort()
const sourceOf = (file: string): string => readFileSync(resolve(SRC, file), 'utf8')
const usesTheme = (source: string): boolean => /var\(--stx-mac-/.test(source)

describe('the Mac theme', () => {
  it('has a dark value for every colour and no others', () => {
    expect(Object.keys(MAC_DARK).sort()).toEqual(Object.keys(MAC_LIGHT).sort())
  })

  it('writes every token once per mode, at no specificity', () => {
    const css = macThemeCss()

    for (const name of [...Object.keys(MAC_LIGHT), ...Object.keys(MAC_METRICS)])
      expect(css).toContain(`  --stx-mac-${name}: `)
    expect(css.startsWith(':where(:root) {')).toBe(true)
    expect(css).toContain(':where(.dark) {')
    // Dark follows the class the role tokens follow, never the system alone:
    // a control must not go dark on a page that stayed light.
    expect(css).not.toContain('prefers-color-scheme')
  })

  it('takes its accent from the library accent', () => {
    expect(MAC_LIGHT.accent).toBe('var(--stx-accent, rgb(0, 122, 255))')
    expect(MAC_DARK.accent).toBe('var(--stx-accent, #0a84ff)')
  })

  it('draws a hairline a display can show, and firmer lines when asked for contrast', () => {
    const css = macThemeCss()

    expect(css).toContain('@media (max-resolution: 1.5dppx)')
    expect(css).toContain('@media (prefers-contrast: more)')
  })

  it('ships the generated theme', () => {
    expect(readFileSync(THEME, 'utf8').trim()).toBe(macThemeCss().trim())
  })
})

describe('components drawn with it', () => {
  const themed = components.filter(file => usesTheme(sourceOf(file)))

  it('exist', () => {
    expect(themed.length).toBeGreaterThan(0)
  })

  for (const file of themed) {
    it(`${file} loads the shared theme from its component path`, () => {
      const stylesheet = /<style\b[^>]*\bsrc="([^"]+\/theme\/macos\.css)"/.exec(sourceOf(file))?.[1]
      expect(stylesheet && resolve(SRC, dirname(file), stylesheet)).toBe(THEME)
    })
  }
})
