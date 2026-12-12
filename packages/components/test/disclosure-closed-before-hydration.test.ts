/**
 * A closed disclosure is closed in the server's HTML, before any script runs.
 *
 * `<Dropdown>`, `<Listbox>`, `<Popover>` and `<Combobox>` start closed, and
 * each hides its panel with its own CSS. The rule keyed on
 * `[data-state="closed"]`, but `data-state` is a client binding
 * (`:data-state="dataState()"`): the server sends the root without it. Until
 * hydration bound it, nothing matched, and the panel painted open. An account
 * menu in a top bar showed its items over the page's heading on the first
 * frame, then vanished once the scripts ran.
 *
 * Read straight off the rendered document, with no script run, because that is
 * what the first frame paints: whatever hides the panel there has to come from
 * the markup and the component's stylesheet alone.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { layout, page, renderApp } from '../../stx/test/router/spa-harness'

const UI = path.join(import.meta.dir, '..', 'src', 'ui')

const read = (rel: string) => readFileSync(path.join(UI, rel), 'utf-8')
  .replace('../../utils/tooltip-position', path.join(UI, '../utils/tooltip-position'))

const WIDGETS = [
  {
    name: 'Dropdown',
    panelAttr: 'data-stx-dropdown-items',
    files: {
      'components/Dropdown.stx': read('dropdown/Dropdown.stx'),
      'components/DropdownButton.stx': read('dropdown/DropdownButton.stx'),
      'components/DropdownItems.stx': read('dropdown/DropdownItems.stx'),
    },
    markup: '<Dropdown><DropdownButton>Open</DropdownButton><DropdownItems><span>one</span></DropdownItems></Dropdown>',
  },
  {
    name: 'Listbox',
    panelAttr: 'data-stx-listbox-options',
    files: {
      'components/Listbox.stx': read('listbox/Listbox.stx'),
      'components/ListboxButton.stx': read('listbox/ListboxButton.stx'),
      'components/ListboxOptions.stx': read('listbox/ListboxOptions.stx'),
    },
    markup: '<Listbox><ListboxButton>Pick</ListboxButton><ListboxOptions><span>one</span></ListboxOptions></Listbox>',
  },
  {
    name: 'Popover',
    panelAttr: 'data-stx-popover-panel',
    files: {
      'components/Popover.stx': read('popover/Popover.stx'),
      'components/PopoverButton.stx': read('popover/PopoverButton.stx'),
      'components/PopoverPanel.stx': read('popover/PopoverPanel.stx'),
    },
    markup: '<Popover><PopoverButton>More</PopoverButton><PopoverPanel><span>body</span></PopoverPanel></Popover>',
  },
  {
    name: 'Combobox',
    panelAttr: 'data-stx-combobox-options',
    files: {
      'components/Combobox.stx': read('combobox/Combobox.stx'),
      'components/ComboboxInput.stx': read('combobox/ComboboxInput.stx'),
      'components/ComboboxButton.stx': read('combobox/ComboboxButton.stx'),
      'components/ComboboxOptions.stx': read('combobox/ComboboxOptions.stx'),
    },
    markup: '<Combobox><ComboboxInput /><ComboboxButton /><ComboboxOptions><li>one</li></ComboboxOptions></Combobox>',
  },
] as const

/** Selectors of every rule in the document's own `<style>` blocks that sets `display: none`. */
function hidingSelectors(html: string): string[] {
  const selectors: string[] = []
  for (const block of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    const css = block[1]!.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/(?:^|;)\s*display\s*:\s*none\b/.test(rule[2]!))
        selectors.push(...rule[1]!.split(',').map(s => s.trim()).filter(Boolean))
    }
  }
  return selectors
}

describe('a closed disclosure is closed before hydration', () => {
  for (const widget of WIDGETS) {
    it(`${widget.name} hides its panel in the server's HTML`, async () => {
      const app = await renderApp({
        'layouts/app.stx': layout(''),
        ...widget.files,
        'pages/index.stx': page('app', `<div id="host">${widget.markup}</div>`),
      }, { '/': 'pages/index.stx' })
      try {
        const html = app.documents.get('/')!
        // innerHTML runs no script: this is the DOM as parsed, before the runtime.
        const window = new Window({ url: 'http://localhost/' })
        window.document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>/i, '').replace(/<\/html>\s*$/i, '')
        const panel = window.document.querySelector(`[${widget.panelAttr}]`)
        expect(panel).not.toBeNull()

        const hiding = hidingSelectors(html).filter(selector => panel!.matches(selector))
        expect(hiding.length).toBeGreaterThan(0)
        await window.happyDOM?.close?.()
      }
      finally {
        await app.dispose()
      }
    })
  }
})
