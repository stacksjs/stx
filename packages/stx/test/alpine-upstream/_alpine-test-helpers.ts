/**
 * Minimal Cypress-compatible test harness for running upstream `alpinejs/alpine`
 * integration tests directly against `stx` in `bun:test` + `very-happy-dom`.
 *
 * Commands (`get(sel).click()`, `.type()`, `.should(...)`, etc.) are queued and
 * executed sequentially with async microtask/rAF flushing after mutations so
 * upstream Alpine test bodies can run verbatim.
 */
import { expect, it } from 'bun:test'
import path from 'node:path'
import { Window } from 'very-happy-dom'
import { processDirectives } from '../../src/process'
import { generateSignalsRuntimeDev } from '../../src/signals'

export function html(strings: TemplateStringsArray, ...values: unknown[]): string {
  return String.raw({ raw: strings.raw }, ...values)
}

type Assertion = (els: any[], selector: string) => void

export function haveText(expected: string): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    const actual = (els[0].textContent ?? '').trim()
    expect(actual).toBe(expected)
  }
}

export function notHaveText(unexpected: string): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    const actual = (els[0].textContent ?? '').trim()
    expect(actual).not.toBe(unexpected)
  }
}

export function contain(expected: string): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(els[0].textContent ?? '').toContain(expected)
  }
}

export function haveAttribute(name: string, expected?: string): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(els[0].hasAttribute(name), `Expected "${selector}" to have attribute "${name}"`).toBe(true)
    if (expected !== undefined) {
      expect(els[0].getAttribute(name)).toBe(expected)
    }
  }
}

export function notHaveAttribute(name: string): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(els[0].hasAttribute(name), `Expected "${selector}" NOT to have attribute "${name}" (got "${els[0].getAttribute(name)}")`).toBe(false)
  }
}

export function haveClasses(classes: string[]): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    const actual = String(els[0].getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
    for (const cls of classes) {
      expect(actual, `Expected "${selector}" to have class "${cls}" (has: "${actual.join(' ')}")`).toContain(cls)
    }
  }
}

export function notHaveClasses(classes: string[]): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    const actual = String(els[0].getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
    for (const cls of classes) {
      expect(actual, `Expected "${selector}" NOT to have class "${cls}" (has: "${actual.join(' ')}")`).not.toContain(cls)
    }
  }
}

export function haveValue(expected: string): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(String(els[0].value ?? '')).toBe(expected)
  }
}

export function beVisible(): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(els[0].style?.display).not.toBe('none')
  }
}

export function beHidden(): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(els[0].style?.display).toBe('none')
  }
}

export function beChecked(): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(Boolean(els[0].checked)).toBe(true)
  }
}

export function notBeChecked(): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    expect(Boolean(els[0].checked)).toBe(false)
  }
}

export function exist(): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
  }
}

export function notExist(): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" NOT to exist`).toBe(0)
  }
}

export function haveLength(expected: number): Assertion {
  return (els) => {
    expect(els.length).toBe(expected)
  }
}

export function haveData(key: string, expected: unknown): Assertion {
  return (els, selector) => {
    expect(els.length, `Expected "${selector}" to exist`).toBeGreaterThan(0)
    const state = els[0].__stx_state
    expect(state, `Expected "${selector}" to have reactive x-data state`).toBeDefined()
    expect(state[key]).toEqual(expected)
  }
}

const RUNTIME_SOURCE = generateSignalsRuntimeDev()

const flushTick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 15))

interface ElementHandle {
  should: (assertionOrName: Assertion | string, arg?: any) => ElementHandle
  click: (opts?: Record<string, any>) => ElementHandle
  type: (text: string | number) => ElementHandle
  clear: () => ElementHandle
  check: () => ElementHandle
  uncheck: () => ElementHandle
  select: (value: string) => ElementHandle
  trigger: (eventName: string, opts?: Record<string, any>) => ElementHandle
  then: (fn: (els: any[]) => void) => ElementHandle
}

function createRunner(win: any, queue: Array<() => Promise<void> | void>) {
  function query(selector: string): any[] {
    return Array.from(win.document.querySelectorAll(selector))
  }

  function get(selector: string): ElementHandle {
    const handle: ElementHandle = {
      should(assertionOrName, arg) {
        queue.push(() => {
          const els = query(selector)
          if (typeof assertionOrName === 'function') {
            assertionOrName(els, selector)
          }
          else if (assertionOrName === 'exist') {
            exist()(els, selector)
          }
          else if (assertionOrName === 'not.exist') {
            notExist()(els, selector)
          }
          else if (assertionOrName === 'have.length') {
            haveLength(arg)(els, selector)
          }
          else {
            throw new Error(`Unsupported .should("${assertionOrName}")`)
          }
        })
        return handle
      },

      click(opts = {}) {
        queue.push(async () => {
          const el = query(selector)[0]
          expect(el, `click(): "${selector}" not found`).toBeDefined()
          const tag = el.tagName?.toUpperCase()
          const type = String(el.type ?? '').toLowerCase()
          const mousedownEvt = new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, ...opts })
          el.dispatchEvent(mousedownEvt)
          const clickEvt = new win.MouseEvent('click', { bubbles: true, cancelable: true, ...opts })
          el.dispatchEvent(clickEvt)
          if (!clickEvt.defaultPrevented) {
            if (tag === 'INPUT' && type === 'checkbox') {
              el.checked = !el.checked
              el.dispatchEvent(new win.Event('change', { bubbles: true }))
            }
            else if (tag === 'INPUT' && type === 'radio') {
              if (el.name) {
                for (const other of query(`input[type="radio"][name="${el.name}"]`)) {
                  if (other !== el) other.checked = false
                }
              }
              el.checked = true
              el.dispatchEvent(new win.Event('change', { bubbles: true }))
            }
            else if (tag === 'BUTTON' && type === 'reset') {
              const form = el.closest?.('form')
              if (form) {
                form.reset?.()
                form.dispatchEvent(new win.Event('reset', { bubbles: true }))
              }
            }
          }
          await flushTick()
        })
        return handle
      },

      type(rawText) {
        queue.push(async () => {
          const el = query(selector)[0]
          expect(el, `type(): "${selector}" not found`).toBeDefined()
          const text = String(rawText)
          if (text === '{enter}') {
            el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
            el.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }))
            await flushTick()
            return
          }
          if (text === '{esc}' || text === '{escape}') {
            el.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
            el.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'Escape', bubbles: true, cancelable: true }))
            await flushTick()
            return
          }
          for (const ch of text) {
            el.dispatchEvent(new win.KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }))
            el.value = String(el.value ?? '') + ch
            el.dispatchEvent(new win.Event('input', { bubbles: true }))
            el.dispatchEvent(new win.KeyboardEvent('keyup', { key: ch, bubbles: true, cancelable: true }))
          }
          await flushTick()
        })
        return handle
      },

      clear() {
        queue.push(async () => {
          const el = query(selector)[0]
          expect(el, `clear(): "${selector}" not found`).toBeDefined()
          el.value = ''
          el.dispatchEvent(new win.Event('input', { bubbles: true }))
          el.dispatchEvent(new win.Event('change', { bubbles: true }))
          await flushTick()
        })
        return handle
      },

      check() {
        queue.push(async () => {
          const el = query(selector)[0]
          expect(el, `check(): "${selector}" not found`).toBeDefined()
          const clickEvt = new win.MouseEvent('click', { bubbles: true, cancelable: true })
          el.dispatchEvent(clickEvt)
          if (!clickEvt.defaultPrevented && !el.checked) {
            const type = String(el.type ?? '').toLowerCase()
            if (type === 'radio' && el.name) {
              for (const other of query(`input[type="radio"][name="${el.name}"]`)) {
                if (other !== el) other.checked = false
              }
            }
            el.checked = true
            el.dispatchEvent(new win.Event('change', { bubbles: true }))
          }
          await flushTick()
        })
        return handle
      },

      uncheck() {
        queue.push(async () => {
          const el = query(selector)[0]
          expect(el, `uncheck(): "${selector}" not found`).toBeDefined()
          const clickEvt = new win.MouseEvent('click', { bubbles: true, cancelable: true })
          el.dispatchEvent(clickEvt)
          if (!clickEvt.defaultPrevented && el.checked) {
            el.checked = false
            el.dispatchEvent(new win.Event('change', { bubbles: true }))
          }
          await flushTick()
        })
        return handle
      },

      select(value) {
        queue.push(async () => {
          const el = query(selector)[0]
          expect(el, `select(): "${selector}" not found`).toBeDefined()
          el.value = value
          el.dispatchEvent(new win.Event('change', { bubbles: true }))
          await flushTick()
        })
        return handle
      },

      trigger(eventName, opts = {}) {
        queue.push(async () => {
          const el = query(selector)[0]
          expect(el, `trigger(): "${selector}" not found`).toBeDefined()
          el.dispatchEvent(new win.Event(eventName, { bubbles: true, cancelable: true, ...opts }))
          await flushTick()
        })
        return handle
      },

      then(fn) {
        queue.push(async () => {
          fn(query(selector))
          await flushTick()
        })
        return handle
      },
    }
    return handle
  }

  return { get }
}

async function mountAlpineHtml(markup: string, setupScript?: string): Promise<{ win: any, cleanup: () => void }> {
  const saved = {
    window: (globalThis as any).window,
    document: (globalThis as any).document,
    location: (globalThis as any).location,
    history: (globalThis as any).history,
    CustomEvent: (globalThis as any).CustomEvent,
    Event: (globalThis as any).Event,
    MouseEvent: (globalThis as any).MouseEvent,
    KeyboardEvent: (globalThis as any).KeyboardEvent,
    Node: (globalThis as any).Node,
    HTMLElement: (globalThis as any).HTMLElement,
    MutationObserver: (globalThis as any).MutationObserver,
    getComputedStyle: (globalThis as any).getComputedStyle,
    requestAnimationFrame: (globalThis as any).requestAnimationFrame,
  }

  const processed = await processDirectives(
    `<html><head><meta charset="utf-8"></head><body>${markup}</body></html>`,
    {},
    path.join(import.meta.dir, 'alpine-upstream-fixture.stx'),
    { root: import.meta.dir, buildMode: 'serve', cache: false } as never,
    new Set<string>(),
  )

  const win = new Window({ url: 'http://localhost/' })
  const raf = (fn: () => void) => setTimeout(fn, 0)
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    location: win.location,
    history: win.history,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    Node: win.Node,
    HTMLElement: win.HTMLElement,
    MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: raf,
  })
  win.requestAnimationFrame = raf
  win.document.write(processed)

  // Execute signals runtime + inline scripts in global scope (mirrors browser script execution)
  // eslint-disable-next-line no-eval
  ;(0, eval)(RUNTIME_SOURCE)
  const addedGlobals: string[] = []
  if (setupScript) {
    const beforeKeys = new Set(Object.keys(win))
    // eslint-disable-next-line no-eval
    ;(0, eval)(setupScript)
    for (const k of Object.keys(win)) {
      if (!beforeKeys.has(k) && !(k in globalThis)) {
        ;(globalThis as any)[k] = win[k]
        addedGlobals.push(k)
      }
    }
  }
  for (const script of Array.from(win.document.querySelectorAll('script')) as any[]) {
    const code = script.textContent
    if (code && code.trim()) {
      // eslint-disable-next-line no-eval
      ;(0, eval)(code)
    }
  }
  win.document.dispatchEvent(new win.Event('DOMContentLoaded'))
  await flushTick()

  return {
    win,
    cleanup: () => {
      for (const k of addedGlobals) delete (globalThis as any)[k]
      Object.assign(globalThis, saved)
    },
  }
}

export function alpineTest(
  name: string,
  template: string | [string, string],
  callback: (helpers: { get: (selector: string) => ElementHandle }, win: any) => void,
): void {
  it(name, async () => {
    const [markup, setupScript] = Array.isArray(template) ? template : [template, undefined]
    const { win, cleanup } = await mountAlpineHtml(markup, setupScript)
    try {
      const queue: Array<() => Promise<void> | void> = []
      const helpers = createRunner(win, queue)
      callback(helpers, win)
      for (const step of queue) {
        await step()
      }
    }
    finally {
      cleanup()
    }
  })
}

alpineTest.skip = (
  name: string,
  _template?: string | [string, string],
  _callback?: (...args: any[]) => void,
): void => {
  it.skip(name, () => {})
}
