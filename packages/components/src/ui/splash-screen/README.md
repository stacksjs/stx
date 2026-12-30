# Splash screen

A fresh-open launch splash for Stacks and Craft desktop, mobile, and web apps.
One component draws both targets: in a web view it renders a full-viewport
overlay using the `--stx-mac-*` theme tokens, and on a native Craft host
(`$native`) it renders an AppKit / iOS / Android `Pressable` overlay driven by
deterministic stage classes.

```html
<SplashScreen
  title="Guardian"
  subtitle="Local endpoint protection for macOS"
  version="0.2.0"
  caption="Files stay on this Mac."
  icon="i-f7-shield-lefthalf-fill"
  symbol="shield.lefthalf.filled"
  tone="green"
  storageKey="guardian"
/>
```

## Custom brand mark

Pass an `#icon` slot to draw your own inline SVG inside the brand tile, or pass
`image="/images/app-icon.png"` to display your packaged app icon directly.

```html
<SplashScreen title="SystemCleaner" version="1.3.0" tone="blue">
  <template #icon>
    <BrandMark :size="44" />
  </template>
</SplashScreen>
```

## Frameless Craft desktop launcher

Desktop launchers that boot a local agent before opening the main window can
render a zero-asset frameless splash HTML document from the headless entry:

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

## Preloading routes, tabs, and secondary windows

Pass `:preload`, `:preloadRoutes`, `:preloadTabs`, `:preloadWindows`, or
`:preloadSettings` to warm routes, native tabs, `<SettingsWindow>`, desktop
theme catalogs, and custom async tasks while the splash is showing:

```html
<SplashScreen
  title="BugHQ"
  subtitle="Preparing workspace..."
  icon="i-hugeicons-bug-01"
  symbol="ant.fill"
  tone="indigo"
  :preloadRoutes="['/inbox', '/issues']"
  :preloadTabs="['inbox', 'board']"
  :preloadSettings="true"
/>
```

Or invoke `runSplashPreload()` directly from `@stacksjs/components/splash-screen`.

## Behaviour

- **Once per launch**: plays once per cold native process (`WeakSet` on the
  Craft host) and once per web session (`sessionStorage` under
  `stx:splash:<storageKey>`). Pass `:once="false"` or `?splash=1` to replay.
- **Reduced motion**: checks `craft.accessibility.reduceMotion` on native hosts
  and `(prefers-reduced-motion: reduce)` on the web, shortening the hold window
  and disabling motion keyframes.
- **Automation-safe**: automatically skips `navigator.webdriver` runs unless
  `force` or `?splash=1` is passed, and honours a reactive `:suppressed` prop
  for native fixture harnesses.
- **Dismissible**: clicking/tapping the overlay or pressing `Escape` dismisses
  immediately unless `:dismissible="false"`.
