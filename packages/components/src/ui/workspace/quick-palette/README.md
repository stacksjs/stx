# QuickPalette

Type a few letters, pick a result. Results can come from a list the palette
holds, which it ranks itself, or from somewhere slower: they are shown when
they arrive, and dropped when the query has moved on.

```html
<QuickPalette id="find" label="Find a table" @query="look($event.query)" @pick="open($event.item, $event.modifiers)" />
```

```ts
const palette = () => componentApi('find')

async function look(query) {
  palette().setBusy(true)
  const groups = await search(query)
  if (palette().setResults(groups, { query })) palette().setBusy(false)
}

palette().open()
```

## How it works

Every result says which query it is for. The palette knows what is in the field
now, so an answer that took too long is ignored whatever order they come in.
The last results stay up until the next ones replace them, in a list that is
one size from the start: nothing flickers and nothing moves.

Enter does not pick a row that the letters just typed were meant to change. It
waits for their answer, and picks the best of that.

| File | What it is |
|---|---|
| `rank.ts` | How well a query fits a name. No DOM, and nothing imported from outside `workspace`. |
| `core.ts` | What is shown, which results count, which row is active. No DOM. |
| `view.ts` | The DOM: the dialog, the list, the focus. |
| `QuickPalette.stx` | The template, the styles, and the props and events. |

## Props

| Prop | Default | |
|---|---|---|
| `items` | `[]` | Groups the palette ranks itself: `[{ label: 'Commands', items }]`. They come before the results of the host. |
| `debounce` | `80` | Milliseconds typing has to pause before `@query`. |
| `limit` | `50` | Items shown of one of its own groups at most. |
| `closeOnPick` | `true` | |
| `placeholder` | `'Search'` | |
| `emptyText` | `'Nothing found'` | |
| `label` | `'Quick open'` | The accessible name of the dialog, its field and its list. |
| `id`, `className` | | |

A group is `{ id?, label?, items }`. An item is
`{ id, label, detail?, icon?, shortcut?, matches?, value? }`. `matches` are the
parts of the label to highlight, as `[from, to]` with `to` not included.
`shortcut` is written the way the platform writes it (`Mod+T`), and only shown.

## Events

| Event | Payload |
|---|---|
| `@query` | `{ query }`, when it opens and each time typing pauses. |
| `@pick` | `{ item, group, query, modifiers }`. `modifiers` is `{ shift, alt, ctrl, meta, mod }`, where `mod` is Command on a Mac and Control elsewhere. |
| `@close` | `{ reason }`: `pick`, `escape`, `outside` or `api`. Sent before `@pick`. |

## Methods

From `componentApi(target)` (`@stacksjs/components/component-api`):

| Method | |
|---|---|
| `open({ query? })` | Open it, empty or with a query to start from. |
| `close()`, `isOpen()` | |
| `setResults(groups, { query })` | Show results. False when they were for another query and were dropped. |
| `setBusy(busy)` | Show that more is on its way. "Nothing found" is not said while it is. |
| `setItems(groups)` | The same as the `items` prop. |

## Ranking

```ts
import { rankItems, rankText } from '@stacksjs/components/workspace'

rankText('ordit', 'order_items') // { score, matches: [[0, 3], [6, 8]] }
rankItems('ordit', tables, { text: table => table.name, limit: 50 }) // [{ item, score, matches }]
```

The letters have to be in the name, in order, and not necessarily together. Of
all the ways they fit, the best one counts: a letter that starts a word is worth
more (at the start, after a separator, at a capital), and so are letters that
follow each other. The whole name comes first, and of two equals the shorter.
It needs no DOM, so a host can rank in a worker or on a server and send the
`matches` along.

## Keys

| | |
|---|---|
| Up, Down | Move, around the ends. |
| Home, End, Page Up, Page Down | Move further. |
| Enter | Pick. The modifiers held are in the event. |
| Escape | Close. |

Focus stays in the field, a `role="combobox"` that names the active option. It
goes back to where it was when the palette closes, before `@pick` is sent, so a
host that puts it somewhere else has the last word.

## Theming

| Property | Falls back to |
|---|---|
| `--stx-palette-fg`, `--stx-palette-muted` | the `fg` and `fg-soft` roles |
| `--stx-palette-bg`, `--stx-palette-line` | the `panel` and `line` roles |
| `--stx-palette-accent` | the `accent` role |
| `--stx-palette-active`, `--stx-palette-shadow`, `--stx-palette-backdrop` | |
| `--stx-palette-width`, `--stx-palette-height`, `--stx-palette-radius` | `640px`, `352px` for the results, `12px` |
| `--stx-palette-font-size` | `13px` |

## Limits of this version

- **Every result is an element.** Send the best hundred, not all of them.
- **It opens no key of its own.** Bind Cmd+K or Cmd+P in the host and call
  `open()`.

`<CommandPalette>` is the one for a fixed list of commands written in the page.
