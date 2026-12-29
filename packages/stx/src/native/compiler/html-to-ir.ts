/**
 * stx's rendered output to native view IR (stacksjs/stx#1983).
 *
 * `parser.ts` has its own lexer and parser for `.stx`, and it cannot read a
 * real stx template: of the three components the issue sampled, one throws and
 * two produce a single Text node holding raw template source. Directives,
 * server scripts, component composition and slots are most of what an stx
 * component is, and none of them are handled there.
 *
 * None of that needs reimplementing. stx's own pipeline already produces the
 * right input, because its rendered HTML keeps client bindings intact on
 * purpose -- `:show`, `x-text`, `@click` survive into the document so the
 * signals runtime can bind them. That output is a tag tree carrying class
 * strings and bindings, which is exactly what the native IR wants. So the
 * translator's input is rendered HTML, and directives are handled by the
 * pipeline that has thousands of tests behind it instead of by a second
 * parser with none.
 *
 * The tree is built with `HTMLRewriter` -- Bun's own HTML tokenizer -- rather
 * than a hand-written one, since replacing one bespoke parser with another
 * would miss the point.
 *
 * Nothing here fails silently. Every tag dropped, event discarded and style
 * property not understood comes back as a diagnostic, because the one failure
 * mode this target cannot afford is the one the old parser had: producing a
 * plausible tree that renders as the wrong screen.
 */
import type { STXDocument, STXNode, STXStyle } from './ir'
import { ACCESSIBILITY_FIELDS, projectAccessibility } from '../accessibility'
import { applyStaticTextEntry } from '../text-entry'
import { NATIVE_EVENT_NAMES as EVENT_NAMES } from '../event-names'
import { NATIVE_BOOLEAN_PROPS, nativePropName } from '../prop-names'
import { mapToNativeComponent } from './component-mapping'
import { resolveIconName } from './icons'
import { extractStylesheetRules, type NativeStylesheetRules } from './stylesheet-rules'
import { applyNativeLayoutDefaults, type NativeStyleContext, parseNativeStyle } from './inline-style'
import { createStyleVariables, type NativeStyleVariables } from './style-variables'
import { extractStylesheetTheme } from './stylesheet-theme'
import { applySvgAnimation, parseViewBox, SVG_DROPPED, SVG_NODE_TYPES, SVG_TYPES, svgGeometry } from './svg'
import { compileClassStyles } from './utilities-to-style'
import { createDocument, createNode } from './ir'

/** Events a browser raises from a keyboard, mouse, pointer or the page itself: nothing native produces them. */
const BROWSER_ONLY_EVENTS = /^(?:key(?:down|up|press)|mouse[a-z]+|pointer[a-z]+|dbl(?:click)?|contextmenu|wheel|drag[a-z]*|drop|copy|cut|paste|beforeinput|compositionstart|compositionupdate|compositionend|animation[a-z]+|transition[a-z]+|resize|hashchange|popstate|beforeunload|unload|visibilitychange|selectionchange|selectstart|auxclick)$/
const HTML_ENTITY_RE = /&(#x?[0-9a-f]+|\w+);/gi
const MUSTACHE_RE = /\{\{([\s\S]+?)\}\}/g
const WHITESPACE_RUN_RE = /\s+/g
const BOXED_CLASS_RE = /(?:^|\s)(?:inline-)?(?:flex|grid)(?:\s|$)/
const ICON_CLASS_RE = /(?:^|\s)i-[a-z0-9]+-[a-z0-9-]+(?:\s|$)/
const CLASS_BINDING_ATTR_RE = /^(?::|x-)class$/i
const OVERFLOW_X_SCROLL_RE = /(?:^|\s)overflow-x-(?:auto|scroll)(?:\s|$)/
const OVERFLOW_Y_SCROLL_RE = /(?:^|\s)overflow-y-(?:auto|scroll)(?:\s|$)/
const CLASS_ATTR_RE = /\sclass(?:name)?\s*=\s*"([^"]*)"/gi
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const RAW_TEXT_TAG_RE = /<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
const QUOTED_ATTR_RE = /"[^"]*"|'[^']*'/g
const TAG_SCAN_RE = /<(\/?)([a-z][\w:.-]*)[^<>]*?(\/?)>/gi
const NON_NEWLINE_RE = /[^\n]/g
const NATIVE_EXCLUDE_RE = /\bdata-native-exclude\b/i
const DATA_NATIVE_EXCLUDE_ATTR_RE = /\sdata-native-exclude(?=[\s=/>])/i
const FOCUSABLE_NATIVE_TYPES = new Set(['TextInput', 'Pressable', 'Button', 'Link', 'TouchableOpacity', 'TouchableHighlight'])
const NON_FOCUSABLE_INPUT_TYPES = new Set(['checkbox', 'radio', 'hidden'])
const STRUCTURAL_FOR_ATTRS = new Set([':for', 'x-for', '@for'])
const CONDITION_ATTR_RE = /^@(if|else-if|elseif|else)$/
const WRAPPER_CONTAINER_TYPES = new Set(['View', 'SafeAreaView', 'KeyboardAvoidingView'])
const SCROLLING_VIEWPORT_TYPES = new Set(['ScrollView', 'FlatList', 'SectionList'])

export type TranslationDiagnosticKind =
  /** The tag has no native type, so its subtree would be dropped on the device. */
  | 'unmapped-tag'
  /** Deliberately not translated: a script, a stylesheet, an icon's path data. */
  | 'dropped-subtree'
  /** Inline markup inside a Text node, kept as words with its emphasis lost. */
  | 'flattened-text'
  /** A handler no renderer reads, so wiring it would be a no-op on the device. */
  | 'unread-event'
  /** An inline CSS property the IR has no field for. */
  | 'unknown-style'
  /** A static utility class has no native style translation. */
  | 'unknown-class'
  /**
   * A `:class` builds a class name out of pieces (`'bg-' + tone`), so no build
   * can resolve it ahead of the device and it falls back to native's own
   * parsing. The web has the same limit: write each class out whole.
   */
  | 'computed-class'
  /**
   * Classes a touch host ignores on purpose -- `hover:`, `transition`,
   * `cursor-*`, a focus ring -- named once per screen. Not unknown: the web
   * keeps them, and native has nothing to draw for them.
   */
  | 'web-only-class'
  /** An Iconify name has no native symbol mapping. */
  | 'unknown-icon'
  /** A value the IR's field cannot hold, so emitting it would brick the screen. */
  | 'non-numeric-style'
  /** A legacy virtual-list prop has no meaning in the shared-runtime tree. */
  | 'unsupported-list-prop'
  /** A control with no supported native interaction contract. */
  | 'unsupported-control'
  /** An end tag with nothing open to close: the parser drops it, and the element it was written after closed one tag early. */
  | 'stray-end-tag'
  /** A theme declaration cannot be evaluated faithfully on the native target. */
  | 'unsupported-theme-rule'
  | 'unsupported-style-rule'
  /** A vertical ScrollView held a list that fills its space, so it was compiled as a View and the list scrolls instead. */
  | 'list-owns-scrolling'
  /** A static structured native prop (object/array) did not parse as valid JSON and would be dropped by native hosts. */
  | 'invalid-prop-value'

export interface TranslationDiagnostic {
  kind: TranslationDiagnosticKind
  /** The tag the diagnostic is about. */
  tag: string
  /** The attribute, property or event name, when the kind has one. */
  name?: string
}

export interface TranslationResult {
  root: STXNode
  diagnostics: TranslationDiagnostic[]
}

export interface TranslateOptions {
  /** Source path, recorded in the document meta. */
  source?: string
}

/**
 * Tags whose entire subtree is deliberately not translated: scripts and styles
 * are not views. (`svg` used to be here, keeping its box and dropping its
 * shapes; it is now drawn - see `svg.ts`.)
 */
const DROP_SUBTREE = new Set(['script', 'style', 'head', 'meta', 'link', 'title', 'base', 'noscript'])

/**
 * Elements that are not views but whose children are.
 *
 * `template` is the one that matters: stx strips it as an SFC wrapper, and a
 * native screen written as `<script>...</script><template>...</template>`
 * leaves it in the rendered output. Dropping it took the entire screen with
 * it -- which is how this was found, by the CLI's own fixtures translating to
 * nothing. `body` and `html` are here for a whole rendered document.
 */
const UNWRAP = new Set(['template', 'body', 'html', 'main', 'fragment'])

/** Nothing is mapped to a bare box any more; kept for the shape of `open`. */
const BOX_ONLY = new Set<string>()

/** Events only a RenderSurface raises (craft-native/craft#578). */
const SURFACE_EVENTS = ['onReady', 'onResize', 'onLost', 'onRestored'] as const

/**
 * Every event name at least one renderer dispatches on.
 *
 * Pinned against the renderers by `html-to-ir.test.ts`: a handler mapped to a
 * name outside this set is reported rather than quietly attached to nothing.
 */
export const NATIVE_EVENTS = new Set([
  'onAccessibilityAction',
  'onBlur',
  'onChange',
  'onChangeText',
  'onContextMenuAction',
  'onDismiss',
  'onDismissComplete',
  'onEnd',
  'onEndEditing',
  'onEndReached',
  'onError',
  'onFocus',
  'onHideUnderlay',
  'onPageSelected',
  'onReady',
  'onResize',
  'onCollapseChange',
  'onLost',
  'onRestored',
  'onLayout',
  'onLoad',
  'onLoadEnd',
  'onLoadStart',
  'onLongPress',
  'onDoubleTap',
  'onMarkerPress',
  'onSwipe',
  'onSwipeSettle',
  'onPan',
  'onPinch',
  'onMomentumScrollBegin',
  'onMomentumScrollEnd',
  'onPause',
  'onPictureInPictureStart',
  'onPictureInPictureStop',
  'onPlay',
  'onDragEnd',
  'onDragLeave',
  'onDragOver',
  'onDragStart',
  'onDrop',
  'onHoverChange',
  'onPointerMove',
  'onKeyPress',
  'onPress',
  'onPressIn',
  'onPressOut',
  'onProgress',
  'onRequestClose',
  'onRegionChangeComplete',
  'onRefresh',
  'onRowActivate',
  'onRowContextMenu',
  'onScroll',
  'onScrollBeginDrag',
  'onScrollEndDrag',
  'onSelectionChange',
  'onShow',
  'onShowUnderlay',
  'onSlidingComplete',
  'onSortChange',
  'onSubmitEditing',
  'onValueChange',
])

const STRUCTURED_OBJECT_PROPS = new Set([
  'contentContainerStyle', 'imageStyle', 'accessibilityState', 'trackColor',
  'hitSlop', 'pressRetentionOffset', 'initialRegion', 'tileOverlay', 'edgePadding',
])

const STRUCTURED_ARRAY_PROPS = new Set([
  'sheetDetents', 'stickyHeaderIndices', 'accessibilityActions', 'contextMenu', 'columns', 'selectedKeys',
])


/**
 * Every component type the IR declares, for `data-native` to name.
 *
 * Pinned against `ir.ts` by the test. A native screen written with the
 * primitive tags renders through stx like any other template -- the primitive
 * is an ordinary component that emits the closest HTML tag -- and the tag
 * alone cannot say which native type it came from, since `TouchableOpacity`,
 * `Pressable` and `TouchableHighlight` all emit a div. So the primitive states
 * its type and the translator takes its word for it, against this list.
 */
const NATIVE_TYPES = new Set([
  'Sidebar', 'SplitView', 'Terminal',
  'View', 'ScrollView', 'SafeAreaView', 'KeyboardAvoidingView',
  'Text', 'TextInput',
  'Button', 'Link', 'TouchableOpacity', 'TouchableHighlight', 'Pressable',
  'Icon', 'Image', 'ImageBackground', 'Video', 'WebView',
  'Map', 'MapPolyline', 'MapPolygon', 'MapMarker',
  'FlatList', 'SectionList',
  'Switch', 'Checkbox', 'Slider', 'Picker', 'SegmentedControl', 'DatePicker',
  'Modal', 'ActivityIndicator',
  'StatusBar', 'RefreshControl',
  'RenderSurface',
  ...SVG_NODE_TYPES,
])

/**
 * Props from the retired native-only list expander. The shared runtime owns
 * rows through keyed `:for`, so forwarding these props would look successful
 * while leaving the host with no row template (or no reactive update path).
 * Host-owned slot metadata such as `listRole`, and host-specific layout props
 * such as `numColumns`, remain valid and are not in this set.
 */
const SHARED_RUNTIME_UNSUPPORTED_LIST_PROPS = new Map<string, string>([
  ['data', 'data'],
  ['sections', 'sections'],
  ['renderitem', 'renderItem'],
  ['rendersectionheader', 'renderSectionHeader'],
  ['keyextractor', 'keyExtractor'],
])

/** A container type: it lays children out and does not render text itself. */
const CONTAINER_TYPES = new Set(['View', 'SafeAreaView', 'ScrollView', 'KeyboardAvoidingView'])

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  nbsp: ' ',
  '#39': '\'',
  '#x27': '\'',
}

function decodeEntities(text: string): string {
  if (!text.includes('&'))
    return text
  return text.replace(HTML_ENTITY_RE, (whole, name: string) => {
    const direct = ENTITIES[name.toLowerCase()]
    if (direct !== undefined)
      return direct
    if (name.charCodeAt(0) === 35) { // '#'
      const c1 = name.charCodeAt(1)
      const code = c1 === 120 || c1 === 88 // 'x' | 'X'
        ? Number.parseInt(name.slice(2), 16)
        : Number.parseInt(name.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return whole
  })
}

/**
 * Parse a decoded attribute string as JSON only when it can possibly be valid
 * JSON (object, array, string, number, boolean, or null). Avoids throwing
 * SyntaxError on ~95% of ordinary HTML attribute values.
 */
function tryParsePropJson(decoded: string): unknown {
  const len = decoded.length
  if (len === 0)
    return decoded
  const trimmed = decoded.charCodeAt(0) <= 32 || decoded.charCodeAt(len - 1) <= 32 ? decoded.trim() : decoded
  if (trimmed.length === 0)
    return decoded
  const first = trimmed.charCodeAt(0)
  if (
    first === 123 // '{'
    || first === 91 // '['
    || first === 34 // '"'
    || (first >= 48 && first <= 57) // '0'-'9'
    || (first === 45 && trimmed.length > 1 && trimmed.charCodeAt(1) >= 48 && trimmed.charCodeAt(1) <= 57) // '-0'..'-9'
  ) {
    try {
      return JSON.parse(trimmed)
    }
    catch {
      return decoded
    }
  }
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null') return null
  return decoded
}


interface Frame {
  tag: string
  node: STXNode
  variables?: NativeStyleVariables
  /** Explicit low-level primitives keep their requested native representation. */
  declaredNative?: boolean
  /** Inside an `<svg>`: tags are shapes, and text belongs to `SvgText`. */
  svg?: boolean
  /** Inside a dropped subtree: children and text are discarded. */
  dropped: boolean
  /** Its text so far ended inside a `{{ }}`, whose spaces are the expression's. */
  inMustache?: boolean
  /** The node itself is not part of the tree. Discarded on close. */
  discard: boolean
  /** The node is not a view but its children are: they rise to the parent. */
  unwrap: boolean
}

interface Attributes {
  props: Record<string, unknown>
  style: STXStyle
  events: Record<string, string>
  bindings: Record<string, string>
  classes: string
  inline: STXStyle
  styleSource: string
  /** Which of `bindings` are `{{ }}` the server left. */
  templated: string[]
}

/**
 * The binding a `{{ }}`-templated string makes, or null when it has none.
 *
 * The server evaluates what it can of a web view's mustaches and leaves the
 * rest (a client signal, a call the device answers) for the browser's
 * runtime, which binds them in the page's text. A native screen has no text
 * nodes for that runtime to find, so a leftover mustache is a binding here,
 * the `:text` or `:placeholder` an author could have written: a single one is
 * its expression, words around it are joined in, and null or undefined reads
 * as nothing, as the browser shows it.
 */
export function mustacheBinding(text: string): string | null {
  if (!text.includes('{{'))
    return null
  const parts: string[] = []
  let last = 0
  let hasExpr = false
  MUSTACHE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = MUSTACHE_RE.exec(text)) !== null) {
    if (match.index > last)
      parts.push(JSON.stringify(text.slice(last, match.index)))
    parts.push(`(${match[1].trim()})`)
    hasExpr = true
    last = match.index + match[0].length
  }
  if (!hasExpr)
    return null
  if (last < text.length)
    parts.push(JSON.stringify(text.slice(last)))
  if (parts.length === 1)
    return parts[0].slice(1, -1)
  return `[${parts.join(', ')}].map(__stxPart => __stxPart == null ? '' : __stxPart).join('')`
}

function readAttributes(
  tag: string,
  attributes: Array<[string, string]>,
  diagnostics: TranslationDiagnostic[],
  styleContext: NativeStyleContext & { rules?: NativeStylesheetRules } = {},
): Attributes {
  let variables = styleContext.inheritedVariables
  const props: Record<string, unknown> = {}
  const events: Record<string, string> = {}
  const bindings: Record<string, string> = {}
  const fromMustaches: string[] = []
  let classes = ''
  let inline: STXStyle = {}
  let styleSource = ''
  let sawStyleSource = false

  for (const [rawName, value] of attributes) {
    const name = rawName.toLowerCase()

    if (name === 'class' || name === 'classname') {
      classes = classes ? `${classes} ${value}` : value
      continue
    }

    if (name === 'style') {
      if (!sawStyleSource && rawName === 'style') {
        sawStyleSource = true
        styleSource = decodeEntities(value)
      }
      inline = { ...inline, ...inlineStyle(tag, value, diagnostics, { ...styleContext, onVariables(value) {
        variables = value
        styleContext.onVariables?.(value)
      } }) }
      continue
    }

    // A client binding, kept verbatim (with TS postfix `!` stripped for JSC).
    // `:text` and `x-text` are the same binding in two spellings, so both normalise to `text`.
    if (name.startsWith(':') || (name.startsWith('x-') && name !== 'x-cloak')) {
      bindings[name.startsWith(':') ? name.slice(1) : name.slice(2)] = stripNativeTsNonNull(decodeEntities(value))
      continue
    }
    if (name === 'x-cloak')
      continue

    // `@for` from `@foreach` reaches here as an attribute alongside `:for`/`x-for`.
    if (name === '@for') {
      bindings.for = stripNativeTsNonNull(decodeEntities(value))
      continue
    }

    // `@if` over a signal or a row reaches here as an attribute, and is `:if`.
    // Read as an event it was dropped, and every branch drew.
    const condition = CONDITION_ATTR_RE.exec(name)?.[1]
    if (condition) {
      bindings[condition === 'elseif' ? 'else-if' : condition] = stripNativeTsNonNull(decodeEntities(value))
      continue
    }

    if (name.startsWith('@') || name.startsWith('v-on:')) {
      const spelling = name.startsWith('@') ? name.slice(1) : name.slice(5)
      // `@keydown.enter` -- the modifier is a DOM concept with no native form.
      const dotIdx = spelling.indexOf('.')
      const base = dotIdx === -1 ? spelling : spelling.slice(0, dotIdx)
      // Any hyphenated spelling of a known name (`@long-press`, `@end-reached`) is that name.
      const native = EVENT_NAMES[base] ?? EVENT_NAMES[base.replaceAll('-', '')] ?? (base.startsWith('on') ? base : '')
      // `@keydown` is every key the host reports; `@keydown.enter` means one key, which only a browser can filter.
      const filteredKey = native === 'onKeyPress' && dotIdx !== -1
      if (!native || !NATIVE_EVENTS.has(native) || filteredKey) {
        // A component's own event (`emit('done')` heard as `@done`) reaches its
        // listener through the shared runtime on every host. Only a browser
        // event a native screen never produces is worth a warning.
        if (BROWSER_ONLY_EVENTS.test(base) || dotIdx !== -1) diagnostics.push({ kind: 'unread-event', tag, name: rawName })
        continue
      }
      events[native] = stripNativeTsNonNull(decodeEntities(value))
      continue
    }

    if (name === 'key') {
      props.key = value
      continue
    }

    const decoded = decodeEntities(value)
    const templated = mustacheBinding(decoded)
    if (templated) {
      bindings[name] = templated
      fromMustaches.push(name)
      continue
    }
    const prop = nativePropName(rawName)
    if (decoded === '' && NATIVE_BOOLEAN_PROPS.has(prop)) {
      props[prop] = true
      continue
    }
    props[prop] = tryParsePropJson(decoded)
    if (STRUCTURED_OBJECT_PROPS.has(prop) && (typeof props[prop] !== 'object' || props[prop] === null || Array.isArray(props[prop])))
      diagnostics.push({ kind: 'invalid-prop-value', tag, name: prop })
    else if (STRUCTURED_ARRAY_PROPS.has(prop) && !Array.isArray(props[prop]))
      diagnostics.push({ kind: 'invalid-prop-value', tag, name: prop })
  }

  // Both maintained hosts report focus/blur for text inputs, not arbitrary
  // pressable views. Keep unsupported variants diagnostic on other controls.
  const nativeType = String(props['data-native'] ?? '')
  const focus = nativeType
    ? FOCUSABLE_NATIVE_TYPES.has(nativeType) || Boolean(props.focusable) || Boolean(props.hasTVPreferredFocus)
    : tag === 'textarea' || tag === 'button' || tag === 'a' || Boolean(props.focusable) || Boolean(props.hasTVPreferredFocus) || (tag === 'input' && !NON_FOCUSABLE_INPUT_TYPES.has(String(props.type ?? 'text').toLowerCase()))
  const compiledClasses = classes ? compileClassStyles(classes, variables, { focus, focusWithin: true, rules: styleContext.rules }) : undefined
  if (compiledClasses?.unknown.length) {
    for (const name of new Set(compiledClasses.unknown))
      diagnostics.push({ kind: 'unknown-class', tag, name })
  }
  const style = applyNativeLayoutDefaults({ ...compiledClasses?.style, ...inline })
  return { props, style, events, bindings, classes, inline, styleSource, templated: fromMustaches }
}

/**
 * Strips TypeScript postfix non-null assertions (`foo!.bar`, `fn()!`, `arr[0]!`)
 * from native template binding and event expressions while preserving unary `!`,
 * `!=`/`!==` comparisons, and string literals. JavaScriptCore evaluates these
 * expressions as plain JS, so unstripped `!` throws a silent SyntaxError.
 */
export function stripNativeTsNonNull(expr: string): string {
  if (!expr.includes('!'))
    return expr
  let out = ''
  let quote = ''
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < expr.length) {
        out += expr[++i]!
      }
      else if (ch === quote) {
        quote = ''
      }
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch
      out += ch
      continue
    }
    if (ch === '!') {
      const prev = i > 0 ? expr[i - 1]! : ''
      const next = i + 1 < expr.length ? expr[i + 1]! : ''
      const afterValue = /[A-Za-z0-9_$)\]]/.test(prev)
      const isInequality = next === '='
      const isPostfixBoundary = next === '' || /[.[\](),;:?\s&|+\-/*%]/.test(next)
      if (afterValue && !isInequality && isPostfixBoundary)
        continue
    }
    out += ch
  }
  return out
}

function inlineStyle(tag: string, css: string, diagnostics: TranslationDiagnostic[], context: NativeStyleContext): STXStyle {
  return parseNativeStyle(decodeEntities(css), diagnostic => diagnostics.push({ ...diagnostic, tag }), context)
}

/** Every word in a subtree, in order, with the markup between them gone. */
function flattenText(node: STXNode): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : flattenText(child)))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Settle a finished node against what the renderers can actually draw.
 *
 * Two corrections, both of which decide whether words reach the screen:
 *
 * - A container whose children are only text becomes a Text. The iOS renderer
 *   says it outright -- "View doesn't render text directly" -- so a `div`
 *   holding a label would keep its box and lose its label.
 * - A Text with element children keeps the words and drops the markup, since
 *   the renderers' Text path reads string children only. `<p>a <b>b</b></p>`
 *   renders "a b" rather than "a".
 * - A Text whose words are a `text` attribute gets them as its content, where
 *   a `:text` binding puts them. That is `<Text text="Apple Health" />`, and
 *   `:text="'Apple Health'"` too: stx folds a constant binding into a plain
 *   attribute before it gets here, and a renderer draws no `text` prop.
 */
function settle(frame: Frame, diagnostics: TranslationDiagnostic[]): STXNode {
  const node = frame.node
  if (node.props['data-stx-native-template']) {
    // Templates retain their content even when it is only text. They must
    // not collapse into a physical Text with a loop on the template itself.
    node.children = node.children.map(child => typeof child === 'string' ? createNode('Text', {}, {}, {}, [child]) : child)
    return node
  }
  const elements = node.children.filter((child): child is STXNode => typeof child !== 'string')
  const text = node.children.filter(child => typeof child === 'string').join('').trim()

  // A composed HTML button needs a real child container: native Button is a
  // leaf control, so inserting a conditional label/icon under it is invalid.
  // Pressable owns the same press interaction while retaining native children.
  if (frame.tag === 'button' && node.type === 'Button' && !frame.declaredNative && elements.length > 0) {
    node.type = 'Pressable'
    node.props.role ??= 'button'
    node.children = node.children.flatMap(child => typeof child === 'string'
      ? (child.trim() ? [createNode('Text', {}, {}, {}, [child.trim()])] : [])
      : [child])
    return node
  }

  // Template indentation is not part of a native control's visible or
  // accessible label. Composed buttons retain their child tree above.
  if (node.type === 'Button' && elements.length === 0) {
    node.children = text ? [text] : []
    return node
  }

  // A drawing holds shapes; the whitespace between them is not a label.
  if (node.type === 'Svg' || node.type === 'G') {
    node.children = elements
    return node
  }
  if (node.type === 'SvgText') {
    const flattened = flattenText(node)
    node.children = flattened ? [flattened] : []
    return node
  }

  if (CONTAINER_TYPES.has(node.type) && elements.length === 0 && text) {
    node.type = 'Text'
    node.children = [text]
    return node
  }

  if (node.type === 'Text' && !text && elements.length === 0 && typeof node.props.text === 'string') {
    node.children = node.props.text ? [node.props.text] : []
    delete node.props.text
    return node
  }

  if (node.type === 'Text' && elements.length > 0) {
    // A label/span can wrap a real control or drawing. Flattening such a
    // subtree removes its handlers and geometry, not merely text emphasis.
    // A span styled as a flex or grid box is a layout too: a title over a
    // subtitle inside a button is a column of two labels, and flattening it
    // read "TitleSubtitle" on one line (inline content cannot hold a <div>).
    const boxed = BOXED_CLASS_RE.test(node._classes ?? '')
    if (boxed || elements.some(child => child.type !== 'Text')) {
      node.type = 'View'
      node.children = node.children.map(child => typeof child === 'string'
        ? createNode('Text', {}, {}, {}, [child])
        : child)
      return node
    }
    const flattened = flattenText(node)
    diagnostics.push({ kind: 'flattened-text', tag: frame.tag })
    node.children = flattened ? [flattened] : []
    return node
  }

  // A Text is a box of its own on a host, so the indentation a template puts
  // around its words is not a space between two words. Left in, a list row's
  // title drew a space in from the lines under it and was read out as
  // " Second ".
  if (node.type === 'Text' && elements.length === 0 && node.children.length > 0) {
    node.children = text ? [text] : []
    return node
  }

  if ((CONTAINER_TYPES.has(node.type) || node.type === 'SplitView') && elements.length > 0)
    node.children = elements

  return node
}

/**
 * Translate stx's rendered HTML into the native view IR.
 *
 * The input is a rendered document or fragment, not a `.stx` template: run it
 * through stx first so directives, server scripts and components are already
 * resolved, with the client bindings left in place.
 */
export async function translateHtmlToIR(
  html: string,
  options: TranslateOptions = {},
): Promise<TranslationResult> {
  html = await excludeNativeSubtrees(html)
  const diagnostics: TranslationDiagnostic[] = []
  for (const tag of strayEndTags(html)) diagnostics.push({ kind: 'stray-end-tag', tag })
  const stylesheetTheme = await extractStylesheetTheme(html, name => diagnostics.push({ kind: 'unsupported-theme-rule', tag: 'style', name }))
  const stylesheetVariables = createStyleVariables(stylesheetTheme.light).computed()
  // A page carries the app's whole stylesheet: report a rule natives cannot
  // read only when something on this page has one of the classes it styles.
  const usedClasses = new Set<string>()
  CLASS_ATTR_RE.lastIndex = 0
  let classMatch: RegExpExecArray | null
  while ((classMatch = CLASS_ATTR_RE.exec(html)) !== null) {
    for (const token of classMatch[1]!.split(WHITESPACE_RUN_RE)) {
      if (token) usedClasses.add(token)
    }
  }
  const stylesheetRules = await extractStylesheetRules(html, (name, classes) => {
    if (!classes.length || classes.some(name => usedClasses.has(name))) diagnostics.push({ kind: 'unsupported-style-rule', tag: 'style', name })
  })
  const roots: STXNode[] = []
  const stack: Frame[] = []
  const seenUnmapped = new Set<string>()

  function attach(node: STXNode): void {
    const parent = stack[stack.length - 1]
    if (!parent)
      roots.push(node)
    else if (!parent.dropped)
      parent.node.children.push(node)
  }

  /** A wrapper's children take its place. */
  function hoist(frame: Frame): void {
    // A layout's `<main class="font-sans">` (or its body's) sets the face its
    // whole page inherits on the web. The wrapper is gone natively, so its
    // children carry the face as a default below their own classes, and the
    // host's font inheritance takes it down from there. The nearest wrapper
    // closes first and wins, as the nearest ancestor does in CSS.
    const fontFamily = frame.node.style.fontFamily
    const preserveVariables = (node: STXNode): void => {
      // HTML's declarations already participate in the document cascade,
      // including stylesheet !important and aliases resolved on that element.
      if (frame.tag !== 'html' && frame.node._styleSource)
        node._styleAncestors = [frame.node._styleSource, ...node._styleAncestors ?? []]
      if (fontFamily && node.style.fontFamily === undefined) {
        node._layoutDefaults = { ...node._layoutDefaults, fontFamily }
        node.style = { fontFamily, ...node.style }
      }
    }
    if (frame.node.bindings && Object.keys(frame.node.bindings).length > 0) {
      const children = frame.node.children
      const elements = children.filter((child): child is STXNode => typeof child !== 'string')
      const onlyElement = elements.length === 1 && elements.length === children.length ? elements[0] : null
      // Never merge a conditional/wrapper `<template>`'s bindings onto a single
      // child that already owns a structural directive (`for`, `if`, `else-if`,
      // `else`) or a native `<template>` loop boundary: doing so overwrote the
      // loop node's binding with `else` and prevented it from looping (#2373).
      const childOwnsStructure = Boolean(
        onlyElement
        && (
          onlyElement.props['data-stx-native-template']
          || (onlyElement.bindings && ('for' in onlyElement.bindings || 'if' in onlyElement.bindings || 'else-if' in onlyElement.bindings || 'else' in onlyElement.bindings))
        ),
      )
      const target = onlyElement && !childOwnsStructure
        ? onlyElement
        : createNode('View', {}, {}, {}, children)
      target.bindings = { ...frame.node.bindings, ...target.bindings }
      if (target.bindingId === undefined && frame.node.bindingId !== undefined)
        target.bindingId = frame.node.bindingId
      preserveVariables(target)
      attach(target)
      return
    }

    const parent = stack[stack.length - 1]
    for (const child of frame.node.children) {
      if (typeof child === 'string') {
        if (parent && !parent.dropped)
          parent.node.children.push(child)
        continue
      }
      preserveVariables(child)
      if (!parent)
        roots.push(child)
      else if (!parent.dropped)
        parent.node.children.push(child)
    }
  }

  function open(tag: string, attributes: Array<[string, string]>): Frame {
    const parentFrame = stack[stack.length - 1]
    if (tag === 'svg' || parentFrame?.svg)
      return openSvg(tag, attributes, parentFrame)
    const dropped = DROP_SUBTREE.has(tag) && !BOX_ONLY.has(tag)
    const inheritedDrop = stack[stack.length - 1]?.dropped ?? false
    let variables = parentFrame?.variables ?? stylesheetVariables
    const { props, style, events, bindings, classes, inline, styleSource, templated } = dropped || inheritedDrop
      ? { props: {}, style: {}, events: {}, bindings: {}, classes: '', inline: {}, styleSource: '', templated: [] }
      : readAttributes(tag, attributes, diagnostics, { inheritedVariables: variables, onVariables: value => { variables = value }, rules: stylesheetRules })
    if (tag === 'html') variables = stylesheetVariables

    // A primitive component names its own native type, since the HTML tag it
    // emits cannot carry the distinction.
    const declared = props['data-native']
    const structuralTemplate = tag === 'template' && attributes.some(([name]) => STRUCTURAL_FOR_ATTRS.has(name))
    let type: string
    if (structuralTemplate) {
      type = 'View'
      props['data-stx-native-template'] = true
    }
    else if (typeof declared === 'string' && NATIVE_TYPES.has(declared)) {
      type = declared
      delete props['data-native']
    }
    else {
      type = BOX_ONLY.has(tag) ? 'View' : mapToNativeComponent(tag)
      // `<i class="i-lucide-sun">` is how a web view draws an icon: the class
      // is a CSS mask the page fills. Natively it is an Icon, not empty text.
      if ((tag === 'i' || tag === 'span') && classes && ICON_CLASS_RE.test(classes)) type = 'Icon'
      // So is an `<i>` whose class a binding gives (`:class="sport.icon"`): the
      // host reads the icon from the classes it applies, whichever they are.
      else if (tag === 'i' && attributes.some(([name]) => CLASS_BINDING_ATTR_RE.test(name))) type = 'Icon'
      if (tag === 'input') {
        const inputType = String(props.type ?? 'text').toLowerCase()
        if (inputType === 'checkbox') {
          type = 'Checkbox'
          props.formValue = props.value ?? 'on'
          props.checked = props.checked === '' || props.checked === true || props.checked === 'true'
          props.value = props.checked
        }
        else if (inputType === 'hidden') {
          type = 'View'
          style.display = 'none'
          inline.display = 'none'
        }
        else if (inputType === 'radio') {
          type = 'View'
          props.accessibilityRole = 'radio'
          diagnostics.push({ kind: 'unsupported-control', tag, name: 'input:radio' })
        }
      }
    }

    if (!inheritedDrop && type === tag && !NATIVE_TYPES.has(type) && !DROP_SUBTREE.has(tag) && !UNWRAP.has(tag) && !seenUnmapped.has(tag)) {
      seenUnmapped.add(tag)
      diagnostics.push({ kind: 'unmapped-tag', tag })
    }
    if ((dropped || BOX_ONLY.has(tag)) && !seenUnmapped.has(`drop:${tag}`)) {
      seenUnmapped.add(`drop:${tag}`)
      diagnostics.push({ kind: 'dropped-subtree', tag })
    }

    // A box that scrolls sideways on the web (a row of chips wider than the
    // phone) is a horizontal ScrollView natively: a View clips it instead.
    if (type === 'View' && classes && OVERFLOW_X_SCROLL_RE.test(classes)) {
      type = 'ScrollView'
      props.horizontal = true
      props.showsHorizontalScrollIndicator ??= false
    }
    else if (type === 'View' && classes && OVERFLOW_Y_SCROLL_RE.test(classes)) {
      type = 'ScrollView'
    }

    // Forms are views, but their ownership must survive translation so the
    // host can collect controls and implement submit/reset default actions.
    if (tag === 'form') props['data-stx-form'] = true
    if (tag === 'button' && props.type === undefined) props.type = 'submit'
    // The shared Textarea emits HTML, not a native primitive. Preserve its
    // multiline semantics for keyboard returns and the browser peer renderer.
    // Do not change ordinary inputs or override an explicit native choice.
    if (tag === 'textarea' && type === 'TextInput') props.multiline ??= true

    // HTML media uses src; the native hosts read source.
    if ((type === 'Video' || type === 'Image') && props.source === undefined && props.src !== undefined) {
      props.source = props.src
      delete props.src
    }
    if (type === 'Icon') {
      const icon = compileClassStyles(classes).icon
      const name = String(props.symbol || props.name || icon || '')
      const resolved = resolveIconName(name, Boolean(props.symbol))
      if (name.trim() && !resolved.known)
        diagnostics.push({ kind: 'unknown-icon', tag, name })
      props.symbol = resolved.symbol
      if (resolved.iconify) props.iconify = resolved.iconify
    }
    if (type === 'FlatList' || type === 'SectionList') {
      const names = new Set([...Object.keys(props), ...Object.keys(bindings)].map(name => name.toLowerCase()))
      for (const [lowerName, publicName] of SHARED_RUNTIME_UNSUPPORTED_LIST_PROPS) {
        if (names.has(lowerName))
          diagnostics.push({ kind: 'unsupported-list-prop', tag: type, name: publicName })
      }
    }
    // Only a RenderSurface raises these, except that a SplitView also reports resize. Anywhere else `@ready`, `@lost` and
    // `@restored` are a component's own events, which reach their listener
    // through the shared runtime, and `@resize` is the browser's, reported as
    // it always was.
    if (type !== 'RenderSurface') {
      for (const name of SURFACE_EVENTS) {
        if (events[name] === undefined || (name === 'onResize' && type === 'SplitView')) continue
        delete events[name]
        if (name === 'onResize') diagnostics.push({ kind: 'unread-event', tag, name: '@resize' })
      }
    }
    const node = createNode(type, props, style, events)
    node._inlineStyle = inline
    node._styleSource = styleSource
    const bindingId = props['data-stx-b']
    if (typeof bindingId === 'number' && Number.isInteger(bindingId))
      node.bindingId = bindingId
    delete props['data-stx-b']
    if (classes)
      node._classes = classes
    if (Object.keys(bindings).length > 0)
      node.bindings = bindings
    if (templated.length > 0)
      node._templated = templated
    if (typeof props.key === 'string') {
      node.key = props.key
      delete props.key
    }

    // Native Video owns playback and controls: HTML fallback/skin children
    // must not become a second player or unknown native views. Keep the
    // Video's own bindings and events, but discard its browser-only subtree.
    // A script or stylesheet is not a view at all, so its node is discarded
    // rather than attached as a `script` type --
    // which is what the first version of this did, putting 89 `link` nodes and
    // 52 `script` nodes into the library's trees.
    return {
      tag,
      node,
      variables,
      declaredNative: typeof declared === 'string' && NATIVE_TYPES.has(declared),
      dropped: dropped || inheritedDrop || BOX_ONLY.has(tag) || type === 'Video',
      discard: dropped || inheritedDrop,
      // Document wrappers normally contribute their children. A scrolling
      // main (or an explicit primitive) owns native layout and must survive.
      unwrap: UNWRAP.has(tag) && !structuralTemplate && type !== 'ScrollView'
        && !(typeof declared === 'string' && NATIVE_TYPES.has(declared)),
    }
  }

  /**
   * An element of a vector drawing (`svg.ts`). Its tag names a shape, not a
   * view; what is not drawn yet (gradients, clips, definitions) is dropped
   * with its subtree and reported rather than drawn wrong.
   */
  function openSvg(tag: string, attributes: Array<[string, string]>, parent: Frame | undefined): Frame {
    const inheritedDrop = parent?.dropped ?? false
    const type = SVG_TYPES[tag]
    if (inheritedDrop || !type) {
      if (!inheritedDrop && !seenUnmapped.has(`drop:${tag}`)) {
        seenUnmapped.add(`drop:${tag}`)
        diagnostics.push({ kind: SVG_DROPPED.has(tag) ? 'dropped-subtree' : 'unmapped-tag', tag })
      }
      return { tag, node: createNode('G', {}, {}, {}), svg: true, dropped: true, discard: true, unwrap: false }
    }
    let variables = parent?.variables ?? stylesheetVariables
    const { props, style, events, bindings, classes, inline, styleSource, templated } = readAttributes(tag, attributes, diagnostics, { inheritedVariables: variables, onVariables: value => { variables = value }, rules: stylesheetRules })
    if (type === 'Svg') {
      const viewBox = parseViewBox(props.viewBox)
      if (viewBox) props.viewBox = viewBox
      else delete props.viewBox
      // `width="24"` on the element is its size when no class gave one.
      for (const axis of ['width', 'height'] as const) {
        if (typeof props[axis] === 'number' && style[axis] === undefined)
          style[axis] = props[axis] as number
        delete props[axis]
      }
    }
    if (typeof props.strokeDasharray === 'string' || typeof props.strokeDasharray === 'number') {
      const dashes = String(props.strokeDasharray).split(/[\s,]+/).map(Number).filter(Number.isFinite)
      props.strokeDasharray = dashes
    }
    const geometry = svgGeometry(type, props)
    if (geometry) props.geometry = geometry
    if (type === 'Animate') applySvgAnimation(props)
    const node = createNode(type, props, style, events)
    node._inlineStyle = inline
    node._styleSource = styleSource
    const bindingId = props['data-stx-b']
    if (typeof bindingId === 'number' && Number.isInteger(bindingId))
      node.bindingId = bindingId
    delete props['data-stx-b']
    if (classes)
      node._classes = classes
    if (Object.keys(bindings).length > 0)
      node.bindings = bindings
    if (templated.length > 0)
      node._templated = templated
    if (typeof props.key === 'string') {
      node.key = props.key
      delete props.key
    }
    return { tag, node, variables, svg: true, dropped: false, discard: false, unwrap: false }
  }

  await new HTMLRewriter()
    .on('*', {
      element(element) {
        const tag = element.tagName.toLowerCase()
        const frame = open(tag, [...element.attributes] as Array<[string, string]>)
        let hasEndTag = true
        try {
          element.onEndTag(() => {
            stack.pop()
            if (frame.discard)
              return
            if (frame.unwrap)
              hoist(frame)
            else
              attach(settle(frame, diagnostics))
          })
        }
        catch {
          // A void element: no end tag will arrive, so it closes here.
          hasEndTag = false
        }
        if (hasEndTag)
          stack.push(frame)
        else if (!frame.discard)
          attach(frame.node)
      },
      text(chunk) {
        const frame = stack[stack.length - 1]
        if (!frame || frame.dropped)
          return
        const collapsed = collapseOutsideMustaches(decodeEntities(chunk.text), frame.inMustache === true)
        frame.inMustache = collapsed.inside
        const text = collapsed.text
        if (!text.trim())
          return
        frame.node.children.push(text)
      },
    })
    .transform(new Response(html))
    .text()

  if (roots.length === 0)
    throw new Error(`No element to translate in the rendered output of ${options.source ?? 'unknown'}`)

  const root = roots.length === 1
    ? roots[0]
    : createNode('View', {}, {}, {}, roots)

  if (stylesheetTheme.light.length || stylesheetTheme.dark.length) root._stylesheetTheme = stylesheetTheme
  if (Object.keys(stylesheetRules).length) root._stylesheetRules = stylesheetRules

  const project = (node: STXNode): void => {
    bindMustaches(node)
    const projected = projectAccessibility(node.props, node.type)
    if (Object.keys(projected).length) {
      node._accessibilitySource = Object.fromEntries(ACCESSIBILITY_FIELDS.filter(name => name in node.props).map(name => [name, node.props[name]]))
      Object.assign(node.props, projected)
    }
    applyStaticTextEntry(node)
    for (const child of node.children) {
      if (typeof child !== 'string') project(child)
    }
  }
  nameControlsFromLabels(root)
  project(root)
  yieldScrollingToLists(root, diagnostics)
  boundScrollingViewports(root)

  return { root, diagnostics }
}

/** Controls a `<label for>` can name: what a reader stops on as one thing. */
const LABELLED_CONTROLS = new Set(['TextInput', 'Picker', 'Switch', 'Checkbox', 'Slider', 'DatePicker'])

/**
 * A `<label for>` names its control, as it does in a browser.
 *
 * On a phone the two were strangers: the label was a line of text above the
 * field, and the field had no name. VoiceOver falls back to the placeholder
 * for a text field without one, so a field labelled "Full name" was announced
 * as "Ada Lovelace, text field", and a picker as the option it happened to
 * hold. The label's words become the control's `aria-label`, in the HTML
 * vocabulary so the ordinary projection and its precedence apply, and the
 * label itself is hidden from the reader, since it would otherwise be read
 * once on its own and once more as the name.
 *
 * A control that names itself keeps its name and its label stays readable.
 * A label whose words are bound is left alone: there is no name to give yet.
 */
function nameControlsFromLabels(root: STXNode): void {
  const byId = new Map<string, STXNode>()
  const labels: STXNode[] = []
  const visit = (node: STXNode): void => {
    if (typeof node.props.id === 'string' && node.props.id) byId.set(node.props.id, node)
    if (typeof node.props.for === 'string' && node.props.for) labels.push(node)
    for (const child of node.children) {
      if (typeof child !== 'string') visit(child)
    }
  }
  visit(root)
  for (const label of labels) {
    const control = byId.get(label.props.for as string)
    if (!control || !LABELLED_CONTROLS.has(control.type)) continue
    const named = ['aria-label', 'accessibilityLabel'].some(name => control.props[name] !== undefined || control.bindings?.[name] !== undefined)
    const words = label.bindings?.text === undefined ? flattenText(label) : ''
    if (named || !words || words.includes('{{')) continue
    control.props['aria-label'] = words
    if (label.props['aria-hidden'] === undefined && label.bindings?.['aria-hidden'] === undefined)
      label.props['aria-hidden'] = 'true'
  }
}

/**
 * A vertical ScrollView whose content holds a list that fills its space is a
 * View: the list does the scrolling.
 *
 * A layout that scrolls its `<main>` (`overflow-y-auto`) compiles to a
 * vertical ScrollView, and a page under it cannot opt out. When that page is
 * a `<List>` (a FlatList or SectionList with `flex-1`), the list asks for the
 * height of a viewport whose content has no height, and UIKit drew nothing:
 * the screen showed its header, an empty body, and "NaN passed to
 * CoreGraphics" in the log. A browser has the same nesting and scrolls the
 * inner box, so the web page was fine and only the phone was blank.
 *
 * The list is looked for through plain wrappers, where the viewport's height
 * would reach it. A wrapper with its own height or max-height bounds the list
 * itself, a nested ScrollView is its own content boundary, and a sideways
 * list or a list with no flex sizes to its rows, so each of those leaves the
 * ScrollView as it was. Runs before `boundScrollingViewports`, so the View
 * left behind carries the list's flex on up to the screen.
 */
function yieldScrollingToLists(node: STXNode, diagnostics: TranslationDiagnostic[]): void {
  for (const child of node.children) {
    if (typeof child !== 'string') yieldScrollingToLists(child, diagnostics)
  }
  if (node.type !== 'ScrollView' || node.props.horizontal) return
  for (const child of node.children) {
    const list = typeof child === 'string' ? null : flexibleVerticalList(child)
    if (!list) continue
    node.type = 'View'
    diagnostics.push({ kind: 'list-owns-scrolling', tag: 'ScrollView', name: list })
    return
  }
}

function flexibleVerticalList(node: STXNode): string | null {
  if (node.type === 'FlatList' || node.type === 'SectionList') {
    // A sideways List says so in its viewport classes; its `horizontal` is a binding.
    const sideways = Boolean(node.props.horizontal) || (Boolean(node._classes) && OVERFLOW_X_SCROLL_RE.test(node._classes!))
    return !sideways && (Number(node.style.flex) > 0 || Number(node.style.flexGrow) > 0) ? node.type : null
  }
  if (!WRAPPER_CONTAINER_TYPES.has(node.type)) return null
  if (node.style.height !== undefined || node.style.maxHeight !== undefined) return null
  for (const child of node.children) {
    const list = typeof child === 'string' ? null : flexibleVerticalList(child)
    if (list) return list
  }
  return null
}

/**
 * A flexible scrolling viewport needs bounded ancestors. Shared web layouts
 * often add an otherwise unsized wrapper beside headers or empty components;
 * measuring that wrapper to its content makes the scroller as tall as its rows.
 * Carry the viewport's flex intent through those wrappers, stopping at an
 * authored size/flex opt-out or another scroll content boundary. Headers and
 * ordinary detail content keep their intrinsic sizing.
 */
function boundScrollingViewports(node: STXNode, inRow = false): boolean {
  if (SCROLLING_VIEWPORT_TYPES.has(node.type)) {
    // Children belong to the scroll content, not to its viewport's ancestry.
    return !node.props.horizontal && (Number(node.style.flex) > 0 || Number(node.style.flexGrow) > 0)
  }
  // A row lays its children out across: `display: flex` alone is a row once layout defaults apply.
  const row = node.style.flexDirection === 'row' || (node.style.display === 'flex' && node.style.flexDirection == null)
  let boundedChild = false
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i]
    if (typeof child !== 'string' && boundScrollingViewports(child, row))
      boundedChild = true
  }
  if (!boundedChild || !WRAPPER_CONTAINER_TYPES.has(node.type)) return false
  if (node.style.height !== undefined || node.style.maxHeight !== undefined) return false
  if (node.style.flex === 0 || node.style.flexGrow === 0 || node.style.flexShrink === 0) return false
  // In a row, flex would size the width (a sidebar of `w-[248px]` took half the window); the row's
  // stretch already bounds the height, so the intent carries on up without a default here.
  if (inRow) return true
  if (node.style.flex === undefined && node.style.flexGrow === undefined) {
    node._layoutDefaults = { flex: 1, flexGrow: 1, flexShrink: 1, flexBasis: 0 }
    node.style = { ...node._layoutDefaults, ...node.style }
  }
  return true
}

/**
 * A text run's whitespace collapsed, as a browser lays it out, except inside a
 * `{{ }}` a server left for the device: there it is the expression's own
 * (`{{ distance + '   ' + pace }}` spells three spaces). `inside` carries a
 * mustache open across the text chunks the rewriter hands over.
 */
function collapseOutsideMustaches(text: string, inside: boolean): { text: string, inside: boolean } {
  if (!inside && !text.includes('{{')) {
    return { text: text.replace(WHITESPACE_RUN_RE, ' '), inside: false }
  }
  let out = ''
  const len = text.length
  let i = 0
  let chunkStart = 0
  while (i < len) {
    const code = text.charCodeAt(i)
    if (!inside && code === 123 && i + 1 < len && text.charCodeAt(i + 1) === 123) { // '{{'
      if (i > chunkStart) out += text.slice(chunkStart, i)
      inside = true
      out += '{{'
      i += 2
      chunkStart = i
      continue
    }
    if (inside && code === 125 && i + 1 < len && text.charCodeAt(i + 1) === 125) { // '}}'
      if (i > chunkStart) out += text.slice(chunkStart, i)
      inside = false
      out += '}}'
      i += 2
      chunkStart = i
      continue
    }
    if (!inside && (code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11 || code === 160 || (code > 127 && /\s/.test(text[i]!)))) {
      if (i > chunkStart) out += text.slice(chunkStart, i)
      if (!out.endsWith(' ')) out += ' '
      i++
      while (i < len) {
        const c = text.charCodeAt(i)
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 160 || (c > 127 && /\s/.test(text[i]!)))
          i++
        else
          break
      }
      chunkStart = i
      continue
    }
    i++
  }
  if (chunkStart < len) out += text.slice(chunkStart)
  return { text: out, inside }
}

/**
 * Words a server left as `{{ }}` (see `mustacheBinding`) become the node's
 * `text` binding: a Text's, and a link's or touchable's, whose words are its
 * children as a label's are. A button labelled that way gets a Text to hold
 * them, since a native Button draws a fixed title.
 */
function bindMustaches(node: STXNode): void {
  if (node.props['data-stx-native-template']) {
    return
  }
  if (node.bindings?.text || node.children.length === 0)
    return
  const words = node.children.filter((child): child is string => typeof child === 'string')
  if (words.length < node.children.length) {
    // A link or touchable with an icon beside its words (`<a><i …></i>{{ t('back') }}</a>`):
    // the host draws its string child as the label, so the words are bound
    // and the elements stay where they are.
    const expression = node.type === 'Button' || node.type === 'Text' ? null : mustacheBinding(words.join(''))
    if (!expression)
      return
    node.bindings = { ...node.bindings, text: expression }
    node._templated = [...(node._templated ?? []), 'text']
    node.children = node.children.filter(child => typeof child !== 'string')
    return
  }
  const expression = mustacheBinding(node.children.join(''))
  if (!expression)
    return
  if (node.type !== 'Button') {
    node.bindings = { ...node.bindings, text: expression }
    node._templated = [...(node._templated ?? []), 'text']
    node.children = []
  }
  else {
    node.type = 'Pressable'
    node.props.role ??= 'button'
    const label = createNode('Text', {}, {}, {}, [])
    label.bindings = { text: expression }
    label._templated = ['text']
    node.children = [label]
  }
}

/** The same translation, wrapped in an `STXDocument` for the renderers. */
export async function translateHtmlToDocument(
  html: string,
  options: TranslateOptions & { script?: STXDocument['script'] } = {},
): Promise<{ document: STXDocument, diagnostics: TranslationDiagnostic[] }> {
  const { root, diagnostics } = await translateHtmlToIR(html, options)
  const script = options.script ?? { exports: {}, functions: [], code: '' }
  return {
    document: createDocument(root, script, { source: options.source ?? 'unknown' }),
    diagnostics,
  }
}

/** Elements that take no end tag. */
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

/**
 * End tags that close nothing, by tag name, in document order.
 *
 * An HTML parser forgives one extra `</div>`: every element after it closes a
 * tag early, and the last end tag of the run has nothing left to close and is
 * dropped. Nothing fails. The tree is simply not the one written: the rest of
 * a conditional block is hoisted out of its `:if` and stays on screen when the
 * block goes, and what followed the block lands outside its parent. A first-run
 * tour kept its page dots and Continue button above every question that way.
 *
 * Only an end tag with no open element of its name is reported. One that skips
 * over open elements closes them, as HTML allows for `<p>` and `<li>`.
 */
export function strayEndTags(html: string): string[] {
  if (!html.includes('</')) return []
  const blank = (text: string): string => text.replace(NON_NEWLINE_RE, ' ')
  const markup = html
    .replace(HTML_COMMENT_RE, blank)
    .replace(RAW_TEXT_TAG_RE, blank)
    // An attribute value may hold `<`, `>` or `=>`; only its quotes matter here.
    .replace(QUOTED_ATTR_RE, value => value[0] + blank(value.slice(1, -1)) + value[0])
  const open: string[] = []
  const stray: string[] = []
  TAG_SCAN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TAG_SCAN_RE.exec(markup)) !== null) {
    const tag = match[2]!.toLowerCase()
    if (VOID_TAGS.has(tag) || match[3]) continue
    if (!match[1]) {
      open.push(tag)
      continue
    }
    const at = open.lastIndexOf(tag)
    if (at === -1) stray.push(tag)
    else open.length = at
  }
  return stray
}

/**
 * The excluded tags written self-closed, as a component call usually is
 * (`<PasskeySignIn data-native-exclude />`), taken out of the source as they
 * stand: they hold nothing. HTML has no self-closing elements, so the
 * rewriter below reads `<Name … />` as an open tag and removed everything
 * after it, to the end of its parent and the parent's end tag with it.
 */
function removeSelfClosedExcludedTags(html: string): string {
  let out = ''
  let last = 0
  const len = html.length
  for (let start = html.indexOf('<'); start !== -1; start = html.indexOf('<', start + 1)) {
    const nextCode = html.charCodeAt(start + 1)
    if (!((nextCode >= 65 && nextCode <= 90) || (nextCode >= 97 && nextCode <= 122))) continue
    let end = start + 1
    let quote = 0
    for (; end < len; end++) {
      const code = html.charCodeAt(end)
      if (quote !== 0) { if (code === quote) quote = 0; continue }
      if (code === 34 || code === 39) quote = code
      else if (code === 62 || code === 60) break // '>' | '<'
    }
    if (end >= len || html.charCodeAt(end) !== 62 || html.charCodeAt(end - 1) !== 47) continue // '>' && '/'
    const unquoted = html.slice(start, end + 1).replace(QUOTED_ATTR_RE, '""')
    if (!DATA_NATIVE_EXCLUDE_ATTR_RE.test(unquoted)) continue
    out += html.slice(last, start)
    last = end + 1
    start = end
  }
  return last ? out + html.slice(last) : html
}

/** Explicit website-only markup; unlike chrome this does not configure app navigation. */
export async function excludeNativeSubtrees(html: string): Promise<string> {
  if (!NATIVE_EXCLUDE_RE.test(html)) return html
  html = removeSelfClosedExcludedTags(html)
  if (!NATIVE_EXCLUDE_RE.test(html)) return html
  return new HTMLRewriter().on('[data-native-exclude]', { element(element) { element.remove() } }).transform(new Response(html)).text()
}
