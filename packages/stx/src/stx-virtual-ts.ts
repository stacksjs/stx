import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
/**
 * Turn a `.stx` file into TypeScript that a real compiler can check
 * (stacksjs/stx#1852, asks 4 and 5).
 *
 * `stx typecheck` and the VS Code tsserver plugin both need the same answer to
 * "what TypeScript is in this file, and where did it come from". They used to
 * answer it differently, and the editor's answer was wrong in three ways at
 * once: it concatenated every script block into one buffer, which made two
 * blocks that legitimately declare the same name collide; it dropped the HTML
 * while doing so, so **every diagnostic landed on the wrong line**; and it then
 * suppressed every "Cannot find name" mentioning a hardcoded list of runtime
 * globals, which also suppressed genuine typos.
 *
 * This module is the single extractor, so the editor and CI cannot disagree
 * about what a file contains or where a diagnostic belongs.
 *
 * ## Positions survive by construction
 *
 * The virtual source is built as an array of lines the same length as the
 * source, with each block's body written at the index it already occupies. A
 * diagnostic's line number therefore *is* the line number in the `.stx` file —
 * no offset table, and nothing to get wrong when a file has several blocks.
 *
 * Only synthetic lines appended past the end of the file need a map, and
 * {@link VirtualFile.lineMap} carries it.
 *
 * ## What is deliberately not attempted
 *
 * Template expressions are checked for syntax and for names that resolve, not
 * for deep types. Two things stand in the way, and pretending otherwise would
 * produce false positives in a CI gate:
 *
 *  - The runtime globals are typed `any` (see `runtime-globals.ts`), so a
 *    signal's value type is unknown to begin with.
 *  - Templates auto-unwrap signals — `:if="flag"` reads the value while
 *    `@click="flag.set(true)"` reads the signal object — so the same name has
 *    two types depending on the attribute it appears in.
 *
 * Server-block bindings do have real types, and those are checked: see
 * {@link buildTemplateScopeSource}, which inlines server bodies so
 * `{{ row.total_vists }}` fails against a typed row.
 *
 * @module stx-virtual-ts
 */

import { scriptAttributes, scriptContainsCode } from './script-attributes'
import { BROWSER_CORE_IMPORTS } from './browser-core-imports'
import path from 'node:path'
import { clientDeclaredIdentifiers } from './client-declarations'
import { topLevelDeclaredNames, unboundNames } from './client-parameter-bindings'
import { parseLoopBinding } from './loop-binding'
import { bracketDepths, stripCommentsAndLiterals } from './strip-literals'
import { STX_RUNTIME_GLOBALS } from './runtime-globals'
import { componentContractChecks } from './component-contract-checks'
import type { ClientMethodValidator } from './component-library'
import { inheritedContextBindings, inheritedContextChecks, inheritedContextContract } from './inherited-context'
import { nativeComponentContext, nativeComponentLoops } from './native-component-context'
import { namesFormat, persistedMemo } from './persisted-memo'
import { contentKey } from './render-memo'
import { collectSlotScopes } from './slot-scopes'

export type ScriptKind = 'server' | 'client' | 'plain'

export interface ScriptBlock {
  kind: ScriptKind
  /** Block body, without the surrounding tags. */
  code: string
  /** 1-based line in the source file where the body's first character sits. */
  startLine: number
  /**
   * 1-based column of the body's first character. Greater than 1 when the
   * code starts on the line the opening tag is on (`<script client>const a`),
   * which a buffer has to pad for or every diagnostic on that line lands
   * left of the code it is about.
   */
  startColumn?: number
  /** Offset of the body's first character in the source. */
  offset?: number
  /** The opening tag's attributes, trimmed. */
  attrs: string
}

/** A `{{ }}` interpolation or a directive attribute value. */
export interface TemplateExpression {
  /** A generated contract check anchors at its source value, not its TS wrapper. */
  anchor?: boolean
  /** The expression text, with any filter chain already removed. */
  code: string
  /** 1-based line of the expression's first character. */
  line: number
  /** 1-based column of the expression's first character. */
  column: number
  kind: 'interpolation' | 'directive' | 'condition'
  /** For directives, the attribute name (`:if`, `@click`, `x-text`). */
  attribute?: string
  /**
   * 0-based offset of the expression's first character, used to work out which
   * `@if` / `@unless` blocks enclose it. Not part of a diagnostic; `line` and
   * `column` carry that.
   */
  offset?: number
}

/** A synthetic line's origin, for diagnostics that land outside the source. */
export interface MappedLine {
  anchor?: boolean
  diagnosticOrigin?: ScriptKind | 'component'
  line: number
  column: number
  /** Present when the line came from a template expression. */
  expression?: TemplateExpression
  /**
   * Characters of wrapper before the expression starts on the synthetic line.
   *
   * Subtracting it turns a column in the virtual line into a column inside the
   * expression, so a squiggle lands on the offending identifier rather than at
   * the start of the attribute.
   */
  prefixLength?: number
  /**
   * Characters of `if (…) {` wrapper before the expression's own statement.
   *
   * A diagnostic inside this span is about the enclosing CONDITION, not about
   * the expression this line carries - and the condition is checked on a line
   * of its own, so reporting it here too would name innocent markup twice
   * (stacksjs/stx#2013).
   */
  guardPrefixLength?: number
}

export interface VirtualFile {
  text: string
  componentDependencies?: Map<string, string>
  /** Whether the `reference` option's directive was written (line 1 was free). */
  referenced?: boolean
  /**
   * Virtual 1-based line → where it came from.
   *
   * Only holds entries for lines the source does not already account for.
   * Anything absent is at its own line number, because the body was written at
   * the index it occupies in the file.
   */
  lineMap: Map<number, MappedLine>
  /** Lines after this are synthetic. */
  sourceLineCount: number
  /** Width-changing script interpolation edits, indexed by authored line. */
  scriptColumns?: Map<number, ScriptColumnEdit[]>
  /** Native component method this-parameter insertions, after interpolation projection. */
  componentColumns?: Map<number, ScriptColumnEdit[]>
  /** Width-changing relative-specifier edits, applied after the above. */
  importColumns?: Map<number, ScriptColumnEdit[]>
}

/**
 * A copy of `source` with comment CONTENTS blanked, positions preserved.
 *
 * A comment that mentions a script tag in prose was opening a real block, and
 * everything from there to the next `</script>` — the rest of the sentence, the
 * `-->`, and the actual script below it — was handed to TypeScript as code. One
 * real file produced 106 errors, every one pointing at an English sentence
 * (stacksjs/stx#1901).
 *
 * Documenting the framework in a comment above the thing being documented is
 * the most ordinary thing an author can do, and `<script client>` is exactly
 * what they would name. The checker has to read markup as markup before it can
 * claim to check the code inside it.
 *
 * Every blanked character becomes a space and every newline stays a newline, so
 * an offset into the result is an offset into the source and the bodies are
 * still sliced from the original text.
 */
function blankCommentContents(source: string): string {
  // HTML comments, and the stx template comment, which is equally prose.
  return blankTemplateComments(source.replace(/<!--[\s\S]*?-->/g, blankKeepingLines))
}

const blankKeepingLines = (match: string): string => match.replace(/[^\n]/g, ' ')

/**
 * `{{-- --}}` blanked, newlines kept. The engine strips these from the whole
 * template before anything else runs, script bodies included, so one inside a
 * `<script>` never ships; read as code it was a string of syntax errors that
 * held back type checking for every file in the run (#2226).
 */
function blankTemplateComments(source: string): string {
  return source.replace(/\{\{--[\s\S]*?--\}\}/g, blankKeepingLines)
}

/**
 * Pull the script blocks out of a `.stx` source, with the line each body starts on.
 *
 * `<script server>` and `<script client>` are recognised by attribute. A bare
 * `<script>` is reported as `plain` so a caller can tell which tag the author
 * actually wrote — NOT so it can be skipped. It is a client block; `client` is
 * an explicit alias for the default, not a separate kind (stacksjs/stx#1920).
 */
export function extractScriptBlocks(source: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = []
  // Scanned over a copy whose comment contents are blanked, so a script tag
  // NAMED in prose cannot open a block. Positions are preserved, so every
  // offset below still indexes the real source, and the bodies are sliced from
  // it rather than from the blanked copy (#1901).
  const scannable = blankCommentContents(source)
  for (const script of scanHtmlScriptElements(scannable)) {
    const attrs = script.attrs.trim()
    const attributes = scriptAttributes(attrs)
    const { bodyStart, bodyEnd } = script
    const body = blankTemplateComments(source.slice(bodyStart, bodyEnd))

    // `src` scripts have no inline body to check.
    if (attributes.has('src') || attributes.has('component') || attributes.has('stx:component'))
      continue
    // Skip non-TS/JS types (JSON-LD, importmap, text/template, …).
    if (!scriptContainsCode(attributes))
      continue

    const kind: ScriptKind = attributes.has('server')
      ? 'server'
      : attributes.has('client')
        ? 'client'
        : 'plain'

    // The body begins right after the opening tag, so count the newlines up to
    // that point; +1 converts to a 1-based line number.
    const startLine = lineAt(source, bodyStart)

    blocks.push({ kind, code: body, startLine, startColumn: columnAt(source, bodyStart), offset: bodyStart, attrs })
  }

  return blocks
}

/** 1-based line number of an offset. */
function lineAt(source: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 10)
      line++
  }
  return line
}

/** 1-based column of an offset. */
function columnAt(source: string, offset: number): number {
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1
  return offset - lineStart + 1
}

/**
 * Blank out everything an expression cannot appear in, preserving offsets.
 *
 * Scripts, styles, HTML comments and `@verbatim` blocks are replaced with
 * spaces so that scanning for `{{ }}` never has to reason about nesting, while
 * every surviving character keeps its original line and column.
 */
export function maskNonTemplateRegions(source: string): string {
  const regions: RegExp[] = [
    /<script(?:\s[^>]*)?>[\s\S]*?<\/script>/gi,
    /<style(?:\s[^>]*)?>[\s\S]*?<\/style>/gi,
    /<!--[\s\S]*?-->/g,
    // `{{-- … --}}` is a template comment, not an expression. Masked before the
    // interpolation scan so the scan never has to tell them apart.
    /\{\{--[\s\S]*?--\}\}/g,
    /@verbatim\b[\s\S]*?@endverbatim\b/g,
  ]

  const ranges: { start: number, end: number }[] = []
  for (const region of regions) {
    let match: RegExpExecArray | null
    while ((match = region.exec(source)) !== null)
      ranges.push({ start: match.index, end: match.index + match[0].length })
  }
  if (ranges.length === 0) return source

  // Different region types can overlap. Blank their union so each output
  // string position is written once, without materializing a per-character array.
  ranges.sort((a, b) => a.start - b.start)
  const parts: string[] = []
  let offset = 0
  let start = ranges[0].start
  let end = ranges[0].end
  for (let i = 1; i < ranges.length; i++) {
    const range = ranges[i]
    if (range.start > end) {
      parts.push(source.slice(offset, start), source.slice(start, end).replace(/[^\n]+/g, line => ' '.repeat(line.length)))
      offset = end
      start = range.start
    }
    end = Math.max(end, range.end)
  }
  parts.push(source.slice(offset, start), source.slice(start, end).replace(/[^\n]+/g, line => ' '.repeat(line.length)), source.slice(end))
  return parts.join('')
}

/**
 * Split a filter chain off an interpolation, returning the head expression.
 *
 * `{{ name | upper }}` is stx syntax, not TypeScript — the pipe is a filter
 * separator (`expressions.ts`). Only the part before the first top-level `|`
 * is TypeScript, and `||` is a real operator that must survive.
 */
export function stripFilterChain(expression: string): string {
  let depth = 0
  let quote = ''

  for (let i = 0; i < expression.length; i++) {
    const ch = expression[i]

    if (quote) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === quote)
        quote = ''
      continue
    }

    if (ch === '"' || ch === '\'' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth--
      continue
    }
    if (ch === '|' && depth === 0) {
      // `||` is logical OR, not a filter separator.
      if (expression[i + 1] === '|') {
        i++
        continue
      }
      if (expression[i - 1] === '|')
        continue
      return expression.slice(0, i)
    }
  }

  return expression
}

/**
 * Directive attributes whose value is not a plain expression.
 *
 * `:for="item in items"` and `@click="open.set(true)"` both need special
 * handling — the first declares names, the second is a statement.
 */
const FOR_ATTRS = new Set([':for', 'x-for', 'v-for'])

const DIRECTIVE_ATTR_RE = /(?:^|\s)((?::|x-|v-|@)[\w.:-]+)\s*=\s*(["'])([\s\S]*?)\2/g

/**
 * Placeholder for a server interpolation spliced into a client expression.
 *
 * `:show="photos()[{{ idx }}]"` is real stx — the server fills `{{ idx }}` in
 * before the client ever parses the attribute. Left in place it is a syntax
 * error, so it is replaced with a declared `any`; the interpolation itself is
 * still extracted and checked on its own.
 */
export const INTERPOLATION_PLACEHOLDER = '__stx_interpolated'

/** Name of the generated helper that reads an iterable's element type. */
export const ELEMENT_HELPER = '__StxElement'
/** The type a zero-argument call of a loop's iterable returns, or `any` when it is not callable. */
export const RETURN_HELPER = '__StxReturn'

/** Name of the generated helper that models a template's signal auto-unwrap. */
export const UNWRAP_HELPER = '__StxTemplateValue'

/**
 * How a signal reads inside a template.
 *
 * Templates auto-unwrap, so the same name has two types depending on where it
 * appears: `:if="flag"` reads the VALUE, `@click="flag.set(true)"` reads the
 * SIGNAL. A single declaration cannot be both, and picking one produces false
 * positives in whichever context loses.
 *
 * So a signal is typed as the intersection of the two. `flag` satisfies
 * `boolean` operations AND carries `.set`, which means neither form is reported.
 * The cost is a false NEGATIVE — `:if="flag.set"` type-checks though it is
 * meaningless — and that is the right way round for a CI gate: this check earns
 * its place by catching renamed fields (`{{ user.nmae }}`), and a gate people
 * mute because it invents errors catches nothing at all.
 *
 * Keyed on the `_isSignal` / `_isDerived` brands that `stx.d.ts` declares and
 * that `test/reactivity/dual-impl-parity.test.ts` pins, so a plain function or
 * a plain value is left exactly as it is.
 */
const UNWRAP_HELPER_DECL
  = `type ${UNWRAP_HELPER}<T> = T extends { readonly _isSignal: true } | { readonly _isDerived: true }`
    + ` ? (T extends () => infer V ? T & V : T)`
    + ` : T`

/**
 * Template statements per wrapper function (#2407).
 *
 * Every template statement carries its own `if (…)` guards, and TypeScript
 * narrows a reference by walking back through every earlier branch in the same
 * function, one level of recursion each. A native component with about 600
 * guarded expressions (`@if ($native)` around most of its markup) passed the
 * checker's 2000-level limit: TS2563 at the reference, and with it the checker
 * stops analysing control flow for the rest of the run, so correctly typed code
 * in OTHER files came back as implicit `any`. A fresh wrapper every
 * `TEMPLATE_CHUNK` statements starts each walk over. A template under the limit
 * is emitted exactly as before.
 */
export const TEMPLATE_CHUNK = 100

const INTERPOLATION_RE = /\{\{[\s\S]*?\}\}|\{!![\s\S]*?!!\}/

export function substituteInterpolations(value: string): string {
  // When a server interpolation sits inside a quoted string literal
  // (e.g. `quality() === '{{ item.id }}'`), replacing only the `{{ ... }}`
  // leaves a narrow literal `'__stx_interpolated'` that triggers TS2367/TS2345
  // against union-typed signals and parameters. Replace the entire quoted
  // literal containing an interpolation with the `any`-typed placeholder.
  const withoutQuotedInterpolations = value
    .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, match => (
      INTERPOLATION_RE.test(match) ? INTERPOLATION_PLACEHOLDER : match
    ))

  return withoutQuotedInterpolations
    .replace(/\{\{[\s\S]*?\}\}/g, INTERPOLATION_PLACEHOLDER)
    .replace(/\{!![\s\S]*?!!\}/g, INTERPOLATION_PLACEHOLDER)
}

/**
 * Legacy text-only substitution; retained for callers that do not check types.
 * The checker uses projectScriptInterpolations and its edit map instead.
 *
 * A `<script client>` block may take a server value through an interpolation —
 * `const duration = {{ duration }}` — and 48 of the framework's own 95
 * components do exactly that. As TypeScript that is a syntax error, so
 * `stx typecheck` reported 369 of them across the component library: a parse
 * failure, which suppresses every real diagnostic in the same file. The gate
 * was not strict there, it was blind.
 *
 * Position-preserving because these are script blocks, not attribute values.
 * A diagnostic on the line after an interpolation has to keep pointing at the
 * code the author wrote, so the replacement is padded to the original width and
 * carries the original newline count. For a single-line interpolation — all but
 * a handful — every column after it is preserved exactly.
 *
 * `0` rather than a named placeholder because it fits in `{{a}}`, the shortest
 * interpolation anyone writes; a longer identifier could not be padded DOWN to
 * fit and would shift the line.
 */
export function substituteInterpolationsInPlace(code: string): string {
  return code.replace(/\{\{[\s\S]*?\}\}|\{!![\s\S]*?!!\}/g, (match) => {
    const newlines = match.split('\n').length - 1
    const width = match.length - newlines

    return `0${' '.repeat(Math.max(0, width - 1))}${'\n'.repeat(newlines)}`
  })
}

/** A width-changing edit on one script line; untouched columns keep their offset. */
export interface ScriptColumnEdit {
  sourceStart: number
  sourceEnd: number
  generatedStart: number
  generatedEnd: number
}

interface ScriptProjection {
  code: string
  columns: Map<number, ScriptColumnEdit[]>
  declarations: Array<{ text: string, origin?: MappedLine }>
}

/**
 * Infer interpolations inside the server's lexical scope, never by running it.
 * A long generated identifier may not fit in `{{a}}`; keep newlines in place
 * and record the changed columns instead of fabricating a short numeric value.
 */
/**
 * Find the delimiter that CLOSES an interpolation, counting nesting.
 *
 * A non-greedy `\{\{([\s\S]*?)\}\}` stops at the first `}}` in the text, which
 * inside a balanced expression is usually not the end of it:
 *
 *   {{ wrap({inner:{depth:data.inner.depth}}) }}
 *                                        ^^ matched here
 *
 * The expression was then sliced off mid-term and the checker reported
 * "',' expected" against source that is perfectly correct (stacksjs/stx#2154).
 *
 * `text` is the comment- and literal-blanked copy, so a brace inside a string
 * cannot be counted and a raw `!!}` quoted in an expression cannot close it.
 * Returns the offset of the closing delimiter, or -1 when it never closes.
 */
function findInterpolationEnd(text: string, start: number, close: string): number {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (char === '{') { depth++; continue }
    if (char !== '}' && char !== '!') continue
    if (text.startsWith(close, i) && depth === 0) return i
    // A brace that belongs to a nested object literal, not to the delimiter.
    if (char === '}' && depth > 0) depth--
  }
  return -1
}

export function projectScriptInterpolations(code: string, serverCode: string, key = '0'): ScriptProjection {
  let prefix = `__stxScript${key}`
  while ((code + serverCode).includes(prefix)) prefix += '_'
  const columns = new Map<number, ScriptColumnEdit[]>()
  const declarations: ScriptProjection['declarations'] = []
  const expressions: Array<{ code: string, line: number, column: number }> = []
  const searchable = stripCommentsAndLiterals(code)
  const starts = lineStarts(code)
  const chunks: string[] = []
  let cursor = 0
  // Scan the blanked copy so quoted braces cannot swallow a later real value
  // or close an interpolation early. Slice expressions from the original.
  for (let scan = 0; scan < searchable.length; scan++) {
    const escaped = searchable.startsWith('{{', scan)
    if (!escaped && !searchable.startsWith('{!!', scan)) continue
    const open = escaped ? 2 : 3
    const close = escaped ? '}}' : '!!}'
    const end = findInterpolationEnd(searchable, scan + open, close)
    if (end < 0) continue
    const offset = scan
    const match = code.slice(offset, end + close.length)
    const expression = match.slice(open, -close.length)
    scan = end + close.length - 1
    const index = expressions.length
    const position = offsetToPosition(starts, offset)
    const origin = offsetToPosition(starts, offset + (escaped ? 2 : 3))
    expressions.push({ code: stripFilterChain(expression), ...origin })
    const name = `${prefix}_${index}`
    const pieces = match.split('\n')
    const firstWidth = pieces[0].length
    pieces[0] = name + ' '.repeat(Math.max(0, firstWidth - name.length))
    for (let i = 1; i < pieces.length; i++) pieces[i] = pieces[i].replace(/[^\r]/g, ' ')
    const edits = columns.get(position.line) ?? []
    const previous = edits.at(-1)
    const generatedStart = position.column + (previous ? previous.generatedEnd - previous.sourceEnd : 0)
    edits.push({ sourceStart: position.column, sourceEnd: position.column + firstWidth, generatedStart, generatedEnd: generatedStart + pieces[0].length })
    columns.set(position.line, edits)
    chunks.push(code.slice(cursor, offset), pieces.join('\n'))
    cursor = offset + match.length
  }
  chunks.push(code.slice(cursor))
  const projected = chunks.join('')
  if (!expressions.length) return { code: projected, columns, declarations }

  const { imports, aliases, body } = typeScopeImports(serverCode, prefix)
  for (const text of imports) declarations.push({ text })
  declarations.push({ text: `namespace ${prefix}Scope {\n${aliases.join('\n')}\nexport async function read() {\n${blankScriptDirectives(body).replace(/^[ \t]*export[ \t]+(?=(?:const|let|var|function|async|class|interface|type)\b)/gm, '')}\nreturn {` })
  for (const [index, expression] of expressions.entries()) {
    declarations.push({ text: `value${index}: (` })
    declarations.push({ text: expression.code, origin: { line: expression.line, column: expression.column } })
    declarations.push({ text: '),' })
  }
  declarations.push({ text: '}\n}\n}' })
  for (let index = 0; index < expressions.length; index++) {
    declarations.push({ text: `declare var ${prefix}_${index}: Awaited<ReturnType<typeof ${prefix}Scope.read>>['value${index}']` })
  }
  return { code: projected, columns, declarations }
}

export function typeScopeImports(code: string, prefix: string): { imports: string[], aliases: string[], body: string } {
  const hoisted: string[] = []
  const { imports, body } = splitTopLevelImports(code)
  const aliases: string[] = []
  // Imports stay at module scope under private names. Namespace aliases retain
  // both the value and type sides, while client-owned names cannot shadow them.
  let moduleIndex = 0
  for (const statement of imports.split(/\n(?=import\b)/)) {
    if (!statement.trim()) continue
    const from = /^import\s+(type\s+)?([\s\S]+?)\s+from\s*(['"][^'"]+['"])/.exec(statement)
    if (!from) { hoisted.push(statement); continue }
    const isStatementType = Boolean(from[1])
    const module = `${prefix}Module${moduleIndex++}`
    hoisted.push(`import * as ${module} from ${from[3]}`)
    const clause = from[2]
    const named = /\{([\s\S]*?)\}/.exec(clause)
    for (const entry of named?.[1].split(',') ?? []) {
      const trimmed = entry.trim()
      const isEntryType = isStatementType || /^type\s+/.test(trimmed)
      const [imported, local = imported] = trimmed.replace(/^type\s+/, '').split(/\s+as\s+/)
      if (imported === 'default') aliases.push(isEntryType ? `type ${local} = import(${from[3]}).default` : `const ${local} = ${module}.default; type ${local} = import(${from[3]}).default`)
      else if (imported) aliases.push(isEntryType ? `type ${local} = ${module}.${imported}` : `import ${local} = ${module}.${imported}`)
    }
    const rest = clause.replace(/\{[\s\S]*?\}/, '')
    const namespace = /\*\s+as\s+(\w+)/.exec(rest)
    if (namespace) aliases.push(isStatementType ? `type ${namespace[1]} = typeof ${module}` : `import ${namespace[1]} = ${module}`)
    const defaultName = /^\s*([\w$]+)/.exec(rest)?.[1]
    // `default` is not legal in an import-equals entity name. Preserve its
    // separate value/type sides (the original server block checks their use).
    if (defaultName) aliases.push(isStatementType ? `type ${defaultName} = import(${from[3]}).default` : `const ${defaultName} = ${module}.default; type ${defaultName} = import(${from[3]}).default`)
  }
  return { imports: hoisted, aliases, body }
}

/** Map a generated script column back across all preceding edits on its line. */
export function resolveScriptColumn(edits: readonly ScriptColumnEdit[], column: number): number {
  let delta = 0
  for (const edit of edits) {
    if (column < edit.generatedStart) break
    if (column < edit.generatedEnd) return edit.sourceStart + Math.min(column - edit.generatedStart, edit.sourceEnd - edit.sourceStart)
    delta = edit.sourceEnd - edit.generatedEnd
  }
  return column + delta
}

/** The inverse used by editor hover/completions as well as diagnostics. */
export function projectScriptColumn(edits: readonly ScriptColumnEdit[], column: number): number {
  let delta = 0
  for (const edit of edits) {
    if (column < edit.sourceStart) break
    if (column < edit.sourceEnd) return edit.generatedStart + Math.min(column - edit.sourceStart, edit.generatedEnd - edit.generatedStart)
    delta = edit.generatedEnd - edit.sourceEnd
  }
  return column + delta
}

/**
 * Control-flow directives that can legitimately open a line inside a script.
 *
 * Deliberately not the whole directive registry — only the forms that generate
 * code around JavaScript, which are the ones that turn up in a script body.
 * Naming them beats matching any line-leading `@identifier`, which would also
 * blank a decorator.
 */
const SCRIPT_BODY_DIRECTIVES = [
  'foreach',
  'endforeach',
  'forelse',
  'endforelse',
  'for',
  'endfor',
  'while',
  'endwhile',
  'empty',
  'if',
  'elseif',
  'else',
  'endif',
  'unless',
  'endunless',
  'isset',
  'endisset',
  'switch',
  'case',
  'default',
  'endswitch',
  'auth',
  'endauth',
  'guest',
  'endguest',
  'env',
  'endenv',
  'once',
  'endonce',
  'break',
  'continue',
]

const SCRIPT_BODY_DIRECTIVE_RE = new RegExp(
  String.raw`^[ \t]*@(?:${SCRIPT_BODY_DIRECTIVES.join('|')})\b[ \t]*(\([^\n)]*\))?[ \t]*$`,
  'gm',
)

/**
 * Blank stx directives that a script body writes to generate JavaScript.
 *
 * A template can loop inside a script — building a lookup table from server
 * data is the obvious use — and the directive is expanded away long before the
 * browser sees it:
 *
 *   const data = {
 *     &#64;foreach(features as f)
 *       '{{ f.id }}': { title: '{{ f.title }}' },
 *     &#64;endforeach
 *   }
 *
 * To TypeScript the directive line is a syntax error, and one of those mutes
 * semantic checking for the WHOLE program, not just the file. So checking bare
 * `<script>` blocks (#1920) made a valid page report 37 invented syntax errors
 * — and a checker that invents errors gets muted, which is the failure mode
 * this file exists to avoid.
 *
 * Blanked rather than removed so every line number after it still points at the
 * line the author wrote. Only a directive ALONE on its line is matched: that is
 * how they are written, and it cannot swallow code sharing the line.
 */
export function blankScriptDirectives(code: string): string {
  return code.replace(SCRIPT_BODY_DIRECTIVE_RE, match => match.replace(/[^\n]/g, ' '))
}

/** Attributes that carry markup or a plain string, never an expression. */
const NON_EXPRESSION_ATTRS = new Set([
  'x-cloak',
  'x-ref',
  'x-transition',
  'x-teleport',
  'v-slot',
  'x-hydrate',
  ':key',
  /*
   * The tooltip attributes carry literal text, not an expression: the runtime
   * reads them with `getAttribute` and assigns straight to `textContent`
   * (signals.ts, the tooltip block) — it never evaluates them.
   *
   * Their absence made two shipped tools contradict each other.
   * `stx codemod --fix` ADDS `x-tooltip="Schedule a post on this day"`, and
   * `stx typecheck` then parsed that sentence as TypeScript: one app went from
   * 0 errors to 34 by running one stx tool over it and then the other
   * (stacksjs/stx#1907).
   */
  'x-tooltip',
  'x-tooltip-position',
])

/**
 * Every checkable expression in the markup, with the position it occupies.
 *
 * Interpolations escaped as `@{{ … }}` are skipped: that syntax exists to emit
 * the braces literally.
 */
export function extractTemplateExpressions(source: string): TemplateExpression[] {
  const masked = maskNonTemplateRegions(source)
  const found: TemplateExpression[] = []
  // Expression positions share one index. Scanning the prefix for every
  // binding makes large application documents quadratic in source length.
  const starts = lineStarts(masked)

  // `{{ … }}` and the raw form `{!! … !!}`.
  const interpolation = /(@?)\{\{([\s\S]*?)\}\}|(@?)\{!!([\s\S]*?)!!\}/g
  let m: RegExpExecArray | null
  while ((m = interpolation.exec(masked)) !== null) {
    const escaped = m[1] || m[3]
    if (escaped)
      continue
    const raw = m[2] ?? m[4] ?? ''
    const openLength = m[2] !== undefined ? 2 : 3
    const code = stripFilterChain(raw)
    if (!code.trim())
      continue
    // Past the leading whitespace, so a column lands on the first real
    // character. `{{ row.total_vists }}` must point at `row`, not at the space.
    const offset = m.index + openLength + (code.length - code.trimStart().length)
    found.push({
      code: code.trim(),
      ...offsetToPosition(starts, offset),
      offset,
      kind: 'interpolation',
    })
  }

  /*
   * `@if` / `@elseif` / `@unless` conditions, as expressions in their own right
   * (stacksjs/stx#2013).
   *
   * `guardChainAt` already emits each condition verbatim into an `if (…)` that
   * wraps every expression inside the block, and the comment there claimed a
   * condition that does not compile "is reported where it is written - as its
   * own template expression". It never was: nothing extracted them, so a fault
   * in a condition had no line of its own to land on. It surfaced on whichever
   * expression happened to be inside the block - `state<string>` named in an
   * "Object is possibly null" diagnostic - and when the block held no
   * expression at all it was not reported, because there was no wrapper to
   * carry it.
   *
   * `@if (x() && x().prop)` reads as guarded and is not: nothing promises two
   * calls to `x()` return the same value. That is a true positive worth
   * keeping, and it found 9 real latent bugs in one app - which is exactly why
   * it has to point at the condition rather than at innocent markup.
   *
   * `offset` is the DIRECTIVE's start, not the condition's, so `guardChainAt`
   * stops before this block and the condition is not narrowed by itself. Outer
   * blocks still apply, so a nested `@if` sees the enclosing guard.
   */
  const condition = /@(if|elseif|else\s+if|unless)\b\s*\(/g
  while ((m = condition.exec(masked)) !== null) {
    const open = m.index + m[0].length - 1
    let depth = 0
    let index = open
    for (; index < masked.length; index++) {
      const char = masked[index]
      if (char === '(')
        depth++
      else if (char === ')') {
        depth--
        if (depth === 0)
          break
      }
    }
    if (depth !== 0)
      continue
    const raw = masked.slice(open + 1, index)
    const code = raw.trim()
    condition.lastIndex = index + 1
    if (!code)
      continue
    const start = open + 1 + (raw.length - raw.trimStart().length)
    found.push({
      code,
      ...offsetToPosition(starts, start),
      offset: m.index,
      kind: 'condition',
    })
  }

  DIRECTIVE_ATTR_RE.lastIndex = 0
  while ((m = DIRECTIVE_ATTR_RE.exec(masked)) !== null) {
    const name = m[1]
    const value = m[3] ?? ''
    // Strip event/directive modifiers: `@keydown.enter` is still `@keydown`,
    // and `x-transition:enter` is still `x-transition`.
    //
    // The colon half matters as much as the dot half. `NON_EXPRESSION_ATTRS`
    // lists the bare `x-transition`, but the attribute is only ever written
    // with a phase — `x-transition:enter`, `:leave-end` and four more — so the
    // exclusion never fired and every phase was parsed as TypeScript. Their
    // values are CSS class lists (`reactive.ts` reads them with a regex, and
    // `runtime-globals.ts` registers the directive), so `ease-out duration-300`
    // was reported as `TS1005 ')' expected`.
    //
    // Half of them were passing for a worse reason than failing: `opacity-0`
    // is a syntactically valid subtraction, so it type-checked as arithmetic on
    // two undeclared names. The selective-looking failure is the tell.
    //
    // The colon is only a separator when something precedes it — `:key` and
    // `:if` are sigils, and must not collapse to the empty string.
    const base = name.replace(/\..*$/, '').replace(/^([^:].*?):.*$/, '$1')
    if (NON_EXPRESSION_ATTRS.has(base) || NON_EXPRESSION_ATTRS.has(name))
      continue
    if (!value.trim())
      continue

    // Offset of the value: after the attribute name, the `=` and the quote.
    const offset = m.index + m[0].indexOf(m[2], m[0].indexOf(name) + name.length) + 1

    if (FOR_ATTRS.has(base)) {
      // Only the iterable half is an expression; the binding half declares names.
      const inMatch = value.match(/\s+(?:in|of)\s+/)
      if (!inMatch || inMatch.index === undefined)
        continue
      const iterable = value.slice(inMatch.index + inMatch[0].length)
      const iterableStart = inMatch.index + inMatch[0].length
        + (iterable.length - iterable.trimStart().length)
      found.push({
        code: substituteInterpolations(iterable.trim()),
        ...offsetToPosition(starts, offset + iterableStart),
        offset: offset + iterableStart,
        kind: 'directive',
        attribute: base,
      })
      continue
    }

    const lead = value.length - value.trimStart().length
    found.push({
      code: substituteInterpolations(value.trim()),
      ...offsetToPosition(starts, offset + lead),
      offset: offset + lead,
      kind: 'directive',
      attribute: base,
    })
  }

  found.sort((a, b) => a.line - b.line || a.column - b.column)
  return found
}

/**
 * Names a template introduces that no script block declares.
 *
 * Loop bindings are collected for the whole file rather than tracked per
 * subtree. That is deliberately over-permissive: using a loop variable outside
 * its loop goes unreported, which is a missing error, whereas scoping it
 * precisely without an HTML parser would invent errors that are not there.
 */
export interface TemplateBinding {
  name: string
  /**
   * The iterable it was drawn from, when that is a plain identifier, or one
   * called with no arguments (`rows()`, written with its parentheses): a
   * signal read, which is what a client `:for` loops over. Its rows were `any`
   * (stx typed only the bare-identifier form), so a misspelled field in a
   * client loop passed the check.
   *
   * `@foreach(rows as row)` can then type `row` as `rows`' element type, which
   * is what turns a renamed column into a compile error rather than a silent
   * `undefined`. Anything more complex than an identifier stays `any` — a call
   * or a member chain would need the whole expression to resolve, and being
   * wrong there invents errors.
   */
  iterable?: string
}

/**
 * The text inside the parentheses that open at `openIndex`, or null when they
 * never close. Parenthesis-aware, so a call or a nested group inside the group
 * does not end it early.
 *
 * Bounded, and the bound is not cosmetic. A directive head is a few dozen
 * characters; an unbalanced `(` anywhere in the markup - which is ordinary in
 * HTML text - would otherwise send this scanning to the end of the file, once
 * per directive, and a large view has hundreds. That is quadratic on exactly
 * the files that are already the slowest to check.
 */
const MAX_DIRECTIVE_HEAD = 2000

function balancedGroup(source: string, openIndex: number): string | null {
  let depth = 0
  const limit = Math.min(source.length, openIndex + MAX_DIRECTIVE_HEAD)

  for (let index = openIndex; index < limit; index++) {
    const char = source[index]
    if (char === '(')
      depth++
    else if (char === ')') {
      depth--
      if (depth === 0)
        return source.slice(openIndex + 1, index)
    }
  }

  return null
}

export function collectTemplateBindings(source: string): TemplateBinding[] {
  const bindings = new Map<string, TemplateBinding>()
  const add = (raw: string, iterable?: string): void => {
    const parts = raw.split(/[,[\]{}()\s]+/).filter(Boolean)
    for (const part of parts) {
      const name = part.replace(/^\.\.\./, '').trim()
      if (!/^\$?[A-Z_$][\w$]*$/i.test(name))
        continue
      // Only a lone `value` binding can take the element type; `key => value`
      // and `(item, index)` destructure into shapes this does not model.
      const typed = parts.length === 1 ? iterable : undefined
      const existing = bindings.get(name)
      if (!existing)
        bindings.set(name, { name, iterable: typed })
      else if (existing.iterable !== typed)
        existing.iterable = undefined // two loops, two types — stay honest
    }
  }

  const IDENTIFIER = /^\$?[A-Z_$][\w$]*$/i
  // A name, or a name called with nothing: `rows`, or the signal read `rows()`
  // that every client loop is written over. Both have a type that can be named
  // without resolving an expression.
  const CALLED = /^(\$?[A-Z_$][\w$]*)\s*\(\s*\)$/i
  const iterableOf = (raw: string): string | undefined => {
    const trimmed = raw.trim()
    if (IDENTIFIER.test(trimmed))
      return trimmed
    const called = CALLED.exec(trimmed)
    return called ? `${called[1]}()` : undefined
  }

  /*
   * @foreach(items as item) / @foreach(items as key => value)
   *
   * The head is read to its BALANCED closing paren, not to the first one. A
   * non-greedy `\)` stops inside the iterable the moment it contains a call -
   * `@foreach(filterItems(listItems, query) as item)` captured
   * `filterItems(listItems, query`, found no ` as `, and skipped the directive
   * entirely. The loop variable was then declared nowhere and every use of it
   * in the body came back "Cannot find name 'item'".
   */
  for (const m of source.matchAll(/@for(?:each|else)\s*\(/g)) {
    const head = balancedGroup(source, m.index + m[0].length - 1)
    if (head === null)
      continue
    // The runtime's own parser, so both spellings bind here exactly as they do
    // at render. `@foreach(item in items)` - 48 uses in stx's components alone -
    // was read only in its `as` form, and every `{{ item.x }}` in the body came
    // back "Cannot find name 'item'" on markup that renders.
    const binding = parseLoopBinding(head)
    if (!binding)
      continue
    add(binding.itemVar.replace(/=>/g, ' '), iterableOf(binding.arrayExpr))
  }

  // @for (item of items) / @for (const [k, v] of entries) - with or without
  // the keyword, since the runtime declares a bare head itself. Typed from the
  // iterable for `of`; `in` yields keys, which are strings, not elements.
  for (const m of source.matchAll(/@for\s*\(\s*(?:(?:let|const|var)\s+)?([\w$]+|\[[^\]]*\]|\{[^}]*\})\s+(of|in)\s+([^)]*)/g))
    add(m[1], m[2] === 'of' ? iterableOf(m[3]) : undefined)

  // @for (let i = 0; …)
  for (const m of source.matchAll(/@for\s*\(\s*(?:let|const|var)\s+([\w$]+)\s*[=;]/g))
    add(m[1])

  // :for="(item, index) in items" / x-for="item of list"
  const masked = maskNonTemplateRegions(source)
  DIRECTIVE_ATTR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = DIRECTIVE_ATTR_RE.exec(masked)) !== null) {
    const base = m[1].replace(/\..*$/, '')
    if (!FOR_ATTRS.has(base))
      continue
    const inMatch = m[3].match(/\s+(?:in|of)\s+/)
    if (!inMatch || inMatch.index === undefined)
      continue
    add(m[3].slice(0, inMatch.index), iterableOf(m[3].slice(inMatch.index + inMatch[0].length)))
  }

  // @php / @js / @ts blocks declare into the template scope.
  for (const block of source.matchAll(/@(?:php|js|ts)\b([\s\S]*?)@end(?:php|js|ts)\b/g)) {
    for (const decl of block[1].matchAll(/\b(?:const|let|var|function|class)\s+([\w$]+)/g))
      add(decl[1])
  }

  return [...bindings.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Top-level names a script block declares.
 *
 * Used to give template expressions a scope without inlining a block that
 * would collide with another one.
 */
export function collectBlockDeclarations(code: string): string[] { return topLevelDeclaredNames(code) }

/** `import` statements, so they can be lifted out of a block-scoped body. */
const IMPORT_LINE_RE = /^\s*import\s[\s\S]*?(?:$|;)/

/** Ambient declarations for the globals the stx runtime injects. */
export function runtimeGlobalDeclarations(): string {
  return [
    'declare var window: any',
    ...STX_RUNTIME_GLOBALS.map(name => `declare var ${name}: any`),
  ].join('\n')
}

/**
 * Context the server injects into a `<script server>` block.
 *
 * Mirrors what `serve.ts` puts in scope. Declaring these is what lets the
 * checker report a genuine typo instead of suppressing every unresolved name.
 */
export const STX_SERVER_CONTEXT = [
  'params',
  'query',
  'cookies',
  'host',
  'ip',
  'setResponseStatus',
  'setResponseHeader',
  'notFound',
  'request',
  'url',
  'definePageMeta',
  // Declaring exactly what crosses into a client block (#1868). Absent from
  // this list it was "Cannot find name", so the checker rejected the one API
  // the typed bridge is built on.
  'defineClientPayload',
  'defineStore',
  /*
   * The render props.
   *
   * `variable-extractor.ts` reserves `props` and `$props` as context bindings,
   * so a server block reads them the same way it reads `params` - but they were
   * not declared here, only in `STX_TEMPLATE_GLOBALS`, which covers template
   * expressions and not script blocks. Every email template in the wild opens
   * `const name = props.customerName`, and the checker called that a typo.
   */
  'props',
  '$props',
] as const

/**
 * Server bindings with a type worth stating, rather than the `any` fallback.
 *
 * Both are in scope in every `<script server>` block and were "Cannot find
 * name" - 145 times across stx's own components, which open with
 * `$bool($props.open, false)` and key their ids off `$uid`.
 *
 * - `$bool` is the boolean-prop reader `variable-extractor.ts` binds beside
 *   `$props`; this is its exact signature.
 * - `$uid` is the per-instance id `utils.ts` puts in a component's context.
 *   A page has no component instance, so it is optional there.
 * - `$native` is true when a component renders for a native host (Craft),
 *   false in a browser.
 * - `$bound` lists the props the caller binds to client state, which the
 *   server has no value for (`:data="rows()"` puts `data` in it).
 */
const TYPED_SERVER_CONTEXT: Record<string, string> = {
  $bool: 'declare function $bool(value: unknown, fallback?: boolean): boolean',
  $num: 'declare function $num(value: unknown, fallback?: number): number',
  $uid: 'declare var $uid: string',
  $native: 'declare var $native: boolean',
  $bound: 'declare var $bound: readonly string[]',
}

export function serverContextDeclarations(typed: ReadonlySet<string> = new Set()): string {
  return [
    ...STX_SERVER_CONTEXT.filter(name => !typed.has(name)).map(name => `declare var ${name}: any`),
    ...Object.entries(TYPED_SERVER_CONTEXT).filter(([name]) => !typed.has(name)).map(([, declaration]) => declaration),
  ].join('\n')
}

/**
 * Names a global declaration file declares as values: `declare function`,
 * `declare const` / `let` / `var`, at the start of a line.
 *
 * Used to keep the `any` fallbacks below from colliding with a TYPED global of
 * the same name in `stx.d.ts` — `definePageMeta` and `defineStore` are both
 * server context and typed runtime globals, and `declare var x: any` beside
 * `declare function x()` is a conflict that leaves the name typed by neither.
 */
export function declaredGlobalNames(declarations: string): Set<string> {
  return new Set([...declarations.matchAll(/^declare (?:function|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)].map(match => match[1]))
}

/**
 * The names a `defineClientPayload({ … })` call publishes, or `null` when the
 * page does not declare one.
 *
 * Only the keys matter. The runtime captures values, and `extractBridgeData`
 * publishes the declared set in full and nothing else, so the key set IS the
 * contract between the two blocks (#1868).
 *
 * `null` and `[]` mean different things: `null` is a page that never declared,
 * and still gets the old name-scraping bridge; `[]` is a page that declared an
 * empty payload and therefore publishes nothing.
 */
export function extractClientPayloadNames(serverCode: string): string[] | null {
  // Only the opening is matched here: the body runs to the brace that closes
  // it, found by counting. A lazy match to the first `})` stopped inside
  // `{ url: pageUrl({ page: 1 }), later }` and lost every name after the call
  // (#2207).
  const call = /\bdefineClientPayload\s*\(\s*\{/g
  let match: RegExpExecArray | null
  let found = false
  const names = new Set<string>()
  // JS rules, not template rules: this is a server script's CODE, so comments
  // and string literals are what has to be blanked — a `defineClientPayload`
  // named inside a comment is not a declaration. The same function the runtime
  // bridge uses, so both agree on what counts.
  const searchable = stripCommentsAndLiterals(serverCode)

  // eslint-disable-next-line no-cond-assign
  while ((match = call.exec(searchable)) !== null) {
    found = true
    const start = match.index + match[0].length
    const end = closingBrace(searchable, start)
    call.lastIndex = end
    for (const entry of splitPayloadEntries(searchable.slice(start, end))) {
      // `{ liveNow }` and `{ liveNow: computeIt() }` both publish `liveNow`.
      const name = entry.split(':')[0].trim()
      if (/^[A-Za-z_$][\w$]*$/.test(name))
        names.add(name)
    }
  }

  return found ? [...names] : null
}

/**
 * Where the object literal whose body starts at `from` ends: the index of its
 * closing brace, or the end of the code when it never closes. `code` has had
 * its comments and string literals blanked, so every bracket in it is code.
 */
function closingBrace(code: string, from: number): number {
  let depth = 0
  for (let i = from; i < code.length; i++) {
    const char = code[i]
    if (char === '(' || char === '[' || char === '{')
      depth++
    else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0)
        return i
      depth--
    }
  }
  return code.length
}

/**
 * Split an object literal's body on the commas that separate its entries.
 *
 * A plain `split(',')` breaks on the comma inside `{ a: f(x, y) }`, which would
 * silently publish a name of `y)` and drop nothing — the kind of failure that
 * shows up as a missing binding at runtime rather than an error here.
 */
function splitPayloadEntries(body: string): string[] {
  const entries: string[] = []
  let depth = 0
  let current = ''

  for (const char of body) {
    if (char === ',' && depth === 0) {
      entries.push(current)
      current = ''
      continue
    }
    if (char === '(' || char === '[' || char === '{')
      depth++
    else if (char === ')' || char === ']' || char === '}')
      depth--
    current += char
  }

  entries.push(current)

  return entries.filter(entry => entry.trim().length > 0)
}

/** Top-level `import` statements, and everything else, separated. */
export function splitTopLevelImports(code: string): { imports: string, body: string } {
  const importLine = /^[ \t]*import\b[\s\S]*?(?:from\s*['"][^'"]*['"]|['"][^'"]*['"])[ \t]*;?[ \t]*$/gm
  const imports: string[] = []

  const body = code.replace(importLine, (statement) => {
    imports.push(statement.trim())
    // Replaced by blank lines of the same count, so every remaining line keeps
    // its number — a diagnostic that points at the wrong line is worse than no
    // diagnostic.
    return statement.split('\n').map(() => '').join('\n')
  })

  return { imports: imports.join('\n'), body }
}

interface ImportedBinding {
  /** The name the module exports: `default`, `*` for a namespace, or the export's own name. */
  imported: string
  /** The name the importing block binds it to. */
  local: string
  typeOnly: boolean
}

interface ParsedImport {
  module: string
  typeOnly: boolean
  bindings: ImportedBinding[]
}

const IMPORT_WITH_BINDINGS = /^import\s+(type\s+)?([\s\S]*?)\s+from\s*(['"])([^'"]*)\3\s*;?$/

/** The bindings one `import` statement makes, or null for a statement without any. */
export function parseImportStatement(statement: string): ParsedImport | null {
  const match = statement.trim().match(IMPORT_WITH_BINDINGS)
  if (!match)
    return null

  const typeOnly = Boolean(match[1])
  const bindings: ImportedBinding[] = []
  let clause = match[2].trim()

  const leading = clause.match(/^([A-Za-z_$][\w$]*)\s*(?:,|$)/)
  if (leading && !clause.startsWith('{')) {
    bindings.push({ imported: 'default', local: leading[1], typeOnly })
    clause = clause.slice(leading[0].length).trim()
  }

  const namespace = clause.match(/^\*\s*as\s+([A-Za-z_$][\w$]*)$/)
  if (namespace)
    bindings.push({ imported: '*', local: namespace[1], typeOnly })

  const named = clause.match(/^\{([\s\S]*)\}$/)
  if (named) {
    for (const raw of named[1].split(',')) {
      const specifier = raw.trim().match(/^(type\s+)?([A-Za-z_$][\w$]*|['"][^'"]*['"])(?:\s+as\s+([A-Za-z_$][\w$]*))?$/)
      if (!specifier)
        continue
      const imported = specifier[2].replace(/^['"]|['"]$/g, '')
      bindings.push({ imported, local: specifier[3] ?? imported, typeOnly: typeOnly || Boolean(specifier[1]) })
    }
  }

  return { module: match[4], typeOnly, bindings }
}

/** The statements `splitTopLevelImports` joined, each whole even when it spans lines. */
function importStatements(imports: string): string[] {
  return imports ? imports.split(/\n(?=[ \t]*import\b)/) : []
}

function importStatementText(parsed: ParsedImport): string {
  const defaultBinding = parsed.bindings.find(b => b.imported === 'default' && b.local !== 'default')
  const namespace = parsed.bindings.find(b => b.imported === '*')
  const named = parsed.bindings.filter(b => b !== defaultBinding && b !== namespace)
  const clauses: string[] = []
  if (defaultBinding)
    clauses.push(defaultBinding.local)
  if (namespace)
    clauses.push(`* as ${namespace.local}`)
  if (named.length > 0) {
    const specifiers = named.map((b) => {
      const modifier = b.typeOnly && !parsed.typeOnly ? 'type ' : ''
      return b.local === b.imported ? `${modifier}${b.imported}` : `${modifier}${b.imported} as ${b.local}`
    })
    clauses.push(`{ ${specifiers.join(', ')} }`)
  }
  return `import ${parsed.typeOnly ? 'type ' : ''}${clauses.join(', ')} from '${parsed.module}'`
}

/**
 * The server block's imports, less each binding the client block already makes.
 *
 * The payload projection lifts the server block's imports to the top of the
 * client block's buffer. A page that renders the same thing on both sides
 * imports the same helper in both blocks (a badge class, a date format), and
 * they are separate bundles at runtime, so both imports are needed. Lifted
 * beside the client's own, the server's copy was "Duplicate identifier" on
 * code that runs.
 *
 * A binding is left out only when the client's is the same binding: the same
 * export of the same module under the same name, and usable as a value
 * whenever the server's is. Then the projection reads the client's import and
 * infers exactly what it did from its own. A client name bound to anything
 * else still collides, and is still reported.
 */
export function liftedServerImports(serverImports: string, clientCode: string): string {
  if (!serverImports)
    return ''

  const clientBindings = new Map<string, ImportedBinding>()
  for (const statement of importStatements(splitTopLevelImports(clientCode).imports)) {
    const parsed = parseImportStatement(statement)
    for (const binding of parsed?.bindings ?? [])
      clientBindings.set(`${parsed!.module}\0${binding.imported}\0${binding.local}`, binding)
  }
  if (clientBindings.size === 0)
    return serverImports

  const kept: string[] = []
  for (const statement of importStatements(serverImports)) {
    const parsed = parseImportStatement(statement)
    if (!parsed) {
      kept.push(statement)
      continue
    }
    const remaining = parsed.bindings.filter((binding) => {
      const client = clientBindings.get(`${parsed.module}\0${binding.imported}\0${binding.local}`)
      return !client || (client.typeOnly && !binding.typeOnly)
    })
    if (remaining.length === parsed.bindings.length)
      kept.push(statement)
    else if (remaining.length > 0)
      kept.push(importStatementText({ ...parsed, bindings: remaining }))
  }
  return kept.join('\n')
}

/**
 * Declarations that give a client block the server values it is actually given.
 *
 * A `<script client>` block is checked in its own buffer, so a name reaching it
 * through the server-to-client bridge was simply "Cannot find name" — which
 * means `stx typecheck` reported an error for every page that used the bridge
 * at all. A checker that invents errors gets muted, and a muted gate catches
 * nothing.
 *
 * The types are inferred rather than guessed. The server block is re-emitted
 * inside a wrapper function that returns exactly the declared payload, and each
 * published name is then declared as a lookup into that function's return type,
 * so `const liveNow = await countLive()` reaches the client block as whatever
 * `countLive` returns — not `any`, and not a hand-written annotation that can
 * drift from the code above it (#1868 ask 2).
 *
 * Everything is emitted with `var`, `function` and `type`, all of which hoist,
 * so this appends to the buffer and no line number moves.
 *
 * A page that declares nothing still gets its server bindings, as `any`. That
 * is exactly what the scraping bridge does — publish any server name the client
 * source mentions — and declaring `any` is the honest description of a value
 * whose delivery depends on textual reference. Omitting them instead would make
 * `stx typecheck` report "Cannot find name" on every page that uses the bridge
 * at all, and a checker that invents errors gets muted.
 *
 * So the incentive runs the right way: declare a payload and the names are
 * checked against the server block, or do not and they are `any`.
 */
/**
 * Top-level `interface X {…}` / `type X = …` statements, with their source text.
 *
 * The payload projection wraps the whole server body in a scope function so the
 * checker can infer each published value's type from real code. That works for
 * VALUES and traps TYPES: an `interface AutofixState` declared in
 * `<script server>` lives inside that function, so a `<script client>` block in
 * the same file naming it got `Cannot find name 'AutofixState'` — an error about
 * code that is correct and runs (stacksjs/stx#1924).
 *
 * Scanned at depth zero so an interface declared inside a helper is not lifted
 * out of the scope it belongs to. The brace matcher walks the real source rather
 * than a blanked copy, because the declaration's BODY is what has to be carried
 * across, not just its name.
 */
export function extractTypeDeclarations(code: string): Array<{ name: string, text: string }> {
  const searchable = stripCommentsAndLiterals(code)

  // Nesting depth at every offset, so a declaration inside a function body can
  // be told from one at the top level. Computed once rather than per match.
  const depthAt = new Array<number>(searchable.length)
  let depth = 0
  for (let i = 0; i < searchable.length; i++) {
    const c = searchable[i]
    if (c === '}' || c === ')' || c === ']')
      depth = Math.max(0, depth - 1)
    depthAt[i] = depth
    if (c === '{' || c === '(' || c === '[')
      depth++
  }

  const found: Array<{ name: string, text: string }> = []
  // `export` is allowed and carries no meaning here; the keyword is dropped.
  const start = /^[ \t]*(?:export[ \t]+)?(interface|type)[ \t]+([A-Za-z_$][\w$]*)/gm
  let match: RegExpExecArray | null

  // eslint-disable-next-line no-cond-assign
  while ((match = start.exec(searchable)) !== null) {
    // Inside a function or an object literal: lifting it out would change what
    // the name refers to.
    if (depthAt[match.index] !== 0)
      continue

    const kind = match[1]
    const name = match[2]
    let end: number

    if (kind === 'interface') {
      // Body runs to the brace that closes the one opening it.
      const open = searchable.indexOf('{', match.index)
      if (open === -1)
        continue
      let depth = 0
      end = -1
      for (let i = open; i < searchable.length; i++) {
        if (searchable[i] === '{')
          depth++
        else if (searchable[i] === '}' && --depth === 0) {
          end = i + 1
          break
        }
      }
      if (end === -1)
        continue
    }
    else {
      // A type alias ends at the first top-level `;` or newline that is not
      // inside a brace, bracket or paren — a union may span many lines.
      let depth = 0
      end = searchable.length
      for (let i = searchable.indexOf('=', match.index) + 1; i < searchable.length; i++) {
        const c = searchable[i]
        if (c === '{' || c === '[' || c === '(' || c === '<')
          depth++
        else if (c === '}' || c === ']' || c === ')' || c === '>')
          depth--
        else if (depth <= 0 && (c === ';' || (c === '\n' && !/[=|&,<([{]\s*$/.test(searchable.slice(Math.max(0, i - 40), i))))) {
          end = c === ';' ? i + 1 : i
          break
        }
      }
    }

    found.push({ name, text: code.slice(match.index, end).replace(/^[ \t]*export[ \t]+/, '') })
    start.lastIndex = end
  }

  return found
}

/**
 * Top-level statements that bind a component's props: `const { a } =
 * defineProps<Props>()`, with or without `withDefaults(...)` around the call.
 *
 * A prop is a server value as far as a script interpolation is concerned. The
 * renderer resolves `{{ issueId }}` in a `<script client>` block against the
 * component's props and writes the JSON literal in, wherever the props were
 * declared -- and they are usually declared in a bare `<script>`, which is not
 * a server block. Interpolations were inferred in the server block's scope
 * only, so that documented pattern failed the gate with "Cannot find name" on
 * code that renders correctly, and projects answered with a type-only
 * `declare const` beside the mustache (stacksjs/stx#2180).
 *
 * Only the binding statement is carried across, not the block: a bare script
 * is client code, and its signals and helpers are NOT available to an
 * interpolation, so lifting the whole body would turn real "Cannot find name"
 * errors into silence.
 */
export function extractPropsDeclarations(code: string): string[] {
  const searchable = stripCommentsAndLiterals(code)
  const found: string[] = []
  const start = /^[ \t]*(?:export[ \t]+)?(?:const|let|var)[ \t]+/gm
  let match: RegExpExecArray | null
  let depth = 0
  let scanned = 0

  // eslint-disable-next-line no-cond-assign
  while ((match = start.exec(searchable)) !== null) {
    // Nesting depth at this declaration, carried forward from the last one.
    for (; scanned < match.index; scanned++) {
      const c = searchable[scanned]
      if (c === '{' || c === '(' || c === '[')
        depth++
      else if (c === '}' || c === ')' || c === ']')
        depth = Math.max(0, depth - 1)
    }
    if (depth !== 0)
      continue

    // The statement ends at the first `;` or newline outside every bracket, so
    // a destructuring pattern, an inline type literal and a multi-line
    // `withDefaults(defineProps<P>(), { ... })` are each taken whole.
    let nesting = 0
    let end = searchable.length
    for (let i = match.index + match[0].length; i < searchable.length; i++) {
      const c = searchable[i]
      if (c === '{' || c === '(' || c === '[')
        nesting++
      else if (c === '}' || c === ')' || c === ']')
        nesting--
      else if (nesting <= 0 && (c === ';' || c === '\n')) {
        end = c === ';' ? i + 1 : i
        break
      }
    }
    if (/\bdefineProps\s*(?:<|\()/.test(searchable.slice(match.index, end)))
      found.push(code.slice(match.index, end).replace(/^[ \t]*export[ \t]+/, '').trim())
  }

  return found
}

/**
 * The code a script interpolation is inferred against: the server blocks, plus
 * the props a non-server block declares (see extractPropsDeclarations) and the
 * types that declaration names.
 *
 * A server block that binds props itself already has them, and a type it
 * declares under the same name wins, so neither is declared twice in the
 * scope. Kept separate from the server code the payload and bridge checks
 * read: those are about what a server block PUBLISHES, and a prop is not
 * something it publishes.
 */
export function interpolationScopeCode(blocks: readonly ScriptBlock[]): string {
  const serverCode = blocks.filter(block => block.kind === 'server').map(block => block.code).join('\n')
  if (/\bdefineProps\s*(?:<|\()/.test(stripCommentsAndLiterals(serverCode)))
    return serverCode
  const serverTypes = declaredTypeNames(serverCode)
  const propsScope = blocks.filter(block => block.kind !== 'server').flatMap((block) => {
    const props = extractPropsDeclarations(block.code)
    if (!props.length)
      return []
    return [
      ...extractTypeDeclarations(block.code).filter(entry => !serverTypes.has(entry.name)).map(entry => entry.text),
      ...props,
    ]
  })
  return [serverCode, ...propsScope].filter(Boolean).join('\n')
}

/** Type names a block declares for itself, which must not be redeclared over it. */
function declaredTypeNames(code: string): Set<string> {
  return new Set(extractTypeDeclarations(code).map(entry => entry.name))
}

export function clientPayloadDeclarations(serverCode: string, clientCode = ''): string {
  const published = extractClientPayloadNames(serverCode)

  /*
   * Types the server block declares, carried across for the client block to name.
   *
   * A type is not data — it does not cross the bridge at runtime and needs no
   * payload entry — but the two blocks live in one file and authors write them
   * as one unit: the interface goes in the server block beside the value it
   * describes, and the client block annotates with it. That was
   * `Cannot find name`, an error about correct, working code (#1924).
   *
   * Skipped when the client block declares the same name itself, so a local
   * definition wins rather than colliding with the one lifted over it.
   */
  const ownTypes = declaredTypeNames(clientCode)
  const serverTypes = extractTypeDeclarations(serverCode)
    .filter(entry => !ownTypes.has(entry.name))
    .map(entry => entry.text)

  if (!published) {
    // A name the client block declares at its own top level never arrives:
    // the runtime bridge leaves a client-owned binding alone rather than emit
    // a duplicate `var` beside it. Declaring it here anyway turned every such
    // page - CodeBlock's `const code`, Accordion's `allowMultiple` - into
    // "Cannot redeclare block-scoped variable" on code that runs.
    //
    // An import binds its name as well. The bridge publishes only names that
    // are free in the client source (`unboundNames`), so a client block that
    // imports a helper sharing its name with a server value never receives
    // that value, and a `declare var` beside the import was "Import
    // declaration conflicts with local declaration" on a page that runs.
    const ownBindings = clientDeclaredIdentifiers(clientCode)
    const imported = new Set(collectImportedNames(clientCode))
    const scraped = collectBlockDeclarations(serverCode).filter(name => !ownBindings.has(name) && !imported.has(name))
    if (scraped.length === 0 && serverTypes.length === 0)
      return ''

    return [
      '',
      `// ${SCRAPED_COMMENT}`,
      ...serverTypes,
      ...scraped.map(name => `declare var ${name}: any`),
    ].join('\n')
  }

  if (published.length === 0) {
    return serverTypes.length > 0
      ? ['', `// ${PAYLOAD_COMMENT}`, ...serverTypes].join('\n')
      : ''
  }

  const { imports, body } = splitTopLevelImports(serverCode)

  // `export` is illegal inside a function body, and a server block routinely
  // exports. The keyword carries no meaning for the inferred type.
  const scopeBody = body.replace(/^[ \t]*export[ \t]+(?=(?:const|let|var|function|async|class)\b)/gm, '')

  const parts = [
    '',
    `// ${PAYLOAD_COMMENT}`,
  ]

  const lifted = liftedServerImports(imports, clientCode)
  if (lifted)
    parts.push(lifted)

  // Ahead of the scope function, which redeclares them in its own scope — the
  // inner one shadows and both are legal.
  parts.push(...serverTypes)

  parts.push(
    // `async`, so a server block using top-level await is still valid inside
    // it; `Awaited<…>` below unwraps the promise that costs.
    `async function ${PAYLOAD_SCOPE}() {`,
    scopeBody,
    `  return { ${published.join(', ')} }`,
    '}',
    `type ${PAYLOAD_TYPE} = Awaited<ReturnType<typeof ${PAYLOAD_SCOPE}>>`,
    // Each published name resolves to the wrapper's own binding, which shadows
    // the `declare var` below it — so this is a projection, not a cycle.
    ...published.map(name => `declare var ${name}: ${PAYLOAD_TYPE}[${JSON.stringify(name)}]`),
  )

  return parts.join('\n')
}


/**
 * Declarations at the TOP LEVEL of a block, ignoring anything nested.
 *
 * `collectBlockDeclarations` matches `^\s*const …` with leading whitespace
 * allowed, so it also returns bindings local to a function. For most callers
 * that is harmless. For the bridge warning it is not: a `const state` inside a
 * helper never crosses to the client, and naming it told the author to declare
 * a payload entry that would do nothing (stacksjs/stx#1908).
 *
 * Nested braces are blanked first, so only depth-zero declarations survive to
 * be matched by the shared patterns.
 *
 * A destructuring pattern is brackets too, and its names ARE top-level:
 * `const { say, email } = setup()` declares two. Blanking it with everything
 * else declared none, so a screen that builds its state in one function and
 * destructures the result had no names of its own, and an app-wide global
 * called `say` then claimed every prop bound to `say(...)` for the build. The
 * pattern is read before it is blanked.
 */
// Keyed by contentKey (length + wyhash) so script bodies are never retained,
// storing only the short sorted declaration name list (#1945).
const topLevelDeclCache = persistedMemo('declarations', 512, namesFormat)
const clientScriptBodyNamesCache = persistedMemo('client-script-names', 512, namesFormat)
const CLIENT_SCRIPT_TAG_PRECHECK_RE = /<script\b/i
const CLIENT_SCRIPT_BLOCK_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
const CLIENT_IMPORT_RE = /^\s*import\s+(?:type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s+as\s+([\w$]+))?\s*from\s/gm
const CLIENT_IDENT_RE = /^[A-Za-z_$][\w$]*$/

export function collectTopLevelDeclarations(code: string): string[] {
  const key = contentKey(code)
  const cached = topLevelDeclCache.get(key)
  if (cached !== undefined)
    return cached.slice()

  const source = stripCommentsAndLiterals(code)
  const destructured: string[] = []
  const chunks: string[] = []
  let depth = 0
  let lineStart = 0
  let keepStart = 0
  let blankRun = 0

  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '\n') {
      if (blankRun > 0) {
        chunks.push(' '.repeat(blankRun))
        blankRun = 0
        keepStart = i
      }
      lineStart = i + 1
      continue
    }
    if (c === '{' || c === '(' || c === '[') {
      if (blankRun > 0) {
        chunks.push(' '.repeat(blankRun))
        blankRun = 0
        keepStart = i
      }
      if (depth === 0 && c !== '(' && DESTRUCTURING_HEAD_RE.test(source.slice(lineStart, i))) {
        const end = matchingBracket(source, i)
        if (end !== -1)
          destructured.push(...bindingPatternNames(source.slice(i, end + 1)))
      }
      depth++
      continue
    }
    if (c === '}' || c === ')' || c === ']') {
      if (blankRun > 0) {
        chunks.push(' '.repeat(blankRun))
        blankRun = 0
        keepStart = i
      }
      depth = Math.max(0, depth - 1)
      continue
    }
    // Keep newlines so the shared patterns still see line starts.
    if (depth > 0) {
      if (blankRun === 0 && i > keepStart)
        chunks.push(source.slice(keepStart, i))
      blankRun++
    }
  }

  let blanked: string
  if (chunks.length === 0 && blankRun === 0) {
    blanked = source
  }
  else {
    if (blankRun > 0)
      chunks.push(' '.repeat(blankRun))
    else if (keepStart < source.length)
      chunks.push(source.slice(keepStart))
    blanked = chunks.join('')
  }

  const names = collectBlockDeclarations(blanked)
  const result = destructured.length === 0
    ? names
    : [...new Set([...names, ...destructured])].sort()
  topLevelDeclCache.set(key, result)
  return result.slice()
}

/** What stands between a line's start and a top-level destructuring pattern. */
const DESTRUCTURING_HEAD_RE = /^\s*(?:export\s+)?(?:const|let|var)\s*$/

/** Index of the bracket closing the one at `open`, or -1 when it never closes. */
function matchingBracket(source: string, open: number): number {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    const c = source[i]
    if (c === '{' || c === '(' || c === '[')
      depth++
    else if (c === '}' || c === ')' || c === ']')
      depth--
    if (depth === 0)
      return i
  }
  return -1
}

/** Split on the commas that belong to this bracket level, not a nested one. */
function splitAtTopLevelCommas(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '{' || c === '(' || c === '[')
      depth++
    else if (c === '}' || c === ')' || c === ']')
      depth--
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

/** First `:` or `=` at this bracket level: which one decides what an entry is. */
function firstTopLevelSeparator(text: string): { index: number, char: string } | null {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '{' || c === '(' || c === '[')
      depth++
    else if (c === '}' || c === ')' || c === ']')
      depth--
    else if (depth === 0 && (c === ':' || c === '='))
      return { index: i, char: c }
  }
  return null
}

/**
 * The names a destructuring pattern binds: `{ a, b: c, d = 1, ...rest }` binds
 * a, c, d and rest. A renamed key is not a binding, a default value is not
 * part of the pattern, and a nested pattern binds what it names in turn.
 */
function bindingPatternNames(pattern: string): string[] {
  const names: string[] = []
  const target = (text: string): void => {
    let entry = text.trim().replace(/^\.\.\./, '').trim()
    if (entry.startsWith('{') || entry.startsWith('[')) {
      const end = matchingBracket(entry, 0)
      if (end !== -1)
        names.push(...bindingPatternNames(entry.slice(0, end + 1)))
      return
    }
    const separator = firstTopLevelSeparator(entry)
    if (separator)
      entry = entry.slice(0, separator.index).trim()
    if (/^[A-Z_$][\w$]*$/i.test(entry))
      names.push(entry)
  }

  const inner = pattern.slice(1, -1)
  for (const part of splitAtTopLevelCommas(inner)) {
    if (!part.trim())
      continue
    if (pattern[0] === '[') {
      target(part)
      continue
    }
    // `key: target` binds the target; `key = fallback` and `key` bind the key.
    const separator = firstTopLevelSeparator(part)
    target(separator?.char === ':' ? part.slice(separator.index + 1) : part)
  }
  return names
}

/**
 * Server bindings a client block reaches for without a declared payload.
 *
 * The scraping bridge publishes a server binding when its name appears as a
 * free identifier in the client source, so these DO arrive at runtime — they
 * are just untyped, and their delivery depends on a textual coincidence rather
 * than on anything the page states. Reporting them is #1868 ask 4, and it is
 * only worth doing now that ask 2 gives them somewhere to go: warning people
 * off the implicit path before the typed replacement existed would have been
 * noise.
 *
 * A warning, not an error. These pages work; the fix is mechanical and the
 * reward is types rather than correctness, so a gate that fails CI over it
 * would be punishing an app for predating the feature.
 *
 * Empty once the page declares a payload, and empty when the client block does
 * not actually mention any server name.
 */
export function scrapedBridgeNames(serverCode: string, clientCode: string): string[] {
  if (extractClientPayloadNames(serverCode) !== null)
    return []

  const serverNames = collectTopLevelDeclarations(serverCode)
  const referenced = unboundNames(clientCode, new Set(serverNames))
  const ownBindings = clientDeclaredIdentifiers(clientCode)
  // The runtime destructures these from `window.stx` into every client block,
  // so the client already has them and the bridge never publishes one. Naming
  // `state` as a value that "reaches this block" was both wrong and actively
  // bad advice: `defineClientPayload({ state })` would shadow the runtime's
  // own (#1908).
  const provided = new Set<string>(STX_RUNTIME_GLOBALS)

  return serverNames.filter((name) => {
    if (provided.has(name))
      return false
    // A name the client block declares for itself is not carried in either.
    if (ownBindings.has(name))
      return false
    // The runtime uses the same lexical rule, including local shadowing.
    return referenced.has(name)
  })
}

/** Marker comment so a generated preamble is recognisable in a dumped buffer. */
export const PAYLOAD_COMMENT = 'stx: types for the declared client payload (#1868)'
/** The same, for a page still relying on the name-scraping bridge. */
export const SCRAPED_COMMENT = 'stx: untyped bridge names — declare a defineClientPayload to check these (#1868)'
const PAYLOAD_SCOPE = '__stxServerScope'
const PAYLOAD_TYPE = '__StxClientPayload'
const PAYLOAD_NAMESPACE = '__StxServerBlock'

/**
 * Names the template engine puts in scope for every page.
 *
 * Declared rather than suppressed. The editor plugin used to drop every
 * "Cannot find name" whose message mentioned one of a hardcoded list, which
 * also dropped genuine typos; giving the names a declaration means an
 * unrecognised one is still an error (#1852 ask 3).
 */
export const STX_TEMPLATE_GLOBALS = [
  '$env',
  '$user',
  '$slot',
  '$slots',
  '$attrs',
  '$props',
  '$page',
  '$route',
  '$loop',
  /*
   * `loop` as well as `$loop`. The loop directive binds BOTH names to the same
   * context - see `loop:` / `$loop:` in `loops.ts` - and only the sigil form
   * was declared, so `{{ loop.index }}` and `{{ loop.last }}` were reported as
   * "Cannot find name 'loop'. Did you mean '$loop'?" against markup that works.
   */
  'loop',
  '$errors',
  '$csrf',
  // A component's target: true when it renders for a native host.
  '$native',
  // The props its caller binds to client state.
  '$bound',
  'props',
  'slot',
] as const

/**
 * Names declared by both a server block and a client/plain block.
 *
 * The editor gets one buffer per file, so blocks cannot be given separate
 * modules the way the CLI does — they all land at top level and a name declared
 * on both sides reads as a redeclaration. That is a false signal, and this is
 * what lets the plugin suppress exactly those and nothing else.
 */
export function crossScopeCollisions(blocks: readonly ScriptBlock[]): string[] {
  const server = new Set<string>()
  const client = new Set<string>()
  for (const block of blocks) {
    const target = block.kind === 'server' ? server : client
    for (const name of collectBlockDeclarations(block.code))
      target.add(name)
  }
  return [...server].filter(name => client.has(name)).sort()
}

/** An event handler body that assigns straight to a template binding. */
const DIRECT_ASSIGNMENT_RE = /^\s*[A-Z_$][\w$]*\s*=[^=]/i

/**
 * Render one template expression as a checkable statement.
 *
 * Returns `null` for the shapes that cannot be modelled without inventing
 * errors — `@click="open = !open"` assigns to what TypeScript sees as a
 * `const`, and that form is documented stx syntax, not a mistake.
 */
/**
 * The `@if` / `@unless` conditions that enclose a given offset, outermost first
 * and already negated for `@else` / `@elseif` branches.
 *
 * Markup guards its own expressions, and the checker did not know it. A page
 * that writes
 *
 *   @if (comparison)
 *     {{ comparison.name }}
 *   @endif
 *
 * is safe, and `comparison` is `T | undefined` from the `.find()` above it, so
 * every read inside the branch came back as "possibly undefined" - 75 of them
 * in one application. Reported against markup that cannot fail is the fastest
 * way to make a checker ignored, and the advice it implies (add a `?.`) makes
 * the template worse.
 *
 * Conditions are emitted verbatim into `if (…)`, so a condition that does not
 * compile is reported where it is written - as its own template expression -
 * rather than twice.
 */
/**
 * Top-level `const` aliases whose initializer is a condition, by name.
 *
 * The template buffer re-binds every script name as a parameter of a wrapper
 * (see the shadowing below), and that cuts TypeScript's aliased-condition
 * narrowing: given
 *
 *   const notFound = !event || event.status === 'draft'
 *   @if (notFound) … @else {{ event.slug }} @endif
 *
 * the parameter `notFound` is a plain boolean with no link to the parameter
 * `event`, so every read in the `@else` branch was "possibly null" on markup
 * the guard protects. Expanding the alias in the guard restores the narrowing
 * TypeScript would have applied to the script itself.
 *
 * Only single-line, condition-shaped, await-free initializers qualify, and only
 * names declared once: anything else is left as written, which can only cost
 * narrowing, never invent it.
 */
export function collectConditionAliases(codes: readonly string[]): Map<string, string> {
  const found = new Map<string, string | null>()
  const CONDITION = /!|===|!==|==|!=|&&|\|\||<|>|\btypeof\b|\binstanceof\b|\bin\b/
  for (const code of codes) {
    const stripped = stripCommentsAndLiterals(code)
    const { depths, balanced } = bracketDepths(stripped)
    if (!balanced)
      continue
    const declaration = /^([ \t]*(?:export[ \t]+)?const[ \t]+)([A-Za-z_$][\w$]*)[ \t]*(?::[^=\n]+)?=[ \t]*([^\n]+)$/gm
    for (const match of stripped.matchAll(declaration)) {
      const index = match.index ?? 0
      if (depths[index + match[1].length] !== 0)
        continue
      const name = match[2]
      const start = index + match[0].length - match[3].length
      // The statement runs on while the next line joins it or this one is
      // left open: `const ready = user !== null` / `  && user.name` is one
      // condition, and reading only its first line lost half of it.
      let end = index + match[0].length
      while (end < stripped.length && (continuesOnNextLine(stripped, end)
        || endsOpen(code, stripped, start, end)
        || !bracketDepths(stripped.slice(start, end)).balanced)) {
        const next = stripped.slice(end).search(/\S/)
        if (next < 0)
          break
        const lineEnd = stripped.indexOf('\n', end + next)
        end = lineEnd < 0 ? stripped.length : lineEnd
      }
      const original = code.slice(start, end).replace(/\s*\n\s*/g, ' ').trim().replace(/;$/, '').trim()
      const shape = stripped.slice(start, end)
      // The operator has to be the initializer's own, outside any brackets:
      // `blogArticle(String(params?.slug || ''))` holds a `||`, but inside a
      // call, so it is a value. Taken for an alias, `@if (post)` became
      // `if (blogArticle(...))`, which narrows nothing, and every `post.date`
      // in the branch was "possibly null".
      const usable = CONDITION.test(topLevelText(shape))
        && !/\bawait\b|=>|\bfunction\b|[{}]/.test(shape)
        // A ternary is a value, not a condition: `const row = flag && kind
        // === 'ssl' ? user : null` expanded into `@if (row)` narrowed `flag`
        // and `kind` and never `row`, and every read of `row` under the
        // guard was "possibly null" (#2227).
        && !/\?(?![.?])/.test(shape)
        // Nor is a call with type arguments: in `state<Item | null>(null)`
        // the brackets are a type's, and the `<` and `|` inside them read as
        // operators. Taken for an alias, `:if="picked()"` was checked as a
        // call of a brand-new signal, and `@if (picked)` as one that always
        // holds.
        && !/^\s*[A-Za-z_$][\w$.]*<[^;]*?>\s*\(/.test(shape)
        && !endsOpen(code, stripped, start, end)
        && bracketDepths(shape).balanced
      found.set(name, found.has(name) || !usable ? null : original)
    }
  }
  return new Map([...found].filter((entry): entry is [string, string] => entry[1] !== null))
}

/**
 * The part of a stripped initializer outside any brackets, after unwrapping
 * parentheses around the whole of it, so `(a && b)` is still a condition.
 */
function topLevelText(shape: string): string {
  let text = shape.trim()
  while (text.startsWith('(') && text.endsWith(')')) {
    const { depths } = bracketDepths(text)
    // Only when the first parenthesis closes at the very end: `(a) && (b)` is
    // two groups, not one.
    if (depths.subarray(1, text.length - 1).includes(0))
      break
    text = text.slice(1, -1).trim()
  }
  const { depths } = bracketDepths(text)
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!
    out += depths[i] === 0 && !'()[]{}'.includes(char) ? char : ' '
  }
  return out
}

/**
 * Whether the code in `start..end` ends on an operator that leaves it open.
 * Read off both copies: the stripped one has blanked a trailing string, so
 * `=== 'draft'` reads there as a dangling `===`, and the original still has
 * a trailing comment, so `// ready?` reads there as a dangling `?`.
 */
function endsOpen(code: string, stripped: string, start: number, end: number): boolean {
  const kept = stripped.slice(start, end).trimEnd()
  return /[,+\-*/%&|?:=]$/.test(kept) && /^\s*(?:\/\/|\/\*|$)/.test(code.slice(start + kept.length, end))
}

/**
 * Whether the statement ending a line at `end` goes on past it: the next line
 * that has code opens with an operator, a member access, or a bracket that
 * JavaScript would join to the line before. Erring towards yes only costs an
 * alias, never invents one.
 */
function continuesOnNextLine(stripped: string, end: number): boolean {
  const rest = stripped.slice(end).replace(/^\s+/, '')
  return /^(?:[?:.,&|+\-*/%=<>^[(]|!=|(?:in|instanceof|as|satisfies)\b)/.test(rest)
}

/**
 * `condition` with every free reference to an alias replaced by its
 * parenthesised initializer, recursively to the depth TypeScript itself
 * follows aliases (5). Property names, string contents and object keys are
 * left alone.
 */
export function expandConditionAliases(condition: string, aliases: ReadonlyMap<string, string>, depth = 0, seen: ReadonlySet<string> = new Set()): string {
  if (aliases.size === 0 || depth >= 5)
    return condition
  const stripped = stripCommentsAndLiterals(condition)
  let out = ''
  let last = 0
  for (const match of stripped.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const index = match.index ?? 0
    const name = match[0]
    const initializer = aliases.get(name)
    if (!initializer || seen.has(name))
      continue
    const before = stripped.slice(0, index).trimEnd()
    const after = stripped.slice(index + name.length).trimStart()
    if (before.endsWith('.') || /^:(?!:)/.test(after) && /[{,]$/.test(before))
      continue
    if (index > 0 && /[\w$]/.test(stripped[index - 1]!))
      continue
    out += `${condition.slice(last, index)}(${expandConditionAliases(initializer, aliases, depth + 1, new Set([...seen, name]))})`
    last = index + name.length
  }
  return out + condition.slice(last)
}

/** An element an `:if` renders or not, with the condition that decides. */
export interface AttributeGuardScope {
  /** The element, from its opening `<` to the end of its closing tag. */
  start: number
  end: number
  condition: string
  /** Where the condition itself is written, which it does not guard. */
  conditionStart: number
  conditionEnd: number
}

const GUARD_VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const GUARD_ATTRIBUTE = /(?:^|\s)(?::if|x-if|v-if)\s*=\s*"([^"]*)"/

/**
 * The elements of `source` that carry `:if` (or `x-if`, `v-if`).
 *
 * An element with `:if="row.owner"` is rendered only while the condition
 * holds, so everything on it and inside it may rely on that: the markup
 * `<p :if="row.owner">{{ row.owner.name }}</p>` is correct. Only the `@if`
 * directive narrowed, so the attribute form reported "possibly null" on the
 * guarded read wherever the row had a type.
 */
export function collectAttributeGuards(source: string): AttributeGuardScope[] {
  if (!/(?::if|x-if|v-if)\s*=/.test(source))
    return []
  const scopes: AttributeGuardScope[] = []
  const open = new Map<string, Array<AttributeGuardScope | null>>()
  for (const tag of scanHtmlTags(source)) {
    const name = tag.name.toLowerCase()
    const stack = open.get(name)
    if (tag.closing) {
      const scope = stack?.pop()
      if (scope)
        scope.end = tag.end
      continue
    }
    const match = GUARD_ATTRIBUTE.exec(tag.attributes)
    let scope: AttributeGuardScope | null = null
    if (match && match[1].trim()) {
      const text = source.slice(tag.start, tag.end)
      const at = text.indexOf(match[0])
      if (at !== -1) {
        const conditionStart = tag.start + at + match[0].lastIndexOf(match[1])
        scope = { start: tag.start, end: tag.end, condition: match[1].trim(), conditionStart, conditionEnd: conditionStart + match[1].length }
        scopes.push(scope)
      }
    }
    if (tag.selfClosing || GUARD_VOID_TAGS.has(name))
      continue
    if (stack)
      stack.push(scope)
    else
      open.set(name, [scope])
  }
  return scopes
}

/** The `:if` conditions that hold at `offset`, outermost first. */
export function attributeGuardsAt(scopes: readonly AttributeGuardScope[], offset: number): string[] {
  const guards: string[] = []
  for (const scope of scopes) {
    if (offset < scope.start || offset >= scope.end)
      continue
    if (offset >= scope.conditionStart && offset <= scope.conditionEnd)
      continue
    guards.push(scope.condition)
  }
  return guards
}

export function guardChainAt(source: string, offset: number): string[] {
  const directive = /@(if|unless|elseif|else|endif|endunless)\b\s*(\()?/g
  /*
   * Per open block: the branches already ruled out, and the branch we are in.
   *
   * Kept apart because merging them is wrong for `@else` after `@elseif`.
   * Negating an accumulated `['!(a)', 'b']` gives `['a', '!(b)']` - which
   * asserts the FIRST branch matched, the opposite of what `@else` means. It
   * surfaced as "types '\"bare\"' and '\"centered\"' have no overlap" on a
   * three-branch layout.
   */
  const stack: Array<{ seen: string[], current: string | null }> = []
  let match: RegExpExecArray | null

  while ((match = directive.exec(source)) !== null) {
    if (match.index > offset)
      break

    const name = match[1]!

    /*
     * A condition is checked at its own directive's offset. For `@if` that
     * means "not narrowed by itself". An `@elseif` condition, though, is only
     * evaluated after the branch it follows has failed, so that branch is
     * ruled out before stopping - otherwise the condition is guarded by the
     * previous one, and a three-way switch reads as `a === 'x' && a === 'y'`.
     */
    if (match.index === offset) {
      if (name === 'elseif') {
        const open = stack[stack.length - 1]
        if (open?.current)
          open.seen.push(open.current)
        if (open)
          open.current = null
      }
      break
    }

    if (name === 'endif' || name === 'endunless') {
      stack.pop()
      continue
    }

    // Read the balanced parenthesised condition, when there is one.
    let condition = ''
    if (match[2] === '(') {
      let depth = 0
      let index = match.index + match[0].length - 1
      const start = index + 1
      for (; index < source.length; index++) {
        const char = source[index]
        if (char === '(')
          depth++
        else if (char === ')') {
          depth--
          if (depth === 0)
            break
        }
      }
      condition = source.slice(start, index).trim()
      directive.lastIndex = index + 1
    }

    if (name === 'if') {
      stack.push({ seen: [], current: condition })
    }
    else if (name === 'unless') {
      stack.push({ seen: [], current: `!(${condition})` })
    }
    else if (name === 'elseif' || name === 'else') {
      // The branch we were in is now ruled out, and an `@elseif` opens a new
      // one on top of that.
      const open = stack[stack.length - 1]
      if (!open)
        continue
      if (open.current)
        open.seen.push(open.current)
      open.current = name === 'elseif' ? condition : null
    }
  }

  return stack
    .flatMap(entry => [
      ...entry.seen.map(seen => `!(${seen})`),
      ...(entry.current ? [entry.current] : []),
    ])
    .filter(Boolean)
}

export function expressionStatement(
  expression: TemplateExpression,
): { text: string, prefixLength: number } | null {
  const code = expression.code.trim()
  if (!code)
    return null

  if (expression.attribute?.startsWith('@')) {
    // `@click="open = !open"` assigns to what TypeScript sees as a `const`.
    // That form is documented stx syntax, not a mistake, so it is not modelled
    // rather than reported (see the runtime's own isDirectAssignment guard).
    if (DIRECT_ASSIGNMENT_RE.test(code))
      return null
    const prefix = ';(($event: any): void => { '
    return { text: `${prefix}${code} });`, prefixLength: prefix.length }
  }

  const prefix = ';void (('
  return { text: `${prefix}${code}));`, prefixLength: prefix.length }
}

/**
 * The three places a module specifier can appear: `from '…'` (which covers both
 * `import … from` and `export … from`), a side-effect `import '…'`, and a
 * dynamic `import('…')` — the last of which is also the `import('./x').Foo`
 * type syntax.
 */
const RELATIVE_SPECIFIER_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"\n]*)\2/g

/**
 * Rewrite relative module specifiers to absolute paths against the real file.
 *
 * A block's virtual buffer is written into the state directory, and TypeScript
 * resolves a relative specifier against the file that CONTAINS it — so
 * `../target`, written in `pages/deep/rel.stx`, was looked for next to
 * `.stx/typecheck/` and reported as a missing module (stacksjs/stx#1928).
 *
 * A `paths` alias to the same file resolved fine, because those go through the
 * absolute `baseUrl` the checker emits. That asymmetry is the whole bug: a
 * relative import is the first thing anyone writes and what every editor's
 * auto-import produces, so an app hitting it either rewrites correct imports
 * into aliases to appease the checker, or mutes the checker.
 *
 * Rewriting each specifier is preferred over pointing the program at the source
 * directory — `rootDirs`, the built-in answer for a virtual layout, MERGES its
 * entries into one namespace, so `./util` from one checked page could silently
 * resolve to a different page's `util` when both directories are roots. Each
 * buffer knows exactly one origin, so resolving per file cannot cross-talk.
 *
 * Textual rather than parsed, and deliberately: `Bun.Transpiler.scanImports`
 * erases `import type`, which is the form a type-checker cares about most. The
 * cost is that the literal text `from './x'` inside a string or comment is
 * rewritten too — inert, since this buffer is never executed, and it cannot
 * change a line count, so every diagnostic still lands on the author's line.
 */
export function absolutizeRelativeSpecifiers(code: string, originDir: string): string {
  return rewriteRelativeSpecifiers(code, originDir).code
}

/**
 * The same rewrite, reporting the columns it moved.
 *
 * The comment above is right that this cannot change a line COUNT, so every
 * diagnostic lands on the author's line. It says nothing about columns, and
 * that was the gap: `'./numeric'` becoming an absolute path widens its line by
 * however deep the project sits on disk, so anything after the import on that
 * line is reported far to the right of where it was written -- column 170 for
 * something authored at column 42 (stacksjs/stx#2154).
 *
 * The edits are shaped exactly like the interpolation ones so both can be
 * undone by the same walker; see resolveVirtualColumn for the ordering.
 */
export function rewriteRelativeSpecifiers(code: string, originDir: string): { code: string, columns: Map<number, ScriptColumnEdit[]> } {
  const columns = new Map<number, ScriptColumnEdit[]>()
  if (!originDir)
    return { code, columns }

  const starts = lineStarts(code)
  const chunks: string[] = []
  let cursor = 0
  for (const found of code.matchAll(RELATIVE_SPECIFIER_RE)) {
    const offset = found.index!
    const [whole, prefix, quote, specifier] = found as unknown as [string, string, string, string]
    // Forward slashes even on Windows: a backslash inside the quoted specifier
    // would be read as a string escape.
    const absolute = path.resolve(originDir, specifier).replace(/\\/g, '/')
    const replacement = `${prefix}${quote}${absolute}${quote}`
    chunks.push(code.slice(cursor, offset), replacement)
    cursor = offset + whole.length
    // `from` and its specifier may sit on separate lines. The rewrite is still
    // correct; only its column edit would be, so that one goes unrecorded
    // rather than recorded wrongly.
    if (whole.includes('\n')) continue
    const position = offsetToPosition(starts, offset)
    const edits = columns.get(position.line) ?? []
    const previous = edits.at(-1)
    const generatedStart = position.column + (previous ? previous.generatedEnd - previous.sourceEnd : 0)
    edits.push({
      sourceStart: position.column,
      sourceEnd: position.column + whole.length,
      generatedStart,
      generatedEnd: generatedStart + replacement.length,
    })
    columns.set(position.line, edits)
  }
  chunks.push(code.slice(cursor))
  return { code: chunks.join(''), columns }
}

/**
 * Undo both column projections, newest edit first.
 *
 * A line is written, then interpolations are projected into it, then its
 * relative specifiers are absolutized. Walking back from a generated column
 * therefore undoes the specifier rewrite before the interpolation one; doing
 * it in the other order reads the second map in coordinates it never used.
 */
export function resolveVirtualColumn(virtual: Pick<VirtualFile, 'scriptColumns' | 'importColumns' | 'componentColumns'>, line: number, column: number): number {
  const projected = resolveScriptColumn(virtual.importColumns?.get(line) ?? [], column)
  return resolveScriptColumn(virtual.scriptColumns?.get(line) ?? [], resolveScriptColumn(virtual.componentColumns?.get(line) ?? [], projected))
}

/** The inverse, in pipeline order, for editor hover and completions. */
export function projectVirtualColumn(virtual: Pick<VirtualFile, 'scriptColumns' | 'importColumns' | 'componentColumns'>, line: number, column: number): number {
  const projected = projectScriptColumn(virtual.scriptColumns?.get(line) ?? [], column)
  return projectScriptColumn(virtual.importColumns?.get(line) ?? [], projectScriptColumn(virtual.componentColumns?.get(line) ?? [], projected))
}

/**
 * Spaces that put a block's first line at the column it occupies in the file.
 *
 * A body that starts on the opening tag's line (`<script client>const a = 1`)
 * was written from column 1, so every diagnostic on that line pointed left of
 * the code it was about by the width of the tag.
 */
export function firstLinePadding(block: ScriptBlock): string {
  return ' '.repeat(Math.max(0, (block.startColumn ?? 1) - 1))
}

/**
 * Local names a block's `import` declarations bind, type-only ones included:
 * `import a, { b as c, type D } from 'x'` and `import * as ns from 'x'`.
 */
export function collectImportedNames(code: string): string[] {
  const names = new Set<string>()
  const stripped = stripCommentsAndLiterals(code)
  // Literals are blanked to spaces, so the clause is matched up to `from` and
  // limited to what a clause can contain: names, `*`, braces and commas.
  for (const match of stripped.matchAll(/\bimport\s+(?:type\s+)?([\w$*{}\s,]+?)\s+from\b/g)) {
    const clause = match[1]
    const named = /\{([^}]*)\}/.exec(clause)
    for (const part of named?.[1].split(',') ?? []) {
      const local = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()?.trim()
      if (local && /^[A-Z_$][\w$]*$/i.test(local))
        names.add(local)
    }
    const outside = clause.replace(/\{[^}]*\}/, '')
    const namespace = /\*\s*as\s+([A-Z_$][\w$]*)/i.exec(outside)
    if (namespace)
      names.add(namespace[1])
    const defaultName = /^\s*([A-Z_$][\w$]*)/i.exec(outside)
    if (defaultName && defaultName[1] !== 'type')
      names.add(defaultName[1])
  }
  return [...names].sort()
}

export interface BuildVirtualOptions {
  declaredGlobals?: readonly string[]
  componentMethodValidator?: ClientMethodValidator
  /** A native element installs its client methods together; server blocks stay separate. */
  scriptKinds?: ScriptKind[]
  nativeChecks?: boolean
  partialsDir?: string
  layoutsDir?: string
  inheritedContractsKnown?: boolean
  /** Enables component call-site checks using the renderer's file lookup. */
  filePath?: string
  componentsDir?: string
  projectRoot?: string
  pluginComponentDirs?: readonly string[]
  readComponent?: (file: string) => string | undefined
  /** Append `{{ }}` and directive expressions. Default true. */
  templateExpressions?: boolean
  /**
   * The scope the file's hosts give it, for a partial or layout checked inside
   * the templates that render it (template-hosts.ts): declarations that bring
   * a scope type into the buffer, the type's name, and the names it carries.
   * A name the file binds itself, through a script, an `InheritedContext`
   * contract or a loop, keeps its own meaning.
   */
  hostScope?: { declarations: string, type: string, names: readonly string[] }
  /**
   * Directory the `.stx` file really lives in.
   *
   * Relative imports in its script blocks are resolved against it, since the
   * buffer this builds is written somewhere else entirely (#1928).
   */
  originDir?: string
  /** Append ambient declarations at all. Default true. */
  globals?: boolean
  /**
   * Where the server context, the `@stacksjs/browser` auto-imports and the
   * template globals are declared. Default `'module'`.
   *
   * `'global'` wraps them in `declare global { … }`. Declared in the module
   * they share a scope with the author's own bindings, so a block's
   * `const { query } = defineProps()` is a redeclaration of the context's
   * `query`; declared globally, the block's binding shadows it instead, as it
   * does in `stx typecheck`, whose context is a global file. The editor, which
   * has one buffer per file, needs the global form.
   */
  contextScope?: 'module' | 'global'
  /**
   * A declaration file to pull into the program with a triple-slash
   * reference, written on the buffer's first line.
   *
   * That line is always blank when the file opens with markup or with a
   * `<script>` tag on a line of its own, which is how every real file starts,
   * so nothing moves. When code sits on line 1 the reference is left out and
   * {@link VirtualFile.referenced} says so, so the caller can fall back.
   */
  reference?: string
  /**
   * Declare the stx runtime globals as `any`. Default true.
   *
   * Pass `false` when the program already includes the package's `stx.d.ts`,
   * which types them properly — these would shadow it.
   */
  runtimeGlobals?: boolean
}

/**
 * Build one line-aligned TypeScript buffer for a whole `.stx` file.
 *
 * Every script body is written at the line index it already occupies, so a
 * diagnostic's line and column are the `.stx` file's line and column with no
 * translation. Synthetic content is appended past the end of the file and
 * carried by {@link VirtualFile.lineMap}, so a diagnostic there still resolves
 * to a real position — or to nothing, for the ambient declarations, which is
 * how the caller knows to drop it.
 */
export function buildVirtualTypeScript(
  source: string,
  options: BuildVirtualOptions = {},
): VirtualFile {
  const allBlocks = extractScriptBlocks(source)
  const blocks = options.scriptKinds ? allBlocks.filter(block => options.scriptKinds!.includes(block.kind)) : allBlocks
  const component = nativeComponentContext(source, options.componentMethodValidator)
  const inherited = options.filePath && options.templateExpressions !== false ? inheritedContextChecks(source, { filePath: options.filePath, partialsDir: options.partialsDir, layoutsDir: options.layoutsDir, contractsKnown: options.inheritedContractsKnown, readTemplate: options.readComponent }) : undefined
  const componentColumns = new Map<number, ScriptColumnEdit[]>()
  const sourceLines = source.split('\n')
  const lines: string[] = Array.from({ length: sourceLines.length }, () => '')
  const lineMap = new Map<number, MappedLine>()
  const scriptColumns = new Map<number, ScriptColumnEdit[]>()
  const importColumns = new Map<number, ScriptColumnEdit[]>()
  const scriptDeclarations: Array<{ text: string, origin?: MappedLine }> = []
  const serverCode = interpolationScopeCode(allBlocks)
  const components = options.filePath && options.templateExpressions !== false
    ? componentContractChecks(source, maskNonTemplateRegions(source), {
        filePath: options.filePath,
        componentsDir: options.componentsDir,
        projectRoot: options.projectRoot,
        pluginComponentDirs: options.pluginComponentDirs,
        readComponent: options.readComponent,
        scriptCode: (text, file) => extractScriptBlocks(text).map(block => absolutizeRelativeSpecifiers(block.code, path.dirname(file))).join('\n'),
      })
    : undefined

  /** Line indexes a block body was written to, and where each block ends. */
  const occupied = new Set<number>()
  const blockEnds: number[] = []
  for (const [blockIndex, block] of blocks.entries()) {
    // Line-count preserving, so every body line still lands on its own line (#1928).
    // The same position-preserving rewrites `stx typecheck` applies to a block:
    // a `{{ }}` or a directive line in a script body is a syntax error to
    // TypeScript, and one parse error hides every real diagnostic after it.
    const projection = projectScriptInterpolations(firstLinePadding(block) + block.code, serverCode, String(blockIndex))
    for (const [line, edits] of projection.columns) scriptColumns.set(block.startLine + line - 1, edits)
    for (const declaration of projection.declarations) scriptDeclarations.push({
      text: absolutizeRelativeSpecifiers(declaration.text, options.originDir ?? ''),
      origin: declaration.origin ? { ...declaration.origin, line: declaration.origin.line + block.startLine - 1 } : undefined,
    })
    const nativeProjection = block.kind === 'client' && component ? component.project(projection.code) : undefined
    for (const [line, edits] of nativeProjection?.columns ?? []) componentColumns.set(block.startLine + line - 1, edits)
    const code = blankScriptDirectives(nativeProjection?.code ?? projection.code)
    const rewritten = rewriteRelativeSpecifiers(code, options.originDir ?? '')
    for (const [line, edits] of rewritten.columns) importColumns.set(block.startLine + line - 1, edits)
    const bodyLines = rewritten.code.split('\n')
    bodyLines.forEach((text, i) => {
      const index = block.startLine - 1 + i
      if (index < lines.length) {
        lines[index] = text
        occupied.add(index)
      }
    })
    blockEnds.push(block.startLine - 1 + bodyLines.length - 1)
  }

  /*
   * End every block with a statement boundary.
   *
   * The blocks are separate scripts at runtime but one buffer here, and ASI
   * joins a block that ends without a semicolon to the next one that opens
   * with a parenthesis: `const n = ok ? 1 : 0` in a server block followed by a
   * client block opening `(window as …).x = 1` read as `0(window as …)`, "This
   * expression is not callable". The `;` goes on the block's last line when
   * that is the blank one `</script>` sits on, else on the markup line after it;
   * both are blank in the buffer, so nothing the author wrote moves.
   */
  for (const end of blockEnds) {
    const at = lines[end]?.trim() === '' ? end : end + 1
    if (at < lines.length && lines[at].trim() === '' && (at === end || !occupied.has(at)))
      lines[at] = ';'
  }

  const append = (text: string, origin?: MappedLine): void => {
    for (const [index, line] of text.split('\n').entries()) {
      lines.push(line)
      if (origin)
        lineMap.set(lines.length, index === 0 ? origin : { ...origin, line: origin.line + index, column: 1, prefixLength: 0 })
    }
  }

  const inheritedBindings = inheritedContextBindings(blocks.filter(block => block.kind === 'server').map(block => block.code).join('\n'))
  if (inheritedBindings) append(inheritedBindings)
  for (const block of blocks.filter(block => block.kind === 'server')) {
    const contract = inheritedContextContract(block.code)
    if (!contract?.unsupported) continue
    const before = block.code.slice(0, contract.offset), line = block.startLine + before.split('\n').length - 1
    const column = contract.offset - block.code.lastIndexOf('\n', contract.offset - 1) + (line === block.startLine ? (block.startColumn ?? 1) - 1 : 0)
    append(`;({})[${JSON.stringify(contract.unsupported)}];`, { line, column, anchor: true })
  }
  if (inherited?.declarations) append(inherited.declarations)
  for (const declaration of scriptDeclarations) append(declaration.text, declaration.origin)

  // Names the hosts provide, minus the ones this file binds for itself.
  let hostNames: string[] = []
  if (options.hostScope) {
    const serverCode = blocks.filter(block => block.kind === 'server').map(block => block.code).join('\n')
    const own = new Set([
      ...blocks.flatMap(block => collectBlockDeclarations(block.code)),
      ...blocks.flatMap(block => collectImportedNames(block.code)),
      ...(inheritedContextContract(serverCode)?.keys ?? []),
      ...(component ? [] : collectTemplateBindings(source).map(binding => binding.name)),
    ])
    hostNames = options.hostScope.names.filter(name => !own.has(name) && /^[A-Z_$][\w$]*$/i.test(name))
    append(options.hostScope.declarations)
    for (const name of hostNames)
      append(`declare const ${name}: ${options.hostScope.type}[${JSON.stringify(name)}]`)
  }
  if (component) { append(component.declarations); if (options.nativeChecks !== false) for (const check of component.checks) append(check.text, { line: check.line, column: check.column, diagnosticOrigin: check.origin, anchor: true }) }

  if (options.globals !== false) {
    append('')
    /*
     * A name the author binds is never also declared here.
     *
     * Everything below is a `declare var` in the same module scope as the
     * blocks, so it collides with the author's own binding of the same name:
     * `const props = defineProps()` reported "Cannot redeclare block-scoped
     * variable 'props'", `const query = state('')` the same for `query`, and
     * `import { definePageMeta } from 'stx'` "Import declaration conflicts with
     * local declaration". Each is a false error on code that runs, and the
     * declaration exists only to stand in for a binding the author did not make.
     */
    const bound = new Set([
      ...blocks.flatMap(block => collectBlockDeclarations(block.code)),
      ...blocks.flatMap(block => collectImportedNames(block.code)),
      ...hostNames,
    ])
    const declareAny = (name: string): void => {
      if (!bound.has(name) && !options.declaredGlobals?.includes(name))
        append(`declare var ${name}: any`)
    }
    // Skipped when the caller supplies the package's real `stx.d.ts`. These are
    // `any`, so emitting them alongside it would SHADOW the typed declarations
    // — the buffer is a module, so a local `declare var state: any` wins over
    // the ambient `state<T>(initial: T): StxSignal<T>` and every client-side
    // expression goes back to being unchecked (#1889).
    if (options.runtimeGlobals !== false) {
      if (!bound.has('window'))
        append('declare var window: any')
      for (const name of STX_RUNTIME_GLOBALS)
        declareAny(name)
    }
    // With the typed runtime in the program, a context name it already types
    // (`definePageMeta`, `defineStore`) is left to it: a global `var x: any`
    // beside its `function x()` is a conflict that types the name as neither.
    const contextNames = [...new Set<string>([...STX_SERVER_CONTEXT, ...BROWSER_CORE_IMPORTS, ...STX_TEMPLATE_GLOBALS])]
      .filter(name => !options.declaredGlobals?.includes(name) && (options.runtimeGlobals !== false || !STX_RUNTIME_GLOBALS.includes(name)))
    if (options.contextScope === 'global') {
      append('declare global {')
      for (const name of contextNames)
        append(`  var ${name}: any`)
      append('}')
    }
    else {
      for (const name of STX_SERVER_CONTEXT)
        declareAny(name)
      /*
       * The names stx auto-imports into a client script from
       * `@stacksjs/browser` - `debounce`, `useObjectUrl`, `useDocumentVisibility`
       * and the rest of `BROWSER_CORE_IMPORTS`. They are injected at build time
       * and were declared nowhere, so the checker reported each one as
       * "Cannot find name" against a script that runs.
       *
       * `any`, like the other context names: their real types live in a package
       * this buffer does not import, and a wrong type would be worse than a
       * loose one.
       */
      for (const name of BROWSER_CORE_IMPORTS)
        declareAny(name)
      for (const name of STX_TEMPLATE_GLOBALS)
        declareAny(name)
    }
    append(`declare var ${INTERPOLATION_PLACEHOLDER}: any`)

    // Loop bindings the markup introduces, which no script block declares.
    //
    // A binding drawn from an identifier a block declares gets that iterable's
    // ELEMENT type, so `@foreach(rows as row)` makes `{{ row.total_vists }}` an
    // error against a typed row. A name a block already declares is skipped:
    // redeclaring it would report a collision against the author's own code.
    const declared = new Set([...blocks.flatMap(block => collectBlockDeclarations(block.code)), ...hostNames])
    // `state([])` is a `never[]` to TypeScript: a list nobody gave a row
    // type. Its rows stay unchecked, as they were, rather than `never`, on
    // which every read is an error the author did nothing to earn.
    append(`type ${ELEMENT_HELPER}<T> = T extends readonly (infer E)[] ? ([E] extends [never] ? any : E) : T extends Iterable<infer E2> ? ([E2] extends [never] ? any : E2) : any`)
    append(`type ${RETURN_HELPER}<T> = T extends (...args: any[]) => infer R ? R : any`)
    for (const binding of component ? [] : collectTemplateBindings(source)) {
      if (declared.has(binding.name))
        continue
      const called = binding.iterable?.endsWith('()') ? binding.iterable.slice(0, -2) : undefined
      const type = called && declared.has(called)
        ? `${ELEMENT_HELPER}<${RETURN_HELPER}<typeof ${called}>>`
        : binding.iterable && declared.has(binding.iterable)
          ? `${ELEMENT_HELPER}<typeof ${binding.iterable}>`
          : 'any'
      append(`declare var ${binding.name}: ${type}`)
    }
  }

  if (options.templateExpressions !== false) {
    if (components?.declarations) {
      for (const line of components.declarations.split('\n'))
        append(line)
    }
    const statements = extractTemplateExpressions(source)
      .map((expression) => {
        const payload = components?.events.get(expression.offset ?? -1)
        if (payload) {
          expression.anchor = true
          const code = expression.code.trim()
          const assignment = /^([\w$]+)\s*=\s*([^=][\s\S]*)$/.exec(code)
          /*
           * A bare handler is checked for being a listener, not by calling it.
           * `${code}($event)` made `@blur="validateEmail"` an error - "Expected
           * 0 arguments, but got 1" - for a handler that ignores the payload,
           * which JavaScript allows and the runtime does. Assignability says
           * exactly what matters: a function the payload can be passed to.
           * The handler stays first so a diagnostic keeps its column.
           */
          const body = assignment
            ? `void ((${assignment[2]}) satisfies __StxAssignedValue<typeof ${assignment[1]}>)`
            : /^[\w$]+(?:\.[\w$]+)*$/.test(code) ? `${code} satisfies (($event: ${payload}) => unknown)` : code
          const prefix = `;(($event: ${payload}): void => { `
          return { expression, statement: { text: `${prefix}${body} });`, prefixLength: prefix.length } }
        }
        return { expression, statement: expressionStatement(expression) }
      })
      .filter((entry): entry is { expression: TemplateExpression, statement: { text: string, prefixLength: number } } =>
        entry.statement !== null)
    statements.push(...(components?.checks || []), ...(inherited?.checks || []))

    if (statements.length > 0) {
      // Re-type the script blocks' own bindings for the template's reading of
      // them, by shadowing each as a parameter of a wrapper function. A
      // parameter is the only way to give a name a second type without
      // redeclaring it, which would collide with the author's own code.
      //
      // The type aliases are hoisted to the top level on purpose: writing
      // `(count: __StxTemplateValue<typeof count>)` inline makes the annotation
      // reference the parameter it is annotating, which TypeScript reads as a
      // circular initialiser.
      const maskedSource = maskNonTemplateRegions(source)
      const slotScopes = collectSlotScopes(maskedSource)
      const nativeLoops = component ? nativeComponentLoops(maskedSource) : []
      const attributeGuards = collectAttributeGuards(maskedSource)
      if (component) append('type __StxNativeValue<T> = T extends readonly (infer E)[] ? E : T extends object ? T[keyof T] : never; declare function __stxEach<T>(items: T, callback: (item: __StxNativeValue<T>, key: string) => void): void;')
      const conditionAliases = collectConditionAliases(blocks.map(block => block.code))
      const declared = [...new Set([...blocks.flatMap(block => collectBlockDeclarations(block.code)), ...hostNames])]
      const shadowed = declared.filter(name => /^[A-Z_$][\w$]*$/i.test(name))

      let indent = 0
      if (component) append('function __stxNativeTemplate(this: __StxNativeComponent) {')
      if (shadowed.length > 0) {
        append(UNWRAP_HELPER_DECL)
        for (const name of shadowed) {
          // Template expressions run after setup and lifecycle hooks. A type
          // query here would capture a let binding's setup-time narrowing
          // (often null), although onMount later assigns its controller.
          // Reading through a deferred function retains the declared type.
          append(`function __StxRead_${name}() { return ${name} }`)
          append(`type __StxT_${name} = ${UNWRAP_HELPER}<ReturnType<typeof __StxRead_${name}>>`)
        }
      }
      const wrapperOpen = shadowed.length > 0
        ? `;((${shadowed.map(name => `${name}: __StxT_${name}`).join(', ')}) => {`
        : ';(() => {'
      if (shadowed.length > 0 || statements.length > TEMPLATE_CHUNK) {
        append(wrapperOpen)
        indent = 1
      }

      for (const [index, { expression, statement }] of statements.entries()) {
        if (index > 0 && index % TEMPLATE_CHUNK === 0) {
          append('});')
          append(wrapperOpen)
        }
        const pad = '  '.repeat(indent)
        // Unlike file-wide loop declarations, slot parameters are lexical:
        // sibling slots may shadow each other and names must not escape.
        // Keep the authored binding pattern so aliases/destructuring work.
        const enclosingSlots = expression.offset === undefined
          ? []
          : slotScopes.filter(scope => expression.offset! >= scope.start && expression.offset! < scope.end)
        const loopScopes = expression.offset === undefined ? [] : nativeLoops.filter(scope => expression.offset! >= scope.start && expression.offset! < scope.end)
        const loopPrefix = loopScopes.map(scope => `;__stxEach(${scope.iterable}, (${scope.binding}) => { `).join('')
        const loopSuffix = ' });'.repeat(loopScopes.length)
        const slotPrefix = loopPrefix + enclosingSlots.map(scope => `;((${scope.binding.replace(/[\r\n]/g, ' ')}: any) => { `).join('')
        const slotSuffix = ' });'.repeat(enclosingSlots.length) + loopSuffix
        /*
         * Wrapped in the `@if` / `@unless` blocks that enclose it, so a guard
         * the markup already applies narrows the expression the same way it
         * would in TypeScript. One `if` per expression rather than grouping:
         * the statement stays on one line, so its diagnostic keeps pointing at
         * the source line and column it came from.
         */
        const guards = expression.offset === undefined
          ? []
          : [...attributeGuardsAt(attributeGuards, expression.offset), ...guardChainAt(maskedSource, expression.offset)]
        // Braced, because every statement starts with `;` for ASI safety and
        // `if (x) ;void(…)` makes that semicolon the if-body - which TypeScript
        // rejects outright as TS1313.
        const guardPrefix = guards.length > 0
          ? `${guards.map(condition => `if (${expandConditionAliases(condition, conditionAliases)}) `).join('')}{ `
          : ''
        const guardSuffix = guards.length > 0 ? ' }' : ''

        append(pad + slotPrefix + guardPrefix + statement.text + guardSuffix + slotSuffix, {
          line: expression.line,
          column: expression.column,
          expression,
          prefixLength: statement.prefixLength + pad.length + slotPrefix.length + guardPrefix.length,
          guardPrefixLength: pad.length + slotPrefix.length + guardPrefix.length,
        })
      }

      if (indent > 0)
        append('});')
      if (component) append('}')
    }
  }

  // Before anything else, a directive is only honoured ahead of the first
  // statement, and line 1 is the only line guaranteed to come first.
  let referenced = false
  if (options.reference && lines[0] !== undefined && lines[0].trim() === '') {
    lines[0] = `/// <reference path=${JSON.stringify(options.reference.replace(/\\/g, '/'))} />`
    referenced = true
  }

  // Makes the buffer a MODULE. Without it a block-less file is a global script,
  // so a top-level `const open` does not shadow lib.dom's `open` and
  // `open.set(…)` reports against `Window.open` instead of the signal. Any name
  // lib.dom happens to claim — `name`, `status`, `length`, `close` — hits this.
  append('export {}')

  return { text: lines.join('\n'), lineMap, sourceLineCount: sourceLines.length, componentDependencies: new Map([...(components?.dependencies ?? []), ...(inherited?.dependencies ?? [])]), referenced, scriptColumns, importColumns, componentColumns }
}

/** Offsets at which each 1-based line starts. */
export function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1))
    starts.push(i + 1)
  return starts
}

/** Offset → 1-based line and column. */
export function offsetToPosition(starts: readonly number[], offset: number): { line: number, column: number } {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= offset)
      low = mid
    else high = mid - 1
  }
  return { line: low + 1, column: offset - starts[low] + 1 }
}

/** 1-based line and column → offset, clamped to the line. */
export function positionToOffset(starts: readonly number[], line: number, column: number): number {
  const index = Math.min(Math.max(line, 1), starts.length) - 1
  const next = index + 1 < starts.length ? starts[index + 1] - 1 : Number.MAX_SAFE_INTEGER
  return Math.min(starts[index] + Math.max(column, 1) - 1, next)
}

/** Where a diagnostic in a virtual buffer belongs in the `.stx` file. */
export interface ResolvedPosition {
  diagnosticOrigin?: ScriptKind | 'component'
  line: number
  column: number
  /** Set when the diagnostic came from a template expression. */
  expression?: TemplateExpression
  /**
   * The hit landed in the `if (…) {` wrapper that markup guards put around an
   * expression, so it is about the CONDITION rather than this expression. The
   * condition has a line of its own (stacksjs/stx#2013).
   */
  inGuard?: boolean
}

/**
 * Whether a diagnostic on a template-expression line is an artefact of how the
 * expression was wrapped rather than a fault in it. Both checkers drop these,
 * so the editor and `stx typecheck` agree:
 *
 *  - A hit inside the `if (…) {` wrapper that markup guards put around an
 *    expression is about the enclosing CONDITION, which is checked on a line
 *    of its own. This copy would report the same fault again against innocent
 *    markup (stacksjs/stx#2013).
 *  - TS2774 ("this condition will always return true since this function is
 *    always defined") is wrong about a template, and only about a template.
 *    {@link UNWRAP_HELPER} types a signal as the intersection of the signal and
 *    its value, which stays callable, and the runtime unwraps a name the
 *    expression only reads — so `x-class="ready ? '' : 'hidden'"` does not
 *    always return true. In a script block it is a true positive and is kept.
 */
export function isTemplateArtefact(position: ResolvedPosition, code: number): boolean {
  if (!position.expression)
    return false
  return position.inGuard === true || code === 2774
}

/**
 * Translate a position in a virtual buffer back to the `.stx` file.
 *
 * Returns `null` for the ambient declarations appended past the end of the
 * file — they correspond to nothing the author wrote, so a diagnostic there
 * must be dropped rather than pointed at an arbitrary line.
 */
export function resolvePosition(
  virtual: VirtualFile,
  line: number,
  column: number,
): ResolvedPosition | null {
  const mapped = virtual.lineMap.get(line)

  if (!mapped) {
    // Script-block content sits at the line it already occupies.
    return line <= virtual.sourceLineCount ? { line, column: resolveVirtualColumn(virtual, line, column) } : null
  }

  const within = mapped.anchor || mapped.expression?.anchor || mapped.diagnosticOrigin === 'component' ? 0 : Math.max(0, column - 1 - (mapped.prefixLength ?? 0))
  return {
    line: mapped.line,
    column: mapped.column + within,
    expression: mapped.expression,
    diagnosticOrigin: mapped.diagnosticOrigin,
    // 1-based column, so a hit AT guardPrefixLength is still the last character
    // of the wrapper.
    inGuard: column <= (mapped.guardPrefixLength ?? 0),
  }
}

function collectClientScriptBodyNames(body: string): readonly string[] {
  const key = contentKey(body)
  const cached = clientScriptBodyNamesCache.get(key)
  if (cached !== undefined)
    return cached

  const names = new Set<string>(collectTopLevelDeclarations(body))
  if (body.includes('import')) {
    CLIENT_IMPORT_RE.lastIndex = 0
    let imported: RegExpExecArray | null
    while ((imported = CLIENT_IMPORT_RE.exec(body)) !== null) {
      if (imported[1]) names.add(imported[1])
      if (imported[3]) names.add(imported[3])
      if (imported[2]) {
        for (const part of imported[2].split(',')) {
          const local = part.replace(/^\s*type\s+/, '').split(/\s+as\s+/).pop()!.trim()
          if (CLIENT_IDENT_RE.test(local)) names.add(local)
        }
      }
    }
  }

  const result = [...names]
  clientScriptBodyNamesCache.set(key, result)
  return result
}

/**
 * The names a page's or component's own `<script client>` declares or imports.
 */
export function clientScriptNames(html: string): Set<string> {
  const names = new Set<string>()
  if (!html.includes('client') || !CLIENT_SCRIPT_TAG_PRECHECK_RE.test(html))
    return names
  CLIENT_SCRIPT_BLOCK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CLIENT_SCRIPT_BLOCK_RE.exec(html)) !== null) {
    const attributes = match[1]
    if (!/\bclient\b/.test(attributes) || /\bserver\b/.test(attributes))
      continue
    const bodyNames = collectClientScriptBodyNames(match[2])
    for (let i = 0; i < bodyNames.length; i++)
      names.add(bodyNames[i]!)
  }
  return names
}
