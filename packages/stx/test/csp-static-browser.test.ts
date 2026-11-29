import { expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openBrowserPage } from '../../components/test/support/browser-page'
import { collectCspHashes } from '../src/csp-hashes'

it.each([[false], [true]])('publishes hash manifests and navigates the built site with script deferral set to %s', async (deferScripts) => {
  const root = mkdtempSync(join(tmpdir(), 'stx-csp-static-'))
  const src = resolve(import.meta.dir, '../src')
  try {
    mkdirSync(join(root, 'pages'))
    mkdirSync(join(root, 'components'))
    const config = { enabled: true, precompile: true, useHashes: true, addMetaTag: true, directives: { 'default-src': ["'self'"], 'script-src': deferScripts ? ["'none'"] : ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"] } }
    writeFileSync(join(root, 'stx.config.ts'), `export default {csp:${JSON.stringify(config)}, componentsDir:'components', cache:false, deferScripts:${deferScripts}}`)
    writeFileSync(join(root, 'components', 'LazyCount.stx'), `<script client>
const value = state(5)
window.deferredCountStarts = (window.deferredCountStarts || 0) + 1
</script><button id="built-lazy" @click="value.set(value() + 1)" x-text="value">Count</button>`)
    writeFileSync(join(root, 'components', 'GroupedCount.stx'), `<script server>
export const elementId = String($props.elementId)
export const initial = Number($props.initial)
</script><script client>
const value = state({{ initial }})
window.groupedSetups = (window.groupedSetups ?? 0) + 1
</script><button id="{{ elementId }}" @click="value.set(value() + 1)" x-text="value">Count</button>`)
    writeFileSync(join(root, 'components', 'PositionedCount.stx'), `<script server>
export const elementId = String($props.elementId)
</script><script client>
const owner = document.currentScript.dataset.stxOwner
const value = state(document.querySelector('[data-stx-scope="' + owner + '"] output')?.id ?? '')
</script><output id="{{ elementId }}" x-text="value"></output>`)
    for (const name of ['index', 'two']) {
      writeFileSync(join(root, 'pages', name + '.stx'), `<!doctype html><html><head><title>${name}</title></head><body>
<aside><GroupedCount elementId="grouped-layout" initial="2" /></aside>
<main data-stx-content><script client>
const count=state(1);window.builtProbe={name:'${name}', count};window.navigationReceipt ||= crypto.randomUUID();window.buildErrors=window.buildErrors||[];window.addEventListener('error',e=>window.buildErrors.push(e.message));window.addEventListener('securitypolicyviolation',e=>window.buildErrors.push(e.violatedDirective))
</script><button id="built-add" @click="count += 2">More</button><span id="built-count" x-text="count"></span>
<GroupedCount elementId="grouped-first" initial="${name === 'index' ? 3 : 11}" />
<section><GroupedCount elementId="grouped-second" initial="${name === 'index' ? 7 : 20}" /></section>
${name === 'index' ? '<PositionedCount elementId="positioned-first" /><PositionedCount elementId="positioned-second" />' : ''}
<LazyCount client="interaction" /><StxLink to="/two">Two</StxLink><StxLink to="/">Index</StxLink></main></body></html>`)
    }
    writeFileSync(join(root, 'build.ts'), `import {generateStaticSite} from ${JSON.stringify(join(src, 'ssg.ts'))};import {buildStaticSite} from ${JSON.stringify(join(src, 'site-builder/build.ts'))};await generateStaticSite({pagesDir:'pages',outputDir:'ssg',cache:false,sitemap:false,robots:false,chunkIslands:true,integrityIslands:true});await buildStaticSite({name:'CSP test',url:'https://example.com',pagesDir:'pages',outDir:'site',spa:true});`)
    const child = Bun.spawn([process.execPath, 'run', 'build.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ exit, error: exit ? stdout + stderr : '' }).toEqual({ exit: 0, error: '' })
    for (const output of ['ssg', 'site']) {
      const dir = join(root, output)
      const manifest = JSON.parse(readFileSync(join(dir, '_stx/csp-manifest.json'), 'utf8'))
      expect(manifest.header).not.toMatch(/unsafe-eval|nonce-/)
      if (deferScripts) {
        const scriptPolicy = manifest.header.split(';').find(directive => directive.trimStart().startsWith('script-src '))
        expect(scriptPolicy).toContain('sha256-')
        expect(scriptPolicy).not.toContain("'self'")
      }
      const paths = Object.keys(manifest.pages)
      expect(paths.length).toBeGreaterThanOrEqual(2)
      const modules = new Set<string>()
      for (const path of paths) {
        const html = readFileSync(join(dir, path), 'utf8')
        new HTMLRewriter().on('script[src][defer][data-stx-externalized]', {
          element(element) {
            const file = element.getAttribute('src')
            if (!file?.startsWith('/_stx/modules.')) return
            const digest = createHash('sha256').update(readFileSync(join(dir, file))).digest('base64')
            expect(element.getAttribute('integrity')).toBe(`sha256-${digest}`)
            expect(manifest.header).toContain(`'sha256-${digest}'`)
            modules.add(file)
          },
        }).transform(html)
        expect(collectCspHashes(html)).toEqual(manifest.pages[path])
        for (const hash of manifest.pages[path].scripts) expect(manifest.header).toContain(hash)
        if (deferScripts && html.includes('grouped-first')) {
          expect(html.match(/\bdata-stx-factory-group\b/g)).toHaveLength(1)
          expect(html.match(/\bdata-stx-script-position\b/g) ?? []).toHaveLength(html.includes('positioned-first') ? 2 : 0)
        }
        if (output === 'ssg' && html.includes('built-lazy')) {
          const asset = html.match(/data-stx-src="(\/_stx\/islands\/[^"]+)"/)?.[1]
          expect(asset).toBeDefined()
          const chunk = readFileSync(join(dir, asset!), 'utf8')
          expect(chunk).toContain('deferredCountStarts')
          expect(html).not.toContain('deferredCountStarts')
          const integrity = `sha384-${createHash('sha384').update(chunk).digest('base64')}`
          expect(html).toContain(`data-stx-integrity="${integrity}"`)
          expect(manifest.header).toContain(`'${integrity}'`)
        }
      }
      if (deferScripts) expect(modules.size).toBeGreaterThan(0)
      else expect(modules.size).toBe(0)
      const page = await openBrowserPage({ name: 'built-csp-' + output, body: '', transformHtml: () => readFileSync(join(dir, 'index.html'), 'utf8'), headers: () => ({ 'Content-Security-Policy': manifest.header }), route: request => {
        const path = decodeURIComponent(new URL(request.url).pathname)
        const candidates = [join(dir, path), join(dir, path, 'index.html'), join(dir, path + '.html')]
        const file = candidates.find(file => existsSync(file) && statSync(file).isFile())
        if (path === '/') return undefined
        // Only generated local assets and pages are requested by this fixture.
        if (!file) return new Response('Missing artifact ' + path, { status: 404 })
        return new Response(Bun.file(file), { headers: { 'Content-Security-Policy': manifest.header } })
      }, ready: 'window.builtProbe && document.querySelector("#built-count")?.textContent === "1"' })
      try {
        const receipt = await page.json('return window.navigationReceipt')
        const counterValues = (first: number, second: number) =>
          `document.querySelector('#grouped-first')?.textContent === '${first}' && document.querySelector('#grouped-second')?.textContent === '${second}'`
        expect(await page.until(counterValues(3, 7))).toBe(true)
        expect(await page.json('return window.groupedSetups')).toBe(3)
        await page.run("window.layoutCounter = document.querySelector('#grouped-layout'); window.layoutCounter.click()")
        expect(await page.until("window.layoutCounter.textContent === '3'")).toBe(true)
        expect(await page.json(`return Array.from(document.querySelectorAll('output[id^="positioned-"]'), element => element.textContent)`)).toEqual(['positioned-first', 'positioned-second'])
        await page.run("document.querySelector('#grouped-first').click()")
        expect(await page.until(counterValues(4, 7))).toBe(true)
        await page.run("document.querySelector('a[href=\"/two\"]').click()")
        expect(await page.until('window.builtProbe.name === "two"')).toBe(true)
        expect(await page.until(counterValues(11, 20))).toBe(true)
        expect(await page.json('return window.groupedSetups')).toBe(5)
        expect(await page.json("return window.layoutCounter === document.querySelector('#grouped-layout') && window.layoutCounter.textContent === '3'")).toBe(true)
        await page.run("document.querySelector('#grouped-second').click()")
        expect(await page.until(counterValues(11, 21))).toBe(true)
        expect(await page.json('return window.deferredCountStarts ?? 0')).toBe(0)
        expect(await page.json('return performance.getEntriesByType("resource").some(entry => entry.name.includes("/_stx/islands/"))')).toBe(false)
        await page.run("document.querySelector('#built-lazy').click()")
        expect(await page.until('window.deferredCountStarts === 1 && document.querySelector("#built-lazy").textContent === "6"')).toBe(true)
        await page.run("document.querySelector('#built-add').click()")
        expect(await page.until('document.querySelector("#built-count").textContent === "3"')).toBe(true)
        await page.run("document.querySelector('a[href=\"/\"]').click()")
        expect(await page.until('window.builtProbe.name === "index"')).toBe(true)
        expect(await page.until(counterValues(3, 7))).toBe(true)
        expect(await page.json('return window.groupedSetups')).toBe(7)
        expect(await page.json("return window.layoutCounter === document.querySelector('#grouped-layout') && window.layoutCounter.textContent === '3'")).toBe(true)
        expect(await page.json('return window.buildErrors')).toEqual([])
        expect(await page.json('return window.navigationReceipt')).toBe(receipt)
      }
      finally { page.close() }
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90_000)
