import { expect, it } from 'bun:test'
import { openBrowserPage } from '../../../components/test/support/browser-page'
import { hashedCspHeader } from '../../src/csp-hashes'

const source = `<script client>
const expanded = state(false)
const controls = state('details')
const pressed = state('mixed')
const rows = state([{ id: 1, selected: false }, { id: 2, selected: true }])
let evalBlocked = false
try { new Function('return true')() } catch { evalBlocked = true }
window.probe = { expanded, controls, pressed, rows, evalBlocked }
</script>
<section data-static><Button aria-expanded="false" aria-controls="details" aria-pressed="true">Static</Button></section>
<section data-disclosure><Tooltip content="Show details"><Button :aria-expanded="expanded()" :ariaControls="controls()">Show details</Button></Tooltip></section>
<section id="details"></section>
<section data-toggle><Button appearance="mac" :ariaPressed="pressed()">Toggle</Button></section>
<section data-rows><Button :for="row in rows()" :key="row.id" :aria-pressed="row.selected">Select</Button></section>
<section data-plain><Button>Plain</Button></section>`

it('keeps disclosure and toggle state on the focusable Button under a strict CSP', async () => {
  const csp = {
    enabled: true,
    precompile: true,
    directives: {
      'script-src': ["'self'"],
      'style-src': ["'self'", "'unsafe-inline'"],
    },
  }
  let rendered = ''
  const page = await openBrowserPage({
    name: 'button-aria-state',
    body: source,
    renderOptions: { csp, minifyClient: true },
    headers: html => ({ 'Content-Security-Policy': hashedCspHeader(html, csp) }),
    transformHtml: html => (rendered = html),
    ready: 'window.probe && document.querySelectorAll("[data-rows] button").length === 2',
  })
  try {
    expect(rendered).toMatch(/<button\b[^>]*\saria-expanded="false"/)
    expect(rendered).toMatch(/<button\b[^>]*\saria-controls="details"/)
    expect(rendered).toMatch(/<button\b[^>]*\saria-pressed="true"/)
    expect(await page.json('return probe.evalBlocked')).toBe(true)

    const button = (selector: string) => `document.querySelector('[data-${selector}] button')`
    const attribute = (selector: string, name: string) => `${button(selector)}.getAttribute('aria-${name}')`
    const disclosure = button('disclosure')
    const rowButtons = 'Array.from(document.querySelectorAll("[data-rows] button"))'
    const rowState = `${rowButtons}.map(button => button.getAttribute('aria-pressed'))`
    expect(await page.json(`return [${attribute('disclosure', 'expanded')}, ${attribute('disclosure', 'controls')}, ${attribute('toggle', 'pressed')}]`)).toEqual(['false', 'details', 'mixed'])
    expect(await page.json(`return ${rowState}`)).toEqual(['false', 'true'])
    expect(await page.json(`return ['aria-expanded', 'aria-controls', 'aria-pressed'].some(name => ${button('plain')}.hasAttribute(name))`)).toBe(false)

    await page.run(`
      window.retained = ${rowButtons}[1]
      ${disclosure}.focus()
      probe.expanded.set(true)
      probe.pressed.set(false)
      probe.rows.set([{ id: 2, selected: false }])
    `)
    expect(await page.until(`${attribute('disclosure', 'expanded')} === 'true' && ${rowButtons}.length === 1`)).toBe(true)
    expect(await page.json(`return document.activeElement === ${disclosure} && ${rowButtons}[0] === window.retained`)).toBe(true)
    expect(await page.json(`return [${attribute('disclosure', 'controls')}, ${attribute('toggle', 'pressed')}, ...${rowState}]`)).toEqual(['details', 'false', 'false'])

    await page.run('probe.expanded.set(null); probe.controls.set(null); probe.pressed.set(null)')
    expect(await page.until(`${attribute('disclosure', 'expanded')} === null && ${attribute('disclosure', 'controls')} === null && ${attribute('toggle', 'pressed')} === null`)).toBe(true)
    expect(await page.errors()).toEqual([])
  }
  finally {
    page.close()
  }
}, 30_000)
