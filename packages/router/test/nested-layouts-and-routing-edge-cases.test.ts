import type { Route } from '../src/types'
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateRouteManifest, generateRouteTypes } from '../src/codegen'
import { FILE_REQUEST_EXTENSIONS, FILE_SEGMENT_GUARD, isFileRequestPath } from '../src/file-requests'
import { Router } from '../src/file-router'
import {
  deriveLayoutGroup,
  extractLayoutMetadata,
  HAVE_LAYOUT_GROUP_HEADER,
  HAVE_LAYOUT_HEADER,
  layoutChanges,
  layoutTheRouterHas,
} from '../src/layout-metadata'
import { bracketPathToRegex, filePathToPattern, matchRoute, patternToRegex } from '../src/matcher'
import {
  abortNavigation,
  clearMiddleware,
  createClientCookieManager,
  createMiddlewareContext,
  createRouteLocation,
  createServerCookieManager,
  createStorageManager,
  defineMiddleware,
  getMiddleware,
  getMiddlewareNames,
  hasMiddleware,
  loadMiddlewareFromDirectory,
  navigateTo,
  registerMiddleware,
  runMiddleware,
} from '../src/middleware'
import { defineRoute, defineRoutes, resetRoutes, route, setAppUrl } from '../src/named-routes'
import { resolveLayoutChain } from '../src/nested-layouts'
import { isNonPageRoutePath, isNonPageRoutePattern, NON_PAGE_DIRS } from '../src/page-routes'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// =============================================================================
// 1. Nested Layouts (resolveLayoutChain)
// =============================================================================

describe('resolveLayoutChain', () => {
  test('returns empty array when no _layout.stx exists anywhere in hierarchy', () => {
    const root = makeTempDir('stx-layouts-none-')
    const pagesDir = path.join(root, 'pages')
    const routeFile = path.join(pagesDir, 'a', 'b', 'c', 'index.stx')
    writeFile(routeFile, '<div>leaf</div>')

    expect(resolveLayoutChain(routeFile, pagesDir)).toEqual([])
  })

  test('returns root layout only when only pagesDir/_layout.stx exists', () => {
    const root = makeTempDir('stx-layouts-root-')
    const pagesDir = path.join(root, 'pages')
    const rootLayout = path.join(pagesDir, '_layout.stx')
    const routeFile = path.join(pagesDir, 'dashboard', 'settings', 'profile.stx')
    writeFile(rootLayout, '<main>@yield("content")</main>')
    writeFile(routeFile, '<p>profile</p>')

    expect(resolveLayoutChain(routeFile, pagesDir)).toEqual([rootLayout])
  })

  test('returns layouts in root-to-leaf order for deeply nested directories', () => {
    const root = makeTempDir('stx-layouts-deep-')
    const pagesDir = path.join(root, 'pages')
    const l0 = path.join(pagesDir, '_layout.stx')
    const l1 = path.join(pagesDir, 'app', '_layout.stx')
    const l2 = path.join(pagesDir, 'app', 'org', '_layout.stx')
    const l3 = path.join(pagesDir, 'app', 'org', 'team', '_layout.stx')
    const l4 = path.join(pagesDir, 'app', 'org', 'team', 'settings', '_layout.stx')
    const routeFile = path.join(pagesDir, 'app', 'org', 'team', 'settings', 'billing.stx')

    for (const f of [l0, l1, l2, l3, l4])
      writeFile(f, '<section>@yield("content")</section>')
    writeFile(routeFile, '<p>billing</p>')

    expect(resolveLayoutChain(routeFile, pagesDir)).toEqual([l0, l1, l2, l3, l4])
  })

  test('collects sparse _layout.stx files skipping intermediate directories without layouts', () => {
    const root = makeTempDir('stx-layouts-sparse-')
    const pagesDir = path.join(root, 'pages')
    const l0 = path.join(pagesDir, '_layout.stx')
    const l2 = path.join(pagesDir, 'a', 'b', '_layout.stx')
    const l4 = path.join(pagesDir, 'a', 'b', 'c', 'd', '_layout.stx')
    const routeFile = path.join(pagesDir, 'a', 'b', 'c', 'd', 'e', 'page.stx')

    writeFile(l0, 'root')
    writeFile(l2, 'mid')
    writeFile(l4, 'deep')
    writeFile(routeFile, 'page')

    expect(resolveLayoutChain(routeFile, pagesDir)).toEqual([l0, l2, l4])
  })

  test('stops walking at pagesDir and does not collect layouts above pagesDir', () => {
    const root = makeTempDir('stx-layouts-above-')
    const parentLayout = path.join(root, '_layout.stx')
    const pagesDir = path.join(root, 'pages')
    const rootLayout = path.join(pagesDir, '_layout.stx')
    const routeFile = path.join(pagesDir, 'index.stx')

    writeFile(parentLayout, 'parent-above-pages')
    writeFile(rootLayout, 'pages-root')
    writeFile(routeFile, 'home')

    expect(resolveLayoutChain(routeFile, pagesDir)).toEqual([rootLayout])
  })

  test('works when route file is directly inside pagesDir', () => {
    const root = makeTempDir('stx-layouts-direct-')
    const pagesDir = path.join(root, 'pages')
    const rootLayout = path.join(pagesDir, '_layout.stx')
    const routeFile = path.join(pagesDir, 'about.stx')

    writeFile(rootLayout, 'layout')
    writeFile(routeFile, 'about')

    expect(resolveLayoutChain(routeFile, pagesDir)).toEqual([rootLayout])
  })

  test('returns empty array for completely unrelated directory outside pagesDir', () => {
    const root = makeTempDir('stx-layouts-unrelated-')
    const pagesDir = path.join(root, 'pages')
    const otherDir = path.join(root, 'other')
    writeFile(path.join(pagesDir, '_layout.stx'), 'pages')
    writeFile(path.join(otherDir, '_layout.stx'), 'other')
    const routeFile = path.join(otherDir, 'index.stx')
    writeFile(routeFile, 'other-page')

    expect(resolveLayoutChain(routeFile, pagesDir)).toEqual([])
  })

  test('sibling directory sharing pagesDir string prefix documents startsWith boundary behavior', () => {
    // Note: resolveLayoutChain checks `dir.startsWith(pagesDir)` without a path
    // separator boundary, so a sibling directory like `pages-extra` matches the
    // prefix of `pages` and collects layouts inside `pages-extra` before stopping
    // at the parent directory.
    const root = makeTempDir('stx-layouts-prefix-')
    const pagesDir = path.join(root, 'pages')
    const siblingDir = path.join(root, 'pages-extra')
    const siblingLayout = path.join(siblingDir, '_layout.stx')
    const routeFile = path.join(siblingDir, 'sub', 'page.stx')

    writeFile(path.join(pagesDir, '_layout.stx'), 'pages-layout')
    writeFile(siblingLayout, 'sibling-layout')
    writeFile(routeFile, 'sibling-page')

    const chain = resolveLayoutChain(routeFile, pagesDir)
    expect(chain).toEqual([siblingLayout])
    expect(chain).not.toContain(path.join(pagesDir, '_layout.stx'))
  })
})

// =============================================================================
// 2. Matcher & Routing Priority Edge Cases
// =============================================================================

describe('matcher edge cases', () => {
  describe('filePathToPattern', () => {
    const pagesDir = '/workspace/pages'

    test('handles deeply nested index files and dynamic segments', () => {
      expect(filePathToPattern('/workspace/pages/a/b/c/index.stx', pagesDir)).toBe('/a/b/c')
      expect(filePathToPattern('/workspace/pages/[org]/[repo]/index.stx', pagesDir)).toBe('/:org/:repo')
      expect(filePathToPattern('/workspace/pages/[org]/[repo]/blob/[...path].stx', pagesDir)).toBe('/:org/:repo/blob/:path*')
    })

    test('handles optional params before required params without clobbering', () => {
      expect(filePathToPattern('/workspace/pages/docs/[[lang]]/guide.stx', pagesDir)).toBe('/docs/:lang?/guide')
      expect(filePathToPattern('/workspace/pages/[[locale]]/[slug].stx', pagesDir)).toBe('/:locale?/:slug')
    })

    test('preserves dots and special characters in static filenames', () => {
      expect(filePathToPattern('/workspace/pages/v1.0/status.stx', pagesDir)).toBe('/v1.0/status')
      expect(filePathToPattern('/workspace/pages/c++/guide.md', pagesDir)).toBe('/c++/guide')
    })

    test('handles files named index-something without stripping index', () => {
      expect(filePathToPattern('/workspace/pages/index-v2.stx', pagesDir)).toBe('/index-v2')
      expect(filePathToPattern('/workspace/pages/blog/indexer.stx', pagesDir)).toBe('/blog/indexer')
    })
  })

  describe('patternToRegex and bracketPathToRegex', () => {
    test('escapes regex metacharacters in static segments', () => {
      const { regex } = patternToRegex('/api/v1.0/a+b(c)$1^2|x')
      expect(regex.test('/api/v1.0/a+b(c)$1^2|x')).toBe(true)
      expect(regex.test('/api/v1X0/a+b(c)$1^2|x')).toBe(false)
      expect(regex.test('/api/v1.0/aaab(c)$1^2|x')).toBe(false)
    })

    test('preserves parameter binding order when mixing required, optional, and catch-all', () => {
      const { regex, params } = patternToRegex('/:owner/:repo/tree/:ref/:path*')
      expect(params).toEqual(['owner', 'repo', 'ref', 'path'])

      const matched = '/stacks/stx/tree/main/packages/router/src/matcher.ts'.match(regex)
      expect(matched).not.toBeNull()
      expect(matched!.slice(1)).toEqual(['stacks', 'stx', 'main', 'packages/router/src/matcher.ts'])
    })

    test('handles consecutive optional parameters', () => {
      const { regex, params } = patternToRegex('/archive/:year?/:month?')
      expect(params).toEqual(['year', 'month'])

      expect('/archive'.match(regex)?.slice(1)).toEqual([undefined, undefined])
      expect('/archive/2026'.match(regex)?.slice(1)).toEqual(['2026', undefined])
      expect('/archive/2026/12'.match(regex)?.slice(1)).toEqual(['2026', '12'])
      expect('/archive/2026/12/01'.match(regex)).toBeNull()
    })

    test('rejects trailing slashes on static and dynamic patterns unless pattern includes one', () => {
      const staticRoute = patternToRegex('/about')
      expect(staticRoute.regex.test('/about')).toBe(true)
      expect(staticRoute.regex.test('/about/')).toBe(false)

      const dynamicRoute = patternToRegex('/posts/:id')
      expect(dynamicRoute.regex.test('/posts/42')).toBe(true)
      expect(dynamicRoute.regex.test('/posts/42/')).toBe(false)

      const trailingRoute = patternToRegex('/about/')
      expect(trailingRoute.regex.test('/about/')).toBe(true)
      expect(trailingRoute.regex.test('/about')).toBe(false)
    })

    test('catch-all matches single segment and multi-segment paths, rejects empty', () => {
      const { regex, params } = patternToRegex('/docs/:slug*')
      expect(params).toEqual(['slug'])
      expect('/docs/intro'.match(regex)?.[1]).toBe('intro')
      expect('/docs/a/b/c/d'.match(regex)?.[1]).toBe('a/b/c/d')
      expect('/docs/'.match(regex)).toBeNull()
      expect('/docs'.match(regex)).toBeNull()
    })

    test('bracketPathToRegex matches patternToRegex across required, optional, and catch-all', () => {
      const a = bracketPathToRegex('/users/[[org]]/[id]/[...rest]')
      const b = patternToRegex('/users/:org?/:id/:rest*')
      expect(a.params).toEqual(['org', 'id', 'rest'])
      expect(a.params).toEqual(b.params)
      expect(a.regex.source).toBe(b.regex.source)

      expect('/users/acme/42/a/b'.match(a.regex)?.slice(1)).toEqual(['acme', '42', 'a/b'])
      // With only 2 segments after /users, optional `org` backtracks to undefined
      expect('/users/42/profile'.match(a.regex)?.slice(1)).toEqual([undefined, '42', 'profile'])
      // With 3 segments after /users, greedy optional `org` captures the first segment
      expect('/users/42/a/b'.match(a.regex)?.slice(1)).toEqual(['42', 'a', 'b'])
    })

    test('page option blocks file extensions on trailing required and optional params only', () => {
      const req = patternToRegex('/:user', { page: true })
      expect(req.regex.test('/alice')).toBe(true)
      expect(req.regex.test('/alice.smith')).toBe(true)
      expect(req.regex.test('/favicon.ico')).toBe(false)
      expect(req.regex.test('/robots.txt')).toBe(false)

      const mid = patternToRegex('/:user/profile', { page: true })
      expect(mid.regex.test('/foo.js/profile')).toBe(true)

      const opt = patternToRegex('/section/:item?', { page: true })
      expect(opt.regex.test('/section')).toBe(true)
      expect(opt.regex.test('/section/overview')).toBe(true)
      expect(opt.regex.test('/section/data.json')).toBe(false)

      const catchAll = patternToRegex('/files/:path*', { page: true })
      expect(catchAll.regex.test('/files/a/b/report.pdf')).toBe(true)
    })
  })

  describe('matchRoute and Router priority', () => {
    test('captures URL-encoded params verbatim without automatic decoding', () => {
      const routes = [{ pattern: '/users/:name', ...patternToRegex('/users/:name') }]
      const matched = matchRoute('/users/john%20doe%2B1', routes)
      expect(matched).not.toBeNull()
      expect(matched!.params).toEqual({ name: 'john%20doe%2B1' })
    })

    test('empty pathname normalizes to / while whitespace does not', () => {
      const routes = [{ pattern: '/', ...patternToRegex('/') }]
      expect(matchRoute('', routes)?.route.pattern).toBe('/')
      expect(matchRoute('/', routes)?.route.pattern).toBe('/')
      expect(matchRoute(' ', routes)).toBeNull()
    })

    test('does not strip query strings or hashes from pathname', () => {
      const routes = [
        { pattern: '/about', ...patternToRegex('/about') },
        { pattern: '/posts/:id', ...patternToRegex('/posts/:id') },
      ]
      expect(matchRoute('/about?ref=nav', routes)).toBeNull()
      expect(matchRoute('/about#top', routes)).toBeNull()
      expect(matchRoute('/posts/42?tab=comments', routes)?.params).toEqual({ id: '42?tab=comments' })
      expect(matchRoute('/posts/42#section', routes)?.params).toEqual({ id: '42#section' })
    })

    test('returns undefined value for omitted optional params in matched params record', () => {
      const routes = [{ pattern: '/settings/:tab?', ...patternToRegex('/settings/:tab?') }]
      const matched = matchRoute('/settings', routes)
      expect(matched).not.toBeNull()
      expect(matched!.params.tab).toBeUndefined()
    })

    test('Router prioritizes static over dynamic and deeper multi-segment routes over shallower ones', () => {
      const root = makeTempDir('stx-router-priority-')
      writeFile(path.join(root, 'pages', 'index.stx'), 'home')
      writeFile(path.join(root, 'pages', 'blog', 'featured.stx'), 'featured')
      writeFile(path.join(root, 'pages', 'blog', '[slug].stx'), 'slug')
      writeFile(path.join(root, 'pages', 'blog', '[year]', '[slug].stx'), 'year-slug')
      writeFile(path.join(root, 'pages', 'guides', '[...rest].stx'), 'catch-all')
      writeFile(path.join(root, 'pages', 'docs', '[[section]].stx'), 'optional')

      const router = new Router(root, { pagesDir: 'pages', emit: false })

      expect(router.match('/blog/featured')?.route.pattern).toBe('/blog/featured')
      expect(router.match('/blog/2026/launch')?.route.pattern).toBe('/blog/:year/:slug')
      expect(router.match('/blog/2026/launch')?.params).toEqual({ year: '2026', slug: 'launch' })
      expect(router.match('/blog/hello')?.route.pattern).toBe('/blog/:slug')
      expect(router.match('/guides/a/b/c')?.route.pattern).toBe('/guides/:rest*')
      expect(router.match('/guides/a/b/c')?.params).toEqual({ rest: 'a/b/c' })
      expect(router.match('/docs')?.route.pattern).toBe('/docs/:section?')
      expect(router.match('/docs/api')?.params).toEqual({ section: 'api' })
    })

    test('documents alphabetical tie-break when dynamic and catch-all share segment count', () => {
      // Router.sort compares isDynamic, then segment count, then localeCompare(pattern).
      // Because `/blog/:rest*` and `/blog/:slug` have the same segment count (3) and
      // `:rest*` sorts before `:slug`, the catch-all wins single-segment `/blog/hello`.
      const root = makeTempDir('stx-router-catchall-tie-')
      writeFile(path.join(root, 'pages', 'blog', '[slug].stx'), 'slug')
      writeFile(path.join(root, 'pages', 'blog', '[...rest].stx'), 'catch-all')

      const router = new Router(root, { pagesDir: 'pages', emit: false })
      expect(router.match('/blog/hello')?.route.pattern).toBe('/blog/:rest*')
    })
  })
})

// =============================================================================
// 3. Named Routes Edge Cases
// =============================================================================

describe('named-routes edge cases', () => {
  afterEach(() => {
    resetRoutes()
  })

  test('warns and preserves placeholder when required param is missing', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      defineRoute('post', '/users/:userId/posts/:postId')
      const result = route('post', { userId: '7' })
      expect(result).toBe('/users/7/posts/:postId')
      expect(warnSpy).toHaveBeenCalled()
    }
    finally {
      warnSpy.mockRestore()
    }
  })

  test('encodes special characters in both path params and extra query params', () => {
    defineRoute('item', '/items/:slug')
    expect(route('item', {
      slug: 'a/b c&d=e?',
      filter: 'price>=10&sale=true',
      tag: 'c++',
    })).toBe('/items/a%2Fb%20c%26d%3De%3F?filter=price%3E%3D10%26sale%3Dtrue&tag=c%2B%2B')
  })

  test('appends extra query params with & when route path already has a query string', () => {
    defineRoute('filtered', '/products?inStock=1')
    expect(route('filtered', { sort: 'asc', page: 2 })).toBe('/products?inStock=1&sort=asc&page=2')
  })

  test('merges default params with call-time params where call-time overrides defaults', () => {
    defineRoute('profile', '/users/:id', { id: 'default', tab: 'overview', lang: 'en' })
    expect(route('profile')).toBe('/users/default?tab=overview&lang=en')
    expect(route('profile', { id: '42', tab: 'activity' })).toBe('/users/42?tab=activity&lang=en')
  })

  test('handles numeric, boolean, and array values for params', () => {
    defineRoute('blog', '/blog/:slug*')
    // :(\w+) replaces :slug and leaves trailing * untouched; arrays stringify with commas
    expect(route('blog', { slug: ['2026', '12', 'post'] })).toBe('/blog/2026%2C12%2Cpost*')

    defineRoute('optional', '/docs/:section?')
    expect(route('optional', { section: 'guide' })).toBe('/docs/guide?')

    defineRoute('page', '/pages/:num')
    expect(route('page', { num: 0, draft: false })).toBe('/pages/0?draft=false')
  })

  test('setAppUrl strips trailing slash and absolute=true falls back to relative if appUrl unset', () => {
    defineRoute('home', '/dashboard')
    expect(route('home', {}, true)).toBe('/dashboard')

    setAppUrl('https://app.example.com/')
    expect(route('home', {}, true)).toBe('https://app.example.com/dashboard')
    expect(route('home', {}, false)).toBe('/dashboard')

    resetRoutes()
    defineRoute('home', '/dashboard')
    expect(route('home', {}, true)).toBe('/dashboard')
  })

  test('defineRoutes overwrites previously defined routes with same name', () => {
    defineRoute('about', '/old-about')
    defineRoutes({
      about: '/new-about',
      team: { path: '/team/:dept', params: { dept: 'eng' } },
    })
    expect(route('about')).toBe('/new-about')
    expect(route('team')).toBe('/team/eng')
  })
})

// =============================================================================
// 4. Middleware Edge Cases
// =============================================================================

describe('middleware edge cases', () => {
  afterEach(() => {
    clearMiddleware()
  })

  test('empty middleware list passes immediately without modifying state', async () => {
    const to = createRouteLocation('/empty', {}, {})
    const ctx = createMiddlewareContext(to, null, undefined, { isServer: true })
    const result = await runMiddleware([], ctx)
    expect(result.passed).toBe(true)
    expect(result.redirect).toBeUndefined()
    expect(result.abort).toBeUndefined()
    expect(result.state).toEqual({})
  })

  test('preserves strict sequential async execution order and short-circuits on redirect/abort', async () => {
    const order: string[] = []
    registerMiddleware('first', defineMiddleware(async (ctx) => {
      await Promise.resolve()
      order.push('first')
      ctx.state.step1 = true
    }))
    registerMiddleware('second-redirect', defineMiddleware(async (ctx) => {
      await Promise.resolve()
      order.push('second-redirect')
      ctx.state.step2 = true
      return navigateTo('/login', { replace: true, external: true, redirectCode: 307 })
    }))
    registerMiddleware('third-never', defineMiddleware(() => {
      order.push('third-never')
    }))

    const to = createRouteLocation('/secret', {}, {})
    const ctx = createMiddlewareContext(to, null, undefined, { isServer: true })
    const res = await runMiddleware(['first', 'second-redirect', 'third-never'], ctx)

    expect(order).toEqual(['first', 'second-redirect'])
    expect(res.passed).toBe(false)
    expect(res.redirect).toEqual({
      type: 'redirect',
      path: '/login',
      options: { replace: true, external: true, redirectCode: 307 },
    })
    expect(res.state).toEqual({ step1: true, step2: true })
  })

  test('short-circuits on abort and prevents subsequent middlewares from running', async () => {
    const ran: string[] = []
    registerMiddleware('a', defineMiddleware(() => {
      ran.push('a')
      return abortNavigation({ statusCode: 401, message: 'Unauthorized' })
    }))
    registerMiddleware('b', defineMiddleware(() => {
      ran.push('b')
    }))

    const to = createRouteLocation('/admin', {}, {})
    const ctx = createMiddlewareContext(to, null, undefined, { isServer: true })
    const res = await runMiddleware(['a', 'b'], ctx)

    expect(ran).toEqual(['a'])
    expect(res.passed).toBe(false)
    expect(res.abort).toEqual({
      type: 'abort',
      error: { statusCode: 401, message: 'Unauthorized' },
    })
  })

  test('catches synchronous and asynchronous thrown Error and non-Error values as 500 abort', async () => {
    const errSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      registerMiddleware('throws-error', defineMiddleware(async () => {
        await Promise.resolve()
        throw new Error('database offline')
      }))
      registerMiddleware('throws-string', defineMiddleware(() => {
        // eslint-disable-next-line no-throw-literal
        throw 'raw failure'
      }))
      registerMiddleware('after', defineMiddleware((ctx) => {
        ctx.state.reached = true
      }))

      const to = createRouteLocation('/orders', {}, {})

      const r1 = await runMiddleware(['throws-error', 'after'], createMiddlewareContext(to, null, undefined, { isServer: true }))
      expect(r1.passed).toBe(false)
      expect(r1.abort?.error).toEqual({ statusCode: 500, message: 'database offline' })
      expect(r1.state.reached).toBeUndefined()

      const r2 = await runMiddleware(['throws-string', 'after'], createMiddlewareContext(to, null, undefined, { isServer: true }))
      expect(r2.passed).toBe(false)
      expect(r2.abort?.error).toEqual({ statusCode: 500, message: 'Middleware error' })
    }
    finally {
      errSpy.mockRestore()
    }
  })

  test('skips server-only middleware when isServer is false, runs it when isServer is true', async () => {
    const hits: string[] = []
    registerMiddleware('server-only', defineMiddleware(() => {
      hits.push('server-only')
    }, { mode: 'server' }))
    registerMiddleware('universal', defineMiddleware(() => {
      hits.push('universal')
    }, { mode: 'universal' }))

    const to = createRouteLocation('/dash', {}, {})

    const clientCtx = createMiddlewareContext(to, null, undefined, { isServer: false })
    expect(clientCtx.isServer).toBe(false)
    expect(clientCtx.isClient).toBe(true)
    await runMiddleware(['server-only', 'universal'], clientCtx)
    expect(hits).toEqual(['universal'])

    hits.length = 0
    const serverCtx = createMiddlewareContext(to, null, undefined, { isServer: true })
    expect(serverCtx.isServer).toBe(true)
    expect(serverCtx.isClient).toBe(false)
    await runMiddleware(['server-only', 'universal'], serverCtx)
    expect(hits).toEqual(['server-only', 'universal'])
  })

  test('server cookie manager parses, sets, serializes all options, deletes, and returns copy', () => {
    const req = new Request('https://example.com/', {
      headers: { cookie: 'session=abc%20123; theme=dark; token=a=b=c' },
    })
    const resHeaders = new Headers()
    const cookies = createServerCookieManager(req, resHeaders)

    expect(cookies.get('session')).toBe('abc 123')
    expect(cookies.get('theme')).toBe('dark')
    expect(cookies.get('token')).toBe('a=b=c')
    expect(cookies.get('missing')).toBeUndefined()

    const allBefore = cookies.getAll()
    allBefore.session = 'mutated'
    expect(cookies.get('session')).toBe('abc 123')

    const fixedDate = new Date('2030-01-01T00:00:00.000Z')
    cookies.set('auth', 'val 1', {
      expires: fixedDate,
      path: '/app',
      domain: 'example.com',
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
    })
    expect(cookies.get('auth')).toBe('val 1')

    cookies.set('short', 'ok', { expires: 60 })
    cookies.delete('theme')
    expect(cookies.get('theme')).toBeUndefined()

    const setCookies = resHeaders.getSetCookie()
    expect(setCookies.length).toBe(3)
    expect(setCookies[0]).toContain('auth=val%201')
    expect(setCookies[0]).toContain(`Expires=${fixedDate.toUTCString()}`)
    expect(setCookies[0]).toContain('Path=/app')
    expect(setCookies[0]).toContain('Domain=example.com')
    expect(setCookies[0]).toContain('Secure')
    expect(setCookies[0]).toContain('HttpOnly')
    expect(setCookies[0]).toContain('SameSite=strict')
    expect(setCookies[1]).toContain('short=ok; Expires=')
    expect(setCookies[2]).toContain('theme=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/')
  })

  test('createRouteLocation parses query params and preserves metadata', () => {
    const loc = createRouteLocation('/items/42', { id: '42' }, { requiresAuth: true }, 'sort=desc&tag=a%20b')
    expect(loc).toEqual({
      path: '/items/42',
      params: { id: '42' },
      query: { sort: 'desc', tag: 'a b' },
      fullPath: '/items/42?sort=desc&tag=a%20b',
      meta: { requiresAuth: true },
    })

    const noSearch = createRouteLocation('/items/42', { id: '42' }, {})
    expect(noSearch.query).toEqual({})
    expect(noSearch.fullPath).toBe('/items/42')
  })

  test('createClientCookieManager and createStorageManager work safely in DOM environment', () => {
    const clientCookies = createClientCookieManager()
    clientCookies.set('test_cookie', 'hello world', { path: '/' })
    expect(clientCookies.get('test_cookie')).toBe('hello world')
    expect(clientCookies.getAll().test_cookie).toBe('hello world')
    clientCookies.delete('test_cookie')

    const storage = createStorageManager()
    expect(typeof storage.isAvailable()).toBe('boolean')
    if (storage.isAvailable()) {
      storage.set('stx_test_key', 'value123')
      expect(storage.get('stx_test_key')).toBe('value123')
      storage.remove('stx_test_key')
      expect(storage.get('stx_test_key')).toBeNull()
    }
  })

  test('loadMiddlewareFromDirectory loads valid modules, skips tests/non-JS, ignores missing dirs', async () => {
    const root = makeTempDir('stx-mw-load-')
    const mwDir = path.join(root, 'middleware')

    // Missing directory is a no-op
    await loadMiddlewareFromDirectory(root, 'does-not-exist')
    expect(getMiddlewareNames()).toEqual([])

    writeFile(path.join(mwDir, 'plain.ts'), 'export default function handler(ctx: any) { ctx.state.plain = true }\n')
    writeFile(path.join(mwDir, 'defined.ts'), 'export default { handler(ctx: any) { ctx.state.defined = true }, mode: "server" }\n')
    writeFile(path.join(mwDir, 'ignored.test.ts'), 'export default () => {}\n')
    writeFile(path.join(mwDir, 'ignored.spec.ts'), 'export default () => {}\n')
    writeFile(path.join(mwDir, 'readme.md'), '# not middleware\n')
    writeFile(path.join(mwDir, 'no-default.ts'), 'export const helper = 123\n')

    await loadMiddlewareFromDirectory(root)

    expect(hasMiddleware('plain')).toBe(true)
    expect(getMiddleware('plain')?.mode).toBe('universal')
    expect(hasMiddleware('defined')).toBe(true)
    expect(getMiddleware('defined')?.mode).toBe('server')
    expect(hasMiddleware('ignored.test')).toBe(false)
    expect(hasMiddleware('ignored.spec')).toBe(false)
    expect(hasMiddleware('readme')).toBe(false)
    expect(hasMiddleware('no-default')).toBe(false)
    expect(getMiddlewareNames().sort()).toEqual(['defined', 'plain'])
  })
})

// =============================================================================
// 5. Layout Metadata Edge Cases
// =============================================================================

describe('layout-metadata edge cases', () => {
  test('deriveLayoutGroup handles Windows paths, nested layouts segments, uppercase .STX, and empty inputs', () => {
    expect(deriveLayoutGroup('C:\\app\\resources\\layouts\\admin\\dashboard.stx')).toBe('admin')
    expect(deriveLayoutGroup('/a/layouts/old/layouts/v2/shell.stx')).toBe('v2')
    expect(deriveLayoutGroup('layouts/')).toBe('app')
    expect(deriveLayoutGroup('layouts/MAIN.STX')).toBe('MAIN')
    expect(deriveLayoutGroup('.stx')).toBe('app')
    expect(deriveLayoutGroup('///')).toBe('app')
    expect(deriveLayoutGroup('custom-layout')).toBe('custom-layout')
  })

  test('extractLayoutMetadata handles single quotes, extra attrs, comments, and empty HTML', () => {
    expect(extractLayoutMetadata('')).toEqual({ layout: '', group: 'app' })
    expect(extractLayoutMetadata('<html><body>No meta</body></html>')).toEqual({ layout: '', group: 'app' })

    const html = `
      <HEAD>
        <META data-x="1" name='stx-layout' content='layouts/docs/guide.stx' />
        <META name='stx-layout-group' content='custom-docs' />
      </HEAD>
      <!-- stx-layout: layouts/other/ignored.stx -->
    `
    expect(extractLayoutMetadata(html)).toEqual({
      layout: 'layouts/docs/guide.stx',
      group: 'custom-docs',
    })

    expect(extractLayoutMetadata('<!--   STX-LAYOUT:   layouts/auth/login.stx   -->')).toEqual({
      layout: 'layouts/auth/login.stx',
      group: 'auth',
    })
  })

  test('layoutChanges detects group changes and named layout changes within same group', () => {
    expect(layoutChanges({ layout: 'layouts/app/a.stx', group: 'app' }, { layout: 'layouts/app/a.stx', group: 'app' })).toBe(false)
    expect(layoutChanges({ layout: 'layouts/app/a.stx', group: 'app' }, { layout: 'layouts/app/b.stx', group: 'app' })).toBe(true)
    expect(layoutChanges({ layout: 'layouts/app/a.stx', group: 'app' }, { layout: 'layouts/admin/a.stx', group: 'admin' })).toBe(true)
    // Derives groups when group is empty
    expect(layoutChanges({ layout: 'layouts/shop/a.stx', group: '' }, { layout: 'layouts/blog/a.stx', group: '' })).toBe(true)
    expect(layoutChanges({ layout: 'layouts/shop/a.stx', group: '' }, { layout: 'layouts/shop/a.stx', group: '' })).toBe(false)
    // When one layout name is empty and groups match, does not force a layout change
    expect(layoutChanges({ layout: '', group: 'app' }, { layout: 'layouts/app/main.stx', group: 'app' })).toBe(false)
    expect(layoutChanges({ layout: '', group: '' }, { layout: '', group: '' })).toBe(false)
  })

  test('layoutTheRouterHas reads headers and returns null when neither header is present', () => {
    expect(layoutTheRouterHas(new Headers())).toBeNull()

    const onlyLayout = new Headers({ [HAVE_LAYOUT_HEADER]: 'layouts/app/main.stx' })
    expect(layoutTheRouterHas(onlyLayout)).toEqual({ layout: 'layouts/app/main.stx', group: '' })

    const onlyGroup = new Headers({ [HAVE_LAYOUT_GROUP_HEADER]: 'admin' })
    expect(layoutTheRouterHas(onlyGroup)).toEqual({ layout: '', group: 'admin' })

    const both = new Headers({
      [HAVE_LAYOUT_HEADER]: 'layouts/admin/shell.stx',
      [HAVE_LAYOUT_GROUP_HEADER]: 'admin',
    })
    expect(layoutTheRouterHas(both)).toEqual({ layout: 'layouts/admin/shell.stx', group: 'admin' })
  })
})

// =============================================================================
// 6. File Requests Edge Cases
// =============================================================================

describe('file-requests edge cases', () => {
  test('FILE_REQUEST_EXTENSIONS is frozen and excludes page and TLD-like extensions', () => {
    expect(Object.isFrozen(FILE_REQUEST_EXTENSIONS)).toBe(true)
    for (const allowed of ['html', 'htm', 'md', 'stx', 'io', 'dev', 'sh', 'me', 'app', 'ai']) {
      expect(FILE_REQUEST_EXTENSIONS).not.toContain(allowed)
    }
  })

  test('isFileRequestPath handles empty, trailing slash, mixed case, dotfiles, and multi-dots', () => {
    expect(isFileRequestPath('')).toBe(false)
    expect(isFileRequestPath('/')).toBe(false)
    expect(isFileRequestPath('/favicon.ico/')).toBe(false)
    // Mixed-case extension is deliberately not matched (only all-lower or all-upper)
    expect(isFileRequestPath('/photo.Png')).toBe(false)
    expect(isFileRequestPath('/photo.PNG')).toBe(true)
    expect(isFileRequestPath('/photo.png')).toBe(true)
    // Dotfiles with known extension
    expect(isFileRequestPath('/.env')).toBe(true)
    expect(isFileRequestPath('/.htaccess')).toBe(false)
    // Query and hash combinations
    expect(isFileRequestPath('/assets/font.woff2?v=1#hash')).toBe(true)
    expect(isFileRequestPath('/assets/font.woff2#hash?v=1')).toBe(true)
    expect(isFileRequestPath('/user/a.b.c?download=file.pdf')).toBe(false)
    // Non-final segment with extension
    expect(isFileRequestPath('/releases/app.dmg/notes')).toBe(false)
  })

  test('FILE_SEGMENT_GUARD is non-capturing and preserves group numbering', () => {
    const re = new RegExp(`^/${FILE_SEGMENT_GUARD}([^/]+)$`)
    const m = '/hello'.match(re)
    expect(m).not.toBeNull()
    expect(m!.length).toBe(2)
    expect(m![1]).toBe('hello')
    expect('/image.webp'.match(re)).toBeNull()
  })
})

// =============================================================================
// 7. Page Routes Edge Cases
// =============================================================================

describe('page-routes edge cases', () => {
  test('NON_PAGE_DIRS contains exact expected building-block directories', () => {
    expect([...NON_PAGE_DIRS].sort()).toEqual(['components', 'emails', 'layouts', 'partials'])
  })

  test('isNonPageRoutePath handles Windows separators, duplicate slashes, case sensitivity, and filenames', () => {
    expect(isNonPageRoutePath('components\\Button.stx')).toBe(true)
    expect(isNonPageRoutePath('admin\\sub\\layouts\\shell.stx')).toBe(true)
    expect(isNonPageRoutePath('/partials//header.stx')).toBe(true)
    expect(isNonPageRoutePath('emails/nested/deep/welcome.stx')).toBe(true)

    // Case-sensitive directory names
    expect(isNonPageRoutePath('Components/Button.stx')).toBe(false)
    expect(isNonPageRoutePath('Layouts/App.stx')).toBe(false)

    // Files merely named like building-block dirs
    expect(isNonPageRoutePath('layouts.stx')).toBe(false)
    expect(isNonPageRoutePath('partials.stx')).toBe(false)
    expect(isNonPageRoutePath('emails.stx')).toBe(false)
    expect(isNonPageRoutePath('components.stx')).toBe(false)
    expect(isNonPageRoutePath('errors/500.stx')).toBe(false)
    expect(isNonPageRoutePath('')).toBe(false)
  })

  test('isNonPageRoutePattern handles root, empty, single-segment, and deeply nested patterns', () => {
    expect(isNonPageRoutePattern('')).toBe(false)
    expect(isNonPageRoutePattern('/')).toBe(false)
    expect(isNonPageRoutePattern('/components')).toBe(false)
    expect(isNonPageRoutePattern('/layouts')).toBe(false)
    expect(isNonPageRoutePattern('/partials')).toBe(false)
    expect(isNonPageRoutePattern('/emails')).toBe(false)
    expect(isNonPageRoutePattern('/errors/404')).toBe(false)

    expect(isNonPageRoutePattern('/components/card')).toBe(true)
    expect(isNonPageRoutePattern('/layouts/app')).toBe(true)
    expect(isNonPageRoutePattern('/partials/nav')).toBe(true)
    expect(isNonPageRoutePattern('/emails/reset')).toBe(true)
    expect(isNonPageRoutePattern('/v2/admin/partials/banner')).toBe(true)
  })
})

// =============================================================================
// 8. Codegen Edge Cases
// =============================================================================

describe('codegen edge cases', () => {
  function makeRoute(pattern: string, overrides: Partial<Route> = {}): Route {
    const { regex, params } = patternToRegex(pattern, { page: true })
    return {
      pattern,
      regex,
      params,
      filePath: path.join(process.cwd(), 'pages', `${pattern === '/' ? 'index' : pattern.slice(1)}.stx`),
      isDynamic: params.length > 0,
      ...overrides,
    }
  }

  test('generateRouteTypes emits empty fallback when no page routes remain after filtering', () => {
    const outDir = path.join(makeTempDir('stx-codegen-empty-'), 'nested', '.stx')
    generateRouteTypes([
      makeRoute('/components/btn'),
      makeRoute('/emails/welcome'),
      makeRoute('/admin/partials/header'),
    ], outDir)

    const content = fs.readFileSync(path.join(outDir, 'route-types.d.ts'), 'utf8')
    expect(content).toContain('No page routes found')
    expect(content).toContain('export {}')
    expect(content).not.toContain('interface KnownRoutes')
  })

  test('generateRouteTypes emits static, required, optional, and catch-all params and filters non-page routes', () => {
    const outDir = makeTempDir('stx-codegen-types-')
    const routes: Route[] = [
      makeRoute('/'),
      makeRoute('/users/:id'),
      makeRoute('/settings/:tab?'),
      makeRoute('/docs/:slug*'),
      makeRoute('/:org/:repo/tree/:ref/:path*'),
      makeRoute('/layouts/app'),
      makeRoute('/components'),
    ]

    generateRouteTypes(routes, outDir)
    const content = fs.readFileSync(path.join(outDir, 'route-types.d.ts'), 'utf8')

    expect(content).toContain(`declare module '@stacksjs/stx' {`)
    expect(content).toContain(`'/': {  }`)
    expect(content).toContain(`'/users/:id': { id: string }`)
    expect(content).toContain(`'/settings/:tab?': { tab?: string }`)
    expect(content).toContain(`'/docs/:slug*': { slug: string }`)
    expect(content).toContain(`'/:org/:repo/tree/:ref/:path*': { org: string; repo: string; ref: string; path: string }`)
    expect(content).toContain(`'/components': {  }`)
    expect(content).not.toContain('/layouts/app')
    expect(content).toContain('export {}')
  })

  test('generateRouteTypes is idempotent and does not rewrite identical file', () => {
    const outDir = makeTempDir('stx-codegen-idempotent-')
    const target = path.join(outDir, 'route-types.d.ts')
    const routes = [makeRoute('/about')]

    generateRouteTypes(routes, outDir)
    const pastTime = new Date(Date.now() - 60_000)
    fs.utimesSync(target, pastTime, pastTime)
    const mtimeBefore = fs.statSync(target).mtimeMs

    generateRouteTypes(routes, outDir)
    const mtimeAfter = fs.statSync(target).mtimeMs
    expect(mtimeAfter).toBe(mtimeBefore)
  })

  test('generateRouteTypes swallows filesystem errors when target cannot be written', () => {
    const outDir = makeTempDir('stx-codegen-err-')
    // Create a directory at the exact target filename so readFileSync/writeFileSync throws EISDIR
    fs.mkdirSync(path.join(outDir, 'route-types.d.ts'))
    expect(() => generateRouteTypes([makeRoute('/ok')], outDir)).not.toThrow()
  })

  test('generateRouteManifest filters non-page routes, includes layouts, and creates nested outputDir', () => {
    const root = makeTempDir('stx-codegen-manifest-')
    const pagesDir = path.join(root, 'pages')
    const outDir = path.join(root, 'deep', '.stx')
    const layoutPath = path.join(pagesDir, '_layout.stx')

    const routes: Route[] = [
      makeRoute('/', { filePath: path.join(pagesDir, 'index.stx'), layout: layoutPath }),
      makeRoute('/posts/:id', { filePath: path.join(pagesDir, 'posts', '[id].stx') }),
      makeRoute('/partials/footer', { filePath: path.join(pagesDir, 'partials', 'footer.stx') }),
      makeRoute('/emails/invite', { filePath: path.join(pagesDir, 'emails', 'invite.stx') }),
    ]

    generateRouteManifest(routes, outDir, pagesDir)
    const content = fs.readFileSync(path.join(outDir, 'routes.ts'), 'utf8')

    expect(content).toContain('export const routes = [')
    expect(content).toContain(`pattern: '/'`)
    expect(content).toContain(`isDynamic: false`)
    expect(content).toContain(`layout: '`)
    expect(content).toContain(`pattern: '/posts/:id'`)
    expect(content).toContain(`isDynamic: true, params: ["id"]`)
    expect(content).not.toContain('/partials/footer')
    expect(content).not.toContain('/emails/invite')
    expect(content).toContain('] as const')
    expect(content).toContain(`export type RouteName = typeof routes[number]['pattern']`)
  })
})
