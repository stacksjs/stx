import { bodyCloseIndex, insertBeforeHeadClose } from '../document-tags'
/**
 * CSS Scoping for Web Components
 *
 * Provides utilities for scoping CSS styles to specific components
 * to prevent style leakage in Shadow DOM and for component isolation.
 */

/**
 * Parsed CSS rule representation
 */
interface CssRule {
  selector: string
  declarations: string
}

/**
 * Options for CSS scoping
 */
export interface CssScopingOptions {
  /** Prefix to add to selectors */
  prefix?: string
  /** Whether to preserve :host selectors */
  preserveHost?: boolean
  /** Whether to scope keyframe names */
  scopeKeyframes?: boolean
  /** Whether to scope CSS custom properties */
  scopeCustomProperties?: boolean
}

/**
 * Generate a unique component ID based on hash
 */
export function generateComponentId(componentName: string, salt: string = ''): string {
  const input = `${componentName}${salt}`
  let hash = 0

  for (let i = 0; i < input.length; i++) {
    const char = input.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash // Convert to 32-bit integer
  }

  return `stx-${Math.abs(hash).toString(36)}`
}

/**
 * Scope CSS to a specific component
 *
 * @param css - Raw CSS string
 * @param componentId - Unique component identifier
 * @param options - Scoping options
 * @returns Scoped CSS string
 *
 * @example
 * ```typescript
 * const scoped = scopeCss('.button { color: red; }', 'stx-abc123')
 * // Returns: '.stx-abc123 .button { color: red; }'
 * ```
 */
export function scopeCss(
  css: string,
  componentId: string,
  options: CssScopingOptions = {},
): string {
  const {
    prefix = '',
    preserveHost = true,
    scopeKeyframes = true,
    scopeCustomProperties = false,
  } = options

  if (!css.trim()) {
    return ''
  }

  // Parse CSS rules
  const rules = parseCssRules(css)
  const scopedRules: string[] = []
  const keyframeMap = new Map<string, string>()

  // First pass: collect keyframe names for renaming
  const keyframeReplacements: Array<{ regex: RegExp, scoped: string }> = []
  if (scopeKeyframes) {
    for (const rule of rules) {
      const keyframeMatch = rule.selector.match(/@keyframes\s+([a-z_-][a-z0-9_-]*)/i)
      if (keyframeMatch) {
        const originalName = keyframeMatch[1]
        const scopedName = `${componentId}_${originalName}`
        keyframeMap.set(originalName, scopedName)
        keyframeReplacements.push({
          regex: new RegExp(`\\b${originalName}\\b`, 'g'),
          scoped: scopedName,
        })
      }
    }
  }

  // Second pass: scope rules
  for (const rule of rules) {
    const scopedRule = scopeRule(rule, componentId, prefix, preserveHost, keyframeMap, keyframeReplacements, scopeCustomProperties)
    scopedRules.push(scopedRule)
  }

  return scopedRules.join('\n\n')
}

/**
 * Parse CSS into individual rules
 */
function parseCssRules(css: string): CssRule[] {
  const rules: CssRule[] = []

  // Remove CSS comments
  const cleanCss = css.includes('/*') ? css.replace(/\/\*[\s\S]*?\*\//g, '') : css

  // Handle @-rules and regular rules using slice offsets instead of char-by-char concatenation
  let depth = 0
  let blockStart = 0
  let inAtRule = false
  const len = cleanCss.length

  for (let i = 0; i < len; i++) {
    const code = cleanCss.charCodeAt(i)

    if (code === 64 && depth === 0) { // '@'
      inAtRule = true
      blockStart = i
    }
    else if (code === 123) { // '{'
      depth++
    }
    else if (code === 125) { // '}'
      depth--

      if (depth === 0) {
        if (inAtRule) {
          // End of @-rule block
          const atRuleContent = cleanCss.slice(blockStart, i + 1)
          const atRuleMatch = atRuleContent.match(/@([a-z-]+)\s*([^{]*)\{([\s\S]*)\}/i)

          if (atRuleMatch) {
            const [, atName, atParams, innerContent] = atRuleMatch

            if (atName === 'keyframes') {
              rules.push({
                selector: `@keyframes ${atParams.trim()}`,
                declarations: innerContent.trim(),
              })
            }
            else if (atName === 'media' || atName === 'supports' || atName === 'container') {
              // Recursively parse nested rules
              const nestedRules = parseCssRules(innerContent)
              rules.push({
                selector: `@${atName} ${atParams.trim()}`,
                declarations: nestedRules.map(r => `${r.selector} { ${r.declarations} }`).join('\n'),
              })
            }
            else {
              // Other @-rules (e.g. @font-face has no params)
              const trimmedParams = atParams.trim()
              rules.push({
                selector: trimmedParams ? `@${atName} ${trimmedParams}` : `@${atName}`,
                declarations: innerContent.trim(),
              })
            }
          }

          inAtRule = false
          blockStart = i + 1
        }
        else {
          // End of regular rule
          const currentRule = cleanCss.slice(blockStart, i + 1)
          if (currentRule.trim()) {
            const ruleMatch = currentRule.match(/([^{]+)\{([^}]*)\}/)

            if (ruleMatch) {
              rules.push({
                selector: ruleMatch[1].trim(),
                declarations: ruleMatch[2].trim(),
              })
            }
          }
          blockStart = i + 1
        }
      }
    }
  }

  return rules
}

/**
 * Scope an individual CSS rule
 */
function scopeRule(
  rule: CssRule,
  componentId: string,
  prefix: string,
  preserveHost: boolean,
  keyframeMap: Map<string, string>,
  keyframeReplacements: readonly { regex: RegExp, scoped: string }[],
  scopeCustomProperties: boolean,
): string {
  const { selector, declarations } = rule

  // Handle @-rules
  if (selector.startsWith('@')) {
    if (selector.startsWith('@keyframes')) {
      const keyframeName = selector.replace('@keyframes ', '').trim()
      const scopedName = keyframeMap.get(keyframeName) || keyframeName
      return `@keyframes ${scopedName} { ${declarations} }`
    }

    if (selector.startsWith('@media') || selector.startsWith('@supports') || selector.startsWith('@container')) {
      // Recursively scope nested rules
      const nestedRules = parseCssRules(declarations)
      const scopedNested = nestedRules
        .map(r => scopeRule(r, componentId, prefix, preserveHost, keyframeMap, keyframeReplacements, scopeCustomProperties))
        .join('\n  ')
      return `${selector} {\n  ${scopedNested}\n}`
    }

    // Return other @-rules unchanged
    return `${selector} { ${declarations} }`
  }

  // Scope regular selectors
  const scopedSelector = scopeSelector(selector, componentId, prefix, preserveHost)

  // Process declarations for keyframe and custom property references
  let processedDeclarations = declarations

  // Replace keyframe references using precompiled patterns
  for (let i = 0; i < keyframeReplacements.length; i++) {
    const { regex, scoped } = keyframeReplacements[i]
    processedDeclarations = processedDeclarations.replace(regex, scoped)
  }

  // Optionally scope custom properties
  if (scopeCustomProperties) {
    processedDeclarations = processedDeclarations.replace(
      /--([a-z-]+)/gi,
      `--${componentId}-$1`,
    )
  }

  return `${scopedSelector} { ${processedDeclarations} }`
}

/**
 * Scope a CSS selector
 */
function scopeSelector(
  selector: string,
  componentId: string,
  prefix: string,
  preserveHost: boolean,
): string {
  // Split compound selectors
  const selectors = selector.split(',').map(s => s.trim())
  const scopedSelectors: string[] = []

  for (const sel of selectors) {
    // Handle :host pseudo-class
    if (sel.startsWith(':host')) {
      if (preserveHost) {
        scopedSelectors.push(sel)
      }
      else {
        // Replace :host and :host(<selector>) with valid compound component selectors
        const hostReplacement = sel.replace(/:host(?:\(([^)]*)\))?/, (_match, inner?: string) => {
          if (!inner)
            return `.${componentId}`
          const parts = inner.split(',').map(p => `.${componentId}${p.trim()}`)
          return parts.length === 1 ? parts[0] : `:is(${parts.join(', ')})`
        })
        scopedSelectors.push(hostReplacement)
      }
      continue
    }

    // Handle ::slotted pseudo-element
    if (sel.includes('::slotted')) {
      scopedSelectors.push(sel)
      continue
    }

    // Handle :root
    if (sel === ':root') {
      scopedSelectors.push(`:root .${componentId}`)
      continue
    }

    // Scope regular selectors.
    //
    // Two forms are emitted, because the scope marker sits on every element
    // the component renders — including its ROOT:
    //
    //   `.id sel`  matches anything inside the component, so a rule keeps
    //              working when it targets markup a CHILD component rendered
    //              (children carry their own marker, not this one).
    //   `sel.id`   matches when the subject IS the component root. Without
    //              it a rule like `[data-state="on"] .row` can never fire for
    //              state the component keeps on its own root element, since
    //              the root cannot also be its own ancestor.
    //
    // Both carry identical specificity and identical declarations, so an
    // element matched by both is unaffected.
    const fullPrefix = prefix ? `${prefix} .${componentId}` : `.${componentId}`
    scopedSelectors.push(`${fullPrefix} ${sel}`)
    const rootScoped = scopeFirstCompound(sel, componentId)
    if (rootScoped)
      scopedSelectors.push(prefix ? `${prefix} ${rootScoped}` : rootScoped)
  }

  return scopedSelectors.join(', ')
}

/**
 * Attach the scope marker to a selector's FIRST compound, so the component's
 * own root element can be the thing the selector starts from.
 *
 * The marker goes before any pseudo-class or pseudo-element in that compound
 * (`.rim::after` becomes `.rim.id::after`, never the invalid `.rim::after.id`)
 * and combinator scanning ignores anything inside `[...]` or `(...)`.
 *
 * Returns an empty string for selectors that have no element to attach to.
 */
function scopeFirstCompound(selector: string, componentId: string): string {
  let depth = 0
  let end = selector.length
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '[' || ch === '(') depth++
    else if (ch === ']' || ch === ')') depth--
    else if (depth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) {
      end = i
      break
    }
  }

  const compound = selector.slice(0, end)
  const rest = selector.slice(end)
  if (!compound)
    return ''

  // Insert before the first pseudo — a pseudo-element must stay last.
  let insertAt = compound.length
  let pdepth = 0
  for (let i = 0; i < compound.length; i++) {
    const ch = compound[i]
    if (ch === '[' || ch === '(') pdepth++
    else if (ch === ']' || ch === ')') pdepth--
    else if (depth === 0 && pdepth === 0 && ch === ':') {
      insertAt = i
      break
    }
  }

  return `${compound.slice(0, insertAt)}.${componentId}${compound.slice(insertAt)}${rest}`
}

/**
 * Extract CSS from a template
 *
 * @param template - The template string
 * @returns Object with CSS content and template without style tags
 */
export function extractStyleFromTemplate(template: string): {
  css: string
  templateWithoutStyle: string
} {
  const styleMatch = template.match(/<style\b[^>]*>([\s\S]*?)<\/style>/i)
  const css = styleMatch ? styleMatch[1] : ''
  const templateWithoutStyle = styleMatch
    ? template.replace(/<style\b[^>]*>[\s\S]*?<\/style>/i, '')
    : template

  return { css, templateWithoutStyle }
}

/**
 * Inject scoped CSS into a template
 *
 * @param template - The template string
 * @param scopedCss - The scoped CSS to inject
 * @param position - Where to inject: 'head', 'body-start', 'body-end'
 * @returns Template with injected CSS
 */
export function injectScopedCss(
  template: string,
  scopedCss: string,
  position: 'head' | 'body-start' | 'body-end' = 'head',
): string {
  if (!scopedCss.trim()) {
    return template
  }

  const styleTag = `<style data-stx-scoped>\n${scopedCss}\n</style>`

  switch (position) {
    case 'head':
      if (template.includes('</head>')) {
        return insertBeforeHeadClose(template, styleTag)
      }
      return styleTag + template

    case 'body-start':
      if (template.includes('<body')) {
        return template.replace(/(<body[^>]*>)/, `$1\n${styleTag}`)
      }
      return styleTag + template

    case 'body-end': {
      const csBodyIdx = bodyCloseIndex(template)
      if (csBodyIdx !== -1) {
        return template.slice(0, csBodyIdx) + styleTag + '\n' + template.slice(csBodyIdx)
      }
      return template + styleTag
    }

    default:
      return template
  }
}

/**
 * Generate CSS for Shadow DOM encapsulation
 *
 * @param css - Raw CSS
 * @returns CSS suitable for Shadow DOM
 */
export function generateShadowDomCss(css: string): string {
  // For Shadow DOM, we don't need to scope selectors
  // but we should handle :host properly
  return css.trim()
}
