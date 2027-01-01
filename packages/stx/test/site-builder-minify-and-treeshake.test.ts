import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildStaticSite } from '../src/site-builder/build'

const tempDirs: string[] = []
const originalCwd = process.cwd()

afterEach(() => {
  process.chdir(originalCwd)
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('buildStaticSite: minification and module tree-shaking', () => {
  it('minifies client scripts and tree-shakes unused module exports on single-page builds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stx-site-minify-'))
    tempDirs.push(dir)
    mkdirSync(join(dir, 'views'), { recursive: true })
    mkdirSync(join(dir, 'lib'), { recursive: true })

    writeFileSync(join(dir, 'lib', 'helpers.ts'), [
      'export function usedHelper(x: number): number {',
      '  // COMMENT_THAT_MUST_BE_MINIFIED_AWAY',
      '  return x + 1',
      '}',
      'export function UNUSED_TREESHAKE_MARKER_EXPORT(): string {',
      '  return "THIS_UNUSED_PAYLOAD_SHOULD_NOT_BE_BUNDLED_987654321"',
      '}',
    ].join('\n'))

    writeFileSync(join(dir, 'views', 'index.stx'), `<!DOCTYPE html>
<html>
<head><title>Minify Test</title></head>
<body>
  <div :text="count()"></div>
  <script client>
    import { usedHelper } from '../lib/helpers'
    // CLIENT_COMMENT_SHOULD_BE_STRIPPED
    const count = state(usedHelper(41))
  </script>
</body>
</html>
`)

    process.chdir(dir)
    await buildStaticSite({
      name: 'Minify Test',
      url: 'https://example.com',
      pagesDir: 'views',
      outDir: 'dist',
      spa: false,
      sitemap: false,
      robots: false,
    })

    const html = readFileSync(join(dir, 'dist', 'index.html'), 'utf8')
    expect(html).toContain('usedHelper')
    expect(html).not.toContain('UNUSED_TREESHAKE_MARKER_EXPORT')
    expect(html).not.toContain('THIS_UNUSED_PAYLOAD_SHOULD_NOT_BE_BUNDLED_987654321')
    expect(html).not.toContain('COMMENT_THAT_MUST_BE_MINIFIED_AWAY')
    expect(html).not.toContain('CLIENT_COMMENT_SHOULD_BE_STRIPPED')
    expect(html).not.toContain('data-stx-router')
  })
})
