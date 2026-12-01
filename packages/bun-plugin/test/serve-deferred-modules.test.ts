/**
 * A module only a deferred region imports is not in the page's eager module
 * registry, loads with the region under CSP, and keeps its one
 * instance when the next page imports it eagerly (stacksjs/stx#2296).
 */
import { expect, it } from 'bun:test'
import { WebView } from 'bun'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const observed = (name: string): string => `(globalThis.moduleOrder ??= []).push(${JSON.stringify(name)})
export const instance = { name: ${JSON.stringify(name)} }
export function label() { return ${JSON.stringify(`${name} label`)} }
`

it('loads a region\'s own modules with the region, and the next page reuses them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-deferred-modules-'))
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
        directives: { 'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"] } },
    }`)
    await Bun.write(join(root, 'lib/page.ts'), observed('page'))
    await Bun.write(join(root, 'lib/locale.ts'), observed('locale'))
    await Bun.write(join(root, 'components/Scheduling.stx'), `<script client>
      import { label } from '../lib/locale'
      const text = state(label())
    </script><p id="scheduled" x-text="text"></p>`)
    const watch = `window.pageErrors ??= []
      window.cspViolations ??= []
      if (!window.watching) {
        window.watching = true
        window.addEventListener('securitypolicyviolation', event => window.cspViolations.push(event.violatedDirective))
        window.addEventListener('error', event => window.pageErrors.push(event.message))
      }`
    await Bun.write(join(root, 'views/index.stx'), `<script client>
      import { loadStaticFragment } from ${JSON.stringify(join(import.meta.dir, '../../stx/src/static-fragment-client.ts'))}
      import { label } from '../lib/page'
      ${watch}
      const heading = state(label())
      window.loadScheduling = () => loadStaticFragment(document.querySelector('#scheduling'))
    </script>
    <!doctype html><html><head><title>Composer</title></head><body><main>
      <h1 id="heading" x-text="heading"></h1>
      <StxLink to="/two" id="next">Next</StxLink>
      <section id="scheduling" data-stx-defer-fragment="scheduling"><Scheduling /></section>
    </main></body></html>`)
    await Bun.write(join(root, 'views/two.stx'), `<script client>
      import { label, instance } from '../lib/locale'
      ${watch}
      const text = state(label())
      window.eagerLocale = instance
    </script>
    <!doctype html><html><head><title>Two</title></head><body><main>
      <p id="eager" x-text="text"></p>
    </main></body></html>`)
    await Bun.write(join(root, 'driver.ts'), `
import { serve } from ${JSON.stringify(join(import.meta.dir, '../src/serve.ts'))}
import * as stx from ${JSON.stringify(join(import.meta.dir, '../../stx/src/index.ts'))}
serve({ patterns: ['views'], port: ${port}, stxModule: stx, quiet: true, imageWarmup: false, watch: false })
`)
    child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    let page: Response | undefined
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text())
      page = await fetch(`${base}/`).catch(() => undefined)
      if (page) break
      await Bun.sleep(25)
    }
    expect(page?.status).toBe(200)
    const html = await page!.text()
    expect(html).toContain('data-stx-fragment="request:scheduling"')
    // The page's registry registers its own module and not the region's.
    const registries = [...html.matchAll(/<script\b[^>]*\bdata-stx-modules\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1]!)
    expect(registries.length).toBeGreaterThan(0)
    const eager = (await Promise.all(registries.map(async src => (await fetch(base + src)).text()))).join('\n')
    expect(eager).toContain('lib/page')
    expect(eager).not.toContain('lib/locale')

    const backend = process.platform === 'darwin' ? { type: 'webkit' as const } : { type: 'chrome' as const, url: false as const }
    browser = new WebView({ headless: true, backend })
    await browser.navigate(`${base}/`)
    async function waitFor(expression: string): Promise<boolean> {
      for (let i = 0; i < 300; i++) {
        if (await browser!.evaluate(`Boolean(${expression})`)) return true
        await Bun.sleep(25)
      }
      return false
    }
    const state = async (): Promise<string> => String(await browser!.evaluate(`JSON.stringify({ order: window.moduleOrder, errors: window.pageErrors, csp: window.cspViolations, path: location.pathname, scheduled: document.querySelector('#scheduled')?.textContent, eager: document.querySelector('#eager')?.textContent, stx: typeof window.stx, heading: document.querySelector('#heading')?.outerHTML })`))
    if (!await waitFor('window.loadScheduling && document.querySelector("#heading")?.textContent === "page label"'))
      throw new Error(`The page did not hydrate: ${await state()}`)
    expect(await browser.evaluate('JSON.stringify(window.moduleOrder)')).toBe('["page"]')

    await browser.evaluate('window.loadScheduling()')
    if (!await waitFor('document.querySelector("#scheduled")?.textContent === "locale label"'))
      throw new Error(`The region did not hydrate: ${await state()}`)
    expect(await browser.evaluate('JSON.stringify(window.moduleOrder)')).toBe('["page","locale"]')
    await browser.evaluate('window.firstLocale = Object.entries(globalThis.__stxModules).find(([id]) => id.includes("lib/locale"))[1].instance')

    await browser.evaluate('document.querySelector("#next").click()')
    if (!await waitFor('location.pathname === "/two" && document.querySelector("#eager")?.textContent === "locale label"'))
      throw new Error(`The next page did not hydrate: ${await state()}`)
    // The page that imports it eagerly reads the instance the region registered.
    expect(await browser.evaluate('window.eagerLocale === window.firstLocale')).toBe(true)
    expect(await browser.evaluate('JSON.stringify([window.pageErrors, window.cspViolations])')).toBe('[[],[]]')
  }
  finally {
    browser?.close()
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
