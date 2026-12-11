import { expect, test } from 'bun:test'
import { WebView } from 'bun'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { freePort } from '../../stx/test-utils/test-port'

test('served pages publish their explicit client payload once with CSP enabled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-served-payload-'))
  const port = freePort()
  const origin = `http://127.0.0.1:${port}`
  let server: ReturnType<typeof Bun.spawn> | undefined
  let browser: WebView | undefined
  try {
    await Bun.write(join(root, 'stx.config.ts'), 'export default { partialsDir: "partials", cache: true, csp: { enabled: true, precompile: true } }')
    await Bun.write(join(root, 'partials/header.stx'), '<script client>const label = state("Header")</script><header :text="label()"></header>')
    await Bun.write(join(root, 'partials/footer.stx'), '<script client>const label = state("Footer")</script><footer :text="label()"></footer>')
    for (const [file, label, next] of [['index', 'first_listing_marker', '/next'], ['next', 'second_listing_marker', '/']] as const) {
      await Bun.write(join(root, 'views', file + '.stx'), `<script server>
const listing = { title: '${label}', description: 'description '.repeat(18000) }
defineClientPayload({ listing })
</script>
<!doctype html><html><head><meta charset="utf-8"></head><body>
@include('header')
<main data-stx-content><p id="listing-title" :text="title()"></p><a id="next" href="${next}" data-stx-link>Next</a></main>
@include('footer')
<script client>
const title = state(listing.title)
</script>
</body></html>`)
    }
    await Bun.write(join(root, 'driver.ts'), `import { serve } from ${JSON.stringify(resolve(import.meta.dir, '../src/serve.ts'))}
await serve({ patterns: ['views'], port: ${port}, open: false, imageWarmup: false, renderCache: true })
`)
    server = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'ignore', stderr: 'inherit' })
    let document = ''
    for (let attempt = 0; attempt < 200; attempt++) {
      const response = await fetch(origin).catch(() => null)
      if (response?.ok) {
        document = await response.text()
        break
      }
      await Bun.sleep(25)
    }

    expect(document).toContain('data-stx-csp')
    expect(document.split('first_listing_marker')).toHaveLength(2)
    expect((await (await fetch(origin)).text()).split('first_listing_marker')).toHaveLength(2)

    browser = new WebView({ headless: true, backend: { type: 'chrome', url: false } })
    await browser.navigate(origin)
    const until = async (title: string) => {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (await browser!.evaluate(`document.querySelector('#listing-title')?.textContent === ${JSON.stringify(title)}`))
          return true
        await Bun.sleep(25)
      }
      return false
    }
    expect(await until('first_listing_marker')).toBe(true)
    await browser.evaluate('window.stxPayloadTest = true')
    await browser.click('#next')
    expect(await until('second_listing_marker')).toBe(true)
    expect(await browser.evaluate('window.stxPayloadTest')).toBe(true)
  }
  finally {
    browser?.close()
    server?.kill()
    if (server) await server.exited
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
