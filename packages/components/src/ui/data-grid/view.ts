/**
 * A data grid in the DOM.
 *
 * One scroll container holds everything: a header that sticks to its top, and
 * a body as tall as every row put together. Only the rows and columns that
 * cross the viewport are elements. A row that scrolls out is handed to the
 * row that scrolls in, so scrolling makes no elements and drops none, and a
 * hundred thousand rows cost what forty do.
 *
 * Focus stays on the container. The active cell is named with
 * `aria-activedescendant`, because the cell a screen reader is on has to keep
 * existing while the elements under it are recycled.
 *
 * Pinned columns are drawn into a box of their own in every row, and in the
 * header, that sticks to the left edge. The browser holds it there, so a
 * sideways scroll moves nothing by script.
 */
import type { GridCell, GridCellKind, GridCellMeta, GridCellMetaReader, GridCellRange, GridColumn, GridColumnState, GridColumnStateInput, GridRange, GridSort, ResolvedColumn } from './core'
import { cellJson, cellKind, cellValue, formatCell, GridModel, moveCell, rowJson, rowRange } from './core'

export interface DataGridOptions<Row = any> {
  rows?: readonly Row[]
  columns?: readonly GridColumn<Row>[] | null
  /** Pixels. Default 28. */
  rowHeight?: number
  /** Pixels. Default 32. */
  headerHeight?: number
  /** Rows drawn past each edge of the viewport. Default 6. */
  overscan?: number
  /** Columns drawn past each edge. Default 2. */
  columnOverscan?: number
  selectable?: boolean
  /** The filter to start with. */
  filter?: string
  /** The name of a downloaded file, without its extension. */
  fileName?: string
  /** Suppress the browser's own menu on a right click, for a host that shows one. */
  contextMenu?: boolean
  /** Pixels Alt+arrow resizes a column by. Default 16. */
  resizeStep?: number
  /** The host sorts and filters: show the marks and report, and leave the rows as given. */
  manual?: boolean
  /** What is selected: whole rows, or a rectangle of cells. Default `row`. */
  selection?: 'row' | 'cell'
  /** Columns can be moved, by dragging a header or from the keyboard. */
  reorderable?: boolean
  /** How many rows before the last loaded one `onEnd` is called. Default 100. */
  endThreshold?: number
  /** How many rows there are in all, when more exist than are loaded. */
  rowTotal?: number | null
  /** What a null cell shows. Default `null`. */
  nullLabel?: string
  cellMeta?: GridCellMetaReader<Row> | null
}

/** Batched state update applied in a single render pass (for switching tabs or reloading a table). */
export interface DataGridUpdate<Row = any> {
  columns?: readonly GridColumn<Row>[] | null
  columnState?: readonly GridColumnStateInput[] | null
  cellMeta?: GridCellMetaReader<Row> | null
  rows?: readonly Row[] | null
  sort?: readonly GridSort[] | null
  rowTotal?: number | null
  loading?: boolean
}

export interface GridCellDetail<Row = any> {
  row: Row | undefined
  /** The row's place in the view. -1 on the header. */
  rowIndex: number
  column: ResolvedColumn<Row> | undefined
  value: unknown
}

export interface DataGridCallbacks<Row = any> {
  onSort?: (sort: GridSort[]) => void
  onFilter?: (detail: { text: string, count: number }) => void
  onSelect?: (detail: { rows: Row[], indices: number[] }) => void
  onCell?: (detail: GridCellDetail<Row>) => void
  onActivate?: (detail: { row: Row, rowIndex: number }) => void
  onCopy?: (detail: { what: 'cell' | 'row' | 'range', text: string }) => void
  onExport?: (detail: { format: 'csv' | 'json', text: string, rows: number }) => void
  onContext?: (detail: GridCellDetail<Row> & { x: number, y: number }) => void
  /** The last row on screen came near the last one loaded. Once, until rows are added or replaced. */
  onEnd?: (detail: { loaded: number }) => void
  /** The columns were resized, moved, pinned or hidden, by anything but `setColumnState`. */
  onColumns?: (state: GridColumnState[]) => void
  /** Another rectangle of cells is selected. Null when none is. */
  onRange?: (range: GridCellRange | null) => void
  /** A link cell was followed. */
  onFollow?: (detail: GridCellDetail<Row>) => void
}

interface RowSlot {
  el: HTMLElement
  /** The view index it is showing, or -1 while it waits in the pool. */
  index: number
  cells: HTMLElement[]
  /** The box the pinned cells are in. Null when no column is pinned. */
  pins: HTMLElement | null
  pinned: HTMLElement[]
  /** Whether its cells carry the ids of a row on show, or of the last one it was. */
  named: boolean
}

/** A header held down, and what became of it. */
interface ColumnDrag {
  column: number
  start: number
  /** Whether it was dragged far enough to be a move. */
  moving: boolean
  /** The column it would land before. */
  gap: number
  /** The line that shows where. */
  mark: HTMLElement | null
}

type Inert = HTMLElement & { __stx_inert_content?: boolean }
type CellElement = HTMLElement & { __dgColumn?: number, __dgKind?: GridCellKind, __dgTitle?: string, __dgRange?: string }
type RowElement = HTMLElement & { __dgRow?: number }

const FILTER_DELAY = 120
/** Pixels a header is dragged before it is a move and no longer a click. */
const DRAG_SLOP = 4
/** How near an edge a drag starts to scroll, and the most it scrolls in a frame. */
const EDGE = 24
const EDGE_STEP = 40
/** The width of the arrow a link cell shows. The stylesheet draws it as wide. */
const LINK_WIDTH = 24
const numberFormat = new Intl.NumberFormat('en-US')

function part(root: HTMLElement, name: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-dg="${name}"]`)
}

/** Ctrl and click is a right click on a Mac, and nothing but one. */
function isMac(): boolean {
  return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || '')
}

/** A press on the way to the menu, or with another button, starts nothing. */
function isPlainPress(event: PointerEvent): boolean {
  return event.button === 0 && event.pointerType !== 'touch' && !(event.ctrlKey && isMac())
}

/** Make `cells` hold exactly `wanted` elements, all children of `parent`. */
function sizeCells(parent: HTMLElement, cells: HTMLElement[], wanted: number, make: () => HTMLElement): void {
  while (cells.length < wanted) {
    const cell = make()
    parent.appendChild(cell)
    cells.push(cell)
  }
  while (cells.length > wanted)
    cells.pop()!.remove()
}

function makeCell(): HTMLElement {
  const cell = document.createElement('div')
  cell.className = 'stx-dg-cell'
  cell.setAttribute('role', 'gridcell')
  cell.appendChild(document.createTextNode(''))
  return cell
}

function makeHead(): HTMLElement {
  const cell = document.createElement('div')
  cell.className = 'stx-dg-head'
  cell.setAttribute('role', 'columnheader')
  const label = document.createElement('span')
  label.className = 'stx-dg-head-label'
  label.appendChild(document.createTextNode(''))
  const mark = document.createElement('span')
  mark.className = 'stx-dg-sort'
  mark.setAttribute('aria-hidden', 'true')
  mark.appendChild(document.createTextNode(''))
  const handle = document.createElement('span')
  handle.className = 'stx-dg-resize'
  handle.setAttribute('aria-hidden', 'true')
  cell.append(label, mark, handle)
  return cell
}

/** The box pinned cells go in: the first thing in its row, so they are read first too. */
function makePins(parent: HTMLElement): HTMLElement {
  const pins = document.createElement('div')
  pins.className = 'stx-dg-pins'
  pins.setAttribute('role', 'presentation')
  parent.prepend(pins)
  return pins
}

/**
 * How wide a digit is in the font the cells are drawn in, so a fitted column
 * does not cut off the end of a number. Read from a canvas, which needs no
 * layout and answers for a grid that is not on show yet.
 */
function digitWidth(element: HTMLElement): number | undefined {
  const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(element)
  const context = document.createElement('canvas').getContext('2d')
  if (!context || !fontSize)
    return undefined
  context.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`
  return context.measureText('0000000000').width / 10 || undefined
}

/** Put text on the clipboard, by the old route where the new one is refused. */
function writeClipboard(text: string): void {
  const fallback = (): void => {
    const field = document.createElement('textarea')
    field.value = text
    field.setAttribute('aria-hidden', 'true')
    field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
    document.body.appendChild(field)
    const active = document.activeElement as HTMLElement | null
    field.select()
    try {
      document.execCommand('copy')
    }
    catch {}
    field.remove()
    active?.focus({ preventScroll: true })
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function')
    navigator.clipboard.writeText(text).catch(fallback)
  else
    fallback()
}

export class DataGridView<Row = any> {
  readonly model: GridModel<Row>

  private readonly scroller: HTMLElement
  private readonly content: HTMLElement
  private readonly header: HTMLElement
  private readonly body: HTMLElement
  private readonly status: HTMLElement | null
  private readonly filterInput: HTMLInputElement | null
  private readonly prefix: string

  private readonly rowHeight: number
  private readonly headerHeight: number
  private readonly overscan: number
  private readonly columnOverscan: number
  private readonly selectable: boolean
  private readonly resizeStep: number
  private fileName: string
  private readonly contextMenu: boolean
  private readonly byCell: boolean
  private readonly reorderable: boolean
  private readonly endThreshold: number
  private rowTotal: number | null

  private readonly slots: Map<number, RowSlot> = new Map()
  private readonly pool: RowSlot[] = []
  private headerCells: HTMLElement[] = []
  private headerPins: HTMLElement | null = null
  private pinnedHeads: HTMLElement[] = []
  private rows: GridRange = { start: 0, end: 0 }
  private cols: GridRange = { start: 0, end: 0 }
  /** Bumped whenever what a drawn cell shows may have changed. */
  private stale = true
  private active: GridCell = { row: 0, column: 0 }
  private activeEl: HTMLElement | null = null
  private filterTimer: ReturnType<typeof setTimeout> | null = null
  private resize: { column: number, start: number, width: number, pointer: number, handle: HTMLElement } | null = null
  /** The rectangle selected, from where it was begun to where it reaches. */
  private range: { anchor: GridCell, head: GridCell } | null = null
  private shownRange: GridCellRange | null = null
  private drag: ColumnDrag | null = null
  /** A press was already dealt with, so the click that ends it is not another one. */
  private pressed: 'no' | 'cell' | 'dragged' = 'no'
  private stopTracking: (() => void) | null = null
  private endReported = false
  private endTicket = 0
  private loading: HTMLElement | null = null
  private destroyed = false
  private observer: ResizeObserver | null = null
  private readonly disposers: Array<() => void> = []

  constructor(private readonly root: HTMLElement, options: DataGridOptions<Row> = {}, private readonly callbacks: DataGridCallbacks<Row> = {}) {
    const scroller = part(root, 'scroller')
    const content = part(root, 'content')
    const header = part(root, 'header')
    const body = part(root, 'body')
    if (!scroller || !content || !header || !body)
      throw new Error('DataGridView: the root is missing its scroller, content, header or body')

    this.scroller = scroller
    this.content = content
    this.header = header
    this.body = body
    this.status = part(root, 'status')
    this.filterInput = part(root, 'filter') as HTMLInputElement | null
    this.prefix = scroller.id || `data-grid-${Math.random().toString(36).slice(2, 8)}`

    this.rowHeight = Math.max(8, options.rowHeight ?? 28)
    this.headerHeight = Math.max(8, options.headerHeight ?? 32)
    this.overscan = options.overscan ?? 6
    this.columnOverscan = options.columnOverscan ?? 2
    this.selectable = options.selectable !== false
    this.resizeStep = options.resizeStep ?? 16
    this.fileName = options.fileName || 'data'
    this.contextMenu = Boolean(options.contextMenu)
    this.byCell = this.selectable && options.selection === 'cell'
    this.reorderable = Boolean(options.reorderable)
    this.endThreshold = Math.max(0, options.endThreshold ?? 100)
    this.rowTotal = this.readTotal(options.rowTotal)

    // What the cells hold is data. A value with braces in it is text, and the
    // stx runtime must never read it as an expression.
    ;(this.header as Inert).__stx_inert_content = true
    ;(this.body as Inert).__stx_inert_content = true

    root.style.setProperty('--stx-grid-row-height', `${this.rowHeight}px`)
    root.style.setProperty('--stx-grid-header-height', `${this.headerHeight}px`)

    if (this.byCell)
      root.setAttribute('data-selection', 'cell')
    if (this.reorderable)
      root.setAttribute('data-reorderable', '')

    this.model = new GridModel<Row>(options.rows ?? [], options.columns ?? null, {
      manual: options.manual,
      nullLabel: options.nullLabel,
      cellMeta: options.cellMeta,
      charWidth: digitWidth(this.body),
    })
    if (options.filter) {
      this.model.setFilter(options.filter)
      if (this.filterInput)
        this.filterInput.value = options.filter
    }

    this.listen(this.scroller, 'scroll', () => this.render())
    this.listen(this.scroller, 'keydown', event => this.onKeyDown(event as KeyboardEvent))
    this.listen(this.body, 'click', event => this.onBodyClick(event as MouseEvent))
    this.listen(this.body, 'dblclick', event => this.onBodyDoubleClick(event as MouseEvent))
    if (this.byCell)
      this.listen(this.body, 'pointerdown', event => this.onCellPress(event as PointerEvent))
    this.listen(this.body, 'contextmenu', event => this.onContextMenu(event as MouseEvent))
    this.listen(this.header, 'click', event => this.onHeaderClick(event as MouseEvent))
    this.listen(this.header, 'dblclick', event => this.onHeaderDoubleClick(event as MouseEvent))
    this.listen(this.header, 'pointerdown', event => this.onHeaderPress(event as PointerEvent))
    this.listen(this.header, 'pointermove', event => this.onResizeMove(event as PointerEvent))
    this.listen(this.header, 'pointerup', event => this.onResizeEnd(event as PointerEvent))
    this.listen(this.header, 'pointercancel', event => this.onResizeEnd(event as PointerEvent))
    if (this.filterInput)
      this.listen(this.filterInput, 'input', () => this.onFilterInput())
    const csv = part(root, 'export-csv')
    const json = part(root, 'export-json')
    if (csv)
      this.listen(csv, 'click', () => this.download('csv'))
    if (json)
      this.listen(json, 'click', () => this.download('json'))

    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => {
        this.sizeLoading()
        this.render()
      })
      this.observer.observe(this.scroller)
    }

    this.refresh()
    root.setAttribute('data-dg-ready', '')
  }

  // The data

  setRows(rows: readonly Row[] | null | undefined): void {
    this.model.setRows(rows)
    // A host that sorts answers a key pressed on a header with new rows. The
    // keyboard is still on that header.
    const row = this.model.manual && this.active.row < 0 ? -1 : Math.min(0, this.model.count - 1)
    this.active = { row, column: Math.min(this.active.column, Math.max(0, this.model.columns.length - 1)) }
    this.scroller.scrollTop = 0
    this.endReported = false
    this.setRange(null)
    this.refresh()
  }

  /**
   * Add rows after the last one. Nothing on show moves: not the scroll
   * position, the active cell, the selection or the columns.
   */
  appendRows(rows: readonly Row[] | null | undefined): void {
    const model = this.model
    if (!Array.isArray(rows) || rows.length === 0)
      return
    if (model.rows.length === 0) {
      this.setRows(rows)
      return
    }
    const source = this.active.row >= 0 ? model.view[this.active.row] : -1
    if (model.appendRows(rows)) {
      // Sorted in among the others: the active cell goes with its row, and a
      // rectangle of rows that are no longer neighbours is not one.
      if (source >= 0)
        this.active = { row: model.view.indexOf(source), column: this.active.column }
      this.dropRange()
      this.stale = true
    }
    this.endReported = false
    this.size()
    this.render()
    this.paintStatus()
  }

  setColumns(columns: readonly GridColumn<Row>[] | null | undefined): void {
    this.model.setColumns(columns)
    this.active = { row: this.active.row, column: Math.min(this.active.column, Math.max(0, this.model.columns.length - 1)) }
    this.setRange(null)
    this.refresh()
  }

  /** How many rows there are in all, loaded or not. Null when nobody knows. */
  setRowTotal(total: number | null | undefined): void {
    this.rowTotal = this.readTotal(total)
    this.size()
    this.paintStatus()
  }

  /** Show that more is on its way: a line under the header, and `aria-busy`. */
  setLoading(loading: boolean): void {
    if (Boolean(loading) === Boolean(this.loading))
      return
    if (!loading) {
      this.loading!.remove()
      this.loading = null
      this.scroller.removeAttribute('aria-busy')
      return
    }
    const line = document.createElement('div')
    line.className = 'stx-dg-loading'
    line.setAttribute('aria-hidden', 'true')
    line.appendChild(document.createElement('div'))
    this.header.appendChild(line)
    this.loading = line
    this.sizeLoading()
    this.scroller.setAttribute('aria-busy', 'true')
  }

  /** What a cell is besides its value. The function is asked again for every cell drawn, so keep it cheap. */
  setCellMeta(read: GridCellMetaReader<Row> | null | undefined): void {
    this.model.setCellMeta(read)
    this.settle()
  }

  /**
   * Apply any combination of columns, columnState, cellMeta, sort, rows, rowTotal
   * and loading in a single refresh pass so tab switches do not render four times.
   */
  update(patch: DataGridUpdate<Row>): void {
    let needsRefresh = false
    let dropSelection = false
    const hadRows = 'rows' in patch
    const hadColumns = 'columns' in patch
    const hadColumnState = 'columnState' in patch
    const hadSort = 'sort' in patch
    const hadCellMeta = 'cellMeta' in patch
    const hadRowTotal = 'rowTotal' in patch

    if (hadCellMeta) {
      this.model.setCellMeta(patch.cellMeta)
      needsRefresh = true
    }
    if (hadColumns) {
      this.model.setColumns(patch.columns)
      needsRefresh = true
      dropSelection = true
    }
    if (hadColumnState) {
      this.model.setColumnState(patch.columnState)
      needsRefresh = true
      dropSelection = true
    }
    if (hadSort) {
      this.model.setSort(patch.sort)
      needsRefresh = true
      if (!this.model.manual)
        dropSelection = true
    }
    if (hadRows) {
      this.model.setRows(patch.rows)
      needsRefresh = true
      dropSelection = true
    }
    if (hadRowTotal)
      this.rowTotal = this.readTotal(patch.rowTotal)
    if ('loading' in patch)
      this.setLoading(Boolean(patch.loading))

    if (hadRows) {
      const row = this.model.manual && this.active.row < 0 ? -1 : Math.min(0, this.model.count - 1)
      this.active = { row, column: Math.min(this.active.column, Math.max(0, this.model.columns.length - 1)) }
      this.scroller.scrollTop = 0
      this.endReported = false
    }
    else if (hadColumns || hadColumnState) {
      this.active = {
        row: Math.min(this.active.row, this.model.count - 1),
        column: Math.min(this.active.column, Math.max(0, this.model.columns.length - 1)),
      }
    }
    else if (hadCellMeta) {
      this.active = { row: Math.min(this.active.row, this.model.count - 1), column: this.active.column }
    }

    if (dropSelection)
      this.setRange(null)

    if (needsRefresh) {
      this.refresh()
    }
    else if (hadRowTotal) {
      this.size()
      this.paintStatus()
    }
  }

  // The columns

  /** Every column in order, hidden ones too. */
  getColumnState(): GridColumnState[] {
    return this.model.columnState()
  }

  /** Put back what `onColumns` reported. Does not report it again. Null goes back to the columns as described. */
  setColumnState(state: readonly GridColumnStateInput[] | null | undefined): void {
    this.changeColumns(() => {
      this.model.setColumnState(state)
      return true
    }, false)
  }

  /** Move a column to a place among the ones on show, within the pinned ones or within the others. */
  moveColumn(key: string, index: number): void {
    const from = this.model.columns.findIndex(column => column.key === key)
    if (from >= 0)
      this.changeColumns(() => this.model.moveColumn(from, index) !== from)
  }

  pinColumn(key: string, pinned = true): void {
    this.changeColumns(() => this.model.pinColumn(key, pinned))
  }

  hideColumn(key: string, hidden = true): void {
    this.changeColumns(() => this.model.hideColumn(key, hidden))
  }

  /** Change the columns, keep the active cell in the column it was in, and say so. */
  private changeColumns(change: () => boolean, report = true): void {
    const model = this.model
    const column = model.columns[this.active.column]
    if (!change())
      return
    const at = column ? model.columns.findIndex(entry => entry.key === column.key) : -1
    this.active = { row: this.active.row, column: at >= 0 ? at : Math.max(0, Math.min(model.columns.length - 1, this.active.column)) }
    this.dropRange()
    this.settle()
    if (report)
      this.reportColumns()
  }

  /** Draw everything again after a change that may have left fewer rows. */
  private settle(): void {
    this.active = { row: Math.min(this.active.row, this.model.count - 1), column: this.active.column }
    this.refresh()
  }

  private reportColumns(): void {
    this.callbacks.onColumns?.(this.model.columnState())
  }

  private readTotal(total: number | null | undefined): number | null {
    return typeof total === 'number' && Number.isFinite(total) && total >= 0 ? Math.floor(total) : null
  }

  setFilter(text: string | null | undefined): void {
    const next = text == null ? '' : String(text)
    if (this.filterInput && this.filterInput.value !== next)
      this.filterInput.value = next
    // Told by the host that filters what the filter is: there is nobody to tell.
    if (this.model.manual)
      this.model.setFilter(next)
    else
      this.applyFilter(next)
  }

  setSort(sort: readonly GridSort[] | null | undefined): void {
    this.model.setSort(sort)
    if (!this.model.manual)
      this.dropRange()
    this.refresh()
  }

  setFileName(name: string): void {
    this.fileName = name || 'data'
  }

  /** The rows on show, in order. */
  getView(): Row[] {
    return this.model.viewRows()
  }

  getSelection(): { rows: Row[], indices: number[] } {
    const indices = this.model.selectedIndices()
    return { rows: indices.map(index => this.model.rows[index]), indices }
  }

  /** The rectangle of cells selected, in places on show. Null when there is none. */
  getRange(): GridCellRange | null {
    return this.range ? this.model.rangeBetween(this.range.anchor, this.range.head) : null
  }

  /** Copy what Cmd/Ctrl+C would. In cell mode, `header` puts the column names above. Returns the text. */
  copySelection(header = false): string {
    return this.byCell ? this.copyRange(header) : this.copy('cell')
  }

  clearSelection(): void {
    if (this.byCell) {
      this.setRange(null)
      return
    }
    this.model.clearSelection()
    this.paintSelection()
    this.reportSelection()
  }

  exportCsv(): string {
    return this.model.toCsv()
  }

  exportJson(): string {
    return this.model.toJson()
  }

  /** Save the rows on show as a file. Returns its text. */
  download(format: 'csv' | 'json'): string {
    const text = format === 'json' ? this.model.toJson() : this.model.toCsv()
    const blob = new Blob([text], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${this.fileName}.${format}`
    link.style.display = 'none'
    this.root.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    this.callbacks.onExport?.({ format, text, rows: this.model.count })
    return text
  }

  scrollToRow(viewIndex: number): void {
    const index = Math.max(0, Math.min(this.model.count - 1, viewIndex))
    this.revealRow(index)
    this.render()
  }

  focus(): void {
    this.scroller.focus({ preventScroll: true })
  }

  /** The cell the keyboard is on. Row -1 is the header. */
  getActiveCell(): GridCell {
    return { ...this.active }
  }

  setActiveCell(row: number, column: number): void {
    this.moveTo({ row, column }, false)
  }

  destroy(): void {
    this.destroyed = true
    this.stopTracking?.()
    this.setLoading(false)
    this.observer?.disconnect()
    if (this.filterTimer)
      clearTimeout(this.filterTimer)
    for (const dispose of this.disposers) dispose()
    this.header.replaceChildren()
    this.headerCells = []
    this.pinnedHeads = []
    this.headerPins = null
    this.body.replaceChildren()
    this.slots.clear()
    this.pool.length = 0
    this.root.removeAttribute('data-dg-ready')
  }

  // Drawing

  /** Everything may have changed: size the content and draw it all again. */
  refresh(): void {
    this.size()
    this.stale = true
    this.render()
    this.paintStatus()
  }

  private size(): void {
    const model = this.model
    this.content.style.width = `${model.totalWidth}px`
    this.content.style.height = `${this.headerHeight + model.count * this.rowHeight}px`
    this.header.style.width = `${model.totalWidth}px`
    this.body.style.height = `${model.count * this.rowHeight}px`
    this.scroller.setAttribute('aria-rowcount', String(this.total() + 1))
    this.scroller.setAttribute('aria-colcount', String(model.columns.length))
    this.root.toggleAttribute('data-empty', model.count === 0)
  }

  /** How many rows the grid stands for. A filter of its own only ever sees the loaded ones. */
  private total(): number {
    const model = this.model
    const filtered = !model.manual && model.filter.trim() !== ''
    return this.rowTotal === null || filtered ? model.count : Math.max(this.rowTotal, model.count)
  }

  private sizeLoading(): void {
    if (this.loading)
      (this.loading.firstElementChild as HTMLElement).style.width = `${this.scroller.clientWidth}px`
  }

  /** Tell the host once when the last row on screen comes near the last one loaded. */
  private checkEnd(): void {
    const count = this.model.count
    const room = this.scroller.clientHeight - this.headerHeight
    if (this.endReported || !this.callbacks.onEnd || count === 0 || room <= 0)
      return
    const last = Math.min(count, Math.ceil((this.scroller.scrollTop + room) / this.rowHeight))
    if (count - last > this.endThreshold)
      return
    this.endReported = true
    // After this turn: a host that adds rows right away must not do it from
    // inside a draw, or before it has been handed the grid.
    const ticket = ++this.endTicket
    queueMicrotask(() => {
      if (!this.destroyed && ticket === this.endTicket)
        this.callbacks.onEnd?.({ loaded: this.model.rows.length })
    })
  }

  /**
   * Draw what the viewport shows now. Called on every scroll, so it does only
   * what moved: rows that came in are filled, rows that left are pooled, and
   * the cells of a row that stayed are untouched unless the columns shifted.
   */
  render(): void {
    const model = this.model
    const scroller = this.scroller
    const rows = rowRange(scroller.scrollTop, Math.max(0, scroller.clientHeight - this.headerHeight), this.rowHeight, model.count, this.overscan)
    const cols = model.columnRange(scroller.scrollLeft, scroller.clientWidth, this.columnOverscan)
    const columnsMoved = this.stale || cols.start !== this.cols.start || cols.end !== this.cols.end
    // The pinned cells of a row that stayed are the same however far the rest scrolled.
    const all = this.stale

    this.checkEnd()
    if (!columnsMoved && rows.start === this.rows.start && rows.end === this.rows.end)
      return

    this.rows = rows
    this.cols = cols

    if (columnsMoved)
      this.renderHeader()

    for (const [index, slot] of this.slots) {
      if (index < rows.start || index >= rows.end) {
        this.slots.delete(index)
        slot.index = -1
        slot.el.style.display = 'none'
        this.pool.push(slot)
      }
    }

    for (let index = rows.start; index < rows.end; index++) {
      let slot = this.slots.get(index)
      if (slot) {
        if (columnsMoved)
          this.fill(slot, all)
        continue
      }
      slot = this.pool.pop() ?? this.createSlot()
      slot.index = index
      slot.el.style.display = ''
      this.slots.set(index, slot)
      this.fill(slot, true)
    }

    // A row left waiting still carries the ids of the cells it showed, and the
    // active cell is found by its id: there must not be two of them.
    for (const slot of this.pool) {
      if (!slot.named)
        continue
      slot.named = false
      for (const cell of slot.pinned) cell.removeAttribute('id')
      for (const cell of slot.cells) cell.removeAttribute('id')
    }

    this.stale = false
    this.paintActive()
  }

  private createSlot(): RowSlot {
    const el = document.createElement('div')
    el.className = 'stx-dg-row'
    el.setAttribute('role', 'row')
    this.body.appendChild(el)
    return { el, index: -1, cells: [], pins: null, pinned: [], named: false }
  }

  private fill(slot: RowSlot, all: boolean): void {
    const model = this.model
    const index = slot.index
    const row = model.rowAt(index)
    const selected = this.selectable && !this.byCell && model.isSelected(index)
    const el = slot.el as RowElement
    const range = this.byCell ? this.getRange() : null

    slot.named = true
    el.__dgRow = index
    el.style.transform = `translateY(${index * this.rowHeight}px)`
    el.setAttribute('aria-rowindex', String(index + 2))
    if (this.selectable && !this.byCell)
      el.setAttribute('aria-selected', selected ? 'true' : 'false')

    if (all) {
      const pinned = model.pinnedCount
      if (pinned > 0 && !slot.pins)
        slot.pins = makePins(el)
      if (slot.pins) {
        sizeCells(slot.pins, slot.pinned, pinned, makeCell)
        slot.pins.style.width = `${model.pinnedWidth}px`
        for (let position = 0; position < pinned; position++)
          this.fillCell(slot.pinned[position], index, position, row, selected, range)
        if (pinned === 0) {
          slot.pins.remove()
          slot.pins = null
        }
      }
    }

    const wanted = this.cols.end - this.cols.start
    sizeCells(el, slot.cells, wanted, makeCell)
    for (let position = 0; position < wanted; position++)
      this.fillCell(slot.cells[position], index, this.cols.start + position, row, selected, range)
  }

  private fillCell(cell: CellElement, index: number, columnIndex: number, row: Row | undefined, selected: boolean, range: GridCellRange | null): void {
    const model = this.model
    const column = model.columns[columnIndex]
    const value = row === undefined ? undefined : cellValue(row, column)
    const meta = model.cellMeta === null ? undefined : model.metaOf(row, column)
    const kind = cellKind(value)

    cell.__dgColumn = columnIndex
    cell.id = `${this.prefix}-r${index}-c${columnIndex}`
    cell.style.left = `${model.offsetOf(columnIndex)}px`
    cell.style.width = `${column.width}px`
    cell.setAttribute('aria-colindex', String(columnIndex + 1))
    cell.setAttribute('data-type', column.type)
    cell.setAttribute('data-align', column.align)
    if (meta?.kind === 'empty')
      cell.setAttribute('data-empty', 'empty')
    else if (kind === 'value' || meta?.kind === 'masked' || meta?.kind === 'binary')
      cell.removeAttribute('data-empty')
    else
      cell.setAttribute('data-empty', kind)
    if (this.byCell)
      this.markCell(cell, index, columnIndex, range)
    else if (this.selectable)
      cell.setAttribute('aria-selected', selected ? 'true' : 'false')
    if (meta !== undefined || cell.__dgKind !== undefined || cell.__dgTitle !== undefined)
      this.describeCell(cell, meta, kind !== 'value')
    // The text node is the cell's own and is kept: only its value changes.
    ;(cell.firstChild as Text).data = meta === undefined && value !== null
      ? (typeof value === 'string' ? value : formatCell(value, column.type))
      : model.cellText(value, column, meta)
  }

  /** What a cell is besides its text. Touched only when it differs from what the element said last. */
  private describeCell(cell: CellElement, meta: GridCellMeta | undefined, missing: boolean): void {
    // There is nothing at the other end of a link that is null.
    const kind = missing && meta?.kind === 'link' ? undefined : meta?.kind
    const title = kind === 'binary' ? undefined : meta?.title
    if (cell.__dgKind !== kind) {
      cell.__dgKind = kind
      if (kind)
        cell.setAttribute('data-kind', kind)
      else
        cell.removeAttribute('data-kind')
      if (kind === 'masked')
        cell.setAttribute('aria-label', 'Hidden value')
      else
        cell.removeAttribute('aria-label')
    }
    if (cell.__dgTitle !== title) {
      cell.__dgTitle = title
      if (title)
        cell.setAttribute('title', title)
      else
        cell.removeAttribute('title')
    }
  }

  /** Whether a cell is in the selected rectangle, and which of its edges it is on. */
  private markCell(cell: CellElement, row: number, column: number, range: GridCellRange | null): void {
    let mark = ''
    if (range && row >= range.from.row && row <= range.to.row && column >= range.from.column && column <= range.to.column) {
      mark = 'in'
      if (row === range.from.row)
        mark += ' top'
      if (row === range.to.row)
        mark += ' bottom'
      if (column === range.from.column)
        mark += ' left'
      if (column === range.to.column)
        mark += ' right'
    }
    if (cell.__dgRange === mark)
      return
    cell.__dgRange = mark
    cell.setAttribute('aria-selected', mark ? 'true' : 'false')
    if (mark)
      cell.setAttribute('data-range', mark)
    else
      cell.removeAttribute('data-range')
  }

  private renderHeader(): void {
    const model = this.model
    const pinned = model.pinnedCount
    if (pinned > 0 && !this.headerPins)
      this.headerPins = makePins(this.header)
    if (this.headerPins) {
      sizeCells(this.headerPins, this.pinnedHeads, pinned, makeHead)
      this.headerPins.style.width = `${model.pinnedWidth}px`
      for (let position = 0; position < pinned; position++)
        this.fillHead(this.pinnedHeads[position], position)
      if (pinned === 0) {
        this.headerPins.remove()
        this.headerPins = null
      }
    }

    const wanted = this.cols.end - this.cols.start
    sizeCells(this.header, this.headerCells, wanted, makeHead)
    for (let position = 0; position < wanted; position++)
      this.fillHead(this.headerCells[position], this.cols.start + position)
  }

  private fillHead(cell: CellElement, columnIndex: number): void {
    const model = this.model
    const column = model.columns[columnIndex]
    const sorted = model.sortOf(column.key)

    cell.__dgColumn = columnIndex
    cell.id = `${this.prefix}-h-c${columnIndex}`
    cell.style.left = `${model.offsetOf(columnIndex)}px`
    cell.style.width = `${column.width}px`
    cell.setAttribute('aria-colindex', String(columnIndex + 1))
    cell.setAttribute('data-align', column.align)
    cell.toggleAttribute('data-sortable', column.sortable)
    cell.toggleAttribute('data-moving', this.drag !== null && this.drag.moving && this.drag.column === columnIndex)
    if (column.sortable)
      cell.setAttribute('aria-sort', sorted ? (sorted.direction === 'asc' ? 'ascending' : 'descending') : 'none')
    else
      cell.removeAttribute('aria-sort')
    ;(cell.children[0].firstChild as Text).data = column.label
    // An arrow, and the column's place when several are sorted by.
    ;(cell.children[1].firstChild as Text).data = sorted
      ? `${sorted.direction === 'asc' ? '▲' : '▼'}${model.sort.length > 1 ? sorted.priority : ''}`
      : ''
  }

  private cellElement(cell: GridCell): HTMLElement | null {
    const slot = cell.row < 0 ? null : this.slots.get(cell.row)
    if (cell.row >= 0 && !slot)
      return null
    if (cell.column < this.model.pinnedCount)
      return (slot ? slot.pinned : this.pinnedHeads)[cell.column] ?? null
    if (cell.column < this.cols.start || cell.column >= this.cols.end)
      return null
    return (slot ? slot.cells : this.headerCells)[cell.column - this.cols.start] ?? null
  }

  /** Mark the active cell, and tell assistive technology which one it is. */
  private paintActive(): void {
    const next = this.cellElement(this.active)
    if (this.activeEl && this.activeEl !== next)
      this.activeEl.removeAttribute('data-active')
    this.activeEl = next
    if (next) {
      next.setAttribute('data-active', '')
      this.scroller.setAttribute('aria-activedescendant', next.id)
    }
    else {
      this.scroller.removeAttribute('aria-activedescendant')
    }
  }

  private paintSelection(): void {
    if (!this.selectable || this.byCell)
      return
    for (const [index, slot] of this.slots) {
      const value = this.model.isSelected(index) ? 'true' : 'false'
      slot.el.setAttribute('aria-selected', value)
      for (const cell of slot.pinned)
        cell.setAttribute('aria-selected', value)
      for (const cell of slot.cells)
        cell.setAttribute('aria-selected', value)
    }
    this.paintStatus()
  }

  private paintRange(): void {
    const range = this.getRange()
    for (const [index, slot] of this.slots) {
      for (let position = 0; position < slot.pinned.length; position++)
        this.markCell(slot.pinned[position], index, position, range)
      for (let position = 0; position < slot.cells.length; position++)
        this.markCell(slot.cells[position], index, this.cols.start + position, range)
    }
    this.paintStatus()
  }

  /** Select another rectangle, or none, and say so when it is another one. */
  private setRange(range: { anchor: GridCell, head: GridCell } | null): void {
    if (!this.byCell)
      return
    this.range = range
    const next = this.getRange()
    if (!next)
      this.range = null
    const before = this.shownRange
    if (next === before || (next && before && next.from.row === before.from.row && next.to.row === before.to.row
      && next.from.column === before.from.column && next.to.column === before.to.column && next.keys.join('\u0001') === before.keys.join('\u0001'))) {
      return
    }
    this.shownRange = next
    this.paintRange()
    this.callbacks.onRange?.(next)
  }

  /** The cells under a rectangle are others now. One cell goes with the active one, and more than one is let go. */
  private dropRange(): void {
    const range = this.shownRange
    if (range)
      this.setRange(range.rows === 1 && range.columns === 1 && this.active.row >= 0 ? { anchor: this.active, head: this.active } : null)
  }

  private paintStatus(): void {
    if (!this.status)
      return
    const model = this.model
    const loaded = model.rows.length
    const total = model.count === loaded ? Math.max(loaded, this.total()) : loaded
    let text = model.count === total
      ? `${numberFormat.format(total)} ${total === 1 ? 'row' : 'rows'}`
      : `${numberFormat.format(model.count)} of ${numberFormat.format(total)} rows`
    if (model.selected.size > 0)
      text += `, ${numberFormat.format(model.selected.size)} selected`
    const range = this.shownRange
    if (range && range.rows * range.columns > 1)
      text += `, ${numberFormat.format(range.rows * range.columns)} cells selected`
    if (this.status.textContent !== text)
      this.status.textContent = text
  }

  // Moving about

  private revealRow(index: number): void {
    const scroller = this.scroller
    const top = index * this.rowHeight
    const room = scroller.clientHeight - this.headerHeight
    if (top < scroller.scrollTop)
      scroller.scrollTop = top
    else if (top + this.rowHeight > scroller.scrollTop + room)
      scroller.scrollTop = top + this.rowHeight - room
  }

  private revealColumn(index: number): void {
    const model = this.model
    // A pinned column is always in view, and covers what scrolls under it.
    if (index < model.pinnedCount)
      return
    const scroller = this.scroller
    const left = model.offsetOf(index) - model.pinnedWidth
    const right = model.offsetOf(index + 1)
    if (left < scroller.scrollLeft)
      scroller.scrollLeft = left
    else if (right > scroller.scrollLeft + scroller.clientWidth)
      scroller.scrollLeft = Math.min(left, right - scroller.clientWidth)
  }

  private detail(cell: GridCell): GridCellDetail<Row> {
    return {
      row: this.model.rowAt(cell.row),
      rowIndex: cell.row,
      column: this.model.columns[cell.column],
      value: cell.row < 0 ? undefined : this.model.valueAt(cell.row, cell.column),
    }
  }

  /**
   * Make a cell the active one and bring it into view. In cell mode it is
   * selected with it: on its own, or as the far corner of the rectangle begun
   * before, with `carry`.
   */
  private moveTo(cell: GridCell, report = true, carry = false): void {
    const model = this.model
    const next = {
      row: Math.max(-1, Math.min(model.count - 1, cell.row)),
      column: Math.max(0, Math.min(model.columns.length - 1, cell.column)),
    }
    const anchor = carry ? (this.range?.anchor ?? this.active) : next
    this.active = next
    if (next.row >= 0)
      this.revealRow(next.row)
    this.revealColumn(next.column)
    this.render()
    this.paintActive()
    this.setRange(next.row >= 0 ? { anchor: anchor.row >= 0 ? anchor : next, head: next } : null)
    if (report)
      this.callbacks.onCell?.(this.detail(next))
  }

  private reportSelection(): void {
    this.callbacks.onSelect?.(this.getSelection())
  }

  private applyFilter(text: string): void {
    const count = this.model.setFilter(text)
    if (this.model.manual) {
      this.callbacks.onFilter?.({ text, count })
      return
    }
    this.setRange(null)
    this.active = { row: Math.min(0, count - 1), column: this.active.column }
    this.scroller.scrollTop = 0
    this.refresh()
    this.callbacks.onFilter?.({ text, count })
  }

  private sortBy(columnIndex: number, additive: boolean): void {
    const column = this.model.columns[columnIndex]
    if (!column || !column.sortable)
      return
    const sort = this.model.toggleSort(column.key, additive)
    if (!this.model.manual)
      this.dropRange()
    this.refresh()
    this.callbacks.onSort?.([...sort])
  }

  private setColumnWidth(columnIndex: number, width: number): void {
    this.model.resizeColumn(columnIndex, width)
    this.content.style.width = `${this.model.totalWidth}px`
    this.header.style.width = `${this.model.totalWidth}px`
    this.stale = true
    this.render()
  }

  private copy(what: 'cell' | 'row'): string {
    if (this.active.row < 0)
      return ''
    const model = this.model
    const row = model.rowAt(this.active.row)
    const column = model.columns[this.active.column]
    if (row === undefined || !column)
      return ''
    const text = what === 'row' ? rowJson(row, model.columns, model.outValue) : cellJson(model.outValue(row, column))
    writeClipboard(text)
    this.callbacks.onCopy?.({ what, text })
    return text
  }

  /** Copy the selected rectangle, or the active cell when there is none, as plain text. */
  private copyRange(header: boolean): string {
    const range = this.getRange() ?? (this.active.row >= 0 ? this.model.rangeBetween(this.active, this.active) : null)
    if (!range)
      return ''
    const text = this.model.rangeText(range, header)
    writeClipboard(text)
    this.callbacks.onCopy?.({ what: range.rows * range.columns > 1 ? 'range' : 'cell', text })
    return text
  }

  // Events

  private listen(target: HTMLElement, type: string, handler: (event: Event) => void): void {
    target.addEventListener(type, handler)
    this.disposers.push(() => target.removeEventListener(type, handler))
  }

  private cellFrom(event: Event): GridCell | null {
    const target = event.target as HTMLElement | null
    const cell = target?.closest<HTMLElement>('.stx-dg-cell') as CellElement | null
    const row = cell?.closest<HTMLElement>('.stx-dg-row') as RowElement | null
    if (!cell || !row || cell.__dgColumn === undefined || row.__dgRow === undefined)
      return null
    return { row: row.__dgRow, column: cell.__dgColumn }
  }

  private headFrom(event: Event): { column: number, onHandle: boolean, handle: HTMLElement | null } | null {
    const target = event.target as HTMLElement | null
    const head = target?.closest<HTMLElement>('.stx-dg-head') as CellElement | null
    if (!head || head.__dgColumn === undefined)
      return null
    const handle = target!.closest<HTMLElement>('.stx-dg-resize')
    return { column: head.__dgColumn, onHandle: Boolean(handle), handle }
  }

  /** The cell at a point of the window, or the nearest one to it. */
  private cellAtPoint(clientX: number, clientY: number): GridCell {
    const model = this.model
    const scroller = this.scroller
    const box = scroller.getBoundingClientRect()
    const x = Math.max(0, Math.min(scroller.clientWidth - 1, clientX - box.left - scroller.clientLeft))
    const y = Math.max(this.headerHeight, Math.min(scroller.clientHeight - 1, clientY - box.top - scroller.clientTop))
    const row = Math.floor((scroller.scrollTop + y - this.headerHeight) / this.rowHeight)
    const column = x < model.pinnedWidth ? model.columnAt(x) : Math.max(model.pinnedCount, model.columnAt(scroller.scrollLeft + x))
    return { row: Math.max(0, Math.min(model.count - 1, row)), column: Math.min(model.columns.length - 1, column) }
  }

  /** Follow a pointer until it is let go, wherever it goes. `done` is told whether it was let go or taken away. */
  private track(pointer: number, move: (event: PointerEvent) => void, done: (completed: boolean) => void): void {
    this.stopTracking?.()
    const onMove = (event: PointerEvent): void => {
      if (event.pointerId === pointer)
        move(event)
    }
    const finish = (completed: boolean): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      this.stopTracking = null
      done(completed)
    }
    const onUp = (event: PointerEvent): void => {
      if (event.pointerId === pointer)
        finish(true)
    }
    const onCancel = (event: PointerEvent): void => {
      if (event.pointerId === pointer)
        finish(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    this.stopTracking = () => finish(false)
  }

  /**
   * Scroll while a drag is held near an edge, a little faster the nearer it is
   * to the edge or the further past it, and say so after each step.
   */
  private edgeScroller(sideways: boolean, upAndDown: boolean, step: () => void): { at: (x: number, y: number, pastPins: boolean) => void, stop: () => void } {
    const scroller = this.scroller
    let frame = 0
    let dx = 0
    let dy = 0
    const speed = (position: number, start: number, end: number): number => {
      const before = start + EDGE - position
      const after = position - (end - EDGE)
      const past = before > 0 ? -before : Math.max(0, after)
      return Math.sign(past) * Math.min(EDGE_STEP, Math.ceil(Math.abs(past) / 2))
    }
    const tick = (): void => {
      frame = 0
      const left = scroller.scrollLeft
      const top = scroller.scrollTop
      scroller.scrollLeft += dx
      scroller.scrollTop += dy
      if (scroller.scrollLeft === left && scroller.scrollTop === top)
        return
      this.render()
      step()
      frame = requestAnimationFrame(tick)
    }
    return {
      at: (x, y, pastPins) => {
        const box = scroller.getBoundingClientRect()
        dx = sideways ? speed(x, box.left + this.model.pinnedWidth, box.left + scroller.clientWidth) : 0
        dy = upAndDown ? speed(y, box.top + this.headerHeight, box.top + scroller.clientHeight) : 0
        // A drag that stays among the pinned columns is not asking for the ones beside them.
        if (dx < 0 && !pastPins)
          dx = 0
        if ((dx !== 0 || dy !== 0) && frame === 0)
          frame = requestAnimationFrame(tick)
      },
      stop: () => {
        cancelAnimationFrame(frame)
        frame = 0
        dx = 0
        dy = 0
      },
    }
  }

  /** The end of a drag is also a click, which has already been dealt with. It comes before the next task. */
  private swallowClick(what: 'cell' | 'dragged'): void {
    this.pressed = what
    setTimeout(() => {
      this.pressed = 'no'
    }, 0)
  }

  /** In cell mode: select the cell pressed, or reach to it with Shift, and follow the drag. */
  private onCellPress(event: PointerEvent): void {
    const cell = this.cellFrom(event)
    if (!cell || !isPlainPress(event))
      return
    this.moveTo(cell, true, event.shiftKey)
    this.pressed = 'cell'

    const fromPinned = cell.column < this.model.pinnedCount
    let moved = false
    let x = event.clientX
    let y = event.clientY
    const reach = (): void => {
      const next = this.cellAtPoint(x, y)
      if (next.row === this.active.row && next.column === this.active.column)
        return
      const anchor = this.range?.anchor ?? this.active
      this.active = next
      this.paintActive()
      this.setRange({ anchor, head: next })
      this.callbacks.onCell?.(this.detail(next))
    }
    const edges = this.edgeScroller(true, true, reach)

    this.track(event.pointerId, (move) => {
      if (!moved) {
        if (Math.abs(move.clientX - x) < DRAG_SLOP && Math.abs(move.clientY - y) < DRAG_SLOP)
          return
        moved = true
        // Held by the body, not by the cell pressed: that element is handed to
        // another row as soon as its own scrolls away.
        try {
          this.body.setPointerCapture(event.pointerId)
        }
        catch {}
      }
      x = move.clientX
      y = move.clientY
      const box = this.scroller.getBoundingClientRect()
      reach()
      edges.at(x, y, !fromPinned || x - box.left >= this.model.pinnedWidth)
    }, () => {
      edges.stop()
      this.swallowClick(moved ? 'dragged' : 'cell')
    })
  }

  /** Whether a click on a link cell follows it: on its arrow, or anywhere with Cmd/Ctrl. */
  private isFollow(event: MouseEvent): boolean {
    const cell = (event.target as HTMLElement | null)?.closest<HTMLElement>('.stx-dg-cell') as CellElement | null
    if (!cell || cell.__dgKind !== 'link')
      return false
    if (event.metaKey || event.ctrlKey)
      return true
    // The arrow is drawn by the stylesheet, so there is no element to ask. It
    // is on the side the text does not start from.
    const box = cell.getBoundingClientRect()
    return cell.getAttribute('data-align') === 'right' ? event.clientX < box.left + LINK_WIDTH : event.clientX >= box.right - LINK_WIDTH
  }

  private onBodyClick(event: MouseEvent): void {
    const cell = this.cellFrom(event)
    const pressed = this.pressed
    this.pressed = 'no'
    if (!cell || pressed === 'dragged')
      return
    const follow = this.isFollow(event)
    if (this.byCell || follow) {
      if (pressed !== 'cell')
        this.moveTo(cell, true, event.shiftKey && this.byCell)
      if (follow)
        this.callbacks.onFollow?.(this.detail(cell))
      return
    }
    if (this.selectable) {
      this.model.select(cell.row, event.shiftKey ? 'range' : (event.metaKey || event.ctrlKey ? 'toggle' : 'replace'))
      this.paintSelection()
      this.reportSelection()
    }
    this.moveTo(cell)
  }

  private onBodyDoubleClick(event: MouseEvent): void {
    const cell = this.cellFrom(event)
    const row = cell ? this.model.rowAt(cell.row) : undefined
    if (cell && row !== undefined)
      this.callbacks.onActivate?.({ row, rowIndex: cell.row })
  }

  private onContextMenu(event: MouseEvent): void {
    const cell = this.cellFrom(event)
    if (!cell)
      return
    if (this.contextMenu)
      event.preventDefault()
    // A right click inside the selected rectangle is about the whole of it.
    const range = this.getRange()
    if (!range || cell.row < range.from.row || cell.row > range.to.row || cell.column < range.from.column || cell.column > range.to.column)
      this.moveTo(cell, false)
    this.callbacks.onContext?.({ ...this.detail(cell), x: event.clientX, y: event.clientY })
  }

  private onHeaderClick(event: MouseEvent): void {
    const head = this.headFrom(event)
    const pressed = this.pressed
    this.pressed = 'no'
    if (!head || head.onHandle || pressed === 'dragged')
      return
    this.active = { row: -1, column: head.column }
    this.sortBy(head.column, event.shiftKey)
  }

  private onHeaderDoubleClick(event: MouseEvent): void {
    const head = this.headFrom(event)
    if (head && head.onHandle) {
      this.setColumnWidth(head.column, this.model.autoWidth(head.column))
      this.reportColumns()
    }
  }

  private onHeaderPress(event: PointerEvent): void {
    const head = this.headFrom(event)
    if (!head)
      return
    if (!head.onHandle) {
      if (this.reorderable && isPlainPress(event))
        this.onHeadPress(event, head.column)
      return
    }
    if (!head.handle || event.button !== 0)
      return
    event.preventDefault()
    try {
      head.handle.setPointerCapture(event.pointerId)
    }
    catch {}
    this.resize = { column: head.column, start: event.clientX, width: this.model.columns[head.column].width, pointer: event.pointerId, handle: head.handle }
    this.root.setAttribute('data-resizing', '')
  }

  /** A header held down: nothing yet, and a move of its column once it is dragged. */
  private onHeadPress(event: PointerEvent, column: number): void {
    const drag: ColumnDrag = { column, start: event.clientX, moving: false, gap: column, mark: null }
    this.drag = drag
    let x = event.clientX
    const pinned = column < this.model.pinnedCount
    const aim = (): void => this.aimColumn(drag, x)
    const edges = this.edgeScroller(!pinned, false, aim)

    this.track(event.pointerId, (move) => {
      x = move.clientX
      if (!drag.moving) {
        if (Math.abs(x - drag.start) < DRAG_SLOP)
          return
        drag.moving = true
        this.root.setAttribute('data-reordering', '')
        drag.mark = document.createElement('div')
        drag.mark.className = 'stx-dg-drop'
        drag.mark.setAttribute('aria-hidden', 'true')
        this.header.appendChild(drag.mark)
        this.renderHeader()
        try {
          this.header.setPointerCapture(event.pointerId)
        }
        catch {}
      }
      aim()
      edges.at(x, 0, true)
    }, (completed) => {
      edges.stop()
      drag.mark?.remove()
      this.drag = null
      this.root.removeAttribute('data-reordering')
      if (!drag.moving)
        return
      this.swallowClick('dragged')
      this.renderHeader()
      const to = drag.gap > drag.column ? drag.gap - 1 : drag.gap
      if (completed && to !== drag.column)
        this.changeColumns(() => this.model.moveColumn(drag.column, to) !== drag.column)
    })
  }

  /** Where the dragged column would land: the gap between two columns nearest to the pointer. */
  private aimColumn(drag: ColumnDrag, clientX: number): void {
    const model = this.model
    const scroller = this.scroller
    const pinned = drag.column < model.pinnedCount
    const x = Math.max(0, Math.min(scroller.clientWidth, clientX - scroller.getBoundingClientRect().left - scroller.clientLeft))
    const place = pinned ? Math.min(x, model.pinnedWidth) : Math.max(x, model.pinnedWidth) + scroller.scrollLeft
    const under = model.columnAt(place)
    const gap = place > (model.offsetOf(under) + model.offsetOf(under + 1)) / 2 ? under + 1 : under
    drag.gap = pinned ? Math.min(model.pinnedCount, gap) : Math.max(model.pinnedCount, gap)
    if (drag.mark)
      drag.mark.style.left = `${model.offsetOf(drag.gap) + (pinned ? scroller.scrollLeft : 0)}px`
  }

  private onResizeMove(event: PointerEvent): void {
    const resize = this.resize
    if (!resize || event.pointerId !== resize.pointer)
      return
    this.setColumnWidth(resize.column, resize.width + event.clientX - resize.start)
  }

  private onResizeEnd(event: PointerEvent): void {
    const resize = this.resize
    if (!resize || event.pointerId !== resize.pointer)
      return
    this.resize = null
    this.root.removeAttribute('data-resizing')
    try {
      resize.handle.releasePointerCapture(event.pointerId)
    }
    catch {}
    if (this.model.columns[resize.column]?.width !== resize.width)
      this.reportColumns()
  }

  private onFilterInput(): void {
    if (this.filterTimer)
      clearTimeout(this.filterTimer)
    // A hundred thousand rows are searched per keystroke otherwise, and only
    // the last of a burst of keys is a question anyone asked.
    this.filterTimer = setTimeout(() => {
      this.filterTimer = null
      this.applyFilter(this.filterInput ? this.filterInput.value : '')
    }, FILTER_DELAY)
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.target !== this.scroller)
      return
    const model = this.model
    const mod = event.metaKey || event.ctrlKey
    const onHeader = this.active.row < 0
    const key = event.key

    if (mod && (key === 'a' || key === 'A')) {
      if (!this.selectable)
        return
      event.preventDefault()
      if (this.byCell) {
        this.setRange({ anchor: { row: 0, column: 0 }, head: { row: model.count - 1, column: model.columns.length - 1 } })
        return
      }
      model.selectAll()
      this.paintSelection()
      this.reportSelection()
      return
    }

    if (mod && (key === 'c' || key === 'C')) {
      if (onHeader && !this.range)
        return
      event.preventDefault()
      if (this.byCell)
        this.copyRange(event.shiftKey)
      else
        this.copy(event.shiftKey ? 'row' : 'cell')
      return
    }

    if (onHeader && event.altKey && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      event.preventDefault()
      const at = this.active.column
      const column = model.columns[at]
      if (column && event.shiftKey && this.reorderable) {
        this.changeColumns(() => model.moveColumn(at, at + (key === 'ArrowRight' ? 1 : -1)) !== at)
        this.revealColumn(this.active.column)
        this.render()
        return
      }
      if (column) {
        const width = column.width
        this.setColumnWidth(at, width + (key === 'ArrowRight' ? this.resizeStep : -this.resizeStep))
        if (column.width !== width)
          this.reportColumns()
      }
      this.paintActive()
      return
    }

    if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      if (onHeader) {
        this.sortBy(this.active.column, event.shiftKey)
        return
      }
      if (key === ' ') {
        if (!this.selectable || this.byCell)
          return
        model.select(this.active.row, 'toggle')
        this.paintSelection()
        this.reportSelection()
        return
      }
      const row = model.rowAt(this.active.row)
      if (mod && (this.cellElement(this.active) as CellElement | null)?.__dgKind === 'link') {
        this.callbacks.onFollow?.(this.detail(this.active))
        return
      }
      if (row !== undefined)
        this.callbacks.onActivate?.({ row, rowIndex: this.active.row })
      return
    }

    if (key === 'Escape' && this.drag?.moving) {
      event.preventDefault()
      this.stopTracking?.()
      return
    }

    if (key === 'Escape' && this.selectable && (model.selected.size > 0 || this.range)) {
      event.preventDefault()
      this.clearSelection()
      return
    }

    const page = Math.max(1, Math.floor((this.scroller.clientHeight - this.headerHeight) / this.rowHeight) - 1)
    const carry = this.byCell && event.shiftKey && !onHeader
    // A rectangle grows from the corner it was last moved by, and never into the header.
    const from = carry && this.range ? this.range.head : this.active
    const next = moveCell(from, key, { rows: model.count, columns: model.columns.length, page, mod })
    if (next === from)
      return

    event.preventDefault()
    if (carry) {
      this.moveTo({ row: Math.max(0, next.row), column: next.column }, true, true)
      return
    }
    if (next.row === this.active.row && next.column === this.active.column) {
      // Nowhere further to go, but an arrow without Shift still leaves one cell of a rectangle.
      if (this.byCell && next.row >= 0)
        this.setRange({ anchor: next, head: next })
      return
    }
    // Shift with a move down or up the rows carries the selection along.
    if (event.shiftKey && this.selectable && !this.byCell && next.row >= 0 && next.row !== this.active.row) {
      if (model.selected.size === 0 && this.active.row >= 0)
        model.select(this.active.row, 'replace')
      model.select(next.row, 'range')
      this.paintSelection()
      this.reportSelection()
    }
    this.moveTo(next)
  }
}
