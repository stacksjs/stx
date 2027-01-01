import fs from 'node:fs'
import path from 'node:path'
import { resolvePackageDir } from './component-resolution'
import { NATIVE_EVENT_NAMES } from './native/event-names'
import { nativePropName } from './native/prop-names'

/**
 * TypeScript contract specification for a native primitive declared in
 * `packages/stx/src/native/components/primitives.ts` (#2395).
 */
export interface NativePrimitiveSpec {
  /** Exported props type expression inside `primitives.ts` (e.g. `NativeSegmentedControlProps`). */
  propsType: string
  /** Canonical native component name passed to `nativePropName` (e.g. `'SegmentedControl'`, `'Image'`). */
  nativeType: string
  /** Template prop aliases mapped to canonical keys in `propsType` (e.g. `src` -> `source`). */
  propAliases?: Readonly<Record<string, string>>
  /** Additional optional prop type overrides for engine builtins sharing a tag name (e.g. `<Image>`, `<Icon>`). */
  extraPropsType?: string
}

/**
 * Every native primitive in `ComponentRegistry` that declares a `*Props`
 * interface in `native/components/primitives.ts`.
 */
export const NATIVE_PRIMITIVE_CONTRACTS: Readonly<Record<string, NativePrimitiveSpec>> = {
  View: { propsType: 'ViewProps', nativeType: 'View' },
  SplitView: { propsType: 'SplitViewProps', nativeType: 'SplitView' },
  ScrollView: { propsType: 'ScrollViewProps', nativeType: 'ScrollView' },
  SafeAreaView: { propsType: 'SafeAreaViewProps', nativeType: 'SafeAreaView' },
  KeyboardAvoidingView: { propsType: 'KeyboardAvoidingViewProps', nativeType: 'KeyboardAvoidingView' },
  Text: { propsType: 'TextProps', nativeType: 'Text' },
  TextInput: { propsType: 'TextInputProps', nativeType: 'TextInput' },
  Button: { propsType: 'ButtonProps', nativeType: 'Button' },
  Link: { propsType: 'LinkProps', nativeType: 'Link' },
  TouchableOpacity: { propsType: 'TouchableOpacityProps', nativeType: 'TouchableOpacity' },
  TouchableHighlight: { propsType: 'TouchableHighlightProps', nativeType: 'TouchableHighlight' },
  Pressable: { propsType: 'PressableProps', nativeType: 'Pressable' },
  Switch: { propsType: 'SwitchProps', nativeType: 'Switch' },
  Checkbox: { propsType: 'CheckboxProps', nativeType: 'Checkbox' },
  Slider: { propsType: 'SliderProps', nativeType: 'Slider' },
  Picker: { propsType: 'PickerProps', nativeType: 'Picker' },
  NativeSegmentedControl: { propsType: 'NativeSegmentedControlProps', nativeType: 'SegmentedControl' },
  DatePicker: { propsType: 'DatePickerProps', nativeType: 'DatePicker' },
  Icon: {
    propsType: 'IconProps',
    nativeType: 'Icon',
    // IconBuiltin accepts Iconify `icon`, `size`, `width`, `height` on web templates.
    extraPropsType: '{ icon?: string; size?: string | number; width?: string | number; height?: string | number }',
  },
  Image: {
    propsType: 'ImageProps',
    nativeType: 'Image',
    propAliases: { src: 'source' },
    // StxImageBuiltin shares the `<Image>` tag name on web templates.
    extraPropsType: '{ width?: string | number; height?: string | number; fit?: string; position?: string; loading?: string; decoding?: string; fetchpriority?: string; priority?: boolean | string; sizes?: string; densities?: string; format?: string; quality?: string | number; placeholder?: string; preload?: boolean | string; provider?: string; rounded?: boolean | string; zoomOnHover?: boolean | string; decorative?: boolean | string; srcSet?: string }',
  },
  ImageBackground: {
    propsType: 'ImageBackgroundProps',
    nativeType: 'ImageBackground',
    propAliases: { src: 'source' },
  },
  Video: { propsType: 'VideoProps', nativeType: 'Video', propAliases: { src: 'source' } },
  Map: {
    propsType: 'MapProps',
    nativeType: 'Map',
    extraPropsType: '{ styleUrl?: string; vectorTiles?: unknown; requestHeaders?: Record<string, string> }',
  },
  MapPolyline: { propsType: 'MapPolylineProps', nativeType: 'MapPolyline' },
  MapPolygon: { propsType: 'MapPolygonProps', nativeType: 'MapPolygon' },
  MapMarker: { propsType: 'MapMarkerProps', nativeType: 'MapMarker' },
  RenderSurface: { propsType: 'RenderSurfaceProps', nativeType: 'RenderSurface' },
  FlatList: {
    propsType: 'FlatListProps<any>',
    nativeType: 'FlatList',
    extraPropsType: '{ selectionMode?: string; selectedKeys?: readonly string[]; table?: boolean; initialNumToRender?: number; maxToRenderPerBatch?: number; windowSize?: number; keyExtractor?: (item: any, index: number) => string }',
  },
  SectionList: {
    propsType: 'SectionListProps<any>',
    nativeType: 'SectionList',
    extraPropsType: '{ selectionMode?: string; selectedKeys?: readonly string[]; table?: boolean; initialNumToRender?: number; maxToRenderPerBatch?: number; windowSize?: number; keyExtractor?: (item: any, index: number) => string }',
  },
  Modal: { propsType: 'ModalProps', nativeType: 'Modal' },
  ActivityIndicator: { propsType: 'ActivityIndicatorProps', nativeType: 'ActivityIndicator' },
  StatusBar: { propsType: 'StatusBarProps', nativeType: 'StatusBar' },
  RefreshControl: { propsType: 'RefreshControlProps', nativeType: 'RefreshControl' },
}

/**
 * Universal HTML, STX template, and cross-view native protocol attributes that
 * are always accepted on native primitives without triggering unknown-prop errors.
 */
const UNIVERSAL_PRIMITIVE_PROPS = new Set([
  'class', 'className', 'style', 'id', 'key', 'ref', 'slot', 'role', 'title', 'testID',
  'tabIndex', 'tabindex', 'hidden', 'dir', 'lang', 'draggable',
  'accessibilityActions', 'accessibilityLanguage',
  'pointerEvents', 'hitSlop', 'pressFeedback', 'pressRetentionOffset',
  'contextMenu', 'tooltip', 'celebration', 'opaque', 'ios_solid',
  'focusable', 'hasTVPreferredFocus', 'focusScale', 'tvParallax',
  'nextFocusUp', 'nextFocusDown', 'nextFocusLeft', 'nextFocusRight',
  'material', 'position', 'dragData', 'dragURL', 'dropTypes', 'dropInside',
])

/** True when `attrName` is a universal fallthrough attribute (`data-*`, `aria-*`, `x-*`, `stx-*`, or `UNIVERSAL_PRIMITIVE_PROPS`). */
export function isUniversalPrimitiveAttribute(rawAttrName: string, normalizedProp: string): boolean {
  const bare = rawAttrName.replace(/^:|^v-bind:|^x-bind:/, '')
  const lower = bare.toLowerCase()
  if (lower.startsWith('data-') || lower.startsWith('aria-') || lower.startsWith('stx-'))
    return true
  return UNIVERSAL_PRIMITIVE_PROPS.has(bare) || UNIVERSAL_PRIMITIVE_PROPS.has(normalizedProp)
}

/**
 * Normalize a template attribute name on a native primitive to its canonical
 * props key (handling kebab-case, `nativePropName` protocol casing like
 * `test-id` -> `testID`, and primitive aliases like `src` -> `source`).
 */
export function normalizeNativePrimitiveProp(rawProp: string, spec: NativePrimitiveSpec): string {
  const camel = rawProp.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
  const canonical = nativePropName(camel, spec.nativeType)
  return spec.propAliases?.[canonical] ?? spec.propAliases?.[camel] ?? canonical
}

/** Map a template event attribute (e.g. `@change`, `@refresh`, `@marker-press`) to its native callback prop name. */
export function nativePrimitiveEventProp(rawEventName: string): string | undefined {
  const base = rawEventName.replace(/^@|^v-on:|^x-on:/, '').split('.')[0]
  if (!base) return undefined
  const lower = base.toLowerCase()
  if (NATIVE_EVENT_NAMES[lower])
    return NATIVE_EVENT_NAMES[lower]
  const camel = base.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
  return `on${camel.charAt(0).toUpperCase()}${camel.slice(1)}`
}

/** Resolve the native primitives module specifier (without `.ts`/`.d.ts`) for virtual TS imports. */
export function findNativePrimitivesModule(fromFile?: string): string | null {
  const dirs = [
    import.meta.dir,
    path.resolve(import.meta.dir, '..'),
    path.resolve(import.meta.dir, '..', 'dist'),
    path.resolve(import.meta.dir, '..', 'packages', 'stx', 'dist'),
    path.resolve(import.meta.dir, '..', 'packages', 'stx', 'src'),
  ]
  const execDir = path.dirname(process.execPath)
  dirs.push(
    execDir,
    path.resolve(execDir, '..'),
    path.resolve(execDir, '..', 'dist'),
    path.resolve(execDir, '..', 'packages', 'stx', 'dist'),
    path.resolve(execDir, '..', 'packages', 'stx', 'src'),
  )
  const searchRoots = [
    ...(fromFile ? [path.dirname(fromFile)] : []),
    process.cwd(),
  ]
  for (const root of searchRoots) {
    const pkgDir = resolvePackageDir('@stacksjs/stx', root)
    if (pkgDir)
      dirs.push(path.join(pkgDir, 'dist'), path.join(pkgDir, 'src'))
    dirs.push(
      path.resolve(root, 'packages', 'stx', 'dist'),
      path.resolve(root, 'packages', 'stx', 'src'),
    )
  }
  const seen = new Set<string>()
  for (const dir of dirs) {
    if (seen.has(dir)) continue
    seen.add(dir)
    for (const file of ['primitives.ts', 'primitives.d.ts']) {
      const candidate = path.join(dir, 'native', 'components', file)
      if (fs.existsSync(candidate))
        return candidate.replace(/(?:\.d)?\.ts$/, '').replace(/\\/g, '/')
    }
  }
  return null
}

/** Helper type declarations emitted once whenever a template uses native primitives. */
export const NATIVE_PRIMITIVE_CONTRACT_HELPERS = `
type __StxNativeClassValue = string | Record<string, unknown> | readonly unknown[] | null | undefined;
type __StxNativeStyleValue = string | Record<string, unknown> | readonly unknown[] | null | undefined;
type __StxNativeNormalize<P> = Omit<P, 'class' | 'style'> & {
  class?: __StxNativeClassValue;
  className?: __StxNativeClassValue;
  style?: __StxNativeStyleValue;
};
type __StxNativeStaticBool<P> = { [K in keyof P]?: boolean extends P[K] ? P[K] | 'true' | 'false' : P[K] };
type __StxNativeStaticNum<P> = { [K in keyof P]?: number extends P[K] ? P[K] | string : P[K] };
type __StxNativeStaticNumArray<P> = { [K in keyof P]?: number[] extends P[K] ? P[K] | string : P[K] };
type __StxNativeEvent<P, K> = K extends keyof P
  ? NonNullable<P[K]> extends (...args: infer A) => unknown
    ? A extends [infer First, ...unknown[]] ? First : any
    : any
  : any;
`

/** Classify a static attribute value to pick the right static coercion helper type. */
export function staticNativeBagType(propsType: string, value: string): string {
  const trimmed = value.trim()
  if (trimmed === 'true' || trimmed === 'false')
    return `__StxNativeStaticBool<${propsType}>`
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed))
    return `__StxNativeStaticNum<${propsType}>`
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed) && parsed.every(item => typeof item === 'number' && Number.isFinite(item)))
        return `__StxNativeStaticNumArray<${propsType}>`
    }
    catch {}
  }
  return `Partial<${propsType}>`
}
