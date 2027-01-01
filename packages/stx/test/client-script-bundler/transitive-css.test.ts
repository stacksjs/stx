import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bundleClientScript } from '../../src/client-script-bundler'
import { renderTemplate } from '../../src/render'
import { ProductionBuild } from '../../src/production-build'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('transitive CSS collection in client script bundler', () => {
  it('captures transitive CSS from imported modules across cold, memo, disk-cache, and invalidation passes', async () => {
    const dir = makeTempDir('stx-transitive-css-')
    const cacheDir = path.join(dir, 'cache')
    const cssPath = path.join(dir, 'map.css')
    const helperPath = path.join(dir, 'map-helper.ts')
    const templatePath = path.join(dir, 'page.stx')

    fs.writeFileSync(cssPath, '.ts-map-canvas { background: #123456; }\n')
    fs.writeFileSync(helperPath, `import './map.css'\nexport function mapLabel() { return 'ready' }\n`)
    const script = `import { mapLabel } from './map-helper'\nconst label = mapLabel()`

    // 1. Cold build
    const coldCss: string[] = []
    const coldInputs: string[] = []
    const bundled = await bundleClientScript(script, templatePath, {
      projectRoot: dir,
      cacheDir,
      externalizeUserModules: false,
      collectCss: coldCss,
      collectInputs: coldInputs,
    })
    expect(bundled).toContain('ready')
    expect(coldCss.length).toBe(1)
    expect(coldCss[0]).toContain('.ts-map-canvas')
    expect(coldCss[0]).toContain('#123456')
    expect(coldInputs.some(file => file.endsWith('map.css'))).toBe(true)

    // 2. Memo hit returns the same transitive CSS
    const memoCss: string[] = []
    await bundleClientScript(script, templatePath, {
      projectRoot: dir,
      cacheDir,
      externalizeUserModules: false,
      collectCss: memoCss,
    })
    expect(memoCss).toEqual(coldCss)

    // 3. Edit the CSS file -> cache invalidates and emits updated CSS
    await Bun.sleep(15)
    fs.writeFileSync(cssPath, '.ts-map-canvas { background: #abcdef; }\n')
    const updatedCss: string[] = []
    await bundleClientScript(script, templatePath, {
      projectRoot: dir,
      cacheDir,
      externalizeUserModules: false,
      collectCss: updatedCss,
    })
    expect(updatedCss.length).toBe(1)
    expect(updatedCss[0]).toContain('#abcdef')
    expect(updatedCss[0]).not.toContain('#123456')
  })

  it('emits transitive CSS as a vendor style tag during full template rendering through the module registry', async () => {
    const dir = makeTempDir('stx-transitive-render-')
    const cssPath = path.join(dir, 'widget.css')
    const helperPath = path.join(dir, 'widget.ts')
    const pagePath = path.join(dir, 'index.stx')

    fs.writeFileSync(cssPath, '.vendor-widget-box { border: 2px solid #22c55e; }\n')
    fs.writeFileSync(helperPath, `import './widget.css'\nexport function widgetName() { return 'MapWidget' }\n`)
    fs.writeFileSync(pagePath, `<!DOCTYPE html>
<html>
<head><title>Map</title></head>
<body>
  <div class="vendor-widget-box">Hello</div>
  <script client>
    import { widgetName } from './widget'
    const name = widgetName()
  </script>
</body>
</html>`)

    const html = await renderTemplate(pagePath, { injectCSS: true })
    expect(html).toContain('data-stx-vendor=')
    expect(html).toContain('@layer vendor')
    expect(html).toContain('.vendor-widget-box')
    expect(html).toContain('#22c55e')
    expect(html).toContain('data-stx-modules')
  })

  it('deduplicates identical inline vendor styles in ProductionBuilder CSS asset output', async () => {
    const dir = makeTempDir('stx-prod-dedupe-css-')
    const outDir = path.join(dir, 'dist')
    const htmlFile = path.join(dir, 'index.html')
    const vendorCss = '@layer vendor {\n.dup-rule { color: teal; }\n}'
    fs.writeFileSync(htmlFile, `<!DOCTYPE html><html><head><style data-stx-vendor="a">${vendorCss}</style><style data-stx-vendor="b">${vendorCss}</style></head><body>Hi</body></html>`)

    const builder = new ProductionBuild({
      outDir,
      entry: [htmlFile],
      publicPath: '/',
      minify: false,
    })
    const result = await builder.build()
    const cssOutput = result.outputs.find(o => o.type === 'css')
    expect(cssOutput).toBeDefined()
    const emitted = await Bun.file(cssOutput!.path).text()
    expect(emitted.match(/\.dup-rule/g)?.length).toBe(1)
  })

  it('declares @layer tc-base, vendor and places vendor styles after app and generated stylesheets (#2404)', async () => {
    const dir = makeTempDir('stx-vendor-layer-order-')
    const cssPath = path.join(dir, 'ts-maps.css')
    const helperPath = path.join(dir, 'maps-entry.ts')
    const pagePath = path.join(dir, 'index.stx')

    fs.writeFileSync(cssPath, '.tsmap-control-attribution a:hover { text-decoration: underline; }\n')
    fs.writeFileSync(helperPath, `import './ts-maps.css'\nexport function bootMap() { return 'ok' }\n`)
    fs.writeFileSync(pagePath, `<!DOCTYPE html>
<html>
<head>
  <title>Maps</title>
  <script>window.__boot = true</script>
  <link rel="stylesheet" href="/tokens.css">
  <style data-app-layers>@layer tc-base, app, vendor;</style>
</head>
<body>
  <div class="p-4 text-sm">{{ status() }}</div>
  <script client>
    import { bootMap } from './maps-entry'
    const status = state(bootMap())
  </script>
</body>
</html>`)

    const html = await renderTemplate(pagePath, { injectCSS: true })
    const headClose = html.indexOf('</head>')
    const head = html.slice(0, headClose)
    const appLinkAt = head.indexOf('href="/tokens.css"')
    const appLayerAt = head.indexOf('data-app-layers')
    const generatedAt = head.indexOf('data-css="generated"')
    const vendorAt = head.indexOf('data-stx-vendor=')

    expect(appLinkAt).toBeGreaterThan(-1)
    expect(appLayerAt).toBeGreaterThan(appLinkAt)
    expect(generatedAt).toBeGreaterThan(appLayerAt)
    expect(vendorAt).toBeGreaterThan(generatedAt)
    expect(head).toContain('@layer tc-base, vendor;\n@layer vendor {')
  })
})
