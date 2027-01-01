/**
 * One merge for the css config, used by every render path.
 *
 * There were two, and they disagreed (stacksjs/stx#1867). The dev-server path
 * read only `theme.extend` and pinned the result after the user spread, so a
 * project writing `theme: { colors: { … } }` the Tailwind-classic way lost its
 * entire theme with no error and no warning. The serve path shallow-spread the
 * same key instead, so there the user's `colors` replaced the whole stock
 * palette — the opposite failure, from the same config file, decided by which
 * binary rendered the page. It also read only `safelist`, `shortcuts` and
 * `theme`, dropping `darkMode`, `preflights`, `cssVariables`, `rules`,
 * `blocklist` and `variants` entirely.
 *
 * ## Why theme keys merge instead of replacing
 *
 * Tailwind treats a non-`extend` `theme.colors` as a replacement for the
 * default palette. That semantic depends on generation being driven by
 * globbing source files: an unused default color costs bytes, so dropping the
 * stock palette is the point.
 *
 * Here it is driven by scanning the rendered page — a color nothing references
 * generates nothing, so carrying the base palette along is free. Replacement
 * would mean adding one token to `theme.colors` silently kills `bg-red-500`
 * everywhere, which is a far worse failure than an unused key costing nothing.
 * So base and user theme keys deep-merge, and `extend` is passed through
 * untouched for CSSGenerator to apply on top.
 *
 * @module ts-css-config
 */

import type { InteractionsOption } from './interactions'
import { interactionBaselineCSS, interactionShortcuts } from './interactions'
import type { ThemeRoleOverrides } from './theme-tokens'
import { densityFontSizes, densitySpacing, densityTokenCSS, semanticColors, semanticTokenCSS, shapeRadii, shapeTokenCSS, unknownRoleNames } from './theme-tokens'

type Dict = Record<string, any>

function isPlainObject(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Deep-merge `source` over `target`, recursing into plain objects only.
 *
 * Arrays replace rather than concatenate — a theme's `fontFamily: ['Inter',
 * 'sans-serif']` is a complete stack, not an addition to one.
 */
export function deepMergeThemes(target: Dict, source: Dict): Dict {
  const out: Dict = { ...target }
  for (const [key, value] of Object.entries(source)) {
    out[key] = isPlainObject(value) && isPlainObject(out[key])
      ? deepMergeThemes(out[key], value)
      : value
  }
  return out
}

export interface MergedCssConfig {
  /** Ready to hand to `new CSSGenerator(...)`. */
  config: Dict
  /** Merged safelist, also needed by callers to pre-generate those classes. */
  safelist: string[]
  /** Merged shortcuts, needed by callers that emit grouped shortcut rules. */
  shortcuts: Record<string, string>
  /** Honours the user's `preflight` key (default true). */
  includePreflight: boolean
  /** Honours the user's `minify` key (default false). */
  minify: boolean
  /**
   * The `:root` / `.dark` declarations backing the role tokens (#1930).
   *
   * Returned rather than folded into `preflights` because a project can set
   * `preflight: false`, and the tokens are not preflight — they are the values
   * the generated utilities resolve against. Callers prepend this to the CSS
   * they emit.
   *
   * Missing it degrades rather than breaks: every token carries its light value
   * as the `var()` fallback, so light mode stays correct and dark mode reverts
   * to the light colour.
   */
  tokenCSS: string
  /**
   * Opt-in `@layer stx-interactions` baseline CSS emitted when
   * `interactions: true` (or an {@link InteractionsConfig} object) is set (#2389).
   * Also folded into {@link tokenCSS} so every render path emits it automatically.
   */
  interactionsCSS: string
  /**
   * Names under `roles`, `shapes` or `density` that stx has no token for,
   * as `roles.brand`. Callers warn about these.
   */
  unknownRoles: string[]
  /**
   * The project's `fonts` (Google families, self-hosted `@font-face` rules),
   * kept out of `config`: render them once with {@link renderFontCSS} and put
   * them first. Every generator reads `fonts` and writes them at the top of
   * its own output, so a sheet built from two generators (shortcuts, then
   * utilities) carried each `@font-face` twice, and the role tokens
   * prepended ahead of it left a Google `@import` behind a rule, where
   * browsers ignore it.
   */
  fonts?: Dict
}

/** The engine's generator, as far as rendering font rules needs it. */
type FontRenderer = new (config: any) => { toCSS: (includePreflight: boolean, minify: boolean) => string }

/**
 * The sheet's web-font CSS, rendered by the engine from `merged.fonts`, or
 * `''` when the project declares none. A generator that is asked for no
 * classes, no preflight and no CSS variables writes only its fonts. Callers
 * put this at the very top of the stylesheet, before the role tokens.
 */
export function renderFontCSS(Generator: FontRenderer, merged: MergedCssConfig): string {
  if (!merged.fonts)
    return ''
  const css = new Generator({ ...merged.config, fonts: merged.fonts, cssVariables: false }).toCSS(false, merged.minify)
  return css && !merged.minify ? `${css}\n` : css
}

/**
 * Merge a project's css config over the package defaults.
 *
 * `content` and `output` are stx-owned and pinned last: classes come from
 * scanning the rendered page, not from globbing, and the CSS is returned rather
 * than written to disk (#1822).
 */
export function mergeCssConfig(base: Dict = {}, user: Dict = {}): MergedCssConfig {
  const baseTheme: Dict = base.theme || {}
  const userTheme: Dict = user.theme || {}

  // `extend` is CSSGenerator's own concern — it deep-merges that on top of the
  // resolved theme. Everything else merges here.
  const { extend: userExtend, ...userThemeKeys } = userTheme
  const { extend: baseExtend, ...baseThemeKeys } = baseTheme

  /*
   * Role tokens go in as BASE colours (#1930).
   *
   * Base, so the user's `theme.colors` still merges over them and an app can
   * redefine `accent` outright. And base rather than an opt-in preset, because a
   * component that says `text-fg-muted` has to resolve in every app — shipping
   * the vocabulary separately from the components that use it would mean
   * adopting the library silently required a config change.
   *
   * Purely additive: these are new names, so no existing utility changes and no
   * opacity modifier on an existing palette colour becomes `color-mix()`.
   */
  const basePalette = (baseThemeKeys.colors || {}) as Dict
  baseThemeKeys.colors = { ...basePalette, ...semanticColors(basePalette) }

  /*
   * Shape roles go in the same way, for the same reason.
   *
   * A radius is as unthemeable from a call site as a colour was: `rounded-md`
   * and `rounded-full` have equal specificity, so `className` cannot win
   * reliably. These are new names in `theme.borderRadius`, so nothing existing
   * changes (#1993).
   */
  const baseRadii = (baseThemeKeys.borderRadius || {}) as Dict
  baseThemeKeys.borderRadius = { ...baseRadii, ...shapeRadii() }

  /*
   * Density roles too: `py-2` against an app's `py-1.5` is the same
   * equal-specificity tie, so padding and type size need names a variable can
   * move. New names in `theme.spacing` and `theme.fontSize` — `px-4` and
   * `text-base` keep compiling to the values they always did (#1993).
   */
  const baseSpacing = (baseThemeKeys.spacing || {}) as Dict
  baseThemeKeys.spacing = { ...baseSpacing, ...densitySpacing() }
  const baseFontSizes = (baseThemeKeys.fontSize || {}) as Dict
  baseThemeKeys.fontSize = { ...baseFontSizes, ...densityFontSizes() }

  const theme: Dict = deepMergeThemes(baseThemeKeys, userThemeKeys)
  const extend = deepMergeThemes(baseExtend || {}, userExtend || {})
  if (Object.keys(extend).length > 0)
    theme.extend = extend

  const safelist: string[] = [
    ...(base.safelist || []),
    ...(user.safelist || []),
  ]

  const interactionsOption = (user.interactions !== undefined ? user.interactions : base.interactions) as InteractionsOption | undefined
  const interactionsCSS = interactionBaselineCSS(interactionsOption)
  const builtInInteractionShortcuts = interactionShortcuts(interactionsOption)

  const shortcuts: Record<string, string> = {
    ...builtInInteractionShortcuts,
    ...(base.shortcuts || {}),
    ...(user.shortcuts || {}),
  }

  // Additive by nature: silently dropping the built-in layer because a project
  // added one font-face rule loses the whole base (#1822).
  const preflights = [
    ...(base.preflights || []),
    ...(user.preflights || []),
  ]

  const { fonts: baseFonts, interactions: _baseInteractions, ...baseRest } = base
  /*
   * `roles`, `shapes`, `density`, and `interactions` are stx's to read, not the
   * engine's, so they stay out of `config`, and colour answers resolve against
   * the MERGED palette: an app can answer `accent` with a family it defines itself.
   */
  const { fonts: userFonts, roles, shapes, density, interactions: _userInteractions, ...userRest } = user
  const overrides: ThemeRoleOverrides = { roles, shapes, density }
  const fonts = (userFonts ?? baseFonts) as Dict | undefined

  const config: Dict = {
    ...baseRest,
    ...userRest,
    theme,
    safelist,
    shortcuts,
    ...(preflights.length > 0 ? { preflights } : {}),
    content: [],
    output: '',
  }

  const isProduction = process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production'

  return {
    config,
    safelist,
    shortcuts,
    includePreflight: user.preflight !== false,
    minify: typeof user.minify === 'boolean' ? user.minify : isProduction,
    /*
     * Colour roles, then shape, then density, then the opt-in interaction
     * baseline layer (#2389). Neither shape nor density has a `.dark`
     * counterpart, and the interaction baseline sits inside
     * `@layer stx-interactions` after `@layer tc-base` and below all unlayered
     * utilities.
     */
    tokenCSS: semanticTokenCSS({ ...basePalette, ...(theme.colors as Dict) }, roles) + shapeTokenCSS(shapes) + densityTokenCSS(density) + interactionsCSS,
    interactionsCSS,
    unknownRoles: unknownRoleNames(overrides),
    ...(fonts ? { fonts } : {}),
  }
}
