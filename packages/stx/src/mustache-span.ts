/**
 * The index of the `}` that starts the `}}` closing a mustache span opened at
 * `openIndex` (the index of its first `{`), or -1 when nothing closes it.
 *
 * Not to be confused with strip-literals' findInterpolationEnd, which closes a
 * JS `${ ... }` interpolation on a single brace.
 *
 * Braces inside the expression are counted and string literals are skipped, so
 * the span is read whole. The matchers here were `/\{\{([\s\S]*?)\}\}/`, which
 * is lazy and knows neither, so ONE level of object nesting ended the
 * expression early:
 *
 *   {{ JSON.stringify({a:1}) }}      worked
 *   {{ JSON.stringify({a:{b:1}}) }}  became `JSON.stringify({a:{b:1`
 *
 * The truncated expression failed to evaluate, which yields empty, and the rest
 * of it leaked as literal text -- pages shipped `) }}` where a value belonged,
 * including inside attribute values, with no error and no warning. A `}}` in a
 * string (`{{ "a}}b" }}`) ended it early the same way.
 */
export function findMustacheEnd(input: string, openIndex: number, braces: number = 2): number {
  let depth = 0
  let quote = 0
  const len = input.length

  for (let i = openIndex + braces; i < len; i++) {
    const code = input.charCodeAt(i)

    if (quote !== 0) {
      if (code === 92) { // \
        i++
        continue
      }
      if (code === quote)
        quote = 0
      continue
    }

    if (code === 34 || code === 39 || code === 96) { // ", ', `
      quote = code
      continue
    }
    if (code === 123) { // {
      depth++
      continue
    }
    if (code === 125) { // }
      if (depth > 0) {
        depth--
        continue
      }
      let run = 1
      while (i + run < len && input.charCodeAt(i + run) === 125) run++
      if (run >= braces)
        return i
    }
  }

  return -1
}

