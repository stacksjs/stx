import { afterAll, beforeAll, expect, it } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createTempDir } from '../../../stx/src/temp-dir'
import { openBrowserPage } from '../support/browser-page'

const root = createTempDir('stx-settings-initial-pane-')
const dist = join(root, 'dist')
const variants: Record<string, string> = {
  window: '',
  explicit: 'initialPane="channels"',
  invalid: 'initialPane="missing"',
  sheet: 'presentation="sheet"',
  explicitSheet: 'presentation="sheet" initialPane="channels"',
}

beforeAll(() => {
  for (const folder of ['layouts', 'pages', 'partials']) mkdirSync(join(root, folder))
  writeFileSync(join(root, 'stx.config.ts'), `export default { componentsDir: ${JSON.stringify(resolve(import.meta.dir, '../../src/ui'))} }`)
  for (const [name, attributes] of Object.entries(variants)) {
    writeFileSync(join(root, 'pages', `${name}.stx`), `<!doctype html><html><head><title>Settings</title></head><body>
      <script client>
        const pane = state('general')
        const heard = []
        window.probe = { pane, heard }
      </script>
      <SettingsWindow id="prefs" storageKey="initial" v-model:pane="pane" @pane="heard.push($event.id)" ${attributes}>
        <template #sidebar>
          <SettingsSidebarItem id="general" label="General" />
          <SettingsSidebarItem id="channels" label="Channels" />
        </template>
        <SettingsPane id="general" defer><p id="general-content">General loaded</p></SettingsPane>
        <SettingsPane id="channels" defer><p id="channels-content">Channels loaded</p></SettingsPane>
      </SettingsWindow>
    </body></html>`)
  }
  writeFileSync(join(root, 'build.ts'), `import { generateStaticSite } from ${JSON.stringify(resolve(import.meta.dir, '../../../stx/src/ssg.ts'))}
    const result = await generateStaticSite({ pagesDir: 'pages', outputDir: 'dist', cache: false, sitemap: false, robots: false })
    if (result.failedCount) process.exit(1)
  `)
  const build = Bun.spawnSync([process.execPath, 'run', 'build.ts'], { cwd: root })
  expect({ exit: build.exitCode, err: build.stderr.toString() }).toEqual({ exit: 0, err: '' })
}, 60_000)

afterAll(() => rmSync(root, { recursive: true, force: true }))

const cases = [
  { name: 'a deep link beats storage and a nonempty model', variant: 'window', query: 'channels', stored: 'general', expected: 'channels' },
  { name: 'a plain visit reopens the remembered pane', variant: 'window', query: '', stored: 'channels', expected: 'channels' },
  { name: 'an unknown deep link falls back to storage', variant: 'window', query: 'missing', stored: 'channels', expected: 'channels' },
  { name: 'an unknown deep link and stale storage fall back to the model', variant: 'window', query: 'missing', stored: 'removed', expected: 'general' },
  { name: 'an explicit initial pane beats both the URL and storage', variant: 'explicit', query: 'general', stored: 'general', expected: 'channels' },
  { name: 'an unknown explicit pane falls back to storage', variant: 'invalid', query: '', stored: 'channels', expected: 'channels' },
  { name: 'an embedded sheet ignores the page deep link', variant: 'sheet', query: 'channels', stored: 'general', expected: 'general' },
  { name: 'an embedded sheet accepts its own explicit initial pane', variant: 'explicitSheet', query: '', stored: 'general', expected: 'channels' },
]

for (const scenario of cases) {
  it(`${scenario.name}, loading only its first pane (#2312, #2293)`, async () => {
    const html = readFileSync(join(dist, `${scenario.variant}.html`), 'utf8')
    const assets = [...html.matchAll(/data-stx-fragment="([^"]+)"/g)].map(match => match[1]!)
    expect(assets).toHaveLength(2)
    const fetched: string[] = []
    const page = await openBrowserPage({
      name: 'settings-initial-pane', body: '',
      transformHtml: () => html.replace('<head>', `<head><script>
        history.replaceState(null, '', ${JSON.stringify(scenario.query ? `/?pane=${scenario.query}` : '/')});
        localStorage.setItem('stx:settings:initial', ${JSON.stringify(scenario.stored)});
      </script>`),
      ready: 'document.querySelector("#prefs")?.hasAttribute("data-settings-ready")',
      route(request) {
        const pathname = new URL(request.url).pathname
        if (assets.includes(pathname)) fetched.push(pathname)
        if (pathname !== '/' && existsSync(join(dist, pathname))) return new Response(Bun.file(join(dist, pathname)))
      },
    })
    try {
      expect(await page.json('return window.probe.heard')).toEqual([scenario.expected])
      expect(await page.until(`document.querySelector('#${scenario.expected}-content')`)).toBe(true)
      expect(fetched).toEqual([assets[scenario.expected === 'general' ? 0 : 1]!])
      expect(await page.json('return window.probe.pane()')).toBe(scenario.expected)
      expect(await page.json("return localStorage.getItem('stx:settings:initial')")).toBe(scenario.expected)
      const other = scenario.expected === 'general' ? 'channels' : 'general'
      await page.run(`document.querySelector('[data-settings-item="${other}"]').click()`)
      expect(await page.until(`window.probe.pane() === '${other}' && document.querySelector('#${other}-content')`)).toBe(true)
      expect(await page.json('return window.probe.heard')).toEqual([scenario.expected, other])
      expect(fetched).toHaveLength(2)
    }
    finally { page.close() }
  }, 30_000)
}
