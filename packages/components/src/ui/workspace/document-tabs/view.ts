/**
 * A strip of document tabs in the DOM.
 *
 * The host owns the tabs, their order and which one is active: this draws
 * them and says what a person asked for. Elements are kept by tab id, so a
 * tab that changes its title or its place keeps its focus.
 */
import type { DocumentTab, TabBox } from './core'
import { holdsData, Listeners, make, setAttribute, setText } from '../dom'
import { cleanTabs, dropIndex, hiddenTabs, moveTab, tabDropRange, tabForKey } from './core'

export interface DocumentTabsOptions {
  tabs?: readonly DocumentTab[] | null
  /** The id of the active tab. */
  active?: string | null
  /** Tabs can be dragged, and moved with Alt and the arrow keys. Default true. */
  reorderable?: boolean
  /** Keep the browser's own menu away on a right click. */
  contextMenu?: boolean
  /** The id of the element that shows the active tab. */
  panelId?: string
}

export interface DocumentTabDetail {
  id: string
  tab: DocumentTab
}

export interface DocumentTabReorderDetail {
  /** Every id, in the new order. */
  ids: string[]
  /** The tab that moved, and its places before and after. */
  id: string
  from: number
  to: number
}

export interface DocumentTabsCallbacks {
  onSelect?: (detail: DocumentTabDetail) => void
  onClose?: (detail: DocumentTabDetail) => void
  onKeep?: (detail: DocumentTabDetail) => void
  onReorder?: (detail: DocumentTabReorderDetail) => void
  onContext?: (detail: DocumentTabDetail & { x: number, y: number }) => void
  /** The button for the tabs that do not fit was pressed: show them, under this element. */
  onOverflow?: (detail: { anchor: HTMLElement, tabs: DocumentTab[], keyboard: boolean }) => void
}

interface TabElement {
  el: HTMLElement
  button: HTMLButtonElement
  icon: HTMLElement
  title: HTMLElement
  unsaved: HTMLElement
  close: HTMLButtonElement
}

interface TabDrag {
  id: string
  from: number
  to: number
  pointer: number
  startX: number
  startScroll: number
  x: number
  boxes: TabBox[]
  range: { first: number, last: number }
  moving: boolean
}

/** Pixels a pointer goes before a press is a drag. */
const DRAG_START = 5
/** How near an end of the strip a drag scrolls it, and how fast, in pixels. */
const EDGE = 28
const EDGE_STEP = 8

export class DocumentTabsView {
  private readonly list: HTMLElement
  private readonly more: HTMLElement
  private readonly status: HTMLElement | null
  private readonly prefix: string
  private readonly reorderable: boolean
  private readonly listeners = new Listeners()
  private readonly elements = new Map<string, TabElement>()
  private tabs: DocumentTab[] = []
  private active: string
  private panelId: string
  /** The tab Tab goes to: the active one until the arrow keys leave it. */
  private roving = ''
  private hidden: number[] = []
  private drag: TabDrag | null = null
  private dragFrame = 0
  private suppressClick = false
  private counter = 0
  private observer: ResizeObserver | null = null

  constructor(private readonly root: HTMLElement, options: DocumentTabsOptions = {}, private readonly callbacks: DocumentTabsCallbacks = {}) {
    const part = (name: string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-tabs="${name}"]`)
    const list = part('list')
    const more = part('more')
    if (!list || !more)
      throw new Error('DocumentTabsView: the root is missing its list or its more button')
    this.list = list
    this.more = more
    this.status = part('status')
    this.prefix = list.id || `document-tabs-${Math.random().toString(36).slice(2, 8)}`
    this.reorderable = options.reorderable !== false
    this.active = options.active == null ? '' : String(options.active)
    this.panelId = options.panelId || ''
    holdsData(list)

    const { listeners } = this
    listeners.add(list, 'click', event => this.onClick(event))
    listeners.add(list, 'dblclick', event => this.onDoubleClick(event))
    listeners.add(list, 'mousedown', event => this.onMouseDown(event))
    listeners.add(list, 'auxclick', event => this.onAuxClick(event))
    listeners.add(list, 'contextmenu', event => this.onContextMenu(event, Boolean(options.contextMenu)))
    listeners.add(list, 'keydown', event => this.onKeyDown(event))
    listeners.add(list, 'focusin', event => this.onFocusIn(event))
    listeners.add(list, 'focusout', event => this.onFocusOut(event))
    listeners.add(list, 'scroll', () => this.measure(), { passive: true })
    listeners.add(list, 'wheel', event => this.onWheel(event), { passive: false })
    listeners.add(list, 'pointerdown', event => this.onPointerDown(event))
    listeners.add(list, 'pointermove', event => this.onPointerMove(event))
    listeners.add(list, 'pointerup', event => this.onPointerEnd(event, true))
    listeners.add(list, 'pointercancel', event => this.onPointerEnd(event, false))
    // On the document: a press on a button does not focus it in every engine.
    listeners.add(document, 'keydown', event => this.onDragKey(event), { capture: true })
    listeners.add(more, 'click', event => this.callbacks.onOverflow?.({ anchor: this.more, tabs: this.hiddenTabs(), keyboard: event.detail === 0 }))
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => {
        this.revealActive()
        this.measure()
      })
      this.observer.observe(list)
    }

    this.setTabs(options.tabs ?? [])
    root.setAttribute('data-tabs-ready', '')
  }

  setTabs(tabs: readonly DocumentTab[] | null | undefined): void {
    const before = this.tabs
    this.tabs = cleanTabs(tabs)
    const ids = new Set(this.tabs.map(tab => tab.id))
    if (this.drag && !ids.has(this.drag.id))
      this.endDrag()

    // A tab that had the keyboard and is gone hands it to the one that took
    // its place, so closing one after another needs no reaching for the strip.
    const focused = this.focusedId()
    const gone = focused !== null && !ids.has(focused) ? before.findIndex(tab => tab.id === focused) : -1

    for (const [id, element] of this.elements) {
      if (ids.has(id))
        continue
      element.el.remove()
      this.elements.delete(id)
    }
    this.tabs.forEach((tab, index) => {
      let element = this.elements.get(tab.id)
      if (!element) {
        element = this.create()
        this.elements.set(tab.id, element)
      }
      // Moved only when it is out of place: taking a focused element out and
      // putting it back would lose its focus.
      if (this.list.children[index] !== element.el)
        this.list.insertBefore(element.el, this.list.children[index] ?? null)
      this.fill(element, tab)
    })
    if (gone >= 0 && this.tabs.length > 0)
      this.focusTab(Math.min(gone, this.tabs.length - 1))
    else if (focused !== null && this.focusedId() !== focused && ids.has(focused))
      this.focusTab(this.indexOf(focused))

    this.paintActive()
    if (before.length !== this.tabs.length || before.some((tab, index) => tab.id !== this.tabs[index].id))
      this.revealActive()
    this.measure()
  }

  setActive(id: string | null | undefined): void {
    const next = id == null ? '' : String(id)
    if (next === this.active)
      return
    this.active = next
    this.paintActive()
    this.revealActive()
    this.measure()
  }

  setPanelId(id: string): void {
    this.panelId = id
    this.paintActive()
  }

  /** The tabs that are not wholly in view. */
  hiddenTabs(): DocumentTab[] {
    return this.hidden.map(index => this.tabs[index]).filter(Boolean)
  }

  /** Scroll a tab into view. */
  reveal(id: string): void {
    const el = this.elements.get(id)?.el
    if (!el)
      return
    const box = this.boxOf(el)
    const list = this.list
    if (box.left < list.scrollLeft)
      list.scrollLeft = box.left
    else if (box.left + box.width > list.scrollLeft + list.clientWidth)
      list.scrollLeft = Math.min(box.left, box.left + box.width - list.clientWidth)
    this.measure()
  }

  /** Put the keyboard on the active tab. */
  focus(): void {
    this.focusTab(Math.max(0, this.indexOf(this.active)))
  }

  destroy(): void {
    this.endDrag()
    this.observer?.disconnect()
    this.listeners.dispose()
    this.list.replaceChildren()
    this.elements.clear()
    this.root.removeAttribute('data-tabs-ready')
  }

  // Drawing

  private create(): TabElement {
    const el = make('div', 'stx-doc-tab')
    // The list owns the tabs. This box, and the close button in it, are not part of that.
    el.setAttribute('role', 'presentation')
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'stx-doc-tab-button'
    button.id = `${this.prefix}-tab-${++this.counter}`
    button.setAttribute('role', 'tab')
    const icon = make('span', '', true)
    const title = make('span', 'stx-doc-tab-title')
    const unsaved = make('span', 'stx-doc-tab-unsaved')
    unsaved.setAttribute('role', 'img')
    unsaved.setAttribute('aria-label', 'Unsaved')
    button.append(icon, title, unsaved)
    // Delete closes a tab from the keyboard, so the strip stays one tab stop.
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'stx-doc-tab-close'
    close.tabIndex = -1
    close.appendChild(make('span', 'stx-doc-tab-glyph', true))
    el.append(button, close)
    return { el, button, icon, title, unsaved, close }
  }

  private fill(element: TabElement, tab: DocumentTab): void {
    const { el, button, icon, title, unsaved, close } = element
    setAttribute(el, 'data-tab-id', tab.id)
    for (const flag of ['preview', 'unsaved', 'pinned', 'busy'] as const)
      el.toggleAttribute(`data-${flag}`, Boolean(tab[flag]))
    icon.className = tab.busy ? 'stx-doc-tab-spinner' : tab.icon ? `stx-doc-tab-icon ${tab.icon}` : ''
    icon.hidden = !tab.busy && !tab.icon
    setText(title, tab.title)
    setAttribute(button, 'title', tab.tooltip ? String(tab.tooltip) : tab.title)
    setAttribute(button, 'aria-busy', tab.busy ? 'true' : null)
    setAttribute(button, 'aria-keyshortcuts', tab.pinned ? null : 'Delete')
    unsaved.hidden = !tab.unsaved
    setAttribute(close, 'aria-label', tab.pinned ? `${tab.title} is pinned` : `Close ${tab.title}`)
    close.disabled = Boolean(tab.pinned)
  }

  private paintActive(): void {
    if (this.roving === '' || this.indexOf(this.roving) < 0 || this.focusedId() === null)
      this.roving = this.indexOf(this.active) >= 0 ? this.active : this.tabs[0]?.id ?? ''
    for (const [id, { el, button }] of this.elements) {
      const active = id === this.active
      el.toggleAttribute('data-active', active)
      setAttribute(button, 'aria-selected', active ? 'true' : 'false')
      setAttribute(button, 'aria-controls', active && this.panelId ? this.panelId : null)
      button.tabIndex = id === this.roving ? 0 : -1
    }
  }

  private boxOf(el: HTMLElement): TabBox {
    return { left: el.offsetLeft, width: el.offsetWidth }
  }

  private boxes(): TabBox[] {
    return this.tabs.map(tab => this.boxOf(this.elements.get(tab.id)!.el))
  }

  /**
   * Which tabs do not fit, and whether to show the button that lists them.
   * The button takes room from the strip, so it comes when the tabs do not fit
   * without it and goes when they fit beside it, and never flickers between.
   */
  private measure(): void {
    if (this.drag?.moving)
      return
    const boxes = this.boxes()
    const last = boxes[boxes.length - 1]
    const overflows = Boolean(last) && last.left + last.width > this.list.clientWidth + 1
    this.root.toggleAttribute('data-overflow', overflows)
    this.hidden = overflows ? hiddenTabs(boxes, this.list.scrollLeft, this.list.clientWidth) : []
    const count = this.hidden.length
    setAttribute(this.more, 'aria-label', count === 1 ? 'Show 1 hidden tab' : `Show ${count} hidden tabs`)
  }

  private revealActive(): void {
    if (this.active !== '' && !this.drag?.moving)
      this.reveal(this.active)
  }

  private say(text: string): void {
    if (this.status)
      this.status.textContent = text
  }

  // Finding things

  private indexOf(id: string): number {
    return this.tabs.findIndex(tab => tab.id === id)
  }

  private tabOf(event: Event): DocumentTab | null {
    const el = event.target instanceof Element ? event.target.closest('[data-tab-id]') : null
    return el ? this.tabs[this.indexOf(el.getAttribute('data-tab-id')!)] ?? null : null
  }

  private isOnClose(event: Event): boolean {
    return event.target instanceof Element && event.target.closest('.stx-doc-tab-close') !== null
  }

  private focusedId(): string | null {
    const focused = document.activeElement
    if (!focused || !this.list.contains(focused))
      return null
    return focused.closest('[data-tab-id]')?.getAttribute('data-tab-id') ?? null
  }

  private focusTab(index: number): void {
    const tab = this.tabs[index]
    if (!tab)
      return
    this.elements.get(tab.id)!.button.focus({ preventScroll: true })
    this.reveal(tab.id)
  }

  // What a person asks for

  private select(tab: DocumentTab): void {
    this.callbacks.onSelect?.({ id: tab.id, tab })
  }

  private close(tab: DocumentTab): void {
    if (!tab.pinned)
      this.callbacks.onClose?.({ id: tab.id, tab })
  }

  private reorder(from: number, to: number): boolean {
    const tab = this.tabs[from]
    const moved = moveTab(this.tabs, from, to)
    if (!tab || moved.to === from)
      return false
    this.callbacks.onReorder?.({ ids: moved.ids, id: tab.id, from, to: moved.to })
    return true
  }

  // Events

  private onClick(event: MouseEvent): void {
    // The click that ends a drag is the end of the drag, not a click.
    if (this.suppressClick) {
      this.suppressClick = false
      return
    }
    const tab = this.tabOf(event)
    if (!tab)
      return
    if (this.isOnClose(event))
      this.close(tab)
    else if (tab.id !== this.active)
      this.select(tab)
  }

  private onDoubleClick(event: MouseEvent): void {
    const tab = this.tabOf(event)
    if (tab?.preview && !this.isOnClose(event))
      this.callbacks.onKeep?.({ id: tab.id, tab })
  }

  private onMouseDown(event: MouseEvent): void {
    // The middle button would start the browser's own scrolling, and a press
    // on a close button would take the focus with it when it goes.
    if (event.button === 1 || (event.button === 0 && this.isOnClose(event)))
      event.preventDefault()
  }

  private onAuxClick(event: MouseEvent): void {
    const tab = this.tabOf(event)
    if (event.button !== 1 || !tab)
      return
    event.preventDefault()
    this.close(tab)
  }

  private onContextMenu(event: MouseEvent, prevent: boolean): void {
    const tab = this.tabOf(event)
    if (!tab)
      return
    if (prevent)
      event.preventDefault()
    this.callbacks.onContext?.({ id: tab.id, tab, x: Math.round(event.clientX), y: Math.round(event.clientY) })
  }

  private onFocusIn(event: FocusEvent): void {
    const tab = this.tabOf(event)
    if (!tab)
      return
    this.roving = tab.id
    for (const [id, { button }] of this.elements)
      button.tabIndex = id === tab.id ? 0 : -1
  }

  private onFocusOut(event: FocusEvent): void {
    if (!(event.relatedTarget instanceof Node) || !this.list.contains(event.relatedTarget))
      setTimeout(() => this.focusedId() === null && this.paintActive(), 0)
  }

  private onWheel(event: WheelEvent): void {
    if (event.ctrlKey || event.deltaX !== 0 || !this.root.hasAttribute('data-overflow'))
      return
    event.preventDefault()
    this.list.scrollLeft += event.deltaY
  }

  private onKeyDown(event: KeyboardEvent): void {
    const tab = this.tabOf(event)
    if (!tab || event.isComposing)
      return
    const index = this.indexOf(tab.id)

    if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      if (!this.reorderable)
        return
      if (this.reorder(index, index + (event.key === 'ArrowLeft' ? -1 : 1))) {
        this.reveal(tab.id)
        this.say(`${tab.title}, ${this.indexOf(tab.id) + 1} of ${this.tabs.length}`)
      }
      return
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      const box = this.elements.get(tab.id)!.el.getBoundingClientRect()
      this.callbacks.onContext?.({ id: tab.id, tab, x: Math.round(box.left), y: Math.round(box.bottom) })
      return
    }
    if (event.altKey || event.ctrlKey || event.metaKey)
      return
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      this.close(tab)
      return
    }
    // A button turns Enter into a click, which selects. On the tab that is
    // showing already there is nothing to select, and a look becomes a keep.
    if (event.key === 'Enter' && tab.preview && tab.id === this.active) {
      event.preventDefault()
      this.callbacks.onKeep?.({ id: tab.id, tab })
      return
    }
    const next = tabForKey(event.key, index, this.tabs.length)
    if (next < 0)
      return
    event.preventDefault()
    this.focusTab(next)
  }

  // Dragging

  private onPointerDown(event: PointerEvent): void {
    this.suppressClick = false
    const tab = this.tabOf(event)
    if (!tab || event.button !== 0 || !this.reorderable || this.isOnClose(event) || this.tabs.length < 2)
      return
    const from = this.indexOf(tab.id)
    this.drag = {
      id: tab.id, from, to: from, pointer: event.pointerId, startX: event.clientX, startScroll: this.list.scrollLeft, x: event.clientX,
      boxes: this.boxes(), range: tabDropRange(this.tabs, from), moving: false,
    }
  }

  private onPointerMove(event: PointerEvent): void {
    const drag = this.drag
    if (!drag || event.pointerId !== drag.pointer)
      return
    drag.x = event.clientX
    if (!drag.moving) {
      if (Math.abs(drag.x - drag.startX) < DRAG_START)
        return
      drag.moving = true
      // Captured only now, so that a plain click still lands on its tab.
      try {
        this.list.setPointerCapture(drag.pointer)
      }
      catch {}
      this.root.setAttribute('data-dragging', '')
      this.elements.get(drag.id)?.el.setAttribute('data-dragged', '')
      this.scrollAtEdge()
    }
    this.paintDrag()
  }

  private paintDrag(): void {
    const drag = this.drag
    if (!drag?.moving)
      return
    const offset = drag.x - drag.startX + this.list.scrollLeft - drag.startScroll
    const first = drag.boxes[drag.range.first]
    const last = drag.boxes[drag.range.last]
    const own = drag.boxes[drag.from]
    const held = Math.min(last.left + last.width - own.width - own.left, Math.max(first.left - own.left, offset))
    drag.to = dropIndex(drag.boxes, drag.from, held, drag.range)

    // The room a tab leaves is its own width and the gap beside it.
    const neighbour = drag.boxes[drag.from + 1] ?? null
    const gap = neighbour ? neighbour.left - own.left - own.width : own.left - drag.boxes[drag.from - 1].left - drag.boxes[drag.from - 1].width
    this.tabs.forEach((tab, index) => {
      const el = this.elements.get(tab.id)!.el
      let shift = 0
      if (index === drag.from)
        shift = held
      else if (index > drag.from && index <= drag.to)
        shift = -(own.width + gap)
      else if (index < drag.from && index >= drag.to)
        shift = own.width + gap
      el.style.transform = shift === 0 ? '' : `translateX(${shift}px)`
    })
  }

  private onDragKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !this.drag?.moving)
      return
    event.preventDefault()
    event.stopPropagation()
    this.suppressClick = true
    this.endDrag()
  }

  /** Held at an end of a strip that overflows, a drag scrolls it. */
  private scrollAtEdge(): void {
    const drag = this.drag
    if (!drag?.moving)
      return
    const box = this.list.getBoundingClientRect()
    const before = this.list.scrollLeft
    if (this.root.hasAttribute('data-overflow')) {
      if (drag.x < box.left + EDGE)
        this.list.scrollLeft -= EDGE_STEP
      else if (drag.x > box.right - EDGE)
        this.list.scrollLeft += EDGE_STEP
    }
    if (this.list.scrollLeft !== before)
      this.paintDrag()
    this.dragFrame = requestAnimationFrame(() => this.scrollAtEdge())
  }

  private onPointerEnd(event: PointerEvent, drop: boolean): void {
    const drag = this.drag
    if (!drag || event.pointerId !== drag.pointer)
      return
    const { from, to, moving } = drag
    this.endDrag()
    if (!moving)
      return
    this.suppressClick = true
    setTimeout(() => { this.suppressClick = false }, 0)
    if (drop)
      this.reorder(from, to)
  }

  private endDrag(): void {
    const drag = this.drag
    this.drag = null
    cancelAnimationFrame(this.dragFrame)
    if (!drag?.moving)
      return
    try {
      this.list.releasePointerCapture(drag.pointer)
    }
    catch {}
    for (const { el } of this.elements.values()) {
      el.style.transform = ''
      el.removeAttribute('data-dragged')
    }
    this.root.removeAttribute('data-dragging')
    this.measure()
  }
}
