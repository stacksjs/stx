import type { CspConfig } from '../../src/types'
import { afterEach, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { serializeSetCookie } from '../../src/cookie-serialize'
import {
  addNonceToInlineContent,
  apiCspPreset,
  clearNonce,
  createCspHeaders,
  cspDirective,
  cspNonceDirective,
  defaultCspConfig,
  generateCspHeader,
  generateCspMetaTag,
  generateNonce,
  getCspHeaderName,
  getCspPreset,
  getNonce,
  injectCspMetaTag,
  mergeCspDirectives,
  moderateCspPreset,
  processCspDirectives,
  registerCspDirectives,
  relaxedCspPreset,
  strictCspPreset,
  validateCspDirectives,
} from '../../src/csp'
import {
  compileCspExpression,
  compileCspExpressionParts,
  emitCspGlobalAccessors,
} from '../../src/csp-expression'
import {
  collectCspHashes,
  finalizeCspDocument,
  finalizeCspHashes,
  hashedCspDirectives,
  hashedCspHeader,
} from '../../src/csp-hashes'
import {
  csrfField,
  generateCsrfToken,
  getCsrfToken,
  processCsrfDirectives,
  resetCsrfToken,
  setCsrfToken,
  verifyCsrfToken,
} from '../../src/csrf'
import {
  defineForm,
  processErrorDirective,
  processErrorsDirective,
  processFormValidationDirectives,
  processHasErrorsDirective,
  useForm,
  v,
} from '../../src/forms-validation'
import {
  getOriginalMethod,
  methodField,
  processMethodDirectives,
} from '../../src/method-spoofing'
import {
  createRouteRuleResolver,
  validateRouteRules,
} from '../../src/route-rules'
import {
  compileVerificationStats,
  compileVerified,
  configureSafeEvaluator,
  createSafeContext,
  createSafeFunction,
  createSafeLoopFunction,
  freeIdentifiers,
  getExpressionSafetyReason,
  getExpressionSafetyRule,
  getSafeEvaluatorConfig,
  isExpressionSafe,
  isForExpressionSafe,
  isUsableParamName,
  resetSafeEvaluatorConfig,
  safeEvaluate,
  safeEvaluateArray,
  safeEvaluateCode,
  safeEvaluateCondition,
  safeEvaluateObject,
  SANITIZE_CACHE,
  sanitizeExpression,
  UnsafeExpressionError,
} from '../../src/safe-evaluator'
import {
  isDangerousUrl,
  sanitizeSubstitutedUrl,
  sanitizeUrlValue,
  schemeWindow,
  UNSAFE_URL_PREFIX,
  urlAttributeKind,
  urlSchemePosition,
} from '../../src/url-safety'

// =============================================================================
// 1. Safe Evaluator (safe-evaluator.ts)
// =============================================================================
describe('Safe Evaluator Security & Edge Cases (safe-evaluator.ts)', () => {
  afterEach(() => {
    resetSafeEvaluatorConfig()
  })

  it('blocks code execution, host globals, prototype manipulation, unicode escapes, and template-literal payloads', () => {
    const blocked = [
      'eval("1+1")',
      'Function("return 1")()',
      'setTimeout(() => {}, 0)',
      'setInterval(() => {}, 0)',
      'process.exit(1)',
      'require("fs")',
      'import("fs")',
      'window.location',
      'document.cookie',
      'globalThis.Bun',
      'Bun.spawn(["sh"])',
      'Deno.exit()',
      'Buffer.from("a")',
      'fetch("https://evil.test")',
      'obj.constructor',
      'obj.__proto__',
      'Array.prototype',
      'Reflect.get(obj, "a")',
      'new Proxy({}, {})',
      'Symbol("x")',
      'WeakMap',
      'WeakSet',
      'obj.__lookupGetter__',
      'fn.bind(null)',
      'fn.call(null)',
      'fn.apply(null, [])',
      'delete obj.a',
      'this.secret',
      '\\u0065val("1")',
      '\\u{65}val("1")',
      '`hello ${eval("1")}`',
      '`hello ${Bun.env}`',
      '__stx_safe_ctors.Date',
      'new Function("return 1")()',
      'new Set([1, 2])',
      'new Date',
      'new obj.Date()',
      'new ""Date()',
    ]

    for (const expr of blocked) {
      expect(isExpressionSafe(expr)).toBe(false)
      expect(getExpressionSafetyRule(expr)).not.toBeNull()
      expect(getExpressionSafetyReason(expr)).not.toBeNull()
      expect(() => sanitizeExpression(expr)).toThrow(UnsafeExpressionError)
      expect(safeEvaluate(expr, { obj: { a: 1 }, fn: () => 1 })).toBeUndefined()
    }
  })

  it('allows harmless string literals containing dangerous words and allowlisted constructors', () => {
    expect(safeEvaluate('"__proto__"', {})).toBe('__proto__')
    expect(safeEvaluate('"eval(1) constructor process"', {})).toBe('eval(1) constructor process')
    expect(safeEvaluate('obj.new', { obj: { new: 'fresh' } })).toBe('fresh')
    expect(safeEvaluate('new Date(0).getUTCFullYear()', {})).toBe(1970)
    expect(safeEvaluate('new URL("https://example.com/a").hostname', {})).toBe('example.com')
    expect(safeEvaluate('new URLSearchParams("a=1&b=2").get("b")', {})).toBe('2')
    expect(safeEvaluate('new Intl.NumberFormat("en-US").format(1000)', {})).toBe('1,000')
    expect(getExpressionSafetyRule('a + b')).toBeNull()
    expect(getExpressionSafetyReason('a + b')).toBeNull()
  })

  it('enforces bracket notation policy for string literals, dangerous keys, and dynamic identifiers', () => {
    // Numeric indexing is always allowed
    expect(safeEvaluate('arr[1]', { arr: ['a', 'b'] })).toBe('b')

    // String bracket access blocked by default
    expect(isExpressionSafe('obj["name"]')).toBe(false)
    expect(safeEvaluate('obj["name"]', { obj: { name: 'Ada' } })).toBeUndefined()

    // Compound dynamic bracket access is always blocked
    expect(isExpressionSafe('obj[a + b]')).toBe(false)

    // Single dynamic identifier checked at runtime against dangerous keys
    expect(safeEvaluate('row[col]', { row: { title: 'Hi' }, col: 'title' })).toBe('Hi')
    expect(safeEvaluate('row[col]', { row: { title: 'Hi' }, col: '__proto__' })).toBeUndefined()
    expect(safeEvaluate('row[col]', { row: { title: 'Hi' }, col: 'constructor' })).toBeUndefined()
    expect(safeEvaluate('row[col]', { row: { title: 'Hi' }, col: 'prototype' })).toBeUndefined()

    // Enabling allowBracketNotation allows safe string keys but still blocks dangerous keys
    configureSafeEvaluator({ allowBracketNotation: true })
    expect(getSafeEvaluatorConfig().allowBracketNotation).toBe(true)
    expect(safeEvaluate('obj["name"]', { obj: { name: 'Ada' } })).toBe('Ada')
    expect(isExpressionSafe('obj["__proto__"]')).toBe(false)
    expect(isExpressionSafe('obj["constructor"]')).toBe(false)
    expect(isExpressionSafe('obj["prototype"]')).toBe(false)
  })

  it('sanitizes context objects, respects maxSanitizeDepth, uses SANITIZE_CACHE, and strips dangerous Object reflection', () => {
    // SAFE_OBJECT exposes data methods but not reflection methods
    expect(safeEvaluate('Object.keys(obj)', { obj: { a: 1, b: 2 } })).toEqual(['a', 'b'])
    expect(safeEvaluate('typeof Object.getPrototypeOf', {})).toBe('undefined')
    expect(safeEvaluate('typeof Object.getOwnPropertyDescriptor', {})).toBe('undefined')

    // Double underscore keys stripped, single underscore preserved
    const ctx = createSafeContext({
      _id: 42,
      __internal: 'secret',
      process: 'spoofed',
      nested: { ok: true, __hidden: 1, constructor: 'bad', prototype: 'bad' },
      date: new Date(0),
      regex: /abc/,
    })
    expect(ctx._id).toBe(42)
    expect(ctx.__internal).toBeUndefined()
    expect(ctx.process).toBeUndefined()
    expect((ctx.nested as Record<string, unknown>).ok).toBe(true)
    expect((ctx.nested as Record<string, unknown>).__hidden).toBeUndefined()
    expect(ctx.date instanceof Date).toBe(true)
    expect(ctx.regex instanceof RegExp).toBe(true)

    // Depth truncation
    configureSafeEvaluator({ maxSanitizeDepth: 2 })
    const deep = { a: { b: { c: 1 } } }
    const deepCtx = createSafeContext({ deep })
    expect(((deepCtx.deep as Record<string, unknown>).a as Record<string, unknown>).b).toBe('[Object too deep]')

    // SANITIZE_CACHE reuses sanitized reference
    const shared = { x: 1 }
    const cache = new WeakMap<object, unknown>()
    const ctxWithCache: Record<string | symbol, unknown> = { shared, [SANITIZE_CACHE]: cache }
    const s1 = createSafeContext(ctxWithCache as Record<string, unknown>)
    const s2 = createSafeContext(ctxWithCache as Record<string, unknown>)
    expect(s1.shared).toBe(s2.shared)
  })

  it('handles reserved context keys, missing-identifier retries, fail-closed conditions, and array/object helpers', () => {
    // Reserved/invalid param names in context do not crash evaluation
    expect(safeEvaluate('label', { 'class': 'btn', 'for': 'email', 'data-id': '1', 'let': 2, 'label': 'Save' })).toBe('Save')

    // Missing identifier retry lets ternary fallback work
    expect(safeEvaluate('missingVar ? missingVar.title : fallback', { fallback: 'Default' })).toBe('Default')

    // safeEvaluateCondition fails closed on missing/withheld identifiers even when negated
    expect(safeEvaluateCondition('!neverDefined', {})).toBe(false)
    expect(safeEvaluateCondition('!isHidden', { isHidden: false })).toBe(true)

    const origWarn = console.warn
    const warns: string[] = []
    console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(' ')) }
    try {
      expect(safeEvaluateCondition('__secretRows.length > 0', { __secretRows: [1, 2] })).toBe(false)
    }
    finally {
      console.warn = origWarn
    }
    expect(warns.some(w => w.includes('__secretRows'))).toBe(true)

    // safeEvaluateArray guards against bad array-like lengths
    expect(safeEvaluateArray('x', { x: [1, 2] })).toEqual([1, 2])
    expect(safeEvaluateArray('x', { x: { 0: 'a', 1: 'b', length: 2 } })).toEqual(['a', 'b'])
    expect(safeEvaluateArray('x', { x: { length: Number.POSITIVE_INFINITY } })).toEqual([])
    expect(safeEvaluateArray('x', { x: { length: Number.NaN } })).toEqual([])
    expect(safeEvaluateArray('x', { x: { length: -1 } })).toEqual([])
    expect(safeEvaluateArray('x', { x: { length: 2.5 } })).toEqual([])
    expect(safeEvaluateArray('x', { x: 'not-array' })).toEqual([])

    // safeEvaluateObject rejects arrays and primitives
    expect(safeEvaluateObject('x', { x: { a: 1 } })).toEqual({ a: 1 })
    expect(safeEvaluateObject('x', { x: [1, 2] })).toEqual({})
    expect(safeEvaluateObject('x', { x: 42 })).toEqual({})
  })

  it('validates safeEvaluateCode, loop functions, compileVerified, freeIdentifiers, and isUsableParamName', () => {
    expect(safeEvaluateCode('return a + b;', { a: 3, b: 4 })).toBe(7)
    expect(safeEvaluateCode('return eval("1");', {})).toBeUndefined()
    expect(safeEvaluateCode(`return "${'a'.repeat(70_000)}";`, {})).toBeUndefined()

    expect(isForExpressionSafe('let i = 0; i < 5; i++')).toBe(true)
    expect(isForExpressionSafe('let [k, v] of entries')).toBe(true)
    expect(isForExpressionSafe('let i = 0; EVAL("1"); i++')).toBe(false)

    const forLoop = createSafeLoopFunction('for', 'let i = 0; i < n; i++', '[{{ i }}:${notInterpolated}]', ['n'])
    expect(forLoop(3)).toBe('[0:${notInterpolated}][1:${notInterpolated}][2:${notInterpolated}]')

    const origWarn = console.warn
    console.warn = () => {}
    try {
      const whileLoop = createSafeLoopFunction('while', 'true', 'x', [], 3)
      const out = whileLoop()
      expect(out).toContain('xxx')
      expect(out).toContain('Maximum iterations exceeded')
    }
    finally {
      console.warn = origWarn
    }

    expect(() => createSafeLoopFunction('while', 'true', 'x', [], 0)).toThrow(RangeError)
    expect(() => createSafeLoopFunction('for', 'eval("x")', 'x', [])).toThrow()

    const statsBefore = compileVerificationStats()
    const fn = compileVerified(['__stx_compile_probe', 'x'], 'return x * 2')
    expect(fn('ignored', 21)).toBe(42)
    expect(compileVerificationStats().compiles).toBeGreaterThan(statsBefore.compiles)

    expect(freeIdentifiers('section.label + { key: value }["k"] + "str"')).toEqual(['section', 'value'])
    expect(isUsableParamName('valid_1')).toBe(true)
    expect(isUsableParamName('class')).toBe(false)
    expect(isUsableParamName('let')).toBe(false)
    expect(isUsableParamName('arguments')).toBe(false)
    expect(isUsableParamName('data-id')).toBe(false)

    // createSafeFunction respects onMissingIdentifier
    const missing: string[] = []
    const safeFn = createSafeFunction('ghost || ok', ['ok'], name => missing.push(name))
    expect(safeFn('present')).toBe('present')
    expect(missing).toEqual(['ghost'])
  })
})

// =============================================================================
// 2. CSRF Protection (csrf.ts)
// =============================================================================
describe('CSRF Protection Edge Cases (csrf.ts)', () => {
  afterEach(() => {
    resetCsrfToken()
  })

  it('generates tokens of requested lengths and supports reset/set/get', () => {
    const t40 = generateCsrfToken()
    expect(t40.length).toBe(40)
    expect(getCsrfToken()).toBe(t40)

    // Odd length
    const t15 = generateCsrfToken(15)
    expect(t15.length).toBe(15)
    expect(/^[0-9a-f]{15}$/.test(t15)).toBe(true)

    resetCsrfToken()
    expect(verifyCsrfToken('anything')).toBe(false)

    setCsrfToken('custom-token-value')
    expect(getCsrfToken()).toBe('custom-token-value')
  })

  it('verifies tokens in constant time including UTF-8 byte-length mismatch edge cases', () => {
    setCsrfToken('abcd')
    expect(verifyCsrfToken('abcd')).toBe(true)
    expect(verifyCsrfToken('abce')).toBe(false)
    expect(verifyCsrfToken('abc')).toBe(false)
    expect(verifyCsrfToken('')).toBe(false)

    // Multi-byte UTF-8 string with same JS `.length` (4) but different byte length (>4) must not throw RangeError
    expect(verifyCsrfToken('🔥ab', 'abcd')).toBe(false)
    expect(verifyCsrfToken('éé', 'ab')).toBe(false)

    // Explicit per-request expectedToken overrides global token
    expect(verifyCsrfToken('req-token-1', 'req-token-1')).toBe(true)
    expect(verifyCsrfToken('abcd', 'req-token-1')).toBe(false)
    expect(verifyCsrfToken('req-token-1', '')).toBe(false)
  })

  it('generates hidden fields and processes @csrf directives with default and custom field names', () => {
    setCsrfToken('tok123')
    expect(csrfField()).toBe('<input type="hidden" name="_token" value="tok123">')
    expect(csrfField('csrf_token')).toBe('<input type="hidden" name="csrf_token" value="tok123">')

    const tpl = `<form>@csrf @csrf('x_csrf') @csrf("y_csrf")</form>`
    const out = processCsrfDirectives(tpl)
    expect(out).toContain('name="_token" value="tok123"')
    expect(out).toContain('name="x_csrf" value="tok123"')
    expect(out).toContain('name="y_csrf" value="tok123"')
  })
})

// =============================================================================
// 3. Content Security Policy (csp.ts)
// =============================================================================
describe('CSP Module Edge Cases (csp.ts)', () => {
  it('generates and scopes nonces per request context with clearNonce and custom generator', () => {
    const n1 = generateNonce()
    const n2 = generateNonce(32)
    expect(n1.length).toBe(24) // 16 bytes base64
    expect(n2.length).toBe(44) // 32 bytes base64

    const reqA = { id: 'A' }
    const reqB = { id: 'B' }
    const nonceA = getNonce(reqA)
    expect(getNonce(reqA)).toBe(nonceA)
    expect(getNonce(reqB)).not.toBe(nonceA)

    clearNonce(reqA)
    expect(getNonce(reqA)).not.toBe(nonceA)

    // No context produces fresh nonce each call; custom generator respected
    let seq = 0
    const cfg: CspConfig = { ...defaultCspConfig, enabled: true, useNonce: true, nonceGenerator: () => `fixed-${++seq}` }
    expect(getNonce(undefined, cfg)).toBe('fixed-1')
    expect(getNonce(undefined, cfg)).toBe('fixed-2')
  })

  it('formats CSP headers, meta tags, presets, directive merging, and validation warnings', () => {
    const header = generateCspHeader(
      {
        'default-src': ['\'self\''],
        'script-src': ['\'self\'', '\'nonce-old\''],
        'style-src': ['\'self\''],
        'img-src': [],
        'upgrade-insecure-requests': true,
        'block-all-mixed-content': false,
      },
      'NEWNONCE',
    )
    expect(header).toContain(`script-src 'self' 'nonce-NEWNONCE'`)
    expect(header).not.toContain('nonce-old')
    expect(header).toContain(`style-src 'self' 'nonce-NEWNONCE'`)
    expect(header).not.toContain('img-src')
    expect(header).toContain('upgrade-insecure-requests')
    expect(header).not.toContain('block-all-mixed-content')

    // Meta tag escapes & and "
    const meta = generateCspMetaTag({ 'report-uri': ['https://example.com/csp?a=1&b="2"'] })
    expect(meta).toContain('&amp;')
    expect(meta).toContain('&quot;')

    // Presets
    expect(getCspPreset('strict').useNonce).toBe(true)
    expect(getCspPreset('strict').directives).toEqual(strictCspPreset)
    expect(getCspPreset('moderate').directives).toEqual(moderateCspPreset)
    expect(getCspPreset('relaxed').directives).toEqual(relaxedCspPreset)
    expect(getCspPreset('api').directives).toEqual(apiCspPreset)

    // Merge deduplicates arrays and ORs booleans
    const merged = mergeCspDirectives(
      { 'default-src': ['\'self\''], 'script-src': ['\'self\''], 'upgrade-insecure-requests': false },
      { 'script-src': ['\'self\'', 'https://cdn.test'], 'upgrade-insecure-requests': true },
    )
    expect(merged['script-src']).toEqual(['\'self\'', 'https://cdn.test'])
    expect(merged['upgrade-insecure-requests']).toBe(true)

    // Validation catches every unsafe directive configuration
    const warnings = validateCspDirectives({
      'default-src': ['*'],
      'script-src': ['\'unsafe-inline\'', '\'unsafe-eval\'', 'http:'],
    })
    expect(warnings.some(w => w.includes('unsafe-inline'))).toBe(true)
    expect(warnings.some(w => w.includes('unsafe-eval'))).toBe(true)
    expect(warnings.some(w => w.includes('*'))).toBe(true)
    expect(warnings.some(w => w.includes('object-src'))).toBe(true)
    expect(warnings.some(w => w.includes('base-uri'))).toBe(true)
    expect(warnings.some(w => w.includes('http:'))).toBe(true)
    expect(validateCspDirectives(strictCspPreset)).toEqual([])
  })

  it('injects CSP meta tags, adds nonces to inline tags only, and processes @csp/@cspNonce directives', () => {
    const cfg: CspConfig = { enabled: true, directives: { 'default-src': ['\'self\''] }, addMetaTag: true, useNonce: false }
    const html = '<html><head lang="en"><title>T</title></head><body></body></html>'
    expect(injectCspMetaTag(html, cfg)).toContain('<head lang="en">\n<meta http-equiv="Content-Security-Policy"')
    // Skips if already present, disabled, no <head>, or useHashes
    expect(injectCspMetaTag(html, { ...cfg, enabled: false })).toBe(html)
    expect(injectCspMetaTag(html, { ...cfg, useHashes: true })).toBe(html)
    expect(injectCspMetaTag('<body>no head</body>', cfg)).toBe('<body>no head</body>')
    const already = '<head><meta http-equiv="Content-Security-Policy" content="x"></head>'
    expect(injectCspMetaTag(already, cfg)).toBe(already)

    // addNonceToInlineContent adds to inline <script> and <style>, skips src and existing nonce
    const inlineHtml = '<script>a()</script><script src="/app.js"></script><script nonce="keep">b()</script><style>body{}</style>'
    const nonced = addNonceToInlineContent(inlineHtml, 'N1')
    expect(nonced).toContain('<script nonce="N1">a()</script>')
    expect(nonced).toContain('<script src="/app.js"></script>')
    expect(nonced).toContain('<script nonce="keep">b()</script>')
    expect(nonced).toContain('<style nonce="N1">body{}</style>')

    // processCspDirectives & custom directives
    const ctx: Record<string, unknown> = {}
    const out = processCspDirectives('@csp <script nonce="@cspNonce"></script>', ctx, 'test.stx', {
      csp: { enabled: true, useNonce: true, directives: { 'script-src': ['\'self\''] }, nonceGenerator: () => 'ABC' },
    })
    expect(out).toContain(`'nonce-ABC'`)
    expect(out).toContain(`nonce="ABC"`)
    expect(ctx.cspNonce).toBe('ABC')

    const hashOut = processCspDirectives('@csp', {}, 'test.stx', {
      csp: { enabled: true, useHashes: true, directives: { 'default-src': ['\'self\''] } },
    })
    expect(hashOut).toBe('<!--stx:csp-hashes-->')

    expect(processCspDirectives('@csp @cspNonce', {}, 'test.stx', {})).toBe('<!-- CSP not configured --> ')
    expect(registerCspDirectives()).toEqual([cspDirective, cspNonceDirective])

    expect(getCspHeaderName(false)).toBe('Content-Security-Policy')
    expect(getCspHeaderName(true)).toBe('Content-Security-Policy-Report-Only')
    expect(createCspHeaders({ ...cfg, enabled: false })).toEqual({})
    expect(createCspHeaders({ ...cfg, reportOnly: true })).toEqual({
      'Content-Security-Policy-Report-Only': `default-src 'self'`,
    })
  })
})

// =============================================================================
// 4. CSP Hashes (csp-hashes.ts)
// =============================================================================
describe('CSP Hashes Edge Cases (csp-hashes.ts)', () => {
  const sha256 = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`

  it('hashes inline scripts/styles with CRLF and NUL normalization and filters inert script types', () => {
    const validExtIntegrity = `sha256-${'A'.repeat(43)}=`
    const validIslandIntegrity = `sha384-${'B'.repeat(64)}`
    const html = [
      '<script>const a = 1\r\nconst b = "\0"</script>',
      '<script type="module">export const x = 2</script>',
      '<script type="application/json">{"ignored":true}</script>',
      `<script data-stx-externalized src="/_stx/runtime.abcdef12.js" integrity="${validExtIntegrity}"></script>`,
      `<script data-stx-externalized src="/evil/runtime.abcdef12.js" integrity="${validExtIntegrity}"></script>`,
      `<script type="stx/island" data-stx-island="1" data-stx-src="/_stx/islands/deadbeef.js" data-stx-integrity="${validIslandIntegrity}"></script>`,
      '<style>.a{color:red}</style>',
      '<style>.a{color:red}</style>', // duplicate deduplicated
    ].join('')

    const { scripts, styles } = collectCspHashes(html)
    expect(scripts).toContain(sha256('const a = 1\nconst b = "\uFFFD"'))
    expect(scripts).toContain(sha256('export const x = 2'))
    expect(scripts).toContain(`'${validExtIntegrity}'`)
    expect(scripts).toContain(`'${validIslandIntegrity}'`)
    expect(scripts.length).toBe(4)
    expect(styles).toEqual([sha256('.a{color:red}')])
  })

  it('merges hashed directives preserving style unsafe-inline and stripping none', () => {
    const html = '<script>x()</script><style>a{}</style>'
    const d1 = hashedCspDirectives(html, {
      'default-src': ['\'none\''],
      'style-src': ['\'self\'', '\'unsafe-inline\''],
      'script-src-elem': ['\'self\''],
    })
    expect(d1['script-src']).toEqual([sha256('x()')])
    expect(d1['style-src']).toEqual(['\'self\'', '\'unsafe-inline\''])
    expect((d1 as Record<string, unknown>)['script-src-elem']).toEqual(['\'self\'', sha256('x()')])

    const hdr = hashedCspHeader(html, { directives: { 'default-src': ['\'self\''] } })
    expect(hdr).toContain(sha256('x()'))
    expect(hdr).toContain(sha256('a{}'))
  })

  it('finalizes CSP hashes after charset meta, rejects mutually exclusive flags, and reconciles nonce documents', () => {
    expect(() => finalizeCspHashes('<head></head>', { enabled: true, useHashes: true, useNonce: true })).toThrow('mutually exclusive')

    const doc = '<html><head><meta charset="utf-8"><title>T</title><!--stx:csp-hashes--></head><body><script>ok()</script></body></html>'
    const finalized = finalizeCspHashes(doc, { enabled: true, useHashes: true, addMetaTag: true, directives: { 'default-src': ['\'self\''] } })
    expect(finalized).not.toContain('<!--stx:csp-hashes-->')
    expect(finalized).toContain('<meta charset="utf-8"><meta data-stx-csp-policy http-equiv="Content-Security-Policy"')
    expect(finalized).toContain(sha256('ok()'))

    // Re-finalizing replaces previous data-stx-csp-policy cleanly
    const refinalized = finalizeCspHashes(finalized, { enabled: true, useHashes: true, addMetaTag: true, directives: { 'default-src': ['\'self\''] } })
    expect(refinalized.match(/data-stx-csp-policy/g)?.length).toBe(1)

    // reportOnly strips placeholder without inserting meta
    const ro = finalizeCspHashes(doc, { enabled: true, useHashes: true, reportOnly: true, addMetaTag: true })
    expect(ro).not.toContain('data-stx-csp-policy')
    expect(ro).not.toContain('<!--stx:csp-hashes-->')

    // finalizeCspDocument propagates runtime nonce to newly added inline scripts
    const nonceDoc = '<head><script data-stx-runtime nonce="R99">boot()</script></head><body><script>late()</script></body>'
    const reconciled = finalizeCspDocument(nonceDoc, { enabled: true, useNonce: true })
    expect(reconciled).toContain('<script nonce="R99">late()</script>')
  })
})

// =============================================================================
// 5. CSP Expression Compiler (csp-expression.ts)
// =============================================================================
describe('CSP Expression Compiler Edge Cases (csp-expression.ts)', () => {
  it('rewrites globals, typeof, shorthand props, calls, tagged templates, and arguments', () => {
    const compiled = compileCspExpression('return count + 1')
    expect(compiled).toContain('run:function(__stx_csp_frame__')
    expect(compiled).toContain('__stx_csp_frame__["count"]')
    expect(compiled).toContain('globals:{["count"]:{get:function(){return count}')

    const { run, globals } = compileCspExpressionParts(`
      const obj = { foo };
      ({ bar = 1 } = obj);
      const t = typeof missing;
      const r = fn();
      const s = tag\`hi\`;
      const arrow = () => arguments[0];
      const inner = function() { return arguments[0]; };
      count = 2;
      return [obj, t, r, s, arrow, inner];
    `)
    expect(globals.get('count')).toBe(true) // written
    expect(globals.get('foo')).toBe(false) // read-only
    expect(run).toContain('foo: __stx_csp_frame__["foo"]')
    expect(run).toContain('bar: __stx_csp_frame__["bar"]')
    expect(run).toContain('__stx_csp_typeof__("missing")')
    expect(run).toContain('(0, __stx_csp_frame__["fn"])()')
    expect(run).toContain('(0, __stx_csp_frame__["tag"])`hi`')
    // Arrow uses outer __stx_csp_arguments__, nested regular function keeps its own arguments
    expect(run).toContain('() => __stx_csp_arguments__[0]')
    expect(run).toContain('function() { return arguments[0]; }')
  })

  it('rejects eval and Function and avoids identifier collisions', () => {
    expect(() => compileCspExpression('eval("1")')).toThrow('does not allow eval')
    expect(() => compileCspExpression('Function("return 1")')).toThrow('does not allow Function')

    // Avoids colliding with __stx_csp_frame__ in source
    const parts = compileCspExpressionParts('return __stx_csp_frame__ + x')
    expect(parts.run).toContain('function(__stx_csp_frame___,')

    // emitCspGlobalAccessors avoids setter param collision when global is named `value`
    const acc = emitCspGlobalAccessors(new Map([['value', true], ['other', true], ['ro', false]]))
    expect(acc).toContain('set:function(assigned){value=assigned}')
    expect(acc).toContain('set:function(value){other=value}')
    expect(acc).not.toContain('"ro":{get:function(){return ro},type:function(){return typeof ro},set:')
  })
})

// =============================================================================
// 6. URL Safety (url-safety.ts)
// =============================================================================
describe('URL Safety Edge Cases (url-safety.ts)', () => {
  it('classifies navigable vs fetched vs non-URL attributes case-insensitively', () => {
    for (const attr of ['href', 'HREF', 'xlink:href', 'action', 'formaction', 'ping', 'cite', 'manifest', 'data', 'to']) {
      expect(urlAttributeKind(attr)).toBe('navigable')
    }
    for (const attr of ['src', 'SRC', 'srcset', 'poster', 'background']) {
      expect(urlAttributeKind(attr)).toBe('fetched')
    }
    for (const attr of ['title', 'class', 'id', 'data-href', 'aria-label', 'alt']) {
      expect(urlAttributeKind(attr)).toBeNull()
    }
  })

  it('detects obfuscated dangerous schemes and differentiates navigable vs fetched data: URLs', () => {
    const alwaysDangerous = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      '  \t\njava\tscript:alert(1)',
      '\u0000\u0007java\u000bscript:alert(1)',
      '\uFEFF\u200Bjavascript:alert(1)',
      'vbscript:msgbox(1)',
      'livescript:alert(1)',
      'mocha:alert(1)',
      'view-source:https://example.com',
      'data:text/html,<script>alert(1)</script>',
      'data:application/xhtml+xml,<html/>',
    ]
    for (const url of alwaysDangerous) {
      expect(isDangerousUrl(url, 'navigable')).toBe(true)
      expect(isDangerousUrl(url, 'fetched')).toBe(true)
      expect(sanitizeUrlValue(url)).toBe(`${UNSAFE_URL_PREFIX}${url}`)
    }

    // SVG / XML data URLs blocked in navigable, allowed in fetched subresources
    expect(isDangerousUrl('data:image/svg+xml,<svg/>', 'navigable')).toBe(true)
    expect(isDangerousUrl('data:image/svg+xml,<svg/>', 'fetched')).toBe(false)
    expect(isDangerousUrl('data:text/xml,<a/>', 'navigable')).toBe(true)
    expect(isDangerousUrl('data:text/xml,<a/>', 'fetched')).toBe(false)

    // Safe URLs remain untouched
    for (const safe of ['https://example.com', 'http://a.test', 'mailto:hi@a.test', 'tel:+123', '/path', '#top', 'data:image/png;base64,AA==']) {
      expect(isDangerousUrl(safe, 'navigable')).toBe(false)
      expect(sanitizeUrlValue(safe)).toBe(safe)
    }
  })

  it('detects scheme position, avoids data-href truncation in schemeWindow, and prefixes escaped output', () => {
    expect(urlSchemePosition('<a href="')).toBe('navigable')
    expect(urlSchemePosition('<a href="   ')).toBe('navigable')
    expect(urlSchemePosition('<img src=\'')).toBe('fetched')
    expect(urlSchemePosition('<a href="/search?q=')).toBeNull()
    expect(urlSchemePosition('<div title="')).toBeNull()
    expect(urlSchemePosition('<a href=')).toBeNull()

    // schemeWindow must not cut `data-href="` down to `href="`
    const prefix = `${'x'.repeat(300)} data-href="`
    const win = schemeWindow(prefix, prefix.length, 10)
    expect(urlSchemePosition(win)).toBeNull()

    // Short offset returns full slice
    expect(schemeWindow('<a href="', 9)).toBe('<a href="')

    // sanitizeSubstitutedUrl tests raw value but prefixes escaped value
    const raw = 'javascript:alert("x")'
    const escaped = 'javascript:alert(&quot;x&quot;)'
    expect(sanitizeSubstitutedUrl('<a href="', raw, escaped)).toBe(`${UNSAFE_URL_PREFIX}${escaped}`)
    expect(sanitizeSubstitutedUrl('<a title="', raw, escaped)).toBe(escaped)
  })
})

// =============================================================================
// 7. Cookie Serializer (cookie-serialize.ts)
// =============================================================================
describe('Cookie Serializer Edge Cases (cookie-serialize.ts)', () => {
  it('percent-encodes names/values, preserves Max-Age=0, and formats all Set-Cookie flags', () => {
    // Injection attempt via ; and =
    expect(serializeSetCookie('sid;bad', 'val=1; HttpOnly')).toBe('sid%3Bbad=val%3D1%3B%20HttpOnly')

    // Max-Age=0 MUST NOT be dropped (cookie deletion)
    expect(serializeSetCookie('session', '', { maxAge: 0, path: '/' })).toBe('session=; Max-Age=0; Path=/')

    // Full set of options
    const expires = new Date('2026-01-01T00:00:00.000Z')
    const full = serializeSetCookie('auth', 'tok', {
      maxAge: 3600,
      expires,
      path: '/app',
      domain: 'example.com',
      secure: true,
      httpOnly: true,
      sameSite: 'Strict',
    })
    expect(full).toBe('auth=tok; Max-Age=3600; Expires=Thu, 01 Jan 2026 00:00:00 GMT; Path=/app; Domain=example.com; Secure; HttpOnly; SameSite=Strict')

    // False boolean flags omitted
    expect(serializeSetCookie('a', 'b', { secure: false, httpOnly: false })).toBe('a=b')
  })
})

// =============================================================================
// 8. Route Rules (route-rules.ts)
// =============================================================================
describe('Route Rules Validation & Specificity (route-rules.ts)', () => {
  it('rejects invalid patterns, unsupported keys, invalid cache configs, and prerender+cache', () => {
    const invalidPatterns = ['no-slash', '/a?b=1', '/a#hash', '/a\\b', '//double', '/trailing/', '/a*b', '/**/mid', '/:bad-name', '/:']
    for (const pattern of invalidPatterns) {
      expect(() => validateRouteRules({ [pattern]: { rendering: 'dynamic' } })).toThrow()
    }

    expect(() => validateRouteRules({ '/': { rendering: 'ssr' as 'dynamic' } })).toThrow('Unsupported rendering mode')
    expect(() => validateRouteRules({ '/': { unknownKey: true } as never })).toThrow('Unsupported route rule')
    expect(() => validateRouteRules({ '/': { cache: { public: false as true, maxAge: 60 } } })).toThrow('requires public: true')
    expect(() => validateRouteRules({ '/': { cache: { public: true, maxAge: 0 } } })).toThrow()
    expect(() => validateRouteRules({ '/': { cache: { public: true, maxAge: Number.NaN } } })).toThrow()
    expect(() => validateRouteRules({ '/': { cache: { public: true, maxAge: 60, swr: -1 } } })).toThrow()
    expect(() => validateRouteRules({ '/': { rendering: 'prerender', cache: { public: true, maxAge: 60 } } })).toThrow('cannot revalidate')

    // Valid: prerender with cache: false
    expect(() => validateRouteRules({ '/about': { rendering: 'prerender', cache: false } })).not.toThrow()
  })

  it('resolves routes by left-to-right specificity: literal > :param > * > **', () => {
    const resolve = createRouteRuleResolver({
      '/': { rendering: 'prerender' },
      '/blog/**': { rendering: 'dynamic', cache: { public: true, maxAge: 10 } },
      '/blog/*': { rendering: 'dynamic', cache: { public: true, maxAge: 20 } },
      '/blog/:slug': { rendering: 'dynamic', cache: { public: true, maxAge: 30 } },
      '/blog/featured': { rendering: 'prerender' },
    })

    expect(resolve('/')).toEqual({ rendering: 'prerender' })
    expect(resolve('/blog/featured')).toEqual({ rendering: 'prerender' })
    expect(resolve('/blog/featured/')).toEqual({ rendering: 'prerender' })
    expect(resolve('/blog/hello-world')).toEqual({ rendering: 'dynamic', cache: { public: true, maxAge: 30 } })
    expect(resolve('/blog/2026/01/post')).toEqual({ rendering: 'dynamic', cache: { public: true, maxAge: 10 } })
    expect(resolve('/unmatched')).toEqual({})
  })
})

// =============================================================================
// 9. Forms Validation (forms-validation.ts)
// =============================================================================
describe('Forms Validation Edge Cases (forms-validation.ts)', () => {
  it('validates all built-in string, number, comparison, date, custom, async, and conditional rules immutably', async () => {
    // Immutability: chaining does not mutate base `v`
    const req = v.required()
    expect(v.getRules().length).toBe(0)
    expect(req.getRules().length).toBe(1)

    // required allows 0 and false, rejects null/undefined/whitespace/empty array
    expect(req.validateSync(0)).toEqual([])
    expect(req.validateSync(false)).toEqual([])
    expect(req.validateSync('   ').length).toBe(1)
    expect(req.validateSync([]).length).toBe(1)
    expect(req.validateSync(null).length).toBe(1)
    expect(req.validateSync(undefined).length).toBe(1)

    // String validators
    expect(v.email().validateSync('')).toEqual([]) // empty passes unless required
    expect(v.email().validateSync('bad-email').length).toBe(1)
    expect(v.email().validateSync('a@b.co')).toEqual([])
    expect(v.url().validateSync('not-a-url').length).toBe(1)
    expect(v.url().validateSync('https://stx.sh')).toEqual([])
    expect(v.min(3).max(5).validateSync('ab').length).toBe(1)
    expect(v.min(3).max(5).validateSync('abcdef').length).toBe(1)
    expect(v.length(2, 4).validateSync('abc')).toEqual([])
    expect(v.hasUppercase().hasLowercase().hasNumber().hasSpecial().validateSync('Aa1!')).toEqual([])
    expect(v.hasUppercase().hasLowercase().hasNumber().hasSpecial().validateSync('aaaa').length).toBe(3)
    expect(v.alphanumeric().validateSync('abc123')).toEqual([])
    expect(v.alphanumeric().validateSync('abc-123').length).toBe(1)
    expect(v.startsWithLetter().validateSync('1abc').length).toBe(1)
    expect(v.noSpaces().validateSync('a b').length).toBe(1)

    // Number validators including 0 boundary
    const numV = v.number().integer().between(0, 10)
    expect(numV.getDefaultValue()).toBe(0)
    expect(numV.validateSync(0)).toEqual([])
    expect(numV.validateSync(3.5).length).toBe(1)
    expect(numV.validateSync('abc').length).toBe(3)
    expect(v.positive().validateSync(0).length).toBe(1)
    expect(v.negative().validateSync(0).length).toBe(1)
    expect(v.minValue(5).maxValue(10).validateSync(5)).toEqual([])

    // Comparison & date validators
    expect(v.matches('password').validateSync('secret', { password: 'secret' })).toEqual([])
    expect(v.matches('password').validateSync('wrong', { password: 'secret' }).length).toBe(1)
    expect(v.oneOf(['a', 'b']).validateSync('c').length).toBe(1)
    expect(v.notOneOf(['admin']).validateSync('admin').length).toBe(1)
    expect(v.date().validateSync('invalid-date').length).toBe(1)
    expect(v.before('2025-01-01').validateSync('2024-06-01')).toEqual([])
    expect(v.after('2025-01-01').validateSync('2024-06-01').length).toBe(1)

    // Custom, async, validateSync skips async, and conditional `when`
    const asyncV = v
      .custom(val => val === 'ok' || 'not ok')
      .async(async val => val === 'ok' ? true : 'async fail')
      .default('init')
    expect(asyncV.getDefaultValue()).toBe('init')
    expect(asyncV.validateSync('bad')).toEqual(['not ok'])
    expect(await asyncV.validate('bad')).toEqual(['not ok', 'async fail'])

    const condV = v.when((_val, form) => Boolean(form.requireCode), v.required('Code needed'))
    expect(condV.validateSync('', { requireCode: false })).toEqual([])
    expect(condV.validateSync('', { requireCode: true })).toEqual(['Code needed'])
  })

  it('manages reactive form state via useForm/defineForm and processes @error/@errors/@hasErrors directives', async () => {
    expect(defineForm).toBe(useForm)

    const form = useForm({
      email: v.required().email(),
      age: v.number().minValue(18),
    }, { email: 'bad', age: 20 })

    expect(form.isDirty).toBe(false)
    expect(await form.validate()).toBe(false)
    expect(form.isValid).toBe(false)
    expect(form.errors.email.length).toBe(1)

    form.setFieldValue('email', 'ada@example.com')
    expect(form.isDirty).toBe(true)
    expect(await form.validateField('email')).toBe(true)
    expect(form.getFieldState('email').valid).toBe(true)

    let submitted: Record<string, unknown> | null = null
    let prevented = false
    const submitHandler = form.handleSubmit((vals) => { submitted = vals })
    await submitHandler({ preventDefault: () => { prevented = true } } as unknown as Event)
    expect(prevented).toBe(true)
    expect(submitted).toEqual({ email: 'ada@example.com', age: 20 })
    expect(form.touched.email).toBe(true)

    form.setValues({ age: 10 })
    form.setFieldTouched('age', true)
    await Promise.resolve()
    form.reset()
    expect(form.values.email).toBe('bad')
    expect(form.isDirty).toBe(false)
    expect(form.touched.email).toBe(false)

    // Directives
    const ctx = {
      form: {
        email: ['Required', 'Invalid'],
        name: [],
      },
    }
    expect(processErrorDirective('@error(form.email)<span>{{ message }}</span>@enderror', ctx)).toBe('<span>Required</span>\n<span>Invalid</span>')
    expect(processErrorDirective('@error(form.name)<span>{{ message }}</span>@enderror', ctx)).toBe('')
    expect(processErrorDirective('@error(missing.field)x@enderror', ctx)).toBe('')
    expect(processErrorsDirective('@errors(form.email)<li>{{ message }}</li>@enderrors', ctx)).toBe('<li>Required</li>\n<li>Invalid</li>')
    expect(processHasErrorsDirective('@hasErrors(form.email)<div>Has errors</div>@endhasErrors', ctx)).toContain('Has errors')
    expect(processHasErrorsDirective('@hasErrors(form.name)<div>Has errors</div>@endhasErrors', ctx)).toBe('')

    const combined = processFormValidationDirectives(
      '@hasErrors(form.email)<ul>@errors(form.email)<li>{{ message }}</li>@enderrors</ul>@endhasErrors',
      ctx,
    )
    expect(combined).toContain('<li>Required</li>')
    expect(combined).toContain('<li>Invalid</li>')
  })
})

// =============================================================================
// 10. Method Spoofing (method-spoofing.ts)
// =============================================================================
describe('Method Spoofing Edge Cases (method-spoofing.ts)', () => {
  it('generates spoofed hidden inputs only for non-GET/POST methods and extracts original method', () => {
    expect(methodField('GET')).toBe('')
    expect(methodField('get')).toBe('')
    expect(methodField('POST')).toBe('')
    expect(methodField('post')).toBe('')
    expect(methodField('put')).toBe('<input type="hidden" name="_method" value="PUT">')
    expect(methodField('patch', 'http_method')).toBe('<input type="hidden" name="http_method" value="PATCH">')
    expect(methodField('DELETE')).toBe('<input type="hidden" name="_method" value="DELETE">')

    const tpl = `<form>@method('delete') @method("patch", "_override") @method('POST')</form>`
    const out = processMethodDirectives(tpl)
    expect(out).toBe('<form><input type="hidden" name="_method" value="DELETE"> <input type="hidden" name="_override" value="PATCH"> </form>')

    expect(getOriginalMethod({ _method: 'put' })).toBe('PUT')
    expect(getOriginalMethod({ custom: 'delete' }, 'custom')).toBe('DELETE')
    expect(getOriginalMethod({})).toBeNull()
    expect(getOriginalMethod({ _method: 123 })).toBeNull()
  })
})
