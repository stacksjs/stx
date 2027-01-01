import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { minifyHtml as minifyOptimizerHtml } from '../../src/build-optimizer'
import { collapseInterTagWhitespace } from '../../src/html-minify'
import { generateStaticSite } from '../../src/ssg'
import { createTempDir } from '../../src/temp-dir'

const ORIGINAL_CWD = process.cwd()
const TMP = createTempDir('stx-minify-html-ws-')

afterAll(() => {
  process.chdir(ORIGINAL_CWD)
  fs.rmSync(TMP, { recursive: true, force: true })
})

beforeEach(() => {
  process.chdir(ORIGINAL_CWD)
})

describe('HTML minification inline whitespace preservation (#2385)', () => {
  it('preserves single spaces between adjacent inline/sibling elements while stripping structural block container edges', () => {
    expect(
      collapseInterTagWhitespace('<div>\n  <p>Hello</p>\n</div>'),
    ).toBe('<div><p>Hello</p></div>')

    expect(
      collapseInterTagWhitespace('<span class="tok-prompt">$</span> <span class="tok-cmd">curl</span> <span class="tok-num">$PHQ</span>/boards/1/cards'),
    ).toBe('<span class="tok-prompt">$</span> <span class="tok-cmd">curl</span> <span class="tok-num">$PHQ</span>/boards/1/cards')

    expect(
      collapseInterTagWhitespace('<div class="lead-group">\n  <h2>Where you work today.</h2>\n  <p>The browser, the Mac...</p>\n</div>'),
    ).toBe('<div class="lead-group"><h2>Where you work today.</h2> <p>The browser, the Mac...</p></div>')

    expect(
      collapseInterTagWhitespace('<!doctype html>\n<html>\n<head>\n  <meta charset="utf-8">\n  <title>Test</title>\n</head>\n<body>\n  <main>\n    <a href="/a">One</a>   <a href="/b">Two</a>\n  </main>\n</body>\n</html>'),
    ).toBe('<!doctype html><html><head><meta charset="utf-8"><title>Test</title></head><body><main><a href="/a">One</a> <a href="/b">Two</a></main></body></html>')
  })

  it('preserves inline spaces and <code> blocks in build-optimizer minifyHtml', () => {
    const snippet = `
      <div class="lead-group">
        <h2>Where you work today.</h2>
        <p>The browser, the Mac.</p>
      </div>
      <div>
        <span class="tok-prompt">$</span> <span class="tok-cmd">curl</span> <span class="tok-num">$PHQ</span>/boards/1/cards
      </div>
      <code class="wf-command"><span class="tok-flag">-H</span>   <span class="tok-str">"Authorization: Bearer token"</span></code>
    `
    const out = minifyOptimizerHtml(snippet)
    expect(out).toContain('<h2>Where you work today.</h2> <p>The browser, the Mac.</p>')
    expect(out).toContain('<span class="tok-prompt">$</span> <span class="tok-cmd">curl</span> <span class="tok-num">$PHQ</span>/boards/1/cards')
    expect(out).toContain('<code class="wf-command"><span class="tok-flag">-H</span>   <span class="tok-str">"Authorization: Bearer token"</span></code>')
  })

  it('preserves inline syntax-highlighted tokens, <code> whitespace, and display:inline heading+paragraph spacing in SSG dist output', async () => {
    const projectDir = path.join(TMP, 'projectshq-repro')
    const viewsDir = path.join(projectDir, 'resources/views')
    const outDir = path.join(projectDir, 'dist')
    fs.mkdirSync(viewsDir, { recursive: true })

    await Bun.write(
      path.join(viewsDir, 'index.stx'),
      `<!doctype html>
<html>
<head><title>ProjectsHQ</title></head>
<body>
  <div class="terminal">
    <span class="tok-prompt">$</span> <span class="tok-cmd">curl</span> <span class="tok-num">$PHQ</span>/boards/1/cards
  </div>
  <code class="wf-command"><span class="tok-flag">-H</span> <span class="tok-str">"Authorization: Bearer xxx"</span></code>
  <div class="lead-group">
    <h2>Where you work today.</h2>
    <p>The browser, the Mac, and the terminal.</p>
  </div>
</body>
</html>`,
    )

    process.chdir(projectDir)
    const res = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      sitemap: false,
      robots: false,
      cache: false,
      cleanOutput: true,
      minify: true,
    })

    expect(res.failedCount).toBe(0)
    const built = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8')
    expect(built).toContain('<span class="tok-prompt">$</span> <span class="tok-cmd">curl</span> <span class="tok-num">$PHQ</span>/boards/1/cards')
    expect(built).toContain('<code class="wf-command"><span class="tok-flag">-H</span> <span class="tok-str">"Authorization: Bearer xxx"</span></code>')
    expect(built).toContain('<h2>Where you work today.</h2> <p>The browser, the Mac, and the terminal.</p>')
  })
})
