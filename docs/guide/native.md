# Native Screens

stx compiles `.stx` screens to native iOS (and Android) views. Craft renders the compiled IR with UIKit inside JavaScriptCore, with no WebView. Client state uses the same stx signals runtime as browser pages, and binding effects emit targeted native-tree mutations. The compiler, runtime and CLI ship with stx itself, under `@stacksjs/stx/native` and `stx native`.

## Usage

### One component model, multiple render targets

stx owns template composition, slots, signals and bindings for both browser and
native targets. The native compiler renders the ordinary stx template pipeline,
then translates that output into native view IR. Craft owns the platform controls,
navigation, permissions and device services that consume it. Application authors
should reuse stx components and typed composables rather than maintaining another
template parser, signals runtime or application-owned Swift/Kotlin renderer.

This shared pipeline does not imply that an existing application's separately
authored browser and native screens have already become one source. Consolidate
their common UI and state deliberately. Browser DOM calls, custom CSS and
unsupported controls do not acquire native equivalents merely by compiling.
Keep platform access behind typed adapters and fix reusable translation gaps in
stx or native host gaps in Craft.

### Component resolution and compatibility

A composite shared component can put `data-stx-native-host-root` on its physical
control to receive unconsumed native caller attributes. Without this marker,
attributes retain the existing concrete-root behavior. The marker does not
change browser fallthrough, consumed component props, or event ownership.
Targets owned by nested components are not eligible targets for the parent,
including stateless children that have no signal scope wrapper.

Explicit `@import` selections and screen-owned components remain overrides on
both targets. Native compilation searches the original page's `components/`,
the app's configured `componentsDir`, and sibling component directories before
target defaults. The native compiler's `componentsDir` option overrides the
config value. Config-relative paths (including `root: 'resources'`) resolve
the same way on web and native, independently of the shell's current directory.

Verified shared names are migrated individually. **Button** now searches app
convention directories (`resources/views/components`, `resources/components`,
`src/components`, `components`) and registered/auto-discovered component plugins
before falling back to the native primitive. With `@stacksjs/components`
installed, web and native therefore select the same `ui/button/Button.stx`
unless the app supplies an override. Without a shared Button, the primitive
continues to work. The other five overlapping names (Checkbox, Switch,
TextInput, Image, Video) are selected per usage: a call written against the
shared component's API gets the shared file, and a call written against the
primitive's keeps the primitive. That is the settled design, not a migration in
progress, because the two hand an event handler different things and shipped
code depends on which; this is not a global precedence change.

The [resolution audit](../proposals/native-component-resolution-audit.md)
records the rule for all six names, why the event payloads are not converged,
and the tests protecting both contracts. A matching filename alone does not
prove selection.

Checkbox/Switch migration must preserve two existing contracts, covered by
`test/native/control-compatibility.test.ts`:

| Implementation | Checked state | Change payload | Form value |
|---|---|---|---|
| Native Checkbox/Switch primitive | `value` | `@value-change`: `$event.value` | Not the shared form API |
| Shared Checkbox | `checked` | `@change`: boolean `$event` | Separate string `value` |
| Shared Switch | `checked` / `v-model:checked` | `@change`: boolean `$event` | `checkedValue` / `uncheckedValue` |

Primitive controls retain their latest reported native value for subsequent
reconciliation even when a listener only observes the event. This does not
write back to an application signal automatically: controlled callers still
update their signal explicitly. Explicit imports can select the shared files
regardless of prop spelling; automatic Checkbox/Switch resolution now selects
shared or legacy sources by usage, as documented below.

The shared Button accepts legacy `text`/`:text` as a reactive label alias;
a nonempty `label` wins. Native `testID`, accessibility props, caller classes,
and `@press` continue to work. Unconsumed host props pass through ordinary
native component roots without requiring every component to add `data-native`.

Use `<Link href="/details">Details</Link>` (or `to`) for an underlined native
navigation action. The compiler emits the host-neutral `Link` primitive and
Craft's iOS and Android hosts resolve the destination through the same route
protocol as authored links. The browser target keeps its ordinary anchor path.
Consumed component API props stay private.

Composed HTML buttons (with element children such as conditional labels or
icons) translate to `Pressable`, a native container with button accessibility
semantics. This lets the shared runtime insert/remove those children legally;
native `Button` itself is a leaf control. A plain text-only button or an
explicit `data-native="Button"` retains the leaf representation. Low-level
code that deliberately needs a primitive may explicitly import its `.stx`
file from the directory returned by `nativePrimitivesDir()` in
`@stacksjs/stx/native/compiler/render-screen`; explicit imports beat discovery.

Resolution and same-source behavior are covered in
`test/native/shared-component-resolution.test.ts`, with strict native mutation
coverage in `test/native/native-conditional-toggle.test.ts`. These are runtime
contract tests, not a claim of device-level visual parity. Acceptance on
Android, physical devices and screen readers is tracked in
[#2184](https://github.com/stacksjs/stx/issues/2184).

### Desktop windows on macOS

Native screens can use the desktop components directly. Import the theme helper
from `@stacksjs/stx/native/desktop` in a client script. It accepts a light or dark
scheme and an app palette. Recompute the theme when the scheme or palette changes.

```stx
<script client>
import { createDesktopTheme } from '@stacksjs/stx/native/desktop'

const theme = createDesktopTheme('dark', {
  terminalBackground: '#141820',
  surfaceRaised: '#181f28',
  content: '#c3cdec',
  contentSecondary: '#c0c3c6',
  controlHover: '#eeeeee10',
  controlPressed: '#eeeeee22',
})
const pages = [{ title: 'Files', icon: 'folder' }, { title: 'Saved', icon: 'star' }]
const current = state(pages[0])
</script>

<DesktopWindow>
  <DesktopLayout :style="theme.canvas">
    <DesktopSidebar>
      <DesktopSidebarHeader><Text :style="theme.caption">Library</Text></DesktopSidebarHeader>
      <ScrollView class="flex-1 min-h-0">
        <DesktopSidebarList>
          <DesktopSidebarItem
            :for="page in pages"
            :key="page.title"
            :accessibilityLabel="page.title"
            :accessibilityState="{ selected: current().title === page.title }"
            :style="current().title === page.title ? theme.selection : theme.plain"
            @click="current.set(page)"
          >
            <DesktopSidebarIcon :symbol="page.icon" :style="theme.sidebarText" />
            <DesktopSidebarLabel :text="page.title" :style="theme.text" />
          </DesktopSidebarItem>
        </DesktopSidebarList>
      </ScrollView>
      <DesktopSidebarFooter><Text :style="theme.caption">Local collection</Text></DesktopSidebarFooter>
    </DesktopSidebar>
    <DesktopPane :style="theme.pane">
      <DesktopToolbar>
        <DesktopToolbarIcon :symbol="current().icon" :style="theme.text" />
        <DesktopToolbarTitle :text="current().title" :style="theme.text" />
      </DesktopToolbar>
      <DesktopPage><Text :text="current().title" :style="theme.text" /></DesktopPage>
    </DesktopPane>
  </DesktopLayout>
</DesktopWindow>
```

`DesktopWindow` supplies the native backdrop. Its layout contains a 240-point
sidebar and a flexible rounded pane. The sidebar header reserves space for the
window controls. Hide the sidebar with `:if` and keep the pane mounted while
switching pages. A `DesktopPage` scrolls by default. Use `scroll="false"` when
a split view or list manages its own scrolling.

Place the dismiss target and the popover last inside `DesktopLayout` so that
the panel floats above the sidebar without resizing the list. The default
position sits below a 46-point header and a 28-point switcher. The panel uses
the palette’s raised surface. Bind the screen’s Escape command to the same
close action as the dismiss target.

```stx
<DesktopDismissLayer :if="open()" @click="open.set(false)" />
<DesktopSidebarPopover :if="open()" :style="theme.popover">
  <Text :style="theme.text">Choose a collection</Text>
</DesktopSidebarPopover>
```

#### Shell shared by several apps

`createDesktopAppearance` holds everything a window's look depends on: 41 themes,
the saved choices and the messages between windows. Give it a `brand` to draw your
own colors on the two default themes. A person who picks another theme gets that
theme, with graphite badges. `surfaces: 'wash'` draws cards and controls as flat
washes of ink instead of outlined boxes.

```ts
import { createDesktopAppearance, createDesktopInterface } from '@stacksjs/stx/native/desktop'

const io = { storagePrefix: 'myapp', readStorage, writeStorage, notifyOtherWindows }
export const appearance = createDesktopAppearance({
  ...io,
  defaults: { light: 'merino-light', dark: 'ink-meridian' },
  surfaces: 'wash',
  brand: { badge: { light: lightTones, dark: darkTones }, colors: { light: lightColors } },
})
export const shell = createDesktopInterface(io)
```

A window keeps two signals: `appearance.look()` and `shell.load()`. When another
window sends a message, merge `appearance.lookFromMessage(message)` into the first
and set the second from `shell.fromMessage(message)`. Each returns null for a
message that is not its own, so no choice made in Settings is missed.

`appearance.selectAppearanceMode('light')` also pins the app itself through
`craft.desktop.appearance` on macOS, `craft.app.setAppearance` on iOS, or
`craft.window.setAppearance` in a Craft webview. Native chrome and every `dark:`
class then follow the app's choice, so a light pane stays readable while the host
is dark. A Light or Dark choice saved before that is sent once when a window
opens; System never overrides a pin. Pass `hostAppearance: null` to leave the host alone.

`DesktopNavItem` draws one link as a sidebar row, or as a tab with `variant="tab"`.
Pass it one `DesktopNavItemContent` object and listen for `select`:

```stx
<DesktopSidebarHeading :style="theme().caption" text="Workspace" />
<DesktopSidebarList>
  <DesktopNavItem :for="page in pages()" :key="page.id" :item="page" :theme="theme()" @select="open(page.id)" />
</DesktopSidebarList>
```

Set `current` on the item for what is open behind the selected page, such as the
project a board belongs to. It is drawn at full strength and announced as current.

In a `DesktopTopbar`, `DesktopTabStrip` takes the whole list. It scrolls to keep the
selected tab in view, or shares the bar's width when the items set `fill`:

```stx
<DesktopTabStrip :items="pages()" :theme="theme()" @select="open($event)" />
```

`DesktopBadge` is a small label or count in one of the theme's tones: `neutral`,
`accent`, `success`, `warning`, `danger` or `info`.

The toolbar docks to any edge. Pin it with `desktopToolbarStyle`, inset the pane
with `desktopPaneInsets`, and draw a `DesktopSidebar` or a `DesktopTopbar`
depending on `isHorizontalToolbar(prefs.layout)`. `desktopInterfaceMenu` builds the
View menu for these choices and `desktopInterfaceCommand` reads its commands.
`createDesktopToolbarController` shows and hides the toolbar as the chosen behavior
asks. Pass it the window's pointer events and the menu's toggle.

On macOS, a `boxShadow` layer accepts `blendMode` values of `normal`,
`plusDarker` and `plusLighter`. The first layer paints on top. The latter two
modes blend the clipped shadow with the window material. The theme helper uses
`plusDarker` for the dark pane edge so its contrast follows the backdrop.

### Reactive structure and styles

A screen may put `:if` or `:for` on its root element. Native mounting adds a
stable container for that structural root, so hiding or repeating it does not
remove the renderer's root. Screens with ordinary roots are unchanged.

Review native compilation diagnostics. In particular, `unknown-class` reports a
static utility class with no native style translation, including classes in the
dark appearance. Supported styles still compile, so a successful build with that
warning is not proof of visual parity. Runtime-computed class strings require
interaction tests too; a static diagnostic cannot inspect every future value.

Native shape and density utilities read their defaults from the same token
definitions as web: `rounded-control`/`rounded-panel`/`rounded-pill` (including
directional corners), `px-control-x`/`py-control-y`, the cell spacing roles, and
`text-control`/`text-cell`/`text-cell-head` with their line heights. Token lengths
use the default 16px root, expressed as native logical points. Computed classes
use this same translation when they change, and explicit supported inline
styles retain priority. Reactive style objects and CSS strings replace their
previous binding values; removing a key restores the underlying authored style
or class value. Static and reactive styles share normalization: lengths accept unitless numbers,
`px`, and `em`/`rem` at a fixed 16-point root; dimensions also accept percentages.
Object shadow offsets and transform arrays retain their native structured form.
CSS variables/functions in numeric fields, malformed/non-finite numbers, and
unknown properties are dropped with diagnostics (compile warnings for static
styles, runtime warnings naming the node and property for reactive styles).
This is a native style subset, not a browser CSS engine: CSS transform strings,
CSS-variable resolution, and arbitrary browser declarations are not supported.
Unknown directional radius names produce diagnostics
instead of silently falling back to a different radius.

Text inputs (including the shared `TextInput` component and multiline fields)
apply supported `focus:` styles when the host emits `onFocus`, and restore the
unfocused styles on `onBlur`, disabling, hiding, or removal. For example,
`border-2 border-line-strong focus:border-accent` gives an explicit border-color
focus treatment. Dynamic classes, semantic colors, `dark:focus:` and
`focus:dark:` changes work while focused; inline styles still take priority.
On a wrapper component, use bubbling `@focusin`/`@focusout` to observe its field.

`focus-within:` applies supported styles to a text input or its ancestor
containers while a descendant text input is focused. For example, a shared
`Card` can use `focus-within:border-accent`. Dark variants and reactive class
updates work while focused; direct `focus:` takes priority over `focus-within:`,
and inline styles take priority over both. Hiding/removing the focused subtree
clears ancestor state; moving it transfers that state, and clones start
unfocused. This tracks only focus the host reports for text inputs, not
keyboard/accessibility focus on arbitrary controls.

This does **not** implement CSS rings: `ring-*`, `ring-inset`, and ring offsets
remain `unknown-class` diagnostics, including in focus variants. The maintained
native style contract has no independent ring/offset drawing fields. STX does
not substitute borders (which change layout) or shadows (which lose spread,
offset layers, or existing shadows). `focus-visible:` also remains diagnostic:
a focus event alone does not establish keyboard modality. Non-text controls
still diagnose `focus:` because their hosts do not report those events. These
limits need host support and device verification, not just compiler acceptance.

Numeric `translate-x-*` and `translate-y-*` utilities use the host's transform
array, including negative spacing values and arbitrary `px`/`rem`/`em` lengths
(a fixed 16-point root for relative units). Both axes compose; a dark-appearance
override changes only its axis. Reactive class replacement removes obsolete
translations, and an explicit inline transform takes priority. Percentages,
fractions such as `translate-x-1/2`, and CSS functions remain diagnosed rather
than being treated as point values. Translation support does not imply CSS
transition animation support.

### Launch transition

`useLaunchSplash` and `<NativeLaunchSplash>` are an app's whole launch
transition: the lockup, the icon sweeping over the wordmark, and the dissolve
into the app. Only the look is the app's:

```html
<script client>
import { useLaunchSplash } from '@stacksjs/stx/native/desktop'
const launch = useLaunchSplash(() => ({
  scheme: scheme(),
  backgroundHex: theme().backgroundHex,
  darkStartRgb: [62, 14, 20],
  glyphs: LAUNCH_GLYPHS,
  stageWidth: 248,
}))
const splash = derived(() => launch.visuals())
onMount(() => launch.play({ ready: prefetch() }))
</script>
<NativeLaunchSplash :splash="splash()" baseBgClass="bg-[#3e0e14]" :stageWidth="248" :wordmarkWidth="162" />
```

Give the page behind it `splash().dashboardStyle(...)`, which keeps it hidden
until the sweep is over. On a host with the `animationTimeline` capability the
system plays the motion through `craft.animation.play`, so it stays smooth
while the app starts up. Other hosts get a frame every 16ms from the screen.

Semantic color, shape, and density utilities read inherited inline CSS-variable
overrides (for example `--stx-field`, `--stx-radius-control`, and `--stx-control-px`).
Reactive overrides update shared controls; removing them restores the stock
appearance-dependent defaults. Explicit `dark:` utilities and ordinary inline
styles retain precedence. Ring utilities remain unsupported. Broader CSS cascade support and maintained
host visual validation remain tracked in [#2090](https://github.com/stacksjs/stx/issues/2090).

Inline `style` and reactive `:style` can resolve variables declared in that
same style value, for example `--gap:12px;padding:var(--gap,8px)`. Local aliases
and nested fallbacks work; cyclic or missing values use the consuming fallback
or produce a diagnostic. Resolved lengths still pass through native numeric
validation, and custom properties are never sent as host style fields.
Inline variables inherit through the HTML/SVG ancestor tree. Local
declarations shadow ancestors, siblings remain isolated, and inherited aliases
retain their already-computed parent value. `initial` blocks inheritance;
`inherit`/`unset` retain the parent value. Reactive parent changes update
descendants, including newly created loop rows and reinserted conditional
branches. Authored, reactive, and forwarded style layers share the same local
variable environment; removing an override restores the underlying declaration.
Document-level variables in rendered `<style>` blocks are also transported:
`:root`, `html`, and their `.dark`/`.light` appearance variants (including bare
`.dark`/`.light`). Native appearance selects the variant. Source order,
specificity, `!important`, and simple `prefers-color-scheme` media conditions
are respected; aliases compute at the document scope before inheritance.
Inline variables on `<html>` participate in that document cascade; variables
on transparent `<body>`/`<main>` wrappers retain their separate inherited scope
without introducing extra native layout views.
Scoped selectors, cascade layers, and other media conditions are not yet
implemented and produce `unsupported-theme-rule` diagnostics when they contain
custom properties. External stylesheets are not loaded by this translator.
Calls to
the standalone style parser without an inheritance context still diagnose
unconsumed declarations. Variable substitution is bounded to 64 dependency
levels and 64 KiB per expanded value; escaped variable names are not supported.

Shared component props and emitted events go through the signals host:
`useReactiveProp` observes native prop updates without a browser
`MutationObserver`, and `defineEmits` delivers payloads through the native
ownership tree. Named models, independent instances, and conditional remounts
are covered by the native runtime tests.

Shared `Dialog` and `Drawer` present native Modal roots through the overlay
adapter. The DOM-free tests cover controlled visibility, top-layer dismissal,
reopening, and removal while open. Distinct backdrop/back policies require the
host's dismissal reason; older hosts without it reject ambiguous requests and
warn. Native refs expose asynchronous `focus({ mode: 'keyboard' | 'accessibility' })`
and `measure()` operations when the host advertises `viewFocus` and `viewMeasure`.
Measurement returns screen-viewport bounds and viewport dimensions in logical
`points` (iOS) or `dp` (Android), not browser pixels. Removed views and unavailable
capabilities reject explicitly. Newly opened top-level Dialog/Drawer layers
focus their initial target, autofocus control, or first enabled control;
revealing an existing underlying layer leaves opener restoration to Craft.
The host contracts are implemented on Craft main under
[craft#373](https://github.com/craft-native/craft/issues/373), but no released
Craft version floor has been verified for this integration.

Tooltip placement now accepts asynchronous native measurements as well as DOM
bounds, sharing the existing flip/clamp math and discarding stale replies.
The overlay adapter also accepts `modal: false` for a native Modal root when
`craft.capabilities.viewNonModalPresentation` is true (Craft
[`42e58f26`](https://github.com/craft-native/craft/commit/42e58f26), unreleased at
integration). `viewReparent`, `viewFocus` or `viewMeasure` alone are insufficient.
Unsupported hosts reject the stack change before making any presentation changes;
STX does not fall back to a blocking modal.

For this low-level adapter, pass a mounted `data-native="Modal"` root to
`stx.overlays.open(id, { root, modal: false, onBackdrop, onEscape })`.
The host promotes that same native view outside clipping ancestors while STX
retains logical ownership. Supply absolute viewport positioning and dimensions;
the adapter does not calculate anchor placement. Non-modal layers do not move
initial focus. An `onBackdrop` callback opts into outside-tap consumption and
dismissal; without it, outside touches pass through. Only the top layer handles
close requests, and denied requests reassert visibility.

Shared `Tooltip` and `Popover` now use this adapter when both `viewMeasure` and
`viewNonModalPresentation` are advertised. Tooltip's trigger toggles on native
press; PopoverButton toggles its own PopoverPanel. Back/escape or an outside tap
dismisses only the top popup. Panel identity, child state and logical ownership
are preserved across closing/reopening; no browser-body portal or native
cross-parent move is used. Missing capabilities produce a warning and leave the
popup closed, rather than silently substituting a blocking modal.

Placement uses viewport measurements and shared flip/clamp math. While open,
STX subscribes to `onLayout` on the anchor, panel and their logical ancestors.
Notifications invalidate pending bounds and request a fresh viewport measurement;
their parent-relative coordinates are never used directly for positioning.
Bursts are coalesced, with at most one measurement cycle in flight. Serial
250 ms sampling remains for scroll/transform-only changes (not reported by
`onLayout`) and older runtimes, updating only changed coordinates.
Closing, disabling Tooltip, or removing the component cancels subscriptions,
the timer and pending replies. Native tooltip arrows are hidden; browser arrows,
hover/focus behavior and portals are unchanged. This is not frame-synchronous
tracking during scrolling. Maintained iOS/Android visual and accessibility
validation, including clipping and touch routing, remains outstanding under
[#2089](https://github.com/stacksjs/stx/issues/2089).

Native bundles embed the shared component helper-module registry before setup.
They do not rely on the browser's external script loader; helper modules shared
by multiple component instances are evaluated once per screen context.

Shared `Form` uses host-owned control collection on native, not DOM FormData.
Named text/picker values, checked checkbox values, and hidden fields are collected;
disabled and unchecked fields are omitted. A submit button triggers validation
and emits `submit(values, helpers)` or `error(errors)`. Use a bare handler such as
`@submit="save"` to receive both arguments; inline `$event` remains the first
payload. Required/custom rules and change/blur validation use the same component
on web and native. `helpers.resetForm()` or a reset button restores form state
and bound control models; callers can cancel the reset event.

Local native `FormData` collection does not require the files capability.
Multipart uploads still do. Native form support currently covers nested controls,
not external `form="id"` association, disabled fieldsets, file inputs, or implicit
keyboard submission. Tests exercise the actual shared Form, TextInput, Checkbox,
and Button files in a browser and the maintained DOM-free native testing kit;
they are not simulator or pixel-parity certification.

Labels retain their interactive children. HTML checkbox inputs translate to
native Checkbox nodes, with checked state separate from their form value;
hidden inputs retain their metadata without becoming visible text fields.
Radio inputs currently report `unsupported-control` instead of pretending to
be text inputs. Radio grouping and selection still need a native adapter.

Native accessibility transport maps `aria-label`, `role`, and `aria-valuetext`
to `accessibilityLabel`, `accessibilityRole`, and `accessibilityValue`.
Boolean `aria-checked`, `aria-disabled`, and `aria-selected` populate
`accessibilityState`. Explicit native properties take precedence; state overrides
merge per key. This applies to initial compilation, reactive attribute changes,
removal, and dynamically created rows. Authored attributes remain separate from
these generated transport fields, so removing an override restores its ARIA
fallback rather than retaining stale native state.

A box with an `aria-label` that holds a control is a named group on iOS:
`<div role="group" aria-label="Pages">` around a row of buttons, or a
`<section aria-label="Sign in">` around a form. VoiceOver says the name on the
way in and still reaches every control inside. This needs Craft 0.0.505 or
later: an older iOS host makes the box a single stop and hides what it holds.
A labelled box that holds only text or pictures is one stop, read by its
label, and `role="list"` makes a box a group whatever it holds.

This is not full accessible-name computation: `label for`, `aria-labelledby`,
screen-reader-only content, mixed checked state, and `aria-hidden` subtree
semantics still need additional support. ARIA disabled state describes a control;
use `disabled` to disable its interaction. Verify actual VoiceOver/TalkBack
behavior on maintained hosts before treating a control as accessibility-complete.

Explicit CSS flex containers (`flex`, `inline-flex`, or inline `display: flex`
and `display: inline-flex`) use the CSS default row direction on native too.
The default is resolved after class, inline, reactive, and appearance layers:
an explicit direction such as `flex-col` still wins. Removing the flex display
removes its inferred direction. Plain native views without an authored flex
display retain the host stack default.

A browser preview verifies HTML and browser behavior. Check the compiled native
bundle's bindings and events, then validate the same route, data and interactions
with the maintained Craft hosts. Native screens and their imported client code
ship in the application bundle: changing them requires a new app build. API data
can refresh independently. A native app is not automatically updated by deploying
the website.

### Checkbox and Switch compatibility

Native Checkbox/Switch resolution is selected per usage, after explicit imports
and screen-owned overrides:

| Usage | Default source |
| --- | --- |
| `checked`, `:checked`, or `@change` | Shared component (when installed) |
| `value` / `:value` alone, `@value-change`, or no API marker | Native primitive |
| Both `checked` and `@value-change` | Native primitive; the legacy event takes precedence |

The shared `@change` payload is a boolean. The primitive `@value-change` payload
has a `.value` field. A shared Checkbox's `value="accepted"` is its form
submission value when paired with `checked`; it never becomes checked state.
False or empty checked values still select the shared API. Browser resolution
is unchanged. Both APIs can coexist on one native screen without aliasing their
state or changing each other's resolution.

Explicit imports select exactly the requested source. Conventional app/plugin
components precede the primitive fallback for shared usage; existing
screen-local/configured overrides still win for either API. If no shared
implementation is installed, the primitive remains the final fallback.

### Platform controls from shared components

#### Controls on a Mac

On Craft's AppKit host (`craft.platform === 'macos'`) the shared `Button` is the host's push button, an NSButton, on every variant: its words are `title` (the `label`, `title` or `text` prop, all live, or the slot's text), its glyph `symbol`, and a caller's `class` font size and `style` colour land on the button itself. A written `variant` of `primary`, `danger`, `ghost` or `toolbar` asks the host for its default, destructive, borderless or toolbar button; anything else, and no variant at all, is the plain push button. `loading` disables it, since an NSButton has no spinner. A phone keeps the filled pressable. Which host a screen runs on is known only on the device, so the component carries both and keeps one; what the caller wrote on the tag reaches whichever is kept.

`Select` feeds the picker its choices as `options` as well as `items`, which is the name the AppKit host's NSPopUpButton reads. With `variant="mac"` a `Select` is as wide as its longest choice, a `TextInput` and a `PasswordInput` are AppKit's fields at 22pt and 13pt (170pt wide unless `className` says otherwise, the secure one without a reveal button), a `Checkbox` and a `Switch` set their labels at 13pt, and a `SegmentedControl` draws 24pt segments. The shared `SegmentedControl` is drawn from views on every host. `NativeSegmentedControl`, `Slider` and `DatePicker` are the AppKit host's own NSSegmentedControl, NSSlider and NSDatePicker.

#### Moving a map's camera

A `<Map>` ref moves the native map, as a web map's does, when the host advertises `mapCamera` (`craft.capabilities.mapCamera`): Craft's iOS and Android hosts, and its macOS host when built with `maps: true`. Each call resolves `true` once the host has started the move.

```html
<script client>
const map = useRef('map')
function show(place) {
  map().flyTo({ center: [place.lng, place.lat], zoom: 14, duration: 800 })
}
</script>
<Map x-ref="map" fitToBounds @region-change-complete="moved($event)"> … </Map>
```

- `flyTo({ center, zoom | span, pitch, heading, duration })`: `center` is `{ latitude, longitude }` or `[longitude, latitude]`, `zoom` the web map zoom level, `duration` milliseconds (0 jumps).
- `fitBounds(bounds, { padding, duration })`: `{ north, south, east, west }` or `[[west, south], [east, north]]`.
- `animateCamera({ center, distance, pitch, heading }, { duration })`: `distance` in metres.

A new move replaces the one under way, a person's gesture stops it, and the map reports `onRegionChangeComplete` once, at its end, with `source: 'api'` (a person's own moves say `source: 'user'`). With the system's reduce-motion setting on, moves jump. Setting `animated` on the map animates a `region` change or the fit; without it a `region` change jumps, as before. Arguments outside the world, a negative duration or half a bounding box are refused with `INVALID_ARGUMENT` before anything reaches the host; a host without `mapCamera` refuses with `UNSUPPORTED`.

A `<Map>` also takes `styleUrl`, `vectorTiles` and `requestHeaders` for a vector basemap and authenticated tiles, and reports source problems through `@error`; see Craft's native guide for which hosts draw vector tiles.

#### Suggestions under a text field

A one-line `TextInput` with `:suggestions` shows them in a native list anchored under the field on Craft's macOS, iOS and Android hosts. The screen supplies the rows; the host shows them, moves the highlight with the arrow keys, picks with Return or a tap, and closes with Escape, while the field keeps focus.

```html
<script client>
const query = state('')
const results = state([])
const searching = state(false)
async function search(event) {
  searching.set(true)
  results.set(await geocoder.suggest(event.text)) // [{ id, title, subtitle?, icon? }]
  searching.set(false)
}
function pick(event) { query.set(results().find(row => String(row.id) === event.id)?.title ?? query()) }
</script>
<TextInput x-model="query" @input="search($event)" :suggestions="results()" :suggestionsLoading="searching()"
  suggestionsEmptyText="No matches" @suggestion-select="pick($event)" @suggestions-dismiss="results.set([])" />
```

`@suggestion-highlight` receives `{ id, index }`, `@suggestion-select` `{ id, index, title }` (a number id arrives as its text) and `@suggestions-dismiss` nothing. `suggestionsMaxHeight` caps the list's height (320 by default). A picked or dismissed list stays closed until the next edit, so writing the picked title back into the field does not reopen it. A field without `suggestions` is unchanged.

#### TextInput resolution and event compatibility

Native `TextInput` uses the installed shared implementation for
`v-model:value` (including `.lazy`, `.trim`, and `.number`) or `@update:value`,
provided the invocation has no `@input` listener. Plain value bindings and
calls with `@input` keep the native primitive: existing handlers may read
`$event.text`, whereas shared `@input` emits the model value. Mixed calls are
not guessed from handler code. Explicitly import the shared TextInput when
using both a model and its value-shaped `@input` API.

Explicit imports and screen-local overrides still win. The native primitive
remains a fallback if no shared implementation is installed. Both contracts
can coexist on one screen, and browser resolution is unchanged.

Compiled for a native host, the shared components draw the platform's own
controls and its iOS look, while their web markup stays exactly as it was:

| Component | Native rendering |
| --- | --- |
| `TextInput`, `EmailInput`, `PasswordInput` | 48pt filled field, 17pt text, `#8e8e93` placeholder, system-red outline when invalid; the keyboard, autofill hint and secure entry come from the field's type (below). PasswordInput's reveal button flips secure entry in place. |
| `Button` | Filled app accent (`primary`), grey-filled tinted (`secondary`), outlined, plain tinted (`ghost`) or app danger (`danger`), at 28/34/44/50/56pt for xs–xl, dimmed while pressed and while disabled; `loading` shows a native ActivityIndicator. |
| `Switch` | The platform switch (UISwitch, Android's Switch) at the end of its row. |
| `Checkbox` | The native checkbox control, tinted with the app accent. |
| `Select` | The platform picker fed with `items` (no option children; slotted `<option>`s are a web-only spelling). The placeholder leads only while nothing is chosen. |
| `GroupedList`, `GroupedListRow`, `SectionCard`, `ListRow` | iOS inset groups (white / `#1c1c1e`, 10pt corners), hairline system separators, cells that highlight grey while pressed, SF Symbol chevrons. |
| `SegmentedControl` | UIKit's actual UISegmentedControl, or Android's native RadioGroup segments; reactive items, stable values and disabled choices. |
| `Tabs`, `TabList`/`Tab` | A composed translucent track with the selected tab raised; panel/tab semantics are preserved. |
| `Dialog`/`DialogPanel`, `Drawer` | A system page sheet on iOS, with `sheetDetents` (`medium`, `large`) and optional `selectedDetent`. Android sizes its native bottom panel to that detent. `DialogPanel variant="center"` with `animationType="fade"` keeps an alert-like centred card. |

Native control shapes retain their platform dimensions while actionable colors
follow the app's semantic roles (`accent`, `accent-solid`, `accent-ink`, and
the equivalent danger roles). Loading indicators inherit the button's ink.
Clearable TextInput uses the platform clear affordance and commits one empty
edit, including lazy models. NavBar and TabBar declare their native chrome;
FilterChips becomes a horizontal native scroller with selected-state semantics.

These controls require Craft's `nativePlatformControls` capability. New stx
bundles retain their composed segments and clear buttons on installed older
hosts, and keep the existing overlay sheet presentation there. The iOS system
sheet owns its grabber and pan gesture; no imitation grabber is drawn above it.

A component chooses its native markup through `$native`, which is true in a
component's server script and template when it renders for a native host and
false otherwise (it is always declared, so `@if($native)` never throws on the
web):

```html
@if($native)
  <div data-native="Switch" :value="isChecked()" @change="onNativeChange($event)"></div>
@else
  <button role="switch" ...>...</button>
@endif
```

The render cache keys `$native`, so a web and a native render of one
component never share an entry.

Three translations serve web views generally, not only these components:

- **Text fields.** HTML's `type`, `inputmode`, `enterkeyhint`,
  `autocapitalize`, `autocorrect`/`spellcheck`, `readonly` and `disabled` on an
  `<input>` reach the host as `keyboardType`, `secureTextEntry`,
  `returnKeyType`, `autoCapitalize`, `autoCorrect` and `editable`
  (`src/native/text-entry.ts`): `type="email"` brings the email keyboard, no
  capitals and the email autofill hint; a bound `:type` between `password`
  and `text` turns secure entry off and on. A native prop written on the
  element wins.
- **`aria-selected:`, `aria-pressed:`, `aria-checked:`, `aria-expanded:`**
  compile to state layers the host applies while the node's attribute is
  `"true"`, dark variants included.
- **`divide-y`/`divide-x`** and their colour become the leading border of
  every child shown after the first, kept right as children are inserted,
  removed, shown or hidden, and across appearance changes.

`test/native/native-shared-{inputs,controls,lists,sheets}.test.ts` run each
component on the iOS and Android hosts in normal and minified bundles, and
render the same source for the web to show its markup is unchanged.
`native-text-entry.test.ts` and `native-state-layers.test.ts` cover the three
translations. These are protocol tests, not device screenshots.

### Shared-control host validation screen

`examples/shared-controls.stx` explicitly imports the actual shared Button,
Card, TextInput, Checkbox and Switch files. Use this unchanged source in the
browser and in maintained Craft hosts; do not substitute native primitive
templates. From the repository root, a native bundle can be produced with:

```ts
import { compileSharedScreenBundle } from './packages/stx/src/native/compiler/bundle'

await compileSharedScreenBundle('examples/shared-controls.stx', {
  root: process.cwd(),
  outFile: '/tmp/stx-shared-controls.js',
})
```

On each host: type a name, toggle Consent and Alerts, toggle density, hide and
restore the controls, and switch system appearance in both directions. The
status must retain all three values through remount. Check horizontal
checkbox/switch alignment, field padding and rounded corners, card corners,
labels and dark-mode contrast. Density changes must reverse without stale
styles. Record host commit/version, device/OS, screenshots and observed failures.

`test/native/shared-controls-example.test.ts` runs these actions against the
native protocol harness and browser runtime, in normal and minified builds.
Those tests validate interactions and style transport, **not device layout or
visual parity**. Overlay presentation requires separate host validation.

### Compile the same screen for the browser

`compileBrowserScreen` uses the same component pipeline, view descriptors,
binding manifest and signals host as `compileNativeBundle`. Its browser renderer
creates semantic HTML controls and SVG, applies the same versioned mutations and
normalizes edits and gestures into the same events. It does not display a native
app inside a web view.

```ts
import { renderBrowserScreen } from '@stacksjs/stx/native'

const html = await renderBrowserScreen({
  root: process.cwd(),
  source: 'resources/components/screens/Today.stx',
  screen: 'Today',
  app: 'resources/mobile-app.ts',
  browser: {
    screen: 'Today', container: '#screen', appURL: '/m',
    routes: { '/m': 'Today' },
    platformModule: 'craft-native/browser',
    platformOptions: { namespace: 'training', tokenKey: 'auth_token' },
    icons: {}, // Supply the Iconify bodies used by the application.
  },
})
```

Embed the returned HTML as trusted compiler output in a server component. The
framework marks the bundle as opaque so the outer stx page does not compile it
again. Compilation is deduplicated and cached against all template and imported
module inputs. `compileBrowserScreen` returns the code and dependencies for build
tools that manage assets themselves.

Craft’s browser platform implements storage, dialogs, files, sharing and media
using browser APIs. Supply one route registry to the browser and both native
hosts; route adapters should contain no duplicated screen state or markup. Test
nested keyed rows, conditional branches, controls, navigation, account changes
and supported services on each renderer. Device-only capabilities remain absent
in the browser and must be gated by capability checks.

### Authoring without Swift

Application screens, state, handlers and imported functions stay in STX and typed
TypeScript. `compileNativeBundle` emits JavaScript and native IR. Craft owns and
publishes the platform shells; an application should not copy or edit the reference
renderers under `packages/stx/src/native/renderers/`.

For Stacks, `config/mobile.ts` controls native capabilities and shell behavior,
and `buddy build:ios` generates the Xcode project under
`storage/framework/mobile/ios`. Its Swift is ignored build output. Xcode Cloud
can retain the project metadata and restore Swift from locked packages using the
generated post-clone hook. Simulator shells and mutation validation also come
from packages, through the Bun-only `@stacksjs/mobile/testing` entrypoint:

```ts
import { createNativeMutationValidator } from '@stacksjs/mobile/testing'

const validator = createNativeMutationValidator() // macOS + swiftc
try {
  const result = validator.validate(capturedBridgeMessages)
  if (result.exitCode !== 0) throw new Error(result.stdout + result.stderr)
}
finally {
  validator.dispose()
}
```

`capturedBridgeMessages` are the `RENDER` and versioned `MUTATE` messages emitted
by a compiled screen (other message types are ignored). This tests the same
mutation validation code the Craft host runs, without embedding Swift in the
application test suite. UIKit rendering still requires simulator or device tests.

Craft applications can import the same tools from `craft-native/ios` directly.
New native features belong in Craft's shared host with a typed bridge API; screens
consume that API rather than forking a shell. See
[Craft's mobile architecture](https://github.com/craft-native/craft/blob/main/docs/architecture/mobile.md)
for the test host and source restoration contracts.

```bash
stx native compile ./src/Screen.stx --format bundle --output ./native-screen.js [--minify]
```

The bundle is what Craft's native iOS renderer evaluates: a WebView-free app (`craft ios init MyApp --renderer native`, then `craft ios build --native-bundle ./native-screen.js`), or the native screens of a hybrid app (`nativeScreens` and `nativeBundle` in Craft's config). Without `--format bundle` the command renders the template through stx, including server directives, components, and slots, then prints the translated IR as JSON.

Native hydration uses the same stx signals runtime as browser pages. The compiler supplies its binding manifest and pre-resolved native node handles directly, so the runtime does not query or walk the native view hierarchy.

The maintained iOS host lives in Craft. It creates UIKit views and lays them
out with Craft's native flex engine; the Swift and Kotlin files shipped in
`packages/stx/src/native/renderers/` are reference renderers, not the host used
for the simulator proof below.

From code, for a build tool such as Stacks' `buddy build:ios`:

```ts
import { compileNativeBundle } from '@stacksjs/stx/native'

const { outFile, diagnostics } = await compileNativeBundle({
  screens: { Today: 'resources/native/Today.stx' }, // relative to root
  initialScreen: 'Today',
  minify: true,
  outFile: 'storage/framework/native/native-screen.js', // optional; relative to root
  root: process.cwd(),
})
for (const d of diagnostics) console.warn(d.message) // unknown icons and classes
```

To bundle multiple screens, name them in `native.config.json` (paths relative to the file; `--config <file>` picks another):

```json
{
  "initialScreen": "home",
  "screens": {
    "home": "src/screens/Home.stx",
    "details": "src/screens/Details.stx"
  }
}
```

Run `stx native compile --format bundle --output ./native-screen.js` without an input file. The single-file command above remains unchanged for projects without `screens`. Each screen's `<script>` gets its own JavaScriptCore context when opened by a navigation-capable Craft host. Use `craft.navigation.push('details', { id: 7 })`, `craft.navigation.replace('home')`, or `craft.navigation.back()` in a screen script, and `craft.navigation.open('/m/workout/42')` to open a path of a hybrid app (the host shows its native screen, or the web view at that path); the destination reads `craft.route.name` and `craft.route.params`. Unknown screen names and non-object parameters fail before a navigation message is sent.

A screen that must not be taken out of its stack while it works (an upload that leaving would cancel, a session whose close saves or discards what it holds) sets `craft.navigation.setOptions({ preventRemove: true })` (Craft 0.0.539 and later). Nothing then removes it: not Back in any form, its own `navigation.back()`, a tab tapped again, `popToRoot()`, a replace, an open that would pop to another screen, nor a cover's own close button. Each refusal reaches `craft.navigation.onRemoveBlocked(({ id, action }) => ...)`, with `action` one of `back`, `popToRoot`, `tabReselect`, `replace`, `open` or `closeCover`; the screen does what it must and lets it happen with `craft.navigation.proceed(id)`. Only the latest refusal can be carried through, and none from before the option was cleared. In tests, `mountNativeScreen` refuses as Craft does: `phone.hostRemoves('closeCover')` stands in for the host's own close, Back or tab, `phone.refused` lists what was refused, and a cover closed by its button shows in `phone.moves` as `'close'`. Mount a cover's screen with `{ cover: true }`: its own `navigation.back()` then closes the cover, refused as `closeCover`, as on the device.

With Craft 0.0.225 or newer, `craft.navigation.replace('/m/claim?kind=club&slug=rappid')` finishes a flow and opens its canonical destination in one native operation. The host closes the current screen and reuses an existing destination when available. Put URL parameters in the query string; the second parameter object belongs to screen-name navigation. This avoids sending a second navigation message from a screen that has already closed.

The maintained-host navigation gate is in Craft, not in the reference renderers:

```bash
# From a sibling Craft checkout, with this stx checkout as the compiler.
STX_CLI=/absolute/path/to/stx/packages/stx/bin/cli.ts \
  bun packages/ios/scripts/test-native-navigation.ts
STX_CLI=/absolute/path/to/stx/packages/stx/bin/cli.ts \
  bun packages/android/scripts/test-native-navigation.ts
```

Both scripts compile the same multi-screen bundle and exercise native route
parameters, push/replace/back, retained controls, keyed rows, lifecycle
cleanup, and the absence of `WKWebView`/`WebView`. Add `--prepare-only` when a
simulator or emulator is not available; it still proves bundle generation,
route selection, and project wiring. The iOS command requires Xcode and a
bootable simulator. The Android command requires the Android SDK, Gradle and a
bootable emulator. A host build failure is not evidence that STX fell back to a
WebView; inspect the generated host error instead.

Inside a native screen's `<script>`, the JavaScriptCore bridge exposes `craft.device.getInfo()`, `craft.clipboard.write(text)`, `craft.clipboard.read()`, `craft.haptic(style)`, and high-level `craft.haptics.impact(style)`, `.notification(type)`, `.selection()` and `.prepare(kind)`. Calls return promises. Rejections retain a `code` such as `CAPABILITY_DISABLED` or `INVALID_ARGUMENT`. The generated app must enable haptics and clipboard in its Craft config before those capabilities perform work.

`craft.permissions` preserves existing host implementations, including methods
on their prototype and their original receiver. Missing `check`, `request` and
`openSettings` methods are supplied independently of push being enabled. STX's
fallback only knows `check('notifications')`, `request('notifications')` and
notification settings when the host advertises `push`; these use the existing
Push bridge. Other fallback permission questions reject with
`code: 'PERMISSION_UNSUPPORTED'`, including notifications when push is absent.
They do not return a guessed `'undetermined'`, send an unimplemented Permissions
request, or pretend that a permission prompt appeared. A real host method's
answers and errors pass through unchanged.

Handle unsupported checks separately from a real `'denied'` or `'undetermined'`
answer. For example, disable a permission-dependent feature and show that the
current app build cannot check its permission; do not interpret the rejection
as permission to start it. This adapter does not implement location, camera or
microphone permission checks in Craft.

Haptics are feedback, never an outcome, so every haptics call resolves: none of `craft.haptic`, `craft.haptics.impact`, `.notification`, `.selection` or `.prepare` rejects, whatever the host answers (`UNSUPPORTED`, `CAPABILITY_DISABLED`, an unknown action, a timeout). A screen calls them without `?.catch?.(() => {})`. `notification('success' | 'warning' | 'error')` and `selection()` play the host's own notification and selection haptics (`UINotificationFeedbackGenerator` and `UISelectionFeedbackGenerator` on Craft iOS); a host that answers `UNKNOWN_ACTION` gets the impact they used to be (light, medium or heavy for a notification, soft for a selection) and is not asked again. `prepare(kind)` warms the engine before a haptic that has to land at once (a timer's last second).

```html
<script>
async function done() {
  await save()
  craft.haptics.notification('success') // no catch needed
}
</script>
```

`craft.session` is the signed-in account, as Craft keeps it in secure storage (Craft's `docs/api/mobile/session.md`). `token()` reads it now, `key` names the secure-storage key (the host's `sessionTokenKey`, `auth.token` unless the app says otherwise), and `onChange((token, previous) => …)` runs once per change, whichever screen, the page or a native sign-in wrote it, after storage already holds the new token. It returns the unsubscribe. A screen that keeps one account's data resets on it rather than comparing snapshots on every change:

```html
<script>
let account = craft.session.token()
onMount(() => craft.session.onChange((token) => {
  if (token === account) return
  account = token
  rows.set([])
  if (token) load()
}))
</script>
```

A host older than Craft 0.0.245 never sends the change, so `onChange` stays silent there; `token()` still reads secure storage.

#### Signing in and calling your API

`@stacksjs/stx/native/session` has the three helpers a native app needs to sign in and call its own HTTP API, so the token handling is not copied into every app:

- `nativeCraft()` is the bridge, typed; outside a native screen it throws a `NativeUnavailableError` that says so, rather than `craft is not defined`.
- `keychainSession({ namespace })` keeps the session in the keychain (`craft.secureStorage`) as `<namespace>.session`, so it survives a restart, and writes its token where `craft.session` keeps the account's token, so the page and every other screen share the sign-in. `get()`, `token()`, `set(session)`, `clear()`, and `onChange(listener)`, which also hears a sign-in or sign-out made elsewhere.
- `nativeApi({ baseUrl, session, refresh, onUnauthorized })` answers `get/post/put/patch/delete` that attach `Authorization: Bearer <token>`, send and parse JSON, take `query`, `headers` and an `AbortSignal`, and throw `NativeApiError` (`status`, `kind: 'http' | 'network' | 'unauthorized'`, the parsed `body`). On a 401 it calls `refresh` once (concurrent 401s share it), stores and retries with the session it answers, and otherwise calls `onUnauthorized` before throwing. A request with the token is sent without cookies (`credentials: 'omit'`), since the Apple hosts keep the ones a sign-in sets and a server that checks cookie-bearing writes for CSRF would refuse it.
- `nativeApi({ csrf: '/csrf-token' })` is for a server that checks writes without a token too, as Stacks does: before one (signing in, answering a two-factor code) it fetches `{ token }` from that path and sends it back in the `X-CSRF-Token` header and cookie. In a Stacks app the path is `route.get('/csrf-token', 'Actions/Auth/CsrfTokenAction')`. `{ path, header, cookie }` renames them.

Nothing touches the bridge until the first read or request, so a shared module can create both at import time:

```ts
// functions/api.ts
import { keychainSession, nativeApi } from '@stacksjs/stx/native/session'

export const session = keychainSession<{ token: string, refreshToken: string, user: { name: string } }>({ namespace: 'mapshq' })

export const api = nativeApi({
  baseUrl: 'https://api.mapshq.com/v1',
  session,
  refresh: async current => current?.refreshToken
    ? api.post('/auth/refresh', { refreshToken: current.refreshToken }, { anonymous: true })
    : null,
  onUnauthorized: () => session.clear(),
})
```

```html
<!-- screens/SignIn.stx -->
<script>
import { api, session } from '../functions/api'

const email = state('')
const password = state('')
const error = state('')
const busy = state(false)

async function signIn() {
  busy.set(true)
  error.set('')
  try {
    const answer = await api.post('/auth/login', { email: email(), password: password() }, { anonymous: true })
    await session.set(answer)
    craft.navigation.replace('Dashboard')
  }
  catch (e) {
    error.set(e.status === 422 ? 'Check your email and password.' : 'Could not sign in. Try again.')
  }
  finally {
    busy.set(false)
  }
}

onMount(async () => {
  if (await session.get()) craft.navigation.replace('Dashboard')
})
</script>

<View class="gap-3 p-4">
  <TextInput v-model:value="email" label="Email" autocomplete="email" />
  <PasswordInput v-model:value="password" label="Password" />
  <Text :if="error()" class="text-danger">{{ error() }}</Text>
  <Button label="Sign in" :loading="busy()" @click="signIn" />
</View>
```

To test code built on them without a device, `createTestCraft({ keychain })` from `@stacksjs/stx/native/testing` is the keychain and `craft.session` in memory: `install()` puts it on `globalThis.craft` (and returns the undo), `keychain` is what was persisted (hand the same record to a second fake to simulate a restart), and `setSessionToken(token)` is a sign-in or sign-out made elsewhere. Pass `nativeApi` a `fetch` to answer requests from a table.

`craft.updater` is in-app updates of a directly distributed Mac app, answered by the `Updater` module of Craft's AppKit host. `status()`, `check()` and `install()` each resolve to the status (`NativeUpdateStatus`: `currentVersion`, `state`, `selfUpdating`, and from `available` on the update's `version`, with `progress` from 0 to 1 while `downloading`); `relaunch()` quits and starts the installed version; `onChange(status => …)` hears every change of state or progress in every window (the host's `craftUpdaterChange` event) and returns the unsubscribe. `check()` and `install()` never reject: a failure is `state: 'error'`, and an app that cannot update (no `updates` in its config, a Mac App Store build, a host with no `Updater` module) answers `state: 'unavailable'` with `selfUpdating: false`, so a screen draws from the status alone. It is absent on a phone. `<SettingsUpdateRow>` in `@stacksjs/components` draws the row from that status.

```html
<script client>
const status = state(null)
onMount(async () => {
  if (!craft.updater) return
  onDestroy(craft.updater.onChange(next => status.set(next)))
  status.set(await craft.updater.status())
})
</script>
```

When the host advertises the `fetch` capability (Craft's iOS host does), the bundle installs a global `fetch` with the common subset: `method`, `headers`, a string `body`, and a response with `ok`, `status`, `statusText`, `url`, `headers.get()`, `text()` and `json()`. The host performs the request under the same request deadline as the other capabilities; transport failures reject with a `TypeError` carrying a `code`. Set a signal from a promise continuation to update native bindings, exactly as on the web.

### Reactive templates

Native screens use the ordinary stx signal primitives. A binding effect runs when a signal it reads changes; there is no second native-only redraw or reactivity model.

Shared TypeScript helpers imported by the native app lifecycle may import runtime
functions such as `state`, `derived` and `effect` from `@stacksjs/stx` or `stx`.
The native bundler forwards those functions to the host's existing runtime,
sharing its signal graph instead of loading server rendering and filesystem
modules. Keep initialization inside the app module's default lifecycle function:
its imports are evaluated before the host starts the runtime. Screen client
scripts continue to use their usual auto-imports.

```stx
<script client lang="ts">
import { sportStyle } from '../functions/mobile'
const saved = craft.storage.getSync('today')   // in the very first frame
const sessions = state(saved?.sessions ?? [])
const error = state('')
function open(id: string) { craft.navigation.push('Session', { id }) }
</script>

<ScrollView>
  <Text :if="!sessions.length && !error">Loading…</Text>
  <Text :else-if="error" class="text-rose-300" :text="error" />
  <View :for="(s, i) in sessions" :key="s.id" @click="open(s.id)" :class="s.done ? 'bg-emerald-500/10' : 'bg-slate-800'">
    <Icon :class="sportStyle(s.type).icon" class="w-5 h-5 text-white" />
    <Text :text="(i + 1) + '. ' + s.title" />
  </View>
</ScrollView>
```

- **Directives:** `:if` / `:else-if` / `:else`, `:for="item in list"` / `"(item, index) in list"` (arrays, numbers, objects), `:show`, `:key`, `:text`, and stx's `@if … @elseif … @else … @endif` and `@foreach (list as item) … @endforeach`.
- **Dynamic classes and styles:** `:class` takes a string, an array or `{ class: condition }` and is converted to native style at runtime with the same Headwind table the compiler uses (`dark:` variants follow the host's appearance). `:style` takes an object or CSS text.
- **Grid styles:** maintained Craft hosts accept `display: 'grid'` with `gridColumns` or `gridTemplateColumns` (including `repeat(N, ...)`) and an optional numeric `gridAutoRows`.
- **Handlers** use normal stx event attributes such as `@click="select(day)"`; the native host maps click to `onPress`. `$event` is the native event. Inside a `:for`, handlers see that row's variables.
- **Modal lifecycle:** native `<Modal>` supports `@show`, `@dismiss`, and `@request-close` handlers. On `<Modal>`, `@show` is a lifecycle event. On ordinary elements, `@show` controls visibility.
- Use `@dismiss-complete` for work that must wait until the host releases the presented layer, such as opening a replacement sheet. The event fires once for a completed dismissal and requires a host that implements `onDismissComplete`. The browser-native renderer and native testing harness also deliver it.
- Native lifecycle handlers are registered before the first bridge render, so maintained hosts receive handler IDs immediately; Android back handling therefore reaches `@request-close` even on the first modal presentation.
- **Native boolean props** retain explicit false values. For example, `<TextInput :editable="false" />` compiles with `editable: false` instead of applying HTML's attribute-removal semantics.
- **Scripts** are TypeScript and may import from the project; each screen is bundled with `Bun.build`. Pass `--minify` for a smaller bundle.
- **Icons:** `<Icon symbol="sun.max" />`, `<Icon name="sun" />` or `<Icon class="i-lucide-sun w-5 h-5 text-amber-400" />` draw SF Symbols. `src/native/compiler/icons.ts` maps names by collection: Lucide uses its existing table, and `hugeicons:workout-run` / `i-hugeicons-workout-run` maps to `figure.run`. Installing an Iconify collection does not automatically add native symbol mappings. Unmapped names use `questionmark.square.dashed` and appear as `unknown-icon` in compiler diagnostics, including layout chrome removed from the screen tree. Reactive class/name changes also warn at runtime with the node and icon name; repeated style refreshes do not repeat the same warning. Use an explicit native `symbol` or add the collection/name to the mapping table. A deliberate Lucide `circle` remains a circle; web Iconify rendering is unchanged.
- **Shared DialogPanel:** native content uses a full-size normal-flow wrapper so UIKit can reparent it into a page sheet without losing its children. The default panel remains bottom-aligned; `variant="center"` remains centered. The same shared source keeps its existing browser markup. The maintained [portability checks](../proposals/shared-controls-device-validation.md) cover sheet opening, nested dismissal, Drawer, popups/tabs and shared control density on an actual iOS host; protocol checks cover iOS/Android and normal/minified bundles. Image fit/position integration requires Craft 0.0.396+ and a regenerated shell; unsupported pixel/edge offsets remain diagnosed. See the [Image compatibility selection](../proposals/native-component-resolution-audit.md#image-resolution-batch-unreleased-after-v02754) before migrating legacy builtin or source/resizeMode callers.
- **Sticky headers and scroll targets:** `<ScrollView stickyHeaderIndices={[0]} scrollTarget={target}>` keeps the first child at the top once scrolled to (as in React Native), and scrolls the view whose `testID` is `target.id` to the top, below that header, whenever `target` changes (`{ id, key, animated }`; a new `key` scrolls again). Craft's iOS host draws both.
- **Navigation bar:** `craft.navigation.setOptions({ title, largeTitle, hidden, backTitle, rightButtons: [{ id, symbol, onPress }] })`, with taps also delivered to `craft.navigation.onButton(cb)`. A button may carry `menu: [{ id, title, symbol, open, onPress }]` instead: it then opens a native menu, and choosing an item runs that item's `onPress` or opens its `open` path and reaches `onButton` with the item's id. In `setChrome`, a choice is left out on the screen it opens.

Template bindings are carried in stx's binding manifest and evaluated by the shared signals runtime against the screen setup scope.

### Lists

Use the ordinary signal-driven `:for` directive for dynamic native lists. The
old native-only `FlatList` template expansion (`data={...}`, `keyExtractor`,
and `listRole`) belonged to the retired redraw runtime and is not part of the
shared-runtime contract. `FlatList` remains a renderer primitive, but automatic
row recycling is currently unsupported and should not be inferred from IR
translation alone. The compiler emits an `unsupported-list-prop` diagnostic when
one of those legacy row-template props is present, so a native build cannot
silently ship a list with no rows. Use a keyed `:for` inside a `ScrollView` for
portable screens; use a host's documented recycling-list API only when the
selected Craft host is intentionally targeted.

Both renderers support `Modal` visibility and preserve its child subtree, and
support `Slider` value-change events.
The reference iOS renderer does not implement `FlatList`; the maintained Craft
iOS host does use a recycling `UICollectionView`. Automatic `FlatList` template
expansion is still outside the shared-runtime contract, so use `:for` when the
same screen must work across every host.

Wildloop is the maintained real-application integration. Its native bundle is
built from `resources/native.config.json` and currently includes manual
activity, saved confirmation, records, notifications, and leaderboard screens:

```bash
cd /absolute/path/to/wildloop
bun run build:native-screens --debug
bun test tests/unit/native-manual-activity-flow.test.ts \
  tests/unit/native-records-screen.test.ts \
  tests/unit/native-notifications-screen.test.ts \
  tests/unit/native-leaderboard-screen.test.ts
```

Those screens use application-owned components and shared data helpers. The
records, notifications, and leaderboard lists use keyed `:for` rows inside a
`ScrollView`; they retain row identity and event scope but materialize every
row. `FlatList` recycling is therefore an explicit host-specific boundary, not
an implication of translating a `<FlatList>` tag.

The shared-runtime regression also covers a keyed `TextInput`: a reorder moves
the existing native node instead of removing and recreating it, and retains the
containing `ScrollView`, so the host can preserve focus, caret and scroll
position while the row's event scope continues to identify the same item.
`scrollTarget` is the portable explicit scroll command; automatic virtualization
remains host-specific.

### Testing screens

`@stacksjs/stx/native/testing` runs a compiled screen on a fake phone in a vm:
a fake `craft`, and a host that applies the mutation protocol the way Craft's
Swift host does. A test reads the tree the phone would draw, presses what a
person would press, and sees what the screen asked of the network and the host.

```ts
import { expect, it } from 'bun:test'
import { compileNativeBundle } from '@stacksjs/stx/native'
import { mountNativeScreen, status } from '@stacksjs/stx/native/testing'

it('shows today\'s sessions', async () => {
  const { code } = await compileNativeBundle({ root, screens: { Today: 'screens/Today.stx' }, minify: true })
  const phone = mountNativeScreen(code, 'Today', {
    apiBase: 'https://fixture.invalid/api',
    api: path => path === '/today' ? { sessions: [{ title: 'Easy run' }] } : status(404),
    secureStorage: { 'auth.token': 'fixture-token' },
    snapshots: { header: { name: 'Ada' } },
    capabilities: ['haptics'],
  })
  await phone.settle()
  expect(phone.texts()).toContain('Easy run')
  expect(phone.requests).toEqual(['GET /today'])
  phone.press(phone.byTestID('refresh')!)
  await phone.waitFor(() => phone.requests.length === 2, 'the refresh')
})
```

For a screen written inline, `compileNativeScreen(source)` compiles it.

| Option | What it is |
|--------|-----------|
| `api(path, init)` | The API's answer for a path below `apiBase` (or the whole URL): data, `status(code, body)`, `undefined` for a 404, or a promise for an answer still on its way |
| `apiBase`, `requestLabel` | Where the API is; how `requests` records each one (default `GET /path`, ` (guest)` without an `Authorization` header) |
| `snapshots`, `snapshotWrite` | What `craft.snapshots` holds; a write that fails |
| `secureStorage` (or `keychain`), `storage` | The keychain and Craft's app storage |
| `sessionTokenKey`, `sessionEvents` | The keychain key of the signed-in token (default `auth.token`); `false` for a host older than Craft 0.0.245, which sends no `SESSION_CHANGED` |
| `capabilities`, `native(module, method, args)` | What the host says it can do, and its answer to each capability request (throw `{ code }` for an error) |
| `offline()`, `stream(path)` | Airplane mode; the answer to an event-stream request that is refused |
| `platform`, `colorScheme`, `params`, `initialAppState`, `appURL`, `files`, `dialog`, `globals`, `craft` | The phone, the screen's params, the photo picker, sheets, extra globals, and `craft` members to add |

What it returns:

| Member | What it does |
|--------|-------------|
| `all()`, `find(fn)`, `byTestID(id)`, `ofType(type)`, `texts()` | Read the tree |
| `press(node, event?, nativeEvent?)`, `type(node, text)`, `tapBar(id)`, `barButtons()` | Act as the person does |
| `settle(ms?)`, `waitFor(check, description)` | Let the screen catch up: until no request is out and none was answered in the last `ms` |
| `appState(state)`, `background()`, `resume()`, `appear()`, `disappear()`, `newParams(params)`, `appearance(scheme)`, `keepSnapshot(name, value)`, `craftEvent(event, detail)`, `send(type, payload)` | What the host tells the screen |
| `setOnline(online)` | Airplane mode on and off |
| `setSessionToken(token \| null)` | Another context signing in, out or as someone else: the token changes and `craft.session.onChange` hears it. A screen's own `SecureStorage.set/remove` of the token reports it the same way |
| `requests`, `headers`, `natives`, `messages`, `operations()`, `opened`, `replaced`, `moves`, `bars`, `alerts`, `animations`, `streams`, `snapshots`, `secureStorage`, `stored`, `context` | What the screen and host did, and the vm the screen runs in |
| `unmount()`, `ended` | End the screen |

For primary taps (`onPress`, or `onClick`), `press()` models Craft 0.0.426
and later: an authored `onPress` (or `onClick` fallback) on a `Link`,
`TouchableOpacity`, `TouchableHighlight` or `Pressable` owns the action and
navigation. Its `href` or `to` is consulted only when there is no handler.
A handler can open an in-app document or start native authentication without
the host also navigating to its fallback URL. The shared runtime follows an
uncancelled link after its authored callbacks; `preventDefault()` or
`@click.prevent` cancels that default action. Disabled controls,
removed/replaced node references and ended screens stay inert.

Handlerless links request their first nonempty string `href` or `to`, trimmed,
and record that target in `opened` before platform URL handling. Such a tap
does not fabricate a screen-side `Linking.openURL` request. Runtime URL
normalization and cancellation are tested separately through bridge events.

[Craft #442](https://github.com/craft-native/craft/issues/442) changed the host
contract. Earlier hosts opened the link and dropped the handler; applications
must upgrade their actual host as well as the testing kit. A passing simulation
with this contract does not establish that an older installed host is fixed.

Other named events, such as `press(node, 'onPressOut', payload)`, retain their
direct delivery. For deliberate bridge-message injection, use
`send('EVENT', { handlerId, nativeEvent })`.

A screen ends when its test does (an `afterEach` the module registers under
`bun test`), or at `unmount()`, as it does on a phone: its own unmount runs,
then no timer fires, every request fails as with no network, every stream closes
and no message reaches it. An app keeps its own seeding (header or app
snapshots, a signed-in token) in a small wrapper that passes them as options.

### Simulator validation

`examples/buddy-ios` is the reproducible vertical slice. On an iPhone 17 Pro
simulator running iOS 26.5, Craft's `NativeRenderUITests` passed with one native
`UITextField`, one native button, signal-driven text mutations, preserved input
focus, and no `WKWebView` in the hierarchy.

The saved XCTest activity timeline measured the three count updates from the
end of synthesized tap handling (the app had become idle) to the successful
updated-label lookup at 281 ms, 268 ms, and 265 ms: a 268 ms median upper bound.
That number includes XCTest synchronization and accessibility lookup overhead;
it is intentionally not presented as pure JavaScript-to-UIKit bridge latency.

Types for the `craft` object a screen sees (`NativeCraft`, `NativeNavigation`, …) are exported from `@stacksjs/stx/native`.

### Floating actions

Floating actions are the round controls over a screen, above the trailing end
of the tab bar: the map controls in Maps. A screen declares its own with
`<FloatingActions>`; it draws nothing in the screen's layout, follows its
`actions` as they change, and leaves with the screen.

```html
<FloatingActions :actions="[
  { path: '/add', label: 'Add', symbol: 'plus', menu: [{ path: '/workouts/new', title: 'Workout', symbol: 'dumbbell' }] },
  { path: '/messages', label: 'Messages', symbol: 'message.fill', badge: unread() },
]" />
```

Actions read in order, top to bottom. `layout` is `vertical` (the default) or
`horizontal`, which join them in one capsule, or `separate` for a round
control each. On iOS 26 the capsule is a single piece of interactive Liquid
Glass with no dividers, 48 points across and 52 along for each action; pass
filled symbols for the weight the system's own controls have. Each action
keeps its own accessible name, native popup and route. The last action is the
primary one: it alone shows a `badge` (a number past 99 reads `99+`) and it
always opens its `path`; a `menu` belongs to an earlier action. At most three.

An action is drawn in the app's tint, filled where its symbol has a fill, and
announced as selected while it is on. The host does that by itself while the
screen at the action's `path` is showing; `active: true` says it for a mode
the action switched, as Maps' location arrow is blue while tracking:

```html
<FloatingActions :actions="[
  { path: '/map/layers', label: 'Map mode', symbol: 'map.fill' },
  { path: '/map/follow', label: 'Follow me', symbol: 'location', active: following() },
]" />
```

The group has Maps' proportions on iOS: 48 points across, its first and last
symbols at the centres of the capsule's round ends, 55 points from one symbol
to the next.

On a web page there is no host, so the component draws the same group itself:
one capsule fixed at the trailing edge, a control per action, the last one's
badge and a menu of links. A browser has no SF Symbols and a website's paths
are often not the app's, so an action (and a menu choice) can say both:

```html
<FloatingActions class="hidden max-md:flex" :actions="[
  { path: '/m/add', label: 'Add', symbol: 'plus', icon: 'i-lucide-plus', menu: [
    { path: '/m/workouts/new', href: '/workouts/new', title: 'Workout', symbol: 'dumbbell', icon: 'i-lucide-dumbbell' },
  ] },
  { path: '/m/messages', href: '/messages', label: 'Messages', symbol: 'message.fill', icon: 'i-lucide-message-circle', badge: unread() },
]" />
```

`icon` is an icon class and `href` the website's path; a host is sent
neither. Without an `icon` the action is drawn as its name. Its look is one
stylesheet of `:where()` rules, which weigh nothing, so the page's own
classes win: `class` on the group (where it shows, its colour and surface),
`badgeClass` on the badge, `menuClass` on a menu and `activeClass` on an
action whose page is showing. A column's menu opens on its leading side, a
row's above it. The page can also place
and colour it with custom properties on `:root`:

| Property | What it sets | Default |
| --- | --- | --- |
| `--stx-floating-actions-bottom` | distance from the bottom edge; clear a tab bar here | `calc(16px + env(safe-area-inset-bottom))` |
| `--stx-floating-actions-inset-end` | distance from the trailing edge | `16px` |
| `--stx-floating-actions-color` | the symbols | `CanvasText` |
| `--stx-floating-actions-tint` | an action that is on, and the badge | `#007aff` |
| `--stx-floating-actions-background` | the glass | `Canvas` at 78% |
| `--stx-floating-actions-z` | its layer | `40` |

Actions every screen shares go through the app's chrome instead, built by the
same rules with `floatingActions()`:

```ts
import { floatingActions } from '@stacksjs/stx/native'

craft.navigation.setChrome({
  tabAccessory: floatingActions([
    { path: '/add', label: 'Add', symbol: 'plus', menu: addChoices },
    { path: '/messages', label: 'Messages', symbol: 'message.fill', badge: unread },
  ]),
})
```

Shared chrome can also set `titleColor`, which supplies the default for inline
and large navigation titles. A screen's own `setOptions({ titleColor })` takes
precedence, so refreshing an inbox badge or changing the shared appearance
cannot overwrite a branded screen's colour. Set the screen's `titleColor` to
`undefined` to resume the shared colour, or `null` to request the host default.
Removing the chrome restores the host default unless the screen owns a colour.

`floatingActions()` answers the typed `NativeTabAccessory` the host draws:
companions first, then the primary action, with `layout` implying `iconOnly`.
It can be written by hand through `craft.navigation.setOptions` or
`setChrome`. A grouped Craft host is required on iOS/Android; the browser
screen host supports the same option.

```ts
craft.navigation.setChrome({
  tabAccessory: {
    path: '/messages', title: 'Messages', symbol: 'bubble.left', badge: '3',
    layout: 'vertical',
    companions: [{
      path: '/add', title: 'Add', symbol: 'plus',
      menu: [{ path: '/workouts/new', title: 'Workout', symbol: 'dumbbell' }],
    }],
  },
})
```

The capsule floats independently of the tab stacks: grouping adds no tab,
does not narrow the tab bar, and leaves the screen's bottom safe area alone.
Clear it with `tabAccessory: null`, or hide it together with the tab bar
using `tabBarHidden: true`.

#### Beside the tab bar

`layout: 'beside'` is a different shape: ONE round action next to the tab
bar, which **narrows** to make room for it, instead of a group floating above
the bar's trailing end. It is the app's primary action, so it may carry a
`badge` and a `menu` at once; a tap opens the menu when it has one and its
`path` when it does not. It takes exactly one action and no companions.

```ts
craft.navigation.setChrome({
  tabAccessory: floatingActions([
    { path: '/add', label: 'Add', symbol: 'plus', badge: unread, menu: [
      { path: '/workouts/new', title: 'Workout', symbol: 'dumbbell' },
      { path: '/meals/new', title: 'Meal', symbol: 'fork.knife' },
      { path: '/chat', title: 'Chat', symbol: 'message', badge: unread, accessibilityLabel: 'Chat with your coach', presentation: 'cover' },
    ] },
  ], 'beside'),
})
```

The host is sent `{ layout: 'beside', path, title, symbol, accessibilityLabel,
badge, menu }`. Every menu item, in any layout, may also carry an
`accessibilityLabel` (read in place of its title), a `badge` (drawn at its
trailing end: a number past 99 reads `99+`, text is cut to 8 characters) and
`presentation: 'cover'`, which opens its path over everything instead of
pushing it. It needs a Craft host that knows `'beside'`.

On a web page `<FloatingActions layout="beside">` draws a single round
button with the badge on it and its menu opening above it, towards the
leading side, with each item's badge. Where it sits is the page's to say:
place it beside the page's own tab bar with `class` (or the
`--stx-floating-actions-*` properties).

#### The top edge

`setOptions({ topEdge })` says what is drawn under the status bar and the
bar's buttons as content scrolls beneath them: `'fade'` blurs a band in,
`'system'` is the platform's own edge (the host's default, unchanged when the
option is left out), and `'none'` draws nothing there.

#### In a screen test

`phone.floatingAction()` is the `tabAccessory` the host is drawing now (the
latest one set, by `setOptions` or `setChrome`), or `null`.
`phone.chooseFloating(path)` taps the action or menu item that opens `path`,
as the host does, and the path lands in `phone.opened`. An action with a menu
only opens it, so `chooseFloating` refuses it and names the items to choose
from instead.

```ts
const phone = mountNativeScreen(code, 'Today')
await phone.settle()
expect(phone.floatingAction()).toMatchObject({ layout: 'beside', path: '/add' })
phone.chooseFloating('/chat')
expect(phone.opened).toContain('/chat')
```
