import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderTemplate } from '../../src/render'

/**
 * A `<script>` that uses signals is merged into the page's setup function, a
 * different path from a plain client script. A stylesheet it imports, directly
 * or from a package, must still reach the page: a map whose stylesheet is
 * dropped renders its panes unpositioned.
 */

const tempDirs: string[] = []

function project(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-signal-css-'))
  tempDirs.push(dir)
  // A package that ships a stylesheet at a subpath export, as ts-maps does.
  const pkg = path.join(dir, 'node_modules', 'map-kit')
  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: 'map-kit',
    version: '1.0.0',
    type: 'module',
    exports: { '.': './index.js', './styles.css': './dist/styles.css' },
  }))
  fs.mkdirSync(path.join(pkg, 'dist'))
  fs.writeFileSync(path.join(pkg, 'dist', 'styles.css'), '.map-kit-pane { position: absolute; }\n')
  fs.writeFileSync(path.join(pkg, 'index.js'), 'export function mapName() { return \'kit\' }\n')
  fs.writeFileSync(path.join(dir, 'local.css'), '.local-sheet { color: #0f766e; }\n')
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0)
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('stylesheets imported by a signal script', () => {
  it('puts a package stylesheet and a relative one on the page, once each', async () => {
    const dir = project()
    const page = path.join(dir, 'index.stx')
    fs.writeFileSync(page, `<!DOCTYPE html>
<html>
<head><title>Map</title></head>
<body>
  <p>{{ label }}</p>
  <script client>
    import 'map-kit/styles.css'
    import './local.css'
    const label = state('kit')
  </script>
</body>
</html>`)

    const html = await renderTemplate(page)
    expect(html).toContain('.map-kit-pane')
    expect(html).toContain('.local-sheet')
    expect(html.match(/\.map-kit-pane/g)).toHaveLength(1)
    // Neither import survives into the setup script, where it is a syntax error.
    expect(html).not.toMatch(/import\s+['"]map-kit\/styles\.css['"]/)
    expect(html).not.toMatch(/import\s+['"]\.\/local\.css['"]/)
  })

  it('puts the stylesheet a component\'s signal script imports on the page that uses it', async () => {
    const dir = project()
    fs.mkdirSync(path.join(dir, 'components'))
    fs.writeFileSync(path.join(dir, 'components', 'MapBox.stx'), `<div class="map-kit-pane">{{ name }}</div>
<script client>
  import 'map-kit/styles.css'
  const name = state('kit')
</script>`)
    const page = path.join(dir, 'index.stx')
    fs.writeFileSync(page, `<!DOCTYPE html>
<html>
<head><title>Map</title></head>
<body>
  <MapBox />
</body>
</html>`)

    const html = await renderTemplate(page, { componentsDir: path.join(dir, 'components') } as never)
    expect(html).toContain('.map-kit-pane { position: absolute')
    expect(html).not.toMatch(/import\s+['"]map-kit\/styles\.css['"]/)
  })
})
