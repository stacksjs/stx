import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import path from 'node:path'
import {
  describeValue,
  evaluateDirectiveArgument,
  findDirectiveCalls,
  isPlainRecord,
  parseStringLiteral,
  replaceDirectiveCalls,
  reportDirectiveFailure,
  shortCall,
  splitTopLevelArgs,
  warnDirective,
} from '../../src/directive-arguments'
import { ErrorCodes } from '../../src/error-handling'
import {
  clearMaskCache,
  clearStashCache,
  evictOldest,
  maskAtElementPosition,
  matchHtmlComment,
  matchScriptElement,
  matchStyleElement,
  mightContainOwnTextMustache,
  restoreStashedScripts,
  scanAtElementPosition,
  scanHtmlScriptElements,
  scanHtmlTags,
  skipLeadingHtmlTrivia,
  stashScriptElements,
  stripRawTextElements,
  withHtmlMaskMemos,
} from '../../src/html-masking'
import { PROPERTY_NAMESPACES, resolveMetaArguments } from '../../src/meta-arguments'
import { findMustacheEnd } from '../../src/mustache-span'
import {
  bracketDepths,
  findInterpolationEnd,
  stripBindingLiterals,
  stripCommentsAndLiterals,
} from '../../src/strip-literals'

describe('mustache-span edge cases', () => {
  it('finds matching }} with nested objects and tight closing braces', () => {
    const nested = '{{ JSON.stringify({ a: { b: { c: 1 } } }) }}'
    expect(findMustacheEnd(nested, 0)).toBe(nested.length - 2)

    const tight = '{{ {a:1}}}'
    expect(findMustacheEnd(tight, 0, 2)).toBe(8)
    expect(tight.slice(2, findMustacheEnd(tight, 0, 2)).trim()).toBe('{a:1}')
  })

  it('supports triple braces and custom brace counts', () => {
    const triple = '{{{ { a: 1 } }}}'
    expect(findMustacheEnd(triple, 0, 3)).toBe(triple.length - 3)

    const quad = '{{{{ x }}}}'
    expect(findMustacheEnd(quad, 0, 4)).toBe(quad.length - 4)
  })

  it('ignores braces inside single, double, and backtick strings including escapes', () => {
    const s1 = '{{ "a}}b\\"c\\\\" }}'
    expect(findMustacheEnd(s1, 0)).toBe(s1.length - 2)

    const s2 = `{{ 'x}}y\\'z\\\\' }}`
    expect(findMustacheEnd(s2, 0)).toBe(s2.length - 2)

    const s3 = '{{ `hello }} world` }}'
    expect(findMustacheEnd(s3, 0)).toBe(s3.length - 2)
  })

  it('ignores single stray closing brace when braces=2 and handles empty span', () => {
    expect(findMustacheEnd('{{}}', 0)).toBe(2)
    const stray = '{{ a } b }}'
    expect(findMustacheEnd(stray, 0)).toBe(stray.length - 2)
  })

  it('handles non-zero openIndex, deeply nested braces, Unicode, and CRLF', () => {
    const prefix = 'hello 🎉\r\n'
    const depth = 60
    const body = `${'{'.repeat(depth)}1${'}'.repeat(depth)}`
    const full = `${prefix}{{ ${body} }} tail`
    const end = findMustacheEnd(full, prefix.length)
    expect(full.slice(end, end + 2)).toBe('}}')
  })

  it('returns -1 for unclosed mustache, unclosed string, or openIndex past end', () => {
    expect(findMustacheEnd('{{ unclosed', 0)).toBe(-1)
    expect(findMustacheEnd('{{ "unclosed }}', 0)).toBe(-1)
    expect(findMustacheEnd('{{ { a: 1 }}', 0)).toBe(-1)
    expect(findMustacheEnd('{{{ onlyTwo }}', 0, 3)).toBe(-1)
    expect(findMustacheEnd('', 0)).toBe(-1)
    expect(findMustacheEnd('{{ a }}', 100)).toBe(-1)
  })
})

describe('directive-arguments edge cases', () => {
  let warnSpy: ReturnType<typeof spyOn> | undefined

  afterEach(() => {
    warnSpy?.mockRestore()
    warnSpy = undefined
  })

  describe('findDirectiveCalls and replaceDirectiveCalls', () => {
    it('finds balanced calls with nested parens and quoted parens', () => {
      const template = `@seo(build({ title: 'Smile :)', fn: (1 + 2) })) and @seo("second)")`
      const calls = findDirectiveCalls(template, /@seo\s*\(/g)
      expect(calls).toHaveLength(2)
      expect(calls[0]!.args).toBe(`build({ title: 'Smile :)', fn: (1 + 2) })`)
      expect(calls[1]!.args).toBe('"second)"')
    })

    it('records unterminated calls with end=-1 and caps call preview at 80 chars', () => {
      const longTail = 'x'.repeat(120)
      const template = `@meta(${longTail}`
      const calls = findDirectiveCalls(template, /@meta\s*\(/g)
      expect(calls).toHaveLength(1)
      expect(calls[0]!.end).toBe(-1)
      expect(calls[0]!.args).toBe('')
      expect(calls[0]!.call.length).toBe(80)
    })

    it('replaces calls in a single pass without rescanning replacement output', () => {
      const template = 'before @meta("a", "b") middle @meta(unclosed'
      const out = replaceDirectiveCalls(
        template,
        /@meta\s*\(/g,
        args => `<tag data="@meta(${args})">`,
        call => `<!--ERR:${call}-->`,
      )
      expect(out).toBe('before <tag data="@meta("a", "b")"> middle <!--ERR:@meta(unclosed-->@meta(unclosed')
    })

    it('resets stateful regex lastIndex before scanning', () => {
      const pattern = /@meta\s*\(/g
      pattern.lastIndex = 999
      expect(findDirectiveCalls('@meta("a")', pattern)).toHaveLength(1)
    })
  })

  describe('splitTopLevelArgs', () => {
    it('splits top-level commas while preserving nested structures and quotes', () => {
      expect(splitTopLevelArgs('')).toEqual([])
      expect(splitTopLevelArgs('   ')).toEqual([])
      expect(splitTopLevelArgs(`'a, b', fn(x, y), { k: [1, 2] }, \`t, u\``)).toEqual([
        `'a, b'`,
        'fn(x, y)',
        '{ k: [1, 2] }',
        '`t, u`',
      ])
    })

    it('handles escaped quotes, trailing backslash, and empty segments', () => {
      expect(splitTopLevelArgs(`"a\\", b", 'c\\\\', d`)).toEqual([`"a\\", b"`, `'c\\\\'`, 'd'])
      expect(splitTopLevelArgs(', a, , b, ')).toEqual(['', 'a', '', 'b'])
    })
  })

  describe('parseStringLiteral', () => {
    it('parses single, double, and backtick literals with whitespace padding', () => {
      expect(parseStringLiteral(`  'hello'  `)).toBe('hello')
      expect(parseStringLiteral(`  "world"  `)).toBe('world')
      expect(parseStringLiteral('  `template`  ')).toBe('template')
      expect(parseStringLiteral(`''`)).toBe('')
      expect(parseStringLiteral(`""`)).toBe('')
      expect(parseStringLiteral('``')).toBe('')
    })

    it('handles standard, hex, unicode, and code-point escapes', () => {
      expect(parseStringLiteral(`"\\b\\f\\n\\r\\t\\v\\0\\\\\\"\\'"`)).toBe('\b\f\n\r\t\v\0\\"\'')
      expect(parseStringLiteral(`"\\x41\\u0042\\u{1F600}"`)).toBe('AB😀')
      expect(parseStringLiteral(`"\\a\\z"`)).toBe('az')
      expect(parseStringLiteral('`\\${notInterp}`')).toBe('${notInterp}')
    })

    it('handles line continuations and normalizes CRLF/CR inside backticks', () => {
      expect(parseStringLiteral(`"a\\\nb\\\r\nc\\\rd\\\u2028e\\\u2029f"`)).toBe('abcdef')
      expect(parseStringLiteral('`line1\r\nline2\rline3`')).toBe('line1\nline2\nline3')
    })

    it('rejects non-literals, expressions, raw newlines in quotes, and invalid escapes', () => {
      expect(parseStringLiteral('')).toBeNull()
      expect(parseStringLiteral('"')).toBeNull()
      expect(parseStringLiteral(`'a"`)).toBeNull()
      expect(parseStringLiteral(`'a' + 'b'`)).toBeNull()
      expect(parseStringLiteral('`hello ${name}`')).toBeNull()
      expect(parseStringLiteral(`"line1\nline2"`)).toBeNull()
      expect(parseStringLiteral(`'line1\rline2'`)).toBeNull()
      // Legacy octal / decimal escapes rejected in strict JS
      expect(parseStringLiteral(`"\\1"`)).toBeNull()
      expect(parseStringLiteral(`"\\07"`)).toBeNull()
      // Invalid hex / unicode escapes
      expect(parseStringLiteral(`"\\x4"`)).toBeNull()
      expect(parseStringLiteral(`"\\xGG"`)).toBeNull()
      expect(parseStringLiteral(`"\\u123"`)).toBeNull()
      expect(parseStringLiteral(`"\\u{110000}"`)).toBeNull()
      expect(parseStringLiteral(`"\\u{123"`)).toBeNull()
      expect(parseStringLiteral(`"\\u{}"`)).toBeNull()
      // Trailing unescaped backslash before closing quote
      expect(parseStringLiteral(`"abc\\`)).toBeNull()
    })
  })

  describe('evaluateDirectiveArgument', () => {
    it('returns INVALID_DIRECTIVE_SYNTAX for empty expressions', () => {
      const res = evaluateDirectiveArgument('   ', {})
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe(ErrorCodes.INVALID_DIRECTIVE_SYNTAX)
    })

    it('blocks unsafe expressions with UNSAFE_EXPRESSION', () => {
      const res = evaluateDirectiveArgument('process.exit(1)', {})
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe(ErrorCodes.UNSAFE_EXPRESSION)
    })

    it('returns EVALUATION_ERROR for syntax errors', () => {
      const res = evaluateDirectiveArgument('a +* )', { a: 1 })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe(ErrorCodes.EVALUATION_ERROR)
    })

    it('distinguishes defined null/undefined variables from missing variables', () => {
      expect(evaluateDirectiveArgument('missingVar', {})).toMatchObject({
        ok: false,
        code: ErrorCodes.UNDEFINED_VARIABLE,
      })
      const multiMissing = evaluateDirectiveArgument('foo && bar', {})
      expect(multiMissing.ok).toBe(false)
      if (!multiMissing.ok) {
        expect(multiMissing.code).toBe(ErrorCodes.UNDEFINED_VARIABLE)
        expect(multiMissing.message).toContain('"foo", "bar" are not defined')
      }

      expect(evaluateDirectiveArgument('emptyVal', { emptyVal: undefined })).toEqual({
        ok: true,
        value: undefined,
      })
      expect(evaluateDirectiveArgument('nullVal', { nullVal: null })).toEqual({
        ok: true,
        value: null,
      })
    })

    it('evaluates expressions against context including nested objects and arrays', () => {
      const res = evaluateDirectiveArgument('post.tags.join(", ")', {
        post: { tags: ['ts', 'bun'] },
      })
      expect(res).toEqual({ ok: true, value: 'ts, bun' })

      const objRes = evaluateDirectiveArgument('{ title: name }', { name: 'STX' })
      expect(objRes).toEqual({ ok: true, value: { title: 'STX' } })
    })

    it('reports EVALUATION_ERROR when an object or array literal throws internally', () => {
      const res = evaluateDirectiveArgument('{ bad: nope.prop }', { nope: null })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.code).toBe(ErrorCodes.EVALUATION_ERROR)
    })
  })

  describe('describeValue, isPlainRecord, shortCall, and reporting', () => {
    it('describes all JavaScript value types with proper articles and string truncation', () => {
      expect(describeValue(null)).toBe('null')
      expect(describeValue(undefined)).toBe('an undefined')
      expect(describeValue([1, 2])).toBe('an array')
      expect(describeValue({ a: 1 })).toBe('an object')
      expect(describeValue(42)).toBe('a number')
      expect(describeValue(true)).toBe('a boolean')
      expect(describeValue(() => {})).toBe('a function')
      expect(describeValue(Symbol('s'))).toBe('a symbol')
      expect(describeValue(10n)).toBe('a bigint')
      expect(describeValue('short')).toBe('a string ("short")')
      const longStr = 'a'.repeat(50)
      expect(describeValue(longStr)).toBe(`a string ("${'a'.repeat(40)}...")`)
    })

    it('checks plain records accurately', () => {
      expect(isPlainRecord({})).toBe(true)
      expect(isPlainRecord(Object.create(null))).toBe(true)
      expect(isPlainRecord(null)).toBe(false)
      expect(isPlainRecord(undefined)).toBe(false)
      expect(isPlainRecord([])).toBe(false)
      expect(isPlainRecord('str')).toBe(false)
      expect(isPlainRecord(123)).toBe(false)
    })

    it('collapses whitespace and truncates long calls in shortCall', () => {
      expect(shortCall('  @meta(\n  "a",\t "b" )  ')).toBe('@meta( "a", "b" )')
      const exact80 = 'x'.repeat(80)
      expect(shortCall(exact80)).toBe(exact80)
      const over80 = 'y'.repeat(100)
      expect(shortCall(over80)).toBe(`${'y'.repeat(77)}...`)
    })

    it('emits console warnings and inline error comments for relative, absolute, and empty file paths', () => {
      warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      const rel = path.join(process.cwd(), 'pages/index.stx')
      const comment = reportDirectiveFailure('meta', '@meta()', 'bad args', rel, ErrorCodes.INVALID_DIRECTIVE_SYNTAX)
      expect(comment).toContain('<!--')
      expect(comment).toContain('@meta()')
      expect(comment).toContain('bad args')
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(String(warnSpy.mock.calls[0]![0])).toContain('in pages/index.stx')

      warnDirective('@seo(x)', 'partial', '')
      expect(warnSpy).toHaveBeenCalledTimes(2)
      expect(String(warnSpy.mock.calls[1]![0])).not.toContain(' in ')

      warnDirective('@seo(x)', 'partial', 'relative/page.stx')
      expect(String(warnSpy.mock.calls[2]![0])).toContain('in relative/page.stx')
    })
  })
})

describe('meta-arguments edge cases', () => {
  it('exports all RDFa property namespaces', () => {
    expect(PROPERTY_NAMESPACES).toEqual(['og:', 'article:', 'book:', 'profile:', 'fb:', 'music:', 'video:'])
  })

  it('rejects 0 arguments and more than 2 arguments', () => {
    expect(resolveMetaArguments([], {})).toMatchObject({
      kind: 'error',
      code: ErrorCodes.INVALID_DIRECTIVE_SYNTAX,
    })
    expect(resolveMetaArguments([`'a'`, `'b'`, `'c'`], {})).toMatchObject({
      kind: 'error',
      code: ErrorCodes.INVALID_DIRECTIVE_SYNTAX,
    })
  })

  it('keeps quoted literals literal even when matching context keys or unsafe words exist', () => {
    const res = resolveMetaArguments([`'description'`, `'eval process title'`], {
      title: 'SHOULD NOT USE',
    })
    expect(res).toEqual({
      kind: 'tag',
      tag: { name: 'description', content: 'eval process title' },
    })
  })

  it('uses property attribute for PROPERTY_NAMESPACES and name attribute otherwise (including twitter:)', () => {
    for (const ns of PROPERTY_NAMESPACES) {
      const res = resolveMetaArguments([`'${ns}title'`, `'Hello'`], {})
      expect(res).toEqual({ kind: 'tag', tag: { property: `${ns}title`, content: 'Hello' } })
    }
    expect(resolveMetaArguments([`'twitter:card'`, `'summary'`], {})).toEqual({
      kind: 'tag',
      tag: { name: 'twitter:card', content: 'summary' },
    })
    // Case-sensitive namespace check
    expect(resolveMetaArguments([`'OG:title'`, `'Upper'`], {})).toEqual({
      kind: 'tag',
      tag: { name: 'OG:title', content: 'Upper' },
    })
  })

  it('supports bare unquoted names and dynamically evaluated names', () => {
    expect(resolveMetaArguments(['og:image', `'https://x.test/a.png'`], {})).toEqual({
      kind: 'tag',
      tag: { property: 'og:image', content: 'https://x.test/a.png' },
    })
    expect(resolveMetaArguments([`'og:' + suffix`, `'Val'`], { suffix: 'locale' })).toEqual({
      kind: 'tag',
      tag: { property: 'og:locale', content: 'Val' },
    })
  })

  it('rejects empty quoted names and invalid dynamic names', () => {
    expect(resolveMetaArguments([`'   '`, `'v'`], {})).toMatchObject({
      kind: 'error',
      code: ErrorCodes.INVALID_DIRECTIVE_SYNTAX,
    })
    expect(resolveMetaArguments(['123', `'v'`], {})).toMatchObject({
      kind: 'error',
      code: ErrorCodes.TYPE_ERROR,
    })
    expect(resolveMetaArguments(['nameObj.bad', `'v'`], { nameObj: { bad: '  ' } })).toMatchObject({
      kind: 'error',
      code: ErrorCodes.TYPE_ERROR,
    })
    expect(resolveMetaArguments(['unknownObj.key', `'v'`], {})).toMatchObject({
      kind: 'error',
      code: ErrorCodes.UNDEFINED_VARIABLE,
    })
  })

  it('handles arrays, Dates, falsy values, and rejects plain objects in 2-arg form', () => {
    expect(resolveMetaArguments(['keywords', 'tags'], { tags: ['a', null, '', undefined, 0, 'b'] })).toEqual({
      kind: 'tag',
      tag: { name: 'keywords', content: 'a, 0, b' },
    })
    expect(resolveMetaArguments(['keywords', 'tags'], { tags: [null, undefined, ''] })).toEqual({
      kind: 'empty',
    })
    expect(resolveMetaArguments(['a', 'v'], { v: null })).toEqual({ kind: 'empty' })
    expect(resolveMetaArguments(['a', 'v'], { v: undefined })).toEqual({ kind: 'empty' })
    expect(resolveMetaArguments(['a', 'v'], { v: false })).toEqual({ kind: 'empty' })
    expect(resolveMetaArguments(['a', 'v'], { v: '' })).toEqual({ kind: 'empty' })
    expect(resolveMetaArguments(['a', 'v'], { v: 0 })).toEqual({
      kind: 'tag',
      tag: { name: 'a', content: '0' },
    })
    const dt = new Date('2026-01-01T00:00:00.000Z')
    expect(resolveMetaArguments(['article:published_time', 'dt'], { dt })).toEqual({
      kind: 'tag',
      tag: { property: 'article:published_time', content: String(dt) },
    })
    expect(resolveMetaArguments(['a', 'obj'], { obj: { nested: 1 } })).toMatchObject({
      kind: 'error',
      code: ErrorCodes.TYPE_ERROR,
    })
  })

  it('resolves 1-arg shorthand from context segment and falls back to openGraph', () => {
    expect(resolveMetaArguments([`'og:title'`], { title: 'Top', openGraph: { title: 'OG' } })).toEqual({
      kind: 'tag',
      tag: { property: 'og:title', content: 'Top' },
    })
    expect(resolveMetaArguments([`'og:title'`], { openGraph: { title: 'OG Only' } })).toEqual({
      kind: 'tag',
      tag: { property: 'og:title', content: 'OG Only' },
    })
    // Empty string on context takes precedence over openGraph via ??
    expect(resolveMetaArguments([`'og:title'`], { title: '', openGraph: { title: 'Fallback' } })).toEqual({
      kind: 'empty',
    })
    // Non-plain openGraph or object values yield empty
    expect(resolveMetaArguments([`'og:title'`], { openGraph: ['not-a-record'] })).toEqual({
      kind: 'empty',
    })
    expect(resolveMetaArguments([`'description'`], { description: { complex: true } })).toEqual({
      kind: 'empty',
    })
    expect(resolveMetaArguments([`'count'`], { count: 0 })).toEqual({
      kind: 'tag',
      tag: { name: 'count', content: '0' },
    })
  })
})

describe('strip-literals edge cases', () => {
  it('preserves exact character lengths and newline positions for valid JS code', () => {
    const code = [
      'const a = "hello // not comment /* nope */"; // line comment',
      'const b = \'escaped \\\' quote \\\\\'; /* multi',
      'line comment with "quotes" */',
      'const re = /[&<>"\']/gi;',
      'const ratio = total / count / 2;',
      'const tpl = `prefix ${user.name + "ok"} suffix`;',
    ].join('\n')

    const stripped = stripCommentsAndLiterals(code)
    expect(stripped.length).toBe(code.length)
    expect(stripped.split('\n').length).toBe(code.split('\n').length)
    expect(stripped).not.toContain('hello')
    expect(stripped).not.toContain('line comment')
    expect(stripped).not.toContain('escaped')
    expect(stripped).toContain('user.name')
    expect(stripped).toContain('total / count / 2')
    // `/[&<>"']/gi` (11 chars) is masked as `/` + 9 spaces + `/`
    expect(stripped).toContain('/         /')
  })

  it('distinguishes regex literals after keywords and punctuation from division', () => {
    const code = `
      function f(x) {
        if (x) return /"quote"\\//g.test(x)
        const d = (a + b) / c / arr[0] / 'str'
        const k = typeof /\\{/
        return d + k
      }
    `
    const stripped = stripCommentsAndLiterals(code)
    expect(stripped.length).toBe(code.length)
    expect(stripped).not.toContain('"quote"')
    expect(stripped).not.toContain('\\{')
    expect(stripped).toContain('(a + b) / c / arr[0] /')
    expect(bracketDepths(stripped).balanced).toBe(true)
  })

  it('handles nested template literals, interpolations with regex/comments, and ordinary $', () => {
    const code = 'const s = `cost $5 ${s.replace(/"/g, "%22") /* } */ + `inner ${deep}`}`;'
    const stripped = stripCommentsAndLiterals(code)
    expect(stripped.length).toBe(code.length)
    // `/"/g` (4 chars) is masked as `/  /` preserving exact length
    expect(stripped).toContain('s.replace(/  /')
    expect(stripped).toContain('deep')
    expect(stripped).not.toContain('cost')
    expect(stripped).not.toContain('inner')
    expect(stripped).not.toContain('%22')
  })

  it('keeps binding markers in stripBindingLiterals', () => {
    const code = 'const a = "hi"; const b = `x ${y}`;'
    const stripped = stripBindingLiterals(code)
    expect(stripped.length).toBe(code.length)
    expect(stripped).toContain('$')
    expect(stripped).toContain('(')
    expect(stripped).toContain('{y}')
    expect(stripped).toContain(')')
  })

  it('handles findInterpolationEnd with nested braces, strings, comments, regex, and unclosed input', () => {
    const code = 'x ? "}" : s.replace(/}/g, "a") /* } */ + { k: 1 }.k } rest'
    const end = findInterpolationEnd(code, 0)
    expect(code[end]).toBe('}')
    expect(code.slice(end)).toBe('} rest')

    // Line comment inside interpolation
    const withLineComment = 'a // }\n + b } tail'
    const end2 = findInterpolationEnd(withLineComment, 0)
    expect(withLineComment.slice(end2)).toBe('} tail')

    // Unclosed interpolation returns code.length
    expect(findInterpolationEnd('a + { b: 1', 0)).toBe(10)
  })

  it('computes bracketDepths accurately and detects unbalanced inputs', () => {
    expect(bracketDepths('')).toEqual({ depths: new Uint16Array(0), balanced: true })

    const { depths, balanced } = bracketDepths('a(b[c{d}])')
    expect(balanced).toBe(true)
    expect(Array.from(depths)).toEqual([0, 0, 1, 1, 2, 2, 3, 2, 1, 0])

    expect(bracketDepths('a(b').balanced).toBe(false)
    expect(bracketDepths('a)b').balanced).toBe(false)
    expect(bracketDepths(')(').balanced).toBe(false)
  })

  it('returns original reference unchanged when no comments or literals exist', () => {
    const plain = 'const x = a + b * c;'
    expect(stripCommentsAndLiterals(plain)).toBe(plain)
  })

  it('preserves exact source length on unclosed block comments, /*/ comments, and unterminated strings at EOF', () => {
    const unclosedComment = 'const x = 1; /* unterminated'
    const strippedComment = stripCommentsAndLiterals(unclosedComment)
    expect(strippedComment.startsWith('const x = 1; ')).toBe(true)
    expect(strippedComment.length).toBe(unclosedComment.length)

    const slashStarSlash = 'const x = 1; /*/ still comment'
    const strippedSlash = stripCommentsAndLiterals(slashStarSlash)
    expect(strippedSlash.startsWith('const x = 1; ')).toBe(true)
    expect(strippedSlash.length).toBe(slashStarSlash.length)
    expect(strippedSlash).not.toContain('still')

    const unclosedStr = 'const s = "unterminated\\'
    const strippedStr = stripCommentsAndLiterals(unclosedStr)
    expect(strippedStr.length).toBe(unclosedStr.length)
  })
})

describe('html-masking edge cases', () => {
  afterEach(() => {
    clearMaskCache()
    clearStashCache()
  })

  describe('skipLeadingHtmlTrivia', () => {
    it('skips whitespace, comments, and masked comment sentinels', () => {
      expect(skipLeadingHtmlTrivia('')).toBe(0)
      expect(skipLeadingHtmlTrivia('   \r\n\t  ')).toBe(8)
      const html = '  <!-- a -->\n\x00STX_HTML_COMMENT_0\x00  <!-- b --><div>hi</div>'
      const idx = skipLeadingHtmlTrivia(html)
      expect(html.slice(idx)).toBe('<div>hi</div>')
    })

    it('stops at unclosed leading HTML comment', () => {
      const html = '  <!-- unclosed <div>'
      expect(skipLeadingHtmlTrivia(html)).toBe(2)
    })
  })

  describe('scanHtmlTags', () => {
    it('scans tags, filters by lowercase name, handles quoted > and raw-text bodies', () => {
      const html = [
        '<!-- <div class="ignored"> -->',
        '<DIV title="a > b" data-x=\'c > d\'>',
        '<img src="x.png" />',
        '<textarea><span class="fake"></span></textarea>',
        '<script>const x = "<p>fake</p>";</script>',
        '<style>.a::after { content: "<b>fake</b>"; }</style>',
        '<title><em>not a tag</em></title>',
        '<p>1 < 2 and <123></p>',
        '</DIV>',
      ].join('')

      const all = scanHtmlTags(html)
      expect(all.map(t => `${t.closing ? '/' : ''}${t.name.toLowerCase()}`)).toEqual([
        'div',
        'img',
        'textarea',
        '/textarea',
        'script',
        '/script',
        'style',
        '/style',
        'title',
        '/title',
        'p',
        '/p',
        '/div',
      ])
      expect(all[1]!.selfClosing).toBe(true)
      expect(all[0]!.attributes).toBe(' title="a > b" data-x=\'c > d\'')

      const onlyImgAndP = scanHtmlTags(html, new Set(['img', 'p']))
      expect(onlyImgAndP.map(t => t.name)).toEqual(['img', 'p', 'p'])
    })

    it('stops cleanly on unclosed tags, unclosed comments, unclosed raw-text, and plaintext', () => {
      expect(scanHtmlTags('<div><span title="unclosed')).toHaveLength(1)
      expect(scanHtmlTags('<div><!-- unclosed <span>')).toHaveLength(1)
      expect(scanHtmlTags('<script>const x = 1; <div>')).toHaveLength(1)
      expect(scanHtmlTags('<plaintext><div>never</div>')).toHaveLength(1)
    })
  })

  describe('element matchers and scanAtElementPosition', () => {
    it('matches script, style, and comment elements case-insensitively and rejects non-matches', () => {
      const s = '<SCRIPT type="module" data-x=">">alert(1)</SCRIPT >rest'
      expect(matchScriptElement(s, 0)).toBe(s.length - 4)
      expect(matchScriptElement('<scriptx></scriptx>', 0)).toBe(-1)
      expect(matchScriptElement('<script>unclosed', 0)).toBe(-1)

      const st = '<STYLE>body{}</STYLE>'
      expect(matchStyleElement(st, 0)).toBe(st.length)
      expect(matchStyleElement('<stylex></stylex>', 0)).toBe(-1)

      expect(matchHtmlComment('<!-- hi -->x', 0)).toBe(11)
      expect(matchHtmlComment('<!---->', 0)).toBe(7)
      expect(matchHtmlComment('<!-- unclosed', 0)).toBe(-1)
      expect(matchHtmlComment('<div>', 0)).toBe(-1)
    })

    it('ignores tokens inside attribute values, comments, and raw-text bodies', () => {
      const xss = '<div title="<script>evil()</script>" data-c="<!-- fake -->"><!-- <script>inComment</script> --><style>/* <script>inStyle</script> */</style><script>real()</script></div>'
      const scripts = scanAtElementPosition(xss, matchScriptElement)
      expect(scripts).toHaveLength(1)
      expect(scripts[0]!.token).toBe('<script>real()</script>')

      const firstComment = scanAtElementPosition('<!-- 1 --><!-- 2 -->', matchHtmlComment, { firstOnly: true })
      expect(firstComment).toHaveLength(1)
      expect(firstComment[0]!.token).toBe('<!-- 1 -->')
    })

    it('strips scripts and optionally styles without touching attribute strings', () => {
      const html = '<div data-s="<script>keep</script>"><script>drop()</script><style>body{}</style><p>ok</p></div>'
      expect(stripRawTextElements(html, false)).toBe('<div data-s="<script>keep</script>"><style>body{}</style><p>ok</p></div>')
      expect(stripRawTextElements(html, true)).toBe('<div data-s="<script>keep</script>"><p>ok</p></div>')

      const clean = '<p>no scripts or styles</p>'
      expect(stripRawTextElements(clean, true)).toBe(clean)
    })
  })

  describe('mightContainOwnTextMustache', () => {
    it('detects contiguous and split mustaches in element text while ignoring opaque regions and attributes', () => {
      expect(mightContainOwnTextMustache('')).toBe(false)
      expect(mightContainOwnTextMustache('<p>{{ name }}</p>')).toBe(true)
      expect(mightContainOwnTextMustache('<p><span>{</span>{x}<span>}</span></p>')).toBe(true)
      expect(mightContainOwnTextMustache('<p>{ only one }</p>')).toBe(false)
      expect(mightContainOwnTextMustache('<div title="{{ attr }}"><script>{{ js }}</script><style>{{ css }}</style><!-- {{ cmt }} --></div>')).toBe(false)
      expect(mightContainOwnTextMustache('<p>1 < 2 {{ ok }}</p>')).toBe(true)
      expect(mightContainOwnTextMustache('<div title="unclosed {{ no }}')).toBe(false)
    })
  })

  describe('evictOldest, masking memos, stashing, and script scanning', () => {
    it('evicts oldest insertion-order keys from a Map', () => {
      const cache = new Map<string, number>([['a', 1], ['b', 2], ['c', 3]])
      evictOldest(cache, 3)
      expect([...cache.keys()]).toEqual(['b', 'c'])
      evictOldest(cache, 5)
      expect([...cache.keys()]).toEqual(['b', 'c'])
      evictOldest(cache, 0)
      expect(cache.size).toBe(0)
    })

    it('masks, memoizes medium and large documents, and isolates returned token arrays', async () => {
      const medium = `${'<p>x</p>'.repeat(200)}<!-- c1 --><!-- c2 -->`
      const first = maskAtElementPosition(medium, matchHtmlComment, (_t, i) => `P${i}`, 'test-key')
      expect(first.tokens).toEqual(['<!-- c1 -->', '<!-- c2 -->'])
      first.tokens.push('MUTATED')

      const second = maskAtElementPosition(medium, matchHtmlComment, (_t, i) => `P${i}`, 'test-key')
      expect(second.tokens).toEqual(['<!-- c1 -->', '<!-- c2 -->'])
      expect(second.output).toBe(first.output)

      // Large (>64KB) document uses render-scoped memo inside withHtmlMaskMemos
      const large = `${'a'.repeat(70_000)}<script>const x = 1;</script>`
      await withHtmlMaskMemos(async () => {
        const s1 = stashScriptElements(large)
        expect(s1.scripts).toEqual(['<script>const x = 1;</script>'])
        s1.scripts.push('MUTATED')

        const s2 = stashScriptElements(large)
        expect(s2.scripts).toEqual(['<script>const x = 1;</script>'])
        // Identity restore fast path when unchanged
        expect(s2.restore(s2.output)).toBe(large)
        // Rewritten output restores scripts at sentinels
        expect(s2.restore(`PREFIX:${s2.output}`)).toBe(`PREFIX:${large}`)

        // Nested withHtmlMaskMemos reuses active scope
        await withHtmlMaskMemos(async () => {
          const scanned1 = scanHtmlScriptElements(large)
          expect(scanned1).toHaveLength(1)
          scanned1[0]!.attrs = 'MUTATED'
          const scanned2 = scanHtmlScriptElements(large)
          expect(scanned2[0]!.attrs).toBe('')
        })
      })
    })

    it('clears render memos even if render throws', async () => {
      await expect(
        withHtmlMaskMemos(async () => {
          throw new Error('render boom')
        }),
      ).rejects.toThrow('render boom')
    })

    it('handles restoreStashedScripts edge cases and scanHtmlScriptElements boundaries', () => {
      expect(restoreStashedScripts('no scripts', [])).toBe('no scripts')
      expect(restoreStashedScripts('\x00STX_SCRIPT_0\x00|\x00STX_SCRIPT_99\x00', ['<script>ok</script>']))
        .toBe('<script>ok</script>|')

      const doc = '<div><script server lang="ts">const a = 1</script><p>hi</p><SCRIPT>console.log(2)</SCRIPT></div>'
      const scripts = scanHtmlScriptElements(doc)
      expect(scripts).toHaveLength(2)
      expect(scripts[0]!.attrs).toBe(' server lang="ts"')
      expect(doc.slice(scripts[0]!.bodyStart, scripts[0]!.bodyEnd)).toBe('const a = 1')
      expect(doc.slice(scripts[0]!.start, scripts[0]!.end)).toBe('<script server lang="ts">const a = 1</script>')
      expect(doc.slice(scripts[1]!.bodyStart, scripts[1]!.bodyEnd)).toBe('console.log(2)')
    })
  })
})
