/**
 * Tokenizer for Template Expressions
 *
 * A character-by-character tokenizer that properly handles:
 * - Nested braces, brackets, and parentheses
 * - String literals (single, double, and template)
 * - Escaped characters within strings
 * - Template literal expressions `${...}`
 *
 * @module parser/tokenizer
 */

// =============================================================================
// Token Types
// =============================================================================

export type TokenType =
  | 'STRING' // 'string' or "string"
  | 'TEMPLATE_STRING' // `template ${expr} string`
  | 'NUMBER'
  | 'IDENTIFIER'
  | 'OPERATOR'
  | 'PUNCTUATION' // ( ) [ ] { } , ; :
  | 'WHITESPACE'
  | 'COMMENT'
  | 'EXPRESSION_START' // {{
  | 'EXPRESSION_END' // }}
  | 'RAW_START' // {!!
  | 'RAW_END' // !!}
  | 'DIRECTIVE' // @name
  | 'EOF'

export interface Token {
  type: TokenType
  value: string
  start: number
  end: number
  line: number
  column: number
}

export interface TokenizerState {
  pos: number
  line: number
  column: number
}

// =============================================================================
// Tokenizer
// =============================================================================

const MULTI_CHAR_OPERATORS: readonly string[] = [
  '===',
  '!==',
  '>>>',
  '...',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**',
  '=>',
  '?.',
  '<<',
  '>>',
  '&=',
  '|=',
  '^=',
]

// First-character lookup for multi-char operators to skip scanning on unrelated chars
const MULTI_OP_BY_FIRST: Record<number, readonly string[]> = Object.create(null)
for (const op of MULTI_CHAR_OPERATORS) {
  const first = op.charCodeAt(0)
  const list = MULTI_OP_BY_FIRST[first]
  MULTI_OP_BY_FIRST[first] = list ? [...list, op] : [op]
}

function isSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57
}

function isHexOrUnderscore(code: number): boolean {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 70)
    || (code >= 97 && code <= 102)
    || code === 95
}

function isAlphaCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isIdentStartCode(code: number): boolean {
  return isAlphaCode(code) || code === 95 || code === 36
}

function isIdentPartCode(code: number): boolean {
  return isAlphaCode(code) || isDigitCode(code) || code === 95 || code === 36
}

function isSingleCharOperatorCode(code: number): boolean {
  switch (code) {
    case 43: // +
    case 45: // -
    case 42: // *
    case 47: // /
    case 37: // %
    case 60: // <
    case 62: // >
    case 61: // =
    case 33: // !
    case 38: // &
    case 124: // |
    case 94: // ^
    case 126: // ~
    case 63: // ?
    case 58: // :
      return true
    default:
      return false
  }
}

/**
 * Tokenizer for template expressions
 */
export class Tokenizer {
  private source: string
  private pos: number = 0
  private line: number = 1
  private column: number = 0
  private tokens: Token[] = []

  constructor(source: string, private context: 'template' | 'javascript' = 'template') {
    this.source = source
  }

  /**
   * Tokenize the entire source
   */
  tokenize(): Token[] {
    this.tokens = []
    this.pos = 0
    this.line = 1
    this.column = 0

    while (this.pos < this.source.length) {
      const token = this.nextToken()
      if (token) {
        this.tokens.push(token)
      }
    }

    this.tokens.push({
      type: 'EOF',
      value: '',
      start: this.pos,
      end: this.pos,
      line: this.line,
      column: this.column,
    })

    return this.tokens
  }

  /**
   * Get the next token
   */
  private nextToken(): Token | null {
    if (this.pos >= this.source.length) {
      return null
    }

    const start = this.pos
    const startLine = this.line
    const startColumn = this.column
    const code = this.source.charCodeAt(this.pos)

    // Whitespace
    if (isSpaceCode(code)) {
      return this.readWhitespace(start, startLine, startColumn)
    }

    // Comments
    if (code === 47) { // '/'
      const nextCode = this.source.charCodeAt(this.pos + 1)
      if (nextCode === 47) {
        return this.readLineComment(start, startLine, startColumn)
      }
      if (nextCode === 42) {
        return this.readBlockComment(start, startLine, startColumn)
      }
    }

    // Strings
    if (code === 34 || code === 39) {
      return this.readString(code, start, startLine, startColumn)
    }
    if (code === 96) {
      return this.readTemplateString(start, startLine, startColumn)
    }

    // Numbers
    if (isDigitCode(code) || (code === 46 && isDigitCode(this.source.charCodeAt(this.pos + 1)))) {
      return this.readNumber(start, startLine, startColumn)
    }

    // Identifiers and keywords
    if (isIdentStartCode(code)) {
      return this.readIdentifier(start, startLine, startColumn)
    }

    // Template expression markers
    if (this.context === 'template' && code === 123) {
      const next1 = this.source.charCodeAt(this.pos + 1)
      const next2 = this.source.charCodeAt(this.pos + 2)
      if (next1 === 123 && next2 === 123) {
        this.advance(3)
        return { type: 'RAW_START', value: '{{{', start, end: this.pos, line: startLine, column: startColumn }
      }
      if (next1 === 123) {
        this.advance(2)
        return { type: 'EXPRESSION_START', value: '{{', start, end: this.pos, line: startLine, column: startColumn }
      }
      if (next1 === 33 && next2 === 33) {
        this.advance(3)
        return { type: 'RAW_START', value: '{!!', start, end: this.pos, line: startLine, column: startColumn }
      }
    }

    if (this.context === 'template' && code === 125) {
      const next1 = this.source.charCodeAt(this.pos + 1)
      if (next1 === 125 && this.source.charCodeAt(this.pos + 2) === 125) {
        this.advance(3)
        return { type: 'RAW_END', value: '}}}', start, end: this.pos, line: startLine, column: startColumn }
      }
      if (next1 === 125) {
        this.advance(2)
        return { type: 'EXPRESSION_END', value: '}}', start, end: this.pos, line: startLine, column: startColumn }
      }
    }

    if (this.context === 'template' && code === 33 && this.source.charCodeAt(this.pos + 1) === 33 && this.source.charCodeAt(this.pos + 2) === 125) {
      this.advance(3)
      return { type: 'RAW_END', value: '!!}', start, end: this.pos, line: startLine, column: startColumn }
    }

    // Directive markers
    if (code === 64 && isAlphaCode(this.source.charCodeAt(this.pos + 1))) {
      return this.readDirective(start, startLine, startColumn)
    }

    // Operators (multi-char first, indexed by leading char code)
    const candidates = MULTI_OP_BY_FIRST[code]
    if (candidates !== undefined) {
      for (let i = 0; i < candidates.length; i++) {
        const op = candidates[i]!
        if (this.source.startsWith(op, this.pos)) {
          this.advance(op.length)
          return { type: 'OPERATOR', value: op, start, end: this.pos, line: startLine, column: startColumn }
        }
      }
    }

    const char = this.source[this.pos]!

    // Single char operators
    if (isSingleCharOperatorCode(code)) {
      this.advance()
      return { type: 'OPERATOR', value: char, start, end: this.pos, line: startLine, column: startColumn }
    }

    // Punctuation or unknown character
    this.advance()
    return { type: 'PUNCTUATION', value: char, start, end: this.pos, line: startLine, column: startColumn }
  }

  private readWhitespace(start: number, startLine: number, startColumn: number): Token {
    const len = this.source.length
    while (this.pos < len && isSpaceCode(this.source.charCodeAt(this.pos))) {
      this.advance()
    }
    return {
      type: 'WHITESPACE',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private readLineComment(start: number, startLine: number, startColumn: number): Token {
    this.advance(2) // skip //
    const len = this.source.length
    while (this.pos < len && this.source.charCodeAt(this.pos) !== 10) {
      this.advance()
    }
    return {
      type: 'COMMENT',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private readBlockComment(start: number, startLine: number, startColumn: number): Token {
    this.advance(2) // skip /*
    const limit = this.source.length - 1
    while (this.pos < limit) {
      if (this.source.charCodeAt(this.pos) === 42 && this.source.charCodeAt(this.pos + 1) === 47) {
        this.advance(2)
        break
      }
      this.advance()
    }
    return {
      type: 'COMMENT',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private readString(quoteCode: number, start: number, startLine: number, startColumn: number): Token {
    this.advance() // skip opening quote
    const len = this.source.length
    while (this.pos < len) {
      const code = this.source.charCodeAt(this.pos)
      if (code === 92) {
        this.advance(2) // skip escaped character
        continue
      }
      if (code === quoteCode) {
        this.advance() // skip closing quote
        break
      }
      this.advance()
    }
    return {
      type: 'STRING',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private readTemplateString(start: number, startLine: number, startColumn: number): Token {
    this.advance() // skip opening backtick
    let depth = 0

    // Cap nesting at a defensive depth. Hand-authored templates rarely go
    // beyond 3–4 levels of `${`; thousands of levels are either a bug or
    // adversarial input designed to stack-overflow the consumer. We bail
    // out of the loop rather than throw so the tokenizer stays forgiving.
    const MAX_TEMPLATE_NESTING = 256
    const len = this.source.length

    while (this.pos < len) {
      const code = this.source.charCodeAt(this.pos)

      if (code === 92) {
        this.advance(2) // skip escaped character
        continue
      }

      // Handle nested template expressions ${...}
      if (code === 36 && this.source.charCodeAt(this.pos + 1) === 123) {
        if (depth >= MAX_TEMPLATE_NESTING) {
          // Walk to end-of-source and bail — the result token captures what
          // we saw, and downstream parsers get a well-formed "template
          // string" that simply stopped scanning.
          this.pos = len
          break
        }
        this.advance(2)
        depth++
        continue
      }

      if (code === 123 && depth > 0) {
        depth++
        this.advance()
        continue
      }

      if (code === 125 && depth > 0) {
        depth--
        this.advance()
        continue
      }

      if (code === 96 && depth === 0) {
        this.advance() // skip closing backtick
        break
      }

      this.advance()
    }

    return {
      type: 'TEMPLATE_STRING',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private readNumber(start: number, startLine: number, startColumn: number): Token {
    const len = this.source.length
    // Handle hex, octal, binary
    if (this.source.charCodeAt(this.pos) === 48) {
      const next = this.source.charCodeAt(this.pos + 1) | 32
      if (next === 120 || next === 111 || next === 98) { // x, o, b
        this.advance(2)
        while (this.pos < len && isHexOrUnderscore(this.source.charCodeAt(this.pos))) {
          this.advance()
        }
        return {
          type: 'NUMBER',
          value: this.source.slice(start, this.pos),
          start,
          end: this.pos,
          line: startLine,
          column: startColumn,
        }
      }
    }

    // Regular number (including decimals and exponents)
    while (this.pos < len) {
      const c = this.source.charCodeAt(this.pos)
      if (!isDigitCode(c) && c !== 95) break
      this.advance()
    }

    // Decimal part
    if (this.source.charCodeAt(this.pos) === 46 && (this.context === 'javascript' || isDigitCode(this.source.charCodeAt(this.pos + 1)))) {
      this.advance()
      while (this.pos < len) {
        const c = this.source.charCodeAt(this.pos)
        if (!isDigitCode(c) && c !== 95) break
        this.advance()
      }
    }

    // Exponent part
    if ((this.source.charCodeAt(this.pos) | 32) === 101) { // 'e' | 'E'
      this.advance()
      const sign = this.source.charCodeAt(this.pos)
      if (sign === 43 || sign === 45) {
        this.advance()
      }
      while (this.pos < len) {
        const c = this.source.charCodeAt(this.pos)
        if (!isDigitCode(c) && c !== 95) break
        this.advance()
      }
    }

    // BigInt suffix
    if (this.source.charCodeAt(this.pos) === 110) {
      this.advance()
    }

    return {
      type: 'NUMBER',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private readIdentifier(start: number, startLine: number, startColumn: number): Token {
    const len = this.source.length
    while (this.pos < len && isIdentPartCode(this.source.charCodeAt(this.pos))) {
      this.advance()
    }
    return {
      type: 'IDENTIFIER',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private readDirective(start: number, startLine: number, startColumn: number): Token {
    this.advance() // skip @
    const len = this.source.length
    while (this.pos < len && isAlphaCode(this.source.charCodeAt(this.pos))) {
      this.advance()
    }
    return {
      type: 'DIRECTIVE',
      value: this.source.slice(start, this.pos),
      start,
      end: this.pos,
      line: startLine,
      column: startColumn,
    }
  }

  private advance(count: number = 1): void {
    const len = this.source.length
    for (let i = 0; i < count && this.pos < len; i++) {
      if (this.source.charCodeAt(this.pos) === 10) {
        this.line++
        this.column = 0
      }
      else {
        this.column++
      }
      this.pos++
    }
  }

  private peek(offset: number): string | undefined {
    return this.source[this.pos + offset]
  }

  /**
   * Save current state for backtracking
   */
  saveState(): TokenizerState {
    return { pos: this.pos, line: this.line, column: this.column }
  }

  /**
   * Restore state for backtracking
   */
  restoreState(state: TokenizerState): void {
    this.pos = state.pos
    this.line = state.line
    this.column = state.column
  }
}

// =============================================================================
// Expression Parser Utilities
// =============================================================================

/**
 * Find matching closing delimiter, respecting nesting and strings
 */
export function findMatchingDelimiter(
  source: string,
  openChar: string,
  closeChar: string,
  startPos: number = 0,
): number {
  const openCode = openChar.charCodeAt(0)
  const closeCode = closeChar.charCodeAt(0)
  const len = source.length
  let depth = 0
  let pos = startPos
  let inString = 0
  let inTemplateExpr = 0
  let isEscaped = false

  while (pos < len) {
    const code = source.charCodeAt(pos)

    // Handle escape sequences — proper toggle for consecutive backslashes
    if (inString !== 0 && isEscaped) {
      isEscaped = false
      pos++
      continue
    }
    if (inString !== 0 && code === 92) {
      isEscaped = true
      pos++
      continue
    }
    isEscaped = false

    // Handle string entry/exit
    if (inString === 0 && (code === 34 || code === 39 || code === 96)) {
      inString = code
      pos++
      continue
    }
    if (inString !== 0) {
      if (inString !== 96) {
        if (code === inString)
          inString = 0
        pos++
        continue
      }
      // Template literal handling
      if (code === 36 && source.charCodeAt(pos + 1) === 123) {
        inTemplateExpr++
        pos += 2
        continue
      }
      if (inTemplateExpr > 0 && code === 125) {
        inTemplateExpr--
        pos++
        continue
      }
      if (code === 96 && inTemplateExpr === 0) {
        inString = 0
      }
      pos++
      continue
    }

    // Track depth
    if (code === openCode) {
      depth++
    }
    else if (code === closeCode) {
      depth--
      if (depth === 0) {
        return pos
      }
    }

    pos++
  }

  return -1 // Not found
}

/**
 * Extract a balanced expression from source starting at position
 */
export function extractBalancedExpression(source: string, startPos: number): {
  expression: string
  endPos: number
} {
  const len = source.length
  let pos = startPos
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  let inString = 0
  let inTemplateExpr = 0
  let isEscaped = false

  while (pos < len) {
    const code = source.charCodeAt(pos)

    // Handle escape sequences in strings (toggle so 'foo\\' closes cleanly)
    if (inString !== 0 && isEscaped) {
      isEscaped = false
      pos++
      continue
    }
    if (inString !== 0 && code === 92) {
      isEscaped = true
      pos++
      continue
    }
    isEscaped = false

    // Handle string entry/exit
    if (inString === 0 && (code === 34 || code === 39 || code === 96)) {
      inString = code
      pos++
      continue
    }
    if (inString !== 0) {
      if (inString !== 96) {
        if (code === inString)
          inString = 0
        pos++
        continue
      }
      if (code === 36 && source.charCodeAt(pos + 1) === 123) {
        inTemplateExpr++
        pos += 2
        continue
      }
      if (inTemplateExpr > 0) {
        if (code === 123)
          inTemplateExpr++
        else if (code === 125)
          inTemplateExpr--
        pos++
        continue
      }
      if (code === 96) {
        inString = 0
      }
      pos++
      continue
    }

    // Check for expression ending markers BEFORE tracking delimiters
    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      if ((code === 125 && source.charCodeAt(pos + 1) === 125)
        || (code === 33 && source.charCodeAt(pos + 1) === 33 && source.charCodeAt(pos + 2) === 125)) {
        break
      }
      if (code === 44 || code === 59) {
        break
      }
    }

    // Track delimiters
    if (code === 40) {
      parenDepth++
    }
    else if (code === 41) {
      parenDepth--
      if (parenDepth < 0)
        break
    }
    else if (code === 91) {
      bracketDepth++
    }
    else if (code === 93) {
      bracketDepth--
      if (bracketDepth < 0)
        break
    }
    else if (code === 123) {
      braceDepth++
    }
    else if (code === 125) {
      braceDepth--
      if (braceDepth < 0)
        break
    }

    pos++
  }

  return {
    expression: source.slice(startPos, pos),
    endPos: pos,
  }
}

/**
 * Split expression by pipe (|) for filters, respecting nesting
 */
export function splitByPipe(expression: string): string[] {
  if (!expression.includes('|')) {
    const trimmed = expression.trim()
    return trimmed ? [trimmed] : []
  }

  const parts: string[] = []
  const len = expression.length
  let segStart = 0
  let escapedBuf = ''
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  let inString = 0
  let inTemplateExpr = 0
  let isEscaped = false

  for (let i = 0; i < len; i++) {
    const code = expression.charCodeAt(i)

    // Handle escape sequences in strings (toggle so 'foo\\' closes cleanly)
    if (inString !== 0 && isEscaped) {
      isEscaped = false
      continue
    }
    if (inString !== 0 && code === 92) {
      isEscaped = true
      continue
    }
    isEscaped = false

    // Handle string entry/exit
    if (inString === 0 && (code === 34 || code === 39 || code === 96)) {
      inString = code
      continue
    }
    if (inString !== 0) {
      if (inString !== 96) {
        if (code === inString)
          inString = 0
        continue
      }
      if (code === 36 && expression.charCodeAt(i + 1) === 123) {
        inTemplateExpr++
        i++
        continue
      }
      if (inTemplateExpr > 0) {
        if (code === 123)
          inTemplateExpr++
        else if (code === 125)
          inTemplateExpr--
        continue
      }
      if (code === 96) {
        inString = 0
      }
      continue
    }

    // Track delimiters
    if (code === 40) parenDepth++
    else if (code === 41) parenDepth--
    else if (code === 91) bracketDepth++
    else if (code === 93) bracketDepth--
    else if (code === 123) braceDepth++
    else if (code === 125) braceDepth--
    else if (code === 124) { // '|'
      const prevCode = i > 0 ? expression.charCodeAt(i - 1) : 0
      // Backslash-escaped pipe (`\|`) outside a string: drop the backslash.
      if (prevCode === 92) {
        escapedBuf += `${expression.slice(segStart, i - 1)}|`
        segStart = i + 1
        continue
      }
      // Split on top-level single pipe (not ||).
      if (
        expression.charCodeAt(i + 1) !== 124
        && prevCode !== 124
        && parenDepth === 0
        && bracketDepth === 0
        && braceDepth === 0
      ) {
        const piece = escapedBuf ? escapedBuf + expression.slice(segStart, i) : expression.slice(segStart, i)
        parts.push(piece.trim())
        escapedBuf = ''
        segStart = i + 1
      }
    }
  }

  const tail = escapedBuf ? escapedBuf + expression.slice(segStart) : expression.slice(segStart)
  const trimmedTail = tail.trim()
  if (trimmedTail) {
    parts.push(trimmedTail)
  }

  return parts
}
