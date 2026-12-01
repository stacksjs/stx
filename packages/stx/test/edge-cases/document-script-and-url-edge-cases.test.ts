import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { findBodyOpenTag, hasBodyOpenTag, replaceBodyOpenTag } from '../../src/find-body-tag'
import { findFirstScriptTag } from '../../src/first-script-tag'
import { inlineEventHandlers, scriptAttributes, scriptContainsCode } from '../../src/script-attributes'
import { classifyAllScripts, classifyScript } from '../../src/script-classifier'
import { escapeJsonForScript, toScriptJson } from '../../src/script-json'
import { resolveSiteUrl, SITE_URL_FALLBACK, siteUrlFallbackWarning } from '../../src/site-url'

describe('find-body-tag edge cases', () => {
  it('skips <body mentions inside comments, style blocks, and scripts before real <body>', () => {
    const html = [
      '<!DOCTYPE html>',
      '<html><head>',
      '<!-- mention <body class="fake-comment"> here -->',
      '<style>/* style <body> note */ body { margin: 0; }</style>',
      '<script>const fake = "<body id=fake>";</script >',
      '</head>',
      '<body class="real-body" data-app="1"><h1>Hi</h1></body>',
      '</html>',
    ].join('\n')

    const match = findBodyOpenTag(html)
    expect(match).not.toBeNull()
    expect(match!.tag).toBe('<body class="real-body" data-app="1">')
    expect(match!.attrs).toBe(' class="real-body" data-app="1"')
    expect(hasBodyOpenTag(html)).toBe(true)

    const replaced = replaceBodyOpenTag(html, (_tag, attrs) => `<body${attrs} data-stx="ok">`)
    expect(replaced).toContain('<!-- mention <body class="fake-comment"> here -->')
    expect(replaced).toContain('<body class="real-body" data-app="1" data-stx="ok">')
  })

  it('handles uppercase BODY, missing body, and unterminated skip regions', () => {
    expect(findBodyOpenTag('')).toBeNull()
    expect(hasBodyOpenTag('<div>no body</div>')).toBe(false)
    expect(replaceBodyOpenTag('<div>no body</div>', () => 'X')).toBe('<div>no body</div>')

    // Unterminated comment/style/script swallows everything after it
    expect(findBodyOpenTag('<!-- unclosed comment <body>')).toBeNull()
    expect(findBodyOpenTag('<style>/* unclosed */ <body>')).toBeNull()
    expect(findBodyOpenTag('<script>const x = "<body>"')).toBeNull()

    // Uppercase BODY tag
    const upper = '<HTML><BODY class="U"></BODY></HTML>'
    const m = findBodyOpenTag(upper)
    expect(m?.tag).toBe('<BODY class="U">')
    expect(m?.index).toBe(6)

    // Tag prefix collision like <bodyguard> is not matched
    expect(findBodyOpenTag('<bodyguard>ok</bodyguard>')).toBeNull()
  })
})

describe('first-script-tag edge cases', () => {
  it('ignores scripts inside comments and style blocks and returns outer <template> offset', () => {
    const html = [
      '<!-- <script>fake1</script> -->',
      '<style>/* <script>fake2</script> */</style>',
      '<div id="app">',
      '<template :if="open"><template :if="inner"><script>console.log(1)</script></template></template>',
      '</div>',
    ].join('')

    const idx = findFirstScriptTag(html)
    expect(idx).toBe(html.indexOf('<template :if="open">'))
  })

  it('returns direct <script> offset after a closed <template> without scripts', () => {
    const html = '<template><div>inert</div></template><main></main><script type="module">1</script>'
    expect(findFirstScriptTag(html)).toBe(html.indexOf('<script'))
  })

  it('returns -1 when no executable script exists or regions are unterminated', () => {
    expect(findFirstScriptTag('')).toBe(-1)
    expect(findFirstScriptTag('<div>plain html</div>')).toBe(-1)
    expect(findFirstScriptTag('<scriptx>not a script</scriptx>')).toBe(-1)
    expect(findFirstScriptTag('<!-- unclosed <script>1</script>')).toBe(-1)
    expect(findFirstScriptTag('<style>unclosed <script>1</script>')).toBe(-1)
    // Extra stray closing </template> never underflows depth
    const stray = '</template><script>ok()</script>'
    expect(findFirstScriptTag(stray)).toBe(stray.indexOf('<script>'))
  })
})

describe('script-attributes & inlineEventHandlers edge cases', () => {
  it('parses double-quoted, single-quoted, unquoted, and boolean attributes case-insensitively', () => {
    const attrs = scriptAttributes(` server TYPE="module" data-id='abc' async defer nonce=xyz123 `)
    expect(attrs.get('server')).toBe(true)
    expect(attrs.get('type')).toBe('module')
    expect(attrs.get('data-id')).toBe('abc')
    expect(attrs.get('async')).toBe(true)
    expect(attrs.get('defer')).toBe(true)
    expect(attrs.get('nonce')).toBe('xyz123')
  })

  it('distinguishes executable script types from data/template types', () => {
    expect(scriptContainsCode(scriptAttributes(''))).toBe(true)
    expect(scriptContainsCode(scriptAttributes('type=""'))).toBe(true)
    expect(scriptContainsCode(scriptAttributes('type="module"'))).toBe(true)
    expect(scriptContainsCode(scriptAttributes('type="text/javascript"'))).toBe(true)
    expect(scriptContainsCode(scriptAttributes('type="application/typescript"'))).toBe(true)
    expect(scriptContainsCode(scriptAttributes('type="application/ecmascript"'))).toBe(true)

    expect(scriptContainsCode(scriptAttributes('type="application/json"'))).toBe(false)
    expect(scriptContainsCode(scriptAttributes('type="application/ld+json"'))).toBe(false)
    expect(scriptContainsCode(scriptAttributes('type="stx/island"'))).toBe(false)
    expect(scriptContainsCode(scriptAttributes('type="text/plain"'))).toBe(false)
  })

  it('yields only inline on* event handler values from opening tags', () => {
    const html = [
      '<button onclick="doClick()" ONKEYDOWN="key(event)" data-onclick="nope" on="ignored" on-click="ignored">Go</button>',
      '<div onmouseover=\'hover()\'></div>',
      '<span>plain onclick="ignored"</span>',
      '</button>',
    ].join('')

    expect(Array.from(inlineEventHandlers(html))).toEqual(['doClick()', 'key(event)', 'hover()'])
    expect(Array.from(inlineEventHandlers('<div>no handlers</div>'))).toEqual([])
  })
})

describe('script-classifier edge cases', () => {
  it('enforces classification priority: server > data-stx-scoped > signals > client > default server', () => {
    expect(classifyScript(' server', 'const x = state(1)', '<script server>const x = state(1)</script>').type).toBe('server')
    expect(classifyScript(' data-stx-scoped', 'const x = state(1)', '<script data-stx-scoped>const x = state(1)</script>').type).toBe('client')
    expect(classifyScript('', 'const c = state<number>(0)', '<script>const c = state<number>(0)</script>').type).toBe('signals')
    expect(classifyScript('', 'watchEffect(() => {})', '<script>watchEffect(() => {})</script>').type).toBe('signals')
    expect(classifyScript(' client', 'console.log(1)', '<script client>console.log(1)</script>').type).toBe('client')
    expect(classifyScript(' type="module"', 'import x from "y"', '<script type="module">import x from "y"</script>').type).toBe('client')
    expect(classifyScript(' src="/app.js"', '', '<script src="/app.js"></script>').type).toBe('client')
    expect(classifyScript('', 'const title = "Hi"', '<script>const title = "Hi"</script>').type).toBe('server')
  })

  it('skips script tags inside HTML comments but recovers after unterminated comment opener', () => {
    const withComment = [
      '<!-- mention <script server>const fake = 1 -->',
      '<script server>const real = 2</script>',
      '<script client>console.log("hi")</script>',
      '<script>const count = state(0)</script>',
    ].join('\n')

    const classified = classifyAllScripts(withComment)
    expect(classified.server.length).toBe(1)
    expect(classified.server[0].content).toBe('const real = 2')
    expect(classified.client.length).toBe(1)
    expect(classified.signals.length).toBe(1)

    // Unterminated comment must NOT hide trailing server script
    const unterminated = '<!-- dangling comment\n<script server>const secret = "x"</script>'
    const recovered = classifyAllScripts(unterminated)
    expect(recovered.server.length).toBe(1)
    expect(recovered.server[0].content).toContain('secret')
    expect(recovered.server[0].start).toBe(unterminated.indexOf('<script server>'))
  })
})

describe('script-json edge cases', () => {
  it('escapes closing script tags, angle brackets, and JS line separators while preserving JSON round-trip', () => {
    const payload = {
      xss: '</script><script>alert(1)</script>',
      upper: '</SCRIPT>',
      lineSep: 'a\u2028b\u2029c',
      nested: [{ ok: true, count: 0, nil: null }],
    }

    const escaped = toScriptJson(payload)
    expect(escaped).not.toContain('<')
    expect(escaped).not.toContain('>')
    expect(escaped).not.toContain('\u2028')
    expect(escaped).not.toContain('\u2029')
    expect(escaped).toContain('\\u003c/script\\u003e')
    expect(escaped).toContain('\\u2028')
    expect(escaped).toContain('\\u2029')

    expect(JSON.parse(escaped)).toEqual(payload)
    expect(escapeJsonForScript('{"a":"<>"}')).toBe('{"a":"\\u003c\\u003e"}')
  })
})

describe('site-url edge cases', () => {
  const dirs: string[] = []
  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('follows full precedence: explicit > stxConfig > site.config > env > fallback', async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'stx-site-url-'))
    dirs.push(emptyDir)

    // Explicit wins and normalizes trailing slash + bare host
    const fromExplicit = await resolveSiteUrl({
      explicit: '  example.org/docs/  ',
      stxConfig: { site: { url: 'https://other.org' } },
      cwd: emptyDir,
      env: { SITE_URL: 'https://env.org' },
    })
    expect(fromExplicit).toEqual({ url: 'https://example.org/docs', source: 'option' })

    // Invalid explicit falls through to stxConfig
    const fromStx = await resolveSiteUrl({
      explicit: '   ',
      stxConfig: { app: { url: 'http://app.example.com/' } },
      cwd: emptyDir,
      env: {},
    })
    expect(fromStx).toEqual({ url: 'http://app.example.com', source: 'stx.config', via: 'site.url' })

    // Env priority order
    const fromEnv = await resolveSiteUrl({
      cwd: emptyDir,
      env: { VERCEL_URL: 'preview.vercel.app', CF_PAGES_URL: 'https://cf.pages.dev' },
    })
    expect(fromEnv).toEqual({ url: 'https://preview.vercel.app', source: 'env', via: 'VERCEL_URL' })

    const fromStxEnv = await resolveSiteUrl({
      cwd: emptyDir,
      env: { STX_SITE_URL: 'https://primary.dev/', SITE_URL: 'https://secondary.dev' },
    })
    expect(fromStxEnv).toEqual({ url: 'https://primary.dev', source: 'env', via: 'STX_SITE_URL' })

    // Fallback when nothing configured
    const fallback = await resolveSiteUrl({ cwd: emptyDir, env: {} })
    expect(fallback).toEqual({ url: SITE_URL_FALLBACK, source: 'fallback' })
    expect(siteUrlFallbackWarning()).toContain('http://localhost')
  })

  it('loads site.config.ts from cwd and ignores broken config files gracefully', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stx-site-cfg-'))
    dirs.push(dir)
    mkdirSync(join(dir, '.config'), { recursive: true })
    writeFileSync(join(dir, '.config', 'site.config.ts'), 'export default { site: { url: "https://from-file.example/" } }\n')

    const res = await resolveSiteUrl({ cwd: dir, env: {} })
    expect(res).toEqual({ url: 'https://from-file.example', source: 'site.config', via: 'url' })

    // Broken site.config.ts falls through to env
    const brokenDir = mkdtempSync(join(tmpdir(), 'stx-site-broken-'))
    dirs.push(brokenDir)
    writeFileSync(join(brokenDir, 'site.config.ts'), 'throw new Error("boom")\n')
    const recovered = await resolveSiteUrl({ cwd: brokenDir, env: { URL: 'https://netlify.app/' } })
    expect(recovered).toEqual({ url: 'https://netlify.app', source: 'env', via: 'URL' })
  })
})
