import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { resetCssCache, scanCssContentGlobs } from '../../src/dev-server/ts-css'
import { generateStaticSite } from '../../src/ssg'
import { createTempDir } from '../../src/temp-dir'

const ORIGINAL_CWD = process.cwd()
const TMP = createTempDir('stx-ssg-content-globs-')

afterAll(() => {
  process.chdir(ORIGINAL_CWD)
  resetCssCache()
  fs.rmSync(TMP, { recursive: true, force: true })
})

beforeEach(() => {
  process.chdir(ORIGINAL_CWD)
  resetCssCache()
})

function collectBuiltCss(outDir: string): string {
  const parts: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      }
      else if (entry.name.endsWith('.css')) {
        parts.push(fs.readFileSync(full, 'utf8'))
      }
      else if (entry.name.endsWith('.html')) {
        const html = fs.readFileSync(full, 'utf8')
        for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
          parts.push(m[1]!)
      }
    }
  }
  walk(outDir)
  return parts.join('\n')
}

describe('SSG Crosswind content glob scanning (#2369)', () => {
  it('emits CSS rules for utilities in unrendered @if branches, dynamic routes without getStaticPaths, and layouts matched by config/css.ts content globs', async () => {
    const projectDir = path.join(TMP, 'statushq-repro')
    const viewsDir = path.join(projectDir, 'resources/views')
    const statusDir = path.join(viewsDir, 'status')
    const layoutsDir = path.join(projectDir, 'resources/layouts')
    const ignoredDir = path.join(projectDir, 'resources/ignored')
    const configDir = path.join(projectDir, 'config')
    const outDir = path.join(projectDir, 'dist')
    const cacheDir = path.join(projectDir, '.stx/cache')

    fs.mkdirSync(statusDir, { recursive: true })
    fs.mkdirSync(layoutsDir, { recursive: true })
    fs.mkdirSync(ignoredDir, { recursive: true })
    fs.mkdirSync(configDir, { recursive: true })

    // Crosswind/ts-css config declaring content globs (including a negation glob)
    await Bun.write(
      path.join(configDir, 'css.ts'),
      `export default {
  content: [
    './resources/**/*.{stx,html}',
    '!./resources/ignored/**',
  ],
}\n`,
    )

    // 1. Rendered index page with a build-time false @if branch and a runtime-rendered class
    await Bun.write(
      path.join(viewsDir, 'index.stx'),
      `<script server>
export const hostAccessGated = false
export const dynamicClass = 'p-' + '4'
</script>
<!doctype html>
<html>
<head><title>Status</title></head>
<body>
  <main class="{{ dynamicClass }}">
    <h1 class="text-lg">Operational</h1>
    @if (hostAccessGated)
      <section class="py-16 max-w-3xl hover:text-gray-900">Gated content</section>
    @endif
  </main>
</body>
</html>`,
    )

    // 2. Second rendered page so shareGeneratedCss runs
    await Bun.write(
      path.join(viewsDir, 'about.stx'),
      `<!doctype html>
<html>
<head><title>About</title></head>
<body><main class="text-lg">About</main></body>
</html>`,
    )

    // 3. Dynamic route with NO getStaticPaths (not rendered during SSG)
    await Bun.write(
      path.join(statusDir, '[slug].stx'),
      `<div class="py-24 tracking-wide uppercase space-y-6 min-h-screen">Dynamic status page</div>`,
    )

    // 4. Layout only referenced by the dynamic route
    await Bun.write(
      path.join(layoutsDir, 'status.stx'),
      `<header class="text-2xl">Status Header</header>`,
    )

    // 5. Excluded file matching the negation glob
    await Bun.write(
      path.join(ignoredDir, 'fixture.stx'),
      `<div class="tracking-widest">Excluded fixture</div>`,
    )

    process.chdir(projectDir)

    const scan = await scanCssContentGlobs(projectDir, { excludeDirs: [outDir] })
    expect(scan).not.toBeNull()
    expect(scan!.files).toBe(4)
    expect(scan!.classes).toContain('py-16')
    expect(scan!.classes).toContain('py-24')
    expect(scan!.classes).toContain('max-w-3xl')
    expect(scan!.classes).toContain('tracking-wide')
    expect(scan!.classes).toContain('uppercase')
    expect(scan!.classes).toContain('text-2xl')
    expect(scan!.classes).toContain('space-y-6')
    expect(scan!.classes).toContain('hover:text-gray-900')
    expect(scan!.classes).toContain('min-h-screen')
    expect(scan!.classes).not.toContain('tracking-widest')

    const result = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      cacheDir,
      sitemap: false,
      robots: false,
      cache: true,
      cleanOutput: true,
    })

    expect(result.successCount).toBe(2)
    expect(result.failedCount).toBe(0)

    const allCss = collectBuiltCss(outDir)
    // Unrendered @if branch utilities
    expect(allCss).toContain('.py-16')
    expect(allCss).toContain('.max-w-3xl')
    expect(allCss).toContain('.hover\\:text-gray-900')
    // Dynamic route without getStaticPaths utilities
    expect(allCss).toContain('.py-24')
    expect(allCss).toContain('.tracking-wide')
    expect(allCss).toContain('.uppercase')
    expect(allCss).toContain('.space-y-6')
    expect(allCss).toContain('.min-h-screen')
    // Layout only used by dynamic route
    expect(allCss).toContain('.text-2xl')
    // Runtime-constructed class from rendered HTML still unioned in
    expect(allCss).toContain('.p-4')
    // Negated file class was not included
    expect(allCss).not.toContain('.tracking-widest')

    // Unchanged rebuild hits the cache for static pages (`about.stx`; `index.stx` has `<script server>`)
    const second = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      cacheDir,
      sitemap: false,
      robots: false,
      cache: true,
      cleanOutput: false,
    })
    expect(second.cachedCount).toBe(1)

    // Adding a new utility class in an unrendered content-glob file invalidates the cache
    await Bun.write(
      path.join(statusDir, '[slug].stx'),
      `<div class="py-24 tracking-wide uppercase space-y-6 min-h-screen py-32">Dynamic status page</div>`,
    )
    const third = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      cacheDir,
      sitemap: false,
      robots: false,
      cache: true,
      cleanOutput: false,
    })
    expect(third.cachedCount).toBe(0)
    expect(collectBuiltCss(outDir)).toContain('.py-32')
  })
})
