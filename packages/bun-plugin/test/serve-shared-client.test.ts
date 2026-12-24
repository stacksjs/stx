import { expect, test } from 'bun:test'
import { WebView } from 'bun'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isolatedBrowserBackend } from '../../stx/test-utils/browser-fixture'
import { freePort } from '../../stx/test-utils/test-port'

const bindings = (signal: string, name: string) => Array.from({ length: 70 }, (_, i) =>
  `<b :data-n="${signal}() === ${i} ? 'authored-${name}-${i}' : ''" @click="${signal}.set(${i})"></b>`).join('\n')

/**
 * Two pages under one layout, each with its own registry, partial setup and
 * component, all served as files: every one of them has to be there before the
 * script that reads it, on a first load and after a fragment navigation.
 */
test('a page works from its shared client files, on load and after a navigation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-shared-client-'))
  const port = freePort()
  const origin = `http://127.0.0.1:${port}`
  let server: ReturnType<typeof Bun.spawn> | undefined
  let browser: WebView | undefined
  try {
    await Bun.write(join(root, 'stx.config.ts'), 'export default { partialsDir: "partials", componentsDir: "components", layoutsDir: "layouts", cache: false, externalizePageSetup: true }')
    await Bun.write(join(root, 'partials/nav.stx'), `<script client>
const open = state(false)
const label = derived(() => open() ? 'nav open' : 'nav closed')
</script><nav><button id="nav" @click="open.set(!open())">{{ label() }}</button>${bindings('open', 'nav')}</nav>`)
    await Bun.write(join(root, 'components/Meter.stx'), `<script server>const start = $props.start</script><script client>
const level = state({{ start }})
</script><p><output class="level">{{ level() }}</output><button class="raise" @click="level.set(level() + 1)">+</button></p>`)
    await Bun.write(join(root, 'layouts/app.stx'), `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>
@include('nav')
<main data-stx-content>@yield('content')</main></body></html>`)
    // Another layout, so the router replaces the document instead of a fragment.
    await Bun.write(join(root, 'layouts/bare.stx'), `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body><main data-stx-content>@yield('content')</main></body></html>`)
    for (const [file, next, start] of [['index', '/next', 10], ['next', '/', 20], ['other', '/', 30]] as const) {
      await Bun.write(join(root, 'views', `${file}.stx`), `@extends('${file === 'other' ? 'bare' : 'app'}')
<script server>const visitor = query.visitor ?? 'visitor-${file}'</script>
<script client>const ${file}Count = state(0)</script>
@section('content')
<h1 id="${file}" :title="'{{ visitor }} ' + ${file}Count()">${file}</h1>
<button id="add" @click="${file}Count.set(${file}Count() + 1)">{{ ${file}Count() }}</button>
<Meter :start="${start}" /><Meter :start="${start + 1}" />
${bindings(`${file}Count`, file)}
<a id="go" href="${next}" data-stx-link>Go</a><a id="other" href="/other" data-stx-link>Other</a>
@endsection`)
    }
    await Bun.write(join(root, 'driver.ts'), `import { serve } from ${JSON.stringify(resolve(import.meta.dir, '../src/serve.ts'))}
await serve({ patterns: ['views'], port: ${port}, open: false, imageWarmup: false })
`)
    server = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'ignore', stderr: 'inherit' })
    let html = ''
    for (let attempt = 0; attempt < 200 && !html; attempt++) {
      const response = await fetch(origin).catch(() => null)
      if (response?.ok) html = await response.text()
      else await Bun.sleep(25)
    }
    const urls = (page: string) => [...page.matchAll(/<script\b[^>]*\bsrc="(\/_stx\/modules\.[0-9a-f]+\.js)"/g)].map(match => match[1]!)
    const read = async (page: string) => (await Promise.all(urls(page).map(async (url) => {
      const response = await fetch(origin + url)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toContain('immutable')
      return response.text()
    }))).join('\n')

    const code = await read(html)
    for (const authored of ['authored-index-69', 'authored-nav-69', 'nav closed']) {
      expect(code).toContain(authored)
      expect(html.replace(/<b :data-n[\s\S]*?<\/b>/g, '')).not.toContain(authored)
    }
    expect(html).toContain('visitor-index')
    expect(code).not.toContain('visitor-index')

    // The fragment brings the files its page needs, before it runs anything.
    const fragment = await (await fetch(`${origin}/next`, { headers: { 'X-STX-Fragment': 'true', 'X-STX-Router': 'true' } })).text()
    const fragmentCode = await read(fragment)
    expect(fragmentCode).toContain('authored-next-69')
    expect(fragmentCode).not.toContain('visitor-next')

    browser = new WebView({ headless: true, backend: isolatedBrowserBackend() })
    await browser.navigate(origin)
    // A registry that did not load would be compiled on the spot instead.
    const state = async () => JSON.parse(String(await browser!.evaluate(`JSON.stringify({
      heading: document.querySelector('h1')?.title,
      count: document.querySelector('#add')?.textContent,
      nav: document.querySelector('#nav')?.textContent,
      levels: [...document.querySelectorAll('.level')].map(level => level.textContent),
      registered: ['index', 'next', 'nav', 'other'].filter(name => Object.keys(window.__STX_CSP__?.expressions ?? {}).some(key => key.includes('authored-' + name + '-69'))),
      kept: window.stxKept === true,
    })`)))
    const until = async (expected: Record<string, unknown>) => {
      let current: unknown
      for (let attempt = 0; attempt < 160; attempt++) {
        current = await state()
        if (Bun.deepEquals(current, expected)) break
        await Bun.sleep(25)
      }
      expect(current).toEqual(expected)
    }
    await until({ heading: 'visitor-index 0', count: '0', nav: 'nav closed', levels: ['10', '11'], registered: ['index', 'nav'], kept: false })
    await browser.evaluate('window.stxKept = true')
    await browser.click('#add')
    await browser.click('#nav')
    await browser.evaluate('document.querySelectorAll(".raise")[1].click()')
    await until({ heading: 'visitor-index 1', count: '1', nav: 'nav open', levels: ['10', '12'], registered: ['index', 'nav'], kept: true })
    await browser.click('#go')
    await until({ heading: 'visitor-next 0', count: '0', nav: 'nav open', levels: ['20', '21'], registered: ['index', 'next', 'nav'], kept: true })
    await browser.click('#add')
    await until({ heading: 'visitor-next 1', count: '1', nav: 'nav open', levels: ['20', '21'], registered: ['index', 'next', 'nav'], kept: true })
    // And back, where the files are already loaded and only the setups run again.
    await browser.click('#go')
    await until({ heading: 'visitor-index 0', count: '0', nav: 'nav open', levels: ['10', '11'], registered: ['index', 'next', 'nav'], kept: true })
    await browser.evaluate(`document.querySelector('a[href="/other"]').click()`)
    await until({ heading: 'visitor-other 0', count: '0', levels: ['30', '31'], registered: ['index', 'next', 'nav', 'other'], kept: true })
    await browser.click('#add')
    await until({ heading: 'visitor-other 1', count: '1', levels: ['30', '31'], registered: ['index', 'next', 'nav', 'other'], kept: true })
  }
  finally {
    browser?.close()
    server?.kill()
    if (server) await server.exited
    rmSync(root, { recursive: true, force: true })
  }
}, 40_000)
