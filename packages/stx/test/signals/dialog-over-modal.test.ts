import { WebView } from 'bun'
import { expect, it } from 'bun:test'
import { generateSignalsRuntimeDev } from '../../src/signals'
import { isolatedBrowserBackend } from '../../test-utils/browser-fixture'

// Everything outside a showModal() window is inert, whatever its z-index, and
// only a real browser enforces that.
it('answers a confirm opened from inside a native modal window', async () => {
  const view = new WebView({ headless: true, backend: isolatedBrowserBackend() })
  const page = `<!doctype html><html><body><main><button id="opener">Settings</button></main>
    <dialog id="settings"><button id="delete">Delete</button></dialog>
    <script>${generateSignalsRuntimeDev().replaceAll('</script', '<\\/script')}</script></body></html>`
  const server = Bun.serve({ port: 0, fetch: () => new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } }) })
  try {
    await view.navigate(`http://localhost:${server.port}/`)
    /** Opens a confirm from the window and presses whatever is really under the named button. */
    const answer = (label: string) => view.evaluate(`(async () => {
      const settings = document.querySelector('#settings')
      if (!settings.open) settings.showModal()
      document.querySelector('#delete').focus()
      const answer = window.stxConfirm('Delete it?', { confirmText: 'Yes', cancelText: 'No' })
      const button = [...document.querySelectorAll('[role=alertdialog] button')].find(row => row.textContent === ${JSON.stringify(label)})
      const box = button.getBoundingClientRect()
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      const reachable = hit === button
      button.click()
      return JSON.stringify([reachable, await answer, settings.open, document.querySelectorAll('[role=alertdialog]').length, document.activeElement.id])
    })()`)
    expect(JSON.parse(String(await answer('Yes')))).toEqual([true, true, true, 0, 'delete'])
    expect(JSON.parse(String(await answer('No')))).toEqual([true, false, true, 0, 'delete'])
  }
  finally {
    view.close()
    server.stop(true)
  }
}, 20_000)
