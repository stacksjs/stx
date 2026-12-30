/**
 * A sidebar tree in the DOM.
 *
 * One scroll container, as tall inside as every row put together, holding
 * elements only for the rows on screen. A row that scrolls out is handed to
 * the one that scrolls in, so five thousand tables cost what forty do.
 *
 * Focus stays on the container and the row the keyboard is on is named with
 * `aria-activedescendant`, because the elements under it come and go.
 */
import type { SidebarTreeGroup, SidebarTreeItem, SidebarTreeRow } from './core'
import { holdsData, Listeners, make, setAttribute, setMarkedText, setText } from '../dom'
import { sidebarTreeKey, SidebarTreeModel, sidebarTreeTypeAhead } from './core'

export interface SidebarTreeOptions {
  groups?: readonly SidebarTreeGroup[] | null
  /** The id of the item that is marked as the current one. */
  selected?: string | null
  filter?: string
  /** What to say when nothing matches the filter. Left out, it says so and names the filter. */
  noMatchesText?: string
  /** Keep the browser's own menu away on a right click, for a host that shows one from the context callback. */
  contextMenu?: boolean
  /** Rows drawn past each edge of the viewport. Default 8. */
  overscan?: number
}

export interface SidebarTreeOpenDetail {
  item: SidebarTreeItem
  group: SidebarTreeGroup
  /** The item it is under, for a child. */
  parent: SidebarTreeItem | null
  /** False for a look (a click, Enter), true for one to keep (a double click, Cmd or Ctrl+Enter). */
  keep: boolean
}

export interface SidebarTreeToggleDetail {
  id: string
  kind: 'group' | 'item'
  expanded: boolean
  group: SidebarTreeGroup
  item: SidebarTreeItem | null
}

export interface SidebarTreeContextDetail {
  /** Null on a group's title. */
  item: SidebarTreeItem | null
  group: SidebarTreeGroup
  parent: SidebarTreeItem | null
  /** Viewport coordinates, for placing a menu. */
  x: number
  y: number
}

export interface SidebarTreeCallbacks {
  onOpen?: (detail: SidebarTreeOpenDetail) => void
  onToggle?: (detail: SidebarTreeToggleDetail) => void
  onContext?: (detail: SidebarTreeContextDetail) => void
}

interface RowSlot {
  el: HTMLElement
  key: string
  index: number
  kind: 'group' | 'item'
  label: HTMLElement
  chevron: HTMLElement
  badge?: HTMLElement
  icon?: HTMLElement
  hint?: HTMLElement
  count?: HTMLElement
}

type RowElement = HTMLElement & { __stxTreeSlot?: RowSlot }

const TYPING_PAUSE = 700
const countFormat = new Intl.NumberFormat('en-US')

export class SidebarTreeView {
  readonly model: SidebarTreeModel
  private readonly scroller: HTMLElement
  private readonly body: HTMLElement
  private readonly status: HTMLElement
  private readonly prefix: string
  private readonly overscan: number
  private readonly listeners = new Listeners()
  private readonly slots = new Map<string, RowSlot>()
  private readonly pool: RowSlot[] = []
  private observer: ResizeObserver | null = null
  private drawn = { start: -1, end: -1 }
  private stale = true
  private selected: string | null
  private noMatchesText: string
  /** The row the keyboard is on, by key: its place changes when rows come and go. */
  private activeKey = ''
  private typed = ''
  private typedAt = 0
  private clickedKey = ''
  private animation: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly root: HTMLElement, options: SidebarTreeOptions = {}, private readonly callbacks: SidebarTreeCallbacks = {}) {
    const part = (name: string): HTMLElement => {
      const element = root.querySelector<HTMLElement>(`[data-tree="${name}"]`)
      if (!element)
        throw new Error(`SidebarTreeView: the root is missing its ${name}`)
      return element
    }
    this.scroller = part('scroller')
    this.body = part('body')
    this.status = part('status')
    this.prefix = this.scroller.id || `sidebar-tree-${Math.random().toString(36).slice(2, 8)}`
    this.overscan = options.overscan ?? 8
    this.selected = options.selected ?? null
    this.noMatchesText = options.noMatchesText || ''
    holdsData(this.body)
    holdsData(this.status)

    this.model = new SidebarTreeModel(options.groups ?? null)
    if (options.filter)
      this.model.setFilter(options.filter)

    this.listeners.add(this.scroller, 'scroll', () => this.render(), { passive: true })
    this.listeners.add(this.scroller, 'keydown', event => this.onKeyDown(event))
    this.listeners.add(this.body, 'click', event => this.onClick(event))
    this.listeners.add(this.body, 'dblclick', event => this.onDoubleClick(event))
    this.listeners.add(this.body, 'contextmenu', event => this.onContextMenu(event, Boolean(options.contextMenu)))
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.render())
      this.observer.observe(this.scroller)
    }

    this.refresh()
    root.setAttribute('data-tree-ready', '')
  }

  // The data

  /** New data. The scroll position, the keyboard's row and what was opened by hand all stay. */
  setGroups(groups: readonly SidebarTreeGroup[] | null | undefined): void {
    this.model.setGroups(groups)
    this.refresh()
  }

  setFilter(text: string | null | undefined): void {
    const next = text == null ? '' : String(text)
    if (next === this.model.filter)
      return
    this.model.setFilter(next)
    this.scroller.scrollTop = 0
    this.refresh()
  }

  setSelected(id: string | null | undefined): void {
    const next = id == null || id === '' ? null : String(id)
    if (next === this.selected)
      return
    this.selected = next
    // Tab goes to the current row, unless the keyboard is in the list already.
    if (document.activeElement !== this.scroller && next !== null && this.model.indexOfItem(next) >= 0)
      this.activeKey = this.startingKey()
    for (const slot of this.slots.values())
      this.paintSelected(slot)
    this.paintActive()
  }

  setNoMatchesText(text: string): void {
    this.noMatchesText = text
    this.paintStatus()
  }

  /** Open or close a group, or an item with children, by id. Not reported: the host asked for it. */
  setExpanded(id: string, expanded: boolean): boolean {
    const group = this.model.indexOfGroup(id)
    if (!this.model.setExpanded(group >= 0 ? group : this.model.indexOfItem(id), expanded))
      return false
    this.refresh()
    return true
  }

  /** Open what an item is inside and scroll to it. */
  reveal(id: string): boolean {
    const found = this.model.revealItem(id)
    this.refresh()
    if (found) {
      this.setActive(this.model.indexOfItem(id))
      this.scrollToRow(this.model.indexOfItem(id))
    }
    return found
  }

  focus(): void {
    this.scroller.focus({ preventScroll: true })
  }

  destroy(): void {
    this.observer?.disconnect()
    if (this.animation)
      clearTimeout(this.animation)
    this.listeners.dispose()
    this.body.replaceChildren()
    this.slots.clear()
    this.pool.length = 0
    this.root.removeAttribute('data-tree-ready')
  }

  // Drawing

  /** Everything may have changed: size the list and draw it again. */
  private refresh(): void {
    this.body.style.height = `${this.model.height}px`
    if (this.model.indexOf(this.activeKey) < 0)
      this.activeKey = this.startingKey()
    this.stale = true
    this.render()
    this.paintStatus()
  }

  /** Draw what the viewport shows now. Called on every scroll, so it touches only what moved. */
  render(): void {
    const scroller = this.scroller
    const range = this.model.range(scroller.scrollTop, scroller.scrollTop + scroller.clientHeight, this.overscan)
    if (!this.stale && range.start === this.drawn.start && range.end === this.drawn.end)
      return
    this.drawn = range

    const rows = this.model.rows
    const wanted = new Set<string>()
    for (let index = range.start; index < range.end; index++)
      wanted.add(rows[index].key)
    for (const [key, slot] of this.slots) {
      if (wanted.has(key))
        continue
      this.slots.delete(key)
      if (slot.kind === 'group') {
        slot.el.remove()
        continue
      }
      slot.el.style.display = 'none'
      this.pool.push(slot)
    }

    for (let index = range.start; index < range.end; index++) {
      const row = rows[index]
      let slot = this.slots.get(row.key)
      if (slot && !this.stale)
        continue
      if (!slot) {
        slot = row.kind === 'item' ? this.pool.pop() ?? this.createItem() : this.createGroup()
        slot.el.style.display = ''
        slot.key = row.key
        this.slots.set(row.key, slot)
      }
      this.fill(slot, row, index)
    }
    this.stale = false
    this.paintActive()
  }

  private createGroup(): RowSlot {
    const el = make('div', 'stx-tree-group')
    const label = make('span', 'stx-tree-group-label')
    const chevron = make('span', 'stx-tree-chevron', true)
    el.append(label, chevron)
    return this.adopt({ el, key: '', index: -1, kind: 'group', label, chevron })
  }

  private createItem(): RowSlot {
    const el = make('div', 'stx-tree-row')
    const badge = make('span', 'stx-tree-badge', true)
    const icon = make('span', '')
    badge.appendChild(icon)
    const label = make('span', 'stx-tree-label')
    const hint = make('span', 'stx-tree-hint')
    const count = make('span', 'stx-tree-count')
    const chevron = make('span', 'stx-tree-chevron', true)
    el.append(badge, label, hint, count, chevron)
    return this.adopt({ el, key: '', index: -1, kind: 'item', label, chevron, badge, icon, hint, count })
  }

  private adopt(slot: RowSlot): RowSlot {
    slot.el.setAttribute('role', 'treeitem')
    ;(slot.el as RowElement).__stxTreeSlot = slot
    this.body.appendChild(slot.el)
    return slot
  }

  private fill(slot: RowSlot, row: SidebarTreeRow, index: number): void {
    const el = slot.el
    slot.index = index
    el.id = `${this.prefix}-row-${index}`
    el.style.transform = `translateY(${row.top}px)`
    setAttribute(el, 'aria-level', String(row.level))
    setAttribute(el, 'aria-setsize', String(row.siblings))
    setAttribute(el, 'aria-posinset', String(row.position))
    setAttribute(el, 'aria-expanded', row.expandable ? String(row.expanded) : null)
    setAttribute(el, 'data-id', row.item ? String(row.item.id) : String(row.group.id))
    setMarkedText(slot.label, row.label, row.matches)

    const item = row.item
    if (item) {
      setAttribute(el, 'data-muted', item.muted ? '' : null)
      // The label is cut when the sidebar is narrow. The rest of it is a hover away.
      setAttribute(el, 'title', item.hint ? `${row.label}, ${item.hint}` : row.label)
      slot.badge!.hidden = !item.icon
      slot.icon!.className = item.icon ? String(item.icon) : ''
      setText(slot.hint!, item.hint ? String(item.hint) : '')
      slot.hint!.hidden = !item.hint
      const count = item.count == null ? '' : typeof item.count === 'number' ? countFormat.format(item.count) : String(item.count)
      setText(slot.count!, count)
      slot.count!.hidden = count === ''
      slot.chevron.hidden = !row.expandable
      this.paintSelected(slot)
    }
  }

  private paintSelected(slot: RowSlot): void {
    const row = this.model.rows[slot.index]
    if (row?.item)
      setAttribute(slot.el, 'aria-selected', String(row.item.id) === this.selected ? 'true' : 'false')
  }

  /** The row the keyboard starts from: the selected one when it is on show, and the first one when not. */
  private startingKey(): string {
    const selected = this.selected === null ? -1 : this.model.indexOfItem(this.selected)
    return this.model.rows[Math.max(0, selected)]?.key ?? ''
  }

  private paintActive(): void {
    for (const slot of this.slots.values())
      slot.el.toggleAttribute('data-active', slot.key === this.activeKey)
    setAttribute(this.scroller, 'aria-activedescendant', this.slots.get(this.activeKey)?.el.id ?? null)
  }

  private paintStatus(): void {
    const filtering = this.model.filtering
    const count = this.model.matchCount
    const none = filtering && count === 0
    this.root.toggleAttribute('data-no-matches', none)
    setText(this.status, !filtering
      ? ''
      : none
      ? this.noMatchesText || `Nothing matches "${this.model.filter.trim()}"`
      : `${countFormat.format(count)} ${count === 1 ? 'match' : 'matches'}`)
  }

  // Moving about

  private setActive(index: number): void {
    const row = this.model.rows[index]
    if (!row)
      return
    this.activeKey = row.key
    this.paintActive()
  }

  private scrollToRow(index: number): void {
    const row = this.model.rows[index]
    if (!row)
      return
    const scroller = this.scroller
    // The padding above the first row and under the last belongs to them.
    const inset = this.body.offsetTop
    const top = index === 0 ? 0 : row.top + inset
    const bottom = index === this.model.rows.length - 1 ? scroller.scrollHeight : row.top + inset + this.model.heightOf(row)
    if (top < scroller.scrollTop)
      scroller.scrollTop = top
    else if (bottom > scroller.scrollTop + scroller.clientHeight)
      scroller.scrollTop = bottom - scroller.clientHeight
    this.render()
    this.paintActive()
  }

  private toggle(index: number, expanded: boolean): void {
    const row = this.model.rows[index]
    if (!row || !this.model.setExpanded(index, expanded))
      return
    // Only a row that was opened or closed turns its chevron. Scrolling hands
    // elements from one row to another, and those must not.
    this.root.setAttribute('data-toggling', '')
    if (this.animation)
      clearTimeout(this.animation)
    this.animation = setTimeout(() => this.root.removeAttribute('data-toggling'), 200)
    this.refresh()
    this.callbacks.onToggle?.({ id: String(row.item ? row.item.id : row.group.id), kind: row.kind, expanded, group: row.group, item: row.item })
  }

  private open(index: number, keep: boolean): void {
    const row = this.model.rows[index]
    if (row?.item)
      this.callbacks.onOpen?.({ item: row.item, group: row.group, parent: row.parent, keep })
  }

  private context(index: number, x: number, y: number): void {
    const row = this.model.rows[index]
    if (row)
      this.callbacks.onContext?.({ item: row.item, group: row.group, parent: row.parent, x: Math.round(x), y: Math.round(y) })
  }

  // Events

  private slotOf(event: Event): RowSlot | null {
    const target = event.target instanceof Element ? event.target.closest<RowElement>('[role="treeitem"]') : null
    return target?.__stxTreeSlot ?? null
  }

  /** The chevron is 12 pixels. What answers to it is the end of the row it is on. */
  private isOnChevron(slot: RowSlot, event: MouseEvent): boolean {
    if (slot.chevron.hidden)
      return false
    return slot.chevron.contains(event.target as Node) || (event.clientX > 0 && event.clientX >= slot.chevron.getBoundingClientRect().left - 6)
  }

  private onClick(event: MouseEvent): void {
    const slot = this.slotOf(event)
    if (!slot)
      return
    // The second half of a double click is not a second click, unless the
    // list has moved and another row is under the pointer now.
    const second = event.detail > 1 && slot.key === this.clickedKey
    this.clickedKey = slot.key
    this.setActive(slot.index)
    const row = this.model.rows[slot.index]
    if (row.kind === 'group' || this.isOnChevron(slot, event))
      this.toggle(slot.index, !row.expanded)
    else if (!second)
      this.open(slot.index, false)
  }

  private onDoubleClick(event: MouseEvent): void {
    const slot = this.slotOf(event)
    if (slot && slot.kind === 'item' && !this.isOnChevron(slot, event))
      this.open(slot.index, true)
  }

  private onContextMenu(event: MouseEvent, prevent: boolean): void {
    const slot = this.slotOf(event)
    if (!slot)
      return
    if (prevent)
      event.preventDefault()
    this.setActive(slot.index)
    this.context(slot.index, event.clientX, event.clientY)
  }

  private onKeyDown(event: KeyboardEvent): void {
    const index = this.model.indexOf(this.activeKey)
    const row = this.model.rows[index]
    if (!row || event.isComposing)
      return
    const mod = event.metaKey || event.ctrlKey

    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      this.scrollToRow(index)
      const box = this.slots.get(row.key)?.el.getBoundingClientRect()
      if (box)
        this.context(index, box.left + 28, box.bottom)
      return
    }
    // A space inside a name being typed is a letter of it.
    const typing = this.typed !== '' && event.timeStamp - this.typedAt < TYPING_PAUSE
    if ((event.key === 'Enter' && !event.shiftKey && !event.altKey) || (event.key === ' ' && !typing && !mod)) {
      event.preventDefault()
      if (row.kind === 'group')
        this.toggle(index, !row.expanded)
      else
        this.open(index, mod)
      return
    }
    if (mod || event.altKey)
      return

    const move = sidebarTreeKey(this.model.rows, index, event.key, Math.floor(this.scroller.clientHeight / 31) - 1)
    if (move) {
      event.preventDefault()
      if (move.type !== 'move') {
        this.toggle(index, move.type === 'expand')
        return
      }
      this.setActive(move.index)
      this.scrollToRow(move.index)
      return
    }
    if (event.key.length !== 1)
      return
    event.preventDefault()
    this.typed = typing ? this.typed + event.key : event.key
    this.typedAt = event.timeStamp
    const found = sidebarTreeTypeAhead(this.model.rows, index, this.typed)
    if (found >= 0) {
      this.setActive(found)
      this.scrollToRow(found)
    }
  }
}
