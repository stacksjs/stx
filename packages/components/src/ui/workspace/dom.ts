/**
 * The few things every part of a workspace does to the DOM.
 *
 * Everything a host hands over (a label, a title, a highlight) goes in as a
 * text node. Nothing in this folder writes HTML.
 */
import type { MatchRange } from './text'
import { cutText } from './text'

type Inert = HTMLElement & { __stx_inert_content?: boolean }

/** What is written under here is the host's data, and never a template: braces in it stay braces. */
export function holdsData(element: HTMLElement): void {
  (element as Inert).__stx_inert_content = true
}

export function make(tag: string, className: string, hidden = false): HTMLElement {
  const element = document.createElement(tag)
  element.className = className
  if (hidden)
    element.setAttribute('aria-hidden', 'true')
  return element
}

/** Write text, only when it is not what is there already. */
export function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text)
    element.textContent = text
}

/** Write text with its matches in `<mark>`. */
export function setMarkedText(element: HTMLElement, text: string, ranges: readonly MatchRange[] | null | undefined): void {
  if (!ranges || ranges.length === 0) {
    if (element.firstElementChild || element.textContent !== text)
      element.textContent = text
    return
  }
  element.replaceChildren(...cutText(text, ranges).map((piece) => {
    if (!piece.match)
      return document.createTextNode(piece.text)
    const mark = document.createElement('mark')
    mark.textContent = piece.text
    return mark
  }))
}

/** Set an attribute, or take it off for null. */
export function setAttribute(element: HTMLElement, name: string, value: string | null): void {
  if (value === null)
    element.removeAttribute(name)
  else if (element.getAttribute(name) !== value)
    element.setAttribute(name, value)
}

export function isApple(): boolean {
  if (typeof navigator === 'undefined')
    return false
  return /mac|iphone|ipad/i.test(String(navigator.platform || navigator.userAgent || ''))
}

/** Listeners that can all be taken off again. */
export class Listeners {
  private readonly disposers: Array<() => void> = []

  add(target: EventTarget, type: string, handler: (event: any) => void, options?: AddEventListenerOptions): void {
    target.addEventListener(type, handler, options)
    this.disposers.push(() => target.removeEventListener(type, handler, options))
  }

  dispose(): void {
    for (const dispose of this.disposers) dispose()
    this.disposers.length = 0
  }
}
