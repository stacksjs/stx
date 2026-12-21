import type { STXBoxShadow, STXStyle } from './ir'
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
  'opacity', 'boxShadow', 'shadowColor', 'shadowOffset', 'shadowOpacity', 'shadowRadius', 'elevation',
  'color', 'fontSize', 'fontWeight', 'fontStyle', 'fontFamily', 'lineHeight',
  'letterSpacing', 'textAlign', 'textDecorationLine', 'textDecorationColor',
  'textTransform', 'resizeMode', 'objectFit', 'objectPosition', 'tintColor', 'transform', 'overflow', 'pointerEvents',
  'fill', 'stroke', 'strokeWidth',
  'gradientDirection', 'gradientFrom', 'gradientVia', 'gradientTo',
  'transitionDuration', 'hoverStyle', 'pressStyle',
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
  'fontSize', 'lineHeight', 'letterSpacing', 'strokeWidth', 'transitionDuration',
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
const ANGLE_VALUE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad)$/
const REM_OR_EM = /^r?em$/i
const VAR_CALL = /var\(/i
const CAMEL_DASH = /-([a-z])/g
const GRID_SPAN_RE = /^span\s+(\d+)$/i
const GRID_RANGE_RE = /^(\d+)\s*\/\s*(?:(span\s+(\d+))|(-?\d+))$/i
const ANGLE_TRANSFORMS = new Set(['rotate', 'rotateX', 'rotateY', 'rotateZ', 'skewX', 'skewY'])
const NUMBER_TRANSFORMS = new Set(['perspective', 'scale', 'scaleX', 'scaleY', 'translateX', 'translateY'])
const POINTER_EVENTS_VALUES = new Set(['auto', 'none', 'box-none', 'box-only'])
const OBJECT_FIT_VALUES = new Set(['fill', 'contain', 'cover', 'none', 'scale-down'])
const OBJECT_POS_X = new Set(['left', 'center', 'right'])
const OBJECT_POS_Y = new Set(['top', 'center', 'bottom'])

function numericValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const match = LENGTH.exec(value)
  return match ? Number(match[1]) * (match[2] && REM_OR_EM.test(match[2]) ? 16 : 1) : value
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function structuredStyle(property: string, value: unknown): unknown {
  if (property === 'boxShadow' && Array.isArray(value)) {
    const shadows: STXBoxShadow[] = []
    for (const layer of value) {
      if (!layer || typeof layer !== 'object' || Array.isArray(layer)) return undefined
      const { offsetX, offsetY, blurRadius, spreadDistance, color, inset, blendMode } = layer
      if (!finite(offsetX) || !finite(offsetY)
        || (blurRadius !== undefined && (!finite(blurRadius) || blurRadius < 0))
        || (spreadDistance !== undefined && !finite(spreadDistance))
        || (color !== undefined && (typeof color !== 'string' || !color.trim()))
        || (blendMode !== undefined && blendMode !== 'normal' && blendMode !== 'plusDarker' && blendMode !== 'plusLighter')
        || (inset !== undefined && typeof inset !== 'boolean')) return undefined
      const shadow: STXBoxShadow = { offsetX, offsetY }
      if (blurRadius !== undefined) shadow.blurRadius = blurRadius
      if (spreadDistance !== undefined) shadow.spreadDistance = spreadDistance
      if (blendMode !== undefined) shadow.blendMode = blendMode
      if (color !== undefined) shadow.color = color
      if (inset !== undefined) shadow.inset = inset
      shadows.push(shadow)
    }
    return shadows
  }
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
      else if (ANGLE_TRANSFORMS.has(key) && typeof raw === 'string' && ANGLE_VALUE.test(raw))
        steps.push({ [key]: raw })
      else return undefined
    }
    return steps
  }
  if ((property === 'hoverStyle' || property === 'pressStyle') && value && typeof value === 'object' && !Array.isArray(value)) {
    const nested: Record<string, unknown> = {}
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'hoverStyle' || key === 'pressStyle' || raw == null || raw === '') continue
      const parsed = parseNativeStyle({ [key]: raw })
      Object.assign(nested, parsed)
    }
    return Object.keys(nested).length ? nested : undefined
  }
  return undefined
}

/** Split declarations without cutting quoted strings or function arguments. */
function declarations(css: string): Array<[string, string]> {
  const result: Array<[string, string]> = []
  const len = css.length
  let start = 0
  let depth = 0
  let quote = 0
  for (let i = 0; i <= len; i++) {
    const code = i < len ? css.charCodeAt(i) : 59 // ';' sentinel at end
    if (code === 92 && i < len) { i++; continue } // '\\'
    if (quote !== 0) {
      if (code === quote) quote = 0
      continue
    }
    if (code === 34 || code === 39) { quote = code; continue } // '"' | '\''
    if (code === 40) { depth++; continue } // '('
    if (code === 41) { if (depth > 0) depth--; continue } // ')'
    if (i !== len && (code !== 59 || depth !== 0)) continue // ';'
    const colon = css.indexOf(':', start)
    if (colon !== -1 && colon < i)
      result.push([css.slice(start, colon).trim(), css.slice(colon + 1, i).trim()])
    start = i + 1
  }
  return result
}

/**
 * Only invoke JSON.parse when a trimmed string can actually be valid JSON
 * (object, array, quoted string, number, or boolean/null literal). Avoiding
 * JSON.parse on ordinary CSS declarations skips throwing SyntaxError on every
 * cache miss.
 */
function tryParseStyleJson(trimmed: string): unknown {
  const first = trimmed.charCodeAt(0)
  if (
    first === 123 // '{'
    || first === 91 // '['
    || first === 34 // '"'
    || (first >= 48 && first <= 57) // '0'-'9'
    || (first === 45 && trimmed.length > 1 && trimmed.charCodeAt(1) >= 48 && trimmed.charCodeAt(1) <= 57) // '-0'..'-9' (excludes '--' CSS vars)
  ) {
    try { return JSON.parse(trimmed) }
    catch { return trimmed }
  }
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null') return null
  return trimmed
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
const MAX_CACHE_ENTRIES = 2000

function setBoundedCache<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

function styleEntries(input: unknown, report: (diagnostic: NativeStyleDiagnostic) => void): Array<[string, unknown]> {
  if (typeof input === 'string') {
    const known = textEntries.get(input)
    if (known) return known
    const entries = textStyleEntries(input, report)
    if (entries) {
      setBoundedCache(textEntries, input, entries)
      return entries
    }
    return []
  }
  return objectStyleEntries(input, report)
}

/** The entries of a style's text, or null when it holds no style object or declarations (after reporting). */
function textStyleEntries(text: string, report: (diagnostic: NativeStyleDiagnostic) => void): Array<[string, unknown]> | null {
  const trimmed = text.trim()
  if (!trimmed) return []
  const input = tryParseStyleJson(trimmed)
  if (typeof input === 'string') return declarations(input)
  if (input && typeof input === 'object' && !Array.isArray(input)) return Object.entries(input)
  if (input != null && input !== false) report({ kind: 'non-numeric-style', name: 'style' })
  return null
}

function objectStyleEntries(input: unknown, report: (diagnostic: NativeStyleDiagnostic) => void): Array<[string, unknown]> {
  let entries: Array<[string, unknown]>
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed) return []
    input = tryParseStyleJson(trimmed)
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
  const allEntries = layers.length === 1 ? layers[0]! : layers.flat()
  const variables = createStyleVariables(allEntries, inheritedVariables)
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
      setBoundedCache(rememberedStyles, key, style)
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
  if (STYLE_KEYS.has(rawProperty)) return rawProperty
  const trimmed = rawProperty.trim()
  if (trimmed.startsWith('--')) return rawProperty
  const lower = trimmed.toLowerCase()
  return lower.includes('-')
    ? lower.replace(CAMEL_DASH, (_, letter: string) => letter.toUpperCase())
    : lower
}

function snapshotStructuredEntries(entries: Array<[string, unknown]>): Array<[string, unknown]> {
  let snapshots: Array<[string, unknown]> | undefined
  for (let i = 0; i < entries.length; i++) {
    const [name, raw] = entries[i]
    if (!raw || typeof raw !== 'object') continue
    const property = normalizedProperty(name)
    if (property !== 'boxShadow' && property !== 'shadowOffset' && property !== 'transform' && property !== 'hoverStyle' && property !== 'pressStyle') continue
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
  if ((property === 'transform' || property === 'boxShadow') && Array.isArray(value))
    return value.every(step => Object.values(step).every(part => typeof part === 'string' || typeof part === 'boolean' || (finite(part) && !Object.is(part, -0))))
  if ((property === 'hoverStyle' || property === 'pressStyle') && value && typeof value === 'object' && !Array.isArray(value))
    return Object.values(value).every(part => part == null || typeof part === 'string' || typeof part === 'boolean' || (typeof part === 'number' && finite(part) && !Object.is(part, -0)))
  return false
}

/** Key actual parsed entries; variable-dependent layers must resolve afresh. */
function standaloneStyleKey(entries: Array<[string, unknown]>): string | undefined {
  for (const [name, value] of entries) {
    if (name.trim().startsWith('--') || (typeof value === 'string' && value.includes('(') && VAR_CALL.test(value))) return undefined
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
      if (typeof value === 'string' && POINTER_EVENTS_VALUES.has(value)) style.pointerEvents = value
      else report({ kind: 'unknown-style', name: `pointerEvents:${String(value)}` })
      continue
    }
    // Craft 0.0.396 owns CSS image geometry. Keep its explicit properties
    // distinct from resizeMode so clearing both restores the legacy path.
    if (property === 'objectFit') {
      const fit = typeof value === 'string' ? value.trim().toLowerCase() : ''
      if (OBJECT_FIT_VALUES.has(fit)) style.objectFit = fit
      else report({ kind: 'unknown-style', name: `objectFit:${String(value)}` })
      continue
    }
    if (property === 'objectPosition') {
      const position = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : ''
      const parts = position.split(' ')
      if (parts.length === 1) parts.push('center')
      if (parts[0] === 'top' || parts[0] === 'bottom' || parts[1] === 'left' || parts[1] === 'right') parts.reverse()
      const percentage = (part: string) => part.endsWith('%') && NUMBER.test(part.slice(0, -1)) && Number.isFinite(Number(part.slice(0, -1)))
      if (parts.length === 2 && (OBJECT_POS_X.has(parts[0]) || percentage(parts[0]))
        && (OBJECT_POS_Y.has(parts[1]) || percentage(parts[1]))) style.objectPosition = position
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
    else if (property === 'boxShadow' || property === 'shadowOffset' || property === 'transform' || property === 'hoverStyle' || property === 'pressStyle') translated = structuredStyle(property, value)
    else if (property === 'gridColumn' || property === 'gridRow') {
      const axis = property === 'gridColumn' ? 'Column' : 'Row'
      const text = typeof value === 'string' ? value.trim() : String(value)
      const spanOnly = GRID_SPAN_RE.exec(text)
      if (spanOnly) {
        style[`grid${axis}Span`] = Number(spanOnly[1])
        continue
      }
      const range = GRID_RANGE_RE.exec(text)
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
