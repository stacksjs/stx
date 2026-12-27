/* eslint-disable style/max-statements-per-line */
import type { NativeClassTable } from './class-table'
import type { LeafEntry } from './utilities-to-style'
import type { NativeStylesheetTheme } from './stylesheet-theme'
import type { NativeStylesheetRules } from './stylesheet-rules'
/**
 * STX Native Intermediate Representation (IR)
 *
 * Defines the JSON format that STX templates compile to.
 * This IR is then consumed by platform-specific renderers
 * to create native UI components.
 */

// ============================================================================
// Core Types
// ============================================================================

export type STXComponentType =
  | 'Sidebar'
  | 'SplitView'
  | 'Terminal'
  // Layout
  | 'View'
  | 'ScrollView'
  | 'SafeAreaView'
  | 'KeyboardAvoidingView'
  // Text
  | 'Text'
  | 'TextInput'
  // Interactive
  | 'Button'
  | 'Link'
  | 'TouchableOpacity'
  | 'TouchableHighlight'
  | 'Pressable'
  // Media
  | 'Icon'
  | 'Image'
  | 'ImageBackground'
  | 'Video'
  /** A web page: a tab the host owns (`craft.web`), shown where the screen puts it. */
  | 'WebView'
  | 'Map'
  | 'MapPolyline'
  | 'MapPolygon'
  | 'MapMarker'
  /** A box shared TypeScript draws into, frame by frame (`craft.renderSurface`, craft-native/craft#578). */
  | 'RenderSurface'
  // Lists
  | 'FlatList'
  | 'SectionList'
  // Form
  | 'Switch'
  | 'Checkbox'
  | 'Slider'
  | 'Picker'
  | 'SegmentedControl'
  | 'DatePicker'
  // Overlay
  | 'Modal'
  | 'ActivityIndicator'
  // Platform specific
  | 'StatusBar'
  | 'RefreshControl'
  | 'FocusGuide'
  // Vector drawing (svg.ts)
  | 'Svg'
  | 'G'
  | 'Path'
  | 'Line'
  | 'Rect'
  | 'Circle'
  | 'Ellipse'
  | 'Polyline'
  | 'Polygon'
  | 'SvgText'
  | 'Animate'
  | 'Defs'
  | 'LinearGradient'
  | 'RadialGradient'
  | 'Stop'
  | 'ClipPath'

export interface STXNode {
  /** Component type (View, Text, Button, etc.) */
  type: STXComponentType | string

  /** Runtime identity shared with native mutation operations. */
  id?: string

  /** Compiler-assigned binding manifest id for direct host hydration. */
  bindingId?: number

  /** Unique identifier for reconciliation */
  key?: string

  /** Component properties */
  props: Record<string, unknown>

  /** Authored native accessibility overrides, before ARIA projection. */
  _accessibilitySource?: Record<string, unknown>

  /** Authored native text-field props, before the HTML input projection (text-entry.ts). */
  _textEntrySource?: Record<string, unknown>

  /** Compiled style object */
  style: STXStyle

  /** Event handlers (name -> handler function name) */
  events: Record<string, string>

  /**
   * Client bindings, kept verbatim for the runtime to evaluate.
   *
   * stx's rendered output keeps `:show`, `x-text` and friends in the document
   * on purpose, so the signals runtime can bind them. The native target wants
   * the same thing, so the translator carries them through here instead of
   * resolving them: the expression is evaluated on the device, against the
   * screen's own scope. Keyed by the binding name with its prefix removed, so
   * `:text` and `x-text` are one entry.
   */
  bindings?: Record<string, string>

  /**
   * Structural directives, evaluated by the runtime on every render:
   * `:if` / `:else-if` / `:else` choose between siblings, `:for` repeats the
   * node per item, `:show` hides it. Expressions are kept verbatim.
   */
  directives?: STXDirectives

  /** What `dark:` classes change on top of `style`, for a dark appearance. */
  darkStyle?: STXStyle

  /** What `focus:` classes change while this node holds native focus (tvOS Focus Engine / macOS). */
  focusStyle?: STXStyle

  /** What `dark:focus:` classes change while this node holds native focus in dark mode. */
  focusDarkStyle?: STXStyle

  /** Platform-specific style layers (`tvos:`, `macos:`, `ios:`, `android:`, `native:`). */
  platformStyles?: Partial<Record<'ios' | 'android' | 'macos' | 'tvos' | 'native', STXStyle>>

  /** Platform-specific dark style layers (`tvos:dark:`, `macos:dark:`, etc.). */
  platformDarkStyles?: Partial<Record<'ios' | 'android' | 'macos' | 'tvos' | 'native', STXStyle>>

  /** Child nodes or text content */
  children: (STXNode | string)[]

  /** Compiler-inferred layout below authored class and inline styles. */
  _layoutDefaults?: STXStyle

  /** Inline styles retain precedence over class styles in every appearance. */
  _inlineStyle?: STXStyle

  /** Authored declarations for runtime variable inheritance and reactive overrides. */
  _styleSource?: string

  /** Variable scopes of transparent HTML ancestors, outermost first. */
  _styleAncestors?: string[]

  /** Document-level stylesheet variables, resolved for the native appearance. */
  _stylesheetTheme?: NativeStylesheetTheme

  /** The page's own class rules (`.panel-title { ... }`), by class name. */
  _stylesheetRules?: NativeStylesheetRules

  /** The screen's class lists compiled by the build (class-table.ts), on the root. */
  _classTable?: NativeClassTable
  /**
   * What each utility on this screen resolved to through ts-css, for the
   * device to apply with no engine (stacksjs/ts-css#38). Beside the class table
   * rather than in it: the table is a cache of compiled lists, and this is
   * what they are compiled FROM, so stripping the cache must leave it.
   */
  _classLeaf?: Record<string, LeafEntry>

  /** Original Headwind classes, retained for native class and appearance updates. */
  _classes?: string

  /** The `bindings` made of `{{ }}` the server left, not authored attributes: the compiler enters them in the screen's manifest. */
  _templated?: string[]

  /** Source location (for debugging) */
  _source?: {
    file: string
    line: number
    column: number
  }
}

export interface STXDirectives {
  if?: string
  elseIf?: string
  else?: boolean
  for?: {
    /** The list expression, evaluated in the enclosing scope. */
    source: string
    /** The name each element is bound to inside the node. */
    item: string
    /** The name the position is bound to, when the template asked for one. */
    index?: string
  }
  show?: string
}

// ============================================================================
// Style Types (Maps to Yoga + Platform Styling)
// ============================================================================

export interface STXGridTrack {
  kind: 'fr' | 'px' | 'auto'
  value: number
  min?: number
  max?: number
}

export interface STXAnimationSpec {
  name: 'pulse' | 'spin' | 'ping' | 'bounce' | 'shimmer'
  durationMs: number
  iterationCount: number | 'infinite'
  easing?: 'linear' | 'easeInOut' | 'spring'
}

export interface STXSvgGradient {
  id: string
  kind: 'linear' | 'radial'
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  cx?: number
  cy?: number
  r?: number
  stops: Array<{ offset: number; color: string; opacity: number }>
}

/** Ordered native box-shadow layer, in logical points. The first layer paints on top. */
export interface STXBoxShadow {
  offsetX: number
  offsetY: number
  blurRadius?: number
  spreadDistance?: number
  /** Native macOS compositing operation, applied after clipping each shadow. */
  blendMode?: 'normal' | 'plusDarker' | 'plusLighter'
  color?: string
  inset?: boolean
}

export interface STXStyle {
  // Layout (Yoga Flexbox & Craft Zig 2D CSS Grid)
  display?: 'flex' | 'none' | 'grid'
  /** Equal columns for `display: 'grid'` (`grid-cols-3`). */
  gridColumns?: number
  /** Equal rows for `display: 'grid'` (`grid-rows-4`). */
  gridRows?: number
  /** Weighted column tracks (`grid-cols-[240px_1.5fr_1fr]`). */
  gridColumnTracks?: STXGridTrack[]
  /** Weighted row tracks (`grid-rows-[auto_1fr_1fr]`). */
  gridRowTracks?: STXGridTrack[]
  /** CSS-shaped grid tracks understood by the maintained Craft hosts. */
  gridTemplateColumns?: string | number
  /** Explicit equal rows within a definite native grid height. */
  gridTemplateRows?: string | number
  /** Fixed native row height for grid layouts. */
  gridAutoRows?: number
  /** 1-based CSS Grid column start line (`col-start-1`). */
  gridColumnStart?: number
  /** 1-based exclusive CSS Grid column end line (`col-end-3`, or `-1` for full end). */
  gridColumnEnd?: number
  /** Column track span (`col-span-2`). */
  gridColumnSpan?: number
  /** 1-based CSS Grid row start line (`row-start-1`). */
  gridRowStart?: number
  /** 1-based exclusive CSS Grid row end line (`row-end-3`, or `-1` for full end). */
  gridRowEnd?: number
  /** Row track span (`row-span-2`). */
  gridRowSpan?: number
  /** Grid item horizontal alignment inside its cell. */
  justifyItems?: 'start' | 'center' | 'end' | 'stretch'
  /** Grid item self alignment inside its cell. */
  placeSelf?: 'auto' | 'start' | 'center' | 'end' | 'stretch'
  flex?: number
  flexGrow?: number
  flexShrink?: number
  flexBasis?: number | string
  flexDirection?: 'row' | 'column' | 'row-reverse' | 'column-reverse'
  flexWrap?: 'wrap' | 'nowrap' | 'wrap-reverse'
  /** Stable flex/grid sibling order; lower values are laid out first. */
  order?: number
  justifyContent?: 'flex-start' | 'center' | 'flex-end' | 'space-between' | 'space-around' | 'space-evenly'
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'baseline'
  alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'baseline'
  alignContent?: 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'space-between' | 'space-around' | 'space-evenly'

  // Positioning
  position?: 'relative' | 'absolute'
  top?: number | string
  right?: number | string
  bottom?: number | string
  left?: number | string
  zIndex?: number

  // Dimensions
  width?: number | string
  height?: number | string
  minWidth?: number | string
  maxWidth?: number | string
  minHeight?: number | string
  maxHeight?: number | string
  aspectRatio?: number

  // Spacing
  margin?: number | string
  marginTop?: number | string
  marginRight?: number | string
  marginBottom?: number | string
  marginLeft?: number | string
  marginHorizontal?: number | string
  marginVertical?: number | string

  padding?: number | string
  paddingTop?: number | string
  paddingRight?: number | string
  paddingBottom?: number | string
  paddingLeft?: number | string
  paddingHorizontal?: number | string
  paddingVertical?: number | string

  // Gap (Flexbox gap)
  gap?: number
  rowGap?: number
  columnGap?: number

  // Border
  borderWidth?: number
  borderTopWidth?: number
  borderRightWidth?: number
  borderBottomWidth?: number
  borderLeftWidth?: number
  borderColor?: string
  borderTopColor?: string
  borderRightColor?: string
  borderBottomColor?: string
  borderLeftColor?: string
  borderRadius?: number
  borderTopLeftRadius?: number
  borderTopRightRadius?: number
  borderBottomLeftRadius?: number
  borderBottomRightRadius?: number
  borderStyle?: 'solid' | 'dashed' | 'dotted'

  // Background
  backgroundColor?: string
  backgroundImage?: string
  /**
   * A linear gradient behind the view (`bg-gradient-to-br from-blue-600
   * to-indigo-700`): the direction it runs, as the class names it (`to-br`),
   * and its colours. Drawn under the background colour's place.
   */
  gradientDirection?: string
  /** Pointer hosts: how long a style change animates, in ms (`transition`, `duration-300`). */
  transitionDuration?: number
  /** Pointer hosts: what changes while the pointer is over the node (`hover:` classes). */
  hoverStyle?: STXStyle
  /** Pointer hosts: what changes while the node is pressed (`active:` classes). */
  pressStyle?: STXStyle
  /** Native vibrancy / Liquid Glass blur radius (`backdrop-blur-*`). */
  backdropBlur?: number
  /** Native vibrancy / Liquid Glass surface material. */
  material?: 'glass' | 'ultraThin' | 'thin' | 'regular' | 'thick' | 'hud' | 'sidebar' | 'header' | 'popover'
  /** Native GPU Core Animation descriptor (`animate-pulse`, `animate-spin`, `animate-ping`, `animate-shimmer`). */
  animation?: STXAnimationSpec
  /** Focus Engine / keyboard focus scale factor (`focus:scale-105` -> 1.05). */
  focusScale?: number
  /** Focus Engine / keyboard focus border highlight color. */
  focusBorderColor?: string
  /** Focus Engine / keyboard focus border width in points. */
  focusBorderWidth?: number
  /** Focus Engine ambient shadow radius while focused. */
  focusShadowRadius?: number
  /** Focus Engine ambient shadow opacity while focused. */
  focusShadowOpacity?: number
  gradientFrom?: string
  gradientVia?: string
  gradientTo?: string
  opacity?: number

  /** Layered outer and inset shadows on macOS. An empty list clears the stack. */
  boxShadow?: STXBoxShadow[]

  // Single platform shadow
  shadowColor?: string
  shadowOffset?: { width: number; height: number }
  shadowOpacity?: number
  shadowRadius?: number

  // Elevation (Android)
  elevation?: number

  // Text styling
  color?: string
  /** A vector shape's paint (`fill-blue-600`, `fill-none`); 'none' paints nothing. */
  fill?: string
  /** A vector shape's outline colour (`stroke-slate-200`). */
  stroke?: string
  /** A vector shape's outline width in viewBox units (`stroke-2`). */
  strokeWidth?: number
  fontSize?: number
  fontWeight?: 'normal' | 'bold' | '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900'
  fontStyle?: 'normal' | 'italic'
  fontFamily?: string
  fontVariant?: string[]
  lineHeight?: number
  letterSpacing?: number
  textAlign?: 'auto' | 'left' | 'center' | 'right' | 'justify'
  textDecorationLine?: 'none' | 'underline' | 'line-through' | 'underline line-through'
  textDecorationColor?: string
  textTransform?: 'none' | 'uppercase' | 'lowercase' | 'capitalize'

  // Image
  resizeMode?: 'cover' | 'contain' | 'stretch' | 'center'
  objectFit?: 'fill' | 'contain' | 'cover' | 'none' | 'scale-down'
  /** Maintained hosts support one/two alignment keywords or percentages. */
  objectPosition?: string
  tintColor?: string

  // Transform
  transform?: Array<
    | { perspective: number }
    | { rotate: string }
    | { rotateX: string }
    | { rotateY: string }
    | { rotateZ: string }
    | { scale: number }
    | { scaleX: number }
    | { scaleY: number }
    | { translateX: number }
    | { translateY: number }
    | { skewX: string }
    | { skewY: string }
  >

  /** Pointer targeting for this box and its descendants. */
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only'

  // Overflow
  overflow?: 'visible' | 'hidden' | 'scroll'
}

// ============================================================================
// Event Types
// ============================================================================

export type STXEventType =
  // Touch events
  | 'onPress'
  | 'onPressIn'
  | 'onPressOut'
  | 'onLongPress'
  | 'onDoubleTap'
  | 'onShow'
  | 'onDismiss'
  | 'onDismissComplete'
  // A RenderSurface's life
  | 'onReady'
  | 'onResize'
  | 'onLost'
  | 'onRestored'
  | 'onRequestClose'
  // Gesture events
  | 'onSwipe'
  | 'onSwipeSettle'
  | 'onPan'
  | 'onPinch'
  // Text input events
  | 'onChange'
  | 'onChangeText'
  | 'onFocus'
  | 'onBlur'
  | 'onSubmitEditing'
  | 'onEndEditing'
  // Image events
  | 'onLoadStart'
  | 'onLoad'
  | 'onLoadEnd'
  | 'onError'
  // Scroll events
  | 'onScroll'
  | 'onScrollBeginDrag'
  | 'onScrollEndDrag'
  | 'onMomentumScrollBegin'
  | 'onMomentumScrollEnd'
  // Layout events
  | 'onPageSelected'
  | 'onLayout'
  // List events
  | 'onEndReached'
  | 'onRefresh'
  // Slider events
  | 'onValueChange'
  | 'onSlidingComplete'
  | 'onRegionChangeComplete'

export interface STXEvent {
  type: STXEventType
  handler: string
  /** Native event data passed to handler */
  nativeEvent?: unknown
}

// ============================================================================
// Document Types
// ============================================================================

export interface STXDocument {
  /** Version of the IR format */
  version: '1.0.0'

  /** Root component tree */
  root: STXNode

  /** Script exports (state, functions) */
  script: {
    /** Exported variables (initial state) */
    exports: Record<string, unknown>
    /** Function names that can be called */
    functions: string[]
    /** Raw script code (for JS runtime) */
    code: string
  }

  /** Metadata */
  meta: {
    /** Source file path */
    source: string
    /** Compilation timestamp */
    compiledAt: number
    /** Headwind config used */
    headwindConfig?: string
    /** What the compiler could not translate exactly (unknown icons, classes). */
    warnings?: string[]
  }

  /**
   * The page's title (`useHead({ title })` in a server script, `@title`):
   * the screen's navigation title before its own script names another.
   */
  title?: string

  /** The layout's chrome, which the screen does not draw (layout-chrome.ts). */
  chrome?: NativeLayoutChrome
}

/** A link of a layout's chrome: a tab, or a navigation-bar button. */
export interface NativeChromeItem {
  /** The app path it opens, as the web writes it (`/plans`). */
  path: string
  title: string
  /** An SF Symbol name. */
  symbol?: string
}

/** What a layout marked as chrome (`data-native-chrome`), by where it goes. */
export interface NativeLayoutChrome {
  /** `data-native-chrome="tabs"`: the app's tab bar. */
  tabs: NativeChromeItem[]
  /** `data-native-chrome="bar"`: the navigation bar's buttons. */
  bar: NativeChromeItem[]
}

// ============================================================================
// Factory Functions
// ============================================================================

export function createNode(
  type: STXComponentType | string,
  props: Record<string, unknown> = {},
  style: STXStyle = {},
  events: Record<string, string> = {},
  children: (STXNode | string)[] = []
): STXNode {
  return { type, props, style: withoutIntrinsicFrame(type, style), events, children }
}

/**
 * Controls the platform draws at their own size, and the dimensions a style may
 * not set on them.
 *
 * A UISwitch is about 63 points wide on iOS 26 whatever its frame says, and it
 * draws from the frame's leading edge. A web rule sizing the switch's box
 * (`.set-switch { width: 3.1875rem; height: 1.9375rem }`, the size of the web's
 * drawn switch) reached it as a 51 by 31 frame, and the switch ran 11 points
 * past the end of its row. A spinner draws at its `size` the same way, and a
 * slider's track at the platform's height; a slider's width is its length, and
 * stays.
 */
const INTRINSIC_FRAME: Record<string, readonly string[]> = {
  Switch: ['width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'aspectRatio'],
  ActivityIndicator: ['width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'aspectRatio'],
  Slider: ['height', 'minHeight', 'maxHeight'],
}

/** `style` without the dimensions a control of this type draws for itself (the same object when there are none). */
export function withoutIntrinsicFrame<T extends object>(type: string, style: T): T {
  const fixed = INTRINSIC_FRAME[type]
  if (!fixed || !fixed.some(key => key in style)) return style
  const kept = { ...style }
  for (const key of fixed) Reflect.deleteProperty(kept, key)
  return kept
}

export function createDocument(
  root: STXNode,
  script: STXDocument['script'],
  meta: Partial<STXDocument['meta']> = {}
): STXDocument {
  return {
    version: '1.0.0',
    root,
    script,
    meta: {
      source: meta.source || 'unknown',
      compiledAt: meta.compiledAt || Date.now(),
      headwindConfig: meta.headwindConfig,
    },
  }
}

// ============================================================================
// Utility Types
// ============================================================================

/** Platform-specific style overrides */
export interface PlatformStyles {
  ios?: Partial<STXStyle>
  android?: Partial<STXStyle>
  web?: Partial<STXStyle>
}

/** Conditional style based on state */
export interface ConditionalStyle {
  condition: string // JavaScript expression
  style: STXStyle
}
