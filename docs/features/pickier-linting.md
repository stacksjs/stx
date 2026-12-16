# Pickier Linting & Formatting for STX

`@stacksjs/stx` ships an official Pickier plugin (`stxPickierPlugin`) and formatter option (`maxAttributesPerLine`) so `.stx` apps and components enforce STX reactivity idioms and keep component tags readable automatically.

## Setup in Pickier

Add `stxPickierPlugin` and `stxRecommendedPluginRules` to your `pickier.config.ts` or `.config/code-style.ts`:

```ts
import type { PickierConfig } from 'pickier'
import { stxPickierPlugin, stxRecommendedPluginRules } from '@stacksjs/stx'

const config: Partial<PickierConfig> = {
  lint: {
    extensions: ['ts', 'js', 'stx'],
  },
  plugins: [stxPickierPlugin],
  pluginRules: {
    ...stxRecommendedPluginRules,
    'stx/max-attributes-per-line': ['warn', {
      singleline: 3,
      multiline: 1,
      componentsOnly: false,
    }],
  },
}

export default config
```

Run with Pickier:

```bash
bunx --bun pickier lint
bunx --bun pickier lint --fix
```

## Included Rules

| Rule | Default | Auto-fix | What it enforces |
| --- | --- | --- | --- |
| `stx/no-dom-selectors` | `error` | Yes (`getElementById` / `querySelector('#id')`) | Disallows imperative `document.getElementById`, `querySelector`, `querySelectorAll`, and `getElementsBy*` in `<script client>`. Stamps `ref="..."` onto unique matching `id` elements and rewrites queries to `useRef('...').current`. |
| `stx/no-dom-event-listener` | `error` | Yes | Disallows `document.addEventListener`, `window.addEventListener`, and `el.addEventListener` in `<script client>`. Auto-fixes `DOMContentLoaded` to `onMount(...)`, `window` listeners to `useEventListener(event, handler[, opts])`, and `document`/element listeners to `useEventListener(event, handler, { target, ...opts })` so teardown runs automatically. |
| `stx/prefer-reactivity` | `warn` | Yes (`document.title`) | Auto-fixes `document.title = expr` to `useTitle(expr)` and flags imperative `.innerHTML =`, `.outerHTML =`, `.textContent =`, and `document.createElement()`. |
| `stx/max-attributes-per-line` | `warn` (`{ singleline: 3, multiline: 1 }`) | Yes | Flags opening tags with too many attributes/props on a single line or per wrapped line, and auto-formats them onto indented multi-line attributes. Accepts a number `N` or `{ singleline, multiline, componentsOnly }`. |
| `stx/no-bare-function-ref-in-event` | `error` | Yes | Flags member-path event handlers such as `@click="store.save"` and auto-fixes them to `@click="store.save($event)"`. |
| `stx/store-value-imports-must-be-local` | `error` | No | Flags value imports escaping `resources/stores/` inside STX store files. |
| `stx/no-signal-call-in-for-iteration-var` | `error` | No | Flags calling `:for` iteration variables like signals (`item()`). |
| `stx/no-backticks-in-html-comments` | `error` | No | Flags backticks inside HTML comments (`<!-- ... -->`) that can break setup script assembly. |

Lines inside `<script server>`, string literals, comments, and lines annotated with `// stx-strict-ignore` / `// stx-strict-ignore-next-line` are ignored.

## Wrapping Component Attributes with `stx format`

You can also enforce maximum attributes per line directly via the STX CLI or programmatic formatter:

```bash
stx format --max-attributes-per-line 3
stx format --check --max-attributes-per-line 3
```

```ts
import { formatStxContent } from '@stacksjs/stx'

const formatted = formatStxContent(source, {
  maxAttributesPerLine: {
    singleline: 3,
    multiline: 1,
    componentsOnly: true,
  },
})
```
