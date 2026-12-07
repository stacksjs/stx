/**
 * Declarative Native Desktop Interactions
 *
 * One zero-config call (`enableNativeInteractions()`) wires the standard
 * desktop behaviors that apps otherwise duplicate across hundreds of lines
 * of DOM listeners:
 *
 * - `[data-native-quicklook]` / `[data-quicklook-path]`: Spacebar + double-click
 *   macOS Quick Look preview (with automatic gallery grouping via
 *   `[data-native-quicklook-group]` and auto-close on `stx:navigate`).
 * - `[data-native-draggable][data-native-path]` / `[data-drag-path]`: native
 *   Finder drag-out via `dragOut.startDrag()`.
 * - `[data-hotkey="..."]` / `[data-stx-hotkey="..."]`: declarative keyboard
 *   shortcuts that click the matching visible, enabled control.
 * - Standard desktop shortcuts: `⌘[` / `⌘]` (or `Alt+←` / `Alt+→`) for
 *   Back/Forward, `⌘F` to focus search (`[data-native-search]` /
 *   `input[type="search"]`) with `Escape` to clear & blur, and `⌘W` to close
 *   the current native window.
 * - Two-finger trackpad horizontal swipe for Back/Forward (`gestures.installHistorySwipe()`).
 * - Automatic window drag regions (`nativeWindow.enableDragRegions()`).
 */
import { dragOut, isDragOutAvailable } from './drag-out'
import { gestures } from './gestures'
import { nativeWindow } from './native-window'
import { quickLook } from './quick-look'

export interface NativeInteractionsOptions {
  /** Wire Spacebar & double-click Quick Look on `[data-native-quicklook]` elements. Default: `true`. */
  quickLook?: boolean
  /** Wire native Finder drag-out on `[data-native-draggable]` elements. Default: `true`. */
  dragOut?: boolean
  /** Wire declarative `[data-hotkey]` / `[data-stx-hotkey]` bindings. Default: `true`. */
  declarativeHotkeys?: boolean
  /** Wire `⌘[`/`⌘]` Back/Forward, `⌘F` search focus, and `⌘W` close. Default: `true`. */
  windowShortcuts?: boolean
  /** Allow `⌘W` / `Ctrl+W` to close the current native window. Default: `true` when `windowShortcuts` is enabled. */
  closeOnModW?: boolean
  /** Wire two-finger trackpad horizontal swipe Back/Forward. Default: `true`. */
  historySwipe?: boolean
  /** Wire `[data-craft-drag]` / `[data-app-region="drag"]` drag regions. Default: `true`. */
  dragRegions?: boolean
  /** Wire declarative accessible `[data-menu-trigger]` / `[data-menu-content]` dropdowns. Default: `true`. */
  declarativeMenus?: boolean
  /** Toggle `data-shortcuts-visible` on `[data-shortcut-hints]` while holding `⌘` / `Ctrl`. Default: `true`. */
  shortcutHints?: boolean
  /** Custom CSS selector for `⌘F` search focus target. Default: `'[data-native-search], input[type="search"]'`. */
  searchSelector?: string
  /** Optional custom Back handler (defaults to `window.stxRouter?.back()` or `history.back()`). */
  onBack?: () => void
  /** Optional custom Forward handler (defaults to `window.stxRouter?.forward()` or `history.forward()`). */
  onForward?: () => void
}

function matchesAnySelector(el: Element, selectorList: string): boolean {
  if (typeof el.matches !== 'function') return false
  for (const part of selectorList.split(',')) {
    const s = part.trim()
    if (s && el.matches(s)) return true
  }
  return false
}

function isEditable(el: EventTarget | null): boolean {
  if (!el || typeof el !== 'object') return false
  const node = el as HTMLElement
  const tag = (node.tagName || '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (node.isContentEditable) return true
  return false
}

function isVisibleAndEnabled(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled) return false
  if (el.getAttribute('aria-disabled') === 'true') return false
  if (el.hidden) return false
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
  }
  return true
}

function closestAttr(start: EventTarget | null, attrs: string[]): HTMLElement | null {
  let cur = start as HTMLElement | null
  while (cur && typeof cur.hasAttribute === 'function') {
    for (const attr of attrs) {
      if (cur.hasAttribute(attr)) return cur
    }
    cur = cur.parentElement
  }
  return null
}

function readQuickLookPath(el: HTMLElement | null): string | null {
  if (!el) return null
  const val = el.getAttribute('data-native-quicklook')
    || el.getAttribute('data-quicklook-path')
    || el.getAttribute('data-native-path')
  return val && val.trim().length > 0 ? val.trim() : null
}

function openQuickLookFor(target: HTMLElement, toggle = false): void {
  const path = readQuickLookPath(target)
  if (!path) return
  const group = closestAttr(target, ['data-native-quicklook-group'])
  if (group) {
    const nodes = Array.from(group.querySelectorAll<HTMLElement>('[data-native-quicklook], [data-quicklook-path]'))
    const paths: string[] = []
    let index = 0
    for (const node of nodes) {
      const p = readQuickLookPath(node)
      if (!p) continue
      if (node === target) index = paths.length
      paths.push(p)
    }
    if (paths.length > 1) {
      if (toggle) quickLook.toggle(paths, index)
      else quickLook.show(paths, index)
      return
    }
  }
  if (toggle) quickLook.toggle(path)
  else quickLook.show(path)
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const p = `${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase()
  return p.includes('mac')
}

interface ParsedCombo {
  key: string
  meta: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
}

function parseCombo(spec: string, mac: boolean): ParsedCombo | null {
  const tokens = spec.toLowerCase().split('+').map(t => t.trim()).filter(Boolean)
  if (tokens.length === 0) return null
  const combo: ParsedCombo = { key: '', meta: false, ctrl: false, alt: false, shift: false }
  for (const tok of tokens) {
    if (tok === 'cmd' || tok === 'meta' || tok === 'command' || tok === '⌘') combo.meta = true
    else if (tok === 'ctrl' || tok === 'control') combo.ctrl = true
    else if (tok === 'mod' || tok === 'cmdorctrl') {
      if (mac) combo.meta = true
      else combo.ctrl = true
    }
    else if (tok === 'alt' || tok === 'opt' || tok === 'option' || tok === '⌥') combo.alt = true
    else if (tok === 'shift' || tok === '⇧') combo.shift = true
    else if (tok === 'esc') combo.key = 'escape'
    else if (tok === 'space' || tok === 'spacebar') combo.key = ' '
    else if (tok === 'enter' || tok === 'return') combo.key = 'enter'
    else combo.key = tok
  }
  return combo.key ? combo : null
}

function matchesCombo(event: KeyboardEvent, combo: ParsedCombo): boolean {
  if (!!event.metaKey !== combo.meta) return false
  if (!!event.ctrlKey !== combo.ctrl) return false
  if (!!event.altKey !== combo.alt) return false
  if (!!event.shiftKey !== combo.shift) return false
  return (event.key || '').toLowerCase() === combo.key
}

function defaultBack(): void {
  if (typeof window === 'undefined') return
  const router = (window as any).stxRouter
  if (router && typeof router.back === 'function') {
    if (typeof router.canGoBack !== 'function' || router.canGoBack()) router.back()
    return
  }
  if (typeof history !== 'undefined') history.back()
}

function defaultForward(): void {
  if (typeof window === 'undefined') return
  const router = (window as any).stxRouter
  if (router && typeof router.forward === 'function') {
    if (typeof router.canGoForward !== 'function' || router.canGoForward()) router.forward()
    return
  }
  if (typeof history !== 'undefined') history.forward()
}

let activeDispose: (() => void) | null = null

/**
 * Enable declarative native desktop interactions on the current document.
 *
 * Safe to call multiple times: replaces any previous installation cleanly and
 * returns a `dispose()` callback that tears down all listeners.
 */
export function enableNativeInteractions(options: NativeInteractionsOptions = {}): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}

  if (activeDispose) {
    activeDispose()
    activeDispose = null
  }

  const enableQL = options.quickLook !== false
  const enableDrag = options.dragOut !== false
  const enableHotkeys = options.declarativeHotkeys !== false
  const enableWindowKeys = options.windowShortcuts !== false
  const enableCloseModW = options.closeOnModW !== false
  const enableSwipe = options.historySwipe !== false
  const enableDragRegions = options.dragRegions !== false
  const enableMenus = options.declarativeMenus !== false
  const enableHints = options.shortcutHints !== false
  const searchSel = options.searchSelector || '[data-native-search], input[type="search"]'
  const goBack = options.onBack || defaultBack
  const goForward = options.onForward || defaultForward
  const mac = isMacPlatform()

  const cleanups: Array<() => void> = []

  if (enableQL) {
    const onDblClick = (e: MouseEvent) => {
      const target = closestAttr(e.target, ['data-native-quicklook', 'data-quicklook-path'])
      if (!target) return
      if (isEditable(e.target)) return
      openQuickLookFor(target)
    }
    const onNavigate = () => {
      if (quickLook.available) void quickLook.close()
    }
    document.addEventListener('dblclick', onDblClick)
    window.addEventListener('stx:navigate', onNavigate)
    cleanups.push(() => {
      document.removeEventListener('dblclick', onDblClick)
      window.removeEventListener('stx:navigate', onNavigate)
    })
  }

  if (enableDrag) {
    const onDragStart = (e: DragEvent) => {
      const el = closestAttr(e.target, ['data-native-draggable', 'data-drag-path'])
      if (!el) return
      const path = el.getAttribute('data-native-path') || el.getAttribute('data-drag-path')
      if (!path || !isDragOutAvailable()) return
      e.preventDefault()
      void dragOut(path, { event: e }).catch(() => {})
    }
    document.addEventListener('dragstart', onDragStart)
    cleanups.push(() => document.removeEventListener('dragstart', onDragStart))
  }

  if (enableQL || enableHotkeys || enableWindowKeys) {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const editable = isEditable(e.target)
      const mod = mac ? e.metaKey : e.ctrlKey

      // Spacebar Quick Look on focused or selected previewable row
      if (enableQL && e.key === ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && !editable) {
        const active = document.activeElement as HTMLElement | null
        const tag = (active?.tagName || '').toUpperCase()
        if (tag !== 'BUTTON' && tag !== 'A') {
          const qlTarget = closestAttr(active, ['data-native-quicklook', 'data-quicklook-path'])
            || document.querySelector<HTMLElement>('[data-native-quicklook][aria-selected="true"], [data-quicklook-path][aria-selected="true"]')
          if (qlTarget) {
            e.preventDefault()
            openQuickLookFor(qlTarget, true)
            return
          }
        }
      }

      // Declarative [data-hotkey] / [data-stx-hotkey]
      if (enableHotkeys) {
        const candidates = document.querySelectorAll<HTMLElement>('[data-hotkey], [data-stx-hotkey]')
        for (const el of candidates) {
          const spec = el.getAttribute('data-hotkey') || el.getAttribute('data-stx-hotkey')
          if (!spec) continue
          const combo = parseCombo(spec, mac)
          if (!combo) continue
          if (editable && !combo.meta && !combo.ctrl && !combo.alt) continue
          if (!matchesCombo(e, combo)) continue
          if (!isVisibleAndEnabled(el)) continue
          e.preventDefault()
          el.click()
          return
        }
      }

      if (!enableWindowKeys) return

      // Escape inside a search input clears it first, then blurs
      if (e.key === 'Escape' && editable) {
        const input = e.target as HTMLInputElement
        if (matchesAnySelector(input, searchSel)) {
          if (input.value) {
            input.value = ''
            input.dispatchEvent(new Event('input', { bubbles: true }))
          }
          else {
            input.blur()
          }
          e.preventDefault()
          return
        }
      }

      // ⌘F / Ctrl+F focuses the page's search field
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        const fields = document.querySelectorAll<HTMLElement>(searchSel)
        for (const field of fields) {
          if (isVisibleAndEnabled(field)) {
            e.preventDefault()
            field.focus()
            if (typeof (field as HTMLInputElement).select === 'function') (field as HTMLInputElement).select()
            return
          }
        }
      }

      // ⌘[ / ⌘] or Alt+ArrowLeft / Alt+ArrowRight for Back/Forward
      if ((mac && e.metaKey && !e.ctrlKey && !e.altKey && e.key === '[') || (!mac && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft')) {
        e.preventDefault()
        goBack()
        return
      }
      if ((mac && e.metaKey && !e.ctrlKey && !e.altKey && e.key === ']') || (!mac && e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight')) {
        e.preventDefault()
        goForward()
        return
      }

      // ⌘W / Ctrl+W closes the current native Craft window
      if (enableCloseModW && mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'w') {
        if ((window as any).craft?.window?.close) {
          e.preventDefault()
          void nativeWindow.close()
        }
      }
    }

    document.addEventListener('keydown', onKeyDown)
    cleanups.push(() => document.removeEventListener('keydown', onKeyDown))
  }

  if (enableSwipe) {
    cleanups.push(gestures.installHistorySwipe({
      onNavigate: (dir) => {
        if (dir === 'back') goBack()
        else goForward()
      },
    }))
  }

  if (enableDragRegions) {
    cleanups.push(nativeWindow.enableDragRegions())
  }

  if (enableMenus) {
    const findMenuForTrigger = (trigger: HTMLElement): HTMLElement | null => {
      const id = trigger.getAttribute('data-menu-trigger')
      if (id) {
        const byAttr = document.querySelector<HTMLElement>(`[data-menu-content="${id}"]`)
        if (byAttr) return byAttr
      }
      const root = closestAttr(trigger, ['data-menu-root'])
      return root ? root.querySelector<HTMLElement>('[data-menu-content]') : null
    }

    const closeAllMenus = (restoreFocusFor?: HTMLElement | null) => {
      const openTriggers = document.querySelectorAll<HTMLElement>('[data-menu-trigger][aria-expanded="true"]')
      for (const trigger of openTriggers) {
        const menu = findMenuForTrigger(trigger)
        if (menu) menu.hidden = true
        trigger.setAttribute('aria-expanded', 'false')
        if (restoreFocusFor && restoreFocusFor === trigger) trigger.focus()
      }
    }

    const onMenuClick = (e: MouseEvent) => {
      const trigger = closestAttr(e.target, ['data-menu-trigger'])
      if (trigger) {
        const menu = findMenuForTrigger(trigger)
        if (!menu) return
        const opening = menu.hidden
        closeAllMenus()
        if (opening) {
          menu.hidden = false
          trigger.setAttribute('aria-expanded', 'true')
        }
        return
      }
      const insideMenu = closestAttr(e.target, ['data-menu-content'])
      if (insideMenu) {
        const item = closestAttr(e.target, ['role'])
        if (item && item.getAttribute('role') === 'menuitem') closeAllMenus()
        return
      }
      closeAllMenus()
    }

    const onMenuKey = (e: KeyboardEvent) => {
      const openTrigger = document.querySelector<HTMLElement>('[data-menu-trigger][aria-expanded="true"]')
      if (!openTrigger) return
      const menu = findMenuForTrigger(openTrigger)
      if (!menu || menu.hidden) return
      if (e.key === 'Escape') {
        e.preventDefault()
        closeAllMenus(openTrigger)
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(isVisibleAndEnabled)
        if (!items.length) return
        e.preventDefault()
        const cur = items.indexOf(document.activeElement as HTMLElement)
        const step = e.key === 'ArrowDown' ? 1 : -1
        const next = cur === -1 ? (step > 0 ? 0 : items.length - 1) : (cur + step + items.length) % items.length
        items[next]?.focus()
      }
    }

    const onMenuNav = () => closeAllMenus()
    document.addEventListener('click', onMenuClick)
    document.addEventListener('keydown', onMenuKey)
    window.addEventListener('stx:navigate', onMenuNav)
    cleanups.push(() => {
      document.removeEventListener('click', onMenuClick)
      document.removeEventListener('keydown', onMenuKey)
      window.removeEventListener('stx:navigate', onMenuNav)
    })
  }

  if (enableHints) {
    const setHints = (visible: boolean) => {
      const targets = document.querySelectorAll<HTMLElement>('[data-shortcut-hints]')
      for (const el of targets) {
        if (visible) el.setAttribute('data-shortcuts-visible', '')
        else el.removeAttribute('data-shortcuts-visible')
      }
    }
    const modOnly = (e: KeyboardEvent) => (mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey
    const onHintDown = (e: KeyboardEvent) => {
      if (modOnly(e)) setHints(true)
      else setHints(false)
    }
    const onHintUp = (e: KeyboardEvent) => {
      const key = (e.key || '').toLowerCase()
      if ((mac && key === 'meta') || (!mac && key === 'control') || !modOnly(e)) setHints(false)
    }
    const clearHints = () => setHints(false)
    const onVis = () => { if (document.hidden) setHints(false) }

    document.addEventListener('keydown', onHintDown, true)
    document.addEventListener('keyup', onHintUp, true)
    window.addEventListener('blur', clearHints)
    window.addEventListener('craft:window:blur', clearHints)
    document.addEventListener('visibilitychange', onVis)
    cleanups.push(() => {
      document.removeEventListener('keydown', onHintDown, true)
      document.removeEventListener('keyup', onHintUp, true)
      window.removeEventListener('blur', clearHints)
      window.removeEventListener('craft:window:blur', clearHints)
      document.removeEventListener('visibilitychange', onVis)
      setHints(false)
    })
  }

  const dispose = () => {
    for (const fn of cleanups) {
      try { fn() } catch { /* ignore */ }
    }
    cleanups.length = 0
    if (activeDispose === dispose) activeDispose = null
  }
  activeDispose = dispose
  return dispose
}
