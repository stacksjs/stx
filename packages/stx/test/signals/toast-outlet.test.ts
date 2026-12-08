/**
 * An app shell's toast outlet (stacksjs/stx#2328): `<ToastOutlet />`, the
 * `useToast()` API any scope can reach, an outlet that survives the router
 * swapping page content, and a server-queued flash for the next page.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { StxToastBuiltin } from '../../src/builtins/toast'
import { processDirectives } from '../../src/process'
import { generateSignalsRuntimeDev } from '../../src/signals'
import { FLASH_TOAST_COOKIE, flashToast, withToast } from '../../src/toast-flash'

// eslint-disable-next-line ts/no-explicit-any
declare const window: any

const toasts = (): HTMLElement[] => [...document.querySelectorAll('[data-stx-toast]')] as HTMLElement[]
const props = (s: Record<string, string> = {}) => ({ static: s, serverDynamic: {}, clientReactive: {}, events: {} }) as never

describe('<ToastOutlet>', () => {
  it('is the toast outlet, under its app-shell name, as a polite live region', () => {
    expect(StxToastBuiltin.aliases).toContain('ToastOutlet')
    const html = StxToastBuiltin.render(props({ position: 'bottom-right' }), '', {} as never)
    expect(html).toContain('id="stx-toast-container"')
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain('data-stx-toast-position="bottom-right"')
  })
})

describe('useToast', () => {
  beforeAll(() => {
    // eslint-disable-next-line no-new-func
    new Function(generateSignalsRuntimeDev())()
  })

  beforeEach(() => {
    document.body.innerHTML = '<main><div id="page"></div></main><div id="stx-toast-container"></div>'
  })

  it('shows a toast with a title, message and type, and dismisses it by id', async () => {
    const api = window.useToast()
    const handle = api.show({ title: 'Saved', message: 'Key created', type: 'success', duration: 0, id: 'save' })
    expect(handle).toBe('save')
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0]!.querySelector('[data-stx-toast-title]')?.textContent).toBe('Saved')
    expect(toasts()[0]!.textContent).toContain('Key created')
    expect(toasts()[0]!.getAttribute('role')).toBe('status')
    api.dismiss('save')
    expect(toasts()[0]!.hasAttribute('data-stx-toast-exiting')).toBe(true)
  })

  it('makes an error an alert, which is assertive', () => {
    window.stx.useToast().show({ message: 'Could not save', type: 'error' })
    expect(toasts()[0]!.getAttribute('role')).toBe('alert')
  })

  it('is the same outlet from every scope, and stacks rather than overlapping', () => {
    window.useToast().show({ message: 'one', duration: 0 })
    window.stx.useToast().show({ message: 'two', duration: 0 })
    const container = document.querySelector('#stx-toast-container')!
    expect(container.querySelectorAll('[data-stx-toast]')).toHaveLength(2)
  })

  it('keeps the outlet when the router swaps the page content it was written in', () => {
    // Found by walking <body>'s children: the DOM emulator does not re-index an
    // element's id when it moves, so `#stx-toast-container` misses it there.
    const outlets = () => [...document.body.querySelectorAll('div')].filter(el => el.id === 'stx-toast-container')
    document.body.innerHTML = '<main id="main"><div id="stx-toast-container"></div><p>page</p></main>'
    window.useToast().show({ message: 'kept', duration: 0 })
    const container = outlets()[0]!
    expect(container.parentNode).toBe(document.body)
    // The fragment swap: <main>'s content replaced, with a new page's outlet in it.
    document.getElementById('main')!.innerHTML = '<div id="stx-toast-container"></div><p>next</p>'
    window.useToast().show({ message: 'after', duration: 0 })
    expect(outlets()).toEqual([container])
    expect(toasts().map(t => t.textContent)).toEqual(['kept', 'after'].map(t => expect.stringContaining(t)) as never)
  })

  it('translates the dismiss button accessible name via dismissLabel while preserving the English default and focus restoration (#2261)', async () => {
    // 1. Default <StxToast /> keeps "Dismiss notification".
    const defaultRendered = await processDirectives('<button id="opener">Open</button><StxToast />', {}, join(tmpdir(), 'toast-default.stx'), { cache: false, debug: false }, new Set())
    document.body.innerHTML = defaultRendered
    window.useToast().show({ message: 'Default toast', duration: 0 })
    const defaultClose = toasts()[0]!.querySelector<HTMLButtonElement>('button:not([data-stx-toast-action])')!
    expect(defaultClose.getAttribute('aria-label')).toBe('Dismiss notification')

    // 2. Renderer-to-runtime with Spanish dismissLabel containing quotation marks.
    const spanishLabel = 'Descartar "notificación"'
    const localizedRendered = await processDirectives(
      '<button id="opener">Publicar</button><StxToast position="bottom-center" :dismissLabel="label" />',
      { label: spanishLabel },
      join(tmpdir(), 'toast-es.stx'),
      { cache: false, debug: false },
      new Set(),
    )
    document.body.innerHTML = localizedRendered
    const opener = document.getElementById('opener') as HTMLButtonElement
    opener.focus()

    window.useToast().show({ title: 'Guardado', message: 'Publicación programada', type: 'success', duration: 0 })
    window.stx.toast.warning('Revisa el horario', { duration: 0 })
    const renderedToasts = toasts()
    expect(renderedToasts).toHaveLength(2)

    const buttons = renderedToasts.map(item => item.querySelector<HTMLButtonElement>('button:not([data-stx-toast-action])')!)
    expect(buttons.map(btn => btn.getAttribute('aria-label'))).toEqual([spanishLabel, spanishLabel])

    buttons[0]!.focus()
    buttons[0]!.click()
    expect(renderedToasts[0]!.hasAttribute('data-stx-toast-exiting')).toBe(true)
    expect(document.activeElement).toBe(opener)
  })
})

describe('flash toasts', () => {
  it('queue the plain fields in a short-lived cookie', () => {
    const cookie = flashToast({ type: 'success', title: 'Key created', message: 'Copy it now', actions: [{ label: 'x' }] } as never)
    expect(cookie.startsWith(`${FLASH_TOAST_COOKIE}=`)).toBe(true)
    expect(cookie).toContain('Path=/; Max-Age=60; SameSite=Lax')
    const value = JSON.parse(decodeURIComponent(cookie.split(';')[0]!.slice(FLASH_TOAST_COOKIE.length + 1)))
    expect(value).toEqual([{ type: 'success', title: 'Key created', message: 'Copy it now' }])
  })

  it('ride on a redirect', () => {
    const response = withToast(new Response(null, { status: 303, headers: { Location: '/keys' } }), { message: 'Done' }, { secure: true })
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe('/keys')
    expect(response.headers.get('Set-Cookie')).toMatch(/^stx-toast=.*; Secure$/)
  })

  it('refuse more than a cookie holds', () => {
    expect(() => flashToast({ message: 'x'.repeat(5000) })).toThrow(RangeError)
  })

  it('are shown once on the next page, as text, and the cookie cleared', async () => {
    // eslint-disable-next-line no-new-func
    new Function(generateSignalsRuntimeDev())()
    document.body.innerHTML = '<div id="stx-toast-container"></div>'
    document.cookie = flashToast({ type: 'warning', title: '<b>Heads up</b>', message: 'Quota at 90%' }).split(';')[0]!
    window.dispatchEvent(new window.Event('stx:load'))
    const shown = toasts()
    expect(shown).toHaveLength(1)
    expect(shown[0]!.querySelector('[data-stx-toast-title]')?.textContent).toBe('<b>Heads up</b>')
    expect(shown[0]!.querySelector('b')).toBeNull()
    expect(document.cookie).not.toContain('stx-toast=%')
    window.dispatchEvent(new window.Event('stx:load'))
    expect(toasts()).toHaveLength(1)
  })
})
