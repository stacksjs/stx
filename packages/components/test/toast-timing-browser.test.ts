import { WebView } from 'bun'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { processDirectives } from '../../stx/src/process'
import { type BrowserPage, openBrowserPage } from './support/browser-page'

let page: BrowserPage
beforeAll(async () => {
  page = await openBrowserPage({ name: 'toast-timing', body: '<script client>const active = state(true); window.toastReady = active</script><StxToast /><button id="outside">Outside</button>', ready: 'window.toastReady && window.stx && document.getElementById("stx-toast-container")' })
}, 90_000)
afterAll(() => page?.close())

const WAIT = 'return (async () => { const wait = ms => new Promise(done => setTimeout(done, ms));'

describe('toast expiry while a reader interacts (#2222)', () => {
  it('pauses on hover and resumes when the pointer leaves', async () => {
    const result = await page.json(`${WAIT}
const id = stx.toast.info('Read this message', { duration: 180 });
const toast = document.getElementById('stx-toast-' + id);
toast.dispatchEvent(new MouseEvent('mouseenter'));
await wait(550);
const held = toast.isConnected;
toast.dispatchEvent(new MouseEvent('mouseleave'));
return { held, role: toast.getAttribute('role'), id }; })()`)
    expect(result.held).toBe(true)
    expect(result.role).toBe('status')
    expect(await page.until(`!document.getElementById('stx-toast-${result.id}')`)).toBe(true)
  })

  it('keeps keyboard focus and hover independent, including focus moves within a toast', async () => {
    const result = await page.json(`${WAIT}
const id = stx.toast.error('Keep the close button reachable', { duration: 180 });
const toast = document.getElementById('stx-toast-' + id);
const close = toast.querySelector('button');
const second = document.createElement('button'); second.textContent = 'Another action'; toast.appendChild(second);
toast.dispatchEvent(new MouseEvent('mouseenter')); close.focus();
toast.dispatchEvent(new MouseEvent('mouseleave'));
await wait(550);
const focused = toast.isConnected && document.activeElement === close;
second.focus(); await wait(550);
const internal = toast.isConnected && document.activeElement === second;
document.getElementById('outside').focus();
return { focused, internal, role: toast.getAttribute('role'), id }; })()`)
    expect(result.focused).toBe(true)
    expect(result.internal).toBe(true)
    expect(result.role).toBe('alert')
    expect(await page.until(`!document.getElementById('stx-toast-${result.id}')`)).toBe(true)
    expect(await page.errors()).toEqual([])
  })

  it('supports persistent and explicitly dismissed toasts while hovered', async () => {
    const result = await page.json(`${WAIT}
const id = stx.toast.success('Persistent', { duration: 0 });
const toast = document.getElementById('stx-toast-' + id);
toast.dispatchEvent(new MouseEvent('mouseenter')); toast.querySelector('button').focus();
await wait(350);
const held = toast.isConnected;
toast.querySelector('button').click();
return { held, id }; })()`)
    expect(result.held).toBe(true)
    expect(await page.until(`!document.getElementById('stx-toast-${result.id}')`)).toBe(true)
  })
})

describe('toast dismissLabel localization (#2261)', () => {
  it('exposes the translated dismissLabel on the real close button, dismisses on Enter, and returns focus to the opener in Chrome', async () => {
    const root = resolve(import.meta.dir, '..')
    const spanishLabel = 'Descartar "notificación"'
    const source = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Avisos</title></head><body>
      <script client>
        function openNotice() {
          toast.success('Cambios guardados', { title: 'Listo', duration: 0 })
        }
      </script>
      <button id="open-notice" type="button" @click="openNotice()">Guardar cambios</button>
      <StxToast position="bottom-center" dismissLabel='Descartar "notificación"' />
    </body></html>`
    const html = await processDirectives(source, {}, resolve(root, 'toast-dismiss-es.stx'), { root, cache: false, debug: false }, new Set())
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    })
    const view = new WebView({ headless: true, width: 800, height: 600, backend: { type: 'chrome', url: false } })
    try {
      await view.navigate(server.url.href)
      for (let i = 0; i < 100; i++) {
        if (await view.evaluate('Boolean(window.stx && document.getElementById("stx-toast-container"))')) break
        await Bun.sleep(20)
      }
      await view.click('#open-notice')
      for (let i = 0; i < 100; i++) {
        if (await view.evaluate('Boolean(document.querySelector("[data-stx-toast] button"))')) break
        await Bun.sleep(20)
      }

      const ariaLabel = await view.evaluate('document.querySelector("[data-stx-toast] button")?.getAttribute("aria-label")')
      expect(ariaLabel).toBe(spanishLabel)

      await view.cdp('Accessibility.enable')
      const axTree = await view.cdp<{ nodes: Array<{ role?: { value?: string }, name?: { value?: string } }> }>('Accessibility.getFullAXTree')
      const axButtonNames = axTree.nodes
        .filter(node => node.role?.value === 'button')
        .map(node => node.name?.value)
      expect(axButtonNames).toContain(spanishLabel)
      expect(axButtonNames).not.toContain('Dismiss notification')

      await view.evaluate('document.querySelector("[data-stx-toast] button").focus()')
      await view.press('Enter')

      for (let i = 0; i < 100; i++) {
        if (await view.evaluate('!document.querySelector("[data-stx-toast]")')) break
        await Bun.sleep(20)
      }
      expect(await view.evaluate('Boolean(document.querySelector("[data-stx-toast]"))')).toBe(false)
      expect(await view.evaluate('document.activeElement?.id')).toBe('open-notice')
    }
    finally {
      view.close()
      server.stop(true)
    }
  }, 30_000)
})
