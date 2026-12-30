# SidebarTree

Groups of rows for a sidebar, each group with a title that opens and closes
it, and one more level under a row. Made for lists that change while they are
on screen and run into the thousands.

```html
<SidebarTree id="tables" label="Tables" :selected="current()" :filter="query()" @open="show($event.item, $event.keep)" />
```

```ts
componentApi('tables').setGroups([
  { id: 'tables', label: 'Tables', items: [
    { id: 'orders', label: 'orders', icon: 'i-hugeicons-layout-table-01', count: 128377 },
  ] },
  { id: 'system', label: 'System', expanded: false, items: [] },
])
```

It fills its box and scrolls in it, so the box needs a height. The sidebar of a
`<WorkspaceShell>` has one.

## How it works

Rows are one height and titles another, so where each one is can be worked out
without measuring. Only the rows on screen have elements, and a row that
scrolls out hands its element to the one that scrolls in: five thousand rows
are a few dozen elements.

| File | What it is |
|---|---|
| `core.ts` | Which rows show, where they are, the filter, and what a key does. No DOM. |
| `view.ts` | The DOM: draws the rows in view, and turns clicks and keys into events. |
| `SidebarTree.stx` | The template, the styles, and the props and events. |

New groups keep the scroll position, the row the keyboard is on, and what a
person opened or closed. An `expanded` that is not what it was the last time is
followed.

## Props

| Prop | Default | |
|---|---|---|
| `groups` | `[]` | The groups. Bind a short list (`:groups`), hand a long one to `setGroups()`: a bound prop is written into the page as text as well. |
| `selected` | | The id of the current item. |
| `filter` | | Show only the items with this text in their label. |
| `noMatchesText` | `Nothing matches "..."` | What to say when there are none. |
| `contextMenu` | `false` | Keep the browser's own menu away on a right click, for a host that shows one from `@context`. |
| `label` | `'Sidebar'` | The accessible name. |
| `id`, `className` | | |

A group is `{ id, label, expanded?, items }`. An item is
`{ id, label, icon?, count?, hint?, muted?, children?, expanded?, value? }`.

- `icon` is a CSS class that draws one, such as `i-hugeicons-view`. It has to be
  in the page's CSS already.
- `count` as a number gets its thousands separators; text is shown as it is.
- `children` is one more level. An empty list shows a chevron all the same, for
  children that are loaded when `@toggle` says the row was opened.
- `value` is anything the host wants back in an event.

## Events

| Event | Payload |
|---|---|
| `@open` | `{ item, group, parent, keep }`. `keep` is false for a click or Enter, and true for a double click or Cmd/Ctrl+Enter. A double click sends the first and then the second. |
| `@toggle` | `{ id, kind, expanded, group, item }`. `kind` is `group` or `item`. |
| `@context` | `{ item, group, parent, x, y }` in viewport coordinates. `item` is null on the title of a group. |

`selected` does not change by itself: set it when the item has been opened.

## Methods

From `componentApi(target)` (`@stacksjs/components/component-api`):

| Method | |
|---|---|
| `setGroups(groups)`, `setFilter(text)`, `setSelected(id)` | The same as the props. |
| `setExpanded(id, expanded)` | Open or close a group, or an item with children. |
| `reveal(id)` | Open what an item is in and scroll to it. False when there is no such item. |
| `focus()` | Put the keyboard on the list. |

## Filter

Case does not matter. Groups with a match are opened, groups without one are
left out, and what matched is in a `<mark>`. What was open before comes back
when the filter is cleared.

## Keys

The list is one tab stop, and Tab lands on the selected row.

| | |
|---|---|
| Up, Down, Page Up, Page Down, Home, End | Move. |
| Right | Open a closed row, or go into an open one. |
| Left | Close an open row, or go out to the one it is in. |
| Enter, Space | Open the item, or the group. |
| Cmd/Ctrl+Enter | Open the item to keep it. |
| Letters | Go to the row that starts with them. |
| Shift+F10, Menu | `@context` for the row. |

It is a `role="tree"`. Focus stays on the list and `aria-activedescendant`
names the row, which has its level, its place and how many there are beside it.

## Theming

| Property | Falls back to |
|---|---|
| `--stx-tree-fg`, `--stx-tree-muted` | the `fg` and `fg-soft` roles |
| `--stx-tree-bg` | `--stx-workspace-window`, then the `surface` role. The colour the list is on. |
| `--stx-tree-accent` | `--stx-workspace-accent`, then the `accent` role |
| `--stx-tree-badge`, `--stx-tree-badge-fg` | the `accent-solid` role, and white |
| `--stx-tree-badge-line`, `--stx-tree-badge-shadow` | the edge of the badge |
| `--stx-tree-hover`, `--stx-tree-selected`, `--stx-tree-selected-shadow` | |
| `--stx-tree-font-size` | `13px` |

## Limits of this version

- **The height of a row is fixed**, at 30 pixels and one between, with 28 for a
  title.
- **One level of children.**
- **One selected row.**
