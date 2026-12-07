/**
 * What a screen reader is told by a Badge and by a Tooltip.
 *
 * Both were wrong in opposite directions: the Badge announced everything, and
 * the Tooltip announced nothing.
 *
 * ## Badge
 *
 * Every badge carried `role="status"`, which is an ARIA live region: a screen
 * reader watches it and reads out any change to its contents. A badge is
 * usually a styled label -- a tag, a count, a status pill in a table cell --
 * and a page of them becomes a page of live regions. One estate has 126 badges
 * on a single view, so one re-render could queue 126 announcements, and the
 * interruption is the point of a live region: it speaks over whatever the user
 * is reading. It is now opt-in.
 *
 * ## Tooltip
 *
 * `role="tooltip"` names what an element IS; it does not attach it to
 * anything. With no `aria-describedby` on the trigger, a screen reader never
 * reached the element and the role announced nothing -- which made the
 * component a DOWNGRADE from the native `title=` it replaces, since that at
 * least is announced.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'bun:test'
import { boot, closeBrowser, layout, page, renderApp, settle } from '../../stx/test/router/spa-harness'
import { markup, render } from './utils/render-component'
import { parse } from './utils/render-component'

const UI_DIR = path.join(import.meta.dir, '..', 'src', 'ui')

describe('Badge announces only when asked to', () => {
  it('is not a live region by default', async () => {
    const html = markup(await render('<Badge>New</Badge>'))
    expect(html).not.toContain('role="status"')
    expect(html).not.toContain('aria-live')
  })

  it('is a polite live region on request', async () => {
    const html = markup(await render('<Badge live>7</Badge>'))
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
  })

  it('can interrupt when the caller says so', async () => {
    const html = markup(await render('<Badge live="assertive">7</Badge>'))
    expect(html).toContain('aria-live="assertive"')
  })

  it('reads live="false" as off', async () => {
    // The $bool rule: a prop written as an attribute arrives as a string, and
    // "false" is truthy. Turning a badge INTO a live region when asked for the
    // opposite is the exact failure #2006 was about.
    const html = markup(await render('<Badge live="false">7</Badge>'))
    expect(html).not.toContain('aria-live')
  })

  it('still renders its content and variant', async () => {
    const html = markup(await render('<Badge variant="danger">3</Badge>'))
    expect(html).toContain('3')
    expect(html).toContain('bg-danger-soft')
  })
})

it('updates a keyed badge variant and dot without remounting its live label', async () => {
  const app = await renderApp({
    'layouts/app.stx': layout(''),
    'components/Badge.stx': readFileSync(path.join(UI_DIR, 'badge/Badge.stx'), 'utf-8'),
    'pages/index.stx': page('app', `
      <script client>
        const rows = state([{ id: 1, variant: 'warning' }])
        function connect() { rows.set([{ id: 1, variant: 'success' }]) }
      </script>
      <div :for="row in rows" :key="row.id">
        <Badge :variant="row.variant" live dot className="whitespace-nowrap">
          <button id="account" type="button" @click="connect()">Channel</button>
        </Badge>
      </div>`),
  }, { '/': 'pages/index.stx' })
  try {
    const browser = await boot(app, '/')
    await settle()
    const badge = browser.document.querySelector('[role="status"]')!
    const dot = badge.querySelector('[aria-hidden="true"]')!
    const button = browser.document.querySelector('#account')!
    expect(badge.classList.contains('bg-warning-soft')).toBe(true)
    expect(dot.classList.contains('bg-warning')).toBe(true)
    button.focus()
    button.click()
    await settle()
    expect(badge.classList.contains('bg-success-soft')).toBe(true)
    expect(badge.classList.contains('bg-warning-soft')).toBe(false)
    expect(dot.classList.contains('bg-success')).toBe(true)
    expect(dot.classList.contains('bg-warning')).toBe(false)
    expect(badge.classList.contains('whitespace-nowrap')).toBe(true)
    expect(badge.getAttribute('aria-live')).toBe('polite')
    expect(browser.document.querySelector('[role="status"]')).toBe(badge)
    expect(browser.document.activeElement).toBe(button)
    expect(button.textContent).toBe('Channel')
  }
  finally {
    closeBrowser()
    await app.dispose()
  }
})

describe('Tooltip is reachable from what it describes', () => {
  it('gives the panel an id and the tooltip role', async () => {
    /*
     * The REFERENCE is attached on mount, not here: it has to land on the
     * slotted control, and the component only learns what that is once the
     * markup exists (#2048). What the server owes is a panel that can be
     * referenced -- an id and the role -- which is what this pins. The
     * reference itself is asserted in the runtime tests below.
     */
    const document = parse(await render('<Tooltip content="Deletes everything">hover</Tooltip>'))

    const panel = document.querySelector('[role="tooltip"]')
    expect(panel).not.toBeNull()
    expect(panel!.getAttribute('id')).toBeTruthy()
    expect(panel!.textContent).toContain('Deletes everything')
  })

  it('gives two tooltips on one page different panel ids', async () => {
    // A shared id would point every trigger at the first tooltip.
    const document = parse(await render(`
      <Tooltip content="First">a</Tooltip>
      <Tooltip content="Second">b</Tooltip>
    `))
    const ids = [...document.querySelectorAll('[role="tooltip"]')]
      .map(el => el.getAttribute('id'))

    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  it('wraps a sentence instead of running off the viewport', async () => {
    // Initially closed web tooltips ship a compact hidden description without
    // visual panel classes; an initially visible tooltip includes max-w-xs.
    const closed = markup(await render('<Tooltip content="Deletes the project and everything in it">x</Tooltip>'))
    expect(closed).toContain('hidden')
    expect(closed).not.toContain('max-w-xs')
    expect(closed).not.toContain('whitespace-nowrap')

    const open = markup(await render('<Tooltip content="Deletes the project and everything in it" show>x</Tooltip>'))
    expect(open).toContain('max-w-xs')
    expect(open).not.toContain('whitespace-nowrap')
  })

  it('keeps inline help inside the paragraph that labels it', async () => {
    const document = parse(await render('<p id="label">Fitness <Tooltip content="A training-load estimate"><button>Explain CTL</button></Tooltip> today</p>'))
    const label = document.querySelector('#label')!
    expect(label.querySelector('button')?.textContent).toBe('Explain CTL')
    expect(label.textContent).toContain(' today')
  })

  it('keeps one line when the caller knows the text is short', async () => {
    const closed = markup(await render('<Tooltip content="Save" nowrap>x</Tooltip>'))
    expect(closed).toContain('data-nowrap="true"')
    expect(closed).not.toContain('max-w-xs')

    const open = markup(await render('<Tooltip content="Save" nowrap show>x</Tooltip>'))
    expect(open).toContain('whitespace-nowrap')
    expect(open).not.toContain('max-w-xs')
  })

  it('still shows on focus, not only on hover', async () => {
    const html = markup(await render('<Tooltip content="Help">x</Tooltip>'))
    expect(html).toContain('@focusin')
    expect(html).toContain('@focusout')
  })
})

/**
 * WCAG 2.1 SC 1.4.13, the other half of stacksjs/stx#2045.
 *
 * Content shown on hover or focus has to be dismissable without moving the
 * pointer or the focus, and has to stay visible while the pointer is over it.
 * The tooltip failed both: there was no Escape handling at all, and
 * `pointer-events-none` locked the pointer out, so moving toward the tooltip
 * to read it dismissed it -- worst for exactly the long tooltips that are
 * hardest to read quickly.
 */
it('lets the pointer into the tooltip', async () => {
  const html = markup(await render('<Tooltip content="Long explanation here">x</Tooltip>'))
  expect(html).not.toContain('pointer-events-none')
})

/**
 * The description has to land on the CONTROL (stacksjs/stx#2048).
 *
 * #2045 gave the panel an id and pointed `aria-describedby` at it -- but from
 * the wrapper `<div>` the component puts around the slot. `aria-describedby`
 * is not inherited: the description is computed for the element carrying the
 * attribute, and that element was a plain non-focusable div which assistive
 * technology never lands on. The button inside the slot got nothing.
 *
 * Which makes the component a downgrade from the `title` it replaces, exactly
 * as before, and worst for the icon-only case: a symbol-only button has no
 * other source of a name, so `<button title="Resolve">✓</button>` announces
 * "Resolve" and the component's shape announced "✓".
 *
 * The events stay on the wrapper and that is correct -- focus and pointer
 * events BUBBLE up from the slotted control, which is why that half worked all
 * along. A description does not bubble, so it has to be placed.
 */
describe('Tooltip describes the control, not the wrapper', () => {
  const FILES = {
    'layouts/app.stx': layout(''),
    'components/Tooltip.stx': readFileSync(path.join(UI_DIR, 'tooltip/Tooltip.stx'), 'utf-8').replace('../../utils/tooltip-position', path.join(UI_DIR, '../utils/tooltip-position')).replace('../../utils/element-portal', path.join(UI_DIR, '../utils/element-portal')),
    'pages/index.stx': page('app', `<Tooltip content="Resolve, alerts again only if it comes back">
  <button id="trigger">OK</button>
</Tooltip>`),
    'pages/described.stx': page('app', `<Tooltip content="Extra detail">
  <button id="trigger" aria-describedby="caller-own">OK</button>
</Tooltip>`),
    'pages/text.stx': page('app', `<Tooltip content="Plain text trigger">bare words</Tooltip>`),
  }
  const ROUTES = { '/': 'pages/index.stx', '/described': 'pages/described.stx', '/text': 'pages/text.stx' }

  it('points the slotted button at the tooltip panel', async () => {
    const app = await renderApp(FILES, ROUTES)
    try {
      const browser = await boot(app, '/')
      await settle()

      const button = browser.document.querySelector('#trigger')!
      const described = button.getAttribute('aria-describedby')
      expect(described).toBeTruthy()

      const panel = browser.document.querySelector('[id="' + described!.split(/\s+/)[0] + '"]')
      expect(panel).not.toBeNull()
      expect(panel!.getAttribute('role')).toBe('tooltip')
      expect(panel!.textContent).toContain('Resolve, alerts again only if it comes back')
    }
    finally {
      closeBrowser()
    }
  })

  it('portals its panel outside clipping ancestors', async () => {
    const app = await renderApp(FILES, ROUTES)
    try {
      const browser = await boot(app, '/')
      await settle()
      const trigger = browser.document.querySelector('#trigger')!
      const panel = browser.document.querySelector('[role="tooltip"]')!
      expect(panel.parentElement).toBe(browser.document.body)
      expect(trigger.closest('[data-teleport-id]')).toBeNull()
    }
    finally { closeBrowser() }
  })

  it('keeps its own reactive visibility when portaled', async () => {
    const app = await renderApp(FILES, ROUTES)
    try {
      const browser = await boot(app, '/')
      await settle()
      const trigger = browser.document.querySelector('#trigger')!
      const id = trigger.closest('[data-stx-scope]')!.getAttribute('data-stx-scope')!
      const scope = browser.window.stx._scopes[id]
      const panel = browser.document.querySelector('[role="tooltip"]') as HTMLElement
      expect(panel.style.getPropertyValue('display')).toBe('none')
      scope.showTooltip()
      await settle()
      expect(panel.style.getPropertyValue('display')).not.toBe('none')
      scope.hideTooltip()
      await settle()
      expect(panel.style.getPropertyValue('display')).toBe('none')
    }
    finally { closeBrowser() }
  })

  it('leaves the wrapper without a description of its own', async () => {
    // The wrapper is not what an AT lands on, so a reference there is at best
    // inert and at worst a second announcement on a div.
    const app = await renderApp(FILES, ROUTES)
    try {
      const browser = await boot(app, '/')
      await settle()

      const wrapper = browser.document.querySelector('#trigger')!.parentElement!
      expect(wrapper.hasAttribute('aria-describedby')).toBe(false)
    }
    finally {
      closeBrowser()
    }
  })

  it('keeps a description the caller already set', async () => {
    // ARIA reads the list in order, so appending adds detail rather than
    // replacing whatever the caller had reason to point at.
    const app = await renderApp(FILES, ROUTES)
    try {
      const browser = await boot(app, '/described')
      await settle()

      const ids = (browser.document.querySelector('#trigger')!
        .getAttribute('aria-describedby') ?? '').split(/\s+/)
      expect(ids[0]).toBe('caller-own')
      expect(ids).toHaveLength(2)
    }
    finally {
      closeBrowser()
    }
  })

  it('falls back to the wrapper when the trigger is bare text', async () => {
    // Nothing better to carry it: there is no control in the slot at all.
    const app = await renderApp(FILES, ROUTES)
    try {
      const browser = await boot(app, '/text')
      await settle()

      const described = browser.document.querySelector('[aria-describedby]')
      expect(described).not.toBeNull()
      expect(described!.textContent).toContain('bare words')
    }
    finally {
      closeBrowser()
    }
  })
})
