/**
 * A workspace's sidebar and card in the DOM: the sidebar opens and closes,
 * and the separator beside it changes its width.
 *
 * The width is one custom property on the root. The sidebar, the separator
 * and the card are all placed from it by the stylesheet, so a drag writes one
 * value a frame.
 */
import type { SidebarLimits } from './core'
import { Listeners, setAttribute } from '../dom'
import { clampSidebarWidth, sidebarLimits, sidebarWidthForKey } from './core'

export interface WorkspaceShellOptions {
  sidebarOpen?: boolean
  /** Pixels. */
  sidebarWidth?: number
  limits?: Partial<SidebarLimits>
  /** Pixels an arrow key moves the separator. Default 16. */
  step?: number
}

export type SidebarResizeSource = 'pointer' | 'keyboard' | 'reset' | 'api'

export interface SidebarResizeDetail {
  /** Pixels. */
  width: number
  source: SidebarResizeSource
}

export interface WorkspaceShellCallbacks {
  onSidebarToggle?: (detail: { open: boolean }) => void
  onSidebarResize?: (detail: SidebarResizeDetail) => void
  onSidebarResizeEnd?: (detail: SidebarResizeDetail) => void
}

export class WorkspaceShellView {
  private readonly sidebar: HTMLElement
  private readonly separator: HTMLElement
  private readonly card: HTMLElement
  private readonly limits: SidebarLimits
  private readonly step: number
  private readonly listeners = new Listeners()
  private open: boolean
  private width: number
  private drag: { pointer: number, start: number, width: number } | null = null

  constructor(private readonly root: HTMLElement, options: WorkspaceShellOptions = {}, private readonly callbacks: WorkspaceShellCallbacks = {}) {
    const part = (name: string): HTMLElement => {
      const element = root.querySelector<HTMLElement>(`:scope > [data-workspace="${name}"]`)
      if (!element)
        throw new Error(`WorkspaceShellView: the root is missing its ${name}`)
      return element
    }
    this.sidebar = part('sidebar')
    this.separator = part('separator')
    this.card = part('card')
    this.limits = sidebarLimits(options.limits)
    this.step = options.step && options.step > 0 ? options.step : 16
    this.open = options.sidebarOpen !== false
    this.width = clampSidebarWidth(options.sidebarWidth ?? this.limits.initial, this.limits)

    this.listeners.add(this.separator, 'pointerdown', event => this.onPointerDown(event))
    this.listeners.add(this.separator, 'pointermove', event => this.onPointerMove(event))
    this.listeners.add(this.separator, 'pointerup', event => this.onPointerEnd(event))
    this.listeners.add(this.separator, 'pointercancel', event => this.onPointerEnd(event))
    this.listeners.add(this.separator, 'dblclick', () => this.resize(this.limits.initial, 'reset', true))
    this.listeners.add(this.separator, 'keydown', event => this.onKeyDown(event))

    this.paintOpen()
    this.paintWidth()
    root.setAttribute('data-workspace-ready', '')
  }

  get sidebarOpen(): boolean {
    return this.open
  }

  get sidebarWidth(): number {
    return this.width
  }

  /** Open or close the sidebar. `report` tells the host, which a change that came from the host does not need. */
  setSidebarOpen(open: boolean, report = false): void {
    if (open === this.open)
      return
    this.open = open
    // What closes takes its focus with it, and an element nobody can see must
    // not have the keyboard. The card is where the work goes on.
    const hadFocus = !open && this.sidebar.contains(document.activeElement)
    this.paintOpen()
    if (hadFocus)
      this.card.focus({ preventScroll: true })
    if (report)
      this.callbacks.onSidebarToggle?.({ open })
  }

  toggleSidebar(): void {
    this.setSidebarOpen(!this.open, true)
  }

  setSidebarWidth(width: unknown, report = false): void {
    // The host hearing of a drag and handing the width back must not fight it.
    if (this.drag && !report)
      return
    if (report)
      this.resize(clampSidebarWidth(width, this.limits), 'api', true)
    else
      this.apply(clampSidebarWidth(width, this.limits))
  }

  destroy(): void {
    this.listeners.dispose()
    this.root.removeAttribute('data-resizing')
    this.root.removeAttribute('data-workspace-ready')
  }

  private paintOpen(): void {
    this.root.setAttribute('data-sidebar', this.open ? 'open' : 'closed')
    this.sidebar.toggleAttribute('inert', !this.open)
    this.separator.tabIndex = this.open ? 0 : -1
    setAttribute(this.separator, 'aria-hidden', this.open ? null : 'true')
  }

  private paintWidth(): void {
    this.root.style.setProperty('--stx-workspace-sidebar-width', `${this.width}px`)
    this.separator.setAttribute('aria-valuemin', String(this.limits.min))
    this.separator.setAttribute('aria-valuemax', String(this.limits.max))
    this.separator.setAttribute('aria-valuenow', String(this.width))
    this.separator.setAttribute('aria-valuetext', `${this.width} pixels`)
  }

  private apply(width: number): boolean {
    if (width === this.width)
      return false
    this.width = width
    this.paintWidth()
    return true
  }

  private resize(width: number, source: SidebarResizeSource, end: boolean): void {
    if (this.apply(width))
      this.callbacks.onSidebarResize?.({ width, source })
    if (end)
      this.callbacks.onSidebarResizeEnd?.({ width: this.width, source })
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !this.open)
      return
    event.preventDefault()
    // Captured, so the drag keeps going over an iframe or outside the window.
    try {
      this.separator.setPointerCapture(event.pointerId)
    }
    catch {}
    this.drag = { pointer: event.pointerId, start: event.clientX, width: this.width }
    this.root.setAttribute('data-resizing', '')
  }

  private onPointerMove(event: PointerEvent): void {
    if (!this.drag || event.pointerId !== this.drag.pointer)
      return
    // From where the drag began, so a pointer that went past a limit and came
    // back picks the edge up where it left it.
    this.resize(clampSidebarWidth(this.drag.width + event.clientX - this.drag.start, this.limits), 'pointer', false)
  }

  private onPointerEnd(event: PointerEvent): void {
    const drag = this.drag
    if (!drag || event.pointerId !== drag.pointer)
      return
    this.drag = null
    this.root.removeAttribute('data-resizing')
    try {
      this.separator.releasePointerCapture(event.pointerId)
    }
    catch {}
    if (this.width !== drag.width)
      this.callbacks.onSidebarResizeEnd?.({ width: this.width, source: 'pointer' })
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey)
      return
    const width = sidebarWidthForKey(event.key, this.width, this.limits, this.step, event.shiftKey)
    if (width === null)
      return
    event.preventDefault()
    this.resize(width, event.key === 'Enter' ? 'reset' : 'keyboard', true)
  }
}
