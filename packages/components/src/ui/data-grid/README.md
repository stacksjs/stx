# DataGrid

A grid for rows of data: sortable and resizable columns, a text filter, row
selection, cell navigation from the keyboard, copy as JSON, and CSV and JSON
export of what is on show. Rows and columns are both virtualized, so a
hundred thousand rows cost what forty do. No third-party grid underneath.

For a table larger than the page holds, it can also leave the sorting and the
filtering to its host, take rows as they arrive, let columns be moved, pinned
and hidden, and select rectangles of cells. All of that is off until asked for:
see [More rows than the page holds](#more-rows-than-the-page-holds).

```html
<script client>
const users = state([
  { id: 1, name: 'Ada', age: 36, joined: '2021-03-04', admin: true },
  { id: 2, name: 'Grace', age: 45, joined: '2019-11-20', admin: false },
])

function open(detail) {
  // detail.row is the row object, detail.rowIndex its place in the view.
}
</script>

<DataGrid :rows="users()" label="Users" height="24rem" @activate="open($event)" />
```

A component's event hands its payload to the handler as `$event`, so `open`
above receives the detail object itself.

Columns are worked out from the rows when none are given: every key of the
first 200 rows, in the order first seen, each with a type inferred from its
values. A row can be an object or an array.

## How it works

One scroll container holds a header that sticks to its top and a body as tall
as every row together. Only the rows and columns that cross the viewport are
elements. A row that scrolls out is handed to the row that scrolls in, so
scrolling makes no elements and drops none.

The rows are never copied or reordered. The view is a `Uint32Array` of source
indices: the rows that pass the filter, in sorted order. Anything slow to work
out per row is worked out once and kept: the lower-case text a filter searches,
and one number per cell to sort by (text is ranked once with `Intl.Collator`,
so a sort never calls it per comparison).

Three layers, each usable without the ones above it:

| File | What it is |
|---|---|
| `core.ts` | The model: column and type inference, sort, filter, selection, column geometry, cell movement, CSV and JSON. No DOM and no stx. |
| `view.ts` | The DOM: which rows and columns exist, the recycling, the header, the keyboard, the pointer, the clipboard and the download. |
| `DataGrid.stx` | The template, the styles, and the props and events. |

`@stacksjs/components/data-grid` exports the first two for a host that mounts a
grid itself.

## Props

| Prop | Default | |
|---|---|---|
| `rows` | `[]` | Objects or arrays. Bind it with `:rows`. For a very large list, use `setRows()` instead (see Limits). |
| `columns` | inferred | `{ key, label?, type?, width?, minWidth?, maxWidth?, align?, sortable?, pinned?, hidden?, accessor? }`. `type` is `string`, `number`, `date`, `boolean` or `json`. |
| `rowHeight` | `28` | Pixels. |
| `headerHeight` | `32` | Pixels. |
| `height` | `'24rem'` | Any CSS length. `100%` fills a sized parent. |
| `filterable` | `true` | Show the filter field. |
| `exportable` | `true` | Show the CSV and JSON buttons. |
| `selectable` | `true` | Rows can be selected. |
| `filter` | `''` | The filter text. |
| `label` | `'Data'` | The grid's accessible name. Also names the filter field and the export buttons. |
| `fileName` | `'data'` | The name of an exported file, without its extension. |
| `contextMenu` | `false` | Keep the browser's own menu away on a right click, for a host that shows one from `@context`. |
| `manual` | `false` | The host sorts and filters. The grid shows the marks, sends `@sort` and `@filter`, and leaves the rows in the order given. |
| `selection` | `'row'` | `'cell'` selects rectangles of cells instead of rows. |
| `reorderable` | `false` | Columns can be moved, by dragging a header or from the keyboard. |
| `endThreshold` | `100` | How many rows before the last loaded one `@end` is sent. |
| `rowTotal` | unknown | How many rows there are in all, when more exist than are loaded. Read out as the size of the grid, and shown beside the loaded count. |
| `nullLabel` | `'null'` | What a `null` cell shows. |
| `id`, `className` | | |

### Column types

A type decides how a column sorts and how it is drawn. Left out, it comes from
the first 200 rows, ignoring empty cells:

| Type | When | Sorted | Drawn |
|---|---|---|---|
| `number` | Every value is a number or reads as one (`'12.5'`). One `n/a` makes the column text. | Numerically | Right-aligned, in tabular figures, digit for digit |
| `date` | Every value is a `Date` or an ISO date string | By time | As given; a `Date` as ISO |
| `boolean` | Every value is `true` or `false` | `false` first | `true`, `false` |
| `json` | Every value is an object or an array | By its text | Compact JSON, cut at 160 characters |
| `string` | Anything else | Without regard to case, digits as numbers (`Item 9` before `Item 10`) | As it is |

`null` and `undefined` are shown as such, dimmed, sort last in both
directions, and are never matched by a filter.

## Events

| Event | Payload |
|---|---|
| `@sort` | `[{ key, direction }]`, in the order the columns are sorted by. Empty when unsorted. |
| `@filter` | `{ text, count }`. `count` is how many rows are left. |
| `@select` | `{ rows, indices }`. `indices` are positions in the rows you passed, not in the view. |
| `@cell` | `{ row, rowIndex, column, value }`. The active cell moved. `rowIndex` is -1 on the header. |
| `@activate` | `{ row, rowIndex }`. Enter on a cell, or a double click. |
| `@copy` | `{ what: 'cell' \| 'row' \| 'range', text }` |
| `@export` | `{ format: 'csv' \| 'json', text, rows }` |
| `@context` | `{ row, rowIndex, column, value, x, y }`. A right click. `x` and `y` are viewport coordinates, for placing a menu. |
| `@end` | `{ loaded }`. The last row on screen came within `endThreshold` rows of the last one loaded. Sent once, and not again until rows were added or replaced. |
| `@columns` | `[{ key, width, pinned, hidden }]`, every column in order. A column was resized, moved, pinned or hidden. Sent when a drag ends, not during it. |
| `@range` | `{ from: { row, column }, to: { row, column }, rows, columns, keys }`, or `null` when nothing is selected any more. Places on show, both corners included; `keys` names the columns. Cell mode only. |
| `@follow` | The same as `@cell`, for a link cell that was followed. |

## Methods

From `componentApi(target)` (`@stacksjs/components/component-api`), where
`target` is the component's element, its id or a selector: `setRows(rows)`, `setColumns(columns)`,
`getView()` (the rows on show, in order), `getSelection()`, `clearSelection()`,
`setFilter(text)`, `setSort([{ key, direction }])`, `exportCsv()`,
`exportJson()` (both return the text without saving it), `download(format)`,
`scrollToRow(viewIndex)`, `focus()`, and `grid()` for the view itself.

| Method | |
|---|---|
| `appendRows(rows)` | Add rows at the end. Nothing on show moves, and the columns are not worked out again. |
| `setRowTotal(total)` | How many rows there are in all, or `null` when nobody knows. |
| `setLoading(loading)` | Show a line under the header, and mark the grid busy to assistive technology. |
| `getColumnState()` | `[{ key, width, pinned, hidden }]`, every column in order. |
| `setColumnState(state)` | Put such a list back. Sends no event. `null` goes back to the columns as described. |
| `moveColumn(key, index)` | Move a column to a place among the ones on show. |
| `pinColumn(key, pinned = true)` | Keep a column at the left edge, or let it go back to its place. |
| `hideColumn(key, hidden = true)` | Take a column off the grid, or put it back. |
| `getRange()` | What `@range` sent last, or `null`. |
| `copySelection(header = false)` | What Cmd/Ctrl+C does, for a menu. Returns the text. |
| `setCellMeta(fn)` | What a cell is besides its value. See [Cells that are more than a value](#cells-that-are-more-than-a-value). |

`moveColumn`, `pinColumn` and `hideColumn` are what a host's own menu calls for
its user, so they send `@columns` as a drag does. `setColumnState` is for
restoring what was saved, and does not.

## More rows than the page holds

A database client shows a page of a table that has millions of rows. The server
sorts and filters it, because the grid holds only some of them.

```html
<DataGrid id="table" manual selection="cell" reorderable nullLabel="NULL"
  @sort="load({ sort: $event })" @filter="load({ filter: $event.text })"
  @end="more($event.loaded)" @columns="save($event)" />
```

```ts
const grid = componentApi('table')
grid.setColumns(columns) // a new table: forgets how the last one was arranged
grid.setColumnState(saved)
grid.setRowTotal(52_000)
grid.setRows(firstPage)

async function more(loaded) {
  grid.setLoading(true)
  grid.appendRows(await page(loaded))
  grid.setLoading(false)
}
```

- **`manual`**: a click on a header still cycles the sort, shows the marks and
  sets `aria-sort`. `setSort()` moves the marks and sends nothing. What is typed
  in the filter is sent and nothing else. New rows are taken for the same table
  again, so widths and order stay as long as the columns are the same.
- **`appendRows()`** takes time for the rows it adds, however many are there.
  The list given to `setRows()` is yours and is never added to: the first append
  after it copies the list, once. When the grid does the sorting itself, added
  rows are sorted in among the others, which costs a sort, and a rectangle of
  cells is let go.
- **`@end`** is sent after a page that does not fill the screen too, so a host
  with nothing more to load has to know that it has nothing more.
- **An arrangement of the columns** (an order, a pin, a hidden column, or a
  restored state) stays through `setRows()`. `setColumns()` starts afresh. A
  state may be restored before the rows are there.
- **A pinned column** keeps its place in the order, is drawn first, and goes
  back to its place when it is let go. A drag moves a column among the pinned
  ones or among the others, never from one to the other.
- **A right click** in cell mode selects the cell under it first, unless it is
  inside the rectangle already selected.

## Cells that are more than a value

`setCellMeta(fn)` takes a function of a row and a column that returns
`{ kind?, title? }`, or nothing for an ordinary cell. It is asked for every cell
drawn, so it should only look things up.

| `kind` | |
|---|---|
| `masked` | Eight dots, whatever the value is. It is never written into the page, copied, exported or found by the filter. The events still carry it, for the host to use. |
| `link` | An arrow on hover, on the side the text does not start from. A click on it, or Cmd/Ctrl and click on the cell, sends `@follow`. A missing value is not a link. |
| `binary` | The text in `title` instead of the value. A value that is not text already is also copied and exported as that. |
| `empty` | A dimmed "empty", to tell an empty text from a cell of spaces. |

For the other kinds, and for none, `title` is the cell's tooltip.

```ts
grid.setCellMeta((row, column) => {
  if (secret.has(column.key)) return { kind: 'masked' }
  if (foreign.has(column.key)) return { kind: 'link', title: foreign.get(column.key) }
  if (row[column.key] === '') return { kind: 'empty' }
})
```

Set it before the rows. And hand rows with secrets in them to `setRows()`: a
bound `:rows` is also written to the page as an attribute, masks or no masks.

## Keys

The grid is one tab stop. Inside it:

| Key | |
|---|---|
| Arrow keys | Move the active cell. Up from the first row reaches the header. |
| Home, End | First and last column of the row. |
| Cmd/Ctrl+Home, Cmd/Ctrl+End | First and last cell of the grid. |
| Page Up, Page Down | A screen of rows. |
| Space | Select or deselect the row. |
| Shift+Up, Shift+Down | Carry the selection along. |
| Cmd/Ctrl+A | Select every row on show. |
| Escape | Clear the selection. |
| Enter | Activate the row. |
| Cmd/Ctrl+C | Copy the cell as JSON. |
| Shift+Cmd/Ctrl+C | Copy the row as JSON. |
| Enter or Space, on a header | Sort by that column. With Shift, add it to the sort. |
| Alt+Left, Alt+Right, on a header | Narrow or widen that column. |
| Shift+Alt+Left, Shift+Alt+Right, on a header | Move that column, with `reorderable`. |
| Cmd/Ctrl+Enter, on a link cell | Follow the link. |

With `selection="cell"`, these are different:

| Key | |
|---|---|
| Shift with any key that moves | Reach further with the rectangle, from the cell it was begun at. |
| Cmd/Ctrl+A | Select every loaded cell. |
| Escape | Clear the rectangle. The active cell stays. |
| Cmd/Ctrl+C | Copy the rectangle, or the active cell, as plain text: tabs between columns, a line for each row, values as stored. `null` is no text. One cell is copied bare. In a rectangle, a value that holds a tab or a line break is quoted the way a spreadsheet does it. |
| Shift+Cmd/Ctrl+C | The same, under a line with the column names. |
| Space | Nothing: there are no rows to select. |

With the pointer: click a header to sort (ascending, descending, none), Shift
and click to sort by a further column, drag a header's right edge to resize,
double click the edge to fit the column. Click a row to select it, Cmd/Ctrl and
click to add or remove one, Shift and click for a range. In cell mode, click or
drag for a rectangle, and Shift and click to reach further with it; a drag held
near an edge scrolls. With `reorderable`, drag a header to move its column, and
press Escape to give the drag up.

## Accessibility

The scroll container is the `grid`, with `aria-rowcount` and `aria-colcount`
for the whole of the data, not for what happens to be drawn. Rows carry
`aria-rowindex` and `aria-selected`, cells `aria-colindex`, headers
`aria-sort`. In cell mode the cells carry `aria-selected` and the rows do not.
Focus stays on the grid and the active cell is named with
`aria-activedescendant`, because the element under a cell is recycled as the
grid scrolls. The row count, and the count after a filter, are announced from a
polite live region.

## Theming

Every colour is a CSS custom property that falls back to one of the library's
role tokens, so an app that has themed its roles has a matching grid in light
and in dark.

- Surfaces and text: `--stx-grid-bg`, `--stx-grid-fg`, `--stx-grid-header-bg`,
  `--stx-grid-header-fg`, `--stx-grid-line`, `--stx-grid-empty-fg`.
- State: `--stx-grid-hover`, `--stx-grid-selected`, `--stx-grid-accent` (the
  active cell, the sort mark, the resize edge).
- By type: `--stx-grid-number`, `--stx-grid-boolean`, `--stx-grid-link` (the
  arrow).
- Pinned columns: `--stx-grid-pinned-bg` and `--stx-grid-pinned-header-bg`,
  which have to be opaque because cells scroll under them (they follow
  `--stx-grid-bg` and `--stx-grid-header-bg`, so set them where those are
  see-through), and `--stx-grid-pinned-line`, the edge beside them.
- Cell ranges: `--stx-grid-range` and `--stx-grid-range-line`.
- `--stx-grid-loading`, the line `setLoading()` shows. It moves only for a
  reader who has not asked for reduced motion.
- The type: `--stx-grid-font`, `--stx-grid-mono`, `--stx-grid-font-size`,
  `--stx-grid-cell-padding`.

`--stx-grid-row-height` and `--stx-grid-header-height` are set by the grid from
its props. Change the props, not the variables: the arithmetic that decides
which rows exist depends on every row being exactly that tall.

## Measured

100,000 rows of 12 columns, headless WebKit on an Apple silicon Mac, timed
around the synchronous work with a forced layout inside the measurement
(`test/data-grid/data-grid-browser.test.ts` prints these on every run). The
clock in WebKit ticks in whole milliseconds.

| | |
|---|---|
| Elements in the grid | 236 (19 rows of 9 cells) |
| `setRows` | 6 ms |
| A vertical scroll step that replaces every row | 2 ms median, 3 ms p95 |
| A horizontal scroll step | under 1 ms median, 1 ms p95 |
| Sort by a number column | 24 ms |
| Sort by a text column of 100,000 distinct values | 170 ms the first time, 17 ms after |
| Sort by a text column of 10 distinct values | 16 ms |
| First filter (builds the search text) | 90 ms |
| A filter after that | 5 ms |
| A column resize step | 1 ms |
| CSV of all 100,000 rows | 110 ms, 14.5 MB |

With everything on (cell mode, two pinned columns, a masked and a link column,
every cell selected; `test/data-grid/data-grid-host-browser.test.ts`):

| | |
|---|---|
| Elements made in 100 scroll steps | 0 |
| A vertical scroll step that replaces every row | 2 ms median, 3 ms p95 |
| A horizontal scroll step | under 1 ms median, 2 ms p95 |
| `appendRows` of 500 rows after 100,000 | under 1 ms median, 1 ms p95 |
| A step of a drag over cells, or of a header | under 1 ms median, 1 ms p95 |
| The text of all 120,500 rows for the clipboard | 130 ms |

## Limits of this version

- **A bound `:rows` is also written to the DOM.** stx reflects a bound value
  onto the component's element as an attribute, as JSON. The grid reads the
  real array and never parses that text, but for 100,000 rows it is 24.5 MB of
  attribute and about 15 ms to make, on every change. Hand a large list to
  `setRows()` instead, which does neither.
- **About 600,000 rows at the default row height.** The body is one element as
  tall as every row, and WebKit stops laying an element out at about 17 million
  pixels. A taller list needs the scroll position scaled, which this version
  does not do.
- **Rows are one height and cells one line.** Long text is cut with an
  ellipsis. Copy the cell, or widen the column, to read it all.
- **A column is fitted by counting characters,** not by measuring text, so a
  proportional font fits approximately.
- **One rectangle at a time.** Cmd/Ctrl and click does not add a second one.
- **Pinned columns are pinned to the left,** and always. Pinned wider than the
  grid, they leave no room to see the others.
- **A finger scrolls.** Dragging to select cells or to move a column takes a
  mouse or a pen; a tap selects a cell.
- **No editing.**
- **Export saves through a link with a `download` attribute.** That works in a
  browser. Whether a given native web view honours it is up to its host;
  `exportCsv()` and `exportJson()` return the text for a host that saves the
  file itself.
