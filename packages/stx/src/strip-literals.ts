/**
 * Blank out comments and string literals, keeping every other character where
 * it was.
 *
 * A name mentioned in a comment or inside a string is not a reference to it.
 * The server-to-client bridge applies this before deciding what a client block
 * mentions, and `stx typecheck` has to apply exactly the same rule before
 * reporting what still crosses implicitly — a second copy that disagreed would
 * make the warning and the runtime describe different sets (#1868 ask 4).
 *
 * Lives in its own module for that reason. It was defined inside
 * `client-script.ts`, and the editor-facing `stx-virtual-ts.ts` cannot import
 * that without pulling the bundler in behind it; the alternative was a
 * second implementation, which is the failure this repo keeps repeating.
 *
 * Positions are preserved: every blanked character becomes a space and every
 * newline stays a newline, so an offset into the result is an offset into the
 * source.
 *
 * @module strip-literals
 */

/** Index just past the string literal whose opening quote is at `start`. */
function skipQuoted(code: string, start: number): number {
  const quote = code[start]
  let i = start + 1
  while (i < code.length) {
    if (code[i] === '\\') {
      i += 2
      continue
    }
    if (code[i] === quote)
      return i + 1
    i++
  }
  return code.length
}

/** Index just past the template literal whose backtick is at `start`. */
function skipTemplate(code: string, start: number): number {
  let i = start + 1
  while (i < code.length) {
    if (code[i] === '\\') {
      i += 2
      continue
    }
    if (code[i] === '`')
      return i + 1
    if (code[i] === '$' && code[i + 1] === '{') {
      i = findInterpolationEnd(code, i + 2)
      if (i < code.length)
        i++
      continue
    }
    i++
  }
  return code.length
}

/**
 * Index of the `}` closing an interpolation whose body starts at `start`.
 *
 * Literals and comments are skipped whole, so a brace inside them cannot be
 * mistaken for structure — `` `${ x ? "}" : y }` `` closes at the right place.
 */
export function findInterpolationEnd(code: string, start: number): number {
  let depth = 1
  let i = start
  // The last significant token, for telling a regex `/` from division, as
  // stripCommentsAndLiterals does: `${s.replace(/"/g, '%22')}` read the `"`
  // in the regex as a string that ran past the interpolation's end.
  let lastSig = '{'
  let lastWord = ''
  while (i < code.length) {
    const ch = code[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === '"' || ch === '\'') {
      i = skipQuoted(code, i)
      lastSig = LITERAL_END
      lastWord = ''
      continue
    }
    if (ch === '`') {
      i = skipTemplate(code, i)
      lastSig = LITERAL_END
      lastWord = ''
      continue
    }
    if (ch === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++
      continue
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2
      while (i < code.length && code.slice(i, i + 2) !== '*/') i++
      i += 2
      continue
    }
    if (ch === '/' && startsRegex(lastSig, lastWord)) {
      const end = regexEnd(code, i)
      if (end !== -1) {
        i = end
        lastSig = LITERAL_END
        lastWord = ''
        continue
      }
    }
    if (ch === '{') {
      depth++
    }
    else if (ch === '}') {
      depth--
      if (depth === 0)
        return i
    }
    if (/[\w$]/.test(ch)) {
      lastWord = /[\w$]/.test(lastSig) ? lastWord + ch : ch
      lastSig = ch
    }
    else if (!/\s/.test(ch)) {
      lastSig = ch
      lastWord = ''
    }
    i++
  }
  return code.length
}

/**
 * Keywords after which a `/` starts a regex literal rather than dividing:
 * `return /x/.test(s)` is a regex, `total / count` is division.
 */
const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])

/**
 * Whether a `/` (not `//` or `/*`) begins a regex literal, decided from the
 * last significant token before it: after something that ends an expression -
 * an identifier, a number, `)`, `]`, a string or template - it divides; after
 * an operator, an opening bracket, a `{` or `}`, or the start of the source it
 * starts a regex. The same rule `extractExports` applies.
 */
export function startsRegex(lastSig: string, lastWord: string): boolean {
  if (lastWord)
    return REGEX_AFTER_KEYWORD.has(lastWord)
  return !(lastSig === ')' || lastSig === ']' || lastSig === LITERAL_END)
}

/** Stands for "a literal just ended" in `lastSig`, which is never source text. */
export const LITERAL_END = '\u0000'
/** Stands for the `)` of `if (...)`, `while (...)`, `for (...)`, `with (...)`, which can precede a regex literal. */
const CONTROL_PAREN_END = '\u0001'
const CONTROL_PAREN_KEYWORD = new Set(['if', 'while', 'for', 'with'])

/**
 * Index just past the regex literal whose `/` is at `start`, or -1 if what
 * follows cannot be one (it reaches a line break first).
 */
export function regexEnd(code: string, start: number): number {
  let i = start + 1
  let inClass = false
  while (i < code.length) {
    const c = code[i]
    if (c === '\n')
      return -1
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '[')
      inClass = true
    else if (c === ']')
      inClass = false
    else if (c === '/' && !inClass) {
      i++
      while (i < code.length && /[a-z]/i.test(code[i]!)) i++
      return i
    }
    i++
  }
  return -1
}

/**
 * Blank out comments, string literals and regex literals, preserving length
 * and line structure so offsets still line up, so that identifier detection
 * only ever sees code.
 *
 * Regex literals were not recognised, and they hold exactly the characters
 * that derail everything else: `/[&<>"']/g` opened a "string" at its `"` that
 * ran on into real code, and `/\{/` left a brace behind. Both shift every
 * bracket depth after them, so the bundler's export scan judged later
 * top-level declarations nested and left them out of the page's scope - the
 * template then rendered them as nothing, with no error.
 *
 * Template-literal INTERPOLATIONS are kept, because `${...}` is code, not text.
 * Blanking them hid every identifier that appears only inside one — a helper
 * called as `${formatDate(d)}` looked unused to the auto-import scanner, and a
 * server value read as `` `/api/users/${userId}` `` looked unreferenced to the
 * data bridge, which would have withheld it and left the client throwing on an
 * undefined name.
 */
export function stripCommentsAndLiterals(code: string): string { return stripLiterals(code, false) }

/** Keep a literal terminator and template expression boundaries for binding scopes. */
export function stripBindingLiterals(code: string): string { return stripLiterals(code, true) }

const NOT_BRACKETS = /[^()[\]{}]+/g

/**
 * Whether a JavaScript fragment has closed its literals and brackets. This
 * checks lexical boundaries, not whether it is a valid complete expression.
 * Used while collecting a server-script initializer across several lines.
 */
export function hasCompleteJavaScriptDelimiters(code: string): boolean {
  const completion = { complete: true }
  const stripped = stripLiterals(code, false, completion)
  if (!completion.complete) return false
  const stack: string[] = []
  for (const char of stripped.replace(NOT_BRACKETS, '')) {
    const opening = '([{'.indexOf(char)
    if (opening !== -1) stack.push(')]}'[opening])
    else if (')]}'.includes(char) && stack.pop() !== char) return false
  }
  return stack.length === 0
}

/** The previous scanner's ASCII word characters, including JavaScript's $. */
function isWordCode(unit: number): boolean {
  return unit === 36 || unit === 95 || (unit >= 48 && unit <= 57) || (unit >= 65 && unit <= 90) || (unit >= 97 && unit <= 122)
}

function stripLiterals(code: string, bindingBoundaries: boolean, completion?: { complete: boolean }): string {
  if (!code.includes('\'') && !code.includes('"') && !code.includes('`') && !code.includes('/'))
    return code
  // Copy ordinary code in spans. Appending each token made the next reader
  // flatten thousands of rope segments even when most of the script was unchanged.
  const parts: string[] = []
  let copiedThrough = 0
  function mask(start: number, end: number, replacement: string): void {
    if (start > copiedThrough) parts.push(code.slice(copiedThrough, start))
    parts.push(replacement)
    copiedThrough = end
  }
  let i = 0
  // The last significant token, for telling a regex `/` from division.
  // Track word span by offsets instead of slicing every identifier; only
  // materialize the word when `/` actually appears (#1945).
  let lastSig = ''
  let lastWordStart = -1
  let lastWordEnd = -1
  const parenIsControl: boolean[] = []

  while (i < code.length) {
    const unit = code.charCodeAt(i)
    if (isWordCode(unit)) {
      const start = i
      do { i++ } while (isWordCode(code.charCodeAt(i)))
      if (lastSig === '.') {
        lastWordStart = -2
      }
      else if (lastWordStart === -1) {
        lastWordStart = start
        lastWordEnd = i
      }
      else {
        // Adjacent words (e.g. `return foo`) concatenate into a non-keyword.
        lastWordStart = -2
      }
      lastSig = code[i - 1]!
      continue
    }
    // Most of the source is ASCII. The Unicode fallback preserves the full
    // whitespace set used by the previous token matcher.
    if (unit === 32 || (unit >= 9 && unit <= 13) || (unit > 127 && /\s/.test(code[i]!))) {
      i++
      continue
    }
    const ch = code[i]

    if (ch === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i)
      const next = end === -1 ? code.length : end
      mask(i, next, ' '.repeat(next - i))
      i = next
      continue
    }

    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2)
      if (end === -1) {
        if (completion) completion.complete = false
        mask(i, code.length, blankLiteralRange(code, i, code.length))
        i = code.length
      }
      else {
        mask(i, end + 2, `${blankLiteralRange(code, i, end)}  `)
        i = end + 2
      }
      continue
    }

    if (unit === 34 || unit === 39) {
      const start = i
      i++
      let hasNewlineOrEscape = false
      while (i < code.length) {
        const c = code.charCodeAt(i)
        if (c === unit)
          break
        if (c === 92 || c === 10) {
          hasNewlineOrEscape = true
          break
        }
        i++
      }
      if (!hasNewlineOrEscape) {
        if (i < code.length && code.charCodeAt(i) === unit) {
          i++
          const len = i - start
          mask(start, i, bindingBoundaries ? `${' '.repeat(len - 1)}$` : ' '.repeat(len))
        }
        else {
          if (completion) completion.complete = false
          mask(start, i, ' '.repeat(i - start))
        }
      }
      else {
        let replacement = ' '.repeat(i - start)
        while (i < code.length && code.charCodeAt(i) !== unit) {
          if (code.charCodeAt(i) === 92) {
            if (i + 1 < code.length) {
              replacement += '  '
              i += 2
            }
            else {
              replacement += ' '
              i += 1
            }
            continue
          }
          const runStart = i
          while (i < code.length) {
            const c = code.charCodeAt(i)
            if (c === unit || c === 92)
              break
            i++
          }
          replacement += blankLiteralRange(code, runStart, i)
        }
        if (i < code.length && code.charCodeAt(i) === unit) {
          replacement += bindingBoundaries ? '$' : ' '
          i++
        }
        else if (completion) {
          completion.complete = false
        }
        mask(start, i, replacement)
      }
      lastSig = LITERAL_END
      lastWordStart = -1
      continue
    }

    if (ch === '/') {
      const lastWord = lastWordStart >= 0
        ? code.slice(lastWordStart, lastWordEnd)
        : lastWordStart === -2
          ? '_'
          : ''
      if (startsRegex(lastSig, lastWord)) {
        const end = regexEnd(code, i)
        if (end !== -1) {
          // Keep the slashes so the token is still visibly there; blank the body.
          mask(i, end, `/${' '.repeat(end - i - 2)}/`)
          i = end
          lastSig = LITERAL_END
          lastWordStart = -1
          continue
        }
      }
    }

    if (ch === '`') {
      const start = i
      let replacement = bindingBoundaries ? '(' : ' '
      i++
      while (i < code.length && code[i] !== '`') {
        if (code[i] === '\\') {
          replacement += '  '
          i += 2
          continue
        }
        // `${` … `}` is code. Recurse so a nested literal or comment inside the
        // interpolation is blanked by the same rules.
        if (code[i] === '$' && code[i + 1] === '{') {
          const bodyStart = i + 2
          const bodyEnd = findInterpolationEnd(code, bodyStart)
          if (bodyEnd === code.length && completion) completion.complete = false
          replacement += bindingBoundaries ? ' {' : '  '
          replacement += stripLiterals(code.slice(bodyStart, bodyEnd), bindingBoundaries, completion)
          if (bodyEnd < code.length)
            replacement += bindingBoundaries ? '}' : ' '
          i = bodyEnd + 1
          continue
        }
        // Include an ordinary dollar sign in the next blank run.
        const runStart = i
        i++
        while (i < code.length) {
          const c = code.charCodeAt(i)
          if (c === 92 || c === 96 || c === 36)
            break
          i++
        }
        replacement += blankLiteralRange(code, runStart, i)
      }
      if (code[i] !== '`' && completion) completion.complete = false
      replacement += bindingBoundaries ? ')' : ' '
      i++
      mask(start, i, replacement)
      lastSig = LITERAL_END
      lastWordStart = -1
      continue
    }

    if (ch === '(') {
      const word = lastWordStart >= 0 ? code.slice(lastWordStart, lastWordEnd) : ''
      parenIsControl.push(CONTROL_PAREN_KEYWORD.has(word))
    }
    else if (ch === ')') {
      if (parenIsControl.pop()) {
        i++
        lastSig = CONTROL_PAREN_END
        lastWordStart = -1
        continue
      }
    }

    i++
    lastSig = ch
    lastWordStart = -1
  }

  if (parts.length === 0) return code
  if (copiedThrough < code.length) parts.push(code.slice(copiedThrough))
  return parts.join('')
}

/** Mask a whole literal span without slicing when no newline is present (#1945). */
function blankLiteralRange(code: string, start: number, end: number): string {
  const nl = code.indexOf('\n', start)
  if (nl === -1 || nl >= end)
    return ' '.repeat(end - start)
  let out = ''
  let pos = start
  let nextNl = nl
  while (nextNl !== -1 && nextNl < end) {
    if (nextNl > pos)
      out += ' '.repeat(nextNl - pos)
    out += '\n'
    pos = nextNl + 1
    nextNl = code.indexOf('\n', pos)
  }
  if (pos < end)
    out += ' '.repeat(end - pos)
  return out
}

/**
 * Bracket nesting at each index of already-stripped source, so a declaration
 * can be told apart from one nested inside a function, block or loop head.
 * Parens and square brackets count too: `for (const x of rows)` is scoped to
 * the loop, not the file.
 *
 * `balanced` is false when the brackets do not close out cleanly -- they go
 * negative, or end above zero. stripCommentsAndLiterals now blanks regex
 * literals, but a `/` it misreads (division taken for a regex or the reverse)
 * can still leave a stray bracket, and every depth after it is then off by
 * one. A caller must not trust `depths` then, and should fall back to
 * whatever it did before it knew about nesting: acting on a wrong depth can
 * hide a real top-level binding, which is worse than the bug depth fixes.
 *
 * Shared by the payload bridge (#1953) and the bundler's export scan (#1959),
 * which asked the same question with the same blind spot.
 */
export function bracketDepths(stripped: string): { depths: Uint16Array, balanced: boolean } {
  const depths = new Uint16Array(stripped.length)
  let depth = 0
  let balanced = true
  for (let i = 0; i < stripped.length; i++) {
    const char = stripped[i]
    if (char === ')' || char === ']' || char === '}') {
      if (depth === 0)
        balanced = false
      else
        depth--
    }
    depths[i] = depth
    if (char === '(' || char === '[' || char === '{')
      depth++
  }
  return { depths, balanced: balanced && depth === 0 }
}
