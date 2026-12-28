/**
 * `@stacksjs/stx/native`: stx templates as native iOS/Android screens.
 *
 * A `.stx` screen compiles to rendered IR plus a binding manifest that Craft
 * draws with UIKit (and Android views). The ordinary stx signals runtime owns
 * client state and sends targeted native-tree mutations without a WebView.
 *
 * @example
 * ```ts
 * import { compileNativeBundle } from '@stacksjs/stx/native'
 *
 * const { outFile, diagnostics } = await compileNativeBundle({
 *   screens: { Today: 'resources/native/Today.stx' },
 *   initialScreen: 'Today',
 *   minify: true,
 *   outFile: 'dist/native-screen.js',
 * })
 * ```
 *
 * From the command line: `stx native compile --format bundle --output native-screen.js`.
 */

// Compiler exports
export * from './compiler/ir'
export * from './compiler/grid-position'
export * from './compiler/utilities-to-style'
export * from './compiler/html-to-ir'
export * from './compiler/client-script'
export * from './compiler/render-screen'
export * from './compiler/bundle'
export * from './compiler/browser'
export * from './compiler/icons'
export * from './cli'
export type * from './runtime/craft'
export * from './runtime/shared-screen'
export * from './composables/index'
export * from './hot-reload/server'
export * from './live-activity'
export * from './floating-actions'
export * from './floating-search-bar-web'
export * from './launch-splash'
export * from './session'
export * from './pull-refresh'

// Bridge exports
export * from './bridge/protocol'

// Component exports
export * from './components/primitives'

// Re-export types
export type {
  STXNode,
  STXStyle,
  STXDocument,
  STXComponentType,
  STXEventType,
} from './compiler/ir'

export type {
  ViewProps,
  TextProps,
  TextSpan,
  ButtonProps,
  LinkProps,
  ImageProps,
  MapProps,
  MapPolylineProps,
  MapMarkerProps,
  MapRegion,
  MapCoordinate,
  MapTileOverlay,
  MapEdgePadding,
  TextInputProps,
  ScrollViewProps,
  FlatListProps,
  ModalProps,
  SwitchProps,
  SliderProps,
  PickerOption,
  PickerProps,
  NativeSegmentOption,
  NativeSegmentedControlProps,
} from './components/primitives'

// Hot Reload exports
export {
  getHotReloadClient,
  getErrorOverlay,
  initHotReload,
  HotReloadClient,
  ErrorOverlay,
} from './hot-reload/client'

export type {
  HotReloadMessage,
  HotReloadState,
  HotReloadCallback,
  ErrorOverlayOptions,
} from './hot-reload/client'
