/**
 * STX Composables
 *
 * Nuxt-style reactive utilities for browser APIs.
 * These composables provide a streamlined, reactive interface to common browser features.
 *
 * @example
 * ```ts
 * // Import from a subpath directly (preferred in non-bundled modules):
 * import { useHotkey } from '@stacksjs/stx/composables/use-keyboard'
 *
 * // Or import named composables from the barrel — `<script client>` unwraps
 * // pure re-export barrels to each composable's own module in the page registry:
 * import {
 *   useStorage,
 *   useCookie,
 *   useClipboard,
 *   useMediaQuery,
 *   useNetwork,
 *   useWindowSize,
 * } from '@stacksjs/stx/composables'
 * ```
 */

// Storage. `useLocalStorage` / `useSessionStorage` return a Signal<T> matching
// the runtime contract and the ambient stx.d.ts; the old StorageRef shape was
// removed in #1797 as part of the dual-impl unification. Migrate `.value` reads
// to `s()` and `.value = x` writes to `s.set(x)` (`.set()` is unchanged); for
// `.remove()` / `.subscribe()` / custom serializers use `useStorage`, which
// still returns a StorageRef.
export {
  useStorage,
  useLocalStorage,
  useSessionStorage,
  keptState,
  forgetKeptState,
  KEPT_STATE_PREFIX,
  type KeptStateOptions,
  clearStorage,
  getStorageKeys,
  getStorageSize,
  type StorageType,
  type UseStorageOptions,
  type StorageRef,
} from './use-storage'

// Cookies. `useCookie` returns a Signal<string> matching the runtime contract;
// the old `CookieRef` shape was removed in #1710 as part of the dual-impl
// unification. Migrate `.value` reads to `c()` and `.value = x` writes to
// `c.set(x)`; remove via `c.set('')`.
export {
  useCookie,
  useCookies,
  getCookie,
  setCookie,
  removeCookie,
  parseCookies,
  clearCookies,
  type CookieOptions,
} from './use-cookie'

// Clipboard
export {
  useClipboard,
  copyToClipboard,
  type ClipboardRef,
} from './use-clipboard'
export {
  useClipboardImage,
  type ClipboardImageControls,
  type ClipboardImageResult,
} from './use-clipboard-image'

// Media Queries
export {
  useMediaQuery,
  usePreferredDark,
  usePreferredLight,
  usePreferredReducedMotion,
  usePreferredContrast,
  useBreakpoint,
  useIsMobile,
  useIsTablet,
  useIsDesktop,
  breakpoints,
  type MediaQueryRef,
} from './use-media-query'

export { useScrollLock } from './use-scroll-lock'

// Network
export {
  useNetwork,
  useOnline,
  type NetworkState,
  type NetworkRef,
} from './use-network'

// Writes that survive having no network, and forgetting offline data on sign-out
export { applyOfflineUpdate, cacheMedia, clearOfflineData, onOfflineUpdateReady } from './use-offline'
// Data kept per account, shown at once and refreshed behind
export {
  cachedQuery,
  flushKeptState,
  setKeptScope,
  type CachedQuery,
  type CachedQueryOptions,
  type KeptScope,
} from './use-cached-query'
// One request for every caller that wants the same answer
export { sharedRequest, type SharedRequest, type SharedRequestOptions } from '../shared-request'
export {
  useOutbox,
  type Outbox,
  type OutboxEntry,
  type OutboxOptions,
  type OutboxSendResult,
} from './use-outbox'

// Window
export {
  useWindowSize,
  useScroll,
  useVisibility,
  useTitle,
  useFavicon,
  type WindowSize,
  type ScrollPosition,
  type WindowSizeRef,
  type ScrollRef,
  type VisibilityRef,
} from './use-window'

// Geolocation
export {
  useGeolocation,
  useGeolocationWatch,
  getCurrentPosition,
  calculateDistance,
  type GeolocationCoords,
  type GeolocationState,
  type GeolocationOptions,
  type GeolocationRef,
} from './use-geolocation'

// Mouse & Pointer
export {
  useMouse,
  useMouseInElement,
  usePointer,
  type MouseState,
  type MouseOptions,
  type MouseRef,
  type ElementMouseState,
  type ElementMouseRef,
} from './use-mouse'

// Keyboard
export {
  useKeyboard,
  useHotkey,
  useKeyPressed,
  useKeySequence,
  shortcuts,
  type KeyboardState,
  type KeyboardOptions,
  type KeyboardRef,
  type HotkeyOptions,
} from './use-keyboard'

// Intersection Observer
export {
  useIntersectionObserver,
  useElementVisibility,
  useLazyLoad,
  useInfiniteScroll,
  useIntersectionObserverMultiple,
  type IntersectionObserverOptions,
  type IntersectionState,
  type IntersectionObserverRef,
} from './use-intersection-observer'

// Fetch & Async Data. `useFetch` now returns Signal-shaped state
// ({ data, loading, error, refetch, ... }) matching the runtime contract;
// the old Vue-style `{ get, subscribe, refresh, execute, abort }` shape
// (and the `FetchState` interface that went with it) was removed in
// #1726 as part of the dual-impl unification.
export {
  useFetch,
  useAsyncData,
  type AsyncDataOptions,
  usePost,
  clearFetchCache,
  clearServerData,
  prefetch,
  type FetchOptions,
  type FetchRef,
} from './use-fetch'

// Fullscreen
export {
  useFullscreen,
  toggleFullscreen,
  isInFullscreen,
  type FullscreenState,
  type FullscreenOptions,
  type FullscreenRef,
} from './use-fullscreen'

// Notifications
export {
  useNotification,
  notify,
  canNotify,
  requestNotificationPermission,
  notifications,
  type NotificationPermission,
  type NotificationState,
  type NotificationOptions,
  type NotificationRef,
} from './use-notification'

// Share
export {
  useShare,
  share,
  shareURL,
  shareText,
  shareFiles,
  shareCurrentPage,
  shareWithFallback,
  createShareableFile,
  type ShareControls,
  type ShareData,
  type ShareOutcome,
  type SharePayload,
  type SharePlatform,
  type ShareRef,
  type ShareResult,
} from './use-share'

// Permissions
export {
  usePermission,
  usePermissions,
  isPermissionGranted,
  hasCameraPermission,
  hasMicrophonePermission,
  hasGeolocationPermission,
  hasNotificationPermission,
  requestMediaPermissions,
  permissionGroups,
  type PermissionName,
  type PermissionState,
  type PermissionStatus,
  type PermissionRef,
  type MultiPermissionRef,
} from './use-permissions'

// Resize Observer
export {
  useResizeObserver,
  useResizeObserverMultiple,
  useElementSize,
  hasResizeObserver,
  type ResizeObserverSize,
  type ResizeObserverState,
  type ResizeObserverOptions,
  type ResizeObserverRef,
} from './use-resize-observer'

// Battery
export {
  useBattery,
  getBatteryLevel,
  isCharging,
  hasBattery,
  type BatteryState,
  type BatteryRef,
} from './use-battery'

// Speech Recognition & Synthesis
export {
  useSpeechRecognition,
  useSpeechSynthesis,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speak,
  stopSpeaking,
  getVoices,
  type SpeechGrammarList,
  type SpeechRecognitionOptions,
  type SpeechRecognitionState,
  type SpeechRecognitionResult,
  type SpeechRecognitionRef,
  type SpeechSynthesisOptions,
  type SpeechSynthesisState,
  type SpeechSynthesisRef,
} from './use-speech'

// Broadcast Channel
export {
  useBroadcastChannel,
  broadcast,
  isBroadcastChannelSupported,
  type BroadcastChannelState,
  type BroadcastChannelOptions,
  type BroadcastChannelRef,
} from './use-broadcast-channel'

// WebSocket
export {
  useWebSocket,
  isWebSocketSupported,
  type WebSocketStatus,
  type WebSocketState,
  type WebSocketOptions,
  type WebSocketRef,
} from './use-websocket'

// Broadcasting Channels (ts-broadcasting)
export {
  useChannel,
  type ChannelState,
  type ChannelOptions,
  type ChannelRef,
} from './use-channel'

// Device Orientation & Motion
export {
  useDeviceOrientation,
  useDeviceMotion,
  useParallax,
  isDeviceOrientationSupported,
  isDeviceMotionSupported,
  requestOrientationPermission,
  requestMotionPermission,
  type DeviceOrientationState,
  type DeviceMotionState,
  type DeviceOrientationRef,
  type DeviceMotionRef,
} from './use-device-orientation'

// Mutation Observer
export {
  useMutationObserver,
  useAttributeObserver,
  useChildListObserver,
  useTextObserver,
  isMutationObserverSupported,
  type MutationObserverState,
  type MutationObserverOptions,
  type MutationObserverRef,
} from './use-mutation-observer'

// Event Source (SSE)
export {
  useEventSource,
  useSSE,
  isEventSourceSupported,
  type EventSourceStatus,
  type EventSourceState,
  type EventSourceOptions,
  type EventSourceRef,
} from './use-event-source'

// Idle Detection
export {
  useIdle,
  useIdleState,
  useLastActive,
  useAutoLogout,
  type IdleState,
  type IdleOptions,
  type IdleRef,
} from './use-idle'

// Text Selection
export {
  useTextSelection,
  useElementTextSelection,
  useSelectionPopup,
  useCopySelection,
  type TextSelectionState,
  type TextSelectionOptions,
  type TextSelectionRef,
} from './use-text-selection'

// Wake Lock
export {
  useWakeLock,
  useAutoWakeLock,
  useConditionalWakeLock,
  isWakeLockSupported,
  type WakeLockControls,
  type WakeLockState,
  type WakeLockRef,
} from './use-wake-lock'

// Eye Dropper (Color Picker)
export {
  useEyeDropper,
  useColorHistory,
  pickColor,
  hexToRgb,
  hexToHsl,
  isEyeDropperSupported,
  type EyeDropperState,
  type EyeDropperResult,
  type EyeDropperOptions,
  type EyeDropperRef,
} from './use-eye-dropper'

// Router / Navigation
export {
  navigate,
  goBack,
  goForward,
  useRoute,
  useSearchParams,
  type NavigateOptions,
  type RouteInfo,
  type SearchParamsCommitOptions,
  type SearchParamsRef,
} from './use-router'

// Data Fetching (Query / Mutation)
export {
  type UseQueryOptions,
  type UseQueryResult,
  type UseMutationOptions,
  type UseMutationResult,
} from './use-query'

// Event Listener
export {
  useEventListener,
  type UseEventListenerOptions,
  type EventListenerRef,
} from './use-event-listener'

// Meta Tags
export {
  useMeta,
  type UseMetaOptions,
  type MetaRef,
} from './use-meta'

// Timers
export {
  useDebounce,
  useDebounceFn,
  useDebouncedValue,
  refDebounced,
  useThrottle,
  useThrottleFn,
  useInterval,
  useTimeout,
  useTimeoutFn,
  type DebouncedFn,
  type ThrottledFn,
  type DebouncedValueRef,
  type IntervalOptions,
  type IntervalRef,
  type TimeoutRef,
} from './use-timer'

// Utilities
export {
  useToggle,
  useCounter,
  useClickOutside,
  useFocus,
  useAsync,
  type ToggleRef,
  type CounterOptions,
  type CounterRef,
  type ClickOutsideRef,
  type FocusRef,
  type AsyncState,
  type AsyncRef,
  type AsyncOptions,
} from './use-utilities'

// Color Mode
export {
  useColorMode,
  useDark,
  type ColorMode,
  type ColorModeOptions,
  type ColorModeRef,
  type DarkRef,
} from './use-color-mode'

// `defineForm` was reachable from a `<script client>` block (#1846) and listed
// in SERVER_ONLY_COMPOSABLES, but never re-exported here. That list is checked
// against this barrel — "exactly the composable exports the runtime does not
// provide" — so an entry with no export behind it failed the guard, while
// `framework-composables.ts` needs the entry to know to bundle it. One missing
// re-export, two contradictory test suites. See #1849.
export { defineForm, useForm } from './use-form'

// Inline AI-style ghost text for a text field: debounce, abort, stale discard, accept.
// Demand-bundled for client scripts like useForm.
export { useCompletion, type Completion, type CompletionContext, type CompletionMeta, type UseCompletionOptions } from './use-completion'
export { useSuggestions, type SuggestionContext, type Suggestions, type SuggestionSource, type UseSuggestionsOptions } from './use-suggestions'

// A long list drawn through a window of its rows. Demand-bundled for client scripts.
export { useVirtualList, type UseVirtualList, type UseVirtualListOptions, type VirtualRow } from './use-virtual-list'

// Authenticated server broadcasts, demand-bundled for client scripts.
export { useBroadcastStream, type BroadcastStreamFrame, type BroadcastStreamClientOptions, type BroadcastStreamError } from './use-broadcast-stream'

// Breathing exercises: a step-by-step pacer and generated ambient sound,
// demand-bundled for client scripts. The pure helpers (positionAt, pacerScale,
// endStepEarly, seekBreath) are imported from the module path.
export {
  useBreathPacer,
  type BreathPacer,
  type BreathPacerOptions,
  type BreathPacerStep,
  type BreathPosition,
  type BreathStepKind,
} from './use-breath-pacer'
export { useAmbientSound, type AmbientGenre, type AmbientSound } from './use-ambient-sound'

export { useAnimationFrame, type AnimationFrameOptions, type AnimationFrameControls } from './use-animation-frame'
export { useHaptics, type HapticsControls, type HapticImpactStyle, type HapticNotificationStyle } from './use-haptics'
export {
  useKineticCamera,
  type KineticCameraControls,
  type KineticCameraOptions,
  type KineticCameraState,
  type KineticPanEvent,
  type KineticPinchEvent,
} from './use-kinetic-camera'
