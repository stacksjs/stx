/**
 * Regression tests for stacksjs/stx#2390:
 * An included partial must allocate a single scope id per @include so its
 * setup module(s) always look up the exact `data-stx-scope` id stamped onto
 * the rendered HTML root element.
 */
import { WebView } from 'bun'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { deferScripts } from '../../src/build-defer-scripts'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'
import { createBrowserFixture, isolatedBrowserBackend } from '../../test-utils/browser-fixture'

let dir = ''

beforeAll(async () => {
  dir = createTempDir('stx-partial-single-scope-')
  const partials: Record<string, string> = {
    'AppNavTwoScripts.stx': `<header>
  <button id="theme-toggle" @click="toggleTheme()" :aria-pressed="isDark()">{{ themeLabel() }}</button>
  <span id="extra-label">{{ extraLabel() }}</span>
</header>
<script client>
  const cm = useColorMode()
  const isDark = state(cm.isDark)
  cm.subscribe((mode) => isDark.set(mode === 'dark'))
  const themeLabel = derived(() => isDark() ? 'dark' : 'light')
  function toggleTheme() { cm.toggle() }
</script>
<script client>
  const extraLabel = state('ready')
</script>
`,
    'AppNavWithSrc.stx': `<header>
  <button id="theme-toggle" @click="toggleTheme()" :aria-pressed="isDark()">{{ themeLabel() }}</button>
</header>
<script client>
  const cm = useColorMode()
  const isDark = state(cm.isDark)
  cm.subscribe((mode) => isDark.set(mode === 'dark'))
  const themeLabel = derived(() => isDark() ? 'dark' : 'light')
  function toggleTheme() { cm.toggle() }
</script>
<script src="/external-helper.js"></script>
`,
    'AppNavWithCommentScript.stx': `<header>
  <button id="theme-toggle" @click="toggleTheme()" :aria-pressed="isDark()">{{ themeLabel() }}</button>
</header>
<script client>
  const cm = useColorMode()
  const isDark = state(cm.isDark)
  cm.subscribe((mode) => isDark.set(mode === 'dark'))
  const themeLabel = derived(() => isDark() ? 'dark' : 'light')
  function toggleTheme() { cm.toggle() }
</script>
<!-- <script>console.log('commented out')</script> -->
`,
  }
  for (const [name, source] of Object.entries(partials))
    await Bun.write(path.join(dir, 'partials', name), source)
})

afterAll(async () => {
  if (dir)
    await rm(dir, { recursive: true, force: true })
})

async function renderPartial(name: string): Promise<string> {
  const pageFile = path.join(dir, 'dashboard.stx')
  return processDirectives(
    `<!doctype html><html><head><meta charset="utf-8"><title>Dashboard</title></head><body>@include('${name}')<main>Dashboard</main></body></html>`,
    { __filename: pageFile },
    pageFile,
    { partialsDir: path.join(dir, 'partials') } as any,
    new Set<string>(),
  )
}

function headerScopeIds(html: string): string[] {
  return [...html.matchAll(/<header\b[^>]*\bdata-stx-scope="([^"]+)"/g)].map(m => m[1])
}

function querySelectorScopeIds(source: string): string[] {
  return [...source.matchAll(/querySelector\('\[data-stx-scope="([^"]+)"\]'\)/g)].map(m => m[1])
}

describe('included partial single scope id (#2390)', () => {
  it('uses one scope id across multiple client scripts in the same partial', async () => {
    const html = await renderPartial('AppNavTwoScripts')
    const roots = headerScopeIds(html)
    const queried = querySelectorScopeIds(html)
    expect(roots).toHaveLength(1)
    expect(queried).toEqual([roots[0], roots[0]])
  })

  it('keeps external <script src> verbatim without bumping or wrapping the partial scope id', async () => {
    const html = await renderPartial('AppNavWithSrc')
    const roots = headerScopeIds(html)
    const queried = querySelectorScopeIds(html)
    expect(roots).toHaveLength(1)
    expect(queried).toEqual([roots[0]])
    expect(html).toContain('<script src="/external-helper.js"></script>')
    expect(html).not.toMatch(/<script[^>]*data-stx-scoped[^>]*src="\/external-helper\.js"/)
  })

  it('ignores <script> inside HTML comments when allocating the partial scope id', async () => {
    const html = await renderPartial('AppNavWithCommentScript')
    const roots = headerScopeIds(html)
    const queried = querySelectorScopeIds(html)
    expect(roots).toHaveLength(1)
    expect(queried).toEqual([roots[0]])
  })

  it('matches externalized deferScripts setup modules and hydrates @click and :aria-pressed in browser', async () => {
    const rendered = await renderPartial('AppNavTwoScripts')
    const deferred = deferScripts(rendered)
    const roots = headerScopeIds(deferred.html)
    expect(roots).toHaveLength(1)

    const setupAssets = deferred.assets.filter(a => a.contents.includes('data-stx-scope='))
    expect(setupAssets.length).toBeGreaterThanOrEqual(2)
    for (const asset of setupAssets) {
      expect(querySelectorScopeIds(asset.contents)).toEqual([roots[0]])
    }

    const assetMap = new Map(deferred.assets.map(a => [`/_stx/${a.filename}`, a.contents]))
    const fixture = createBrowserFixture({
      overallTimeoutMs: 20_000,
      assertionTimeoutMs: 5000,
      createServer: () => Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
          const { pathname } = new URL(request.url)
          if (pathname === '/')
            return new Response(deferred.html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
          if (assetMap.has(pathname))
            return new Response(assetMap.get(pathname)!, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
          return new Response('not found', { status: 404 })
        },
      }),
      createView: () => new WebView({ headless: true, backend: isolatedBrowserBackend(process.platform, 'chrome') }),
    })

    try {
      await fixture.view.navigate(`${fixture.url}`)
      expect(await fixture.waitFor('document.getElementById("extra-label")?.textContent === "ready"', Boolean)).toBe(true)

      const initial = await fixture.view.evaluate(`({
        label: document.getElementById("theme-toggle")?.textContent,
        ariaPressed: document.getElementById("theme-toggle")?.getAttribute("aria-pressed"),
        rawClick: document.getElementById("theme-toggle")?.hasAttribute("@click"),
        rawAria: document.getElementById("theme-toggle")?.hasAttribute(":aria-pressed"),
        extra: document.getElementById("extra-label")?.textContent,
      })`)
      expect(initial.rawClick).toBe(false)
      expect(initial.rawAria).toBe(false)
      expect(initial.extra).toBe('ready')
      expect(['light', 'dark']).toContain(initial.label)

      const expectedAfter = initial.label === 'dark' ? 'light' : 'dark'
      await fixture.view.evaluate('document.getElementById("theme-toggle").click()')
      expect(await fixture.waitFor(`document.getElementById("theme-toggle")?.textContent === "${expectedAfter}"`, Boolean)).toBe(true)
      const ariaAfter = await fixture.view.evaluate('document.getElementById("theme-toggle")?.getAttribute("aria-pressed")')
      expect(ariaAfter).toBe(expectedAfter === 'dark' ? 'true' : 'false')
    }
    finally {
      fixture.close()
    }
  }, 25_000)
})
