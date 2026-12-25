/**
 * Reads markup the way a browser's HTML tokenizer does.
 *
 * The sanitizer has to agree with the browser about where a tag starts, where
 * it ends and what its attributes are. Anything the two read differently is a
 * way through, so these functions follow the WHATWG tokenizer states, including
 * what they do with malformed input, rather than describing well-formed HTML.
 */

export interface AttributeToken {
  /** Name as written */
  name: string
  /** Value as written, entities not decoded. `null` when there was no `=` */
  value: string | null
}

export interface TagToken {
  /** Index just past the closing `>` */
  end: number
  /** Tag name as written */
  name: string
  attributes: AttributeToken[]
}

export interface CommentToken {
  /** Index just past the end of the comment */
  end: number
  content: string
}

const TAB = 9
const LF = 10
const FF = 12
const CR = 13
const SPACE = 32
const BANG = 33
const DOUBLE_QUOTE = 34
const SINGLE_QUOTE = 39
const DASH = 45
const SLASH = 47
const EQUALS = 61
const GT = 62
const QUESTION = 63

const COMMENT_END_REGEX = /--!?>/g
const TAG_OPENER_REGEX = /<(?![\s\d=])/g

function isSpace(code: number): boolean {
  return code === SPACE || code === LF || code === TAB || code === CR || code === FF
}

export function isLetter(code: number): boolean {
  const lower = code | 32
  return lower >= 97 && lower <= 122
}

/** `<!`, `<?` and `</` followed by a non-letter: a browser reads a comment up to the next `>` */
export function opensBogusComment(html: string, start: number): boolean {
  const code = html.charCodeAt(start + 1)
  return code === BANG || code === QUESTION
    || (code === SLASH && start + 2 < html.length && !isLetter(html.charCodeAt(start + 2)))
}

/**
 * Whether the `<` at this index can be kept as it is. Only when the character
 * after it, which stays next to it in the output, rules out a tag: `1 < 2`.
 * At the end of the input it cannot be known what will follow.
 */
export function isHarmlessLessThan(html: string, index: number): boolean {
  const code = html.charCodeAt(index + 1)
  return isSpace(code) || code === EQUALS || (code >= 48 && code <= 57)
}

/** Escape every `<` that could open a tag, a closing tag or a comment */
export function escapeTagOpeners(text: string): string {
  return text.includes('<') ? text.replace(TAG_OPENER_REGEX, '&lt;') : text
}

/**
 * Read the tag that starts at `start`. The name must begin with a letter.
 * Returns null when the input ends before the tag does.
 */
export function readTag(html: string, start: number, closing: boolean): TagToken | null {
  const length = html.length
  const nameStart = start + (closing ? 2 : 1)
  let pos = nameStart
  let code = 0

  while (pos < length) {
    code = html.charCodeAt(pos)
    if (code === GT || code === SLASH || isSpace(code))
      break
    pos++
  }

  const name = html.slice(nameStart, pos)
  const attributes: AttributeToken[] = []

  while (pos < length) {
    code = html.charCodeAt(pos)
    if (code === GT)
      return { end: pos + 1, name, attributes }
    if (code === SLASH || isSpace(code)) {
      pos++
      continue
    }

    // Attribute name. Quotes and `<` are ordinary characters here, and so is a
    // leading `=`: a browser reports them and carries on.
    const attrStart = pos++
    while (pos < length) {
      code = html.charCodeAt(pos)
      if (code === EQUALS || code === GT || code === SLASH || isSpace(code))
        break
      pos++
    }
    const attrName = html.slice(attrStart, pos)

    while (pos < length && isSpace(html.charCodeAt(pos)))
      pos++
    if (html.charCodeAt(pos) !== EQUALS) {
      attributes.push({ name: attrName, value: null })
      continue
    }

    pos++
    while (pos < length && isSpace(html.charCodeAt(pos)))
      pos++

    code = html.charCodeAt(pos)
    if (code === DOUBLE_QUOTE || code === SINGLE_QUOTE) {
      const close = html.indexOf(code === DOUBLE_QUOTE ? '"' : '\'', pos + 1)
      if (close === -1)
        return null
      attributes.push({ name: attrName, value: html.slice(pos + 1, close) })
      pos = close + 1
      continue
    }

    const valueStart = pos
    while (pos < length) {
      code = html.charCodeAt(pos)
      if (code === GT || isSpace(code))
        break
      pos++
    }
    attributes.push({ name: attrName, value: html.slice(valueStart, pos) })
  }

  return null
}

/**
 * Read the comment whose `<!--` is at `start`. `<!-->` and `<!--->` are whole
 * comments and `--!>` ends one, as in a browser. Null when it never ends.
 */
export function readComment(html: string, start: number): CommentToken | null {
  const contentStart = start + 4
  const first = html.charCodeAt(contentStart)
  if (first === GT)
    return { end: contentStart + 1, content: '' }
  if (first === DASH && html.charCodeAt(contentStart + 1) === GT)
    return { end: contentStart + 2, content: '' }

  COMMENT_END_REGEX.lastIndex = contentStart
  const match = COMMENT_END_REGEX.exec(html)
  return match === null
    ? null
    : { end: match.index + match[0].length, content: html.slice(contentStart, match.index) }
}
