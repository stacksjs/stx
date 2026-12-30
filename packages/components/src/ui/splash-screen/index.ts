import type { SplashTone } from './core'
import type { SplashPreloadInput, SplashPreloadProgress, SplashRoutePreload, SplashSettingsWindowPreload, SplashTabPreload, SplashWindowPreload } from './preload'

export * from './core'
export * from './native-theme'
export * from './preload'
export { default as SplashScreen } from './SplashScreen.stx'

export interface SplashScreenProps {
  /** App name displayed under the brand mark. */
  title?: string
  /** Optional subtitle or boot status line. */
  subtitle?: string
  /** Optional version string displayed in a subtle pill. */
  version?: string
  /** Optional subtle privacy or footer caption. */
  caption?: string
  /** Iconify class drawn inside the brand tile on web/webview hosts. */
  icon?: string
  /** SF Symbol name drawn inside the brand tile on native Craft hosts. */
  symbol?: string
  /** Optional image URL for the app icon (replaces the tone tile). */
  image?: string
  /** Brand tile and progress bar colour tone. Default `blue`. */
  tone?: SplashTone
  /** Show the progress bar on web/webview. Default `true`. */
  progress?: boolean
  /** Allow dismissing early on click/tap or Escape. Default `true`. */
  dismissible?: boolean
  /** Play once per native process or browser session. Default `true`. */
  once?: boolean
  /** Session storage key on web/webview. Defaults to `stx:splash:<id|title>`. */
  storageKey?: string
  /** Suppress the splash (e.g. automated fixtures or presentation captures). */
  suppressed?: boolean
  /** Force playback even under webdriver or repeat visits. */
  force?: boolean
  /** Optional total splash duration override in milliseconds (default 960). */
  duration?: number
  /**
   * Preload plan or async warmup function executed while the splash is showing
   * to warm routes, native tabs, secondary desktop windows, and stores.
   */
  preload?: SplashPreloadInput
  /** Shorthand list of routes to prefetch while the splash is visible. */
  preloadRoutes?: readonly SplashRoutePreload[]
  /** Shorthand list of native tabs or tab routes to warm while the splash is visible. */
  preloadTabs?: readonly SplashTabPreload[]
  /** Shorthand list of secondary desktop windows to prewarm while the splash is visible. */
  preloadWindows?: readonly SplashWindowPreload[]
  /** Shorthand to prewarm `<SettingsWindow>` while the splash is visible. */
  preloadSettings?: boolean | SplashSettingsWindowPreload
  /** Hard timeout cap (ms) for splash preloading before auto-dismiss proceeds. Default `2500`. */
  preloadTimeout?: number
  /** Hold auto-dismiss until preload completes or `preloadTimeout` expires. Default `true`. */
  waitForPreload?: boolean
  id?: string
  testID?: string
  className?: string
  onDismiss?: (detail: { reason: 'complete' | 'interaction' | 'suppressed' }) => void
  onReady?: (detail: { reason: 'complete' | 'interaction' | 'suppressed', preload?: SplashPreloadProgress | null }) => void
  onPreloadProgress?: (detail: SplashPreloadProgress) => void
  onPreloadComplete?: (detail: SplashPreloadProgress) => void
}
