/**
 * Shared interaction baseline for STX apps (#2389).
 *
 * Opt in via `interactions: true` (or an {@link InteractionsConfig} object) in
 * `config/css.ts` or `stx.config.ts`'s inline `css` block, or compose with
 * {@link interactionsPreset}.
 *
 * ## Cascade layering
 *
 * The baseline declares `@layer tc-base, stx-interactions;` and places its
 * rules inside `@layer stx-interactions` with `:where(...)` zero-specificity
 * selectors. That guarantees two properties:
 * 1. The interaction layer sits ABOVE ts-css's `@layer tc-base` preflight
 *    reset (so disabled cursor guards win over reset rules).
 * 2. The interaction layer sits BELOW all unlayered utility classes, shortcuts,
 *    and component styles (so utilities like `transition-none` or
 *    `focus-visible:outline-none` override it without `!important`).
 *
 * ## Easing curve note (`ease-in-out`)
 *
 * The CSS keyword `ease-in-out` (`cubic-bezier(0.42, 0, 0.58, 1)`) differs
 * slightly from Tailwind / ts-css's `ease-in-out` utility
 * (`cubic-bezier(0.4, 0, 0.2, 1)`). By default `--t-interactive` uses
 * `CSS_EASE_IN_OUT` (`'ease-in-out'`). Pass `easing: TAILWIND_EASE_IN_OUT`
 * when you want the CSS token and utility classes to share the exact same
 * cubic-bezier curve.
 *
 * @module interactions
 */

/** Standard CSS `ease-in-out` keyword (`cubic-bezier(0.42, 0, 0.58, 1)`). */
export const CSS_EASE_IN_OUT = 'ease-in-out'

/** Tailwind / ts-css `ease-in-out` utility curve (`cubic-bezier(0.4, 0, 0.2, 1)`). */
export const TAILWIND_EASE_IN_OUT = 'cubic-bezier(0.4, 0, 0.2, 1)'

/** Cascade layer name used for the opt-in interaction baseline. */
export const INTERACTION_LAYER_NAME = 'stx-interactions'

/** Zero-specificity selector matching standard interactive controls. */
export const INTERACTIVE_CONTROL_SELECTOR = ':where(a[href], button, [role="button"], summary, label:has(input), input, select, textarea)'

/**
 * Properties eased by the interaction baseline.
 * Never includes layout-affecting geometry properties such as `width` or `height`.
 */
export const INTERACTIVE_TRANSITION_PROPERTIES = [
  'color',
  'background-color',
  'border-color',
  'text-decoration-color',
  'box-shadow',
  'opacity',
  'translate',
  'scale',
] as const

/**
 * Properties preserved under `@media (prefers-reduced-motion: reduce)`:
 * movement properties (`translate`, `scale`) drop while color and opacity fades remain.
 */
export const REDUCED_MOTION_TRANSITION_PROPERTIES = [
  'color',
  'background-color',
  'border-color',
  'text-decoration-color',
  'box-shadow',
  'opacity',
] as const

/** Built-in link interaction shortcuts registered when `interactions` is enabled. */
export const INTERACTION_SHORTCUTS: Readonly<Record<string, string>> = {
  /** Underline at a 4px offset that fades in on hover over `--t-interactive`. */
  'link-underline': 'underline underline-offset-4 decoration-transparent hover:decoration-current',
  /** Subtle muted link that shifts to primary foreground ink on hover. */
  'link-quiet': 'no-underline text-fg-muted hover:text-fg',
  /** Link that gently dims to 85% opacity on hover. */
  'link-fade': 'hover:opacity-85',
}

export interface InteractionsConfig {
  /** Enable or disable the interaction baseline (default: true when passed as an object). */
  enabled?: boolean
  /** Transition duration token value (default: `'150ms'`). */
  duration?: string
  /**
   * Transition easing token value (default: `'ease-in-out'`).
   *
   * Note: CSS `ease-in-out` is `cubic-bezier(0.42, 0, 0.58, 1)` while the
   * Tailwind/ts-css `ease-in-out` utility emits `cubic-bezier(0.4, 0, 0.2, 1)`.
   * Use {@link CSS_EASE_IN_OUT} or {@link TAILWIND_EASE_IN_OUT} to pick one explicitly.
   */
  easing?: string
  /** `:focus-visible` outline width (default: `'2px'`). */
  focusRingWidth?: string
  /** `:focus-visible` outline color (default: `'var(--stx-accent, currentColor)'`). */
  focusRingColor?: string
  /** `:focus-visible` outline offset (default: `'2px'`). */
  focusRingOffset?: string
  /** Disable hover lift, shadow, transform, and pointer cursor on `:disabled` / `[aria-disabled="true"]` (default: true). */
  disabledGuard?: boolean
  /** Drop movement properties under `@media (prefers-reduced-motion: reduce)` while keeping fades (default: true). */
  reducedMotion?: boolean
  /** Register `link-underline`, `link-quiet`, and `link-fade` shortcuts (default: true). */
  shortcuts?: boolean
}

export type InteractionsOption = boolean | InteractionsConfig

export interface ResolvedInteractionsConfig {
  enabled: boolean
  duration: string
  easing: string
  focusRingWidth: string
  focusRingColor: string
  focusRingOffset: string
  disabledGuard: boolean
  reducedMotion: boolean
  shortcuts: boolean
}

export const DEFAULT_INTERACTIONS_CONFIG: Readonly<ResolvedInteractionsConfig> = {
  enabled: true,
  duration: '150ms',
  easing: CSS_EASE_IN_OUT,
  focusRingWidth: '2px',
  focusRingColor: 'var(--stx-accent, currentColor)',
  focusRingOffset: '2px',
  disabledGuard: true,
  reducedMotion: true,
  shortcuts: true,
}

/** Resolve a boolean or partial config into concrete defaults, or `null` when disabled. */
export function resolveInteractionsConfig(option?: InteractionsOption): ResolvedInteractionsConfig | null {
  if (!option)
    return null
  if (option === true)
    return { ...DEFAULT_INTERACTIONS_CONFIG }
  if (option.enabled === false)
    return null
  return {
    enabled: true,
    duration: option.duration ?? DEFAULT_INTERACTIONS_CONFIG.duration,
    easing: option.easing ?? DEFAULT_INTERACTIONS_CONFIG.easing,
    focusRingWidth: option.focusRingWidth ?? DEFAULT_INTERACTIONS_CONFIG.focusRingWidth,
    focusRingColor: option.focusRingColor ?? DEFAULT_INTERACTIONS_CONFIG.focusRingColor,
    focusRingOffset: option.focusRingOffset ?? DEFAULT_INTERACTIONS_CONFIG.focusRingOffset,
    disabledGuard: option.disabledGuard ?? DEFAULT_INTERACTIONS_CONFIG.disabledGuard,
    reducedMotion: option.reducedMotion ?? DEFAULT_INTERACTIONS_CONFIG.reducedMotion,
    shortcuts: option.shortcuts ?? DEFAULT_INTERACTIONS_CONFIG.shortcuts,
  }
}

/**
 * Generate the `@layer stx-interactions` CSS baseline for interactive controls.
 * Returns an empty string when `option` is falsy or `{ enabled: false }`.
 */
export function interactionBaselineCSS(option?: InteractionsOption): string {
  const cfg = resolveInteractionsConfig(option)
  if (!cfg)
    return ''

  const transitionList = INTERACTIVE_TRANSITION_PROPERTIES
    .map(prop => `${prop} var(--t-interactive)`)
    .join(', ')
  const reducedTransitionList = REDUCED_MOTION_TRANSITION_PROPERTIES
    .map(prop => `${prop} var(--t-interactive)`)
    .join(', ')

  const blocks: string[] = [
    `  html {\n    --t-interactive: ${cfg.duration} ${cfg.easing};\n  }`,
    `  ${INTERACTIVE_CONTROL_SELECTOR} {\n    transition: ${transitionList};\n  }`,
    `  ${INTERACTIVE_CONTROL_SELECTOR}:focus-visible {\n    outline: ${cfg.focusRingWidth} solid ${cfg.focusRingColor};\n    outline-offset: ${cfg.focusRingOffset};\n  }`,
  ]

  if (cfg.disabledGuard) {
    blocks.push(
      `  ${INTERACTIVE_CONTROL_SELECTOR}:where(:disabled, [aria-disabled="true"]) {\n    cursor: default;\n  }`,
      `  ${INTERACTIVE_CONTROL_SELECTOR}:where(:disabled, [aria-disabled="true"]):hover {\n    translate: none;\n    scale: none;\n    transform: none;\n    box-shadow: none;\n  }`,
    )
  }

  if (cfg.reducedMotion) {
    blocks.push(
      `  @media (prefers-reduced-motion: reduce) {\n    ${INTERACTIVE_CONTROL_SELECTOR} {\n      transition: ${reducedTransitionList};\n    }\n  }`,
    )
  }

  return `@layer tc-base, ${INTERACTION_LAYER_NAME};\n@layer ${INTERACTION_LAYER_NAME} {\n${blocks.join('\n')}\n}\n`
}

/**
 * Return the built-in link shortcuts when `interactions` is enabled with
 * `shortcuts !== false`, or an empty object otherwise.
 */
export function interactionShortcuts(option?: InteractionsOption): Record<string, string> {
  const cfg = resolveInteractionsConfig(option)
  if (!cfg || !cfg.shortcuts)
    return {}
  return { ...INTERACTION_SHORTCUTS }
}

/**
 * Composable CSS config preset for `config/css.ts` or `stx.config.ts`.
 *
 * @example
 * ```ts
 * export default {
 *   ...interactionsPreset({ duration: '150ms', easing: 'ease-in-out' }),
 * }
 * ```
 */
export function interactionsPreset(config: InteractionsConfig = {}): { interactions: InteractionsConfig } {
  return { interactions: { enabled: true, ...config } }
}

/**
 * CSS snippet that disables transitions and animations during visual / contrast
 * checks so theme switches settle immediately instead of sampling frame 0 (#2389).
 */
export const FREEZE_TRANSITIONS_CSS = '*, *::before, *::after { transition: none !important; animation: none !important; }'

/**
 * Return {@link FREEZE_TRANSITIONS_CSS} either as raw CSS or wrapped in a
 * `<style>` tag ready to inject into a test page before measuring contrast.
 */
export function freezeTransitionsCss(options: { asStyleTag?: boolean, id?: string } = {}): string {
  if (!options.asStyleTag)
    return FREEZE_TRANSITIONS_CSS
  const attr = options.id ? ` id="${options.id}"` : ' data-stx-freeze-transitions'
  return `<style${attr}>${FREEZE_TRANSITIONS_CSS}</style>`
}

/** Computed style snapshot captured from a control in rest, hover, or focus-visible state. */
export interface InteractionStyleSnapshot {
  color?: string
  backgroundColor?: string
  borderColor?: string
  textDecorationColor?: string
  textDecorationLine?: string
  boxShadow?: string
  opacity?: string
  transform?: string
  translate?: string
  scale?: string
  outlineStyle?: string
  outlineWidth?: string
  outlineColor?: string
  transitionProperty?: string
  transitionDuration?: string
  transitionTimingFunction?: string
  cursor?: string
  disabled?: boolean
}

export type InteractionAuditIssue =
  | 'no-hover-change'
  | 'border-only-hover'
  | 'missing-transition'
  | 'transitions-layout'
  | 'missing-focus-ring'
  | 'disabled-hover-effect'

export interface InteractionAuditOptions {
  /** Expected transition duration in milliseconds (default: 150). Set `false` to skip duration matching. */
  expectedDurationMs?: number | false
  /** Require a visible focus indicator in `focusVisible` (default: true). */
  requireFocusRing?: boolean
}

export interface InteractionAuditResult {
  ok: boolean
  issues: InteractionAuditIssue[]
}

const LAYOUT_TRANSITION_PROPS = new Set(['width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'top', 'right', 'bottom', 'left', 'margin', 'padding'])
const VISUAL_HOVER_KEYS = ['color', 'backgroundColor', 'textDecorationColor', 'textDecorationLine', 'boxShadow', 'opacity', 'transform', 'translate', 'scale'] as const

function parseDurationListMs(value?: string): number[] {
  if (!value)
    return []
  return value.split(',').map((part) => {
    const trimmed = part.trim()
    if (trimmed.endsWith('ms'))
      return Number.parseFloat(trimmed.slice(0, -2))
    if (trimmed.endsWith('s'))
      return Number.parseFloat(trimmed.slice(0, -1)) * 1000
    return Number.NaN
  }).filter(n => Number.isFinite(n))
}

function parsePropertyList(value?: string): string[] {
  if (!value)
    return []
  return value.split(',').map(part => part.trim().toLowerCase()).filter(Boolean)
}

function hasVisibleOutline(snapshot: InteractionStyleSnapshot): boolean {
  const style = (snapshot.outlineStyle || '').trim().toLowerCase()
  const width = Number.parseFloat(snapshot.outlineWidth || '0')
  return Boolean(style && style !== 'none' && width > 0)
}

/**
 * Audit a control's rest, hover, and focus-visible computed-style snapshots
 * against the shared interaction contract (#2389).
 */
export function auditInteractionSnapshot(
  rest: InteractionStyleSnapshot,
  hover?: InteractionStyleSnapshot,
  focusVisible?: InteractionStyleSnapshot,
  options: InteractionAuditOptions = {},
): InteractionAuditResult {
  const issues: InteractionAuditIssue[] = []
  const isDisabled = rest.disabled === true || hover?.disabled === true

  const props = parsePropertyList(rest.transitionProperty)
  const durations = parseDurationListMs(rest.transitionDuration)
  if (props.some(p => LAYOUT_TRANSITION_PROPS.has(p)))
    issues.push('transitions-layout')

  if (isDisabled) {
    if (hover) {
      const changed = (['backgroundColor', 'boxShadow', 'transform', 'translate', 'scale'] as const)
        .some(key => hover[key] !== undefined && hover[key] !== rest[key])
      if (changed || hover.cursor === 'pointer')
        issues.push('disabled-hover-effect')
    }
    return { ok: issues.length === 0, issues }
  }

  const expectedMs = options.expectedDurationMs === undefined ? 150 : options.expectedDurationMs
  const hasActiveTransition = props.length > 0 && !props.every(p => p === 'none') && durations.some(d => d > 0)
  if (!hasActiveTransition || (expectedMs !== false && !durations.some(d => Math.abs(d - expectedMs) < 1)))
    issues.push('missing-transition')

  if (hover) {
    const nonBorderChanged = VISUAL_HOVER_KEYS.some(key => hover[key] !== undefined && hover[key] !== rest[key])
    const borderChanged = hover.borderColor !== undefined && hover.borderColor !== rest.borderColor
    if (!nonBorderChanged && !borderChanged)
      issues.push('no-hover-change')
    else if (!nonBorderChanged && borderChanged)
      issues.push('border-only-hover')
  }

  if (options.requireFocusRing !== false && focusVisible) {
    const ringChanged = hasVisibleOutline(focusVisible)
      || (focusVisible.boxShadow !== undefined && focusVisible.boxShadow !== 'none' && focusVisible.boxShadow !== rest.boxShadow)
    if (!ringChanged)
      issues.push('missing-focus-ring')
  }

  return { ok: issues.length === 0, issues }
}
