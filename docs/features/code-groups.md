# Code Groups

`<CodeGroup>` shows the same example in several languages as tabs. The reader picks a language once and every group on the site follows, across reloads.

```stx
<script server>
const curl = `curl https://api.mapshq.com/v1/geocode?q=Berlin \\
  -H "Authorization: Bearer $MAPSHQ_KEY"`
const ts = `const places = await mapshq.geocode({ q: 'Berlin' })`
const py = `places = mapshq.geocode(q="Berlin")`
</script>

<CodeGroup>
  <CodeBlock language="bash" label="curl" :code="curl" />
  <CodeBlock language="typescript" label="TypeScript" :code="ts" default />
  <CodeBlock language="python" label="Python" :code="py" />
</CodeGroup>
```

## How it behaves

- **Each child is a `CodeBlock`** with a `language` and an optional `label` (the tab name, defaulting to the language). `default` marks the tab shown first; otherwise it is the first. A `CodeBlock` used on its own is unchanged.
- **Server-rendered.** The tab list and the default snippet are in the HTML, so the example is readable with JavaScript off. The other blocks are hidden by the group's stylesheet until the client takes over. Blocks produced by a loop count too: the tabs are read from the rendered children.
- **Remembered and shared.** Choosing a tab stores its language in `localStorage` under `syncKey` (default `code-language`) and switches every group with the same key on the page, and in other open tabs of the site. A group without that language keeps its own choice. Use a different `syncKey` for an unrelated set, such as package managers.
- **Copy copies what you see.** Each block keeps its own copy button, and only the active block is visible, so the clipboard gets the active snippet.

## Accessibility

The group is a WAI-ARIA tab list: tabs have `role="tab"` with `aria-selected` and a roving `tabindex`, each block becomes the `tabpanel` its tab controls, and Left, Right, Home and End move between tabs. The tab list is named by `label` (default "Code examples").

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `syncKey` | `string` | `'code-language'` | Groups with the same key share the chosen language |
| `label` | `string` | `'Code examples'` | Accessible name of the tab list |
| `id` | `string` | generated | Id of the group |
| `className` | `string` | `''` | Additional classes |

On each `CodeBlock`: `language`, `label`, `default`, plus the usual `CodeBlock` props.
