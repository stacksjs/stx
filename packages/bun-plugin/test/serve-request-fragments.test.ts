import { expect, it } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'
import { deferredDocumentHeader, deferredFragmentHeader } from '../../stx/src/fragment-protocol'
import { loadServeCssGroups } from '../../stx/src/serve-css-groups'

it('runs the owning route and its session checks before serving a named region', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-request-fragments-'))
  const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const port = socket.port
  socket.stop(true)
  const base = `http://127.0.0.1:${port}`
  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
  try {
    await Bun.write(join(root, 'stx.config.ts'), 'export default { serveDeferredFragments: true, deferScripts: true }')
    await Bun.write(join(root, 'views/index.stx'), `<script server>
      const sessionLabel = __stxServeContext.sessionLabel
      const rendered = crypto.randomUUID()
    </script>
    <!doctype html><html><head><title>Workspace</title><style data-stx-public-style>.setting{color:green}</style></head><body><main>
      <output id="rendered">{{ rendered }}</output>
      <section data-stx-defer-fragment="channels"><p id="private" data-rendered="{{ rendered }}">Channel for {{ sessionLabel }}</p><style>#private { color: navy; }</style></section>
      <section data-stx-defer-fragment><p>Static-only region</p></section>
      <section data-stx-defer-fragment="duplicate">One</section>
      <section data-stx-defer-fragment="duplicate">Two</section>
    </main></body></html>`)
    await Bun.write(join(root, 'driver.ts'), `
import { serve } from ${JSON.stringify(join(import.meta.dir, '../src/serve.ts'))}
import * as stx from ${JSON.stringify(join(import.meta.dir, '../../stx/src/index.ts'))}
serve({ patterns: ['views'], port: ${port}, stxModule: stx, quiet: true, imageWarmup: false, watch: false,
  onRequest(request) {
    const cookie = request.headers.get('cookie')?.split(';')[0]
    if (cookie !== 'session=first' && cookie !== 'session=second')
      return new Response('Sign in', { status: 401 })
    return { sessionLabel: cookie.slice('session='.length) }
  },
})
`)
    child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    const pageUrl = `${base}/?view=channels&sort=name`
    const first = { cookie: 'session=first' }
    let page: Response | undefined
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text())
      page = await fetch(pageUrl, { headers: first }).catch(() => undefined)
      if (page) break
      await Bun.sleep(25)
    }
    expect(page?.status).toBe(200)
    expect(page?.headers.get('vary')).toContain(deferredFragmentHeader)
    const html = await page!.text()
    expect(html).toContain('data-stx-fragment="request:channels"')
    expect(html).toContain('data-stx-fragment-source="/?view=channels&amp;sort=name"')
    expect(html).not.toContain('id="private"')
    expect(html).not.toContain('#private { color: navy; }')
    expect(html).toContain('Static-only region')
    expect(html).toContain('>Two</section>')
    const document = html.match(/data-stx-fragment-document="([^"]+)"/)?.[1]
    const rendered = html.match(/id="rendered">([^<]+)</)?.[1]
    expect(document).toBeTruthy()
    expect(rendered).toBeTruthy()
    expect(page?.headers.get('cache-control')).toBe('private, no-store')
    const css = html.match(/href="(\/_stx\/css\.[a-f0-9]{16}\.css)"/)?.[1]
    expect(css).toBeDefined()
    const stylesheet = await fetch(base + css)
    expect(stylesheet.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await stylesheet.text()).toBe('.setting{color:green}')

    const navigation = await fetch(pageUrl, { headers: { ...first, 'X-STX-Router': 'true' } })
    expect(navigation.headers.get('X-STX-Fragment')).toBe('true')
    expect(navigation.headers.get('vary')).toContain(deferredFragmentHeader)
    const navigationHtml = await navigation.text()
    expect(navigationHtml).toContain('data-stx-fragment="request:channels"')
    expect(navigationHtml).toContain(`href="${css}"`)
    expect(navigationHtml).not.toContain('#private { color: navy; }')

    const fragment = { [deferredFragmentHeader]: 'channels', [deferredDocumentHeader]: document! }
    const owned = await fetch(pageUrl, { headers: { cookie: 'session=first; X-CSRF-Token=a-new-page-token', ...fragment } })
    expect(owned.headers.get('cache-control')).toBe('private, no-store')
    const ownedHtml = (await owned.json()).html as string
    expect(ownedHtml).toContain('Channel for first')
    expect(ownedHtml).toContain('<style>#private { color: navy; }</style>')
    expect(ownedHtml).toContain(`data-rendered="${rendered}"`)
    const other = await fetch(pageUrl, { headers: { cookie: 'session=second', ...fragment } })
    const otherHtml = (await other.json()).html as string
    expect(otherHtml).toContain('Channel for second')
    expect(otherHtml).not.toContain(rendered!)
    const differentUrl = await fetch(`${base}/?view=channels&sort=date`, { headers: { ...first, ...fragment } })
    expect((await differentUrl.json()).html).not.toContain(rendered!)
    expect((await fetch(pageUrl, { headers: fragment })).status).toBe(401)
    const ambiguous = await fetch(pageUrl, { headers: { ...first, [deferredFragmentHeader]: 'duplicate' } })
    expect(ambiguous.status).toBe(404)
    expect(ambiguous.headers.get('cache-control')).toBe('private, no-store')
  }
  finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)

it('reuses the built CSS group in full documents and routed fragments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-request-css-'))
  const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const port = socket.port
  socket.stop(true)
  const base = `http://127.0.0.1:${port}`
  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
  try {
    const document = (title: string, local: string) => `<script server>
      const extra = typeof __stxServeContext !== 'undefined' && __stxServeContext.extra ? 'mt-' + '[13px]' : ''
    </script><!doctype html><html><head>
      <title>${title}</title><meta name="stx-css-group" content="workspace" data-stx-bundle-styles>
      <style data-css="generated">/* generated utilities */</style>${local}</head><body><main class="p-4 {{ extra }}" id="probe">${title}</main></body></html>`
    const pages = [
      { name: 'index', html: document('Home', '') },
      { name: 'profile', html: document('Profile', '<style>#probe { text-align: center; }</style>') },
    ]
    for (const page of pages) {
      await Bun.write(join(root, `views/${page.name}.stx`), page.html)
    }
    await Bun.write(join(root, 'stx.config.ts'), 'export default { serveCssGroups: "artifacts/styles.json" }')
    await Bun.write(join(root, 'driver.ts'), `
import { serve } from ${JSON.stringify(join(import.meta.dir, '../src/serve.ts'))}
import * as stx from ${JSON.stringify(join(import.meta.dir, '../../stx/src/index.ts'))}
import { generateStaticSite } from ${JSON.stringify(join(import.meta.dir, '../../stx/src/ssg.ts'))}
const build = await generateStaticSite({ pagesDir: 'views', outputDir: 'built', sitemap: false, robots: false, cache: false, generate404: false })
if (build.failedCount) throw new Error('Could not build static CSS fixture')
await serve({
  patterns: ['views'], port: ${port}, stxModule: stx, quiet: true, imageWarmup: false, watch: false,
  onRequest(request) { return { extra: request.headers.get('cookie') === 'fixture=extra' } },
})
`)
    child = Bun.spawn([process.execPath, 'driver.ts'], {
      cwd: root, env: { ...process.env, NODE_ENV: 'production', APP_ENV: 'production', STX_DIR: join(root, 'state') },
      stdout: 'pipe', stderr: 'pipe',
    })
    let profile: Response | undefined
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text())
      profile = await fetch(`${base}/profile`).catch(() => undefined)
      if (profile) break
      await Bun.sleep(25)
    }
    expect(profile?.status).toBe(200)
    const links = (html: string) => [...html.matchAll(/data-css="group" rel="stylesheet" href="([^"]+)"/g)].map(match => match[1]!)
    const profileHtml = await profile!.text()
    const [shared, page] = links(profileHtml)
    expect(links(profileHtml), [...profileHtml.matchAll(/<(?:style|link)\b[^>]*>/gi)].map(match => match[0]).join('\n')).toHaveLength(2)
    expect(links(await (await fetch(base)).text())).toEqual([shared!])
    const stylesheet = await fetch(base + shared)
    expect(stylesheet.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const plans = await loadServeCssGroups(join(root, 'artifacts/styles.json'))
    const builtCss = plans.get('workspace')!.base
    expect(await stylesheet.text()).toBe(builtCss)
    const encoded = await fetch(base + shared, { headers: { 'Accept-Encoding': 'br' } })
    const compressed = brotliCompressSync(builtCss, { params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(builtCss),
    } })
    expect(encoded.headers.get('Content-Encoding')).toBe('br')
    expect(Number(encoded.headers.get('Content-Length'))).toBe(compressed.length)
    expect(await encoded.text()).toBe(builtCss)
    const navigation = await fetch(`${base}/profile`, { headers: { 'X-STX-Router': 'true' } })
    expect(navigation.headers.get('X-STX-Fragment')).toBe('true')
    expect(links(await navigation.text())).toEqual([shared!, page!])

    const extra = await fetch(`${base}/profile`, { headers: { cookie: 'fixture=extra' } })
    const privateHtml = await extra.text()
    expect(links(privateHtml)).toEqual([shared!, page!])
    expect(privateHtml).toMatch(/<style data-stx-css-group>[^<]*margin-top:\s*13px/)
    const assets = await readdir(join(root, 'state/css-assets'))
    expect(assets.sort()).toEqual([shared!, page!].map(href => href.split('/').at(-1)!.replace(/^css\./, '')).sort())
  }
  finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)
