import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, test } from 'bun:test'
import { extractClassesFromDocument, extractClassesFromLine, getClassAtPosition } from '../src/ts-css/utils/class-matcher'
import { extractAllColors, extractColorFromCSS, isColorClass } from '../src/ts-css/utils/color-extractor'
import { addRemToPxComment, extractRuleForClass, formatCSSDeclarations, prettifyCSS } from '../src/ts-css/utils/css-parser'
import { findCssDefinitionForClass, findCssStylesForClass, isCssClassName, isInScriptTag, isInStyleTag } from '../src/utils/cssUtils'
import { directiveDiagnosticAction } from '../src/utils/directive-code-actions'
import { formatJSDoc } from '../src/utils/jsdocUtils'
import { findForeachDeclarationForVariable } from '../src/utils/stxUtils'
import { COMPONENT_SEARCH_DIRECTORIES, findTemplatePathReferences, getTemplatePathCompletionContext, TEMPLATE_SEARCH_DIRECTORIES } from '../src/utils/template-paths'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

class MockPosition {
  constructor(readonly line: number, readonly character: number) {}

  isBefore(other: MockPosition): boolean {
    return this.line < other.line || (this.line === other.line && this.character < other.character)
  }

  isAfter(other: MockPosition): boolean {
    return other.isBefore(this)
  }
}

function createMockDocument(text: string, fsPath = '/workspace/page.stx'): vscode.TextDocument {
  const lines = text.split('\n')
  const lineStarts: number[] = []
  let acc = 0
  for (const line of lines) {
    lineStarts.push(acc)
    acc += line.length + 1
  }

  return {
    uri: { fsPath } as vscode.Uri,
    getText: () => text,
    lineAt: (line: number) => ({ text: lines[line] ?? '' }) as vscode.TextLine,
    offsetAt: (pos: vscode.Position) => (lineStarts[pos.line] ?? text.length) + pos.character,
    positionAt: (offset: number) => {
      const clamped = Math.max(0, Math.min(offset, text.length))
      let line = 0
      for (let i = 0; i < lineStarts.length; i++) {
        if (lineStarts[i] <= clamped)
          line = i
        else
          break
      }
      return new MockPosition(line, clamped - lineStarts[line]) as unknown as vscode.Position
    },
  } as unknown as vscode.TextDocument
}

function pos(line: number, character: number): vscode.Position {
  return new MockPosition(line, character) as unknown as vscode.Position
}

// =============================================================================
// 1. stxUtils (findForeachDeclarationForVariable)
// =============================================================================

describe('stxUtils — findForeachDeclarationForVariable', () => {
  test('finds declaration on current line and within 10 lines above', () => {
    const lines = [
      '@foreach(users as user)',
      '  <div>1</div>',
      '  <div>2</div>',
      '  <div>3</div>',
      '  <div>4</div>',
      '  <div>5</div>',
      '  <div>6</div>',
      '  <div>7</div>',
      '  <div>8</div>',
      '  <div>9</div>',
      '  <span>{{ user.name }}</span>',
      '  <span>{{ user.email }}</span>',
    ]
    const doc = createMockDocument(lines.join('\n'))

    // On same line (i = 0)
    expect(findForeachDeclarationForVariable(doc, 0, 'user')).toBe(0)
    // Exactly 10 lines below (i = 10)
    expect(findForeachDeclarationForVariable(doc, 10, 'user')).toBe(0)
    // 11 lines below -> beyond 10-line lookback window
    expect(findForeachDeclarationForVariable(doc, 11, 'user')).toBeNull()
  })

  test('returns nearest enclosing @foreach when multiple loops bind the same variable name', () => {
    const doc = createMockDocument([
      '@foreach(outerItems as item)',
      '  <div>outer</div>',
      '  @foreach(innerItems as item, idx)',
      '    <span>{{ item }}</span>',
    ].join('\n'))

    expect(findForeachDeclarationForVariable(doc, 3, 'item')).toBe(2)
    // Only captures the item variable (group 2), not the index variable (group 3)
    expect(findForeachDeclarationForVariable(doc, 3, 'idx')).toBeNull()
  })

  test('handles extra whitespace and safely stops at line 0 without negative indexing', () => {
    const doc = createMockDocument([
      '<div>header</div>',
      '@foreach  (  accounts   as   account)',
      '  <p>{{ account.id }}</p>',
    ].join('\n'))

    expect(findForeachDeclarationForVariable(doc, 2, 'account')).toBe(1)
    expect(findForeachDeclarationForVariable(doc, 2, 'missing')).toBeNull()

    // Handles trailing whitespace before ')'
    const docTrailingSpace = createMockDocument('@foreach(accounts as account )')
    expect(findForeachDeclarationForVariable(docTrailingSpace, 0, 'account')).toBe(0)
  })
})

// =============================================================================
// 2. cssUtils
// =============================================================================

describe('cssUtils', () => {
  test('findCssStylesForClass extracts styles from multiple <style> blocks, inline styles, and linked CSS files', () => {
    const dir = makeTempDir('stx-vscode-css-')
    fs.writeFileSync(
      path.join(dir, 'theme.css'),
      '.card { background: #fff; border: 1px solid #eee; }\n.other { color: red; }\n',
      'utf8',
    )

    const html = [
      '<link rel="stylesheet" href="./theme.css">',
      '<link rel="stylesheet" href="https://cdn.example.com/remote.css">',
      '<link rel="stylesheet" href="./missing.css">',
      '<style>',
      '  .card { padding: 1rem;; margin: 0; }',
      '  .empty {   }',
      '</style>',
      '<style scoped>',
      '  .card { border-radius: 8px }',
      '</style>',
      '<div class="card" style="box-shadow: none;">Hello</div>',
    ].join('\n')

    const doc = createMockDocument(html, path.join(dir, 'index.stx'))
    const styles = findCssStylesForClass(doc, 'card')

    // Local styles + inline appear before imported styles
    expect(styles).toContain('  padding: 1rem;')
    expect(styles).toContain('  margin: 0;')
    expect(styles).toContain('  border-radius: 8px;')
    expect(styles).toContain('  box-shadow: none; /* inline */')
    expect(styles).toContain('  box-shadow: none; /* inline - current element */')
    expect(styles).toContain('  background: #fff; /* from theme.css */')
    expect(styles).toContain('  border: 1px solid #eee; /* from theme.css */')

    const localIdx = styles.indexOf('  padding: 1rem;')
    const importIdx = styles.indexOf('  background: #fff; /* from theme.css */')
    expect(localIdx).toBeLessThan(importIdx)

    expect(findCssStylesForClass(doc, 'empty')).toEqual([])
    expect(findCssStylesForClass(doc, 'does-not-exist')).toEqual([])

    // Single-quoted class attribute and class attribute at offset 0
    const singleQuoteDoc = createMockDocument('<div style="color: green;" class=\'solo\'></div>')
    expect(findCssStylesForClass(singleQuoteDoc, 'solo')).toContain('  color: green; /* inline - current element */')

    const offsetZeroDoc = createMockDocument('class="zero" style="opacity: 0.5;"')
    expect(findCssStylesForClass(offsetZeroDoc, 'zero')).toContain('  opacity: 0.5; /* inline - current element */')
  })

  test('isInStyleTag and isInScriptTag detect boundaries across multiple blocks and attributes', () => {
    const text = [
      '<div class="top">hi</div>',
      '<style scoped>',
      '.btn { color: red; }',
      '</style>',
      '<p>between</p>',
      '<SCRIPT server>',
      'const x = 1',
      '</SCRIPT>',
      '<style>',
      '.second { display: flex; }',
      '</style>',
    ].join('\n')
    const doc = createMockDocument(text)

    expect(isInStyleTag(doc, pos(0, 5))).toBe(false)
    expect(isInStyleTag(doc, pos(2, 3))).toBe(true)
    expect(isInStyleTag(doc, pos(4, 3))).toBe(false)
    expect(isInStyleTag(doc, pos(9, 5))).toBe(true)

    expect(isInScriptTag(doc, pos(2, 3))).toBe(false)
    expect(isInScriptTag(doc, pos(6, 5))).toBe(true)
    expect(isInScriptTag(doc, pos(9, 5))).toBe(false)
  })

  test('findCssDefinitionForClass returns exact line and character across multiple style blocks', () => {
    const text = [
      '<style>',
      '  .alpha { color: red; }',
      '</style>',
      '<style lang="css">',
      '  .beta { color: blue; }',
      '</style>',
    ].join('\n')
    const doc = createMockDocument(text)

    expect(findCssDefinitionForClass(doc, 'alpha')).toEqual({ line: 1, character: 2 })
    expect(findCssDefinitionForClass(doc, 'beta')).toEqual({ line: 4, character: 2 })
    expect(findCssDefinitionForClass(doc, 'gamma')).toBeNull()
  })

  test('isCssClassName checks style context and leading dot', () => {
    const text = [
      '<div class="btn">text</div>',
      '<style>',
      '  .btn { color: red; }',
      '  div { margin: 0; }',
      '</style>',
    ].join('\n')
    const doc = createMockDocument(text)

    // Inside style block right after `.btn`
    expect(isCssClassName(doc, pos(2, 6), 'btn')).toBe(true)
    // Inside style block but no leading dot (`div`)
    expect(isCssClassName(doc, pos(3, 5), 'div')).toBe(false)
    // Outside style block
    expect(isCssClassName(doc, pos(0, 15), 'btn')).toBe(false)
    // Cursor past the word
    expect(isCssClassName(doc, pos(2, 18), 'btn')).toBe(false)
  })
})

// =============================================================================
// 3. jsdocUtils (formatJSDoc)
// =============================================================================

describe('jsdocUtils — formatJSDoc', () => {
  test('formats full JSDoc with description, params, returns, throws, deprecated, examples, and see', () => {
    const raw = `/**
     * Renders a greeting message.
     *
     * @param {string} name - The recipient name
     * @param count - Repeat count
     * @param {boolean} shout
     * @returns {string} The formatted greeting
     * @throws {RangeError} When count is negative
     * @deprecated Use greetV2 instead
     * @example
     *   // Basic usage
     *   const msg = greet('Ada', 2)
     *
     *   console.log(msg)
     * @see greetV2
     * @see https://example.com/docs
     */`

    const formatted = formatJSDoc(raw)
    expect(formatted).toContain('Renders a greeting message.')
    expect(formatted).toContain('**Parameter** `name`: *{string}* - *The recipient name*')
    expect(formatted).toContain('**Parameter** `count` - *Repeat count*')
    expect(formatted).toContain('**Parameter** `shout`: *{boolean}*')
    expect(formatted).toContain('**Returns** *{string}* *The formatted greeting*')
    expect(formatted).toContain('**Throws** *{RangeError}* *When count is negative*')
    expect(formatted).toContain('**⚠️ Deprecated** *Use greetV2 instead*')
    expect(formatted).toContain('**Example**\n\n```typescript\n // Basic usage')
    expect(formatted).toContain('const msg = greet(\'Ada\', 2)')
    expect(formatted).toContain('console.log(msg)\n```')
    expect(formatted).toContain('**See**: [`greetV2`](#)')
    expect(formatted).toContain('**See**: [`https://example.com/docs`](#)')
  })

  test('formats one-liner object @example into multi-line block and handles singular @return/@throw', () => {
    const raw = [
      '/**',
      ' * @return {number} total',
      ' * @throw Error on overflow',
      ' * @deprecated Use newFn',
      ' * @example configure({ a: 1, b: 2 })',
      ' * @see newFn',
      ' */',
    ].join('\n')

    const formatted = formatJSDoc(raw)
    expect(formatted).toContain('**Returns** *{number}* *total*')
    expect(formatted).toContain('**Throws** *Error on overflow*')
    expect(formatted).toContain('**⚠️ Deprecated** *Use newFn*')
    expect(formatted).toContain('configure({\n  a: 1,\n  b: 2\n})')
    expect(formatted).toContain('**See**: [`newFn`](#)')
  })

  test('strips closing */ cleanly, prevents cross-line tag bleed, and dedents multi-line @example blocks', () => {
    const simple = '/**\n * Simple description.\n */'
    expect(formatJSDoc(simple)).toBe('Simple description.')

    const bareDeprecated = [
      '/**',
      ' * @returns {void}',
      ' * @deprecated',
      ' * @see replacementFn',
      ' */',
    ].join('\n')
    const depFormatted = formatJSDoc(bareDeprecated)
    expect(depFormatted).toContain('**Returns** *{void}*')
    expect(depFormatted).not.toContain('*@deprecated*')
    expect(depFormatted).toContain('**⚠️ Deprecated**')
    expect(depFormatted).not.toContain('*@see replacementFn*')
    expect(depFormatted).toContain('**See**: [`replacementFn`](#)')

    const nestedExample = [
      '/**',
      ' * @example',
      ' *   if (ok) {',
      ' *     run()',
      ' *   }',
      ' */',
    ].join('\n')
    expect(formatJSDoc(nestedExample)).toBe('**Example**\n\n```typescript\nif (ok) {\n  run()\n}\n```')
  })

  test('returns empty string for blank JSDoc comment', () => {
    expect(formatJSDoc('/**  */')).toBe('')
    expect(formatJSDoc('')).toBe('')
  })
})

// =============================================================================
// 4. directive-code-actions
// =============================================================================

describe('directive-code-actions — directiveDiagnosticAction', () => {
  test('parses unclosed, mismatched, unexpected, and ignores unrelated diagnostics', () => {
    expect(directiveDiagnosticAction('Unclosed @if directive. Expected @endif')).toEqual({
      kind: 'add-closing',
      directive: 'endif',
    })
    expect(directiveDiagnosticAction('Mismatched directive. Expected @endforeach but found @endif')).toEqual({
      kind: 'replace-closing',
      directive: 'endforeach',
    })
    expect(directiveDiagnosticAction('Unexpected @endfor. No matching opening directive found')).toEqual({
      kind: 'remove-closing',
      directive: 'endfor',
    })

    expect(directiveDiagnosticAction('Unknown directive @foo')).toBeUndefined()
    expect(directiveDiagnosticAction('Unclosed @if directive. Expected @endif extra')).toBeUndefined()
    expect(directiveDiagnosticAction('')).toBeUndefined()
  })
})

// =============================================================================
// 5. template-paths edge cases
// =============================================================================

describe('template-paths edge cases', () => {
  test('handles escaped quotes and nested brackets/braces inside @includeWhen and @includeUnless', () => {
    const line = `@includeWhen(msg === 'don\\'t, stop' && fn({ a: [1, 2] }), 'views/safe')`
    const refs = findTemplatePathReferences(line)
    expect(refs).toHaveLength(1)
    expect(refs[0].kind).toBe('include')
    expect(refs[0].path).toBe('views/safe')
    expect(line.slice(refs[0].start, refs[0].end)).toBe('views/safe')

    const prefix = `@includeUnless(items.includes("a, b") && check([1, 2]), \`partials/foot`
    expect(getTemplatePathCompletionContext(prefix)).toEqual({ kind: 'include', path: 'partials/foot' })
  })

  test('handles multiple directives on one line sorted by offset and completion uses last directive', () => {
    const line = `@include('partials/a') @component("ui/Card") @webcomponent(\`wc/Badge\`)`
    const refs = findTemplatePathReferences(line)
    expect(refs.map(r => ({ kind: r.kind, path: r.path }))).toEqual([
      { kind: 'include', path: 'partials/a' },
      { kind: 'component', path: 'ui/Card' },
      { kind: 'component', path: 'wc/Badge' },
    ])
    expect(refs[0].start).toBeLessThan(refs[1].start)
    expect(refs[1].start).toBeLessThan(refs[2].start)

    expect(getTemplatePathCompletionContext(`@include('a') @component('ui/Mod`)).toEqual({
      kind: 'component',
      path: 'ui/Mod',
    })
  })

  test('returns undefined/empty when argument is missing, closed early, or quotes are unclosed', () => {
    expect(getTemplatePathCompletionContext('@includeWhen(cond)')).toBeUndefined()
    expect(getTemplatePathCompletionContext('@includeWhen(cond')).toBeUndefined()
    expect(getTemplatePathCompletionContext('@if("not-a-template')).toBeUndefined()
    expect(findTemplatePathReferences('@include("unterminated')).toEqual([])
    expect(findTemplatePathReferences('@includeWhen(onlyOneArg)')).toEqual([])
    expect(findTemplatePathReferences('@includeFirst([])')).toEqual([])
    expect(TEMPLATE_SEARCH_DIRECTORIES.length).toBeGreaterThan(0)
    expect(COMPONENT_SEARCH_DIRECTORIES.length).toBeGreaterThan(0)
  })
})

// =============================================================================
// 6. ts-css/utils/class-matcher
// =============================================================================

describe('ts-css/utils/class-matcher', () => {
  test('extractClassesFromDocument handles class, className, single/double quotes, duplicates, and multiline', () => {
    const text = [
      '<div class="flex  items-center flex">',
      '  <span className=\'text-sm\tfont-bold\'>hi</span>',
      '  <p class="">empty</p>',
      '</div>',
    ].join('\n')
    const doc = createMockDocument(text)

    const all = extractClassesFromDocument(doc)
    expect(all.map(m => m.className)).toEqual(['flex', 'items-center', 'flex', 'text-sm', 'font-bold'])

    // Verify exact offsets including second occurrence of duplicate `flex`
    for (const m of all) {
      expect(text.slice(m.start, m.end)).toBe(m.className)
    }
    expect(all[2].start).toBeGreaterThan(all[0].end)
  })

  test('extractClassesFromDocument filters by position and getClassAtPosition checks boundaries', () => {
    const text = '<div class="p-4 bg-blue-500"></div>\n<span className="mt-2 text-lg"></span>'
    const doc = createMockDocument(text)

    // Position inside second element's className on line 1
    const mtStart = text.split('\n')[1].indexOf('mt-2')
    const filtered = extractClassesFromDocument(doc, pos(1, mtStart + 1))
    expect(filtered.map(m => m.className)).toEqual(['mt-2', 'text-lg'])

    // Exact start and end boundaries of `mt-2`
    expect(getClassAtPosition(doc, pos(1, mtStart))).toBe('mt-2')
    expect(getClassAtPosition(doc, pos(1, mtStart + 4))).toBe('mt-2')
    // Space between `mt-2` and `text-lg` (between end+1 and next start-1 when double space)
    const spacedText = '<div class="a   b"></div>'
    const spacedDoc = createMockDocument(spacedText)
    expect(getClassAtPosition(spacedDoc, pos(0, spacedText.indexOf('a') + 2))).toBeNull()

    // Outside any class attribute
    expect(getClassAtPosition(doc, pos(0, 1))).toBeNull()
  })

  test('extractClassesFromLine handles quotes, className, empty attributes, and plain lines', () => {
    expect(extractClassesFromLine('<div class="  flex   gap-4  ">')).toEqual(['flex', 'gap-4'])
    expect(extractClassesFromLine('<Button className=\'px-2 py-1\' />')).toEqual(['px-2', 'py-1'])
    expect(extractClassesFromLine('<div class=""></div>')).toEqual([])
    expect(extractClassesFromLine('<div class="   "></div>')).toEqual([])
    expect(extractClassesFromLine('<div id="hero"></div>')).toEqual([])
  })
})

// =============================================================================
// 7. ts-css/utils/color-extractor
// =============================================================================

describe('ts-css/utils/color-extractor', () => {
  test('extractColorFromCSS recognizes rgb, rgba, hex, hsl, hsla, oklch, keywords, and null', () => {
    expect(extractColorFromCSS('color: rgb(255, 0, 128)')).toBe('rgb(255, 0, 128)')
    expect(extractColorFromCSS('background: rgba(10, 20, 30, 0.5)')).toBe('rgba(10, 20, 30, 0.5)')
    expect(extractColorFromCSS('color: #fff')).toBe('#fff')
    expect(extractColorFromCSS('color: #3b82f6')).toBe('#3b82f6')
    expect(extractColorFromCSS('color: #3B82F6CC')).toBe('#3B82F6CC')
    expect(extractColorFromCSS('color: hsl(210, 100%, 50%)')).toBe('hsl(210, 100%, 50%)')
    expect(extractColorFromCSS('color: hsla(210, 100%, 50%, 0.25)')).toBe('hsla(210, 100%, 50%, 0.25)')
    expect(extractColorFromCSS('color: oklch(62.3% 0.214 259.815)')).toBe('oklch(62.3% 0.214 259.815)')
    expect(extractColorFromCSS('background-color: transparent')).toBe('transparent')
    expect(extractColorFromCSS('color: currentColor')).toBe('current')
    expect(extractColorFromCSS('border-color: red')).toBe('red')
    expect(extractColorFromCSS('padding: 1rem 2rem')).toBeNull()
    expect(extractColorFromCSS('')).toBeNull()
  })

  test('isColorClass matches all 15 color prefixes and rejects non-color utilities', () => {
    const colorClasses = [
      'bg-blue-500',
      'text-white',
      'border-gray-200',
      'outline-red-500',
      'ring-indigo-500',
      'decoration-pink-400',
      'divide-slate-300',
      'shadow-black',
      'from-purple-500',
      'via-pink-500',
      'to-orange-500',
      'accent-emerald-500',
      'caret-amber-500',
      'fill-current',
      'stroke-green-600',
    ]
    for (const cls of colorClasses) {
      expect(isColorClass(cls)).toBe(true)
    }

    for (const nonColor of ['p-4', 'flex', 'items-center', 'bg', 'text', 'margin-red']) {
      expect(isColorClass(nonColor)).toBe(false)
    }
  })

  test('extractAllColors extracts only declarations containing color values and skips malformed lines', () => {
    const css = 'padding: 1rem; color: #111827; background-color: rgba(0, 0, 0, 0.5); invalid-decl; border: 1px solid blue;'
    expect(extractAllColors(css)).toEqual([
      { property: 'color', value: '#111827' },
      { property: 'background-color', value: 'rgba(0, 0, 0, 0.5)' },
      { property: 'border', value: 'blue' },
    ])

    expect(extractAllColors('')).toEqual([])
    expect(extractAllColors('display: flex; gap: 0.5rem;')).toEqual([])
  })
})

// =============================================================================
// 8. ts-css/utils/css-parser
// =============================================================================

describe('ts-css/utils/css-parser', () => {
  test('prettifyCSS formats valid CSS including media queries and falls back gracefully on invalid CSS', async () => {
    expect(await prettifyCSS('@media (min-width:640px){.sm\\:flex{display:flex}}')).toBe(
      '@media (min-width: 640px) {\n  .sm\\:flex {\n    display: flex;\n  }\n}',
    )
    expect(await prettifyCSS('')).toBe('')
    expect(await prettifyCSS('.broken { color: ')).toBe('.broken { color: ')
  })

  test('extractRuleForClass escapes regex metacharacters in class names and handles missing/empty rules', () => {
    const css = '.p-4 { padding: 1rem; } .w-1/2 { width: 50%; } .p-[10px] { padding: 10px; } .empty {}'
    expect(extractRuleForClass(css, 'p-4')).toBe('padding: 1rem;')
    expect(extractRuleForClass(css, 'w-1/2')).toBe('width: 50%;')
    expect(extractRuleForClass(css, 'p-[10px]')).toBe('padding: 10px;')
    expect(extractRuleForClass(css, 'empty')).toBeNull()
    expect(extractRuleForClass(css, 'nonexistent')).toBeNull()
  })

  test('formatCSSDeclarations trims, drops empty entries, and indents each declaration', () => {
    expect(formatCSSDeclarations('  color: red; ;  background: blue ; ')).toBe('  color: red;\n  background: blue;')
    expect(formatCSSDeclarations('')).toBe('')
    expect(formatCSSDeclarations(';;;')).toBe('')
  })

  test('addRemToPxComment converts integer and decimal rem values and respects custom/disabled ratios', () => {
    expect(addRemToPxComment('padding: 1rem 0.5rem;')).toBe('padding: 1rem /* 16px */ 0.5rem /* 8px */;')
    expect(addRemToPxComment('font-size: 1.25rem;', 16)).toBe('font-size: 1.25rem /* 20px */;')
    expect(addRemToPxComment('margin: 2rem;', 10)).toBe('margin: 2rem /* 20px */;')
    expect(addRemToPxComment('padding: 1rem;', 0)).toBe('padding: 1rem;')
    expect(addRemToPxComment('padding: 1rem;', -16)).toBe('padding: 1rem;')
    expect(addRemToPxComment('width: 100px; height: 2em; opacity: 50%;')).toBe('width: 100px; height: 2em; opacity: 50%;')
  })
})
