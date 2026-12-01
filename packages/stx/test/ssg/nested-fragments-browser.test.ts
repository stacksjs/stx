/**
 * A static build writes a fragment nested in another (`data-stx-defer-nested`)
 * on its own: the parent's file holds an empty host for it, its scripts are
 * externalized and authorized by the hash-only CSP like the parent's, and it
 * hydrates in the page's scope when loaded (stacksjs/stx#2275).
 */
import { expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openBrowserPage } from '../../../components/test/support/browser-page'

it('loads a nested static fragment after its parent under hash-only CSP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-nested-static-'))
  const src = resolve(import.meta.dir, '../../src')
  try {
    for (const directory of ['pages', 'components', 'layouts', 'partials']) mkdirSync(join(root, directory))
    writeFileSync(join(root, 'stx.config.ts'), `export default {
      deferScripts: true,
      csp: { enabled: true, precompile: true, useHashes: true, addMetaTag: true,
        directives: { 'default-src': ["'self'"], 'script-src': ["'none'"], 'style-src': ["'self'", "'report-sample'"] } }
    }`)
    const counter = (name: string, initial: number) => `<script client>
      const value = state(${initial})
      onMount(() => window.mounts.push(${JSON.stringify(name)}))
    </script><button id="${name}" @click="value.update(v => v + 1)" :text="value"></button>`
    writeFileSync(join(root, 'components/ChannelCount.stx'), counter('channel-count', 3))
    writeFileSync(join(root, 'components/SessionCount.stx'), counter('session-count', 7))
    writeFileSync(join(root, 'pages/index.stx'), `<!doctype html><html><head><title>Settings</title></head><body>
      <script client>
        import { loadStaticFragment } from ${JSON.stringify(join(src, 'static-fragment-client.ts'))}
        const count = state(0)
        window.mounts ??= []
        if (!window.pageErrors) {
          window.pageErrors = []
          window.violations = []
          window.addEventListener('securitypolicyviolation', event => window.violations.push(event.violatedDirective))
          window.addEventListener('error', event => window.pageErrors.push(event.message))
          window.addEventListener('unhandledrejection', event => window.pageErrors.push(String(event.reason)))
        }
        async function load(id) { await loadStaticFragment(document.getElementById(id)) }
      </script>
      <main>
        <output id="page-count" :text="count"></output>
        <button id="increment" @click="count.update(v => v + 1)">More</button>
        <button id="open-channels" @click="load('channels')">Channels</button>
        <section id="channels" data-stx-defer-fragment>
          <p id="channels-ready">Channels</p>
          <script data-stx-scoped data-stx-run="always">window.sharedRuns = (window.sharedRuns || 0) + 1</script>
          <ChannelCount />
          <button id="open-sessions" @click="load('sessions')">Sessions</button>
          <div id="sessions" data-stx-defer-fragment data-stx-defer-nested>
            <output id="nested-count" :text="count"></output>
            <script data-stx-scoped data-stx-run="always">window.sharedRuns = (window.sharedRuns || 0) + 1</script>
            <SessionCount />
          </div>
        </section>
      </main>
    </body></html>`)
    writeFileSync(join(root, 'build.ts'), `import { generateStaticSite } from ${JSON.stringify(join(src, 'ssg.ts'))}
      const ssg = await generateStaticSite({ pagesDir: 'pages', componentsDir: 'components', outputDir: 'dist', cache: false, sitemap: false, robots: false })
      if (ssg.failedCount) process.exit(1)
    `)
    const build = Bun.spawnSync([process.execPath, 'run', 'build.ts'], { cwd: root })
    expect({ exit: build.exitCode, err: build.stderr.toString() }).toEqual({ exit: 0, err: '' })
    const dir = join(root, 'dist')
    const html = readFileSync(join(dir, 'index.html'), 'utf8')
    const manifest = JSON.parse(readFileSync(join(dir, '_stx/csp-manifest.json'), 'utf8'))
    const outerPath = html.match(/data-stx-fragment="([^"]+)"/)?.[1]
    expect(outerPath).toBeDefined()
    expect(html).not.toContain('channels-ready')
    const outer = JSON.parse(readFileSync(join(dir, outerPath!), 'utf8')).html as string
    expect(outer).toContain('channels-ready')
    expect(outer).not.toContain('nested-count')
    const innerPath = outer.match(/id="sessions"[^>]*data-stx-fragment="([^"]+)"/)?.[1]
    expect(innerPath).toBeDefined()
    expect(existsSync(join(dir, innerPath!))).toBe(true)
    const inner = JSON.parse(readFileSync(join(dir, innerPath!), 'utf8')).html as string
    expect(inner).toContain('nested-count')
    // The script both carry is one file, the nested fragment's included: the
    // parent holds the nested fragment's address after that rewrite.
    const shared = (fragment: string): string[] => [...fragment.matchAll(/<script\b[^>]*\bsrc="(\/_stx-fragments\/modules\.[0-9a-f]+\.js)"[^>]*\bintegrity=/g)].map(match => match[1]!)
      .filter(script => readFileSync(join(dir, script), 'utf8').includes('window.sharedRuns'))
    expect(shared(outer)).toHaveLength(1)
    expect(shared(inner)).toEqual(shared(outer))
    expect(inner).not.toContain('window.sharedRuns = ')

    const page = await openBrowserPage({
      name: 'nested-static-fragments',
      body: '',
      transformHtml: () => html,
      headers: () => ({ 'Content-Security-Policy': manifest.header }),
      ready: 'window.stx && document.querySelector("#page-count")?.textContent === "0"',
      route(request) {
        const url = new URL(request.url).pathname
        if (url === '/') return undefined
        const file = join(dir, url)
        if (!existsSync(file)) return new Response(null, { status: 404 })
        return new Response(Bun.file(file), { headers: { 'Content-Security-Policy': manifest.header } })
      },
    })
    const state = async (): Promise<string> => JSON.stringify(await page.json('return { mounts: window.mounts, errors: window.pageErrors, violations: window.violations, channels: document.querySelector("#channels")?.outerHTML.slice(0, 500) }'))
    try {
      await page.run('document.querySelector("#increment").click()')
      await page.run('document.querySelector("#open-channels").click()')
      if (!await page.until('document.querySelector("#channel-count")?.textContent === "3"'))
        throw new Error(`The parent fragment did not load: ${await state()}`)
      expect(await page.json('return document.querySelector("#sessions").childElementCount')).toBe(0)
      expect(await page.json('return window.mounts')).toEqual(['channel-count'])

      await page.run('document.querySelector("#open-sessions").click()')
      if (!await page.until('document.querySelector("#session-count")?.textContent === "7"'))
        throw new Error(`The nested fragment did not load: ${await state()}`)
      expect(await page.json('return document.querySelector("#nested-count").textContent')).toBe('1')
      await page.run('document.querySelector("#increment").click()')
      await page.run('document.querySelector("#session-count").click()')
      expect(await page.until('document.querySelector("#nested-count").textContent === "2" && document.querySelector("#session-count").textContent === "8"')).toBe(true)
      expect(await page.json('return window.mounts')).toEqual(['channel-count', 'session-count'])
      expect(await page.json('return window.sharedRuns')).toBe(2)
      expect(await page.json('return [window.pageErrors, window.violations.filter(directive => directive.startsWith("script-src"))]')).toEqual([[], []])
    }
    finally {
      page.close()
    }
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 90_000)
