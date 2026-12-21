/**
 * Stylesheets in `publicDir`, served without their comments and spare
 * whitespace in production.
 *
 * A hand-written stylesheet in `public/` is served byte for byte, and it is
 * written to be read: comments explaining each rule, one declaration a line.
 * A 207 KB storefront sheet was 32 KB on the wire under Brotli and 21 KB
 * without its comments and indentation, on every first visit. The source is
 * the right place for those comments, so the server takes them out instead.
 *
 * Deliberately a compactor, not an optimiser: it removes comments and
 * whitespace a stylesheet cannot depend on, and changes nothing else. No
 * colour or unit rewriting, no quoting changes, no rule merging, nothing
 * whose safety depends on which browsers visit. Strings and unquoted `url()`
 * contents are copied as they are. Whitespace is dropped only next to `{`,
 * `}`, `;` and `,`, and before `)`, where CSS never reads it; everywhere else
 * a run becomes one space, so a descendant combinator (`:is(.a) .b`), a
 * media query's `and (`, and `calc(1px + 2px)` keep the space they need.
 */

const DROPS_SPACE_AROUND = new Set(['{', '}', ';', ','])
const WHITESPACE = new Set([' ', '\n', '\t', '\r', '\f'])

export function compactCss(css: string): string {
  let out = ''
  let pendingSpace = false
  let index = 0
  const length = css.length

  const emit = (text: string): void => {
    if (pendingSpace && out) {
      const before = out[out.length - 1]!
      const after = text[0]!
      if (!DROPS_SPACE_AROUND.has(before) && !DROPS_SPACE_AROUND.has(after) && after !== ')')
        out += ' '
    }
    pendingSpace = false
    out += text
  }

  while (index < length) {
    const char = css[index]!

    // A comment is not whitespace: `.a/**/.b` is the compound `.a.b`.
    if (char === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2)
      index = end === -1 ? length : end + 2
      continue
    }

    if (char === '"' || char === '\'') {
      let end = index + 1
      while (end < length && css[end] !== char && css[end] !== '\n') {
        if (css[end] === '\\')
          end++
        end++
      }
      emit(css.slice(index, end + 1))
      index = end + 1
      continue
    }

    // An unquoted url() may hold `/*` or `//` (a data URI): copy it whole.
    if ((char === 'u' || char === 'U') && (pendingSpace || !/[\w-]/.test(out[out.length - 1] ?? ''))
      && /^url\(\s*[^\s'")]/i.test(css.slice(index, index + 64))) {
      const close = css.indexOf(')', index)
      const end = close === -1 ? length : close + 1
      emit(css.slice(index, end))
      index = end
      continue
    }

    if (WHITESPACE.has(char)) {
      pendingSpace = true
      index++
      continue
    }

    // The last declaration in a block needs no semicolon.
    if (char === '}' && out.endsWith(';'))
      out = out.slice(0, -1)
    emit(char)
    index++
  }

  return out
}

const compacted = new Map<string, { stamp: string, body: string }>()

/**
 * The compacted text of a public stylesheet, computed once per file version
 * (path, size and modification time), so a deploy that replaces the file is
 * seen on the next request and an unchanged file costs nothing after the first.
 */
export async function compactedPublicCss(path: string, stat: { size: number, mtimeMs: number }): Promise<string> {
  const stamp = `${stat.size}:${stat.mtimeMs}`
  const cached = compacted.get(path)
  if (cached?.stamp === stamp)
    return cached.body

  const body = compactCss(await Bun.file(path).text())
  compacted.set(path, { stamp, body })
  return body
}
