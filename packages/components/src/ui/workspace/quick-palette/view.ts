/**
 * A quick palette in the DOM: a dialog with a search field over a list.
 *
 * Focus stays in the field, so typing never stops, and the row the keyboard is
 * on is named with `aria-activedescendant`. The list is one size from the
 * moment the palette opens, whatever is in it: results that come late change
 * the rows and move nothing.
 */
import type { QuickPaletteGroup, QuickPaletteItem, QuickPaletteResultOptions } from './core'
import { closeOverlay, openOverlay } from '../../../utils/overlays'
import { ariaShortcut, formatShortcut } from '../../context-menu/core'
import { holdsData, isApple, Listeners, make, setAttribute, setMarkedText, setText } from '../dom'
import { QuickPaletteModel } from './core'

export interface QuickPaletteOptions {
  /** The palette's own list, which it ranks itself. */
  items?: readonly QuickPaletteGroup[] | null
  /** Milliseconds typing has to pause before the host is asked. Default 80. */
  debounce?: number
  /** Items shown of one of its own groups at most. Default 50. */
  limit?: number
  /** Close when an item is picked. Default true. */
  closeOnPick?: boolean
  /** What to say when nothing was found. */
  emptyText?: string
}

export interface QuickPaletteModifiers {
  shift: boolean
  alt: boolean
  ctrl: boolean
  meta: boolean
  /** Command on a Mac, Control elsewhere. */
  mod: boolean
}

export interface QuickPalettePickDetail {
  item: QuickPaletteItem
  group: QuickPaletteGroup
  query: string
  modifiers: QuickPaletteModifiers
}

export type QuickPaletteCloseReason = 'pick' | 'escape' | 'outside' | 'api'

export interface QuickPaletteCallbacks {
  onQuery?: (detail: { query: string }) => void
  onPick?: (detail: QuickPalettePickDetail) => void
  onClose?: (detail: { reason: QuickPaletteCloseReason }) => void
}

const countFormat = new Intl.NumberFormat('en-US')

export class QuickPaletteView {
  readonly model: QuickPaletteModel
  private readonly panel: HTMLElement
  private readonly field: HTMLInputElement
  private readonly list: HTMLElement
  private readonly empty: HTMLElement
  private readonly status: HTMLElement
  private readonly prefix: string
  private readonly overlayId: string
  private readonly debounce: number
  private readonly closeOnPick: boolean
  private readonly emptyText: string
  private readonly listeners = new Listeners()
  private options: HTMLElement[] = []
  private opened = false
  private returnFocus: HTMLElement | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Enter was pressed before the results for what was typed had come. */
  private waiting: QuickPaletteModifiers | null = null
  /** Where the pointer was. Rows that move under a pointer at rest are not pointed at. */
  private pointer = { x: -1, y: -1 }

  constructor(private readonly root: HTMLElement, options: QuickPaletteOptions = {}, private readonly callbacks: QuickPaletteCallbacks = {}) {
    const part = (name: string): HTMLElement => {
      const element = root.querySelector<HTMLElement>(`[data-palette="${name}"]`)
      if (!element)
        throw new Error(`QuickPaletteView: the root is missing its ${name}`)
      return element
    }
    this.panel = part('panel')
    this.field = part('field') as HTMLInputElement
    this.list = part('list')
    this.empty = part('empty')
    this.status = part('status')
    this.prefix = root.id || `quick-palette-${Math.random().toString(36).slice(2, 8)}`
    this.overlayId = `${this.prefix}-overlay`
    this.debounce = options.debounce ?? 80
    this.closeOnPick = options.closeOnPick !== false
    this.emptyText = options.emptyText || 'Nothing found'
    this.model = new QuickPaletteModel(options.limit ?? 50)
    this.model.setItems(options.items)
    holdsData(this.list)
    holdsData(this.empty)

    // The top layer, where nothing on the page can clip it or draw over it.
    if ('popover' in HTMLElement.prototype)
      root.setAttribute('popover', 'manual')
    root.hidden = true

    this.listeners.add(this.field, 'input', () => this.onInput())
    this.listeners.add(this.field, 'keydown', event => this.onKeyDown(event))
    this.listeners.add(root, 'mousedown', event => this.onMouseDown(event))
    this.listeners.add(this.list, 'click', event => this.onClick(event))
    this.listeners.add(this.list, 'pointermove', event => this.onPointerMove(event))
    root.setAttribute('data-palette-ready', '')
  }

  get isOpen(): boolean {
    return this.opened
  }

  /** Open it, empty or with a query to start from. The host is asked for that query at once. */
  open(options: { query?: string } = {}): void {
    if (this.opened)
      return
    this.opened = true
    const focused = document.activeElement
    this.returnFocus = focused instanceof HTMLElement && focused !== document.body ? focused : null
    const query = options.query ?? ''
    this.model.reset(query)
    this.field.value = query
    this.waiting = null
    this.root.hidden = false
    if (this.root.hasAttribute('popover')) {
      try {
        this.root.showPopover()
      }
      catch {}
    }
    this.list.scrollTop = 0
    this.render()
    // The page's stack of overlays holds Tab and the scrolling. It gives focus
    // back too, but only where there is one, so that is done here.
    openOverlay(this.overlayId, { panel: this.panel, onEscape: () => this.close('escape'), initialFocus: this.field, restoreFocus: false })
    this.field.focus({ preventScroll: true })
    this.field.select()
    this.ask()
  }

  close(reason: QuickPaletteCloseReason = 'api'): void {
    if (!this.opened)
      return
    this.opened = false
    this.waiting = null
    this.stopTimer()
    // Focus first: hiding what has it would drop it on the page.
    const back = this.returnFocus
    this.returnFocus = null
    closeOverlay(this.overlayId)
    if (back && back.isConnected && this.root.contains(document.activeElement))
      back.focus({ preventScroll: true })
    if (this.root.hasAttribute('popover')) {
      try {
        this.root.hidePopover()
      }
      catch {}
    }
    this.root.hidden = true
    this.callbacks.onClose?.({ reason })
  }

  /** Results for a query. False when that query is no longer the one in the field, and they were dropped. */
  setResults(groups: readonly QuickPaletteGroup[] | null | undefined, options: QuickPaletteResultOptions = {}): boolean {
    if (!this.model.setResults(groups, options))
      return false
    this.render()
    const waiting = this.waiting
    if (waiting && this.model.resultsAreCurrent) {
      this.waiting = null
      this.pick(waiting)
    }
    return true
  }

  /** The palette's own list. */
  setItems(groups: readonly QuickPaletteGroup[] | null | undefined): void {
    this.model.setItems(groups)
    this.render()
  }

  setBusy(busy: boolean): void {
    this.model.busy = busy
    this.paintStatus()
  }

  destroy(): void {
    this.close('api')
    this.listeners.dispose()
    this.list.replaceChildren()
    this.root.removeAttribute('data-palette-ready')
  }

  // Drawing

  private render(): void {
    if (!this.opened)
      return
    const { model } = this
    const scroll = this.list.scrollTop
    const apple = isApple()
    this.options = []

    const groups = model.groups.map((group, groupIndex) => {
      const el = make('div', 'stx-palette-group')
      el.setAttribute('role', 'group')
      if (group.label) {
        const heading = make('div', 'stx-palette-heading')
        heading.id = `${this.prefix}-group-${groupIndex}`
        heading.textContent = String(group.label)
        el.setAttribute('aria-labelledby', heading.id)
        el.appendChild(heading)
      }
      for (const item of group.items)
        el.appendChild(this.createOption(item, apple))
      return el
    })
    this.list.replaceChildren(...groups)
    this.list.scrollTop = scroll
    this.paintActive(true)
    this.paintStatus()
  }

  private createOption(item: QuickPaletteItem, apple: boolean): HTMLElement {
    const el = make('div', 'stx-palette-option')
    el.id = `${this.prefix}-option-${this.options.length}`
    el.setAttribute('role', 'option')
    el.setAttribute('aria-selected', 'false')
    el.setAttribute('data-id', String(item.id))
    if (item.icon)
      el.appendChild(make('span', `stx-palette-icon ${item.icon}`, true))
    const label = make('span', 'stx-palette-label')
    setMarkedText(label, String(item.label ?? ''), item.matches)
    el.appendChild(label)
    if (item.detail) {
      const detail = make('span', 'stx-palette-detail')
      detail.textContent = String(item.detail)
      el.appendChild(detail)
    }
    if (item.shortcut) {
      const shortcut = make('kbd', 'stx-palette-shortcut', true)
      shortcut.textContent = formatShortcut(item.shortcut, apple)
      el.appendChild(shortcut)
      el.setAttribute('aria-keyshortcuts', ariaShortcut(item.shortcut, apple))
    }
    this.options.push(el)
    return el
  }

  private paintActive(reveal: boolean): void {
    const active = this.options[this.model.active] ?? null
    for (const option of this.options)
      setAttribute(option, 'aria-selected', option === active ? 'true' : 'false')
    setAttribute(this.field, 'aria-activedescendant', active?.id ?? null)
    if (!active || !reveal)
      return
    // The first row brings the heading over it into view as well.
    if (this.model.active === 0) {
      this.list.scrollTop = 0
      return
    }
    const list = this.list.getBoundingClientRect()
    const box = active.getBoundingClientRect()
    if (box.top < list.top + 6)
      this.list.scrollTop -= list.top + 6 - box.top
    else if (box.bottom > list.bottom - 6)
      this.list.scrollTop += box.bottom - list.bottom + 6
  }

  private paintStatus(): void {
    const { model } = this
    // Until the host has been asked, there is no saying that nothing was found.
    const busy = model.busy || this.timer !== null
    const count = model.rows.length
    const nothing = count === 0 && !busy
    this.root.toggleAttribute('data-busy', model.busy)
    setAttribute(this.list, 'aria-busy', model.busy ? 'true' : null)
    setText(this.empty, nothing ? this.emptyText : '')
    if (!busy)
      setText(this.status, nothing ? this.emptyText : `${countFormat.format(count)} ${count === 1 ? 'result' : 'results'}`)
  }

  // Asking the host

  private stopTimer(): void {
    if (this.timer !== null)
      clearTimeout(this.timer)
    this.timer = null
  }

  /** Tell the host what is in the field, now rather than after the pause. */
  private ask(): void {
    this.stopTimer()
    this.callbacks.onQuery?.({ query: this.model.query })
    this.paintStatus()
  }

  private onInput(): void {
    this.waiting = null
    this.model.setQuery(this.field.value)
    this.stopTimer()
    if (this.debounce > 0)
      this.timer = setTimeout(() => this.ask(), this.debounce)
    this.list.scrollTop = 0
    this.render()
    if (this.debounce <= 0)
      this.ask()
  }

  // Choosing

  private modifiersOf(event: KeyboardEvent | MouseEvent): QuickPaletteModifiers {
    return { shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, mod: isApple() ? event.metaKey : event.ctrlKey }
  }

  private pick(modifiers: QuickPaletteModifiers): void {
    const row = this.model.activeRow
    if (!row)
      return
    const detail: QuickPalettePickDetail = { item: row.item, group: row.group, query: this.model.query, modifiers }
    this.waiting = null
    // Closed first: focus is back where it was, and a host that puts it
    // somewhere else when it hears of the pick has the last word.
    if (this.closeOnPick)
      this.close('pick')
    this.callbacks.onPick?.(detail)
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing)
      return
    if (event.key === 'Escape') {
      event.preventDefault()
      this.close('escape')
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const modifiers = this.modifiersOf(event)
      if (this.timer !== null && !this.model.activeIsCurrent)
        this.ask()
      if (this.model.activeIsCurrent)
        this.pick(modifiers)
      else if (!this.model.resultsAreCurrent)
        this.waiting = modifiers
      return
    }
    // With a modifier these are the field's: Shift+End selects to the end.
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || !this.model.move(event.key))
      return
    event.preventDefault()
    this.waiting = null
    this.paintActive(true)
  }

  private optionOf(event: Event): number {
    const el = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="option"]') : null
    return el ? this.options.indexOf(el) : -1
  }

  private onMouseDown(event: MouseEvent): void {
    if (event.target === this.field)
      return
    // The field keeps the focus, whatever is pressed.
    event.preventDefault()
    if (!this.panel.contains(event.target as Node))
      this.close('outside')
  }

  private onPointerMove(event: PointerEvent): void {
    if (event.clientX === this.pointer.x && event.clientY === this.pointer.y)
      return
    this.pointer = { x: event.clientX, y: event.clientY }
    const index = this.optionOf(event)
    if (index < 0 || index === this.model.active)
      return
    this.model.setActive(index)
    this.paintActive(false)
  }

  private onClick(event: MouseEvent): void {
    const index = this.optionOf(event)
    if (index < 0)
      return
    this.model.setActive(index)
    this.pick(this.modifiersOf(event))
  }
}
