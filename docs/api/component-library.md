# Component Library

stx splits its components into two layers, registered the same way and called the same way, but living in different packages:

| Layer | Package | What lives here |
|-------|---------|-----------------|
| **Engine builtins** | `@stacksjs/stx` | Components that need deep template-processor integration or inject runtime globals — `<StxLink>`, `<StxImage>`, `<Icon>`, `<StxLoadingIndicator>`, `<StxToast>`, `<StxModal>`, `<StxDrawer>`. See [Builtin Components](./builtins.md). |
| **Presentational** | `@stacksjs/components` | Plain `.stx` components for the bulk of a UI — Button, Card, Switch, Tabs, Accordion, form inputs, etc. Installed separately. |

Both layers can be invoked two equivalent ways: as a JSX-style tag or via the Blade-style `@component` directive. Pick whichever fits the situation; they compile to the same thing.

## Publishing a Web Component Library

STX components can also compile into standards-based custom elements for a design system that must work in plain HTML, React, Vue, Angular, Svelte, server components, and non-STX applications. This is a library build—not an application hydration mode—and produces independently consumable ESM, CSS, metadata, and types.

```bash
stx components:build src/components --out dist --prefix acme
```

Given `src/components/Button.stx`, this infers `<acme-button>` and emits:

| Output | Purpose |
|--------|---------|
| `acme-button.js` / `.d.ts` / `.css` | Tree-shakeable component entry, types, and CSS |
| `runtime.js` | Shared, zero-dependency web-platform runtime |
| `chunks/*.js` (when needed) | Shared authored browser dependencies used by ESM component entries |
| `index.js` / `index.d.ts` | Library exports |
| `bundle.js` / `bundle.css` | Single-file distribution builds |
| `custom-elements.json` | Custom Elements Manifest for IDEs and ecosystem tools |
| `custom-elements.d.ts` | JSX intrinsic-element props and event handlers |
| `ssr.js` / `ssr.d.ts` | Escaping SSR helpers; Shadow components use Declarative Shadow DOM |

The defaults are intentionally progressive: Light DOM, scoped CSS that can load before JavaScript, preservation of server-rendered markup, and enhancement on connection. Pass `--shadow` when a primitive genuinely benefits from Shadow DOM. Shadow components embed their CSS and the SSR helper emits `<template shadowrootmode="open">`, so their first render still does not depend on JavaScript.

### Component authoring

The HTML is ordinary STX. A static JSON metadata block declares the cross-framework public contract. Keeping this block data-only makes builds deterministic and lets STX generate manifests and types without executing component source.

```html
<!-- src/components/Button.stx -->
<script component type="application/json">
{
  "description": "A design-system action button.",
  "properties": {
    "label": { "type": "string", "default": "Save", "description": "Visible text." },
    "disabled": { "type": "boolean", "default": false },
    "options": { "type": "object", "attribute": false }
  },
  "events": {
    "activate": { "description": "Fires when activated.", "detailType": "{ label: string }" }
  }
}
</script>

<template>
  <button
    type="button"
    @click.prevent="activate"
    :disabled="disabled"
  >{{ label }}</button>
</template>

<script client>
function activate(event) {
  this.emit('activate', { label: this.label, originalEvent: event })
}
</script>

<style>
:host {
  --acme-button-color: royalblue;
  display: inline-block;
}

button {
  color: var(--acme-button-color);
}
</style>
```

Client functions become element methods. Event directives accept a method name and the familiar `.prevent` and `.stop` modifiers. Simple STX bindings such as `:disabled="disabled"`, `:class="variant"`, and `{{ label }}` react to property changes. `{{ value }}` is HTML-escaped; `{!! trustedHtml !!}` is the explicit raw-HTML escape hatch.

Client methods can explicitly import browser helpers from relative TypeScript modules or installed packages. Named, aliased, default, namespace and side-effect imports are resolved during the build, including their transitive dependencies. Type-only imports have no runtime effect. Helpers declare their own imports; no STX page globals are supplied by the custom-element host. Use `this` for per-element state, and `onConnect` / `onDisconnect` for setup and cleanup. Authored browser modules retain ordinary shared module identity across elements.

Imports resolve from the authored component's package, including browser export conditions and package import maps, even when `outputDir` is outside that package. Comments and import attributes retain their ordinary module meaning. `<script server>` blocks are excluded from the browser component graph and are not executed by the component-library compiler. Supply browser render values through properties or the component's default client script; server-only declarations are unavailable to the generated browser render.

A public `defineProps` declaration in the default script also supplies the initial ordinary STX server render. SSR reads the macro's literal defaults and caller props without executing the client script or its imports. Destructuring (including `class: inputClass`) and an identifier such as `const props = withDefaults(defineProps<Props>(), { ... })` use the same supplied values in both renderers; explicit `false`, `0`, and empty strings are preserved. Supported SSR defaults are literal strings, numbers, booleans, null, arrays and objects containing those values. Functions, calls, computed expressions and interpolated template strings remain browser work; compute server values in `<script server>` when they are needed before hydration.

Private local interfaces or type aliases used only as the `defineProps` type argument are compiler input and are consumed rather than copied into the generated declaration file. A component named `Field` may therefore declare a local `FieldProps`; the generated exported `FieldProps` remains its public DOM attribute contract. Types referenced by public methods continue to travel with those method declarations.

Literal dynamic imports such as `await import('./optional.ts')` use the same source-context dependency graph, including components with no static imports. Their modules execute when imported; distributed ESM includes the required lazy chunks, and the standalone bundle includes their dependencies. Browser dependency checks apply to these imports as well.

Distribute the complete emitted directory, including any `chunks/` files. Both individual ESM entries and `bundle.js` work without the author's source tree. `bundle: false` disables only the standalone bundle; browser dependencies are still compiled into the ESM distribution. Server-only modules such as `node:fs` fail the browser build. Component metadata and SSR helper generation do not execute these browser dependencies.

Property types are `string`, `number`, `boolean`, `object`, and `array`. Properties reflect to kebab-case attributes by default. Use `"attribute": false` for property-only values, a string for a custom attribute name, or `"reflect": false` to accept attribute input without reflecting later property writes.

### Programmatic builds

Build scripts can use the typed API when entries or metadata are generated elsewhere:

```ts
import { buildComponentLibrary } from '@stacksjs/stx'

const result = await buildComponentLibrary({
  inputDir: 'src/components',
  outputDir: 'dist',
  prefix: 'acme',
  progressive: true,
  manifest: true,
  declarations: true,
  css: true,
  bundle: true,
  minify: true,
  sourcemap: 'external',
})

console.log(result.components, result.totalBytes)
```

Set `components` for an explicit allow-list and to override `name`, `tag`, props, events, or methods per source file. Auto-discovery is recursive, stable, ignores `*.test.stx` / `*.spec.stx`, rejects invalid or duplicate custom-element tags, and never deletes unrelated output files.

Each `result.components` entry includes `name`, `tag`, `source`, `module`, and:

- `styles`: the exact string emitted as the component's `definition.styles`, or `''` when absent. The compiler normalizes CRLF and lone CR newlines to LF and replaces NUL with U+FFFD, matching HTML parsing before inline styles are checked against CSP. This is the compiled style-block text, before the separate CSS files are scoped or minified. It remains available with `css: false` and `minify: true`.
- `shadowMode`: the resolved mode, `false`, `'open'`, or `'closed'`. A `shadowDOM: true` configuration resolves to `'open'`; the default is `false`.

Build tools can obtain this metadata without importing generated browser modules or executing authored imports. For a hash-based Content Security Policy, hash each nonempty `styles` string as UTF-8 (for example, `createHash('sha256').update(component.styles, 'utf8').digest('base64')` from `node:crypto`). Shadow rendering and the generated SSR helpers embed that string in a `<style>` element. Light DOM uses the separate scoped CSS files and does not inject a style element. The metadata is independent of those files, which can have different bytes due to scoping, minification, and their final newline. Serve generated SSR HTML as UTF-8 so Unicode style text preserves the hashed bytes. Include any other inline styles used by the host page in its policy separately.

### Progressive rendering and SSR

CSS is emitted separately for Light DOM and wrapped in native `@scope (<tag>)` when the source did not already provide a scope. This lets the browser paint semantic server HTML before the module downloads. When the element definition arrives, STX preserves existing markup, wires events, synchronizes typed props, and adds the `hydrated` attribute. Later changes are batched into one microtask render and restore keyed/id/name focus and text selection.

```ts
import { renderButton } from 'my-design-system/ssr'

const html = renderButton(
  { label: 'Save', disabled: false },
  { icon: '<svg aria-hidden="true">...</svg>' },
)
```

SSR interpolations and reflected attributes are escaped. Slot strings and `{!! raw !!}` are intentionally trusted HTML and should only receive sanitized content.

### Cross-framework usage

Generated elements keep the native `HTMLElement` API. A declared prop named `style` or `onclick` is read from its attribute for rendering, while `element.style` remains a `CSSStyleDeclaration` and `element.onclick` remains the browser's event handler accessor. Native attribute changes still update the component's declared prop and bindings. Such props need an attribute binding; disabling it with `attribute: false` is rejected when the element is defined.

The generated `Props` interface describes the component's declared props. The element class retains native DOM property types and exposes custom props as its own typed fields. For example, `element.style.setProperty('--accent', 'blue')` and `element.onclick = event => event.preventDefault()` work alongside a custom `element.label` prop.

Import the component module or bundle once, then use native tags. The generated JSX declaration supplies typed attributes and `onActivate`; `custom-elements.json` supplies the same contract to supporting editors and documentation tools.

```tsx
import 'my-design-system/acme-button.js'

export function SaveButton() {
  return <acme-button label="Save" onActivate={event => console.log(event.detail)} />
}
```

```vue
<script setup>
import 'my-design-system/acme-button.js'
</script>

<template>
  <acme-button label="Save" @activate="save" />
</template>
```

## Shared typed events in compiled libraries

Shared and client scripts can declare events with `defineEmits` and use ordinary
functions or direct expressions in event directives:

```html
<script>
interface SaveButtonProps { id: string }
const { id } = defineProps<SaveButtonProps>()
const emit = defineEmits<{ save: [detail: { id: string }] }>()
function save(): void { emit('save', { id }) }
</script>
<template>
  <button @click="save">Save</button>
  <button @click="emit('save', { id })">Save directly</button>
</template>
```

The native library compiler emits lexical handlers and dispatches through the
element's existing `emit` API. Props remain data, including quoted IDs and old
handler strings. No handler string is evaluated in the browser. Emitted modules
resolve their imports at build time and run without an ambient stx runtime.
Server scripts stay excluded from the browser package. Ordinary stx SSR projects
the public props without executing shared client setup or creating emitters.

Tuple event maps, callable overload interfaces, and payload maps produce
`CustomEvent` detail types in the element's event map, typed DOM listeners, JSX
handlers, and custom-elements manifest. One emitted argument becomes `detail`;
zero or multiple arguments become a tuple. Runtime arrays and object declarations
supply event names with `unknown` detail types. Existing explicit event metadata
can provide or override their public descriptions and detail types.

Functions close over the current rendered props. Top-level native `state` and
`derived` values belong to each element and survive updates and reconnects.
Rendering recalculates shared derived expressions, replaces handler closures,
and disposes the previous render's effects. `onMount` runs on each connection;
its returned cleanup and `onDestroy` callbacks run on disconnect, along with
native effect and state-subscription cleanup. Browser signal primitives are
bundled once into the library instead of depending on page globals.

## JSX-Tag Syntax

The tag form reads naturally for the common case and looks like every other modern templating engine.

```html
<script server>
  const variant = 'primary'
  const isDisabled = false
</script>

<Button :variant="variant" :disabled="isDisabled">
  Save
</Button>

<Card image="/photo.jpg" hover>
  <h3>A card</h3>
  <p>With content.</p>
</Card>

<Switch :checked="true" label="Enable notifications" />
```

Static props (`title="Hello"`) pass strings. Dynamic props (`:variant="variant"`) evaluate the expression server-side. Boolean shorthand (`hover` = `hover="true"`) works.

## `@component` Directive

The Blade-style directive form is equally first-class — it pairs naturally with the rest of the `@`-prefixed server directives (`@if`, `@foreach`, `@include`, etc.) and is the easiest way to pass props that don't fit cleanly into HTML attributes (functions, deeply nested objects, etc.).

```html
@component('Button', {
  variant: 'primary',
  onClick: () => save(),
})
  Save
@endcomponent
```

Use whichever feels right per call site. A typical page mixes both: JSX tags for the bulk of UI invocations, `@component` for cases where the props get awkward as attributes.

## How Components Are Resolved

`ComponentRegistry` resolves a tag name in this order:

1. **Builtins** (`StxLink`, `StxImage`, etc.) — registered at framework init via `registerBuiltins()`.
2. **`componentsDir`** — recursive walk of the configured directory (default `components/`). The first matching `.stx` file wins. File names are PascalCase by convention; both `<StxButton>` and `<stx-button>` find `components/StxButton.stx`.
3. **Current directory** — relative to the page being rendered.

Paths without an extension automatically append `.stx`.

## Engine-Level Builtins

Documented separately at [Builtin Components](./builtins.md). Quick reference:

| Tag | What it does |
|-----|-------------|
| `<StxLink to="/about">` | SPA-aware anchor — router intercepts clicks |
| `<StxImage src="/x.jpg">` | Optimized `<img>` with srcset / lazy / blur |
| `<Icon name="lucide:user">` | Iconify icon |
| `<StxLoadingIndicator />` | Top-of-page progress bar |
| `<StxToast />` | Toast notification container — pair with `toast.success(...)` etc. |
| `<StxModal id="...">` | Imperative modal — open via `modal.open(id)` |
| `<StxDrawer id="...">` | Imperative slide-in panel — open via `drawer.open(id)` |

Plus runtime globals: `toast`, `modal`, `drawer`, `stxAlert`, `stxConfirm`, and the `x-tooltip` directive.

## `@stacksjs/components`

The presentational library ships ~40 components covering the bulk of a typical UI. Installation:

```bash
bun add @stacksjs/components
```

Once installed, every component is auto-discovered. No imports needed:

```html
<Card>
  <Avatar src="/me.jpg" alt="Me" />
  <h3>Hello</h3>

  <Button variant="primary" @click="save()">Save</Button>
  <Switch :checked="true" label="Notifications" />

  <Tabs>
    <TabPanel label="Profile">…</TabPanel>
    <TabPanel label="Notifications">…</TabPanel>
  </Tabs>
</Card>
```

`<Tabs>` and `<Accordion>` accept either:
- **Slot API** (recommended): drop `<TabPanel label="…">` / `<AccordionItem title="…">` children, each containing arbitrary content (components, forms, tables, etc.)
- **Prop API** (legacy): pass `tabs={[{label, content, icon}]}` / `items={[{title, content}]}` for simple string-content lists

The slot API is what most consumers want — string-only content can't hold a `<DriversTable>` or `<NotificationsTable>`. See `stacksjs/stx#1703` for the API change.

### Reactive props from the parent

Every component with a logical "controlled" prop (`<Dialog :open=>`, `<TextInput :value=>`, `<Switch :checked=>`, `<Pagination :current-page=>`, etc.) accepts a signal-driven binding from the parent:

```html
<script client>
const modalOpen = state(false)
const email = state('')
</script>

<button @click="modalOpen.set(true)">Open</button>
<Dialog :open="modalOpen()" @close="modalOpen.set(false)">…</Dialog>

<TextInput :value="email()" @input="email.set($event.detail)" />
<button @click="email.set('')">Reset</button>
```

`modalOpen.set(true)` from anywhere on the page genuinely opens the dialog; `email.set('')` clears the input. This is one-way (parent → child) via `useReactiveProp` internally; events flow back via `@input` / `@change` / `@close`. See `stacksjs/stx#1704`.

### Component Index

Each component has its own README with prop docs and examples in `packages/components/src/ui/<name>/README.md`. The library covers:

**Layout & Display:** Avatar, Badge, Card, Skeleton, Spinner, Progress, StatCard, StatGroup

**Forms & Input:** Button, Checkbox, Radio, RadioGroup, Select, Switch, Textarea, AiTextarea, TextInput, EmailInput, NumberInput, PasswordInput, SearchInput, SecretField

**Overlays:** Dialog, Drawer, Dropdown, Notification, Popover, Tooltip

**Disclosure:** Accordion, Tabs, Stepper

**Composite:** Combobox, Listbox, CommandPalette, Pagination, Calendar, Heatmap

**Charts:** LineChart, AreaChart, BarChart, Sparkline

**Docs:** ApiReference, ApiOperation, ApiSchema (from an OpenAPI 3.x document), CodeGroup

**Navigation:** Breadcrumb, Navigator, Sidebar (`Sidebar`, `SidebarHeader`, `SidebarItem`, `SidebarSection`, `SidebarFooter`)

**Media:** Audio, Video, Image

**Specialized:** Auth (Login, Signup, TwoFactorChallenge), Payment (PaymentMethods, SubscriptionCheckout), Pricing (PricingTable, PricingPlan), Form, Portal, Teleport, Transition, VirtualList, VirtualTable, Table

For per-component prop tables and behavior, see the README in each component's directory in [the component package source](https://github.com/stacksjs/stx/tree/main/packages/components/src/ui).

## Defining Your Own Components

Drop a `.stx` file into your project's `componentsDir` (default `components/`). The file name (PascalCase) becomes the tag name.

```html
<!-- components/MyButton.stx -->
<script server>
  export const variant = $props.variant || 'primary'
  export const buttonClass = `btn btn-${variant}`
</script>

<button class="{{ buttonClass }}">
  <slot />
</button>

<script client>
  const emit = defineEmits(['click'])
  function onClick(event) { emit('click', event) }
</script>
```

Use it anywhere:

```html
<MyButton variant="ghost" @click="doSomething()">
  Click me
</MyButton>
```

### Conventions

- **`<script server>`** — runs on the server. Compute class strings, normalize props, fetch data. All `export const` / `export function` declarations (and unexported `const`/`let`/`var`) become available to the template.
- **`<script client>`** — runs on the client. Declare signals via `state()`, register event handlers, expose imperative methods via `defineExpose()`, emit events via `defineEmits()`.
- **Reactive event handlers** — use `@click` / `@input` / `@change` / `@keydown` / etc. when the handler needs to read or update signals declared in `<script client>`. The signals runtime evaluates these in the component's scope. Plain `onclick="..."` HTML attributes also work for simple inline JS that doesn't need the reactive scope — both are valid; pick whichever fits.
- **Reactive bindings** — use `:show="visible()"` for visibility, `:class="active() ? 'on' : 'off'"` for class toggling, `:value="state()"` to bind state to inputs, `x-model="state"` for two-way binding on form controls.
- **Server-only props** — a component with a client script has every prop written into the page (`data-stx-props`) so `useReactiveProp` and `defineProps` can read it. A prop that must not reach the browser, such as the secret `<SecretField>` masks, is listed in the server script: `export const serverOnlyProps = ['value']`. The server still reads it through `$props`; the page never carries it.
- **Client state** — lives in `<script client>` blocks via `state()`. The Alpine-style `x-data` attribute also works (it bridges into the same signals runtime), so existing Alpine-shaped code keeps running.

## Two Directive Families, Same Page

stx ships two parallel sets of directives that compose freely. They cover different lifetimes and you'll typically use both on the same page.

### Server Directives (`@`-prefixed, Blade-style)

Evaluated at server render time. Expand into static HTML before the response is sent. Use these for control flow over data your server already has.

| Directive | Purpose |
|-----------|---------|
| `@if` / `@elseif` / `@else` / `@endif` | Conditional rendering |
| `@foreach` / `@endforeach`, `@for` / `@endfor`, `@forelse` / `@empty` / `@endforelse` | Loops with optional empty branch |
| `@switch` / `@case` / `@default` / `@endswitch` | Multi-branch conditional |
| `@auth` / `@guest` / `@env` | Conditional rendering by auth/env state |
| `@translate` | i18n key lookup (pairs with `{t:key}` in static-site builds) |
| `@push` / `@stack` / `@prepend` | Slot content into named stacks (e.g. `@push('head')`) |
| `@include` / `@layout` / `@extends` / `@section` / `@yield` | Template composition |
| `@component` / `@endcomponent` | Invoke a component (alternative to JSX tags) |
| `@csrf` / `@method` / `@error` | Form helpers |
| `@meta` / `@seo` / `@title` | Per-page SEO metadata |
| `@js` / `@ts` | Embedded server JS/TS that contributes to the template scope |
| `@once` | Render-once guard (de-dupe across includes) |
| `@memo` / `@enderrorBoundary` / `@fallback` / `@async` | Optimization & async loading |

### Client Directives (`:` and `@event`, signals runtime)

Wired into the client signals runtime. React to signal changes and DOM events at runtime.

| Directive | Purpose |
|-----------|---------|
| `:if` / `:show` / `:for` / `:key` | Reactive control flow on a single element |
| `:class` / `:style` | Reactive class / style bindings (object or string forms) |
| `:href` / `:src` / `:value` / `:disabled` / `:any-attr` | Reactive attribute bindings |
| `@click` / `@input` / `@change` / `@submit` / `@keydown` / `@<event>` | Event listeners with optional modifiers (`.prevent`, `.stop`, `.outside`, `.window`, `.once`, `.debounce.300`, key qualifiers like `.enter` / `.escape`) |
| `x-model` | Two-way binding for form controls |
| `x-text` / `x-html` | Reactive text / HTML content |
| `x-cloak` | Hide until processed (avoids FOUC for `:show`-gated subtrees) |
| `x-ref` | Template ref accessible via `useRef()` |
| `stx-hydrate="visible \| idle \| interaction \| media:..."` | Defer client wire-up until trigger fires |

### Mixing Them

A typical page uses server directives to render the initial DOM and client directives to wire reactivity onto it:

```html
<script server>
  const items = await db.query('SELECT * FROM tasks WHERE owner = ?', userId)
</script>

<script client>
  const filter = state('all')
  function visible(item) {
    return filter() === 'all' || item.status === filter()
  }
</script>

<div class="filter">
  <button @click="filter.set('all')" :class="filter() === 'all' ? 'active' : ''">All</button>
  <button @click="filter.set('done')" :class="filter() === 'done' ? 'active' : ''">Done</button>
</div>

<ul>
  @foreach(item in items)
    <li :show="visible({{ JSON.stringify(item) }})">
      {{ item.title }}
    </li>
  @endforeach
</ul>
```

The `@foreach` runs once at server render and emits the `<li>` for every task. The `:show` runs on the client and toggles each `<li>` reactively as `filter` changes. Neither directive interferes with the other — they live in different lifetimes.

For purely client-driven loops (data fetched after mount, or where the row count itself is reactive), use `:for` instead:

```html
<ul>
  <li :for="item in items()" :key="item.id">{{ item.title }}</li>
</ul>
```

See [Components Guide](../guide/components.md) for the full lifecycle and props story.

### Public method declarations

Client methods retain authored TypeScript parameters, generics, overloads and
return annotations in the emitted custom-element declarations. Default arguments
become optional parameters. Annotate public methods as you would a package API:

```html
<script client>
interface SessionOptions {
  url: string
  token?: string
}

async function boot(options: SessionOptions): Promise<void> {
  // Establish the component's customer session.
}

function close(): void {
  // Update the component's reactive properties.
}
</script>
```

A consumer can call `element.boot({ url: 'https://support.example' })` without
pretending the options are a DOM Event. Local interfaces and type aliases travel
with the declaration. Types from published dependencies retain type-only imports.
A public type imported from a relative source file fails the build with a packaging
diagnostic, because that source file does not ship with the generated component
package. Declare the type in the component or expose it from a package dependency.

For an unannotated parameter or return value, declarations use `unknown` rather
than inventing an event contract. Scalar default arguments retain their scalar
type, and an unannotated async method returns `Promise<unknown>`. Explicit `this`
parameters describe the implementation and are omitted from the consumer method.
