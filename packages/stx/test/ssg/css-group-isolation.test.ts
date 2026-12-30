import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { resetCssCache } from '../../src/dev-server/ts-css'
import { generateStaticSite } from '../../src/ssg'
import { createTempDir } from '../../src/temp-dir'

const ORIGINAL_CWD = process.cwd()
const ORIGINAL_NODE_ENV = process.env.NODE_ENV
const TMP = createTempDir('stx-ssg-css-group-isolation-')

afterAll(() => {
  process.chdir(ORIGINAL_CWD)
  if (ORIGINAL_NODE_ENV === undefined)
    delete process.env.NODE_ENV
  else
    process.env.NODE_ENV = ORIGINAL_NODE_ENV
  resetCssCache()
  fs.rmSync(TMP, { recursive: true, force: true })
})

beforeEach(() => {
  process.chdir(ORIGINAL_CWD)
  resetCssCache()
})

function readPageCss(outDir: string, htmlFile: string): { css: string, hrefs: string[], rawFiles: string[] } {
  const html = fs.readFileSync(path.join(outDir, htmlFile), 'utf8')
  const parts: string[] = []
  const hrefs: string[] = []
  const rawFiles: string[] = []

  for (const m of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>|<link\b[^>]*href="([^"]+)"[^>]*rel="stylesheet"[^>]*>/gi)) {
    const href = m[1] ?? m[2]
    if (!href)
      continue
    hrefs.push(href)
    const rel = href.replace(/^\//, '')
    const full = path.join(outDir, rel)
    if (fs.existsSync(full)) {
      const text = fs.readFileSync(full, 'utf8')
      rawFiles.push(text)
      parts.push(text)
    }
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
    parts.push(m[1]!)

  return { css: parts.join('\n'), hrefs, rawFiles }
}

function writeFakeIconifyPack(projectDir: string): void {
  const packDir = path.join(projectDir, 'node_modules/@iconify-json/postlineicons')
  fs.mkdirSync(packDir, { recursive: true })
  fs.writeFileSync(
    path.join(packDir, 'icons.json'),
    JSON.stringify({
      prefix: 'postlineicons',
      width: 24,
      height: 24,
      icons: {
        'composer-pen': { body: '<path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75z"/>' },
        'workspace-gear': { body: '<circle cx="12" cy="12" r="4" fill="currentColor"/>' },
        'server-stack': { body: '<rect x="2" y="4" width="20" height="6" fill="currentColor"/>' },
        'building-hero': { body: '<rect x="4" y="2" width="16" height="20" fill="currentColor"/>' },
        'github-mark': { body: '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20a10 10 0 0 0 0-20z"/>' },
        'lock-auth': { body: '<rect x="5" y="11" width="14" height="10" fill="currentColor"/>' },
      },
    }),
  )
}

describe('SSG CSS group isolation and shared sheet minification (#2381)', () => {
  it('keeps stx-css-group bundles and standalone pages isolated while preserving per-page unrendered @if branches and group-scoped dynamic routes', async () => {
    const projectDir = path.join(TMP, 'postline-shaped')
    const viewsDir = path.join(projectDir, 'resources/views')
    const campaignsDir = path.join(viewsDir, 'campaigns')
    const layoutsDir = path.join(projectDir, 'resources/layouts')
    const workspaceComponentsDir = path.join(projectDir, 'resources/components/workspace')
    const marketingComponentsDir = path.join(projectDir, 'resources/components/marketing')
    const ignoredDir = path.join(projectDir, 'resources/ignored')
    const configDir = path.join(projectDir, 'config')
    const outDir = path.join(projectDir, 'dist')
    const cacheDir = path.join(projectDir, '.stx/cache')

    fs.mkdirSync(campaignsDir, { recursive: true })
    fs.mkdirSync(layoutsDir, { recursive: true })
    fs.mkdirSync(workspaceComponentsDir, { recursive: true })
    fs.mkdirSync(marketingComponentsDir, { recursive: true })
    fs.mkdirSync(ignoredDir, { recursive: true })
    fs.mkdirSync(configDir, { recursive: true })
    writeFakeIconifyPack(projectDir)

    await Bun.write(
      path.join(configDir, 'css.ts'),
      `export default {
  content: [
    './resources/views/**/*.stx',
    './resources/components/**/*.{stx,ts}',
    './resources/layouts/**/*.stx',
    '!./resources/ignored/**',
  ],
}\n`,
    )

    // Layouts defining two separate named CSS groups
    await Bun.write(
      path.join(layoutsDir, 'app.stx'),
      `<!doctype html>
<html>
<head>
  <meta name="stx-css-group" content="postline-workspace" data-stx-bundle-styles>
  <title>Workspace</title>
</head>
<body class="bg-slate-50 text-slate-900">
  @yield('content')
</body>
</html>`,
    )

    await Bun.write(
      path.join(layoutsDir, 'marketing.stx'),
      `<!doctype html>
<html>
<head>
  <meta name="stx-css-group" content="postline-marketing" data-stx-bundle-styles>
  <title>Marketing</title>
</head>
<body class="bg-white text-neutral-900">
  @yield('content')
</body>
</html>`,
    )

    // Workspace component referenced ONLY inside a build-time false @if branch
    await Bun.write(
      path.join(workspaceComponentsDir, 'WorkspaceUpgradeModal.stx'),
      `<div class="bg-emerald-50 border-emerald-200"><span class="i-postlineicons-composer-pen"></span>Upgrade</div>`,
    )

    // Marketing component with marketing-only icons and utilities
    await Bun.write(
      path.join(marketingComponentsDir, 'MarketingHero.stx'),
      `<section class="pt-36 max-w-7xl">
  <span class="i-postlineicons-server-stack"></span>
  <span class="i-postlineicons-building-hero"></span>
  <span class="i-postlineicons-github-mark"></span>
</section>`,
    )

    // Unused orphan marketing component matched by config/css.ts content globs
    await Bun.write(
      path.join(marketingComponentsDir, 'LegacyBanner.stx'),
      `<aside class="pt-44"><span class="i-postlineicons-github-mark"></span>Legacy</aside>`,
    )

    // Excluded file matching negation glob
    await Bun.write(
      path.join(ignoredDir, 'fixture.stx'),
      `<div class="tracking-widest">Ignored</div>`,
    )

    // Workspace pages (group: postline-workspace)
    await Bun.write(
      path.join(viewsDir, 'composer.stx'),
      `<script server>
export const showUpgrade = false
</script>
@extends('layouts/app')
@section('content')
  <main class="p-4 flex gap-3">
    <span class="i-postlineicons-workspace-gear"></span>
    @if (showUpgrade)
      <WorkspaceUpgradeModal />
      <div class="pb-20">Gated workspace block</div>
    @endif
  </main>
@endsection`,
    )

    await Bun.write(
      path.join(viewsDir, 'settings.stx'),
      `@extends('layouts/app')
@section('content')
  <main class="p-6 grid gap-4">Settings</main>
@endsection`,
    )

    // Unrendered dynamic route belonging to postline-workspace (via @extends('layouts/app'))
    await Bun.write(
      path.join(campaignsDir, '[id].stx'),
      `@extends('layouts/app')
@section('content')
  <article class="tracking-wider py-28">Dynamic campaign</article>
@endsection`,
    )

    // Marketing pages (group: postline-marketing)
    await Bun.write(
      path.join(viewsDir, 'index.stx'),
      `@extends('layouts/marketing')
@section('content')
  <MarketingHero />
@endsection`,
    )

    await Bun.write(
      path.join(viewsDir, 'pricing.stx'),
      `@extends('layouts/marketing')
@section('content')
  <section class="py-12 max-w-5xl">Pricing</section>
@endsection`,
    )

    // Standalone ungrouped pages (NO stx-css-group): login and signup
    await Bun.write(
      path.join(viewsDir, 'login.stx'),
      `<script server>
export const showMfa = false
</script>
<!doctype html>
<html>
<head><title>Login</title></head>
<body class="min-h-screen flex items-center justify-center">
  <form class="max-w-sm p-6">
    <span class="i-postlineicons-lock-auth"></span>
    @if (showMfa)
      <div class="mt-7">MFA Prompt</div>
    @endif
  </form>
</body>
</html>`,
    )

    await Bun.write(
      path.join(viewsDir, 'signup.stx'),
      `<!doctype html>
<html>
<head><title>Signup</title></head>
<body class="min-h-screen flex items-center justify-center">
  <form class="max-w-md p-6">
    <span class="i-postlineicons-lock-auth"></span>
  </form>
</body>
</html>`,
    )

    // Deliberately run under non-production NODE_ENV to verify shareGeneratedCss
    // still minifies and deduplicates icon masks consistently with bundleNamedCssGroups.
    process.env.NODE_ENV = 'development'
    process.chdir(projectDir)

    const result = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      cacheDir,
      componentsDir: path.join(projectDir, 'resources/components'),
      sitemap: false,
      robots: false,
      cache: true,
      cleanOutput: true,
    })

    expect(result.failedCount).toBe(0)
    expect(result.successCount).toBe(6)

    const composer = readPageCss(outDir, 'composer.html')
    const settings = readPageCss(outDir, 'settings.html')
    const marketing = readPageCss(outDir, 'index.html')
    const login = readPageCss(outDir, 'login.html')
    const signup = readPageCss(outDir, 'signup.html')

    // 1. postline-workspace keeps its own utilities, unrendered @if branch +
    //    gated component, and its group-scoped dynamic route without marketing/login leaks
    expect(composer.hrefs).toEqual(settings.hrefs)
    expect(composer.css).toContain('.p-4')
    expect(composer.css).toContain('.pb-20')
    expect(composer.css).toContain('.bg-emerald-50')
    expect(composer.css).toContain('.i-postlineicons-composer-pen')
    expect(composer.css).toContain('.i-postlineicons-workspace-gear')
    expect(composer.css).toContain('.tracking-wider')
    expect(composer.css).toContain('.py-28')
    expect(composer.css).not.toContain('.i-postlineicons-server-stack')
    expect(composer.css).not.toContain('.i-postlineicons-building-hero')
    expect(composer.css).not.toContain('.i-postlineicons-github-mark')
    expect(composer.css).not.toContain('.i-postlineicons-lock-auth')
    expect(composer.css).not.toContain('.pt-36')
    expect(composer.css).not.toContain('.pt-44')
    expect(composer.css).not.toContain('.max-w-sm')
    expect(composer.css).not.toContain('.tracking-widest')
    // --stx-icon mask deduplication active in named bundle
    expect(composer.css).toContain('--stx-icon:')
    expect(composer.css.split('M3 17.25V21h3.75').length - 1).toBe(1)

    // 2. postline-marketing keeps marketing icons/utilities without workspace/login leaks
    expect(marketing.css).toContain('.i-postlineicons-server-stack')
    expect(marketing.css).toContain('.i-postlineicons-building-hero')
    expect(marketing.css).toContain('.i-postlineicons-github-mark')
    expect(marketing.css).toContain('.pt-36')
    expect(marketing.css).toContain('.max-w-7xl')
    expect(marketing.css).not.toContain('.i-postlineicons-composer-pen')
    expect(marketing.css).not.toContain('.i-postlineicons-workspace-gear')
    expect(marketing.css).not.toContain('.i-postlineicons-lock-auth')
    expect(marketing.css).not.toContain('.bg-emerald-50')
    expect(marketing.css).not.toContain('.tracking-wider')
    expect(marketing.css).not.toContain('.pt-44')
    expect(marketing.css).toContain('--stx-icon:')
    expect(marketing.css.split('x=\'2\' y=\'4\' width=\'20\' height=\'6\'').length - 1).toBe(1)

    // 3. Standalone ungrouped login/signup pages stay strictly isolated and minified
    expect(login.css).toContain('.max-w-sm')
    expect(login.css).toContain('.mt-7')
    expect(login.css).toContain('.i-postlineicons-lock-auth')
    expect(login.css).not.toContain('.i-postlineicons-server-stack')
    expect(login.css).not.toContain('.i-postlineicons-building-hero')
    expect(login.css).not.toContain('.i-postlineicons-github-mark')
    expect(login.css).not.toContain('.i-postlineicons-composer-pen')
    expect(login.css).not.toContain('.i-postlineicons-workspace-gear')
    expect(login.css).not.toContain('.pt-36')
    expect(login.css).not.toContain('.pt-44')
    expect(login.css).not.toContain('.tracking-wider')
    expect(login.css).not.toContain('.bg-emerald-50')
    expect(login.css).not.toContain('.max-w-md')

    expect(signup.css).toContain('.max-w-md')
    expect(signup.css).not.toContain('.max-w-sm')
    expect(signup.css).not.toContain('.i-postlineicons-server-stack')

    // Shared ungrouped css.<hash>.css emitted by shareGeneratedCss is minified and deduplicates --stx-icon
    expect(login.rawFiles.length).toBeGreaterThanOrEqual(1)
    for (const rawSheet of login.rawFiles) {
      expect(rawSheet).not.toContain('\n\n')
      expect(rawSheet).not.toMatch(/\/\*[\s\S]*?\*\//)
    }
    expect(login.css).toContain('--stx-icon:')
    expect(login.css.split('x=\'5\' y=\'11\' width=\'14\' height=\'10\'').length - 1).toBe(1)
  })

  it('minifies and isolates a single standalone ungrouped page lifted by externalizeSharedAssets', async () => {
    const projectDir = path.join(TMP, 'single-standalone')
    const viewsDir = path.join(projectDir, 'resources/views')
    const layoutsDir = path.join(projectDir, 'resources/layouts')
    const configDir = path.join(projectDir, 'config')
    const outDir = path.join(projectDir, 'dist')

    fs.mkdirSync(viewsDir, { recursive: true })
    fs.mkdirSync(layoutsDir, { recursive: true })
    fs.mkdirSync(configDir, { recursive: true })
    writeFakeIconifyPack(projectDir)

    await Bun.write(
      path.join(configDir, 'css.ts'),
      `export default { content: ['./resources/**/*.stx'] }\n`,
    )
    await Bun.write(
      path.join(layoutsDir, 'marketing.stx'),
      `<!doctype html><html><head><meta name="stx-css-group" content="marketing" data-stx-bundle-styles></head><body>@yield('content')</body></html>`,
    )
    await Bun.write(
      path.join(viewsDir, 'index.stx'),
      `@extends('layouts/marketing')@section('content')<div class="pt-36"><span class="i-postlineicons-server-stack"></span></div>@endsection`,
    )
    await Bun.write(
      path.join(viewsDir, 'pricing.stx'),
      `@extends('layouts/marketing')@section('content')<div class="py-12">Pricing</div>@endsection`,
    )
    await Bun.write(
      path.join(viewsDir, 'login.stx'),
      `<!doctype html><html><head><title>Login</title></head><body><main class="max-w-sm"><span class="i-postlineicons-lock-auth"></span></main></body></html>`,
    )

    process.env.NODE_ENV = 'development'
    process.chdir(projectDir)

    const result = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      sitemap: false,
      robots: false,
      cache: false,
      cleanOutput: true,
    })

    expect(result.failedCount).toBe(0)
    const login = readPageCss(outDir, 'login.html')
    expect(login.css).toContain('.max-w-sm')
    expect(login.css).toContain('.i-postlineicons-lock-auth')
    expect(login.css).toContain('--stx-icon:')
    expect(login.css.split('x=\'5\' y=\'11\' width=\'14\' height=\'10\'').length - 1).toBe(1)
    expect(login.css).not.toContain('.pt-36')
    expect(login.css).not.toContain('.i-postlineicons-server-stack')
    for (const rawSheet of login.rawFiles) {
      expect(rawSheet).not.toContain('\n\n')
      expect(rawSheet).not.toMatch(/\/\*[\s\S]*?\*\//)
    }
  })
})
