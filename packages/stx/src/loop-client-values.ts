/**
 * A server loop's variables, handed to the browser expressions that read them.
 *
 * A loop over server data is unrolled on the server: `:for="role in roles"`
 * over a `<script server>` list becomes one element per role, and every
 * binding the server can evaluate becomes plain markup. What is left in a row
 * is what only the browser can evaluate, because it reads a signal or calls a
 * function the client script declares:
 *
 *   <option :for="role in roles" :selected="picked() === role">{{ label(role) }}</option>
 *
 * Those expressions used to reach the browser unchanged, where `role` has
 * never existed. Nothing was reported at build time; the runtime logged an
 * attribute error per row and the binding did nothing, so a checkbox list
 * rendered and could not be ticked, and a select showed blank options.
 *
 * Each row was rendered with the value in hand, so it is written into the
 * expression: the row for `'admin'` ships `:selected="picked() === 'admin'"`.
 * A member path is resolved as far as it is data (`row.owner.name` becomes
 * the name, not the whole row). A value with no literal form (a function, a
 * class instance, a cycle) is left alone and reported, as is an expression
 * that rebinds the name itself.
 */

import { rendersAsElement } from './component-tags'
import { loopBoundNames, parseLoopBinding } from './loop-binding'

const IDENT_START = /[A-Za-z_$]/
const IDENT_PART = /[\w$]/
const LOOP_ATTR_NAMES = new Set([':for', '@for', 'x-for', 'v-for'])
const REACTIVE_ATTR = /(\s)((?::|@|x-|v-)[\w.:-]+)(\s*=\s*)"([^"]*)"/g
const TEXT_BINDING = /\{\{([\s\S]*?)\}\}|\{!!([\s\S]*?)!!\}/g
const RAW_BLOCK = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
/** Characters a string literal may carry as themselves, in markup and in an attribute alike. */
const PLAIN_CHAR = /[\w ./:@#,-]/

const warned = new Set<string>()

/** Clears the once-per-expression warning memory; for tests. */
export function resetLoopClientValueWarnings(): void {
  warned.clear()
}

function isPlainData(value: unknown, depth = 0, seen: Set<object> = new Set()): boolean {
  if (value === null)
    return true
  const type = typeof value
  if (type === 'string' || type === 'boolean')
    return true
  if (type === 'number')
    return Number.isFinite(value as number)
  if (type !== 'object' || depth > 12)
    return false
  const object = value as object
  if (seen.has(object))
    return false
  seen.add(object)
  let plain: boolean
  if (Array.isArray(object)) {
    plain = object.every(entry => isPlainData(entry, depth + 1, seen))
  }
  else {
    const proto = Object.getPrototypeOf(object)
    plain = (proto === Object.prototype || proto === null)
      && Object.values(object).every(entry => isPlainData(entry, depth + 1, seen))
  }
  seen.delete(object)
  return plain
}

function stringLiteral(text: string): string {
  let out = '\''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    out += PLAIN_CHAR.test(ch) ? ch : `\\u${text.charCodeAt(i).toString(16).padStart(4, '0')}`
  }
  return `${out}'`
}

/**
 * `value` as a JavaScript expression that is safe inside a double-quoted
 * attribute and inside `{{ }}`: it holds no quote mark but `'`, and no `<`,
 * `&`, `{` or `}`. Null when the value has no literal form.
 */
export function clientLiteral(value: unknown): string | null {
  if (value === undefined)
    return 'undefined'
  if (!isPlainData(value))
    return null
  if (value === null || typeof value === 'boolean')
    return String(value)
  if (typeof value === 'number')
    return value < 0 || Object.is(value, -0) ? `(${String(value)})` : String(value)
  if (typeof value === 'string')
    return stringLiteral(value)
  return `JSON.parse(${stringLiteral(JSON.stringify(value))})`
}

function skipSpace(source: string, from: number): number {
  let i = from
  while (i < source.length && /\s/.test(source[i]))
    i++
  return i
}

/** Whether `expression` declares one of `names` itself: a parameter, a `function`, a declaration. */
function rebinds(expression: string, names: ReadonlySet<string>): boolean {
  if (/\bfunction\b|\b(?:let|const|var|catch)\b/.test(expression))
    return true
  for (const match of expression.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const name of match[1].match(/[A-Za-z_$][\w$]*/g) ?? []) {
      if (names.has(name))
        return true
    }
  }
  return false
}

/**
 * `expression` with every read of a name in `bound` replaced by its value.
 * The same text when it reads none; null when it cannot be done faithfully.
 */
export function inlineLoopValues(expression: string, bound: ReadonlyMap<string, unknown>): string | null {
  const names = new Set(bound.keys())
  let reads = false
  for (const name of names) {
    if (expression.includes(name)) {
      reads = true
      break
    }
  }
  if (!reads)
    return expression

  let checkedRebinding = false
  let out = ''
  let i = 0
  /** Last character written that is not whitespace, and the one before it. */
  let prev = ''
  let prevPrev = ''
  const brackets: string[] = []
  const write = (text: string): void => {
    out += text
    for (let k = 0; k < text.length; k++) {
      if (!/\s/.test(text[k])) {
        prevPrev = prev
        prev = text[k]
      }
    }
  }

  while (i < expression.length) {
    const ch = expression[i]

    if (ch === '\'' || ch === '"') {
      let j = i + 1
      while (j < expression.length && expression[j] !== ch)
        j += expression[j] === '\\' ? 2 : 1
      write(expression.slice(i, j + 1))
      i = j + 1
      continue
    }

    if (ch === '`') {
      // The text of a template literal is copied; each `${ }` hole is code.
      let j = i + 1
      let text = '`'
      while (j < expression.length && expression[j] !== '`') {
        if (expression[j] === '\\') {
          text += expression.slice(j, j + 2)
          j += 2
          continue
        }
        if (expression[j] === '$' && expression[j + 1] === '{') {
          let depth = 1
          let k = j + 2
          while (k < expression.length && depth > 0) {
            if (expression[k] === '{')
              depth++
            else if (expression[k] === '}')
              depth--
            k++
          }
          const hole = inlineLoopValues(expression.slice(j + 2, k - 1), bound)
          if (hole === null)
            return null
          text += `\${${hole}}`
          j = k
          continue
        }
        text += expression[j]
        j++
      }
      write(`${text}\``)
      i = j + 1
      continue
    }

    if (IDENT_START.test(ch)) {
      let j = i + 1
      while (j < expression.length && IDENT_PART.test(expression[j]))
        j++
      const name = expression.slice(i, j)
      const isProperty = prev === '.' && prevPrev !== '.'
      if (isProperty || !bound.has(name)) {
        write(name)
        i = j
        continue
      }

      const next = skipSpace(expression, j)
      const after = expression.slice(next, next + 3)
      const inObject = brackets[brackets.length - 1] === '{'
      const atEntryStart = inObject && (prev === '{' || prev === ',')

      // An object key is a name, not a read.
      if (atEntryStart && after[0] === ':') {
        write(name)
        i = j
        continue
      }
      // The expression writes to the name, or declares it: not ours to rewrite.
      if (after.startsWith('=>') || /^(?:=(?!=)|\+\+|--|[-+*/%&|^]=|\*\*=|<<=|>>=|&&=|\|\|=|\?\?=)/.test(after))
        return null
      if (!checkedRebinding) {
        if (rebinds(expression, names))
          return null
        checkedRebinding = true
      }

      // Follow a member path while it is data, so a row gives up one field
      // rather than its whole self.
      let value = bound.get(name)
      let end = j
      for (;;) {
        const member = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(expression.slice(end))
        if (!member || value === null || typeof value !== 'object')
          break
        const key = member[1]
        if (!Object.prototype.hasOwnProperty.call(value, key))
          break
        const tail = skipSpace(expression, end + member[0].length)
        // A call on the last name is a method of what precedes it.
        if (expression[tail] === '(' || expression[tail] === '`')
          break
        if (/^(?:=(?!=)|\+\+|--)/.test(expression.slice(tail, tail + 2)))
          return null
        value = (value as Record<string, unknown>)[key]
        end += member[0].length
      }

      const literal = clientLiteral(value)
      if (literal === null)
        return null
      const shorthand = atEntryStart && end === j && (after[0] === ',' || after[0] === '}')
      write(shorthand ? `${name}: ${literal}` : literal)
      i = end
      continue
    }

    if (ch === '(' || ch === '[') {
      brackets.push(ch)
    }
    else if (ch === '{') {
      // After `=>` or `)` a brace opens statements, not an object.
      brackets.push(prev === '>' || prev === ')' ? 'block' : '{')
    }
    else if (ch === ')' || ch === ']' || ch === '}') {
      brackets.pop()
    }
    write(ch)
    i++
  }

  return out
}

function decodeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function encodeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

function warn(filePath: string | undefined, expression: string, names: Iterable<string>): void {
  const key = `${filePath ?? ''}\u0000${expression.trim()}`
  if (warned.has(key))
    return
  warned.add(key)
  console.warn(
    `[stx] ${filePath ? `${filePath}: ` : ''}"${expression.trim()}" is evaluated in the browser but reads a server loop variable (${[...names].join(', ')}) whose value cannot be written into it: `
    + 'the value is not plain data, or the expression assigns or redeclares the name. '
    + 'The binding will not work. Loop over a client-side list instead, or pass plain data.',
  )
}

/**
 * One rendered row of a server loop, with the loop's values written into the
 * browser expressions that still read them.
 *
 * `html` has been through every server pass for this row, so an expression
 * that still names a loop variable is one the server left for the browser.
 */
export function bindLoopValuesForClient(html: string, values: Record<string, unknown>, filePath?: string): string {
  const bound = new Map<string, unknown>()
  for (const name of Object.keys(values)) {
    if (html.includes(name))
      bound.set(name, values[name])
  }
  if (bound.size === 0)
    return html
  if (!html.includes('{{') && !html.includes('{!!') && !/\s(?::|@|x-|v-)[\w.:-]+\s*=\s*"/.test(html))
    return html

  // A browser loop inside the row that binds the same name owns it from there.
  for (const match of html.matchAll(REACTIVE_ATTR)) {
    if (!LOOP_ATTR_NAMES.has(match[2]))
      continue
    for (const name of loopBoundNames(decodeAttribute(match[4])))
      bound.delete(name)
  }
  if (bound.size === 0)
    return html

  const rewrite = (expression: string): string => {
    const result = inlineLoopValues(expression, bound)
    if (result === null) {
      warn(filePath, expression, [...bound.keys()].filter(name => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(expression)))
      return expression
    }
    return result
  }

  const rewriteMarkup = (markup: string): string => markup
    .replace(REACTIVE_ATTR, (whole, space: string, name: string, equals: string, value: string) => {
      const encoded = value.includes('&')
      const source = encoded ? decodeAttribute(value) : value
      let next: string
      if (LOOP_ATTR_NAMES.has(name)) {
        // Only the list a browser loop walks is an expression; its own
        // binding is a declaration.
        const parsed = parseLoopBinding(source)
        if (!parsed)
          return whole
        const list = rewrite(parsed.arrayExpr)
        if (list === parsed.arrayExpr)
          return whole
        next = source.includes(' as ') ? `${list} as ${parsed.itemVar}` : source.replace(/(\s+in\s+)[\s\S]+$/, (_, keyword: string) => `${keyword}${list}`)
      }
      else {
        next = rewrite(source)
      }
      if (next === source)
        return whole
      return `${space}${name}${equals}"${encoded ? encodeAttribute(next) : next}"`
    })
    .replace(TEXT_BINDING, (whole, escaped: string | undefined, raw: string | undefined) => {
      const source = escaped ?? raw ?? ''
      const next = rewrite(source)
      if (next === source)
        return whole
      return escaped !== undefined ? `{{${next}}}` : `{!!${next}!!}`
    })

  // Script and style text is not markup: leave it byte for byte.
  let out = ''
  let cursor = 0
  for (const block of html.matchAll(RAW_BLOCK)) {
    out += rewriteMarkup(html.slice(cursor, block.index)) + block[0]
    cursor = block.index! + block[0].length
  }
  return out + rewriteMarkup(html.slice(cursor))
}

const OPEN_TAG = /<([A-Z][\w:-]*)((?:\s+[^\s"'<>=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*)\s*\/?>/gi
const ENCODED_PROP = /\s__stx_([\w:-]+)="([A-Z0-9+/=]*)"/gi

/**
 * Give a row's plain elements the attributes their bindings evaluated to.
 *
 * A binding the server can evaluate inside a loop (`:value="role"`) is written
 * as `__stx_value="<base64 JSON>"`, the form a component reads its props from.
 * Only components read it. On an element that reaches the page as itself the
 * marker was the end of the road: `<option __stx_value="...">` has no value,
 * so a select over a server list submitted its options' labels. Here such an
 * element gets the attribute itself. A text, number or bigint is its value;
 * `true` is the bare attribute and `false`, `null` nothing, except on `aria-*`
 * and `data-*`, whose "true" and "false" are values. Anything else (a list,
 * an object) has no attribute form and is left for whatever reads the marker.
 */
export function settleElementAttributes(html: string): string {
  if (!html.includes('__stx_'))
    return html
  const settle = (markup: string): string => markup.replace(OPEN_TAG, (tag, name: string, attributes: string) => {
    if (!attributes.includes('__stx_') || !rendersAsElement(name))
      return tag
    const settled = attributes.replace(ENCODED_PROP, (whole, attribute: string, encoded: string) => {
      let value: unknown
      try {
        value = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
      }
      catch {
        return whole
      }
      const literal = /^(?:aria-|data-)/i.test(attribute)
      if (typeof value === 'boolean' && !literal)
        return value ? ` ${attribute}` : ''
      if (value === null)
        return ''
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
        return whole
      return ` ${attribute}="${String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`
    })
    return settled === attributes ? tag : tag.replace(attributes, () => settled)
  })
  let out = ''
  let cursor = 0
  for (const block of html.matchAll(RAW_BLOCK)) {
    out += settle(html.slice(cursor, block.index)) + block[0]
    cursor = block.index! + block[0].length
  }
  return out + settle(html.slice(cursor))
}
