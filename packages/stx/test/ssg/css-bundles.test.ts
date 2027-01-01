import { expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundleNamedCssGroups } from '../../src/build-css-bundles'
import type { NamedCssGroupPlan } from '../../src/build-css-bundles'
import { formatNamedCssGroupFallback, type NamedCssGroupFallback } from '../../src/build-share-css'
import { finalizeStaticCsp } from '../../src/csp-build'
import { getCssServeAsset, registerCssServeAsset } from '../../src/dev-server/serve-css-assets'
import { loadServeCssGroups, reuseServeCssGroup, writeServeCssGroups } from '../../src/serve-css-groups'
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

it('uses build CSS for different requests and preserves the private cascade', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-serve-css-groups-'))
  try {
    const first = join(root, 'one.html')
    const second = join(root, 'two.html')
    const artifact = join(root, 'server/styles.json')
    const known = '.probe { padding-left: 6px; }'
    const suffix = shared('.probe { padding-right: 8px; }')
    const publicLocal = '<style>.probe { border-width: 1px; border-style: solid; }</style>'
    await Bun.write(first, html(generated(known) + suffix + publicLocal))
    await Bun.write(second, html(generated(`${known}\n.second { display: grid; }`) + suffix))
    const built = new Map<string, NamedCssGroupPlan>()
    expect(await bundleNamedCssGroups(root, [first, second], built)).toBe(2)
    await writeServeCssGroups(artifact, built)
    const plans = await loadServeCssGroups(artifact)

    const live = '.probe { padding: 2px; color: magenta; }'
    const originalHash = registerCssServeAsset(`${live}\n${known}`)
    expect(originalHash).toBeDefined()
    const request = html(`<link data-css="generated" rel="stylesheet" href="/_stx/css.${originalHash}.css">` + suffix + publicLocal)
    const output = reuseServeCssGroup(request, plans)
    const hashesOf = (document: string) => Array.from(document.matchAll(/href="\/_stx\/css\.([a-f0-9]{16})\.css"/g), match => match[1]!)
    const [base, pageHash] = hashesOf(output)
    const [otherBase, otherPage] = hashesOf(reuseServeCssGroup(html(generated(known) + suffix), plans))
    expect(otherBase).toBe(base)
    expect(otherPage).toBeUndefined()
    expect(base).not.toBe(originalHash)
    expect(pageHash).toBeDefined()
    expect(getCssServeAsset(base!)).toBe(built.get('workspace')?.base)
    expect(getCssServeAsset(base!)).not.toContain('magenta')
    expect(output).toContain(`<style data-stx-css-group>${live}\n${known}\n.probe { padding-right: 8px; }</style>`)
    expect(reuseServeCssGroup(request, plans, { enabled: true, directives: { 'style-src-elem': ["'none'"] } })).toBe(request)
    const incompatible = html(shared('.probe { padding: 9px; }') + generated(known))
    expect(reuseServeCssGroup(incompatible, plans)).toBe(incompatible)
    const privateLocal = '<style>.probe { color: teal; }</style>'
    expect(reuseServeCssGroup(html(generated(known) + suffix + privateLocal), plans)).toContain(privateLocal.replace('<style>', '<style data-stx-css-group>'))

    const page = await openBrowserPage({
      name: 'served-css-group',
      body: '',
      transformHtml: () => output,
      ready: "document.readyState === 'complete' && document.styleSheets.length === 3",
      route(request) {
        const hash = /\/css\.([a-f0-9]{16})\.css$/.exec(new URL(request.url).pathname)?.[1]
        const css = hash && getCssServeAsset(hash)
        if (css) return new Response(css, { headers: { 'Content-Type': 'text/css' } })
      },
    })
    try {
      expect(await page.json(`const style = getComputedStyle(document.querySelector('.probe')); return [style.color, style.paddingLeft, style.paddingRight, style.borderTopWidth]`)).toEqual(['rgb(255, 0, 255)', '6px', '8px', '1px'])
    }
    finally { page.close() }
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

it('emits actionable diagnostics identifying the page and conflict when a named CSS group falls back (#2314)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-css-bundle-diag-'))
  try {
    const campaigns = join(root, 'campaigns.html')
    const settings = join(root, 'settings.html')

    // 1. Generated CSS rule-order conflict across two pages
    await Bun.write(campaigns, html(generated('.a { color: red; }\n.b { color: blue; }')))
    await Bun.write(settings, html(generated('.b { color: blue; }\n.a { color: red; }')))
    const orderFallbacks: NamedCssGroupFallback[] = []
    expect(await bundleNamedCssGroups(root, [campaigns, settings], undefined, fb => orderFallbacks.push(fb))).toBe(0)
    expect(orderFallbacks).toHaveLength(1)
    expect(orderFallbacks[0]!.group).toBe('workspace')
    expect(orderFallbacks[0]!.pages).toEqual(['campaigns.html', 'settings.html'])
    expect(orderFallbacks[0]!.rules).toEqual(['.a', '.b'])
    const orderMsg = formatNamedCssGroupFallback(orderFallbacks[0]!)
    expect(orderMsg).toContain('workspace')
    expect(orderMsg).toContain('campaigns.html')
    expect(orderMsg).toContain('settings.html')
    expect(orderMsg).toContain('`.a`')
    expect(orderMsg).toContain('`.b`')

    // 2. Duplicate top-level rule within a single page (repeated @keyframes pulse)
    const kf = '@keyframes pulse { 50% { opacity: .5; } }'
    await Bun.write(campaigns, html(generated(`${kf}\n.line { opacity: 1; }\n${kf}`)))
    await Bun.write(settings, html(generated(`.line { opacity: 1; }\n${kf}`)))
    const dupFallbacks: NamedCssGroupFallback[] = []
    expect(await bundleNamedCssGroups(root, [campaigns, settings], undefined, fb => dupFallbacks.push(fb))).toBe(0)
    expect(dupFallbacks).toHaveLength(1)
    expect(dupFallbacks[0]!.pages).toEqual(['campaigns.html'])
    expect(dupFallbacks[0]!.rules).toEqual(['@keyframes pulse'])
    expect(dupFallbacks[0]!.reason).toContain('repeats rule `@keyframes pulse`')

    // 3. Shared suffix <style data-stx-shared-style> order conflict
    const sharedA = shared('.shared-a { color: red; }')
    const sharedB = shared('.shared-b { color: blue; }')
    await Bun.write(campaigns, html(generated('.ok { display: block; }') + sharedA + sharedB))
    await Bun.write(settings, html(generated('.ok { display: block; }') + sharedB + sharedA))
    const suffixFallbacks: NamedCssGroupFallback[] = []
    expect(await bundleNamedCssGroups(root, [campaigns, settings], undefined, fb => suffixFallbacks.push(fb))).toBe(0)
    expect(suffixFallbacks).toHaveLength(1)
    expect(suffixFallbacks[0]!.reason).toContain('shared suffix styles')
    expect(suffixFallbacks[0]!.pages).toEqual(['campaigns.html', 'settings.html'])

    // 4. Unsupported <style media="print"> and local <style> before generated CSS identify the offending page
    await Bun.write(campaigns, html(generated('.ok { display: block; }')))
    await Bun.write(settings, html(generated('.ok { display: block; }') + '<style media="print">.ok { padding: 8px; }</style>'))
    const attrFallbacks: NamedCssGroupFallback[] = []
    expect(await bundleNamedCssGroups(root, [campaigns, settings], undefined, fb => attrFallbacks.push(fb))).toBe(0)
    expect(attrFallbacks).toHaveLength(1)
    expect(attrFallbacks[0]!.pages).toEqual(['settings.html'])
    expect(attrFallbacks[0]!.reason).toContain('unsupported attribute(s): media')

    await Bun.write(settings, html('<style>.early { color: red; }</style>' + generated('.ok { display: block; }')))
    const localBeforeFallbacks: NamedCssGroupFallback[] = []
    expect(await bundleNamedCssGroups(root, [campaigns, settings], undefined, fb => localBeforeFallbacks.push(fb))).toBe(0)
    expect(localBeforeFallbacks).toHaveLength(1)
    expect(localBeforeFallbacks[0]!.pages).toEqual(['settings.html'])
    expect(localBeforeFallbacks[0]!.reason).toContain('page-local <style> before generated stylesheet')

    // 5. Mixed opt-in (one page missing data-stx-bundle-styles) names the missing page
    await Bun.write(settings, html(generated('.ok { display: block; }')).replace(' data-stx-bundle-styles', ''))
    const optInFallbacks: NamedCssGroupFallback[] = []
    expect(await bundleNamedCssGroups(root, [campaigns, settings], undefined, fb => optInFallbacks.push(fb))).toBe(0)
    expect(optInFallbacks).toHaveLength(1)
    expect(optInFallbacks[0]!.pages).toEqual(['settings.html'])
    expect(optInFallbacks[0]!.reason).toContain('data-stx-bundle-styles')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

it('merges and deduplicates identical utilities across @media and @supports blocks in named bundles (#2374)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-css-bundle-media-'))
  try {
    const files = ['inbox.html', 'campaigns.html', 'settings.html', 'analytics.html'].map(name => join(root, name))
    const pageUniqueSm = ['.sm\\:gap-2 { gap: .5rem; }', '.sm\\:gap-4 { gap: 1rem; }', '.sm\\:px-8 { padding-left: 2rem; }', '.sm\\:mt-4 { margin-top: 1rem; }']
    const pageUniqueLg = ['.lg\\:gap-6 { gap: 1.5rem; }', '.lg\\:grid { display: grid; }', '.lg\\:px-10 { padding-left: 2.5rem; }', '.lg\\:py-8 { padding-top: 2rem; }']
    await Promise.all(files.map((file, i) => Bun.write(file, html(generated(`
      .p-4 { padding: 1rem; }
      @media (min-width: 640px) { .sm\\:p-6 { padding: 1.5rem; } ${pageUniqueSm[i]} }
      @media (min-width: 1024px) { .lg\\:block { display: block; } .lg\\:flex { display: flex; } ${pageUniqueLg[i]} }
      @supports (color: color(display-p3 0 0 0)) { .tone { color: color(display-p3 0.2 0.4 0.8); } .p-${i} { color: color(display-p3 0.${i + 1} 0.2 0.3); } }
    `)))))

    expect(await bundleNamedCssGroups(root, files)).toBe(4)
    const outHtml = await Bun.file(files[0]!).text()
    const [baseHref] = linksOf(outHtml)
    const css = await Bun.file(join(root, baseHref!)).text()

    expect(css.match(/@media\s*\(min-width:\s*640px\)/g)).toHaveLength(1)
    expect(css.match(/@media\s*\(min-width:\s*1024px\)/g)).toHaveLength(1)
    expect(css.match(/@supports\s*\(color:\s*color\(display-p3 0 0 0\)\)/g)).toHaveLength(1)
    expect(css.match(/\.sm\\:p-6/g)).toHaveLength(1)
    expect(css.match(/\.lg\\:block/g)).toHaveLength(1)
    expect(css.match(/\.lg\\:flex/g)).toHaveLength(1)
    expect(css.match(/\.tone\{/g)).toHaveLength(1)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

it('hoists shared :where() icon base rules and tail-groups sorted icon vars across bundled pages (#2403)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-css-bundle-icons-'))
  try {
    const svgA = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M1 1h20\'/%3E%3C/svg%3E")'
    const svgB = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M2 2h18\'/%3E%3C/svg%3E")'
    const svgC = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M3 3h16\'/%3E%3C/svg%3E")'
    const icon = (cls: string, url: string) => `:where(.${cls}) {
      display: inline-block;
      width: 1em;
      height: 1em;
      background-color: currentColor;
      -webkit-mask: ${url} no-repeat;
      mask: ${url} no-repeat;
      -webkit-mask-size: 100% 100%;
      mask-size: 100% 100%;
      vertical-align: -0.125em;
    }`

    const pageOne = join(root, 'inbox.html')
    const pageTwo = join(root, 'settings.html')
    await Bun.write(pageOne, html(generated(`
      ${icon('i-hugeicons-zap', svgC)}
      .p-4 { padding: 1rem; }
      ${icon('i-hugeicons-home', svgA)}
    `)))
    await Bun.write(pageTwo, html(generated(`
      ${icon('i-hugeicons-home', svgA)}
      .flex { display: flex; }
      ${icon('i-hugeicons-mail', svgB)}
    `)))

    expect(await bundleNamedCssGroups(root, [pageOne, pageTwo])).toBe(2)
    const [baseHref] = linksOf(await Bun.file(pageOne).text())
    const css = await Bun.file(join(root, baseHref!)).text()

    // Single hoisted base rule across all three icons, no redundant width/height, sorted tail vars
    expect(css.split('-webkit-mask-size:100% 100%').length - 1).toBe(1)
    expect(css).toContain(':where(.i-hugeicons-home,.i-hugeicons-mail,.i-hugeicons-zap){')
    expect(css).not.toContain('width=\'24\'')
    expect(css).not.toContain('height=\'24\'')

    const hoistedAt = css.indexOf(':where(.i-hugeicons-home,.i-hugeicons-mail,.i-hugeicons-zap){')
    const homeAt = css.indexOf(':where(.i-hugeicons-home){--stx-icon:')
    const mailAt = css.indexOf(':where(.i-hugeicons-mail){--stx-icon:')
    const zapAt = css.indexOf(':where(.i-hugeicons-zap){--stx-icon:')
    expect(css.indexOf('.p-4{padding:1rem}')).toBeLessThan(hoistedAt)
    expect(css.indexOf('.flex{display:flex}')).toBeLessThan(hoistedAt)
    expect(hoistedAt).toBeLessThan(homeAt)
    expect(homeAt).toBeLessThan(mailAt)
    expect(mailAt).toBeLessThan(zapAt)
    // Shared icon across both pages is emitted once
    expect(css.split(':where(.i-hugeicons-home){--stx-icon:').length - 1).toBe(1)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})
