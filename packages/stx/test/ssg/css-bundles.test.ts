import { expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundleNamedCssGroups } from '../../src/build-css-bundles'
import { finalizeStaticCsp } from '../../src/csp-build'
import { openBrowserPage } from '../../../components/test/support/browser-page'

const meta = '<meta name="stx-css-group" content="workspace" data-stx-bundle-styles>'
const html = (head: string, section = '<p class="probe">Test</p>') => `<!doctype html><html><head>${meta}${head}</head><body>${section}</body></html>`
const generated = (css: string) => `<style data-css="generated">${css}</style>`
const shared = (css: string) => `<style data-stx-shared-style>${css}</style>`
const linksOf = (document: string) => [...document.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(match => match[1]!)

it('ships a shared base and one small page stylesheet under hash-only CSP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-css-bundles-'))
  try {
    const index = join(root, 'index.html')
    const settings = join(root, 'settings.html')
    const fonts = shared('@font-face { font-family: Local; src: url("/assets/test.woff2"); }')
    const cloak = '<style data-stx-cloak>[x-cloak] { display:none!important }</style>'
    const dependency = shared('.probe { border-style: solid; border-width: 1px; color: red; }')
    const component = '<template id="widget"><style>.local { color: magenta }</style></template>'
    await Bun.write(index, html(cloak + fonts + generated('.probe { display: block; padding: 4px; }') + dependency, '<p class="probe">Test</p>' + component))
    await Bun.write(settings, html(cloak + fonts + generated('.unused { display: block; padding: 12px; }')
      + '<style>.probe { color: blue }</style>' + dependency + '<style data-native-exclude>.probe { padding: 8px }</style>'))

    expect(await bundleNamedCssGroups(root, [index, settings])).toBe(2)
    finalizeStaticCsp(root, { enabled: true, useHashes: true, addMetaTag: true, directives: { 'default-src': ["'self'"], 'style-src': ["'self'"] } })
    const [indexHtml, settingsHtml] = await Promise.all([Bun.file(index).text(), Bun.file(settings).text()])
    const [base] = linksOf(indexHtml)
    const [settingsBase, local] = linksOf(settingsHtml)
    expect(base).toMatch(/^\/_stx\/style\.[a-f0-9]{16}\.css$/)
    expect(settingsBase).toBe(base)
    expect(local).toBeDefined()
    expect(local).not.toBe(base)
    expect(indexHtml).toContain(component)
    const css = await Bun.file(join(root, base!)).text()
    expect(css).toContain('url(/assets/test.woff2)')
    expect(css).toContain('[x-cloak]')
    expect(css).not.toContain('color:#00f')
    expect(settingsHtml).toContain('Content-Security-Policy')
    expect(settingsHtml).not.toContain('unsafe-inline')

    const page = await openBrowserPage({
      name: 'named-css-bundle',
      body: '',
      transformHtml: () => settingsHtml,
      ready: "document.readyState === 'complete' && document.styleSheets.length === 2",
      route(request) {
        const pathname = new URL(request.url).pathname
        if (pathname === base || pathname === local)
          return new Response(Bun.file(join(root, pathname)))
      },
    })
    try {
      expect(await page.json(`const style = getComputedStyle(document.querySelector('.probe')); return [style.color, style.paddingTop, style.borderTopStyle]`)).toEqual(['rgb(0, 0, 255)', '8px', 'solid'])
    }
    finally { page.close() }
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

it('leaves the group alone when its CSS cannot move to the shared origin path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-css-bundles-'))
  try {
    const one = join(root, 'one.html')
    const two = join(root, 'two.html')
    const valid = html(generated('.probe { color: red; }'))
    for (const css of [
      '.probe { background: url(icons/tile.png) }',
      '@namespace svg url("https://example.test");',
      '.probe { background: image-set("relative.png" 1x) }',
    ]) {
      const unsupported = html(generated(css))
      await Bun.write(one, valid)
      await Bun.write(two, unsupported)
      expect(await bundleNamedCssGroups(root, [one, two])).toBe(0)
      expect(await Bun.file(one).text()).toBe(valid)
      expect(await Bun.file(two).text()).toBe(unsupported)
    }
    const legacy = valid.replace(' data-stx-bundle-styles', '')
    await Bun.write(two, legacy)
    expect(await bundleNamedCssGroups(root, [one, two])).toBe(0)
    await Bun.write(two, html(generated('.probe { color: red; }') + '<style media="print">.probe { padding: 8px }</style>'))
    expect(await bundleNamedCssGroups(root, [one, two])).toBe(0)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})
