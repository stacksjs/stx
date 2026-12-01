/**
 * A region deferred inside another (`data-stx-defer-nested`) loads on its own
 * after its parent, from the document that rendered both, under the owning
 * route's session check and CSP, and binds to the page's client scope
 * (stacksjs/stx#2275).
 */
import { expect, it } from 'bun:test'
import { WebView } from 'bun'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deferredFragmentHeader } from '../../stx/src/fragment-protocol'

it('loads a nested region after its parent, from the owning document and in the page\'s scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-nested-fragments-'))
  const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const port = socket.port
  socket.stop(true)
  const base = `http://127.0.0.1:${port}`
  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
  let browser: WebView | undefined
  try {
    await Bun.write(join(root, 'stx.config.ts'), `export default {
      serveDeferredFragments: true, deferScripts: true, componentsDir: 'components',
      csp: { enabled: true, precompile: true, useHashes: true, addMetaTag: true,
        directives: { 'default-src': ["'self'"], 'script-src': ["'none'"], 'style-src': ["'self'", "'unsafe-inline'"] } },
    }`)
    await Bun.write(join(root, 'components/SessionCount.stx'), `<script client>
      const sessions = state(2)
      onMount(() => { window.sessionMounts = (window.sessionMounts ?? 0) + 1 })
    </script><button id="sessions-count" @click="sessions.update(value => value + 1)" x-text="sessions"></button>`)
    await Bun.write(join(root, 'views/index.stx'), `<script server>
      const sessionLabel = __stxServeContext.sessionLabel
    </script>
    <script client>
      import { loadStaticFragment } from ${JSON.stringify(join(import.meta.dir, '../../stx/src/static-fragment-client.ts'))}
      const count = state(0)
      window.pageErrors ??= []
      window.cspViolations ??= []
      window.addEventListener('securitypolicyviolation', event => window.cspViolations.push(event.violatedDirective))
      window.addEventListener('error', event => window.pageErrors.push(event.message))
      window.load = id => loadStaticFragment(document.getElementById(id))
    </script>
    <!doctype html><html><head><title>Settings</title></head><body><main>
      <output id="page-count" x-text="count"></output>
      <section id="channels" data-stx-defer-fragment="channels">
        <p id="channel-owner">Channels for {{ sessionLabel }}</p>
        <button id="increment" @click="count.update(value => value + 1)">More</button>
        <div id="sessions" data-stx-defer-fragment="sessions" data-stx-defer-nested>
          <p id="sessions-owner">Desktop sessions for {{ sessionLabel }}</p>
          <output id="nested-count" x-text="count"></output>
          <SessionCount />
        </div>
      </section>
    </main></body></html>`)
    await Bun.write(join(root, 'driver.ts'), `
import { serve } from ${JSON.stringify(join(import.meta.dir, '../src/serve.ts'))}
import * as stx from ${JSON.stringify(join(import.meta.dir, '../../stx/src/index.ts'))}
serve({ patterns: ['views'], port: ${port}, stxModule: stx, quiet: true, imageWarmup: false, watch: false,
  onRequest(request) {
    if (new URL(request.url).pathname === '/sign-in')
      return new Response(null, { status: 302, headers: { Location: '/', 'Set-Cookie': 'session=ada; Path=/; HttpOnly; SameSite=Strict' } })
    const cookie = request.headers.get('cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith('session='))
    if (!cookie) return new Response('Sign in', { status: 401 })
    return { sessionLabel: cookie.slice('session='.length) }
  },
})
`)
    child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    let page: Response | undefined
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text())
      page = await fetch(base, { headers: { cookie: 'session=ada' } }).catch(() => undefined)
      if (page) break
      await Bun.sleep(25)
    }
    expect(page?.status).toBe(200)
    const html = await page!.text()
    expect(html).toContain('data-stx-fragment="request:channels"')
    expect(html).not.toContain('Channels for ada')
    expect(html).not.toContain('Desktop sessions for ada')
    // The nested region is answered under the route's own session check.
    expect((await fetch(base, { headers: { [deferredFragmentHeader]: 'sessions' } })).status).toBe(401)
    const fresh = await (await fetch(base, { headers: { cookie: 'session=ada', [deferredFragmentHeader]: 'sessions' } })).json() as { html: string }
    expect(fresh.html).toContain('Desktop sessions for ada')

    const backend = process.platform === 'darwin' ? { type: 'webkit' as const } : { type: 'chrome' as const, url: false as const }
    browser = new WebView({ headless: true, backend })
    await browser.navigate(`${base}/sign-in`)
    async function waitFor(expression: string): Promise<boolean> {
      for (let i = 0; i < 300; i++) {
        if (await browser!.evaluate(`Boolean(${expression})`)) return true
        await Bun.sleep(25)
      }
      return false
    }
    const state = async (): Promise<string> => String(await browser!.evaluate(`JSON.stringify({ errors: window.pageErrors, csp: window.cspViolations, channels: document.querySelector('#channels')?.outerHTML.slice(0, 400) })`))
    if (!await waitFor('window.load && document.querySelector("#page-count")?.textContent === "0"'))
      throw new Error(`The page did not hydrate: ${await state()}`)

    await browser.evaluate('window.load("channels")')
    if (!await waitFor('document.querySelector("#channel-owner")?.textContent === "Channels for ada"'))
      throw new Error(`The parent region did not load: ${await state()}`)
    // The nested region is a host of its own, naming the document that rendered it.
    expect(await browser.evaluate('document.querySelector("#sessions").getAttribute("data-stx-fragment")')).toBe('request:sessions')
    expect(await browser.evaluate('Boolean(document.querySelector("#sessions").getAttribute("data-stx-fragment-document"))')).toBe(true)
    expect(await browser.evaluate('document.querySelector("#sessions").childElementCount')).toBe(0)
    await browser.evaluate('document.querySelector("#increment").click()')
    expect(await waitFor('document.querySelector("#page-count").textContent === "1"')).toBe(true)

    await browser.evaluate('window.load("sessions")')
    if (!await waitFor('document.querySelector("#sessions-owner")?.textContent === "Desktop sessions for ada" && document.querySelector("#sessions-count")?.textContent === "2"'))
      throw new Error(`The nested region did not load: ${await state()}`)
    // Bound in the page's scope: it shows the count already raised, and follows it.
    expect(await browser.evaluate('document.querySelector("#nested-count").textContent')).toBe('1')
    await browser.evaluate('(() => { document.querySelector("#increment").click(); document.querySelector("#sessions-count").click() })()')
    expect(await waitFor('document.querySelector("#nested-count").textContent === "2" && document.querySelector("#page-count").textContent === "2" && document.querySelector("#sessions-count").textContent === "3"')).toBe(true)
    expect(await browser.evaluate('window.sessionMounts')).toBe(1)
    expect(await browser.evaluate('JSON.stringify([window.pageErrors, window.cspViolations])')).toBe('[[],[]]')
  }
  finally {
    browser?.close()
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
