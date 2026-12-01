/**
 * A served page hydrates under a script policy of hashes alone. Its runtime,
 * module registry and router are linked as files; without integrity a hash
 * cannot authorize a file, so the browser refused all three and nothing bound
 * once the policy came ahead of them in the document.
 */
import { expect, it } from 'bun:test'
import { WebView } from 'bun'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

it('authorizes the runtime, module registry and router it links under script-src \'none\'', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-hash-only-csp-'))
  const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const port = socket.port
  socket.stop(true)
  const base = `http://127.0.0.1:${port}`
  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
  let browser: WebView | undefined
  try {
    await Bun.write(join(root, 'stx.config.ts'), `export default {
      deferScripts: true, componentsDir: 'components',
      csp: { enabled: true, precompile: true, useHashes: true, addMetaTag: true,
        directives: { 'default-src': ["'self'"], 'script-src': ["'none'"], 'style-src': ["'self'", "'unsafe-inline'"] } },
    }`)
    await Bun.write(join(root, 'lib/greeting.ts'), `export function greeting() { return 'Hello from a module' }\n`)
    await Bun.write(join(root, 'views/index.stx'), `<!doctype html><html><head><title>Policy</title></head><body>
      <script client>
        import { greeting } from '../lib/greeting'
        window.violations = []
        window.addEventListener('securitypolicyviolation', event => window.violations.push(event.violatedDirective + ' ' + event.blockedURI))
        const count = state(0)
        const text = state(greeting())
      </script>
      <main>
        <p id="greeting" x-text="text"></p>
        <button id="count" @click="count.update(value => value + 1)" x-text="count"></button>
      </main>
    </body></html>`)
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
      page = await fetch(base).catch(() => undefined)
      if (page) break
      await Bun.sleep(25)
    }
    expect(page?.status).toBe(200)
    const html = await page!.text()
    // The policy comes first, and every stx file it allows carries the integrity it names.
    const policy = html.match(/<meta data-stx-csp-policy[^>]*content="([^"]+)"/)?.[1] ?? ''
    expect(html.indexOf('data-stx-csp-policy')).toBeLessThan(html.indexOf('data-stx-runtime'))
    const scripts = [...html.matchAll(/<script\b([^>]*)\bsrc="(\/_stx\/(?:runtime|router|modules)\.[0-9a-f]{16}\.js)"([^>]*)>/g)]
    const kinds = scripts.map(match => match[2]!.split('/').pop()!.split('.')[0])
    expect(kinds).toContain('runtime')
    expect(kinds).toContain('router')
    for (const match of scripts) {
      const integrity = `${match[1]}${match[3]}`.match(/\bintegrity="(sha256-[^"]+)"/)?.[1]
      expect({ src: match[2], integrity: Boolean(integrity) }).toEqual({ src: match[2], integrity: true })
      const served = await (await fetch(base + match[2])).text()
      expect(integrity).toBe(`sha256-${createHash('sha256').update(served).digest('base64')}`)
      expect(policy).toContain(`'${integrity}'`)
    }
    expect(policy.split(';').find(directive => directive.trim().startsWith('script-src '))).not.toMatch(/'self'|'unsafe-inline'|'unsafe-eval'/)

    const backend = process.platform === 'darwin' ? { type: 'webkit' as const } : { type: 'chrome' as const, url: false as const }
    browser = new WebView({ headless: true, backend })
    await browser.navigate(base)
    async function waitFor(expression: string): Promise<boolean> {
      for (let i = 0; i < 300; i++) {
        if (await browser!.evaluate(`Boolean(${expression})`)) return true
        await Bun.sleep(25)
      }
      return false
    }
    if (!await waitFor('document.querySelector("#greeting")?.textContent === "Hello from a module" && document.querySelector("#count")?.textContent === "0"'))
      throw new Error(`The page did not hydrate: ${String(await browser.evaluate('JSON.stringify({ stx: typeof window.stx, violations: window.violations })'))}`)
    await browser.evaluate('document.querySelector("#count").click()')
    expect(await waitFor('document.querySelector("#count").textContent === "1"')).toBe(true)
    expect(await browser.evaluate('JSON.stringify(window.violations)')).toBe('[]')
  }
  finally {
    browser?.close()
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
