/**
 * @stacksjs/desktop/browser — the half of this package that runs *inside* a
 * Craft window.
 *
 * The default entry point is a single bundle that also carries the host-side
 * pieces: `window.ts` spawns the Craft process, `packaging.ts` assembles
 * installers, `preferences.ts` and `autolaunch.ts` write files with `node:fs`.
 * Those belong to the build/launch side of an app and pull in `node:child_process`
 * and friends, so bundling the barrel for a webview fails outright:
 *
 *     Browser build cannot import Node.js builtin: "child_process"
 *
 * That left no way to use the bridge wrappers from the UI they were written
 * for. This entry exports only the modules that talk to `window.craft`, so a
 * Craft app can bundle it with `target: 'browser'`.
 *
 * Host-side code keeps importing `@stacksjs/desktop` and is unaffected.
 */

export * from './alerts'
export * from './app-info'
export * from './apple-script'
export * from './audio'
export * from './battery'
export * from './biometric'
export * from './bluetooth'
export * from './bonjour'
export * from './capabilities'
export * from './clipboard'
export * from './context-menu'
export * from './continuity-camera'
export * from './coreml'
export * from './crash-reporter'
export * from './deep-link'
export * from './dialogs'
export * from './drag-out'
export * from './file-associations'
export * from './file-drop'
export * from './focus'
export * from './fs'
export * from './gestures'
export * from './global-shortcuts'
export * from './handoff'
export * from './haptics'
export * from './hotkeys'
export * from './iap'
export * from './interactions'
export * from './keychain'
export * from './keystroke-tap'
export * from './live-activities'
export * from './local-server'
export * from './location'
export * from './log'
export * from './menu'
export * from './midi'
export * from './modals'
export * from './native-autolaunch'
export * from './native-window'
export * from './native-tray'
export * from './network'
export * from './notifications'
export * from './pdf'
export * from './permissions'
// Host IOKit assertions require bun:ffi. Import them from the host entry.
// In-window power operations belong to Craft's native bridge.
export * from './power-state'
export * from './printing'
export * from './quick-look'
export * from './screen'
export * from './screen-capture'
export * from './screen-sharing'
// `self-update` is deliberately absent: it re-exports craft-native's
// AutoUpdater, which spawns processes to stage an update. That belongs to the
// host side, and pulling it in here drags node:child_process back into the
// bundle — the exact problem this entry exists to solve.
export * from './serial'
export * from './service-menu'
export * from './shell'
export * from './sidebar'
export * from './speech'
export * from './speech-recognition'
export * from './spotlight'
export * from './system'
export * from './tags'
export * from './theme'
export * from './timer'
export * from './touchbar'
export * from './updater'
export * from './vision'
export * from './window-events'

export { backgroundDelay } from './background-delay'
export type { BackgroundDelayOptions } from './background-delay'
