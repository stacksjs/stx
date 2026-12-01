import { describe, expect, it } from 'bun:test'
import {
  extractBalancedExpression,
  extractDirectiveParams,
  findExpressions,
  findMatchingDelimiter,
  parseArguments,
  parseExpressionWithFilters,
  parseScriptDeclarations,
  splitByPipe,
  Tokenizer,
} from '../../src/parser/expression-parser'

describe('expression-parser edge cases', () => {
  describe('findExpressions', () => {
    it('returns empty array for empty or plain text inputs', () => {
      expect(findExpressions('')).toEqual([])
      expect(findExpressions('Hello world, no expressions here!')).toEqual([])
      expect(findExpressions('{ single braces } and { ! single bang ! }')).toEqual([])
    })

    it('finds escaped, raw {!! !!}, and triple-brace {{{ }}} expressions in order', () => {
      const source = 'A {{ name }} B {!! html !!} C {{{ rawHtml }}} D'
      const matches = findExpressions(source)

      expect(matches).toHaveLength(3)
      expect(matches[0]).toEqual({
        fullMatch: '{{ name }}',
        expression: 'name',
        start: 2,
        end: 12,
        isRaw: false,
      })
      expect(matches[1]).toEqual({
        fullMatch: '{!! html !!}',
        expression: 'html',
        start: 15,
        end: 27,
        isRaw: true,
      })
      expect(matches[2]).toEqual({
        fullMatch: '{{{ rawHtml }}}',
        expression: 'rawHtml',
        start: 30,
        end: 45,
        isRaw: true,
      })
    })

    it('handles adjacent expressions with no intervening text', () => {
      const source = '{{a}}{!!b!!}{{{c}}}{{d}}'
      const matches = findExpressions(source)
      expect(matches.map(m => ({ expr: m.expression, isRaw: m.isRaw }))).toEqual([
        { expr: 'a', isRaw: false },
        { expr: 'b', isRaw: true },
        { expr: 'c', isRaw: true },
        { expr: 'd', isRaw: false },
      ])
    })

    it('handles empty and whitespace-only expressions', () => {
      expect(findExpressions('{{}}')).toEqual([
        { fullMatch: '{{}}', expression: '', start: 0, end: 4, isRaw: false },
      ])
      expect(findExpressions('{{   \t\r\n  }}')).toEqual([
        { fullMatch: '{{   \t\r\n  }}', expression: '', start: 0, end: 12, isRaw: false },
      ])
      expect(findExpressions('{!!  !!}')).toEqual([
        { fullMatch: '{!!  !!}', expression: '', start: 0, end: 8, isRaw: true },
      ])
      expect(findExpressions('{{{  }}}')).toEqual([
        { fullMatch: '{{{  }}}', expression: '', start: 0, end: 8, isRaw: true },
      ])
    })

    it('respects closing delimiters inside single, double, and template strings', () => {
      const source = `{{ "a}}b" }} {{ 'c}}d' }} {{ \`e}}f\` }} {!! "x!!}y" !!}`
      const matches = findExpressions(source)
      expect(matches.map(m => m.expression)).toEqual([
        '"a}}b"',
        `'c}}d'`,
        '`e}}f`',
        '"x!!}y"',
      ])
    })

    it('respects escaped quotes inside strings', () => {
      const source = `{{ "hello \\"}} world" }} {{ 'it\\'s }} fine' }}`
      const matches = findExpressions(source)
      expect(matches.map(m => m.expression)).toEqual([
        '"hello \\"}} world"',
        `'it\\'s }} fine'`,
      ])
    })

    it('respects template literals with nested ${} expressions and braces', () => {
      const source = '{{ `count: ${items.map(x => ({ v: x })).length} }}` }}'
      const matches = findExpressions(source)
      expect(matches).toHaveLength(1)
      expect(matches[0]!.expression).toBe('`count: ${items.map(x => ({ v: x })).length} }}`')
    })

    it('handles nested parentheses, brackets, and spaced object literals', () => {
      const source = '{{ fn([1, 2], { a: { b: 3 } }) }}'
      const matches = findExpressions(source)
      expect(matches).toHaveLength(1)
      expect(matches[0]!.expression).toBe('fn([1, 2], { a: { b: 3 } })')
    })

    it('handles deeply nested parentheses and brackets', () => {
      const depth = 40
      const expr = `${'('.repeat(depth)}x${')'.repeat(depth)}`
      const matches = findExpressions(`{{ ${expr} }}`)
      expect(matches).toHaveLength(1)
      expect(matches[0]!.expression).toBe(expr)
    })

    it('skips unclosed expressions and still finds later valid ones', () => {
      expect(findExpressions('{{ unclosed')).toEqual([])
      expect(findExpressions('{!! unclosed')).toEqual([])
      expect(findExpressions('{{{ unclosed')).toEqual([])
      // Unclosed opener followed by valid expression
      const matches = findExpressions('prefix {{ broken {{ valid }} suffix')
      expect(matches).toHaveLength(1)
      expect(matches[0]!.expression).toBe('valid')
    })

    it('handles Unicode, emoji, and CRLF multiline expressions', () => {
      const source = '<div>{{\r\n  "🎉 café 日本語" +\r\n  user.name\r\n}}</div>'
      const matches = findExpressions(source)
      expect(matches).toHaveLength(1)
      expect(matches[0]!.expression).toBe('"🎉 café 日本語" +\r\n  user.name')
    })

    it('documents current behavior on tight object closing before }} (no space)', () => {
      // Because findExpressionEnd decrements depth.brace before checking closeDelim,
      // `{{ {a: 1}}}` closes early at the object's closing `}`.
      const tight = findExpressions('{{ {a: 1}}}')
      expect(tight).toHaveLength(1)
      expect(tight[0]!.expression).toBe('{a: 1')

      // Adding a space between object `}` and `}}` avoids early termination.
      const spaced = findExpressions('{{ {a: 1} }}')
      expect(spaced).toHaveLength(1)
      expect(spaced[0]!.expression).toBe('{a: 1}')
    })

    it('documents current behavior on escaped backslash before closing quote', () => {
      // prevChar === '\\' does not count consecutive backslashes, so `"a\\"` leaves string open.
      const matches = findExpressions('{{ "a\\\\" }}')
      expect(matches).toEqual([])
    })
  })

  describe('parseExpressionWithFilters', () => {
    it('handles empty and whitespace-only expressions', () => {
      expect(parseExpressionWithFilters('')).toEqual({ baseExpression: '', filters: [] })
      expect(parseExpressionWithFilters('   ')).toEqual({ baseExpression: '', filters: [] })
    })

    it('parses base expression with no filters', () => {
      expect(parseExpressionWithFilters('user.profile.name')).toEqual({
        baseExpression: 'user.profile.name',
        filters: [],
      })
    })

    it('parses chained filters with and without arguments', () => {
      const parsed = parseExpressionWithFilters(`title | trim | truncate(20, '...') | uppercase`)
      expect(parsed).toEqual({
        baseExpression: 'title',
        filters: [
          { name: 'trim', args: [] },
          { name: 'truncate', args: ['20', `'...'`] },
          { name: 'uppercase', args: [] },
        ],
      })
    })

    it('does not split on logical OR || or pipes inside strings and nested groups', () => {
      const parsed = parseExpressionWithFilters(
        `a || b | default("x | y") | map(fn(1 | 2)) | join(\`a | \${c | d}\`)`,
      )
      expect(parsed.baseExpression).toBe('a || b')
      expect(parsed.filters).toEqual([
        { name: 'default', args: ['"x | y"'] },
        { name: 'map', args: ['fn(1 | 2)'] },
        { name: 'join', args: ['`a | ${c | d}`'] },
      ])
    })

    it('ignores empty filter segments between pipes', () => {
      const parsed = parseExpressionWithFilters('value |  | upper | ')
      expect(parsed).toEqual({
        baseExpression: 'value',
        filters: [{ name: 'upper', args: [] }],
      })
    })

    it('gracefully handles malformed filter with unclosed parenthesis', () => {
      const parsed = parseExpressionWithFilters('value | truncate(10, "..."')
      expect(parsed).toEqual({
        baseExpression: 'value',
        filters: [{ name: 'truncate', args: [] }],
      })
    })

    it('supports backslash-escaped literal pipes via splitByPipe', () => {
      const parsed = parseExpressionWithFilters('value | replace(\\|, "-") | upper')
      expect(parsed.baseExpression).toBe('value')
      expect(parsed.filters).toEqual([
        { name: 'replace', args: ['|', '"-"'] },
        { name: 'upper', args: [] },
      ])
    })

    it('handles filters with complex nested object/array arguments', () => {
      const parsed = parseExpressionWithFilters('price | format({ currency: "USD", locales: ["en", "fr"] })')
      expect(parsed.filters).toEqual([
        { name: 'format', args: ['{ currency: "USD", locales: ["en", "fr"] }'] },
      ])
    })
  })

  describe('parseArguments', () => {
    it('returns empty array for empty or whitespace-only input', () => {
      expect(parseArguments('')).toEqual([])
      expect(parseArguments('   \t\n  ')).toEqual([])
    })

    it('splits simple and nested arguments preserving structure', () => {
      expect(parseArguments('1, "two", [3, 4], { a: 5, b: fn(6, 7) }')).toEqual([
        '1',
        '"two"',
        '[3, 4]',
        '{ a: 5, b: fn(6, 7) }',
      ])
    })

    it('preserves commas inside single, double, and template strings', () => {
      expect(parseArguments(`'a, b', "c, d", \`e, \${fn(1, 2)}, f\``)).toEqual([
        `'a, b'`,
        '"c, d"',
        '`e, ${fn(1, 2)}, f`',
      ])
    })

    it('handles escaped quotes inside string arguments', () => {
      expect(parseArguments(`"a\\", b", 'c\\', d'`)).toEqual([
        `"a\\", b"`,
        `'c\\', d'`,
      ])
    })

    it('handles nested braces inside template literal expressions', () => {
      expect(parseArguments('`val=${({ a: 1, b: 2 }).a}`, second')).toEqual([
        '`val=${({ a: 1, b: 2 }).a}`',
        'second',
      ])
    })

    it('handles trailing, leading, and consecutive commas', () => {
      expect(parseArguments('a, b, ')).toEqual(['a', 'b'])
      expect(parseArguments(', a')).toEqual(['', 'a'])
      expect(parseArguments('a,,b')).toEqual(['a', '', 'b'])
    })

    it('handles Unicode, emoji, and multiline arguments', () => {
      expect(parseArguments('"🚀, launch",\r\n  { label: "café, tea" }')).toEqual([
        '"🚀, launch"',
        '{ label: "café, tea" }',
      ])
    })
  })

  describe('extractDirectiveParams', () => {
    it('extracts balanced parameters immediately after directive name', () => {
      const source = '@foreach($items as $item)<div></div>'
      expect(extractDirectiveParams(source, '@foreach'.length)).toEqual({
        params: '$items as $item',
        endPos: 25,
      })
    })

    it('skips leading whitespace and newlines before opening parenthesis', () => {
      const source = '@if  \t\r\n (a && b) ok'
      expect(extractDirectiveParams(source, '@if'.length)).toEqual({
        params: 'a && b',
        endPos: 17,
      })
    })

    it('handles nested parentheses and quoted closing parentheses', () => {
      const source = '@if((a && fn(")")) || b === \')\' ) body'
      const result = extractDirectiveParams(source, '@if'.length)
      expect(result).toEqual({
        params: '(a && fn(")")) || b === \')\' ',
        endPos: 33,
      })
    })

    it('returns empty params string for empty parentheses', () => {
      expect(extractDirectiveParams('@csrf()', '@csrf'.length)).toEqual({
        params: '',
        endPos: 7,
      })
    })

    it('returns null when no parenthesis, unclosed parenthesis, or out-of-bounds offset', () => {
      expect(extractDirectiveParams('@auth <div></div>', '@auth'.length)).toBeNull()
      expect(extractDirectiveParams('@if(unclosed && (a)', '@if'.length)).toBeNull()
      expect(extractDirectiveParams('@if', 3)).toBeNull()
      expect(extractDirectiveParams('@if(x)', 100)).toBeNull()
    })
  })

  describe('parseScriptDeclarations', () => {
    it('returns empty array for empty, whitespace, or comment-only scripts', () => {
      expect(parseScriptDeclarations('')).toEqual([])
      expect(parseScriptDeclarations('   \n\t  ')).toEqual([])
      expect(parseScriptDeclarations('// comment\n/* block comment */')).toEqual([])
    })

    it('extracts const, let, var, and exported variable declarations', () => {
      const script = `
        const title = 'Hello';
        let count = 42;
        var legacy = true;
        export const apiUrl = "https://example.com";
      `
      const decls = parseScriptDeclarations(script)
      expect(decls.map(d => ({ type: d.type, name: d.name, value: d.value, exported: d.exported }))).toEqual([
        { type: 'variable', name: 'title', value: `'Hello'`, exported: false },
        { type: 'variable', name: 'count', value: '42', exported: false },
        { type: 'variable', name: 'legacy', value: 'true', exported: false },
        { type: 'variable', name: 'apiUrl', value: '"https://example.com"', exported: true },
      ])
    })

    it('handles implicit statement endings without semicolons', () => {
      const script = `const a = 1 + 2\nlet b = [1, 2, 3]\nconst c = { x: 1, y: 2 }`
      const decls = parseScriptDeclarations(script)
      expect(decls.map(d => ({ name: d.name, value: d.value }))).toEqual([
        { name: 'a', value: '1 + 2' },
        { name: 'b', value: '[1, 2, 3]' },
        { name: 'c', value: '{ x: 1, y: 2 }' },
      ])
    })

    it('keeps inner declarations inside arrow function bodies part of the outer value', () => {
      const script = `
        const helper = (x) => {
          const doubled = x * 2;
          return doubled;
        };
        const after = 10;
      `
      const decls = parseScriptDeclarations(script)
      expect(decls).toHaveLength(2)
      expect(decls[0]!.name).toBe('helper')
      expect(decls[0]!.value).toContain('const doubled = x * 2;')
      expect(decls[1]!.name).toBe('after')
      expect(decls[1]!.value).toBe('10')
    })

    it('handles object and array destructuring patterns including exported destructuring', () => {
      const script = `
        const { a, nested: { b } } = sourceObj;
        export let [first, second] = getPair();
      `
      const decls = parseScriptDeclarations(script)
      expect(decls).toHaveLength(2)
      expect(decls[0]!.name).toBe('__stx_destructured_0')
      expect(decls[0]!.exported).toBe(false)
      expect(decls[0]!.value).toBe('sourceObj; const { a, nested: { b } } = __stx_destructured_0')
      expect(decls[1]!.name).toBe('__stx_destructured_1')
      expect(decls[1]!.exported).toBe(true)
      expect(decls[1]!.value).toBe('getPair(); let [first, second] = __stx_destructured_1')
    })

    it('extracts named function and exported function declarations with nested braces', () => {
      const script = `
        function greet(name) {
          if (name) { return \`Hi \${name}\`; }
          return 'Hi';
        }
        export function sum(a, b) { return a + b; }
      `
      const decls = parseScriptDeclarations(script)
      expect(decls).toHaveLength(2)
      expect(decls[0]).toMatchObject({
        type: 'function',
        name: 'greet',
        exported: false,
      })
      expect(decls[0]!.value).toStartWith('function greet(name)')
      expect(decls[1]).toMatchObject({
        type: 'function',
        name: 'sum',
        exported: true,
        value: 'function sum(a, b) { return a + b; }',
      })
    })

    it('handles incomplete, uninitialized, or malformed declarations without throwing', () => {
      expect(parseScriptDeclarations('export')).toEqual([])
      expect(parseScriptDeclarations('const')).toEqual([])
      expect(parseScriptDeclarations('function')).toEqual([])
      expect(parseScriptDeclarations('let uninitialized;')).toEqual([])
      expect(parseScriptDeclarations('const { unclosed = 1')).toEqual([])
      expect(parseScriptDeclarations('function noBody(a, b)')).toEqual([])
      // Unclosed function body does not consume its inner tokens, so inner const is seen
      expect(parseScriptDeclarations('function unclosedBody() { const x = 1')).toEqual([
        {
          type: 'variable',
          name: 'x',
          value: '1',
          exported: false,
          start: 26,
          end: 37,
        },
      ])
    })

    it('handles comments interspersed between keywords and initializers', () => {
      const script = 'export /* c1 */ const /* c2 */ answer /* c3 */ = /* c4 */ 42;'
      const decls = parseScriptDeclarations(script)
      expect(decls).toHaveLength(1)
      expect(decls[0]!.name).toBe('answer')
      expect(decls[0]!.value).toBe('42')
      expect(decls[0]!.exported).toBe(true)
    })
  })

  describe('re-exported tokenizer utilities', () => {
    it('re-exports working Tokenizer, findMatchingDelimiter, extractBalancedExpression, and splitByPipe', () => {
      const tokens = new Tokenizer('const x = 1').tokenize()
      expect(tokens.some(t => t.type === 'IDENTIFIER' && t.value === 'const')).toBe(true)

      expect(findMatchingDelimiter('(a + (b * c))', '(', ')', 0)).toBe(12)
      expect(findMatchingDelimiter('(unclosed', '(', ')', 0)).toBe(-1)

      expect(extractBalancedExpression('fn(1, 2) }} rest', 0)).toEqual({
        expression: 'fn(1, 2) ',
        endPos: 9,
      })

      expect(splitByPipe('a | b | c')).toEqual(['a', 'b', 'c'])
    })
  })
})
