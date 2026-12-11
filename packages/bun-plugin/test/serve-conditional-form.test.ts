import { expect, test } from 'bun:test'
import { WebView } from 'bun'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { freePort } from '../../stx/test-utils/test-port'

test('served delayed forms bind conditional component props', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-served-form-'))
  const port = freePort()
  const origin = `http://127.0.0.1:${port}`
  let server: ReturnType<typeof Bun.spawn> | undefined
  let browser: WebView | undefined
  try {
    mkdirSync(join(root, 'views'))
    mkdirSync(join(root, 'components'))
    writeFileSync(join(root, 'stx.config.ts'), 'export default { componentsDir: "components", cache: true }')
    writeFileSync(join(root, 'components/Tile.stx'), '<article><slot /></article>')
    writeFileSync(join(root, 'components/FormFields.stx'), `<script client>
const fields = useReactiveProp('fields', [])
</script>
<div><div :for="field in fields()"><FormInput :if="field.visible" :name="field.name" /></div></div>`)
    writeFileSync(join(root, 'components/FormInput.stx'), `<script client>
const name = useReactiveProp('name', '')
</script>
<div><input :name="name()" :aria-label="name()" /></div>`)
    writeFileSync(join(root, 'components/ActionButton.stx'), `<script client>
const disabled = useReactiveProp('disabled', false)
const type = useReactiveProp('type', 'button')
</script>
<button :type="type()" :disabled="disabled()"><slot /></button>`)
    writeFileSync(join(root, 'components/Editor.stx'), `<script client>
const current = state(null)
const mode = state('fields')
const dirty = state(false)
const dnsFile = derived(() => current()?.id === 'dns')
window.loadConfig = () => current.set({ id: 'app', fields: [{ name: 'name', visible: true }] })
window.markDirty = () => dirty.set(true)
</script>
<div :if="current()">
  <form>
    <Tile><FormFields :fields="current()?.fields ?? []" /></Tile>
    <ActionButton :if="dirty() && (!dnsFile() || mode() === 'source')">Revert</ActionButton>
    <ActionButton :if="!dnsFile() || mode() === 'source'" type="submit" :disabled="!dirty()">Save changes</ActionButton>
  </form>
</div>`)
    writeFileSync(join(root, 'views/index.stx'), '<!doctype html><html><head></head><body><main data-stx-content><Editor /></main></body></html>')
    writeFileSync(join(root, 'driver.ts'), `import { serve } from ${JSON.stringify(resolve(import.meta.dir, '../src/serve.ts'))}
await serve({ patterns: ['views'], port: ${port}, open: false, imageWarmup: false, renderCache: true })
`)
    server = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'ignore', stderr: 'inherit' })
    let document = ''
    for (let attempt = 0; attempt < 200; attempt++) {
      const response = await fetch(origin).catch(() => null)
      if (response?.ok) {
        document = await response.text()
        break
      }
      await Bun.sleep(25)
    }
    expect(document).toContain('data-stx-csp')
    browser = new WebView({ headless: true, backend: { type: 'chrome', url: false } })
    await browser.navigate(origin)
    const until = async (expression: string) => {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (await browser!.evaluate(`Boolean(${expression})`))
          return true
        await Bun.sleep(25)
      }
      return false
    }

    expect(await until('window.loadConfig')).toBe(true)
    await browser.evaluate('window.loadConfig()')
    expect(await until('document.querySelector("form input")?.getAttribute("name") === "name"')).toBe(true)
    expect(await browser.evaluate('document.querySelector("form button[type=submit]")?.disabled')).toBe(true)
    await browser.evaluate('window.markDirty()')
    expect(await until('document.querySelector("form button[type=submit]")?.disabled === false')).toBe(true)
  }
  finally {
    browser?.close()
    server?.kill()
    if (server) await server.exited
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
