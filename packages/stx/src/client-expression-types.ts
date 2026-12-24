/**
 * Removes TypeScript syntax from the expressions a page hands to the browser
 * (stacksjs/stx#2360).
 *
 * `<script client>` is transpiled, but the runtime evaluates a `{{ }}`, a
 * `:for` or an `@click` from its own text. `stx typecheck` accepts
 * `rows.filter((r: Row) => r.paid)` there, and the browser answered it with a
 * SyntaxError: empty text, and a loop with no rows.
 *
 * An expression that is already JavaScript keeps every byte. Only one the
 * browser would refuse, and that is valid TypeScript, is rewritten.
 */
import { classifyAttribute } from './binding-manifest'
import { decodeAttributeEntities } from './component-processing'
import { parseLoopExpression } from './signal-processing'
import { getSharedTranspiler } from './utils'

/** Syntax only TypeScript has, or that both languages share: a reason to look closer, never a verdict. */
const TYPE_HINT = /:|\b(?:as|satisfies)\s|![\s.[),;]|!$|\w<[^<>]+>\(/
/** `pick<Row>(x)` parses as JavaScript too, as two comparisons, which is never what a typed template means. */
const GENERIC_CALL = /\b[\w$]+<\s*[A-Za-z_$][\w$.]*(?:\s*\[\s*\])*(?:\s*[|&,]\s*[A-Za-z_$][\w$.]*(?:\s*\[\s*\])*)*\s*>\(/

const MAX_ERASED = 1024
const erased = new Map<string, string>()

function isJavaScript(code: string, statements: boolean): boolean {
  try {
    // Parsed, never called.
    // eslint-disable-next-line no-new, no-new-func
    new Function(statements ? `return async () => {${code}\n}` : `return async () => (${code}\n)`)
    return true
  }
  catch {
    return false
  }
}

/** `code` as the browser can run it: unchanged when it already is JavaScript, or is not TypeScript either. */
export function eraseExpressionTypes(code: string, statements = false): string {
  if (!TYPE_HINT.test(code))
    return code
  const key = `${statements ? 's' : 'e'}${code}`
  const known = erased.get(key)
  if (known !== undefined)
    return known

  let result = code
  if (GENERIC_CALL.test(code) || !isJavaScript(code, statements)) {
    try {
      const transpiler = getSharedTranspiler({ loader: 'ts', target: 'browser', deadCodeElimination: false })
      const js = transpiler.transformSync(statements ? `export default async () => {${code}\n}` : `export default async () => (${code}\n)`).trim()
      let body = statements
        ? js.slice(js.indexOf('{') + 1, js.lastIndexOf('}')).trim()
        : js.slice(js.indexOf('=>') + 2).replace(/;$/, '').trim()
      // `:class="{ on: x }"` stays an object literal: the parentheses only keep an arrow from reading it as a block.
      if (code.trimStart().startsWith('{') && body.startsWith('({') && body.endsWith('})'))
        body = body.slice(1, -1)
      if (body && isJavaScript(body, statements))
        result = /;\s*$/.test(code) ? body : body.replace(/;$/, '')
    }
    catch {
      // Not TypeScript either: the runtime reports the expression as the author wrote it.
    }
  }

  if (erased.size >= MAX_ERASED)
    erased.clear()
  erased.set(key, result)
  return result
}

const SCRIPT_OR_STYLE = /<(script|style)\b[\s\S]*?<\/\1\s*>/gi
/** A tag with attributes, or a `{{ }}` in text. One pattern, so a placeholder inside an attribute is never read as text. */
const TAG_OR_INTERPOLATION = /<[a-z][\w-]*(?:\s+[^\s"'=<>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)+\s*\/?>|\{\{(?!\{)[\s\S]+?\}\}/gi
const ATTRIBUTE = /([^\s"'=<>/]+)(\s*=\s*)("[^"]*"|'[^']*')/g
const INTERPOLATION = /\{\{(?!\{)([\s\S]+?)\}\}/g

const encodeAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const encodeText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;')

function eraseBinding(name: string, value: string): string {
  const kind = classifyAttribute(name)
  if (!kind || kind === 'ref')
    return value
  if (kind === 'event')
    return eraseExpressionTypes(value, true)
  if (kind !== 'for')
    return eraseExpressionTypes(value)
  const { iterable } = parseLoopExpression(value)
  const js = iterable && eraseExpressionTypes(iterable)
  return !js || js === iterable ? value : value.replace(iterable, () => js)
}

/** `{{ code }}` with its types removed, or as it was. */
function eraseInterpolation(interpolation: string, encode: (value: string) => string): string {
  const code = decodeAttributeEntities(interpolation.slice(2, -2)).trim()
  const js = eraseExpressionTypes(code)
  return js === code ? interpolation : `{{ ${encode(js)} }}`
}

function eraseMarkup(markup: string): string {
  return markup.replace(TAG_OR_INTERPOLATION, (match) => {
    if (!TYPE_HINT.test(match))
      return match
    if (match.startsWith('{{'))
      return eraseInterpolation(match, encodeText)
    return match.replace(ATTRIBUTE, (attribute, name: string, equals: string, quoted: string) => {
      if (classifyAttribute(name)) {
        const value = decodeAttributeEntities(quoted.slice(1, -1))
        const js = eraseBinding(name, value)
        return js === value ? attribute : `${name}${equals}"${encodeAttribute(js)}"`
      }
      if (!quoted.includes('{{'))
        return attribute
      const quote = quoted[0]!
      const encode = (value: string): string => quote === '"' ? encodeAttribute(value) : value.replace(/&/g, '&amp;').replace(/'/g, '&#39;')
      return `${name}${equals}${quoted.replace(INTERPOLATION, placeholder => eraseInterpolation(placeholder, encode))}`
    })
  })
}

/** The page with its client expressions as JavaScript. Scripts and styles are left alone. */
export function eraseClientExpressionTypes(html: string): string {
  let out = ''
  let from = 0
  for (const block of html.matchAll(SCRIPT_OR_STYLE)) {
    out += eraseMarkup(html.slice(from, block.index)) + block[0]
    from = block.index + block[0].length
  }
  return from === 0 ? eraseMarkup(html) : out + eraseMarkup(html.slice(from))
}
