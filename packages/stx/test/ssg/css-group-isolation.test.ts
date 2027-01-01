import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { indexCssContentGlobs, resetCssCache } from '../../src/dev-server/ts-css'
import { generateStaticSite } from '../../src/ssg'
import { createSsgCssScope } from '../../src/ssg-css-scope'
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

  it('strictly honors config/css.ts content globs, skips <script server> imports, and keeps data-stx-defer-fragment CSS deferred (#2393)', async () => {
    const projectDir = path.join(TMP, 'postline-2393')
    const viewsDir = path.join(projectDir, 'resources/views')
    const blogDir = path.join(viewsDir, 'blog')
    const layoutsDir = path.join(projectDir, 'resources/layouts')
    const componentsDir = path.join(projectDir, 'resources/components')
    const supportDir = path.join(projectDir, 'app/Support/Localization')
    const configDir = path.join(projectDir, 'config')
    const outDir = path.join(projectDir, 'dist')

    fs.mkdirSync(blogDir, { recursive: true })
    fs.mkdirSync(layoutsDir, { recursive: true })
    fs.mkdirSync(componentsDir, { recursive: true })
    fs.mkdirSync(supportDir, { recursive: true })
    fs.mkdirSync(configDir, { recursive: true })
    writeFakeIconifyPack(projectDir)

    await Bun.write(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'postline-2393', version: '1.0.0' }))

    // Case A: narrow content glob matching ONLY blog/[slug].stx (Postline exact repro)
    await Bun.write(
      path.join(configDir, 'css.ts'),
      `export default {
  content: ['./resources/views/blog/[slug].stx'],
}\n`,
    )

    // Backend localization helper imported inside <script server> containing unused icons
    await Bun.write(
      path.join(supportDir, 'workspace.ts'),
      `export const workspaceLocale = {
  title: 'Sign in',
  sidebarIcons: ['i-postlineicons-server-stack', 'i-postlineicons-building-hero', 'pt-44'],
}\n`,
    )

    await Bun.write(
      path.join(layoutsDir, 'app.stx'),
      `<!doctype html>
<html>
<head><meta name="stx-css-group" content="postline-workspace" data-stx-bundle-styles><title>App</title></head>
<body class="bg-slate-50">@yield('content')</body>
</html>`,
    )
    await Bun.write(
      path.join(layoutsDir, 'marketing.stx'),
      `<!doctype html>
<html>
<head><meta name="stx-css-group" content="postline-marketing" data-stx-bundle-styles><title>Marketing</title></head>
<body class="bg-white">@yield('content')</body>
</html>`,
    )
    await Bun.write(
      path.join(componentsDir, 'WorkspaceDeferredContent.stx'),
      `<div class="p-2" data-stx-defer-fragment="workspace-panel">@if($props.eager)<slot />@endif</div>`,
    )
    await Bun.write(
      path.join(componentsDir, 'LivePreviewCard.stx'),
      `<div class="pt-36"><span class="i-postlineicons-github-mark"></span>Preview</div>`,
    )
    await Bun.write(
      path.join(viewsDir, 'composer.stx'),
      `<script server>
import { workspaceLocale } from '../../app/Support/Localization/workspace'
import pkg from '../../package.json'
export const heading = workspaceLocale.title + ' ' + pkg.version
export const showDeferred = false
</script>
@extends('layouts/app')
@section('content')
  <main class="p-4">
    <span class="i-postlineicons-workspace-gear"></span>
    <WorkspaceDeferredContent>
      <LivePreviewCard />
      <span class="i-postlineicons-composer-pen pb-20"></span>
    </WorkspaceDeferredContent>
    <div data-stx-defer-fragment="direct-deferred">
      @if (showDeferred)
        <span class="i-postlineicons-building-hero tracking-widest"></span>
      @endif
    </div>
  </main>
@endsection`,
    )
    await Bun.write(
      path.join(viewsDir, 'login.stx'),
      `<script server>
import { workspaceLocale } from '../../app/Support/Localization/workspace'
export const title = workspaceLocale.title
</script>
<!doctype html>
<html>
<head><title>{{ title }}</title></head>
<body class="min-h-screen"><main class="max-w-sm"><span class="i-postlineicons-lock-auth"></span></main></body>
</html>`,
    )
    await Bun.write(
      path.join(viewsDir, 'index.stx'),
      `@extends('layouts/marketing')
@section('content')<section class="py-12">Home</section>@endsection`,
    )
    await Bun.write(
      path.join(blogDir, '[slug].stx'),
      `@extends('layouts/marketing')
@section('content')<article class="py-28">Dynamic post</article>@endsection`,
    )

    process.chdir(projectDir)

    // Direct createSsgCssScope unit check under narrow glob:
    // ONLY blog/[slug].stx is in contentIndex.fileSet, so composer.stx and login.stx
    // resolve 0 scanned files and 0 extra classes while marketing index.stx resolves blog/[slug].stx.
    const narrowIndex = await indexCssContentGlobs(projectDir, { excludeDirs: [outDir] })
    expect(narrowIndex).not.toBeNull()
    const narrowScope = createSsgCssScope({
      projectRoot: projectDir,
      pagesDir: viewsDir,
      outputDir: outDir,
      componentsDir,
      contentIndex: narrowIndex!,
      routes: [
        { filePath: path.join(viewsDir, 'composer.stx'), isDynamic: false },
        { filePath: path.join(viewsDir, 'login.stx'), isDynamic: false },
        { filePath: path.join(viewsDir, 'index.stx'), isDynamic: false },
        { filePath: path.join(blogDir, '[slug].stx'), isDynamic: true },
      ],
      renderedRouteFiles: new Set([
        path.join(viewsDir, 'composer.stx'),
        path.join(viewsDir, 'login.stx'),
        path.join(viewsDir, 'index.stx'),
      ]),
    })
    expect(await narrowScope.resolveForPage(path.join(viewsDir, 'composer.stx'))).toEqual({ classes: [], files: [] })
    expect(await narrowScope.resolveForPage(path.join(viewsDir, 'login.stx'))).toEqual({ classes: [], files: [] })
    const homeScopeNarrow = await narrowScope.resolveForPage(path.join(viewsDir, 'index.stx'))
    expect(homeScopeNarrow.files).toEqual([path.resolve(blogDir, '[slug].stx')])
    expect(homeScopeNarrow.classes).toContain('py-28')

    const narrowResult = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      componentsDir,
      sitemap: false,
      robots: false,
      cache: false,
      cleanOutput: true,
    })
    expect(narrowResult.failedCount).toBe(0)

    const composerNarrow = readPageCss(outDir, 'composer.html')
    const loginNarrow = readPageCss(outDir, 'login.html')
    const homeNarrow = readPageCss(outDir, 'index.html')

    // Narrow glob only matched blog/[slug].stx: workspace and login do not pull in
    // backend <script server> icons or deferred fragment icons.
    expect(composerNarrow.css).toContain('.i-postlineicons-workspace-gear')
    expect(composerNarrow.css).not.toContain('.i-postlineicons-server-stack')
    expect(composerNarrow.css).not.toContain('.i-postlineicons-building-hero')
    expect(composerNarrow.css).not.toContain('.i-postlineicons-github-mark')
    expect(composerNarrow.css).not.toContain('.i-postlineicons-composer-pen')
    expect(composerNarrow.css).not.toContain('.tracking-widest')
    expect(composerNarrow.css).not.toContain('.pt-44')
    expect(composerNarrow.css).not.toContain('.py-28')

    expect(loginNarrow.css).toContain('.i-postlineicons-lock-auth')
    expect(loginNarrow.css).not.toContain('.i-postlineicons-server-stack')
    expect(loginNarrow.css).not.toContain('.i-postlineicons-building-hero')
    expect(loginNarrow.css).not.toContain('.pt-44')

    // Marketing group still receives its own matched dynamic blog/[slug].stx class.
    expect(homeNarrow.css).toContain('.py-28')

    // Case B: broad content globs covering views, components, and app/Support:
    // <script server> imports AND data-stx-defer-fragment subtrees must STILL stay excluded.
    resetCssCache()
    await Bun.write(
      path.join(configDir, 'css.ts'),
      `export default {
  content: [
    './resources/views/**/*.stx',
    './resources/components/**/*.stx',
    './app/**/*.ts',
  ],
}\n`,
    )

    const broadIndex = await indexCssContentGlobs(projectDir, { excludeDirs: [outDir] })
    expect(broadIndex).not.toBeNull()
    const broadScope = createSsgCssScope({
      projectRoot: projectDir,
      pagesDir: viewsDir,
      outputDir: outDir,
      componentsDir,
      contentIndex: broadIndex!,
      routes: [
        { filePath: path.join(viewsDir, 'composer.stx'), isDynamic: false },
        { filePath: path.join(viewsDir, 'login.stx'), isDynamic: false },
        { filePath: path.join(viewsDir, 'index.stx'), isDynamic: false },
        { filePath: path.join(blogDir, '[slug].stx'), isDynamic: true },
      ],
      renderedRouteFiles: new Set([
        path.join(viewsDir, 'composer.stx'),
        path.join(viewsDir, 'login.stx'),
        path.join(viewsDir, 'index.stx'),
      ]),
    })
    const composerScopeBroad = await broadScope.resolveForPage(path.join(viewsDir, 'composer.stx'))
    expect(composerScopeBroad.files).not.toContain(path.resolve(supportDir, 'workspace.ts'))
    expect(composerScopeBroad.files).not.toContain(path.resolve(projectDir, 'package.json'))
    expect(composerScopeBroad.files).not.toContain(path.resolve(componentsDir, 'LivePreviewCard.stx'))
    expect(composerScopeBroad.classes).not.toContain('i-postlineicons-server-stack')
    expect(composerScopeBroad.classes).not.toContain('i-postlineicons-building-hero')
    expect(composerScopeBroad.classes).not.toContain('i-postlineicons-github-mark')
    expect(composerScopeBroad.classes).not.toContain('i-postlineicons-composer-pen')
    expect(composerScopeBroad.classes).not.toContain('tracking-widest')
    expect(composerScopeBroad.classes).not.toContain('pb-20')
    expect(composerScopeBroad.classes).not.toContain('pt-36')
    expect(composerScopeBroad.classes).not.toContain('pt-44')

    const loginScopeBroad = await broadScope.resolveForPage(path.join(viewsDir, 'login.stx'))
    expect(loginScopeBroad.files).not.toContain(path.resolve(supportDir, 'workspace.ts'))
    expect(loginScopeBroad.classes).not.toContain('i-postlineicons-server-stack')
    expect(loginScopeBroad.classes).not.toContain('pt-44')

    const broadResult = await generateStaticSite({
      pagesDir: viewsDir,
      outputDir: outDir,
      componentsDir,
      sitemap: false,
      robots: false,
      cache: false,
      cleanOutput: true,
    })
    expect(broadResult.failedCount).toBe(0)

    const composerBroad = readPageCss(outDir, 'composer.html')
    const loginBroad = readPageCss(outDir, 'login.html')

    // Neither backend <script server> imports nor deferred fragment bodies (direct
    // or wrapped in <WorkspaceDeferredContent>) leak into the eager stylesheet.
    expect(composerBroad.css).toContain('.i-postlineicons-workspace-gear')
    expect(composerBroad.css).toContain('.p-4')
    expect(composerBroad.css).not.toContain('.i-postlineicons-server-stack')
    expect(composerBroad.css).not.toContain('.i-postlineicons-building-hero')
    expect(composerBroad.css).not.toContain('.i-postlineicons-github-mark')
    expect(composerBroad.css).not.toContain('.i-postlineicons-composer-pen')
    expect(composerBroad.css).not.toContain('.tracking-widest')
    expect(composerBroad.css).not.toContain('.pb-20')
    expect(composerBroad.css).not.toContain('.pt-36')
    expect(composerBroad.css).not.toContain('.pt-44')

    expect(loginBroad.css).toContain('.i-postlineicons-lock-auth')
    expect(loginBroad.css).not.toContain('.i-postlineicons-server-stack')
    expect(loginBroad.css).not.toContain('.i-postlineicons-building-hero')
    expect(loginBroad.css).not.toContain('.pt-44')
  })
})
