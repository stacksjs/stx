import type { STXStyle } from './ir'
import { parseGridTrackList } from './grid-position'
import { createStyleVariables, type NativeStyleVariables } from './style-variables'

export interface NativeStyleContext {
  inheritedVariables?: NativeStyleVariables
  onVariables?: (variables: NativeStyleVariables) => void
}

/**
 * CSS flex containers default to row; native stacks default to column.
 * Apply only after all authored style layers have been combined: adding a
 * default to an inline display declaration would override a class direction.
 * Views without an explicit flex display retain the native stack default.
 */
export function applyNativeLayoutDefaults(style: STXStyle): STXStyle {
  if (style.display === 'flex' && style.flexDirection == null)
    return { ...style, flexDirection: 'row' }
  return style
}

/** Every property `STXStyle` declares, for inline `style=""` translation. */
const STYLE_KEYS = new Set([
  'display', 'gridColumns', 'gridRows', 'gridColumnTracks', 'gridRowTracks',
  'gridTemplateColumns', 'gridTemplateRows', 'gridAutoRows',
  'gridColumn', 'gridRow', 'gridColumnStart', 'gridColumnEnd', 'gridColumnSpan',
  'gridRowStart', 'gridRowEnd', 'gridRowSpan', 'justifyItems', 'placeSelf',
  'backdropBlur', 'material', 'focusScale', 'focusBorderColor', 'focusBorderWidth',
  'focusShadowRadius', 'focusShadowOpacity',
  'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'flexDirection', 'flexWrap',
  'order', 'justifyContent', 'alignItems', 'alignSelf', 'alignContent', 'position', 'top', 'right',
  'bottom', 'left', 'zIndex', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight',
  'maxHeight', 'aspectRatio', 'margin', 'marginTop', 'marginRight', 'marginBottom',
  'marginLeft', 'marginHorizontal', 'marginVertical', 'padding', 'paddingTop',
  'paddingRight', 'paddingBottom', 'paddingLeft', 'paddingHorizontal', 'paddingVertical',
  'gap', 'rowGap', 'columnGap', 'borderWidth', 'borderTopWidth', 'borderRightWidth',
  'borderBottomWidth', 'borderLeftWidth', 'borderColor', 'borderTopColor',
  'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'borderRadius',
  'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius',
  'borderBottomRightRadius', 'borderStyle', 'backgroundColor', 'backgroundImage',
  'opacity', 'shadowColor', 'shadowOffset', 'shadowOpacity', 'shadowRadius', 'elevation',
  'color', 'fontSize', 'fontWeight', 'fontStyle', 'fontFamily', 'lineHeight',
  'letterSpacing', 'textAlign', 'textDecorationLine', 'textDecorationColor',
  'textTransform', 'resizeMode', 'objectFit', 'objectPosition', 'tintColor', 'transform', 'overflow', 'pointerEvents',
  'fill', 'stroke', 'strokeWidth',
  'gradientDirection', 'gradientFrom', 'gradientVia', 'gradientTo',
])

/**
 * Style properties the IR declares as a bare number.
 *
 * Emitting a string into one of these is not a dropped property, it is a
 * dropped screen: iOS reads them as `CGFloat?`, and Swift's synthesised
 * decoder fails the WHOLE document on a type mismatch. Verified against the
 * renderer's own structs -- `{"style":{"bottom":"max(env(...), 12px)"}}`
 * returns typeMismatch and nothing renders. `null` is harmless by comparison.
 */
const NUMERIC_STYLE_KEYS = new Set([
  'gridColumns', 'gridRows', 'gridAutoRows',
  'gridColumnStart', 'gridColumnEnd', 'gridColumnSpan', 'gridRowStart', 'gridRowEnd', 'gridRowSpan',
  'backdropBlur', 'focusScale', 'focusBorderWidth', 'focusShadowRadius', 'focusShadowOpacity',
  'flex', 'flexGrow', 'flexShrink', 'order', 'zIndex', 'aspectRatio',
  'gap', 'rowGap', 'columnGap',
  'borderWidth', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius',
  'borderBottomRightRadius', 'opacity', 'shadowOpacity', 'shadowRadius', 'elevation',
  'fontSize', 'lineHeight', 'letterSpacing', 'strokeWidth',
])

/**
 * Properties the IR declares as `number | string`, where the string form is a
 * percentage and nothing else. A CSS function like `max(env(...), 12px)` is
 * not a dimension any renderer can read, so it is reported and dropped.
 */
const DIMENSION_STYLE_KEYS = new Set([
  'top', 'right', 'bottom', 'left', 'width', 'height', 'minWidth', 'maxWidth',
  'minHeight', 'maxHeight', 'flexBasis',
  'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'marginHorizontal', 'marginVertical',
  'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'paddingHorizontal', 'paddingVertical',
])

export interface NativeStyleDiagnostic {
  kind: 'unknown-style' | 'non-numeric-style'
  name: string
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
const LENGTH = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|rem|em)?$/i
const ANGLE_TRANSFORMS = new Set(['rotate', 'rotateX', 'rotateY', 'rotateZ', 'skewX', 'skewY'])
const NUMBER_TRANSFORMS = new Set(['perspective', 'scale', 'scaleX', 'scaleY', 'translateX', 'translateY'])

function numericValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const match = LENGTH.exec(value)
  return match ? Number(match[1]) * (/^r?em$/i.test(match[2] || '') ? 16 : 1) : value
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function structuredStyle(property: string, value: unknown): unknown {
  if (property === 'shadowOffset' && value && typeof value === 'object' && !Array.isArray(value)) {
    const { width, height } = value as Record<string, unknown>
    return finite(width) && finite(height) ? { width, height } : undefined
  }
  if (property === 'transform' && Array.isArray(value)) {
    const steps: Record<string, unknown>[] = []
    for (const step of value) {
      if (!step || typeof step !== 'object' || Array.isArray(step) || Object.keys(step).length !== 1)
        return undefined
      const [key, raw] = Object.entries(step)[0]
      if (NUMBER_TRANSFORMS.has(key) && finite(raw))
        steps.push({ [key]: raw })
      else if (ANGLE_TRANSFORMS.has(key) && typeof raw === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad)$/.test(raw))
        steps.push({ [key]: raw })
      else return undefined
    }
    return steps
  }
  return undefined
}

/** Split declarations without cutting quoted strings or function arguments. */
function declarations(css: string): Array<[string, string]> {
  const result: Array<[string, string]> = []
  let start = 0
  let depth = 0
  let quote = ''
  for (let i = 0; i <= css.length; i++) {
    const char = css[i]
    if (char === '\\') { i++; continue }
    if (quote) {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '(') depth++
    if (char === ')') depth = Math.max(0, depth - 1)
    if (i !== css.length && (char !== ';' || depth)) continue
    const declaration = css.slice(start, i)
    const colon = declaration.indexOf(':')
    if (colon !== -1)
      result.push([declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()])
    start = i + 1
  }
  return result
}

/**
 * The same style boundary for compiled HTML and reactive native bindings.
 * Pure JS: callers decode HTML entities only at the HTML boundary.
 * Unsupported values are reported and omitted, never sent to numeric host fields.
 */
/**
 * A style attribute's text, taken apart once: a node's inline style is read
 * at every resolve of every copy of it, and the attempt to read CSS text as
 * JSON throws, which an interpreter pays dearly for. Callers only read the
 * entries.
 */
const textEntries = new Map<string, Array<[string, unknown]>>()

function styleEntries(input: unknown, report: (diagnostic: NativeStyleDiagnostic) => void): Array<[string, unknown]> {
  if (typeof input === 'string') {
    const known = textEntries.get(input)
    if (known) return known
    const entries = textStyleEntries(input, report)
    if (entries) {
      if (textEntries.size >= 2000) textEntries.clear()
      textEntries.set(input, entries)
      return entries
    }
    return []
  }
  return objectStyleEntries(input, report)
}

/** The entries of a style's text, or null when it holds no style object or declarations (after reporting). */
function textStyleEntries(text: string, report: (diagnostic: NativeStyleDiagnostic) => void): Array<[string, unknown]> | null {
  let input: unknown = text.trim()
  if (!input) return []
  try { input = JSON.parse(input as string) }
  catch { /* CSS text, not a serialized style object. */ }
  if (typeof input === 'string') return declarations(input)
  if (input && typeof input === 'object' && !Array.isArray(input)) return Object.entries(input)
  if (input != null && input !== false) report({ kind: 'non-numeric-style', name: 'style' })
  return null
}

function objectStyleEntries(input: unknown, report: (diagnostic: NativeStyleDiagnostic) => void): Array<[string, unknown]> {
  let entries: Array<[string, unknown]>
  if (typeof input === 'string') {
    input = input.trim()
    if (!input) return []
    try { input = JSON.parse(input as string) }
    catch { /* CSS text, not a serialized style object. */ }
  }
  if (typeof input === 'string') entries = declarations(input)
  else if (input && typeof input === 'object' && !Array.isArray(input)) entries = Object.entries(input)
  else {
    if (input != null && input !== false) report({ kind: 'non-numeric-style', name: 'style' })
    return []
  }
  return entries
}

export function parseNativeStyle(input: unknown, report: (diagnostic: NativeStyleDiagnostic) => void = () => {}, context: NativeStyleContext = {}): STXStyle {
  const entries = styleEntries(input, report)
  const variables = createStyleVariables(entries, context.inheritedVariables)
  context.onVariables?.(variables.computed())
  return parseEntries(entries, variables, report)
}

/** Resolve all same-element variable declarations before evaluating any style layer. */
const NO_STYLE_VARIABLES: NativeStyleVariables = new Map()

export function parseNativeStyleLayers(inputs: unknown[], inheritedVariables: NativeStyleVariables | undefined, report: (diagnostic: NativeStyleDiagnostic) => void): { variables: NativeStyleVariables, styles: STXStyle[] } {
  let known: STXStyle[] | null = null
  let keys: Array<string | undefined> | null = null
  const layers = new Array<Array<[string, unknown]>>(inputs.length)
  let empty = true
  for (let i = 0; i < inputs.length; i++) {
    // Parse before checking the memo: JSON spelling is not the parser's input
    // (trimmed/escaped declarations, VAR(), toJSON and nonfinite numbers).
    // Snapshot structured getters once, then use that same snapshot for both
    // the key and translation. No authored getter is read again on a miss.
    const entries = snapshotStructuredEntries(styleEntries(inputs[i], report))
    layers[i] = entries
    if (!entries.length) continue
    empty = false
    const key = standaloneStyleKey(entries)
    if (key === undefined) continue
    const kept = rememberedStyles.get(key)
    if (kept) {
      (known ??= new Array<STXStyle>(inputs.length))[i] = kept
      // Eligibility proved this layer declares and reads no variables.
      layers[i] = NO_ENTRIES
    }
    else {
      (keys ??= new Array<string | undefined>(inputs.length))[i] = key
    }
  }
  // Most nodes have no inline or bound style at all: nothing to parse, and
  // their variables are their parent's.
  if (empty)
    return { variables: inheritedVariables ?? NO_STYLE_VARIABLES, styles: layers.map(() => ({})) }
  const variables = createStyleVariables(layers.flat(), inheritedVariables)
  const computed = variables.computed()
  const styles = new Array<STXStyle>(inputs.length)
  for (let i = 0; i < inputs.length; i++) {
    const kept = known?.[i]
    if (kept) {
      styles[i] = kept
      continue
    }
    const key = keys?.[i]
    if (key === undefined) {
      // An absent layer (no inline style, no binding) has nothing to translate.
      styles[i] = layers[i]!.length ? parseEntries(layers[i]!, variables, report) : {}
      continue
    }
    // Remembered only when it translated cleanly, so a diagnostic still
    // reaches the author each time. Callers copy the result; they must not change it.
    let reported = false
    const style = parseEntries(layers[i]!, variables, (diagnostic) => {
      reported = true
      report(diagnostic)
    })
    if (!reported) {
      if (rememberedStyles.size >= 2000) rememberedStyles.clear()
      rememberedStyles.set(key, style)
    }
    styles[i] = style
  }
  return { variables: computed, styles }
}

/**
 * A bound style is a new object on every evaluation, yet a list's rows bind
 * the same few styles over and over: a sidebar's forty rows give their icon
 * one style between them. Its translation is remembered by its text.
 */
const rememberedStyles = new Map<string, STXStyle>()

const NO_ENTRIES: Array<[string, unknown]> = []
const INVALID_STRUCTURED_STYLE = Symbol('invalid native structured style')

function normalizedProperty(rawProperty: string): string {
  return STYLE_KEYS.has(rawProperty) || rawProperty.trim().startsWith('--')
    ? rawProperty
    : rawProperty.trim().toLowerCase().replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
}

function snapshotStructuredEntries(entries: Array<[string, unknown]>): Array<[string, unknown]> {
  let snapshots: Array<[string, unknown]> | undefined
  for (let i = 0; i < entries.length; i++) {
    const [name, raw] = entries[i]
    if (!raw || typeof raw !== 'object') continue
    const property = normalizedProperty(name)
    if (property !== 'shadowOffset' && property !== 'transform') continue
    snapshots ??= entries.slice()
    snapshots[i] = [name, structuredStyle(property, raw) ?? INVALID_STRUCTURED_STYLE]
  }
  return snapshots ?? entries
}

/** Only values whose JSON representation preserves their parsed meaning. */
function cacheableValue(name: string, value: unknown): boolean {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return finite(value) && !Object.is(value, -0)
  // Structured objects here are our validated snapshots, never authored objects.
  const property = normalizedProperty(name)
  if (property === 'shadowOffset' && value && typeof value === 'object' && !Array.isArray(value))
    return Object.values(value).every(part => finite(part) && !Object.is(part, -0))
  if (property === 'transform' && Array.isArray(value))
    return value.every(step => Object.values(step).every(part => typeof part === 'string' || (finite(part) && !Object.is(part, -0))))
  return false
}

/** Key actual parsed entries; variable-dependent layers must resolve afresh. */
function standaloneStyleKey(entries: Array<[string, unknown]>): string | undefined {
  for (const [name, value] of entries) {
    if (name.trim().startsWith('--') || (typeof value === 'string' && /var\(/i.test(value))) return undefined
    if (!cacheableValue(name, value)) return undefined
  }
  return JSON.stringify(entries)
}

function parseEntries(entries: Array<[string, unknown]>, variables: ReturnType<typeof createStyleVariables>, report: (diagnostic: NativeStyleDiagnostic) => void): STXStyle {
  const style: Record<string, unknown> = {}
  const declarationNames: string[] = []
  for (const [rawProperty, raw] of entries) {
    if (rawProperty.trim().startsWith('--')) { declarationNames.push(rawProperty.trim()); continue }
    const property = normalizedProperty(rawProperty)
    if (!STYLE_KEYS.has(property)) {
      report({ kind: 'unknown-style', name: property })
      continue
    }
    if (raw == null || raw === '') continue
    const value = typeof raw === 'string' ? variables.resolve(raw.trim()) : raw
    if (value === undefined) { report({ kind: 'non-numeric-style', name: property }); continue }
    if (value === '') continue
    if (property === 'pointerEvents') {
      if (typeof value === 'string' && ['auto', 'none', 'box-none', 'box-only'].includes(value)) style.pointerEvents = value
      else report({ kind: 'unknown-style', name: `pointerEvents:${String(value)}` })
      continue
    }
    // Craft 0.0.396 owns CSS image geometry. Keep its explicit properties
    // distinct from resizeMode so clearing both restores the legacy path.
    if (property === 'objectFit') {
      const fit = typeof value === 'string' ? value.trim().toLowerCase() : ''
      if (['fill', 'contain', 'cover', 'none', 'scale-down'].includes(fit)) style.objectFit = fit
      else report({ kind: 'unknown-style', name: `objectFit:${String(value)}` })
      continue
    }
    if (property === 'objectPosition') {
      const position = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : ''
      const parts = position.split(' ')
      if (parts.length === 1) parts.push('center')
      if (['top', 'bottom'].includes(parts[0]) || ['left', 'right'].includes(parts[1])) parts.reverse()
      const percentage = (part: string) => part.endsWith('%') && NUMBER.test(part.slice(0, -1)) && Number.isFinite(Number(part.slice(0, -1)))
      if (parts.length === 2 && (['left', 'center', 'right'].includes(parts[0]) || percentage(parts[0]))
        && (['top', 'center', 'bottom'].includes(parts[1]) || percentage(parts[1]))) style.objectPosition = position
      else report({ kind: 'unknown-style', name: `objectPosition:${String(value)}` })
      continue
    }
    let translated: unknown
    if (NUMERIC_STYLE_KEYS.has(property) || DIMENSION_STYLE_KEYS.has(property)) {
      translated = numericValue(value)
      if (!finite(translated) && !(DIMENSION_STYLE_KEYS.has(property) && typeof translated === 'string' && translated.endsWith('%') && NUMBER.test(translated.slice(0, -1)) && Number.isFinite(Number(translated.slice(0, -1)))))
        translated = undefined
    }
    else if (property === 'display' && value === 'inline-flex') translated = 'flex'
    else if (property === 'shadowOffset' || property === 'transform') translated = structuredStyle(property, value)
    else if (property === 'gridColumn' || property === 'gridRow') {
      const axis = property === 'gridColumn' ? 'Column' : 'Row'
      const text = typeof value === 'string' ? value.trim() : String(value)
      const spanOnly = /^span\s+(\d+)$/i.exec(text)
      if (spanOnly) {
        style[`grid${axis}Span`] = Number(spanOnly[1])
        continue
      }
      const range = /^(\d+)\s*\/\s*(?:(span\s+(\d+))|(-?\d+))$/i.exec(text)
      if (range) {
        const start = Number(range[1])
        style[`grid${axis}Start`] = start
        if (range[3]) {
          const span = Number(range[3])
          style[`grid${axis}Span`] = span
          style[`grid${axis}End`] = start + span
        }
        else {
          const end = Number(range[4])
          style[`grid${axis}End`] = end
          if (end > start) style[`grid${axis}Span`] = end - start
        }
        continue
      }
      if (NUMBER.test(text)) {
        const line = Number(text)
        style[`grid${axis}Start`] = line
        style[`grid${axis}End`] = line + 1
        style[`grid${axis}Span`] = 1
        continue
      }
      report({ kind: 'unknown-style', name: `${property}:${text}` })
      continue
    }
    else if (property === 'gridTemplateColumns' || property === 'gridTemplateRows') {
      translated = finite(value) || typeof value === 'string' ? value : undefined
      if (typeof value === 'string') {
        const parsedTracks = parseGridTrackList(value)
        if (parsedTracks) {
          if (property === 'gridTemplateColumns') {
            style.gridColumnTracks = parsedTracks
            style.gridColumns = parsedTracks.length
          }
          else {
            style.gridRowTracks = parsedTracks
            style.gridRows = parsedTracks.length
          }
        }
      }
    }
    // Font weights are strings in the IR, even when authored as object numbers.
    else if (property === 'fontWeight' && finite(value)) translated = String(value)
    else if (typeof value === 'string') translated = value

    if (translated === undefined) report({ kind: 'non-numeric-style', name: property })
    else style[property] = translated
  }
  // An unconsumed declaration may be an attempted inherited theme override.
  // Keep it visible until native ancestor/stylesheet variable transport exists.
  for (const name of declarationNames)
    if (!variables.used.has(name)) report({ kind: 'unknown-style', name })
  return style as STXStyle
}
