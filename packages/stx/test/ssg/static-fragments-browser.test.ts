import { expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openBrowserPage } from '../../../components/test/support/browser-page'
import { deferScripts } from '../../src/build-defer-scripts'

it.each(['static', 'served'] as const)('defers markup, styles, and reactive setup under hash CSP (%s setup)', async (mode) => {
  const root = mkdtempSync(join(tmpdir(), 'stx-static-fragments-'))
  const src = resolve(import.meta.dir, '../../src')
  try {
    mkdirSync(join(root, 'pages'))
    mkdirSync(join(root, 'components'))
    mkdirSync(join(root, 'partials'))
    mkdirSync(join(root, 'layouts'))
    writeFileSync(join(root, 'stx.config.ts'), `export default {
      csp: { enabled: true, precompile: true, useHashes: true, addMetaTag: true,
        directives: { 'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'report-sample'"] } }
    }`)
    writeFileSync(join(root, 'pages/index.stx'), `<!doctype html><html><head><title>Fragments</title></head><body>
      <script client>
        const count = state(0)
        const showTheme = state(false)
        window.fragmentMounts = 0
        window.islandMounts = 0
        window.violations = []
        window.addEventListener('securitypolicyviolation', event => window.violations.push({ directive: event.violatedDirective, sample: event.sample }))
      </script>
      <main>
        <output id="summary" x-text="count"></output>
        <section id="initial">Initial settings</section>
        <button id="reveal-theme" @click="showTheme.set(!showTheme())">Toggle theme sample</button>
        <template :if="showTheme()"><FragmentTheme /></template>
        <section id="lazy" data-stx-defer-fragment>
          <button id="increment" @click="count.update(previous => previous + 1)">Deferred preference</button>
          <FragmentCounter />
          <LazyFragmentCounter client="interaction" />
        </section>
      </main>
    </body></html>`)
    writeFileSync(join(root, 'components/theme.css'), ':root { --fragment-border: 7px; } .theme-sample { border: solid var(--fragment-border); }')
    writeFileSync(join(root, 'components/FragmentTheme.stx'), '<span class="theme-sample">Theme</span><style src="./theme.css"></style>')
    writeFileSync(join(root, 'components/FragmentCounter.stx'), `<script client>
      const child = state(4)
      onMount(() => window.fragmentMounts++)
    </script>
    <button id="child" @click="child.update(previous => previous + 1)" x-text="child"></button>
    <style src="./theme.css"></style>
    <style scoped>#child { color: rgb(23, 45, 67); border: solid var(--fragment-border); }</style>`)
    writeFileSync(join(root, 'components/LazyFragmentCounter.stx'), `<script client>
      const lazy = state(0)
      onMount(() => window.islandMounts++)
    </script>
    <button id="island" @click="lazy.update(previous => previous + 1)" x-text="lazy">Open</button>`)
    writeFileSync(join(root, 'build.ts'), `import { generateStaticSite } from ${JSON.stringify(join(src, 'ssg.ts'))}
      import { buildStaticSite } from ${JSON.stringify(join(src, 'site-builder/build.ts'))}
      import { buildViews } from ${JSON.stringify(join(src, 'build-views.ts'))}
      const result = await generateStaticSite({ pagesDir: 'pages', componentsDir: 'components', outputDir: 'dist', cache: false, sitemap: false, robots: false, chunkIslands: true, prefetchIslands: true })
      if (result.failedCount) process.exit(1)
      await buildStaticSite({ name: 'Fragments', url: 'https://example.com', pagesDir: 'pages', outDir: 'site' })
      const views = await buildViews({ viewsDir: 'pages', outputDir: 'views', componentsDir: 'components' })
      if (!views.success) process.exit(1)
    `)
    const build = Bun.spawnSync([process.execPath, 'run', 'build.ts'], { cwd: root })
    expect({ exit: build.exitCode, err: build.stderr.toString() }).toEqual({ exit: 0, err: '' })
    const dist = join(root, 'dist')
    const html = readFileSync(join(dist, 'index.html'), 'utf8')
    const manifest = JSON.parse(readFileSync(join(dist, '_stx/csp-manifest.json'), 'utf8'))
    const fragment = html.match(/data-stx-fragment="([^"]+)"/)?.[1]
    expect(fragment).toMatch(/^\/_stx-fragments\/[a-f0-9]{64}\.json$/)
    expect(html).not.toContain('Deferred preference')
    expect(html).not.toContain('count.update(previous => previous + 1)')
    expect(html).not.toContain('rgb(23, 45, 67)')
    expect(html.slice(0, html.indexOf('</head>'))).toContain('--fragment-border: 7px')
    expect(html.match(/--fragment-border:\s*7px/g)).toHaveLength(1)
    const artifact = JSON.parse(readFileSync(join(dist, fragment!), 'utf8')).html
    expect(artifact).toContain('Deferred preference')
    expect(artifact).toContain('data-stx-csp data-stx-modules data-stx-csp-script data-stx-scoped')
    expect(artifact).not.toContain('data-stx-shared-style')
    expect(artifact).toContain('stx-hydrate="interaction"')
    expect(artifact).toContain('type="stx/island"')
    const prepared = mode === 'served' ? deferScripts(artifact) : undefined
    if (prepared) expect(prepared.html).toContain('data-stx-externalized')
    expect(artifact).not.toContain('data-stx-src="/_stx/islands/')
    for (const output of ['site', 'views']) {
      const entry = readFileSync(join(root, output, 'index.html'), 'utf8')
      const asset = entry.match(/data-stx-fragment="([^"]+)"/)?.[1]
      expect(asset).toBeDefined()
      expect(entry).not.toContain('Deferred preference')
      expect(JSON.parse(readFileSync(join(root, output, asset!), 'utf8')).html).toContain('Deferred preference')
    }

    const { outputs } = await Bun.build({ entrypoints: [resolve(src, 'static-fragment-client.ts')], target: 'browser' })
    const loader = await outputs[0]!.text()
    let requests = 0
    let islandRequests = 0
    const page = await openBrowserPage({
      name: 'static-fragments-browser',
      body: '',
      transformHtml: () => html,
      headers: () => ({ 'Content-Security-Policy': manifest.header }),
      ready: 'window.stx && document.querySelector("#summary")?.textContent === "0"',
      route(request) {
        const path = new URL(request.url).pathname
        if (path === '/fragment-loader.js')
          return new Response(loader, { headers: { 'Content-Type': 'text/javascript' } })
        if (path === fragment && ++requests === 1)
          return new Response(null, { status: 503 })
        if (path === fragment && prepared)
          return Response.json({ html: prepared.html })
        const asset = prepared?.assets.find(item => path === `/_stx/${item.filename}`)
        if (asset) return new Response(asset.contents, { headers: { 'Content-Type': asset.contentType } })
        if (path.startsWith('/_stx/islands/'))
          islandRequests++
        if (path !== '/' && existsSync(join(dist, path)))
          return new Response(Bun.file(join(dist, path)))
      },
    })
    try {
      expect(requests).toBe(0)
      expect(await page.json('return Boolean(document.querySelector("#increment"))')).toBe(false)
      const entryViolations = await page.json('return window.violations')
      expect(await page.json('return Boolean(document.querySelector(".theme-sample"))')).toBe(false)
      await page.run(`document.querySelector('#reveal-theme').click()`)
      expect(await page.until(`document.querySelector('.theme-sample') && getComputedStyle(document.querySelector('.theme-sample')).borderTopWidth === '7px'`)).toBe(true)
      await page.run(`document.querySelector('#reveal-theme').click()`)
      expect(await page.until(`!document.querySelector('.theme-sample')`)).toBe(true)
      const load = `const { loadStaticFragment } = await import('/fragment-loader.js'); const pane = document.querySelector('#lazy');`
      expect(await page.json(`return (async () => { ${load} try { await loadStaticFragment(pane); return false } catch { return pane.hasAttribute('data-stx-fragment') } })()`)).toBe(true)
      expect(await page.json(`return (async () => { ${load} await Promise.all([loadStaticFragment(pane), loadStaticFragment(pane)]); return window.fragmentMounts })()`)).toBe(1)
      expect(requests).toBe(2)
      await page.run(`document.querySelector('#child').click(); document.querySelector('#increment').click()`)
      expect(await page.until(`document.querySelector('#child').textContent === '5' && document.querySelector('#summary').textContent === '1'`)).toBe(true)
      expect(await page.json(`return getComputedStyle(document.querySelector('#child')).color`)).toBe('rgb(23, 45, 67)')
      expect(await page.json(`return getComputedStyle(document.querySelector('#child')).borderTopWidth`)).toBe('7px')
      expect(islandRequests).toBe(0)
      expect(await page.json('return window.islandMounts')).toBe(0)
      await page.run(`document.querySelector('#island').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`)
      expect(await page.until(`window.islandMounts === 1 && document.querySelector('#island').textContent === '1'`)).toBe(true)
      expect(islandRequests).toBe(0)
      expect(await page.json('return window.violations')).toEqual(entryViolations)
    }
    finally {
      page.close()
    }
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 90_000)

it('shares deferred fragment scripts across SPA routes under hash-only CSP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-fragment-assets-'))
  const src = resolve(import.meta.dir, '../../src')
  try {
    for (const directory of ['pages', 'components', 'layouts', 'partials']) mkdirSync(join(root, directory))
    writeFileSync(join(root, 'stx.config.ts'), `export default {
      deferScripts: true,
      csp: { enabled: true, precompile: true, useHashes: true, addMetaTag: true,
        directives: { 'default-src': ["'self'"], 'script-src': ["'none'"], 'style-src': ["'self'", "'report-sample'"] } }
    }`)
    writeFileSync(join(root, 'components/FragmentProbe.stx'), `
      <script server>export const initial = $num($props.initial)</script>
      <script client>
        const count = state({{ initial }})
        onMount(() => window.fragmentOrder.push('mount:' + count()))
      </script>
      <button id="count" @click="count.update(value => value + 1)" :text="count"></button>
    `)
    const shared = "window.fragmentOrder.push('shared fragment script');"
    const source = (initial: number, other: string) => `<!doctype html><html><head><title>Fragments</title></head><body>
      <script client>
        import { loadStaticFragment } from ${JSON.stringify(join(src, 'static-fragment-client.ts'))}
        const ready = state(true)
        window.fragmentOrder ??= []
        if (!window.fragmentErrors) {
          window.fragmentErrors = []
          window.fragmentViolations = []
          window.addEventListener('securitypolicyviolation', event => window.fragmentViolations.push(event.violatedDirective))
          window.addEventListener('error', event => window.fragmentErrors.push(event.message))
          window.addEventListener('unhandledrejection', event => window.fragmentErrors.push(String(event.reason)))
        }
        async function showFragment() { await loadStaticFragment(document.getElementById('later')) }
      </script>
      <main data-stx-content>
        <button id="show" disabled :disabled="!ready()" @click="showFragment()">Open</button>
        <a id="next" href="${other}" data-stx-link>Change page</a>
        <section id="later" data-stx-defer-fragment>
          <script data-stx-scoped data-stx-run="always">${shared}</script>
          <script client>window.fragmentOrder.push('page:${initial}');</script>
          <FragmentProbe initial="${initial}" />
        </section>
      </main>
    </body></html>`
    writeFileSync(join(root, 'pages/index.stx'), source(1, '/two'))
    writeFileSync(join(root, 'pages/two.stx'), source(10, '/'))
    writeFileSync(join(root, 'build.ts'), `import { generateStaticSite } from ${JSON.stringify(join(src, 'ssg.ts'))}
      import { buildStaticSite } from ${JSON.stringify(join(src, 'site-builder/build.ts'))}
      const ssg = await generateStaticSite({ pagesDir: 'pages', componentsDir: 'components', outputDir: 'dist', cache: false, sitemap: false, robots: false })
      if (ssg.failedCount) process.exit(1)
      await buildStaticSite({ name: 'Fragments', url: 'https://example.com', pagesDir: 'pages', outDir: 'site', spa: true })
    `)
    const build = Bun.spawnSync([process.execPath, 'run', 'build.ts'], { cwd: root })
    expect({ exit: build.exitCode, err: build.stderr.toString() }).toEqual({ exit: 0, err: '' })
    for (const output of ['dist', 'site']) {
      const dir = join(root, output)
      const html = readFileSync(join(dir, 'index.html'), 'utf8')
      const manifest = JSON.parse(readFileSync(join(dir, '_stx/csp-manifest.json'), 'utf8'))
      const fragmentScript = (name: string): { asset: string, assets: string[] } => {
        const document = readFileSync(join(dir, name), 'utf8')
        const fragment = document.match(/data-stx-fragment="([^"]+)"/)?.[1]
        expect(fragment).toBeDefined()
        const { html } = JSON.parse(readFileSync(join(dir, fragment!), 'utf8'))
        expect(fragment).toBe(`/_stx-fragments/${createHash('sha256').update(html).digest('hex')}.json`)
        expect(html).not.toContain('shared fragment script')
        expect(html).toMatch(/<script[^>]*data-stx-owner="stx_fragment_probe_[^"]+"[^>]*>\(function/)
        const assets = [...html.matchAll(/<script[^>]*src="(\/_stx-fragments\/modules\.[0-9a-f]+\.js)"[^>]*>/g)].map(match => match[1]!)
        const asset = assets.find(url => readFileSync(join(dir, url), 'utf8').includes('shared fragment script'))
        if (!asset) {
          const scripts = assets.map(url => readFileSync(join(dir, url), 'utf8'))
          throw new Error(`Missing shared fragment script in ${name} (${scripts.map(script => script.length)} bytes). Owner document has source: ${document.includes('shared fragment script')}`)
        }
        return { asset, assets }
      }
      const { asset, assets } = fragmentScript('index.html')
      expect(fragmentScript('two.html')).toEqual({ asset, assets })
      const files = readdirSync(join(dir, '_stx-fragments'))
      expect(files.filter(file => file.endsWith('.json'))).toHaveLength(2)
      expect(files.filter(file => file.endsWith('.js')).sort()).toEqual(assets.map(url => url.split('/').at(-1)!).sort())
      const policy = manifest.header.split(';').find((part: string) => part.trimStart().startsWith('script-src '))
      expect(policy).toContain("'sha256-")
      expect(policy).not.toContain("'self'")
      let sharedRequests = 0
      const page = await openBrowserPage({
        name: 'shared-fragment-' + output,
        body: '',
        transformHtml: () => html,
        headers: () => ({ 'Content-Security-Policy': manifest.header }),
        ready: 'window.fragmentOrder && document.querySelector("#show:not([disabled])")',
        route(request) {
          const url = new URL(request.url).pathname
          if (url === '/') return undefined
          if (url === asset) sharedRequests++
          const file = join(dir, url === '/two' ? 'two.html' : url)
          if (!existsSync(file)) return new Response(null, { status: 404 })
          return new Response(Bun.file(file), { headers: { 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': manifest.header } })
        },
      })
      try {
        expect(sharedRequests).toBe(0)
        expect(await page.json('return window.fragmentOrder')).toEqual([])
        await page.run('window.fragmentDocumentReceipt = true; document.querySelector("#show").click()')
        expect(await page.until('document.querySelector("#count")?.textContent === "1"')).toBe(true)
        await page.run('document.querySelector("#count").click()')
        expect(await page.json('return document.querySelector("#count").textContent')).toBe('2')
        await page.run('document.querySelector("#next").click()')
        expect(await page.until('location.pathname === "/two" && window.fragmentDocumentReceipt && document.querySelector("#later[data-stx-fragment]") && document.querySelector("#show:not([disabled])")')).toBe(true)
        expect(await page.json('return window.fragmentOrder')).toEqual(['shared fragment script', 'page:1', 'mount:1'])
        await page.run('document.querySelector("#show").click()')
        const hydrated = await page.until('document.querySelector("#count")?.textContent === "10"')
        if (!hydrated) {
          const state = await page.json('return { count: document.querySelector("#count")?.textContent, path: document.querySelector("#later")?.getAttribute("data-stx-fragment"), order: window.fragmentOrder, errors: window.fragmentErrors, violations: window.fragmentViolations }')
          throw new Error(`The second fragment did not hydrate: ${JSON.stringify(state)}`)
        }
        expect(await page.json('return window.fragmentOrder')).toEqual(['shared fragment script', 'page:1', 'mount:1', 'shared fragment script', 'page:10', 'mount:10'])
        expect(sharedRequests).toBe(1)
        expect(await page.json('return window.fragmentErrors')).toEqual([])
        expect(await page.json('return window.fragmentViolations.filter(directive => directive.startsWith("script-src"))')).toEqual([])
      }
      finally {
        page.close()
      }
    }
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 90_000)

it('localizes a DateTimePicker in a built static fragment under CSP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-static-picker-locale-'))
  const src = resolve(import.meta.dir, '../../src')
  const componentsDir = resolve(import.meta.dir, '../../../components/src/ui')
  try {
    for (const dir of ['pages', 'components', 'partials', 'layouts']) mkdirSync(join(root, dir))
    writeFileSync(join(root, 'stx.config.ts'), `export default {
      csp: { enabled: true, precompile: true, useHashes: true, addMetaTag: true,
        directives: { 'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'report-sample'"] } }
    }`)
    writeFileSync(join(root, 'pages/index.stx'), `<!doctype html><html><head><title>Schedule</title></head><body>
      <script client>
        const visible = state(false)
        window.scheduleRequested = visible
        window.__errors = []
        window.addEventListener('error', event => window.__errors.push(String(event.message)))
        window.addEventListener('unhandledrejection', event => window.__errors.push(String(event.reason)))
        window.addEventListener('securitypolicyviolation', event => window.__errors.push({ directive: event.violatedDirective, sample: event.sample }))
      </script>
      <main>
        <button id="open-schedule" @click="visible.set(true)">Show schedule</button>
        <section id="schedule" data-stx-defer-fragment>
          <DateTimePicker locale="es-ES" label="Fecha de publicación" value="2026-03-08T06:30:00Z" timeZone="America/New_York" />
        </section>
      </main>
    </body></html>`)
    writeFileSync(join(root, 'build.ts'), `import { generateStaticSite } from ${JSON.stringify(join(src, 'ssg.ts'))}
      const result = await generateStaticSite({ pagesDir: 'pages', componentsDir: ${JSON.stringify(componentsDir)}, outputDir: 'dist', cache: false, sitemap: false, robots: false })
      if (result.failedCount) process.exit(1)
    `)
    const build = Bun.spawnSync([process.execPath, 'run', 'build.ts'], { cwd: root })
    expect({ exit: build.exitCode, err: build.stderr.toString() }).toEqual({ exit: 0, err: '' })
    const dist = join(root, 'dist')
    const html = readFileSync(join(dist, 'index.html'), 'utf8')
    expect(html).toMatch(/data-stx-fragment="\/_stx-fragments\/[a-f0-9]{64}\.json"/)
    const manifest = JSON.parse(readFileSync(join(dist, '_stx/csp-manifest.json'), 'utf8'))
    const { outputs } = await Bun.build({ entrypoints: [join(src, 'static-fragment-client.ts')], target: 'browser' })
    const loader = await outputs[0]!.text()
    const page = await openBrowserPage({
      name: 'static-picker-browser',
      body: '',
      transformHtml: () => html,
      headers: () => ({ 'Content-Security-Policy': manifest.header }),
      ready: 'window.stx && window.scheduleRequested && document.querySelector("#schedule[data-stx-fragment]")',
      route(request) {
        const path = new URL(request.url).pathname
        if (path === '/fragment-loader.js') return new Response(loader, { headers: { 'Content-Type': 'text/javascript' } })
        if (path !== '/' && existsSync(join(dist, path))) return new Response(Bun.file(join(dist, path)))
      },
    })
    try {
      expect(await page.json('return !!document.querySelector("[data-date-time-trigger]")')).toBe(false)
      const entryErrors = await page.errors()
      await page.run('document.querySelector("#open-schedule").click()')
      expect(await page.json('return scheduleRequested()')).toBe(true)
      await page.json(`return (async () => {
        const { loadStaticFragment } = await import('/fragment-loader.js')
        await loadStaticFragment(document.querySelector('#schedule'))
      })()`)
      expect(await page.json(`return document.querySelector('[data-date-time-trigger]').getAttribute('aria-label')`)).toBe('Fecha de publicación')
      await page.run(`document.querySelector('[data-date-time-trigger]').click()`)
      expect(await page.until(`document.querySelector('[data-date-time-preset="tomorrow"]')?.textContent === 'Mañana por la mañana'`)).toBe(true)
      expect(await page.json(`return document.querySelector('[data-date-time-apply]').textContent`)).toBe('Aplicar')
      await page.run(`const clock = document.querySelector('[data-date-time-clock]');
        clock.value = '02:30'; clock.dispatchEvent(new Event('input', { bubbles: true }))`)
      expect(await page.until(`document.querySelector('[data-date-time-apply]').disabled`)).toBe(true)
      expect(await page.json(`return document.querySelector('[data-date-time-panel] [role=status]').textContent`)).toContain('Esa hora puede no existir')
      expect(await page.errors()).toEqual(entryErrors)
    }
    finally {
      page.close()
    }
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 90_000)
