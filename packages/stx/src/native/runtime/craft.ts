import type { NativeLiveActivities } from '../live-activity'
/**
 * The `craft` object a native screen's script sees, typed.
 *
 * The shared native screen adapter and the Craft host install it on
 * `globalThis` before the script runs. A screen written in TypeScript can name it:
 *
 * ```ts
 * import type { NativeCraft } from '@stacksjs/stx/native'
 * const craft = (globalThis as unknown as { craft: NativeCraft }).craft
 * craft.navigation.open(`/m/workout/${id}`)
 * ```
 */

/** One choice in a bar button's native menu. */
/** One keyframe of a timeline track. Between two, values are linear; two at one `offset` are a jump. */
export interface NativeAnimationKeyframe {
  /** Progress through the timeline, `0..1`. */
  offset: number
  opacity?: number
  translateX?: number
  translateY?: number
  scale?: number
  cornerRadius?: number
  backgroundColor?: string
}

/** What `craft.animation.play` plays: up to 128 tracks of 2 to 256 keyframes. */
export interface NativeAnimationTimeline {
  /** Seconds, up to 30. */
  duration: number
  /** `target` is the `testID` or `transitionID` of the view a track moves. */
  tracks: Array<{ target: string, keyframes: NativeAnimationKeyframe[] }>
}

/** How `navigation.open` shows the path it opens. */
export interface NativeOpenOptions {
  /**
   * `'cover'`: over everything (the tab bar and the floating actions
   * included), sliding up, first in a navigation stack of its own with a close
   * button. Paths opened from it push inside it, and Back from its first
   * screen closes it. Left out, the path is pushed as before.
   */
  presentation?: 'cover'
}

export interface NativeNavigationMenuItem {
  id: string
  title: string
  /** An SF Symbol name. */
  symbol?: string
  disabled?: boolean
  destructive?: boolean
  /** Where choosing it goes (`craft.navigation.open`). Left out on the screen it opens. */
  open?: string
  /** How `open` is shown: `'cover'` opens it over everything (see NativeOpenOptions). */
  presentation?: NativeOpenOptions['presentation']
  /** Kept in the screen; the host only sees the id. */
  onPress?: (event: { id: string }) => unknown
}

export interface NativeNavigationButton {
  id: string
  /** An SF Symbol name. */
  symbol?: string
  title?: string
  /** A picture (https URL), drawn round like an account button; the symbol or title shows until it loads. */
  image?: string
  color?: string
  accessibilityLabel?: string
  variant?: 'accent' | 'account' | 'neutral'
  badge?: number
  badgeStyle?: 'count' | 'dot'
  /**
   * Choices the button opens in a native menu instead of being pressed
   * itself. Choosing one runs its `onPress` or opens its `open` path, and
   * reaches `onButton` listeners with the choice's id.
   */
  menu?: NativeNavigationMenuItem[]
  /** Kept in the screen; the host only sees the id. */
  onPress?: (event: { id: string }) => unknown
}

/** Update one tab without replacing its stack, symbol or selection. */
export interface NativeTabItemOptions {
  id: string
  /** Null restores the configured caption. */
  title?: string | null
  iconText?: string | null
  /** A platform symbol drawn in place of the configured one; null restores it. */
  symbol?: string | null
  /** The symbol while this tab is selected; null falls back to `symbol`, then the configured one. */
  selectedSymbol?: string | null
  /** Icon-only color; null restores the normal selected/unselected tint. */
  iconTint?: string | null
  /** The color while this tab is selected; null falls back to `iconTint`. */
  selectedIconTint?: string | null
  /** A subtle pulse, suppressed while inactive or when reduced motion is enabled. */
  iconPulse?: boolean
  /** The pulse while this tab is selected; null falls back to `iconPulse`. */
  selectedIconPulse?: boolean | null
  image?: string | null
  badge?: string | null
  accessibilityLabel?: string | null
}

/** One destination offered by a floating action's compact popup. */
export interface NativeAccessoryMenuItem {
  path: string
  title: string
  symbol?: string
  /** Read in place of `title` when the title alone is not enough. */
  accessibilityLabel?: string
  /** Short text drawn at the item's trailing end (an unread count, "New"): at most 8 characters. */
  badge?: string
  /** `'cover'`: choosing it opens `path` over everything (see NativeOpenOptions). Left out, it is pushed. */
  presentation?: NativeOpenOptions['presentation']
}

export interface NativeAccessoryCompanion {
  path: string
  title: string
  symbol: string
  accessibilityLabel?: string
  /** `'cover'`: a tap opens `path` over everything (see NativeOpenOptions). Left out, it is pushed. */
  presentation?: NativeOpenOptions['presentation']
  /**
   * On: drawn in the app's tint, filled where the symbol has a fill, and
   * announced as selected. For a mode the action switched (Maps' location
   * arrow while tracking); the host already draws an action this way while
   * the screen at its `path` is showing.
   */
  selected?: boolean
  /** Opens beside the pressed button. Dismissal leaves the current screen intact. */
  menu?: NativeAccessoryMenuItem[]
}

/** Floating actions over the tab bar, in companion order followed by the primary action. */
export interface NativeTabAccessoryGroup extends Omit<NativeAccessoryCompanion, 'menu'> {
  badge?: string | null
  /**
   * Read after the label in place of the badge (Craft main 16d0003b9). `''`
   * reads nothing there, for a label that already says the count.
   */
  accessibilityValue?: string
  iconOnly?: boolean
  /** Join the icons in one material capsule, above the trailing edge of the tab bar.
   * Vertical reads top to bottom; horizontal reads in the host's layout direction.
   * Omit to retain separate controls. A grouped layout implies iconOnly.
   */
  layout?: 'vertical' | 'horizontal'
  companions?: NativeAccessoryCompanion[]
  menu?: never
}

/**
 * One round action beside the tab bar, which narrows to make room for it. It
 * is the only action (no companions), and it may open a menu: a tap shows
 * `menu` when it has one and opens `path` when it does not.
 */
export interface NativeTabAccessoryBeside extends Omit<NativeAccessoryCompanion, 'menu'> {
  layout: 'beside'
  badge?: string | null
  /**
   * Read after the label in place of the badge (Craft main 16d0003b9). `''`
   * reads nothing there, for a label that already says the count.
   */
  accessibilityValue?: string
  menu?: NativeAccessoryMenuItem[]
  companions?: never
  iconOnly?: never
}

/** Center search capsule inside a Mail-style Liquid Glass floating bottom dock. */
export interface NativeTabAccessorySearchConfig {
  /** Placeholder text drawn inside the glass capsule (default "Search"). */
  placeholder?: string
  /** Destination route opened when the glass capsule is tapped (e.g. "/search"). */
  path?: string
  /** Leading SF Symbol name inside the search capsule (default "magnifyingglass"). */
  symbol?: string
  /** VoiceOver / TalkBack label for the search capsule. */
  accessibilityLabel?: string
  /** Presentation mode when opening `path`. */
  presentation?: NativeOpenOptions['presentation']
}

/**
 * Apple Mail-style Liquid Glass floating search bar dock: an optional circular
 * leading orb, a flexible center glass search capsule, and a trailing circular
 * action orb (with optional badge or menu).
 */
export interface NativeTabAccessorySearchBar extends Omit<NativeAccessoryCompanion, 'menu'> {
  layout: 'searchBar'
  badge?: string | null
  accessibilityValue?: string
  menu?: NativeAccessoryMenuItem[]
  leading?: NativeAccessoryCompanion & { badge?: string | null }
  search: NativeTabAccessorySearchConfig
  /** When true (default), replaces the bottom tab bar while this dock is active. */
  replacesTabBar?: boolean
  companions?: never
  iconOnly?: never
}

/** What the host draws floating actions from (see `floatingActions` / `floatingSearchBar` in `@stacksjs/stx/native`). */
export type NativeTabAccessory = NativeTabAccessoryGroup | NativeTabAccessoryBeside | NativeTabAccessorySearchBar

export interface NativeNavigationOptions {
  title?: string
  /** Inline and large title colour. Null restores the host default; undefined resumes the shared chrome colour. */
  titleColor?: string | null
  largeTitle?: boolean
  hidden?: boolean
  /** Hide the app's tab bar while this screen is visible. */
  tabBarHidden?: boolean
  /** Allow the iOS interactive back gesture. Defaults to true. */
  swipeBack?: boolean
  backTitle?: string
  leftButtons?: NativeNavigationButton[]
  rightButtons?: NativeNavigationButton[]
  /** A destination beside the tab pill. Compact actions may carry up to two companion destinations; null removes the group. */
  tabAccessory?: NativeTabAccessory | null
  tabItem?: NativeTabItemOptions
  /**
   * The band under the status bar and the bar's buttons as content scrolls
   * beneath them: `'fade'` blurs it in, `'system'` is the platform's own
   * edge (the host's default), `'none'` draws nothing there.
   */
  topEdge?: 'fade' | 'system' | 'none'
  /**
   * Keep this screen in its stack (Craft 0.0.539 and later): nothing takes it
   * out, not Back in any form, a tab tapped again, `popToRoot()`, a replace,
   * an open that would pop to another screen, nor a cover's own close. The
   * screen hears each refusal (`navigation.onRemoveBlocked`) and lets one
   * happen with `navigation.proceed(id)`. Set it back to false when done.
   */
  preventRemove?: boolean
}

/** What a screen kept by `preventRemove` was spared, and how to let it happen. */
export interface NativeRemoval {
  /** For `navigation.proceed(id)`: only the latest refusal can be carried through. */
  id: string
  /** What would have removed the screen. `closeCover` is a cover's own close button. */
  action: 'back' | 'popToRoot' | 'tabReselect' | 'replace' | 'open' | 'closeCover'
}

/** A button every screen of the app carries, unless the screen is where it goes. */
export interface NativeChromeButton extends NativeNavigationButton {
  /**
   * The path of the app this button opens (`/m/calendar`). It is pressed as
   * `navigation.open(open)` unless it has an `onPress` of its own, and it is
   * left off the screen already at that path.
   */
  open?: string
  /** How `open` is shown: `'cover'` opens it over everything (see NativeOpenOptions). */
  presentation?: NativeOpenOptions['presentation']
  /** Screens (`craft.route.name`) it is left off as well. */
  hideOn?: string[]
}

/**
 * The app's chrome: the bar buttons and tab updates every screen shares.
 *
 * A screen's own `leftButtons`/`rightButtons` come first and the chrome's
 * follow; a screen button with a chrome button's id gives way to it.
 */
export interface NativeNavigationChrome {
  /** Default inline and large title colour. An explicit screen colour takes precedence over shared updates. */
  titleColor?: NativeNavigationOptions['titleColor']
  leftButtons?: NativeChromeButton[]
  rightButtons?: NativeChromeButton[]
  /** Screens (`craft.route.name`) that keep only their own buttons, such as a profile with its own actions. */
  bare?: string[]
  /** Tabs to update (an account's picture and unread count); only what changed is sent. */
  tabItems?: NativeTabItemOptions[]
  tabAccessory?: NativeNavigationOptions['tabAccessory']
}

export interface NativeNavigation {
  /**
   * Declare the app's chrome for this screen, or `null` to drop it. Call it
   * again when what it shows changes (an avatar, a badge): the bar is sent
   * again only when its buttons did.
   */
  setChrome: (chrome: NativeNavigationChrome | null) => void
  /** Push another native screen of this bundle, by name. */
  push: (screen: string, params?: Record<string, unknown>) => string
  replace: (screen: string, params?: Record<string, unknown>) => string
  back: () => string
  /**
   * Open a path of the app (`/m/workout/42`). In a hybrid app the host shows
   * the native screen mapped to it, or pushes the web view at that path.
   * `{ presentation: 'cover' }` opens it over everything instead.
   */
  open: (path: string, options?: NativeOpenOptions) => string
  /** Optional host hook to prewarm a native screen/route before navigation. */
  preload?: (path: string) => Promise<boolean>
  /** Optional host hook to prewarm a native tab's screen context before selection. */
  preloadTab?: (id: string) => Promise<boolean>
  setOptions: (options: NativeNavigationOptions) => unknown
  /** A toolbar button was tapped; returns an unsubscribe function. */
  onButton: (callback: (event: { id: string }) => unknown) => () => void
  /**
   * The screen is on screen again (not its first showing): what was pushed
   * over it was popped, or its tab was chosen again. Reload what may have
   * changed meanwhile. Returns an unsubscribe function.
   */
  onAppear: (callback: () => unknown) => () => void
  /** Something was pushed over the screen, or another tab was chosen. */
  onDisappear: (callback: () => unknown) => () => void
  /** Whether the screen is on screen now. */
  isFocused: () => boolean
  /**
   * A removal `preventRemove` refused: Back, a cover's close, a tab tapped
   * again. The screen decides, and calls `proceed(id)` to let it happen.
   * Returns an unsubscribe function.
   */
  onRemoveBlocked: (callback: (removal: NativeRemoval) => unknown) => () => void
  /** Carry the latest refused removal through. A stale id does nothing. */
  proceed: (id: string) => string
}

export interface NativeRoute {
  name: string
  /** The params the screen was opened with; replaced when it is opened again with others. */
  params: Record<string, unknown>
  /**
   * The screen was opened again with new params (`/m/messages?person=8` while
   * it shows, or a tab's path with a query). `params` is already the new set.
   */
  onParams: (callback: (params: Record<string, unknown>, previous: Record<string, unknown>) => unknown) => () => void
}

/** A sound `craft.audio.play` started. */
export interface NativeSound {
  id: string
  pause: () => Promise<void>
  resume: () => Promise<void>
  /** Stops it, fading out over `fadeOut` milliseconds first. */
  stop: (options?: { fadeOut?: number }) => Promise<void>
  /** 0 to 1, over `fade` milliseconds when given. */
  setVolume: (volume: number, options?: { fade?: number }) => Promise<void>
  /** It played to its end (never, for a looping sound). */
  onEnd: (callback: () => unknown) => () => void
  /** It stopped because it could not be played. */
  onError: (callback: (message: string) => unknown) => () => void
}

export type NativePermissionStatus = 'granted' | 'denied' | 'undetermined'

export interface NativeLocation {
  latitude: number
  longitude: number
  altitude?: number
  accuracy?: number
  altitudeAccuracy?: number
  heading?: number
  speed?: number
  timestamp: number
}

/** Recorded pressure uses a new relative-altitude reference for each segment. */
export type NativeRecordingPressureEvent = {
  recordingId: string
  /** Unix milliseconds when the native journal received this event. */
  timestamp: number
} & (
  | { state: 'sample', segmentId: string, pressureHpa: number, referencePressureHpa: number, relativeAltitudeMeters: number, timestampMs: number }
  | { state: 'segment', segmentId: string, reason: 'startedOrRecovered' | 'sampleGap', timestampMs?: number }
  | { state: 'stopped', segmentId?: string, reason: 'paused' | 'stopped' | 'sensorOrStorageError' }
)

export interface NativeLocationRecordingState {
  /** Android recorder opt-in, separate from the foreground Barometer stream. */
  barometer?: boolean
  barometerError?: string
  /** Returned on stop, or by getRecordingState({ includeBarometerSamples: true }). */
  barometerEvents?: NativeRecordingPressureEvent[]
  id: string | null
  active: boolean
  paused: boolean
  startedAt: number | null
}

export interface NativeShareOptions {
  title?: string
  text?: string
  url?: string
  /** Local files, as paths or file URLs. */
  files?: string[]
  /** A picture by https, file or data URL. */
  image?: string
}

export interface NativeStorage {
  get: <T = unknown>(key: string) => Promise<T | null>
  set: (key: string, value: unknown) => Promise<unknown>
  remove: (key: string) => Promise<unknown>
  clear: () => Promise<unknown>
  keys: () => Promise<string[]>
  /** Atomically replace an existing matching value; never create a missing key. */
  compareAndSet: (key: string, expectedValue: unknown, nextValue: unknown) => Promise<boolean>
  /** Atomically create a missing key. Existing JSON null is still a value. */
  setIfAbsent: (key: string, value: unknown) => Promise<boolean>
  /** What `get` would resolve to, synchronously. Throws STORAGE_SYNC_UNSUPPORTED without a host implementation. */
  getSync: <T = unknown>(key: string) => T | null
  /** Synchronously persist through the host. Throws STORAGE_SYNC_UNSUPPORTED without a host implementation. */
  setSync: (key: string, value: unknown) => void
}

export interface NativeSecureStorage {
  get: (key: string) => Promise<string | null>
  set: (key: string, value: string) => Promise<unknown>
  /** Atomically insert a secure value. Returns false if the host preserves an existing value. */
  setIfAbsent: (key: string, value: string) => Promise<boolean>
  remove: (key: string) => Promise<unknown>
  delete: (key: string) => Promise<unknown>
  clear: () => Promise<unknown>
  getSync: (key: string) => string | null
}

/**
 * The signed-in account as Craft reports it (`craft.session`): the token in
 * secure storage under `key`, and SESSION_CHANGED once per change of it,
 * whoever wrote it (a screen, the page, a native sign-in).
 */
export interface NativeSessionBridge {
  key: string
  /** True when the host sends SESSION_CHANGED; an older host never does. */
  supportsEvents: boolean
  token: () => string | null
  onChange: (callback: (token: string | null, previous: string | null) => void) => () => void
}

export interface NativeSnapshots {
  /** An app snapshot changed; read the current value with get(). */
  onChange: (callback: (name: string) => void) => () => void
  get: <T = unknown>(name: string) => T | null
  set: (name: string, value: unknown) => Promise<unknown>
}

export interface NativeFile {
  path: string
  name: string
  type: string
  size: number
}

export type NativeRawMotionSensor = 'accelerometer' | 'gyroscope' | 'magnetometer' | 'rotationVector'
export type NativeRawMotionReading = {
  /** Monotonic milliseconds since boot, not Unix time. */
  timestampMs: number
  accuracy: number
} & (
  | { sensor: 'accelerometer', unit: 'm/s²', values: { x: number, y: number, z: number } }
  | { sensor: 'gyroscope', unit: 'rad/s', values: { x: number, y: number, z: number } }
  | { sensor: 'magnetometer', unit: 'µT', values: { x: number, y: number, z: number } }
  | { sensor: 'rotationVector', unit: 'quaternion', values: { w: number, x: number, y: number, z: number } }
)

export interface NativeRawMotionSensors {
  getAvailability: () => Promise<Record<NativeRawMotionSensor, boolean>>
  /** Foreground Android streams; intervalMs is an integer from 5 to 60000. */
  start: (options: { sensor: NativeRawMotionSensor, intervalMs?: number }) => Promise<boolean>
  stop: (sensor: NativeRawMotionSensor) => Promise<boolean>
  stopAll: () => Promise<boolean>
  onUpdate: (callback: (reading: NativeRawMotionReading) => void) => () => void
}

export type NativeBarometerEvent =
  | { state: 'sample', pressureHpa: number, relativeAltitudeMeters: number, timestampMs: number, referencePressureHpa?: number }
  | { state: 'stopped', reason: 'background' | 'requested' | 'disposed' | 'sensorError' | 'permissionDenied' }

export interface NativeBarometer {
  getAvailability: () => Promise<{ relativeAltitude: boolean, absoluteAltitude: boolean, background: boolean, permissionDenied?: boolean }>
  /** Each start establishes a new reference. Background recording is currently unsupported. */
  start: (options?: { intervalMs?: number, background?: boolean }) => Promise<boolean>
  stop: () => Promise<boolean>
  onUpdate: (callback: (event: NativeBarometerEvent) => void) => () => void
}

export type NativePedometerEvent =
  | { state: 'sample', kind: 'interval', startDate: number, endDate: number, steps: number, distanceMeters?: number, cadenceStepsPerSecond?: number, paceSecondsPerMeter?: number, averageActivePaceSecondsPerMeter?: number, floorsAscended?: number, floorsDescended?: number }
  | { state: 'sample', kind: 'counter', stepsSinceBoot: number, timestampMs: number }
  | { state: 'sample', kind: 'step', count: 1, timestampMs: number }
  | { state: 'stopped', reason: 'requested' | 'background' | 'disposed' | 'sensorError' | 'permissionDenied' }

/** A live workout's lifecycle, metrics and errors (`craftHealthWorkout`, iOS 26). */
export interface NativeHealthWorkoutEvent {
  id: string
  event: 'state' | 'metrics' | 'error'
  state?: 'notStarted' | 'prepared' | 'running' | 'paused' | 'stopped' | 'ended' | 'unknown'
  /** Unix milliseconds. */
  date?: number
  heartRateBpm?: number
  /** Kilocalories burned so far, from the workout builder. */
  activeEnergyCalories?: number
  distanceMeters?: number
  message?: string
}

/** A finished workout to save to Apple Health. Fields a host does not know yet are ignored there. */
export interface NativeHealthWorkout {
  activityId: string
  type: string
  /** Unix milliseconds. */
  startDate: number
  /** Unix milliseconds: the start plus the active (unpaused) time. */
  endDate: number
  distanceMeters?: number
  activeEnergyCalories?: number
  steps?: number
  indoor?: boolean
  /** Unix milliseconds. Route points after it are left out; `endDate` is unchanged. */
  routeEndDate?: number
  locations?: Array<{ latitude: number, longitude: number, altitude?: number, accuracy?: number, timestamp: number }>
  [field: string]: unknown
}

/** The precise-location grant (`location.getAuthorization`). */
export interface NativeLocationAuthorization {
  authorizationStatus: 'notDetermined' | 'restricted' | 'denied' | 'authorizedAlways' | 'authorizedWhenInUse' | (string & {})
  accuracyAuthorization: 'fullAccuracy' | 'reducedAccuracy' | (string & {})
}

export interface NativePedometer {
  getAvailability: () => Promise<Record<string, boolean>>
  getPermissionStatus: () => Promise<'granted' | 'denied' | 'restricted' | 'notDetermined' | 'unavailable'>
  requestPermission: () => Promise<'granted' | 'denied' | 'restricted' | 'notDetermined' | 'unavailable'>
  /** Foreground only. iOS uses startDate (Unix milliseconds); Android selects a raw step sensor. */
  start: (options?: { startDate?: number, sensor?: 'counter' | 'detector', background?: false }) => Promise<boolean>
  stop: () => Promise<boolean>
  /** iOS only, within the last seven days. Android rejects with UNSUPPORTED. */
  query: (options: { startDate: number, endDate?: number }) => Promise<Extract<NativePedometerEvent, { kind: 'interval' }>>
  onUpdate: (callback: (event: NativePedometerEvent) => void) => () => void
}

export interface NativeHealthBackgroundBatch {
  id: string
  type: string
  samples: Array<{ id: string, startDate: number, endDate: number, value?: number, unit?: string, category?: number, workoutActivity?: number, durationSeconds?: number }>
  deleted: string[]
}

export interface NativeHealthBackground {
  status: () => Promise<{ types: string[], frequency: string, pendingBatches: number, errors: Record<string, string> }>
  /** Durable, at-least-once delivery. Acknowledge only after saving or uploading successfully. */
  pending: () => Promise<NativeHealthBackgroundBatch[]>
  acknowledge: (ids: string[]) => Promise<boolean>
  refresh: () => Promise<boolean>
  /** A hint to drain pending batches; also drain on launch. */
  onChange: (callback: (detail: { type: string }) => void) => () => void
}

export interface NativePedometerPassive {
  /** Wear OS Health Services only. Ordinary phones may reject UNAVAILABLE. */
  availability: () => Promise<{ supported: boolean, enabled: boolean, permissionGranted: boolean }>
  start: () => Promise<boolean>
  stop: () => Promise<boolean>
  /** Retained provider daily totals, not counter-since-boot readings or pre-install backfill. */
  history: () => Promise<Array<{ kind: 'daily', source: 'healthServices', day: string, timeZone: string, startDate: number, endDate: number, steps: number }>>
}

/** Challenge and user id are base64url strings, not browser ArrayBuffers. */
export interface NativePasskeyCreationOptions {
  challenge: string
  user: { id: string, name: string }
  rpId?: string
}

export interface NativePasskeyRequestOptions {
  challenge: string
  allowCredentials?: ReadonlyArray<{ id: string }>
  rpId?: string
}

export interface NativePasskeyRegistration {
  id: string
  rawId: string
  type: 'public-key'
  response: { clientDataJSON: string, attestationObject: string }
}

export interface NativePasskeyAssertion {
  id: string
  rawId: string
  type: 'public-key'
  response: { clientDataJSON: string, authenticatorData: string, signature: string, userHandle?: string }
}

export type NativePasskeyCredential = NativePasskeyRegistration | NativePasskeyAssertion

export interface NativeQRScanResult {
  value?: string
  format?: string | number
  cancelled?: boolean
}

/** Field recognized on device by `craft.cardScanner`. */
export type CraftCardScannerField = 'number' | 'expiry' | 'cvc'

/** Support descriptor returned by `craft.cardScanner.isSupported()`. */
export interface CraftCardScannerSupport {
  supported: boolean
  fields: CraftCardScannerField[]
  supportsBackSideCvc: boolean
  reason?: string
}

/** Options accepted by `craft.cardScanner.scan(options)`. */
export interface CraftCardScanOptions {
  captureCvc?: boolean
  allowManualFallback?: boolean
  title?: string
  backSidePrompt?: string
  signal?: AbortSignal
}

/** Normalized payment-card scan result returned by `craft.cardScanner.scan()`. */
export interface CraftCardScanResult {
  cancelled: boolean
  number?: string
  expiryMonth?: number
  expiryYear?: number
  cvc?: string
  capturedFields: CraftCardScannerField[]
  partial: boolean
  manualFallback?: boolean
}

/** Native camera payment-card scanner bridge (`craft.cardScanner`). */
export interface CraftCardScanner {
  isSupported: () => Promise<CraftCardScannerSupport>
  scan: (options?: CraftCardScanOptions) => Promise<CraftCardScanResult>
}

export interface NativePressEvent {
  x?: number
  y?: number
  locationX?: number
  locationY?: number
  width?: number
  height?: number
  normalizedX?: number
  normalizedY?: number
}

export interface NativeCraft {
  pedometerPassive?: NativePedometerPassive
  healthBackground?: NativeHealthBackground
  pedometer?: NativePedometer
  /** Raw Android sensors; not iOS fused device motion. */
  rawMotionSensors?: NativeRawMotionSensors
  /** Foreground pressure and session-relative altitude. */
  barometer?: NativeBarometer
  /** ActivityKit Lock Screen and Dynamic Island presentations (iOS). */
  liveActivity?: NativeLiveActivities
  /** AppKit window and menu operations (`capabilities.desktop`). */
  desktop?: NativeDesktop
  /** In-app updates of a directly distributed Mac app (Craft's AppKit host). */
  updater?: NativeUpdater
  /** Web pages shown by `<WebView tab>` (`capabilities.web`: Craft's AppKit host built with `webkit: true`). */
  web?: NativeWeb
  /** Apple TV / TV host APIs (`capabilities.tv`: Craft's tvOS UIKit/TVUIKit host). */
  tv?: NativeTVService
  /** LAN mDNS service discovery & advertising (`capabilities.bonjour`). */
  bonjour?: NativeBonjourService
  /** Display & fullscreen wallboard controls (`capabilities.window`). */
  window?: NativeWindowService
  /** Display sleep prevention (`capabilities.power`). */
  power?: NativePowerService
  platform: 'ios' | 'android' | 'macos' | 'tvos' | 'web' | (string & {})
  isTV?: boolean
  isDesktop?: boolean
  isMobile?: boolean
  capabilityProtocolVersion: number
  route: NativeRoute
  capabilities: Record<string, boolean> & { cardScanner?: boolean }
  crypto?: { randomUUID: () => Promise<string> }
  navigation: NativeNavigation
  storage: NativeStorage
  secureStorage: NativeSecureStorage
  session?: NativeSessionBridge
  snapshots: NativeSnapshots
  appearance: { colorScheme: () => 'light' | 'dark', onChange: (callback: (scheme: 'light' | 'dark') => void) => () => void }
  /** Assistive technology announcements (VoiceOver / TalkBack), when exposed by the host. */
  accessibility?: {
    announce?: (message: string) => void | Promise<void>
  }
  /** Feedback only: every call resolves, on every host (none of them rejects). */
  haptics: {
    impact: (style?: 'light' | 'medium' | 'heavy' | 'soft' | 'rigid' | (string & {})) => Promise<void>
    /** The host's notification haptic; an impact on a host without one. */
    notification: (type?: 'success' | 'warning' | 'error') => Promise<void>
    /** The host's selection haptic; a soft impact on a host without one. */
    selection: () => Promise<void>
    /** Warm the engine so the next haptic plays at once: `impact`, `notification`, `selection`, a weight, or all. */
    prepare: (kind?: string) => Promise<void>
  }
  /** An impact (`haptics.impact`). Resolves whatever the host says. */
  haptic: (style?: string) => Promise<void>
  clipboard: { write: (text: string) => Promise<unknown>, read: () => Promise<string> }
  device: { getInfo: () => Promise<Record<string, unknown>> }
  /**
   * Frames for a RenderSurface (`capabilities.renderSurface`, craft-native/craft#578).
   * The host's own function, installed before the screen bundle runs: the
   * runtime never defines it. `present` copies `width * height` 0xAARRGGBB
   * words where the script runs and answers false while the surface is not
   * ready or is lost; it throws a TypeError for a wrong array or size, and an
   * Error with `code` NOT_FOUND (no live surface of that name) or UNAVAILABLE.
   */
  renderSurface?: {
    present: (surface: string, pixels: Uint32Array, width: number, height: number) => boolean
  }
  biometrics: {
    isAvailable: () => Promise<boolean>
    getBiometricType: () => Promise<string | null>
    authenticate: (reason?: string) => Promise<unknown>
    /** Keep `value` where only Face ID or Touch ID releases it. No prompt. */
    storeCredential: (key: string, value: string) => Promise<unknown>
    /** Ask for it: the system prompt with `reason`. `null` when none is kept or it was invalidated. */
    getCredential: (key: string, reason?: string) => Promise<string | null>
    /** Whether one is kept under `key`, without a prompt. */
    hasCredential: (key: string) => Promise<boolean>
    /** Forget it, without a prompt (signing out). */
    deleteCredential: (key: string) => Promise<unknown>
  }
  db: {
    execute: (sql: string, params?: unknown[]) => Promise<unknown>
    query: <T = unknown>(sql: string, params?: unknown[]) => Promise<T[]>
    beginTransaction: () => Promise<unknown>
    commit: () => Promise<unknown>
    rollback: () => Promise<unknown>
  }
  /** The in-app browser, or with `mode: 'auth'` the system's web sign-in sheet (`capabilities.browser`). */
  browser?: {
    open: (url: string, options?: { mode?: 'safari' | 'auth', callbackScheme?: string }) => Promise<{ cancelled: boolean, url?: string, error?: string }>
  }
  /** Sign in with Apple (`capabilities.appleSignIn`). */
  signInWithApple?: (options?: { nonce?: string }) => Promise<{ userId: string, email?: string, name?: string, identityToken?: string, authorizationCode?: string }>
  /** Native QR/barcode scanner sheet (`capabilities.qrScanner`). */
  qrScanner?: {
    scan: (options?: Record<string, unknown>) => Promise<NativeQRScanResult>
  }
  /** Native payment-card camera scanner (`capabilities.cardScanner`). */
  cardScanner?: CraftCardScanner
  /** Native file descriptors for pickers, downloads and the share sheet (`capabilities.files`). */
  files?: {
    pickImage: (options?: { source?: 'camera' | 'library', maxPixels?: number, quality?: number }) => Promise<NativeFile | null>
    pickVideo: (options?: { source?: 'files' | 'library', maxBytes?: number }) => Promise<NativeFile | null>
    /**
     * Any document from the system file picker, copied into the app.
     * `contentTypes` are MIME types, UTIs or extensions (`'application/pdf'`,
     * `'com.adobe.pdf'`, `'gpx'`), any file when left out; `maxSelections` is
     * 1 to 20 (default 1) and `maxBytes` caps each file. The picked files, or
     * null when the person closed the picker.
     */
    pickFile: (options?: { contentTypes?: string | string[], maxSelections?: number, maxBytes?: number }) => Promise<NativeFile[] | null>
    download: (url: string, options?: { headers?: Record<string, string>, name?: string }) => Promise<NativeFile>
    write: (name: string, data: string, options?: { encoding?: 'base64' | 'utf8', type?: string }) => Promise<NativeFile>
    remove: (file: string | NativeFile) => Promise<boolean>
    /**
     * A picked clip made ready to send (`capabilities.videoExport`): an upright
     * SDR H.264 and AAC MP4 inside `maxBox` (default 1280 by 720, never
     * upscaled), at most `fps` (default 30), moov first, and a JPEG poster.
     * Cancelled by `signal`, keeping no files; rejects `VIDEO_EXPORT_UNSUPPORTED`
     * on a host without it, then send the original.
     */
    exportVideo: (file: string | NativeFile, options?: {
      maxBox?: [number, number]
      fps?: number
      bitrateKbps?: number
      poster?: false | { at?: number }
      signal?: AbortSignal
      onProgress?: (fraction: number) => void
    }) => Promise<{ video: NativeFile, poster: NativeFile | null, width: number, height: number, duration: number, frameRate?: number, bytes: number }>
  }
  /** The system's alert, confirmation and action sheet (`capabilities.dialogs`). */
  dialog?: {
    alert: (options?: { title?: string, message?: string, okLabel?: string }) => Promise<void>
    confirm: (options?: { title?: string, message?: string, confirmLabel?: string, cancelLabel?: string, destructive?: boolean }) => Promise<boolean>
    actionSheet: (options?: { title?: string, message?: string, actions?: Array<{ id?: string, title: string, style?: 'default' | 'destructive' | 'cancel' }> }) => Promise<string | null>
  }
  /**
   * Animated changes (`capabilities.animation`): `next()` makes the screen's
   * next change (state changed right after it) animate instead of cutting.
   * Views that stay move and resize, new ones fade in, removed ones fade
   * out, and two with the same `transitionID` move as one. Reduce Motion
   * gives a crossfade.
   */
  animation?: {
    next: (options?: { duration?: number, curve?: 'spring' | 'easeInOut' | 'linear', bounce?: number }) => void
    /**
     * `capabilities.animationTimeline` (macOS): the system plays keyframes for
     * many views on one clock, smooth even while the screen's code is busy.
     * Resolves `true` when it has ended, `false` at once when no view has a
     * track's target. The last values hold until the views go.
     */
    play?: (timeline: NativeAnimationTimeline) => Promise<boolean>
  }
  /** A private bounded microphone recording, owned by the requesting screen. */
  audioRecording?: {
    start: (owner: string, options?: { maxSeconds?: number }) => Promise<boolean>
    stop: (owner: string) => Promise<NativeFile & { durationSeconds: number }>
    cancel: (owner: string) => Promise<boolean>
  }
  /** Speech (`capabilities.speech`): true once the words were said, false when cut off. */
  speech?: {
    speak: (text: string, options?: { language?: string, rate?: number, interrupt?: boolean, pitch?: number, preDelay?: number }) => Promise<boolean>
    stop: () => Promise<void>
  }
  /**
   * Background sound under the screen (`capabilities.audio`), stopped when
   * the screen closes. Muted by the silent switch unless
   * `respectSilentSwitch: false`; mixes with the person's music.
   */
  audio?: {
    play: (url: string, options?: { loop?: boolean, volume?: number, fadeIn?: number, respectSilentSwitch?: boolean }) => Promise<NativeSound>
    stopAll: (options?: { fadeOut?: number }) => Promise<void>
  }
  /** Push notifications (`capabilities.pushNotifications`). */
  push?: {
    getPermissionStatus: () => Promise<NativePermissionStatus>
    /** Asks, when iOS has not been answered yet. */
    requestPermission: () => Promise<NativePermissionStatus>
    /** The device token, asking for permission first if it never was. */
    register: () => Promise<string>
    /** A new token (after a reinstall or a restore). */
    onToken: (callback: (token: string) => unknown) => () => void
    /** This app's page in Settings, where a refused permission is turned back on. */
    openSettings: () => Promise<boolean>
  }
  /** The page's names for push, which `@stacksjs/mobile` reads. */
  registerPush?: () => Promise<string>
  /**
   * Host permission methods are preserved, including their receiver. STX fills
   * missing methods even without push, but only knows notification permissions
   * when push is enabled. Other fallback calls reject with PERMISSION_UNSUPPORTED
   * rather than guessing 'undetermined'. Native errors propagate unchanged.
   */
  permissions?: {
    check: (permission: string) => Promise<NativePermissionStatus>
    request: (permission: string) => Promise<NativePermissionStatus>
    openSettings: () => Promise<void>
  }
  /** Another app or the system (`capabilities.linking`): `webcal:`, `mailto:`, `tel:`, the App Store. */
  linking?: {
    openURL: (url: string) => Promise<boolean>
    /** Only for the schemes the app lists in LSApplicationQueriesSchemes, and http(s). */
    canOpenURL: (url: string) => Promise<boolean>
  }
  openURL?: (url: string) => Promise<boolean>
  /**
   * The system share sheet (`capabilities.share`): true once shared, false
   * when dismissed. `image` is a picture's URL, shared as the picture.
   */
  share?: ((options: NativeShareOptions) => Promise<boolean>) & { share: (options: NativeShareOptions) => Promise<boolean> }
  /**
   * GPS (`capabilities.geolocation`): the page's own recorder, which keeps
   * recording in the background and survives a relaunch. Fixes are
   * `{ latitude, longitude, altitude, accuracy, altitudeAccuracy, heading, speed, timestamp }`.
   */
  location?: {
    getCurrentPosition: (options?: { enableHighAccuracy?: boolean, timeout?: number, maximumAge?: number }) => Promise<NativeLocation>
    watchPosition: (callback: (location: NativeLocation) => unknown, options?: Record<string, unknown>) => number
    clearWatch: (id?: number) => void
    /**
     * Rejects with `PERMISSION_DENIED`, or with `REDUCED_ACCURACY` when only
     * approximate location is granted, unless `allowReducedAccuracy`.
     */
    startRecording: (options?: Record<string, unknown> & { recordingId?: string, barometer?: boolean, allowReducedAccuracy?: boolean }) => Promise<NativeLocationRecordingState>
    pauseRecording: (options?: { expectedId: string }) => Promise<NativeLocationRecordingState>
    resumeRecording: (options?: { expectedId: string }) => Promise<NativeLocationRecordingState>
    stopRecording: (options?: { expectedId: string }) => Promise<NativeLocationRecordingState & { locations: NativeLocation[] }>
    acknowledgeRecording: (options: { expectedId: string }) => Promise<boolean>
    getRecordingState: (options?: { expectedId?: string, includeBarometerSamples?: boolean }) => Promise<NativeLocationRecordingState & { sampleCount: number }>
    readRecording: (options?: { expectedId: string }) => Promise<NativeLocation[]>
    /**
     * Change how hard the running recording works the GPS: `'saver'` between
     * the moments that need precision, `'default'` for them, `'auto'` to save
     * power only while the device does. A recording can also start in one with
     * `startRecording({ powerMode })`. Needs `capabilities.locationRecordingPowerMode`;
     * rejects with `RECORDING_POWER_MODE_UNSUPPORTED` on an older host and
     * `RECORDING_CONFLICT` when `expectedId` is not the running recording.
     */
    setRecordingPowerMode: (options: { expectedId: string, powerMode: 'default' | 'saver' | 'auto' }) => Promise<NativeLocationRecordingState & { powerMode?: 'default' | 'saver' | 'auto', effectivePowerMode?: 'default' | 'saver' }>
    /** Whether location is granted, and whether precisely. A host without it rejects with `UNKNOWN_ACTION`. */
    getAuthorization: () => Promise<NativeLocationAuthorization>
    /**
     * Ask once for precise location while approximate is granted. `purposeKey`
     * names an entry of the app's `NSLocationTemporaryUsageDescriptionDictionary`.
     * Waits on the system sheet. A host without it rejects with `UNKNOWN_ACTION`.
     */
    requestTemporaryFullAccuracyAuthorization: (purposeKey: string) => Promise<NativeLocationAuthorization>
    /** Each `craftLocationError` the host sends (`{ message, code? }`). Returns the unsubscribe. */
    onError: (callback: (error: { message: string, code?: string }) => unknown) => () => void
  }
  /** Keeps the screen from locking (`capabilities.keepAwake`), the page's name. */
  setKeepAwake?: (enabled: boolean) => Promise<boolean>
  /** The backlight, 0 to 1, system-wide (`capabilities.brightness`), the page's names. */
  getBrightness?: () => Promise<number>
  setBrightness?: (level: number) => Promise<number>
  /** The status bar's text colour (`capabilities.statusBar`). */
  statusBar?: { setStyle: (style: 'light' | 'dark' | 'default') => Promise<boolean> }
  /** Apple Health, when the app reads it (`capabilities.health`). */
  health?: {
    requestAuthorization: (types: string[], options?: { write?: boolean }) => Promise<boolean>
    getData: (type: string, options?: { startDate?: number, endDate?: number }) => Promise<unknown>
    saveWorkout: (workout: NativeHealthWorkout) => Promise<{ id?: string }>
    /**
     * One quantity sample, in the type's unit (`steps`, `activeEnergy` in
     * kcal, `distance` in meters...). An omitted range is an instant, now.
     * Resolves HealthKit's UUID for the sample.
     */
    saveData: (type: string, value: number, options?: { startDate?: number, endDate?: number }) => Promise<{ id: string }>
    getWorkouts: (options?: { startDate?: number, endDate?: number, limit?: number }) => Promise<Array<Record<string, unknown>>>
    getDailyStatistics: (type: string, options?: { startDate?: number, endDate?: number }) => Promise<Array<{ date: string, value: number }>>
    getHeartRateSamples: (options?: { startDate?: number, endDate?: number, limit?: number }) => Promise<Array<Record<string, unknown>>>
    /** Glucose (mg/dL), insulin (IU, basal or bolus) or carbs (g), one sample at a time, oldest first. */
    getSamples: (type: 'bloodGlucose' | 'insulinDelivery' | 'dietaryCarbohydrates', options?: { startDate?: number, endDate?: number, limit?: number }) => Promise<Array<Record<string, unknown>>>
    getSleepIntervals: (options?: { startDate?: number, endDate?: number }) => Promise<Array<Record<string, unknown>>>
    /** Mindful minutes: `id` is kept as the sample's external UUID, and saving it again keeps the first sample. */
    saveMindfulSession: (session: { id: string, startDate: number, endDate: number }) => Promise<{ id: string, externalId: string, existing: boolean }>
    getMindfulSessions: (options?: { startDate?: number, endDate?: number, limit?: number }) => Promise<Array<Record<string, unknown>>>
    /** Heart rate as Apple Health receives it, from `since` (epoch ms), as `craftHealthHeartRate` events (`{ samples }`); one stream at a time. */
    startHeartRateUpdates: (options?: { since?: number }) => Promise<boolean>
    stopHeartRateUpdates: () => Promise<boolean>
    /**
     * Why the heart-rate stream stopped, each time it does (Craft 0.0.531):
     * `DATABASE_INACCESSIBLE` (the device locked; it runs again once
     * unlocked), `AUTHORIZATION_DENIED`, `HEALTH_UNAVAILABLE` or `HEALTH_ERROR`.
     * Returns the unsubscribe. An older host never calls back.
     */
    onHeartRateError: (callback: (error: { code: 'DATABASE_INACCESSIBLE' | 'AUTHORIZATION_DENIED' | 'HEALTH_UNAVAILABLE' | 'HEALTH_ERROR', message: string }) => unknown) => () => void
    /** Start an OS-owned live workout session. Lifecycle and metrics arrive as `craftHealthWorkout` events. */
    startWorkout: (options: { type: string, location?: 'indoor' | 'outdoor' | 'unknown' }) => Promise<{ id: string, type: string, startDate: number }>
    pauseWorkout: () => Promise<boolean>
    resumeWorkout: () => Promise<boolean>
    /** `activeEnergyCalories` and `steps` come from hosts that report them. */
    endWorkout: () => Promise<{ id: string, workoutId: string, endDate: number, durationSeconds: number, activeEnergyCalories?: number, steps?: number }>
    /** Subscribe to live workout state, metrics, and error events from the native host. */
    onWorkout: (callback: (event: NativeHealthWorkoutEvent) => unknown) => () => void
    /**
     * Whether the store can be used (`capabilities.healthAvailability`,
     * Health Connect): `updateRequired` and `unavailable` want
     * `openSettings`, which opens the store (or its install page).
     */
    availability?: () => Promise<'available' | 'updateRequired' | 'unavailable'>
    /** The types whose reads are granted now (Health Connect says; HealthKit never does). */
    grantedTypes?: () => Promise<string[]>
    /** The store's own screen for this app's permissions, or its install page. */
    openSettings?: () => Promise<boolean>
  }
  /** Host-owned passkeys, when advertised. Creation/sign-in wait for the user; credentials stay base64url encoded. */
  passkeys?: {
    isAvailable: () => Promise<boolean>
    create: (options: NativePasskeyCreationOptions) => Promise<NativePasskeyRegistration>
    get: (options: NativePasskeyRequestOptions) => Promise<NativePasskeyAssertion>
  }
  /** Apple Wallet or Google Wallet pass presentation, when the host advertises `wallet`. */
  wallet?: {
    isAvailable: () => Promise<boolean>
    add: (source: { data?: string, url?: string }) => Promise<boolean>
    has: (serialNumber: string) => Promise<boolean>
  }
  /**
   * Structured workouts on the paired Apple Watch (`capabilities.scheduledWorkouts`,
   * WorkoutKit, iOS 17+). A plan is `{ id, date: 'YYYY-MM-DD', hour?, minute?, workout }`.
   */
  scheduledWorkouts?: {
    isSupported: () => Promise<boolean>
    authorization: () => Promise<'authorized' | 'denied' | 'notDetermined' | 'restricted' | 'unsupported'>
    requestAuthorization: () => Promise<'authorized' | 'denied' | 'notDetermined' | 'restricted' | 'unsupported'>
    list: () => Promise<Array<{ id: string, date: string, hour?: number, minute?: number, complete: boolean }>>
    schedule: (plan: Record<string, unknown>) => Promise<{ id: string, droppedAlerts?: string[] }>
    remove: (id: string) => Promise<boolean>
    removeAll: () => Promise<number>
  }
  notifications: {
    show: (notification: unknown) => Promise<unknown>
    schedule: (notification: unknown) => Promise<unknown>
    cancel: (id: string) => Promise<unknown>
    cancelAll: () => Promise<unknown>
    pending: () => Promise<unknown[]>
  }
  /** Permission-free app-icon badge controls (`capabilities.badge`). */
  badge?: {
    set: (count: number) => Promise<unknown>
    clear: () => Promise<unknown>
  }
  lifecycle: {
    getState: () => 'active' | 'inactive' | 'background'
    onStateChange: (callback: (state: string) => unknown) => () => void
    onChange: (callback: (state: string) => unknown) => () => void
  }
  deepLinks: { getInitialURL: () => Promise<string | null>, onLink: (callback: (link: unknown) => unknown) => () => void }
  /** The app: its site (`''` when it has none), version and build. */
  app: { url: string, version: string, build: string }
  /**
   * Background time handed back to iOS (`capabilities.background`), for the
   * app script's `craftBackgroundRefresh` and `craftSilentPush`: with the
   * event's `id`, or none for everything pending.
   */
  background?: { complete: (ok?: boolean, id?: string) => Promise<boolean> }
}

/** Where an in-app update stands. */
export type NativeUpdateState = 'unavailable' | 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'installing' | 'installed' | 'error'

/** What `craft.updater` reports: in every answer and in every change. */
export interface NativeUpdateStatus {
  currentVersion: string
  state: NativeUpdateState
  /** False when the app cannot replace itself: no `updates` config, an App Store receipt, sandboxed, a read-only volume, translocated. */
  selfUpdating: boolean
  /** Why `selfUpdating` is false, as a sentence for the UI. */
  reason?: string
  /** The update's version, from `available` on. */
  version?: string
  notes?: string
  publishedAt?: string
  /** 0 to 1 while downloading. */
  progress?: number
  error?: string
  /** ISO time of the last completed check. */
  lastCheckedAt?: string
}

/**
 * In-app updates (`craft.updater`), answered by the host's `Updater` module.
 *
 * Present on Craft's AppKit host. A host that has the surface but cannot
 * update (no `updates` in its config, a Mac App Store build, a host older than
 * the module) answers every call with `state: 'unavailable'` and
 * `selfUpdating: false`, so a screen draws from the status and never from
 * whether a call threw.
 */
export interface NativeUpdater {
  /** Where things stand now. */
  status: () => Promise<NativeUpdateStatus>
  /** Ask the feed. Never rejects: a failure is `state: 'error'`. */
  check: () => Promise<NativeUpdateStatus>
  /** Download, verify and swap the bundle. Resolves at `installed` or `error`. */
  install: () => Promise<NativeUpdateStatus>
  /** Quit and start the installed version. */
  relaunch: () => Promise<void>
  /** Every change of state or progress, in every window. Returns the unsubscribe. */
  onChange: (callback: (status: NativeUpdateStatus) => void) => () => void
}

/** A menu entry: the `setMenus` item shape. Its choice arrives through `craft.desktop.onCommand` as its `id`. */
export interface NativeMenuItem {
  id?: string
  label?: string
  /** `cmd+shift+k`: shown beside the label. */
  shortcut?: string
  separator?: boolean
  disabled?: boolean
  checked?: boolean
  /** An SF Symbol. */
  icon?: string
}

/** A menu-bar item (`craft.desktop.statusItem.create`). */
export interface NativeStatusItemOptions {
  id: string
  title?: string
  /** An SF Symbol, drawn as a template image so it follows light, dark and tinted menu bars. */
  icon?: string
  /** `false` keeps the symbol's own colours. Default true. */
  template?: boolean
  /** Render the status bar title with monospaced digits so ticking timers never shift horizontally. */
  monospacedDigits?: boolean
  tooltip?: string
  accessibilityLabel?: string
  visible?: boolean
  /** Opens on a click, or on a right click when the item also has a popover. */
  menu?: NativeMenuItem[]
  /** A native screen shown under the item on a click. It closes on Escape and on a click outside it unless pinned. */
  popover?: { route: string, width?: number, height?: number, params?: Record<string, unknown>, pinned?: boolean }
}

/** What the host reports about a status item. */
export interface NativeStatusItemState {
  id: string
  title: string
  tooltip: string
  icon: string | null
  template: boolean
  visible: boolean
  /** How many menu entries it has. */
  menu: number
  /** Its popover's route, if it has one. */
  popover: string | null
  shown: boolean
  pinned: boolean
}

/** Menu-bar items (`capabilities.statusItem`). Each listener returns its unsubscribe. */
export interface NativeStatusItems {
  /** Adds the item, or replaces the one with the same id. */
  create: (options: NativeStatusItemOptions) => Promise<NativeStatusItemState>
  /** Changes only the options given. */
  update: (options: Partial<NativeStatusItemOptions> & { id: string }) => Promise<NativeStatusItemState>
  remove: (id: string) => Promise<boolean>
  /** Opens the item's popover. */
  show: (id: string) => Promise<boolean>
  hide: (id: string) => Promise<boolean>
  /** A pinned popover stays open through Escape and outside clicks. */
  setPinned: (id: string, pinned: boolean) => Promise<boolean>
  list: () => Promise<NativeStatusItemState[]>
  onClick: (callback: (event: { id: string }) => void) => () => void
  onRightClick: (callback: (event: { id: string }) => void) => () => void
  onPopoverShow: (callback: (event: { id: string }) => void) => () => void
  onPopoverHide: (callback: (event: { id: string }) => void) => () => void
}

/** A registered global shortcut, or one from the desktop config that could not be registered. */
export interface NativeGlobalShortcut {
  id: string
  accelerator: string
  registered: boolean
  /** Why a declared shortcut is not registered. */
  error?: string
}

/**
 * System-wide shortcuts (`capabilities.globalShortcuts`), in the menu
 * `shortcut` syntax (`cmd+shift+k`) or the web-view runtime's
 * (`CommandOrControl+Shift+K`). `register` rejects with `code`
 * `SHORTCUT_TAKEN` (another app, macOS or another id holds it) or
 * `INVALID_ACCELERATOR`, and a readable message.
 */
export interface NativeGlobalShortcuts {
  register: {
    (id: string, accelerator: string): Promise<{ id: string, accelerator: string }>
    (options: { id: string, accelerator: string }): Promise<{ id: string, accelerator: string }>
  }
  unregister: (id: string) => Promise<boolean>
  unregisterAll: () => Promise<boolean>
  isRegistered: (id: string) => Promise<boolean>
  list: () => Promise<NativeGlobalShortcut[]>
}

export interface NativeLaunchAtLoginState {
  enabled: boolean
  status: 'enabled' | 'notRegistered' | 'requiresApproval' | 'notFound' | 'unsupported' | 'unknown'
  supported: boolean
  error?: string
}

export interface NativeModifierKeys {
  command: boolean
  shift: boolean
  option: boolean
  control: boolean
}

export interface NativeDesktopWindowOptions {
  name: string
  route: string
  title?: string
  titlebarStyle?: 'standard' | 'transparent'
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
  floating?: boolean
  resizable?: boolean
  params?: Record<string, unknown>
}

export interface NativeDesktop {
  /** `floating` keeps the window above others (a small window for a link from another app). */
  openWindow: (options: NativeDesktopWindowOptions) => Promise<{ name: string }>
  /**
   * Prewarm a secondary desktop window off-screen (e.g. during launch splash) so `openWindow()` is instant.
   * The host keeps it ready after each close. Present only on a host that lists `preloadWindow`.
   */
  preloadWindow?: (options: NativeDesktopWindowOptions) => Promise<{ name: string }>
  /** Prewarm a native route bundle in the shared JS runtime before a window or tab opens it. */
  preloadScreen?: (route: string) => Promise<boolean>
  closeWindow: () => Promise<void>
  /** Quit the native application cleanly (still giving `onQuit` handlers their chance to save). */
  quit: () => Promise<boolean>
  /** The app-wide preference. craft.appearance reports the effective scheme. */
  appearance: {
    get: () => Promise<'system' | 'light' | 'dark'>
    set: (value: 'system' | 'light' | 'dark') => Promise<'system' | 'light' | 'dark'>
  }
  /** Native macOS Launch at Login via `SMAppService.mainApp` (macOS 13+). */
  launchAtLogin: {
    get: () => Promise<NativeLaunchAtLoginState>
    set: (enabled: boolean) => Promise<NativeLaunchAtLoginState>
  }
  focus: (identifier: string) => Promise<void>
  setMenus: (menus: Array<{ label: string, items: NativeMenuItem[] }>) => Promise<boolean>
  contextMenu: (items: Array<{ id?: string, title?: string, icon?: string, checked?: boolean, separator?: boolean, disabled?: boolean }>) => Promise<string | null>
  pickFiles: () => Promise<Array<{ path: string, name: string, type: string }>>
  uploadFiles: <T = unknown>(files: Array<{ path: string, name: string, type: string }>, url: string) => Promise<T>
  preview: (options: { url: string, title?: string, type?: 'image' | 'video' | 'audio' }) => Promise<boolean>
  exportFile: (options: { url: string, name?: string }) => Promise<boolean>
  qrCode: (text: string) => Promise<string>
  setBadge: (count: number) => Promise<boolean>
  onCommand: (callback: (id: string) => void) => () => void
  /** Modifier keys (`⌘`, `⇧`, `⌥`, `⌃`) pressed or released while the app is active. Returns the unsubscribe. */
  onModifiers: (callback: (modifiers: NativeModifierKeys) => void) => () => void
  /**
   * Run `callback` when the app is about to quit, and wait for the promise it
   * returns (a final save). The host waits a few seconds at most; returns the
   * unsubscribe.
   */
  onQuit: (callback: () => unknown) => () => void
  /** Links and files other apps open with this one (a default browser's links). Returns the unsubscribe. */
  onOpenURL: (callback: (urls: string[]) => void) => () => void
  /** What other apps opened before the screen listened (the link that launched the app); each is handed out once. */
  takeOpenedURLs: () => Promise<string[]>
  /** A message for the app's other windows; each hears it through `onMessage`. */
  post: (message: unknown) => Promise<boolean>
  /** Messages other windows of the app posted, with the name of the window that posted each. Returns the unsubscribe. */
  onMessage: (callback: (message: unknown, from: string) => void) => () => void
  /** Another window of the app closed, by name; its tabs closed with it. Returns the unsubscribe. */
  onWindowClosed: (callback: (name: string) => void) => () => void
  isDefaultBrowser: () => Promise<boolean>
  /** Asks macOS to make this app the browser; the person confirms. Resolves whether it now is. */
  setDefaultBrowser: () => Promise<boolean>
  /** Menu-bar items, on a host with `capabilities.statusItem`. */
  statusItem?: NativeStatusItems
  /** System-wide shortcuts, on a host with `capabilities.globalShortcuts`. */
  shortcuts?: NativeGlobalShortcuts
  /** A registered global shortcut was pressed, whichever app is frontmost. Returns the unsubscribe. */
  onGlobalShortcut?: (callback: (event: { id: string, accelerator: string }) => void) => () => void
}

/** What a tab reports: in `create`, `state` and `list` answers and in every `state` event. */
export interface NativeWebTabState {
  tab: string
  profile: string
  private: boolean
  title: string
  url: string
  /** 0 to 1. */
  progress: number
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Every resource of the page came over a secure connection. */
  secure: boolean
  zoom: number
  /** The page's `theme-color`, as `#rrggbb`. */
  themeColor?: string
  camera: boolean
  microphone: boolean
  /** True when the tab's audio is muted. */
  muted?: boolean
  /** True when media is actively playing audio in the tab. */
  audible?: boolean
}

export interface NativeWebHistoryItem {
  title: string
  url: string
  /** Negative for back items (-1 is previous), positive for forward items (+1 is next). */
  offset: number
}

export interface NativeWebHistory {
  back: NativeWebHistoryItem[]
  forward: NativeWebHistoryItem[]
}

export interface NativeWebSavedPDF {
  path: string
  name: string
  bytes: number
}

export type NativeWebEvent =
  | ({ type: 'state' } & NativeWebTabState)
  | { type: 'navigationStart' | 'navigationFinish', tab: string, url: string }
  | { type: 'navigationError', tab: string, url: string, code: number, domain: string, message: string }
  | { type: 'favicon', tab: string, url: string }
  /** `target=_blank` and `window.open` bring a ready `child` tab; a modifier or shift-peek click brings only the `url`. */
  | { type: 'open', tab: string, url: string, child?: string, popup?: boolean, width?: number, height?: number, background?: boolean, shift?: boolean, reason: 'script' | 'modifier' | 'peek' }
  | { type: 'close' | 'crashed', tab: string, url?: string }
  | { type: 'download', tab: string, id: string, state: 'started' | 'progress' | 'scanning' | 'finished' | 'failed' | 'blocked', path: string, partialPath?: string, name: string, url: string, received: number, total: number, fraction: number, message?: string, cancelled?: boolean }
  /** A site asks for the camera or microphone; answer with `answerPermission(request, ...)`. */
  | { type: 'permission', tab: string, request: string, kind: 'camera' | 'microphone' | 'camera+microphone', origin: string, protocol: string, port: number, mainFrame: boolean }
  /** A user script with a `bridge` posted to it; answer with `answerBridge(request, ...)`, or let `onBridge` answer. */
  | { type: 'bridge', tab: string, request: string, handler: string, body: unknown, url: string, mainFrame: boolean }

/** A user script for `craft.web.setUserScripts`. */
export interface NativeUserScript {
  id: string
  /** Hosts it runs on, with their subdomains; none is every site. */
  hosts: string[]
  css?: string
  js?: string
  /** An isolated world of the app's own unless `'page'`, where the page's scripts can see what it sets. */
  world?: 'isolated' | 'page'
  /** Document end unless `'start'`. */
  at?: 'start' | 'end'
  allFrames?: boolean
  /**
   * The name of a message handler the script posts to, in its own world:
   * `webkit.messageHandlers[bridge].postMessage(body)` resolves to the app's
   * answer (see `onBridge`). The page's own scripts cannot reach it.
   */
  bridge?: string
}

/** What a bridged script posted, as `onBridge` hands it over. */
export interface NativeBridgeMessage {
  tab: string
  /** The frame's address. */
  url: string
  mainFrame: boolean
  body: unknown
}

export interface NativeWebTab {
  readonly id: string
  navigate: (url: string) => Promise<boolean>
  back: () => Promise<boolean>
  forward: () => Promise<boolean>
  reload: (options?: { ignoreCache?: boolean }) => Promise<boolean>
  stop: () => Promise<boolean>
  close: () => Promise<boolean>
  state: () => Promise<NativeWebTabState>
  focus: () => Promise<boolean>
  setZoom: (zoom: number) => Promise<number>
  setInspectable: (inspectable: boolean) => Promise<boolean>
  /** Runs in the page's own world, or `isolated` where the page's scripts cannot see it. */
  evaluate: <T = unknown>(script: string, options?: { isolated?: boolean }) => Promise<T>
  find: (text: string, options?: { backwards?: boolean, caseSensitive?: boolean, wraps?: boolean }) => Promise<{ found: boolean }>
  clearFind: () => Promise<boolean>
  history: () => Promise<NativeWebHistory>
  goToHistory: (offset: number) => Promise<boolean>
  setMuted: (muted?: boolean) => Promise<boolean>
  pauseMedia: () => Promise<boolean>
  mediaState: () => Promise<{ state: 'playing' | 'paused' | 'suspended' | 'none', audible: boolean, muted: boolean }>
  setUserAgent: (userAgent?: string | null) => Promise<string>
  savePDF: (options?: { name?: string }) => Promise<NativeWebSavedPDF>
  downloadURL: (url: string) => Promise<boolean>
  /** A JPEG data URL. */
  snapshot: (options?: { width?: number }) => Promise<string>
  /** Opens the print sheet. */
  print: () => Promise<boolean>
  on: <K extends NativeWebEvent['type']>(type: K | '*', callback: (event: Extract<NativeWebEvent, { type: K }>) => void) => () => void
}

/**
 * Tabs the host owns, shown by `<WebView tab="id">`. A tab outlives the view
 * showing it, so a page survives re-renders and moves between panes.
 */
/** A cookie for `craft.web.setCookies`. */
export interface NativeWebCookie {
  name: string
  value: string
  /** A leading dot covers subdomains (`.example.com`). */
  domain: string
  path?: string
  /** Milliseconds since 1970; absent for a cookie that lasts the session. */
  expires?: number
  secure?: boolean
  httpOnly?: boolean
  sameSite?: 'lax' | 'strict' | 'none'
}

export interface NativeWeb {
  /** `profile` keeps its own cookies and storage; `private` keeps nothing on disk. */
  create: (options?: { id?: string, url?: string, profile?: string, private?: boolean, inspectable?: boolean }) => Promise<NativeWebTabState>
  list: () => Promise<NativeWebTabState[]>
  tab: (id: string) => NativeWebTab
  on: <K extends NativeWebEvent['type']>(type: K | '*', callback: (event: Extract<NativeWebEvent, { type: K }>) => void) => () => void
  navigate: (id: string, url: string) => Promise<boolean>
  back: (id: string) => Promise<boolean>
  forward: (id: string) => Promise<boolean>
  reload: (id: string, options?: { ignoreCache?: boolean }) => Promise<boolean>
  stop: (id: string) => Promise<boolean>
  close: (id: string) => Promise<boolean>
  state: (id: string) => Promise<NativeWebTabState>
  focus: (id: string) => Promise<boolean>
  setZoom: (id: string, zoom: number) => Promise<number>
  setInspectable: (id: string, inspectable: boolean) => Promise<boolean>
  evaluate: <T = unknown>(id: string, script: string, options?: { isolated?: boolean }) => Promise<T>
  find: (id: string, text: string, options?: { backwards?: boolean, caseSensitive?: boolean, wraps?: boolean }) => Promise<{ found: boolean }>
  clearFind: (id: string) => Promise<boolean>
  history: (id: string) => Promise<NativeWebHistory>
  goToHistory: (id: string, offset: number) => Promise<boolean>
  setMuted: (id: string, muted?: boolean) => Promise<boolean>
  pauseMedia: (id: string) => Promise<boolean>
  mediaState: (id: string) => Promise<{ state: 'playing' | 'paused' | 'suspended' | 'none', audible: boolean, muted: boolean }>
  setUserAgent: (id: string, userAgent?: string | null) => Promise<string>
  savePDF: (id: string, options?: { name?: string }) => Promise<NativeWebSavedPDF>
  downloadURL: (id: string, url: string) => Promise<boolean>
  snapshot: (id: string, options?: { width?: number }) => Promise<string>
  print: (id: string) => Promise<boolean>
  /**
   * A content blocker, as a WebKit content-rule list. WebKit compiles it once
   * and keeps it by identifier and version: ask without `json` first, and send
   * the rules only when the answer is `missing`.
   */
  setContentRules: (identifier: string, list: { version: string, json?: string }) => Promise<{ identifier: string, cached?: boolean, missing?: boolean }>
  removeContentRules: (identifier: string) => Promise<boolean>
  /** Sites (and their subdomains) that load with no blocker applied. Replaces the list. */
  allowContent: (hosts: string[]) => Promise<boolean>
  /**
   * CSS and JS for named hosts (and their subdomains; none is every site), in
   * an isolated world unless `world: 'page'`. JS runs at document end unless
   * `at: 'start'`. Replaces the set; pages pick it up on their next load.
   */
  setUserScripts: (scripts: NativeUserScript[]) => Promise<boolean>
  /**
   * Answers what scripts post to `handler`: `answer`'s value (or its promise's)
   * resolves the script's post, and a throw rejects it with the error's
   * message. Returns the unsubscribe.
   */
  onBridge: (handler: string, answer: (message: NativeBridgeMessage) => unknown) => () => void
  /** Answers one `bridge` event by hand: `error` rejects the script's post. Resolves whether it was still waiting. */
  answerBridge: (request: string, value: unknown, error?: string) => Promise<boolean>
  /** Resolves whether the request was still waiting. */
  answerPermission: (request: string, decision: 'grant' | 'deny' | 'prompt') => Promise<boolean>
  /** A profile's cookies, storage and caches: one site's, or all of them. */
  clearData: (options: { profile: string, private?: boolean, host?: string, types?: Array<'cookies' | 'storage' | 'cache'> }) => Promise<{ cleared: boolean, records?: number }>
  /**
   * Puts cookies into a profile's store, as an import from another browser
   * brings them. Resolves how many were set, and how many could not form a
   * cookie (no name or domain).
   */
  setCookies: (options: { profile: string, private?: boolean, cookies: NativeWebCookie[] }) => Promise<{ set: number, skipped: number }>
  cancelDownload: (id: string) => Promise<boolean>
  /** Hold completed downloads at `.part` in the `scanning` state until `answerDownload` runs. */
  scanDownloads: (enabled: boolean) => Promise<boolean>
  /** Verdict for a download in `scanning` state: `'allow'` reveals it, `'block'` removes it. */
  answerDownload: (id: string, verdict: 'allow' | 'block', reason?: string) => Promise<boolean>
  /** Shows a downloaded file in Finder. Only files in ~/Downloads. */
  revealDownload: (path: string) => Promise<boolean>
  /** Opens a downloaded file; an app or script is revealed instead. Only files in ~/Downloads. */
  openDownload: (path: string) => Promise<boolean>
}

export type NativeRemoteButton =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'select'
  | 'menu'
  | 'playPause'
  | 'pageUp'
  | 'pageDown'

export interface NativeTopShelfItem {
  id: string
  title: string
  subtitle?: string
  value?: string
  badge?: string
  accent?: string
  deepLink?: string
}

export interface NativeTVService {
  setKeepAwake: (enabled: boolean) => Promise<void>
  safeAreaInsets: () => { top: number; right: number; bottom: number; left: number }
  onRemotePress: (handler: (event: { button: NativeRemoteButton; phase: 'began' | 'ended' | 'longPress' }) => void) => () => void
  requestFocus: (nodeId: string) => void
  setHasDismissibleLayer?: (hasLayer: boolean) => void
  updateTopShelf: (items: NativeTopShelfItem[]) => Promise<void>
}

export interface NativeBonjourServiceInfo {
  name: string
  type: string
  host: string
  port: number
  txt: Record<string, string>
}

export interface NativeBonjourService {
  browse: (serviceType: string, onChange: (services: NativeBonjourServiceInfo[]) => void) => () => void
  publish: (options: { type: string; name: string; port: number; txt?: Record<string, string> }) => Promise<() => Promise<void>>
}

export interface NativeDisplayInfo {
  id: string
  name: string
  width: number
  height: number
  scale: number
  isPrimary: boolean
}

export interface NativeWindowService {
  setFullscreen: (enabled: boolean) => Promise<void>
  toggleFullscreen: () => Promise<void>
  screens: () => Promise<NativeDisplayInfo[]>
  openOnDisplay: (displayId: string, route: string, options?: { fullscreen?: boolean; kiosk?: boolean; title?: string; params?: Record<string, string> }) => Promise<string>
  closeWindow: (windowId: string) => Promise<void>
}

export interface NativePowerService {
  setKeepAwake: (enabled: boolean, reason?: string) => Promise<void>
}
