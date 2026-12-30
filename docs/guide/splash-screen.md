# Splash screen

A launch splash for desktop, mobile, and web apps built with STX and Craft.
One component draws both targets:

- **Web / Craft WebView**: a full-viewport overlay drawn from the `--stx-mac-*`
  tokens (light, dark, and high contrast), with an indeterminate or determinate
  preload progress bar and smooth fade/scale exit.
- **Craft native (`$native`)**: a full-screen `Pressable` overlay with staged
  entry/hold/exit transitions for macOS AppKit, iOS, and Android.
- **Frameless desktop launcher**: `renderFramelessSplashHtml()` from
  `@stacksjs/components/splash-screen` generates a self-contained zero-asset
  HTML document for Craft's `--frameless --html-file` window while a local
  agent starts.

## Usage

```html
<SplashScreen
  title="Mail OS"
  subtitle="Fast, native mail for macOS"
  version="0.3.26"
  caption="Local-first mail on this Mac."
  icon="i-f7-envelope-fill"
  symbol="envelope.fill"
  tone="blue"
  storageKey="mail-os"
/>
```

## Preloading routes, tabs, and secondary windows

While the splash screen is visible, apps can preload SPA routes, native tabs,
secondary desktop windows (including `<SettingsWindow>`), desktop theme
catalogs, and custom async tasks so navigating anywhere right after dismissal
is immediate.

### Declarative `<SplashScreen>` preload props

```html
<script client>
import { createDesktopAppearance } from '@stacksjs/stx/native/desktop'

const appearance = createDesktopAppearance({
  storagePrefix: 'bughq',
  defaults: { light: 'merino-light', dark: 'abyssal-trench' },
})

const preloadPlan = {
  routes: ['/inbox', '/issues', '/triage'],
  tabs: ['inbox', 'board'],
  settingsWindow: {
    url: '/settings',
    route: 'Settings',
    storageKey: 'bughq',
  },
  appearance,
  tasks: [
    { id: 'projects', label: 'Warming projects', run: () => warmProjects() },
  ],
  timeoutMs: 2500,
}
</script>

<SplashScreen
  title="BugHQ"
  subtitle="Preparing workspace..."
  version="1.4.0"
  icon="i-hugeicons-bug-01"
  symbol="ant.fill"
  tone="indigo"
  storageKey="bughq"
  :preload="preloadPlan"
  @preload-progress="onPreloadProgress($event)"
  @preload-complete="onPreloadDone($event)"
/>
```

You can also pass flat shorthand props when you only need a subset:

```html
<SplashScreen
  title="BugHQ"
  tone="indigo"
  :preloadRoutes="['/inbox', '/issues']"
  :preloadTabs="['inbox', 'board']"
  :preloadSettings="true"
/>
```

How preloading coordinates with splash dismissal:

- Preloads start immediately when the splash mounts, running with bounded
  concurrency (default `4`) and per-item error isolation so one failed route or
  offline request never blocks boot.
- When `waitForPreload` is `true` (default), auto-dismiss waits for both the
  minimum hold duration and preload completion, capped by `preloadTimeout`
  (default `2500` ms).
- When `dismissible` is `true`, clicking, tapping, or pressing `Escape` still
  dismisses immediately while remaining low-priority warmups settle quietly in
  the background (set `continueAfterDismiss: false` to abort them on dismiss).
- On web/WebView, the progress bar switches to a smooth determinate fill while
  preload items settle.

### Native launch splash choreography (`useLaunchSplash`)

Apps using `useLaunchSplash()` / `playLaunchSplash()` from `@stacksjs/stx/native`
accept the same declarative `preload` plan directly:

```ts
import { useLaunchSplash } from '@stacksjs/stx/native'

onMount(() => launch.play({
  preload: {
    tabs: ['today', 'board'],
    settingsWindow: { route: 'Settings', pane: 'general' },
    appearance,
    tasks: [() => warmWorkspace()],
  },
}))
```

### Prewarming `<SettingsWindow>` and large multi-palette panes

To eliminate cold-open lag on large Settings screens (such as 41-palette
Appearance pickers):

1. Prewarm the Settings window during splash with `preloadSettings` on
   `<SplashScreen>`, `settingsWindow: true` in `preloadNativeSplash()`, or
   `preloadSettingsWindow()` from `@stacksjs/desktop`:

```ts
import { preloadSettingsWindow } from '@stacksjs/desktop'

await preloadSettingsWindow({ url: '/settings', storageKey: 'bughq' })
```

2. Mark heavy inactive panes with `defer` on `<SettingsPane>` so neither static
   web builds nor native Craft screens materialize hidden panes on frame 0:

```html
<SettingsWindow id="prefs" title="Settings" storageKey="bughq" :warmPanes="true">
  <template #sidebar>
    <SettingsSidebarGroup>
      <SettingsSidebarItem id="general" label="General" icon="i-hugeicons-settings-01" symbol="gearshape.fill" />
      <SettingsSidebarItem id="appearance" label="Appearance" icon="i-hugeicons-paint-board" symbol="paintbrush.fill" />
    </SettingsSidebarGroup>
  </template>

  <SettingsPane id="general" title="General" active>
    <!-- Mounted immediately on first paint -->
  </SettingsPane>

  <SettingsPane
    id="appearance"
    title="Appearance"
    keywords="theme palette colors dark light"
    :searchRows="[{ id: 'theme', label: 'Theme Palette', keywords: 'solarized dracula nord' }]"
    defer
  >
    <!-- Mounted on first open, or warmed progressively by warmPanes / preloadPanes() -->
  </SettingsPane>
</SettingsWindow>
```

3. Call `appearance.warm()` (automatically invoked when `appearance` is passed
   in the splash preload plan) to pre-populate the memoized 41-palette
   `themeOptions()`, `themeSwatches()`, `desktopTheme()`, and `cssVariables()`
   caches before Settings opens.

### Headless preload helper

For custom boot orchestrators or launchers, import `runSplashPreload()` directly
from `@stacksjs/components/splash-screen`:

```ts
import { runSplashPreload } from '@stacksjs/components/splash-screen'

const handle = runSplashPreload({
  routes: ['/inbox', '/issues'],
  tabs: ['inbox', 'board'],
  settingsWindow: { url: '/settings' },
  timeoutMs: 2500,
})
const summary = await handle.promise
```

## Custom brand mark

Use the `#icon` slot to render a custom inline brand SVG inside the squircle
tile, or pass `image` to render your packaged app icon directly:

```html
<SplashScreen title="SystemCleaner" version="1.3.0" tone="blue">
  <template #icon>
    <BrandMark :size="44" />
  </template>
</SplashScreen>
```

### Suppressing in automated fixtures

Pass a reactive `:suppressed` boolean when your app runs under an automated
fixture harness so tests never wait for the splash animation:

```html
<SplashScreen title="Attic" symbol="archivebox.fill" tone="orange" :suppressed="fixture()" />
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `title` | `string` | `''` | App name shown beneath the brand mark. |
| `subtitle` | `string` | `''` | Optional subtitle or boot status line. |
| `version` | `string` | `''` | Optional version string rendered in a subtle pill. |
| `caption` | `string` | `''` | Optional privacy or footer caption. |
| `icon` | `string` | `''` | Iconify class drawn inside the tile on web/webview. |
| `symbol` | `string` | `''` | SF Symbol name drawn inside the tile on `$native`. |
| `image` | `string` | `''` | Image URL replacing the tone tile. |
| `tone` | `SplashTone` | `'blue'` | One of the ten macOS tones (`grey`, `blue`, `red`, `orange`, `yellow`, `green`, `indigo`, `purple`, `pink`, `ink`). |
| `progress` | `boolean` | `true` | Show the progress bar on web/webview (determinate while preloading, indeterminate otherwise). |
| `dismissible` | `boolean` | `true` | Allow dismissing early on click/tap or `Escape`. |
| `once` | `boolean` | `true` | Play once per native process or web session. |
| `storageKey` | `string` | `stx:splash:<id\|title>` | Session storage key on web/webview. |
| `suppressed` | `boolean` | `false` | Skip or immediately dismiss the splash. |
| `force` | `boolean` | `false` | Force playback even under webdriver or repeat visits. |
| `duration` | `number` | `960` | Total splash duration in milliseconds. |
| `preload` | `SplashPreloadPlan \| (() => Promise<unknown>)` | `null` | Structured preload plan (routes, tabs, windows, `settingsWindow`, `appearance`, tasks) or warmup callback. |
| `preloadRoutes` | `SplashRoutePreload[]` | `null` | Shorthand list of routes to prefetch during splash. |
| `preloadTabs` | `SplashTabPreload[]` | `null` | Shorthand list of native tabs or tab routes to warm during splash. |
| `preloadWindows` | `SplashWindowPreload[]` | `null` | Shorthand list of secondary desktop windows to prewarm during splash. |
| `preloadSettings` | `boolean \| SplashSettingsWindowPreload` | `false` | Shorthand to prewarm `<SettingsWindow>` during splash. |
| `preloadTimeout` | `number` | `2500` | Maximum milliseconds to hold auto-dismiss waiting on preloads. |
| `waitForPreload` | `boolean` | `true` | Hold auto-dismiss until preload completes or `preloadTimeout` elapses. |

## Events and exposed API

- `@dismiss`: fires with `{ reason: 'complete' | 'interaction' | 'suppressed' }` when the splash closes.
- `@ready`: fires once the splash is finished (or immediately on mount when skipped), carrying `{ reason, preload }`.
- `@preload-progress`: fires with `SplashPreloadProgress` as each preload target starts and settles.
- `@preload-complete`: fires with the final `SplashPreloadProgress` snapshot once preloading finishes or hits `preloadTimeout`.
- Exposed methods (`registerComponentApi(id)` / `defineExpose`): `dismiss()`, `replay()`, `runPreload()`, and the `visible` and `preloadProgress` signals.

## Frameless Craft launcher helper

```ts
import { renderFramelessSplashHtml } from '@stacksjs/components/splash-screen'

const html = renderFramelessSplashHtml({
  title: 'Guardian',
  subtitle: 'Starting local protection engine...',
  version: '0.2.0',
  caption: 'Local endpoint protection. Files stay on this Mac.',
  tone: 'green',
  vibrant: true,
})
```
