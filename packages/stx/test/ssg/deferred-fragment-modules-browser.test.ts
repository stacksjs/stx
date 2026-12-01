/**
 * A static build keeps a module only a deferred fragment imports out of the
 * page, loads it with the fragment under hash-only CSP, and the next page that
 * imports it eagerly reads the same instance (stacksjs/stx#2296).
 */
import { expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openBrowserPage } from '../../../components/test/support/browser-page'

const observed = (name: string): string => `(globalThis.moduleOrder ??= []).push(${JSON.stringify(name)})
export const instance = { name: ${JSON.stringify(name)} }
export function label() { return ${JSON.stringify(`${name} label`)} }
`

it('loads a deferred fragment\'s own modules with it, under hash-only CSP and across SPA routes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-deferred-modules-'))
  const src = resolve(import.meta.dir, '../../src')
  try {
    for (const directory of ['pages', 'components', 'layouts', 'partials', 'lib']) mkdirSync(join(root, directory))
    writeFileSync(join(root, 'stx.config.ts'), `export default {
      deferScripts: true,
      csp: { enabled: true, precompile: true, useHashes: true, addMetaTag: true,
        directives: { 'default-src': ["'self'"], 'script-src': ["'none'"], 'style-src': ["'self'", "'report-sample'"] } }
    }`)
    writeFileSync(join(root, 'lib/page.ts'), observed('page'))
    writeFileSync(join(root, 'lib/locale.ts'), observed('locale'))
    writeFileSync(join(root, 'components/Scheduling.stx'), `<script client>
      import { label } from '../lib/locale'
      const text = state(label())
    </script><p id="scheduled" :text="text"></p>`)
    const watch = `if (!window.pageErrors) {
          window.pageErrors = []
          window.violations = []
          window.addEventListener('securitypolicyviolation', event => window.violations.push(event.violatedDirective))
          window.addEventListener('error', event => window.pageErrors.push(event.message))
          window.addEventListener('unhandledrejection', event => window.pageErrors.push(String(event.reason)))
        }`
    writeFileSync(join(root, 'pages/index.stx'), `<!doctype html><html><head><title>Composer</title></head><body>
      <script client>
        import { loadStaticFragment } from ${JSON.stringify(join(src, 'static-fragment-client.ts'))}
        import { label } from '../lib/page'
        ${watch}
        const heading = state(label())
        async function showScheduling() { await loadStaticFragment(document.getElementById('scheduling')) }
      </script>
      <main data-stx-content>
        <h1 id="heading" :text="heading"></h1>
        <button id="show" @click="showScheduling()">Schedule</button>
        <a id="next" href="/two" data-stx-link>Next</a>
        <section id="scheduling" data-stx-defer-fragment><Scheduling /></section>
      </main>
    </body></html>`)
    writeFileSync(join(root, 'pages/two.stx'), `<!doctype html><html><head><title>Two</title></head><body>
      <script client>
        import { label, instance } from '../lib/locale'
        ${watch}
        const text = state(label())
        window.eagerLocale = instance
      </script>
      <main data-stx-content><p id="eager" :text="text"></p></main>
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
    const fragment = html.match(/data-stx-fragment="([^"]+)"/)?.[1]
    expect(fragment).toBeDefined()
    // The document and what it links register the page's module, not the fragment's.
    const linked = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1]!).filter(url => existsSync(join(dir, url)))
    const eager = html + linked.map(url => readFileSync(join(dir, url), 'utf8')).join('\n')
    expect(eager).toContain('lib/page')
    expect(eager).not.toContain('lib/locale')
    const deferred = JSON.parse(readFileSync(join(dir, fragment!), 'utf8')).html as string
    const fragmentScripts = deferred + [...deferred.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1]!)
      .filter(url => existsSync(join(dir, url))).map(url => readFileSync(join(dir, url), 'utf8')).join('\n')
    expect(fragmentScripts).toContain('lib/locale')

    const page = await openBrowserPage({
      name: 'deferred-fragment-modules',
      body: '',
      transformHtml: () => html,
      headers: () => ({ 'Content-Security-Policy': manifest.header }),
      ready: 'window.stx && document.querySelector("#heading")?.textContent === "page label"',
      route(request) {
        const url = new URL(request.url).pathname
        if (url === '/') return undefined
        const file = join(dir, url === '/two' ? 'two.html' : url)
        if (!existsSync(file)) return new Response(null, { status: 404 })
        return new Response(Bun.file(file), { headers: { 'Content-Security-Policy': manifest.header } })
      },
    })
    const state = async (): Promise<string> => JSON.stringify(await page.json('return { order: window.moduleOrder, errors: window.pageErrors, violations: window.violations, path: location.pathname, scheduled: document.querySelector("#scheduled")?.textContent, eager: document.querySelector("#eager")?.textContent }'))
    try {
      expect(await page.json('return window.moduleOrder')).toEqual(['page'])
      await page.run('document.querySelector("#show").click()')
      if (!await page.until('document.querySelector("#scheduled")?.textContent === "locale label"'))
        throw new Error(`The fragment did not hydrate: ${await state()}`)
      expect(await page.json('return window.moduleOrder')).toEqual(['page', 'locale'])
      await page.run('window.firstLocale = Object.entries(globalThis.__stxModules).find(([id]) => id.includes("lib/locale"))[1].instance')

      await page.run('document.querySelector("#next").click()')
      if (!await page.until('location.pathname === "/two" && document.querySelector("#eager")?.textContent === "locale label"'))
        throw new Error(`The next page did not hydrate: ${await state()}`)
      expect(await page.json('return window.eagerLocale === window.firstLocale')).toBe(true)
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
