# DocumentTabs

The open documents of a workspace: tabs that close, move, and scroll when there
are too many of them.

```html
<DocumentTabs
  :tabs="tabs()"
  :active="active()"
  panelId="document"
  @select="active.set($event.id)"
  @close="close($event.id)"
  @keep="keep($event.id)"
  @reorder="tabs.set($event.ids.map(id => tabs().find(tab => tab.id === id)))"
>
  <button aria-label="New query" @click="newQuery()">+</button>
</DocumentTabs>
```

What is in the tag goes at the end of the strip.

The host owns the tabs, their order and which one is active. An event says what
was asked for, and nothing changes until the host changes it, so a tab with
unsaved work can stay open while someone is asked about it.

## How it works

| File | What it is |
|---|---|
| `core.ts` | The order of the tabs, where a dragged one lands, which are out of view. No DOM. |
| `view.ts` | The DOM: draws the tabs, and turns clicks, keys and drags into events. |
| `DocumentTabs.stx` | The template, the styles, and the props and events. |

## Props

| Prop | Default | |
|---|---|---|
| `tabs` | `[]` | `{ id, title, icon?, preview?, unsaved?, pinned?, busy?, tooltip?, value? }` |
| `active` | | The id of the active tab. |
| `reorderable` | `true` | Tabs can be dragged, and moved from the keyboard. |
| `contextMenu` | `false` | Keep the browser's own menu away on a right click, for a host that shows one from `@context`. |
| `panelId` | | The id of the element that shows the active tab, for `aria-controls`. |
| `label` | `'Open tabs'` | The accessible name. |
| `id`, `className` | | |

- `preview` is a tab opened for a look, in italics.
- `unsaved` shows a dot, which a screen reader reads as "Unsaved".
- `pinned` shows a pin in place of the close button. Pinned tabs are not closed
  from here, and move only among the pinned tabs beside them.
- `busy` shows a spinner in place of the icon.

## Events

| Event | Payload |
|---|---|
| `@select` | `{ id, tab }`. Not sent for the tab that is active already. |
| `@close` | `{ id, tab }`, from the close button, the middle button, or Delete. |
| `@keep` | `{ id, tab }`, from a double click on a preview, or Enter on the active one. |
| `@reorder` | `{ ids, id, from, to }`. `ids` are all of them in the new order. |
| `@context` | `{ id, tab, x, y }` in viewport coordinates. |

## Methods

From `componentApi(target)` (`@stacksjs/components/component-api`):
`setTabs(tabs)`, `setActive(id)`, `reveal(id)`, `focus()`, `hiddenTabs()`.

## Tabs that do not fit

The strip scrolls, with the wheel as well, and the active tab is kept in view.
A button at its end lists the ones that are out of view. Picking one there is a
`@select`.

## Pointer and keys

The strip is one tab stop, on the active tab.

| | |
|---|---|
| Left, Right, Home, End | Move the keyboard along the tabs. Nothing is selected yet. |
| Enter, Space | Select the tab. |
| Enter on the active tab | Keep it, when it is a preview. |
| Delete, Backspace | Close the tab. The keyboard goes to the one that takes its place. |
| Alt+Left, Alt+Right | Move the tab. Its new place is announced. |
| Shift+F10, Menu | `@context` for the tab. |
| Drag | Move the tab. At the end of a strip that scrolls, it scrolls. Escape puts it back. |

## Theming

| Property | Falls back to |
|---|---|
| `--stx-doc-tabs-fg`, `--stx-doc-tabs-muted` | the `fg` and `fg-soft` roles |
| `--stx-doc-tabs-accent` | the `accent` role |
| `--stx-doc-tabs-active` | the `surface-raised` role |
| `--stx-doc-tabs-hover` | a trace of the text colour |
| `--stx-doc-tabs-line` | the `line` role |
| `--stx-doc-tabs-font-size` | `13px` |
| `--stx-doc-tabs-title-width` | `220px`, past which a title is cut |

## Limits of this version

- **Pinned tabs scroll with the others.** They come first because the host puts
  them there.
- **Left to right.** The arrow keys are not mirrored in a right-to-left page.
