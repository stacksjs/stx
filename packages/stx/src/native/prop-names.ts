import { SVG_PROP_NAMES } from './compiler/svg'

/** Native prop names whose exact spelling is part of the host protocol. */
const NATIVE_PROP_NAMES = [
  // A drawing's attributes: `viewbox` from the HTML parser, `stroke-width`
  // from a template, both read as one spelling by the renderers.
  ...SVG_PROP_NAMES,
  'accessibilityActions', 'accessibilityHidden', 'accessibilityHint', 'accessibilityLabel', 'accessibilityLanguage', 'accessibilityLiveRegion', 'accessibilityRole', 'accessibilityState', 'accessibilityValue',
  'barStyle', 'activeOpacity', 'alwaysBounceHorizontal', 'alwaysBounceVertical', 'animationType', 'autoCapitalize',
  'autoComplete', 'autoCorrect', 'autoFocus', 'autoGrow', 'controlSize', 'contentContainerStyle', 'currentTime', 'defaultSource', 'defaultValue',
  'ellipsizeMode', 'hidesWhenStopped', 'hitSlop', 'imageStyle', 'initialNumToRender',
  'ios_backgroundColor', 'ios_solid', 'keyboardDismissMode', 'keyboardShouldPersistTaps', 'keyboardType',
  'keyboardVerticalOffset', 'keyExtractor', 'listRole', 'maxLength', 'mostRecentEventCount', 'maximumDate', 'maximumTrackTintColor', 'maximumValue',
  'maxToRenderPerBatch', 'minimumDate', 'minimumTrackTintColor', 'minimumValue', 'minuteInterval', 'numberOfLines',
  'numColumns', 'objectFit', 'objectPosition', 'onEndReachedThreshold', 'pageIndex', 'pagingEnabled', 'passwordRules', 'placeholderTextColor', 'pointerEvents',
  'presentationStyle', 'sheetDetents', 'selectedDetent', 'grabberVisible', 'tintColor', 'clearButtonMode', 'nonModal', 'dismissOnOutsideTap',
  'pressFeedback', 'pressRetentionOffset', 'progressBackgroundColor', 'progressViewOffset', 'refreshControl', 'resizeMode',
  'returnKeyType', 'scrollEnabled', 'scrollTarget', 'secureTextEntry', 'selectedValue', 'selectionColor',
  'showsHorizontalScrollIndicator', 'showsVerticalScrollIndicator',
  'stickyHeaderIndices', 'swipeDirection', 'swipeEnabled', 'swipeOpen', 'swipeReveal', 'testID', 'textContentType', 'thumbColor', 'thumbTintColor', 'titleColor', 'trackColor',
  'underlayColor', 'windowSize',
  'initialRegion', 'tileOverlay', 'edgePadding', 'fitToBounds', 'showsUserLocation', 'zoomEnabled', 'rotateEnabled', 'pitchEnabled', 'mapType', 'fillColor', 'strokeColor', 'pinColor',
  'showsCompass', 'showsScale', 'cameraPitch', 'cameraHeading',
  // A Map's vector basemap and the headers its tile requests carry (craft-native/craft#621).
  'styleUrl', 'vectorTiles', 'requestHeaders',
  // A one-line TextInput's anchored suggestions list (craft-native/craft#623).
  'suggestionsLoading', 'suggestionsEmptyText', 'suggestionsMaxHeight',
  'autoScrollBottom', 'scrollKey',
  // An inline completion drawn after the caret of a multi-line TextInput.
  'ghostText',
  // A Sidebar's row height, its label size and weight, and how far the
  // selection pill stands in from the edges and a row's content from the pill.
  'rowHeight', 'labelFontSize', 'labelFontWeight', 'selectionInset', 'contentInset',
  // A video floating in Picture in Picture, and one element across an
  // animated change (craft.animation.next).
  'pictureInPicture', 'transitionID',
  // Drag and drop on a pointer host: what a drag carries (`dragData`, any JSON),
  // the URL another app receives (`dragURL`), the kinds a drop target accepts
  // (`dropTypes`), and whether it reports `inside` as well as before and after.
  'dragData', 'dragURL', 'dropTypes', 'dropInside',
  // A field that selects all it holds when it takes focus (an address bar).
  'selectTextOnFocus',
  // A button drawn as its glyph alone, its words kept as its name.
  'iconOnly',
  // Native UIContextMenuInteraction / PopupMenu items, tooltips, milestone celebrations, and skeleton pulse.
  'contextMenu', 'tooltip', 'celebration', 'pulse',
  // CraftMacTable-backed FlatList selection props (craft-native/craft#624).
  'selectionMode', 'selectedKeys',
  // SplitView container & pane layout props (CraftMacSplit / NSSplitView).
  'orientation', 'dividerStyle', 'dividerColor', 'autosaveName', 'minSize', 'maxSize', 'initialSize', 'collapsible', 'collapsed',
  // Native & universal Terminal view props (CraftMacTerminalView / CraftNativeTerminalView / Web Canvas).
  'endpoint', 'sessionId', 'hostId', 'rows', 'cursor', 'cursorStyle', 'palette', 'fontFamily', 'fontSize', 'optionAsMeta', 'focused', 'mouseTracking', 'searchQuery', 'activeMatchLine', 'scrollToBottom',
  // TV Focus Engine, Siri Remote, Liquid Glass material, and Spatie 2D Grid positioning.
  'focusable', 'hasTVPreferredFocus', 'focusScale', 'tvParallax',
  'nextFocusUp', 'nextFocusDown', 'nextFocusLeft', 'nextFocusRight',
  'material', 'position', 'gradients', 'clipPaths', 'fillGradientId', 'clipPathId', 'destinations',
]

/**
 * Native props that are booleans, where an attribute written bare means true
 * as it does in HTML. HTML hands a bare attribute over as an empty string, so
 * `<video controls>` or a folded `:multiline="true"` reached the host as "".
 */
export const NATIVE_BOOLEAN_PROPS = new Set([
  'alwaysBounceHorizontal', 'alwaysBounceVertical', 'animating', 'autoCorrect', 'autoFocus', 'autoGrow', 'autoplay', 'autoPlay', 'bounces', 'controls', 'disabled', 'draggable', 'dropInside',
  'editable', 'hidesWhenStopped', 'horizontal', 'indeterminate', 'inverted', 'ios_solid', 'loop', 'multiline', 'muted', 'pagingEnabled', 'paused',
  'refreshing', 'scrollEnabled', 'secureTextEntry', 'selectable', 'selectTextOnFocus', 'showsHorizontalScrollIndicator',
  'showsVerticalScrollIndicator', 'transparent', 'visible', 'nonModal', 'dismissOnOutsideTap',
  'fitToBounds', 'showsUserLocation', 'zoomEnabled', 'rotateEnabled', 'pitchEnabled', 'showsCompass', 'showsScale',
  'pictureInPicture', 'grabberVisible', 'iconOnly', 'opaque', 'swipeEnabled', 'swipeOpen', 'pulse', 'suggestionsLoading', 'table',
  'collapsible', 'collapsed', 'focusable', 'hasTVPreferredFocus', 'tvParallax', 'focused', 'mouseTracking',
])

const nativePropNames = new Map(
  NATIVE_PROP_NAMES.map(name => [normaliseKey(name), name]),
)

function normaliseKey(name: string): string {
  return name.replace(/[-_]/g, '').toLowerCase()
}

const propNameCache = new Map<string, string>()

/** Restore a native protocol prop after HTML lowercasing or kebab-case binding emission. */
export function nativePropName(name: string, type?: string): string {
  // HTML media uses src; the native media contract uses source. Keep this
  // type-specific so metadata on views and legacy source values are unchanged.
  if ((type === 'Image' || type === 'Video') && name.toLowerCase() === 'src') return 'source'
  // Asked on every attribute write; the answer depends on the name alone.
  let prop = propNameCache.get(name)
  if (prop === undefined) {
    prop = nativePropNames.get(normaliseKey(name)) ?? name
    if (propNameCache.size >= 2000) propNameCache.clear()
    propNameCache.set(name, prop)
  }
  return prop
}
