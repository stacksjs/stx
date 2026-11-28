import { expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { EVENTS, openBrowserPage } from '../support/browser-page'

it('opens a remembered deferred pane, retries, and reveals settings found before their pane ships', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-settings-deferred-'))
  const src = resolve(import.meta.dir, '../../../stx/src')
  const componentDir = resolve(import.meta.dir, '../../src/ui')
  try {
    for (const folder of ['layouts', 'pages', 'partials'])
      mkdirSync(join(root, folder))
    writeFileSync(join(root, 'stx.config.ts'), `export default { componentsDir: ${JSON.stringify(componentDir)} }`)
    writeFileSync(join(root, 'pages/index.stx'), `<!doctype html><html><head><title>Settings</title></head><body>
      <script client>
        const count = state(0)
        if (!localStorage.getItem('stx:settings:test')) localStorage.setItem('stx:settings:test', 'audio')
      </script>
      <main>
        <SettingsWindow id="prefs" title="Preferences" storageKey="test" retryPane="Reintentar">
          <template #sidebar>
            <SettingsSidebarItem id="general" label="General" />
            <SettingsSidebarItem id="audio" label="Audio" />
            <SettingsSidebarItem id="data" label="Data" />
          </template>
          <SettingsPane id="general" active><p>Visible at first paint</p></SettingsPane>
          <SettingsPane id="audio" title="Audio" defer>
            <SettingsRow label="Volume" setting="volume"><input aria-label="Volume" type="range"></SettingsRow>
          </SettingsPane>
          <SettingsPane id="data" title="Data" defer>
            <SettingsRow label="Copy &amp; restore" setting="backup" keywords="backup snapshot">
              <button id="save" type="button" @click="count.update(previous => previous + 1)" aria-label="Create a snapshot">Save</button>
            </SettingsRow>
            <p data-private-pane-content x-text="count"></p>
          </SettingsPane>
        </SettingsWindow>
      </main>
    </body></html>`)
    writeFileSync(join(root, 'build.ts'), `import { generateStaticSite } from ${JSON.stringify(join(src, 'ssg.ts'))}
      const result = await generateStaticSite({ pagesDir: 'pages', outputDir: 'dist', cache: false, sitemap: false, robots: false })
      if (result.failedCount) process.exit(1)
    `)
    const build = Bun.spawnSync([process.execPath, 'run', 'build.ts'], { cwd: root })
    expect({ exit: build.exitCode, err: build.stderr.toString() }).toEqual({ exit: 0, err: '' })
    const dist = join(root, 'dist')
    const html = readFileSync(join(dist, 'index.html'), 'utf8')
    const assets = [...html.matchAll(/data-stx-fragment="([^"]+)"/g)].map(match => match[1])
    expect(assets).toHaveLength(2)
    expect(html).toContain('Visible at first paint')
    expect(html).not.toContain('data-private-pane-content')
    expect(html).not.toContain('Create a snapshot')
    expect(html).toContain('data-stx-fragment-metadata=')

    const fetched: string[] = []
    const page = await openBrowserPage({
      name: 'settings-deferred-browser',
      body: '',
      transformHtml: () => html,
      ready: 'document.querySelector("#prefs")?.hasAttribute("data-settings-ready")',
      route(request) {
        const path = new URL(request.url).pathname
        if (assets.includes(path)) {
          fetched.push(path)
          if (fetched.length === 1) return new Response(null, { status: 503 })
        }
        if (path !== '/' && existsSync(join(dist, path)))
          return new Response(Bun.file(join(dist, path)))
      },
    })
    try {
      expect(await page.until(`document.querySelector('[data-settings-pane=audio] button')?.textContent === 'Reintentar'`)).toBe(true)
      expect(await page.json(`return document.querySelector('[data-settings-item=audio]').getAttribute('aria-selected')`)).toBe('true')
      await page.run(`const retry = document.querySelector('[data-settings-pane=audio] button'); retry.focus(); retry.click()`)
      expect(await page.until(`document.querySelector('[data-settings-pane=audio] input[aria-label=Volume]')`)).toBe(true)
      expect(await page.json(`return document.activeElement.getAttribute('data-settings-pane')`)).toBe('audio')
      expect(fetched).toEqual([assets[0]!, assets[0]!])

      await page.run(`
        const input = document.querySelector('[data-settings-search-input]')
        input.focus()
        input.value = 'snapshot'
        input.dispatchEvent(new Event('input', { bubbles: true }))
      `)
      expect(await page.json(`return document.querySelector('[data-settings-result]')?.textContent`)).toContain('Copy & restore')
      expect(fetched).toHaveLength(2)
      await page.run(`${EVENTS}; press(document.activeElement, 'Enter')`)
      expect(await page.until(`document.querySelector('[data-setting=backup][data-highlight]')`)).toBe(true)
      expect(await page.json(`return document.querySelector('#save')?.getAttribute('aria-label')`)).toBe('Create a snapshot')
      await page.run(`document.querySelector('#save').click()`)
      expect(await page.until(`document.querySelector('[data-private-pane-content]')?.textContent === '1'`)).toBe(true)

      await page.run(`document.querySelector('[data-settings-back]').click()`)
      expect(await page.until(`document.querySelector('#prefs').getAttribute('data-pane') === 'audio'`)).toBe(true)
      await page.run(`document.querySelector('[data-settings-forward]').click()`)
      expect(await page.until(`document.querySelector('#prefs').getAttribute('data-pane') === 'data'`)).toBe(true)
      expect(fetched).toEqual([assets[0]!, assets[0]!, assets[1]!])
      expect(await page.json(`return localStorage.getItem('stx:settings:test')`)).toBe('data')
    }
    finally {
      page.close()
    }
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 90_000)
