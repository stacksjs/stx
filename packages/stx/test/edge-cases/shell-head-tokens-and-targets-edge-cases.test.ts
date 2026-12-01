import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { applyHtmlAttrs, buildHtmlAttrs, cloakStyleFragment, ensureDocumentShell, generateDocumentShell, hasDocumentShell, headScriptAttributes, hoistLeadingHeadTags, HTML_ATTRS_MARKER, HTML_CLASS_MARKER, injectCloakStyle, injectConfigHeadTags, inlineScriptContent, mergeHtmlAttrs, metaDedupKey, startsDocument } from '../../src/document-shell'
import { APP_HEAD_KEYS, nearestHeadKey, normalizeHeadKeys, resetHeadKeyWarnings, USE_HEAD_KEYS } from '../../src/head-keys'
import { BOOLEAN_ATTRIBUTE_SENTINEL, isBooleanAttributeSentinel, stripControlChars } from '../../src/prop-sentinels'
import { looksLikeGlob, resolveStxTargets } from '../../src/resolve-stx-targets'
import { roleShortcuts } from '../../src/role-shortcuts'
import { DENSITY_TOKENS, densityFontSizes, densitySpacing, densityTokenCSS, densityTokenNames, SEMANTIC_TOKENS, semanticColors, semanticTokenCSS, semanticTokenNames, SHAPE_TOKENS, shapeRadii, shapeTokenCSS, shapeTokenNames, unknownRoleNames } from '../../src/theme-tokens'

describe('document-shell edge cases', () => {
  it('dedupes meta keys accurately across name, property, charset, http-equiv, and unknown', () => {
    expect(metaDedupKey({ name: 'description', content: 'x' })).toBe('name="description"')
    expect(metaDedupKey({ property: 'og:title', content: 'x' })).toBe('property="og:title"')
    expect(metaDedupKey({ charset: 'UTF-8' })).toBe('charset=')
    expect(metaDedupKey({ 'http-equiv': 'refresh', content: '5' })).toBe('http-equiv="refresh"')
    expect(metaDedupKey({ content: 'no-id' })).toBe('')
  })

  it('escapes </script> in JSON/importmap inline scripts while leaving JS untouched', () => {
    expect(inlineScriptContent({ type: 'application/ld+json', content: '{"a":"</script>"}' }))
      .toBe('{"a":"<\\/script>"}')
    expect(inlineScriptContent({ type: 'importmap', content: '{"imports":{"x":"</script>"}}' }))
      .toBe('{"imports":{"x":"<\\/script>"}}')
    expect(inlineScriptContent({ type: 'text/javascript', content: 'const re = /a\\/b/' }))
      .toBe('const re = /a\\/b/')
  })

  it('validates beforeRuntime head script invariants strictly', () => {
    const valid = headScriptAttributes({ content: 'window.__x=1', beforeRuntime: true, id: 'boot' })
    expect(valid.id).toBe('boot')
    expect(Object.keys(valid).some(k => k.includes('before'))).toBe(true)

    expect(() => headScriptAttributes({ src: '/a.js', content: '1', beforeRuntime: true })).toThrow('synchronous inline JavaScript')
    expect(() => headScriptAttributes({ content: '1', async: true, beforeRuntime: true })).toThrow('synchronous inline JavaScript')
    expect(() => headScriptAttributes({ content: '1', defer: true, beforeRuntime: true })).toThrow('synchronous inline JavaScript')
    expect(() => headScriptAttributes({ content: '   ', beforeRuntime: true })).toThrow('synchronous inline JavaScript')
    expect(() => headScriptAttributes({ content: '1', type: 'module', beforeRuntime: true })).toThrow('synchronous inline JavaScript')
    expect(() => headScriptAttributes({ content: '1', type: 'text/javascript', beforeRuntime: true })).not.toThrow()
  })

  it('buildHtmlAttrs, mergeHtmlAttrs, and applyHtmlAttrs union classes, drop unsafe names, and escape $&', () => {
    const attrs = buildHtmlAttrs({
      'lang': 'fr',
      'class': 'h-full antialiased',
      'data-theme': 'dark',
      'bad attr!': 'evil',
    }, 'en')
    expect(attrs).toContain('lang="fr"')
    expect(attrs).toContain('class="h-full antialiased"')
    expect(attrs).toContain('data-theme="dark"')
    expect(attrs).toContain(`${HTML_CLASS_MARKER}="h-full antialiased"`)
    expect(attrs).toContain(`${HTML_ATTRS_MARKER}="data-theme"`)
    expect(attrs).not.toContain('bad attr!')

    const merged = mergeHtmlAttrs({ class: 'a b', lang: 'en' }, { class: 'b c', dir: 'rtl' })
    expect(merged).toEqual({ class: 'a b c', lang: 'en', dir: 'rtl' })

    // applyHtmlAttrs must not expand $&/$1 in attribute values and must preserve existing classes
    const doc = '<html lang="en" class="base"><head></head><body></body></html>'
    const applied = applyHtmlAttrs(doc, { 'class': 'base extra', 'data-price': '$& $1 $100' })
    expect(applied).toContain('class="base extra"')
    expect(applied).toContain('data-price="$&amp; $1 $100"')
    expect(applied).toContain(`${HTML_CLASS_MARKER}="extra"`)
    expect(applied).toContain(`${HTML_ATTRS_MARKER}="data-price"`)
    expect(applyHtmlAttrs('<div>no html tag</div>', { class: 'x' })).toBe('<div>no html tag</div>')
  })

  it('hoistLeadingHeadTags hoists leading link/style/meta while preserving comments, scripts, and mid-body styles', () => {
    const input = '<!-- comment --><link rel="stylesheet" href="/a.css"><script>init()</script><style>.a{}</style><div>Body<style>.inline{}</style></div>'
    const { body, hoisted } = hoistLeadingHeadTags(input)
    expect(hoisted).toEqual(['<link rel="stylesheet" href="/a.css">', '<style>.a{}</style>'])
    expect(body).toContain('<!-- comment -->')
    expect(body).toContain('<script>init()</script>')
    expect(body).toContain('<style>.inline{}</style>')
    expect(body).not.toContain('<link rel="stylesheet"')
  })

  it('startsDocument & hasDocumentShell skip leading comments/scripts/styles and ignore <!DOCTYPE inside body', () => {
    expect(startsDocument('<!DOCTYPE html><html></html>')).toBe(true)
    expect(startsDocument('  <!-- c --><script>1</script><style>a{}</style><html lang="en">')).toBe(true)
    expect(startsDocument('<div>Example: <!DOCTYPE html></div>')).toBe(false)
    expect(startsDocument('<!-- unclosed <!DOCTYPE html>')).toBe(false)
    expect(startsDocument('<script>unclosed <!DOCTYPE html>')).toBe(false)
    expect(hasDocumentShell('  <html><body>hi</body></html>')).toBe(true)
    expect(hasDocumentShell('<div>fragment</div>')).toBe(false)
  })

  it('generateDocumentShell escapes title unless titleIsHtml, dedupes default meta, and injects cloak idempotently', () => {
    const shell = generateDocumentShell(
      '<meta name="viewport" content="width=device-width, viewport-fit=cover"><p>Hello</p>',
      {
        title: 'Default',
        meta: [{ charset: 'UTF-16' }, { name: 'description', content: 'Desc' }],
      },
      { title: 'A & </title><script>alert(1)</script>' },
    )
    expect(shell).toContain('<title>A &amp; &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>')
    expect(shell.match(/charset=/g)?.length).toBe(1)
    expect(shell).toContain('charset="UTF-16"')
    expect(shell.match(/name="viewport"/g)?.length).toBe(1)
    expect(shell).toContain('viewport-fit=cover')

    const htmlTitleShell = generateDocumentShell('<p>Hi</p>', {}, { title: 'Caf&eacute; &amp; Bar', titleIsHtml: true })
    expect(htmlTitleShell).toContain('<title>Caf&eacute; &amp; Bar</title>')

    // Cloak style injection is idempotent and returns null if already present or no </head>
    expect(cloakStyleFragment(shell)).toBeNull()
    expect(cloakStyleFragment('<div>no head</div>')).toBeNull()
    const rawDoc = '<html><head><title>X</title></head><body></body></html>'
    const once = injectCloakStyle(rawDoc)
    expect(once).toContain('data-stx-cloak')
    expect(injectCloakStyle(once)).toBe(once)

    // injectConfigHeadTags dedupes existing tags
    const injected = injectConfigHeadTags(rawDoc, {
      meta: [{ name: 'author', content: 'Chris' }],
      link: [{ rel: 'icon', href: '/fav.ico' }],
      script: [{ src: '/app.js' }, { content: 'window.a=1' }],
      headRaw: '<noscript>hi</noscript>',
    })
    expect(injectConfigHeadTags(injected, {
      meta: [{ name: 'author', content: 'Chris' }],
      link: [{ rel: 'icon', href: '/fav.ico' }],
      script: [{ src: '/app.js' }, { content: 'window.a=1' }],
      headRaw: '<noscript>hi</noscript>',
    })).toBe(injected)

    // ensureDocumentShell leaves complete documents untouched
    expect(ensureDocumentShell(rawDoc)).toBe(rawDoc)
    expect(ensureDocumentShell('<p>frag</p>')).toContain('<!DOCTYPE html>')
  })
})

describe('head-keys edge cases', () => {
  afterEach(() => {
    resetHeadKeyWarnings()
  })

  it('suggests nearest head keys for typos, case mismatches, and plurals without false matches on short keys', () => {
    expect(nearestHeadKey('bodyclass', APP_HEAD_KEYS)).toBe('bodyClass')
    expect(nearestHeadKey('links', APP_HEAD_KEYS)).toBe('link')
    expect(nearestHeadKey('metta', APP_HEAD_KEYS)).toBe('meta')
    expect(nearestHeadKey('totallyUnknownKey', APP_HEAD_KEYS)).toBeUndefined()
    // Short key edit-distance boundary: 'long' is 1 edit from 'lang'
    expect(nearestHeadKey('long', APP_HEAD_KEYS)).toBe('lang')
    expect(nearestHeadKey('xyz', APP_HEAD_KEYS)).toBeUndefined()
  })

  it('folds plural list aliases, warns once per message, and handles non-objects', () => {
    const warnings: string[] = []
    const origWarn = console.warn
    console.warn = mock((msg: string) => warnings.push(msg))
    try {
      expect(normalizeHeadKeys(null, { known: APP_HEAD_KEYS, source: 'app.head' })).toEqual({})
      expect(normalizeHeadKeys(undefined, { known: APP_HEAD_KEYS, source: 'app.head' })).toEqual({})

      const clean = { title: 'Hi', link: [{ rel: 'icon', href: '/a' }] }
      expect(normalizeHeadKeys(clean, { known: APP_HEAD_KEYS, source: 'app.head' })).toBe(clean)
      expect(warnings.length).toBe(0)

      const withPlurals = {
        link: [{ rel: 'icon', href: '/1' }],
        links: [{ rel: 'stylesheet', href: '/2' }],
        styles: [{ content: 'a{}' }],
        bodyclass: 'x',
        zzzUnknown: 1,
      }
      const normalized = normalizeHeadKeys(withPlurals, { known: APP_HEAD_KEYS, source: 'app.head' }) as Record<string, unknown>
      expect(normalized.link).toEqual([{ rel: 'icon', href: '/1' }, { rel: 'stylesheet', href: '/2' }])
      expect(normalized.links).toBeUndefined()
      expect(warnings.some(w => w.includes('reading it as app.head.link'))).toBe(true)
      expect(warnings.some(w => w.includes('Use `link` with rel'))).toBe(true)
      expect(warnings.some(w => w.includes('Did you mean `bodyClass`'))).toBe(true)
      expect(warnings.some(w => w.includes('Known keys:'))).toBe(true)

      // Memoized on same object + deduplicated warning on new identical object
      const prevCount = warnings.length
      normalizeHeadKeys({ bodyclass: 'y' }, { known: APP_HEAD_KEYS, source: 'app.head' })
      expect(warnings.length).toBe(prevCount)

      // USE_HEAD_KEYS allows styles -> style folding
      const useHeadNorm = normalizeHeadKeys({ styles: [{ content: 'p{}' }] }, { known: USE_HEAD_KEYS, source: 'useHead' }) as Record<string, unknown>
      expect(useHeadNorm.style).toEqual([{ content: 'p{}' }])
    }
    finally {
      console.warn = origWarn
    }
  })
})

describe('prop-sentinels & role-shortcuts edge cases', () => {
  it('identifies boolean sentinel strictly and strips embedded NUL bytes', () => {
    expect(isBooleanAttributeSentinel(BOOLEAN_ATTRIBUTE_SENTINEL)).toBe(true)
    expect(isBooleanAttributeSentinel('')).toBe(false)
    expect(isBooleanAttributeSentinel(true)).toBe(false)
    expect(isBooleanAttributeSentinel(null)).toBe(false)
    expect(isBooleanAttributeSentinel('stx-boolean-attribute')).toBe(false)

    expect(stripControlChars('clean string')).toBe('clean string')
    expect(stripControlChars(`a${BOOLEAN_ATTRIBUTE_SENTINEL}b\0c`)).toBe('astx-boolean-attributebc')
    expect(stripControlChars('\0\0\0')).toBe('')
  })

  it('exposes complete roleShortcuts definitions', () => {
    for (const key of ['btn-primary', 'btn-secondary', 'btn-ghost', 'btn-danger', 'input', 'panel', 'badge', 'badge-accent', 'badge-success', 'badge-warning', 'badge-danger', 'badge-info']) {
      expect(typeof roleShortcuts[key]).toBe('string')
      expect(roleShortcuts[key].length).toBeGreaterThan(0)
    }
  })
})

describe('theme-tokens edge cases', () => {
  const miniPalette = {
    white: '#ffffff',
    neutral: { 50: '#fafafa', 100: '#f5f5f5', 200: '#e5e5e5', 300: '#d4d4d4', 400: '#a3a3a3', 500: '#737373', 600: '#525252', 700: '#404040', 800: '#262626', 900: '#171717' },
    blue: { 100: '#dbeafe', 200: '#bfdbfe', 300: '#93c5fd', 400: '#60a5fa', 500: '#3b82f6', 600: '#2563eb', 700: '#1d4ed8', 800: '#1e40af', 900: '#1e3a8a' },
    cyan: { 100: '#cffafe', 200: '#a5f3fc', 400: '#22d3ee', 500: '#06b6d4', 600: '#0891b2', 700: '#0e7490', 800: '#155e75', 900: '#164e63' },
    red: { 100: '#fee2e2', 200: '#fecaca', 300: '#fca5a5', 400: '#f87171', 500: '#ef4444', 600: '#dc2626', 700: '#b91c1c', 800: '#991b1b', 900: '#7f1d1d' },
    green: { 100: '#dcfce7', 200: '#bbf7d0', 400: '#4ade80', 500: '#22c55e', 600: '#16a34a', 700: '#15803d', 800: '#166534', 900: '#14532d' },
    yellow: { 100: '#fef9c3', 200: '#fef08a', 400: '#facc15', 500: '#eab308', 600: '#ca8a04', 700: '#a16207', 800: '#854d0e', 900: '#713f12' },
    purple: { 100: '#f3e8ff', 200: '#e9d5ff', 400: '#c084fc', 500: '#a855f7', 600: '#9333ea', 700: '#7e22ce', 800: '#6b21a8', 900: '#581c87' },
    emerald: { 500: '#10b981', 600: '#059669' },
  }

  it('resolves semantic colors, overrides, literal CSS colors, and returns empty CSS on empty palette', () => {
    expect(semanticTokenCSS({})).toBe('')
    expect(semanticColors({})).toEqual({})

    const colors = semanticColors(miniPalette)
    expect(Object.keys(colors).length).toBe(Object.keys(SEMANTIC_TOKENS).length)
    expect(colors.fg).toBe('var(--stx-fg, #171717)')

    const css = semanticTokenCSS(miniPalette, {
      'accent': { light: 'emerald-600', dark: 'oklch(0.7 0.2 150)' },
      'panel': '#123456',
      'fg': { light: 'not-a-valid-color' }, // falls back to stock shade
    })
    expect(css).toContain('--stx-accent: #059669;')
    expect(css).toContain('--stx-accent: oklch(0.7 0.2 150);')
    expect(css).toContain('--stx-panel: #123456;')
    expect(css).toContain('--stx-fg: #171717;')
    expect(semanticTokenNames().length).toBe(Object.keys(SEMANTIC_TOKENS).length)
  })

  it('reports unknown role, shape, and density names and emits shape/density tokens', () => {
    expect(unknownRoleNames()).toEqual([])
    expect(unknownRoleNames({
      roles: { accent: '#000', nope: '#fff' },
      shapes: { control: '4px', mystery: '2px' },
      density: { 'control-px': '1rem', 'bogus': '2rem' },
    })).toEqual(['roles.nope', 'shapes.mystery', 'density.bogus'])

    expect(shapeRadii().control).toBe('var(--stx-radius-control, 0.375rem)')
    expect(shapeTokenCSS({ control: '9999px' })).toContain('--stx-radius-control: 9999px;')
    expect(shapeTokenNames().length).toBe(Object.keys(SHAPE_TOKENS).length)

    expect(densitySpacing()['control-x']).toBe('var(--stx-control-px, 1rem)')
    expect(densityFontSizes().control).toEqual([
      'var(--stx-control-text, 1rem)',
      { lineHeight: 'var(--stx-control-leading, 1.5rem)' },
    ])
    expect(densityTokenCSS({ 'cell-px': '2rem' })).toContain('--stx-cell-px: 2rem;')
    expect(densityTokenNames().length).toBe(Object.keys(DENSITY_TOKENS).length)
  })
})

describe('resolve-stx-targets edge cases', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('detects glob characters accurately', () => {
    expect(looksLikeGlob('pages/**/*.stx')).toBe(true)
    expect(looksLikeGlob('a?.stx')).toBe(true)
    expect(looksLikeGlob('a[0-9].stx')).toBe(true)
    expect(looksLikeGlob('{a,b}.stx')).toBe(true)
    expect(looksLikeGlob('pages/index.stx')).toBe(false)
    expect(looksLikeGlob('pages')).toBe(false)
  })

  it('resolves files, directories (recursive/non-recursive), globs, deduplicates, and ignores node_modules/dist/custom', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stx-targets-'))
    dirs.push(root)

    mkdirSync(join(root, 'pages', 'sub'), { recursive: true })
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
    mkdirSync(join(root, 'dist'), { recursive: true })
    mkdirSync(join(root, 'ignored'), { recursive: true })

    writeFileSync(join(root, 'pages', 'index.stx'), '<h1>Home</h1>')
    writeFileSync(join(root, 'pages', 'sub', 'about.stx'), '<h1>About</h1>')
    writeFileSync(join(root, 'pages', 'readme.md'), '# doc')
    writeFileSync(join(root, 'node_modules', 'pkg', 'dep.stx'), '<h1>Dep</h1>')
    writeFileSync(join(root, 'dist', 'built.stx'), '<h1>Built</h1>')
    writeFileSync(join(root, 'ignored', 'skip.stx'), '<h1>Skip</h1>')

    // Recursive directory scan
    const rec = await resolveStxTargets(['pages'], { cwd: root })
    expect(rec).toEqual([
      join(root, 'pages', 'index.stx'),
      join(root, 'pages', 'sub', 'about.stx'),
    ])

    // Non-recursive directory scan
    const flat = await resolveStxTargets(['pages'], { cwd: root, recursive: false })
    expect(flat).toEqual([join(root, 'pages', 'index.stx')])

    // Explicit non-.stx file is honored; missing & empty targets are skipped
    const explicit = await resolveStxTargets(['', 'missing.stx', 'pages/readme.md', 'pages/index.stx', 'pages/index.stx'], { cwd: root })
    expect(explicit).toEqual([
      join(root, 'pages', 'index.stx'),
      join(root, 'pages', 'readme.md'),
    ])

    // Glob excludes node_modules, dist, and ignorePaths; unwalkable absolute glob returns []
    const globbed = await resolveStxTargets(['**/*.stx', '/definitely/does/not/exist/**/*.stx'], {
      cwd: root,
      ignorePaths: ['ignored'],
    })
    expect(globbed).toEqual([
      join(root, 'pages', 'index.stx'),
      join(root, 'pages', 'sub', 'about.stx'),
    ])
  })
})
