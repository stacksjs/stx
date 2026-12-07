import { WebView } from 'bun'
import { expect, it } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { generateStaticSite } from '../../src/ssg'
import { createTempDir } from '../../src/temp-dir'
import { createBrowserFixture } from '../../test-utils/browser-fixture'

for (const minify of [false, true]) {
  it(`delivers toRaw through a page and its local module (minify=${minify}, #2313)`, async () => {
    const root = createTempDir('stx-to-raw-browser-')
    const previous = process.cwd()
    let fixture: ReturnType<typeof createBrowserFixture> | undefined
    try {
      for (const dir of ['pages', 'partials', 'components', 'layouts'])
        mkdirSync(join(root, dir), { recursive: true })
      await Bun.write(join(root, 'stx.config.ts'), 'export default {}')
      await Bun.write(join(root, 'snapshot.ts'), `
import { reactive, toRaw } from '@stacksjs/stx'
export function snapshot() {
  const raw = { count: 3, nested: { label: 'ready' } }
  const proxy = reactive(raw)
  return { same: toRaw(proxy) === raw, nested: toRaw(proxy.nested) === raw.nested, clone: structuredClone(toRaw(proxy)) }
}`)
      await Bun.write(join(root, 'pages/index.stx'), `<!doctype html><html><head><title>toRaw</title></head><body>
<script client>
import { snapshot } from '../snapshot'
import { toRaw as unwrap } from 'stx'
const result = state(JSON.stringify({ ...snapshot(), direct: unwrap(7), ambient: toRaw(null), sameApi: unwrap === window.stx.toRaw }))
</script><output :text="result()"></output></body></html>`)
      const out = join(root, 'dist')
      process.chdir(root)
      const result = await generateStaticSite({ pagesDir: join(root, 'pages'), outputDir: out, sitemap: false, cache: false, minify })
      process.chdir(previous)
      expect(result.failedCount).toBe(0)
      expect(result.successCount).toBe(1)
      fixture = createBrowserFixture({
        createServer: () => Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
          const pathname = new URL(request.url).pathname
          const file = Bun.file(join(out, pathname === '/' ? 'index.html' : pathname))
          return await file.exists() ? new Response(file) : new Response('Not found', { status: 404 })
        } }),
        createView: () => new WebView({ headless: true, backend: { type: 'chrome', url: false } }),
      })
      await fixture.view.navigate(fixture.url)
      const text = await fixture.waitFor<string>('document.querySelector("output")?.textContent', value => !!value)
      expect(JSON.parse(text)).toEqual({ same: true, nested: true, clone: { count: 3, nested: { label: 'ready' } }, direct: 7, ambient: null, sameApi: true })
    }
    finally { process.chdir(previous); fixture?.close(); rmSync(root, { recursive: true, force: true }) }
  }, 30_000)
}
