import { expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
