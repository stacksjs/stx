import { afterEach, expect, it } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { renderTemplate } from '../../src/render'
import { createTempDir } from '../../src/temp-dir'
import { boot, closeBrowser, layout, page, renderApp, sleep } from '../router/spa-harness'

const first = 'explicit_payload_from_first_page'
const second = 'explicit_payload_from_second_page'
const markup = '</script><script>window.injectedPayload = true</script>'

function listingPage(label: string) {
  return page('default', `<script server>
    const listing = { label: ${JSON.stringify(label + markup).replace(/</g, '\\u003c')} }
    defineClientPayload({ listing })
  </script>
  <script client>
    const pageLabel = state(listing.label)
  </script>
  <p id="page-label" :text="pageLabel()"></p>
  @include('edit')
  @include('read')`)
}

afterEach(closeBrowser)

for (const [mode, retained] of [['fragment', false], ['document', false], ['fragment', true]] as const) {
  it(`shares one explicit payload across isolated scopes on ${mode} navigation${retained ? ' with retained screens' : ''}`, async () => {
    const app = await renderApp({
      'layouts/default.stx': layout(retained ? `<nav>
        <a href="/first" data-stx-link data-stx-nav="tab">First</a>
        <a href="/second" data-stx-link data-stx-nav="tab">Second</a>
        <a href="/plain" data-stx-link data-stx-nav="tab">Plain</a>
      </nav>` : '<nav></nav>'),
      'pages/first.stx': listingPage(first),
      'pages/second.stx': listingPage(second),
      'pages/plain.stx': page('default', '<p id="plain">Plain page</p>'),
      'partials/edit.stx': `<script client>
        const originalLabel = state(listing.label)
        listing.label = 'Changed locally'
      </script><p id="edit-label" :text="originalLabel()"></p>`,
      'partials/read.stx': `<script client>
        const readLabel = state(listing.label)
      </script><p id="read-label" :text="readLabel()"></p>`,
    }, {
      '/first': 'pages/first.stx',
      '/second': 'pages/second.stx',
      '/plain': 'pages/plain.stx',
    })

    try {
      expect(app.documents.get('/first')!.split(first)).toHaveLength(2)
      expect(app.documents.get('/second')!.split(second)).toHaveLength(2)
      const browser = await boot(app, '/first', {
        serve: mode,
        globals: { STX_ROUTER_OPTIONS: { navDuration: 0, revalidate: false, prefetchVisible: false } },
      })
      const labels = () => {
        const screen = browser.document.querySelector('[data-stx-screen][data-stx-content]') || browser.document
        return ['#page-label', '#edit-label', '#read-label'].map(selector => screen.querySelector(selector)?.textContent)
      }
      async function navigate(path: string) {
        if (!retained)
          return browser.navigate(path)
        browser.document.querySelector(`nav a[href="${path}"]`)!.dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
        await sleep(100)
        expect(browser.window.location.pathname).toBe(path)
      }

      expect(labels()).toEqual(Array.from({ length: 3 }, () => first + markup))
      await navigate('/second')
      expect(labels()).toEqual(Array.from({ length: 3 }, () => second + markup))
      await navigate('/plain')
      expect(browser.document.querySelector('#plain')?.textContent).toBe('Plain page')
      expect(browser.window.__STX_CLIENT_PAYLOAD__).toEqual({})
      await navigate('/first')
      expect(labels()).toEqual(Array.from({ length: 3 }, () => first + markup))
      expect(Object.values(browser.window.__STX_CLIENT_PAYLOAD__)).toHaveLength(1)
      expect(browser.window.injectedPayload).toBeUndefined()
      expect(browser.errors).toEqual([])
    }
    finally {
      await app.dispose()
    }
  })
}

it('includes bindings from the public renderer and its outer layout in one payload', async () => {
  const root = createTempDir('stx-payload-layout-')
  const file = join(root, 'page.stx')
  const shell = join(root, 'layout.stx')
  try {
    await Bun.write(file, `<script server>
      const listing = "${first}"
      defineClientPayload({ listing })
    </script>
    <main data-stx-content></main>
    <script client>window.readPageListing = () => listing</script>`)
    await Bun.write(shell, `<script server>
      const listing = "${second}"
      defineClientPayload({ listing })
    </script>
    <!doctype html><html><head><meta charset="utf-8"></head><body>
    {!! content !!}
    <script client>window.readLayoutListing = () => listing</script>
    </body></html>`)
    const html = await renderTemplate(file, { layout: shell })
    expect(html.match(/<script\b[^>]*data-stx-client-payload/g)).toHaveLength(1)
    const browser = await boot({ documents: new Map([['/', html]]), dispose: async () => {} }, '/')
    expect(browser.window.readPageListing()).toBe(first)
    expect(browser.window.readLayoutListing()).toBe(second)
    expect(browser.errors).toEqual([])
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})
