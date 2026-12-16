/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Miscellaneous directive processing module for STX templates.
 *
 * Contains processors for @json, @once, ref attributes, and
 * the x-cloak utility for unresolved expressions.
 */
import { errorLogger } from './error-handling'
import { mightContainOwnTextMustache, scanAtElementPosition, skipLeadingHtmlTrivia } from './html-masking'
import { createSafeFunction, isExpressionSafe } from './safe-evaluator'
import { contentKey, renderMemo } from './render-memo'

/**
 * Process @json directive to output JSON
 */
export function processJsonDirective(template: string, context: Record<string, any>): string {
  if (!template.includes('@json'))
    return template
  // Handle @json(data) and @json(data, pretty) directives using balanced paren matching
  let result = template
  const jsonPat = /@json\s*\(/g
  let jsonMatch: RegExpExecArray | null

  while ((jsonMatch = jsonPat.exec(result)) !== null) {
    const start = jsonMatch.index
    const openParen = start + jsonMatch[0].length - 1
    // Find balanced closing paren
    let depth = 1
    let pos = openParen + 1
    let inStr: string | null = null
    let esc = false
    while (pos < result.length && depth > 0) {
      const c = result[pos]
      if (esc) { esc = false; pos++; continue }
      if (c === '\\' && inStr) { esc = true; pos++; continue }
      if (inStr) { if (c === inStr) inStr = null; pos++; continue }
      if (c === '"' || c === '\'' || c === '`') { inStr = c; pos++; continue }
      if (c === '(') depth++
      else if (c === ')') { depth--; if (depth === 0) break }
      pos++
    }
    if (depth !== 0) break

    const innerArgs = result.substring(openParen + 1, pos).trim()
    const fullMatch = result.substring(start, pos + 1)

    // Split args: find top-level comma separating data from pretty flag
    let commaIdx = -1
    let argDepth = 0
    let argStr: string | null = null
    let argEsc = false
    for (let ai = 0; ai < innerArgs.length; ai++) {
      const ac = innerArgs[ai]
      if (argEsc) { argEsc = false; continue }
      if (ac === '\\' && argStr) { argEsc = true; continue }
      if (argStr) { if (ac === argStr) argStr = null; continue }
      if (ac === '"' || ac === '\'' || ac === '`') { argStr = ac; continue }
      if (ac === '(' || ac === '[' || ac === '{') argDepth++
      else if (ac === ')' || ac === ']' || ac === '}') argDepth--
      if (ac === ',' && argDepth === 0) { commaIdx = ai; break }
    }

    const dataPath = commaIdx >= 0 ? innerArgs.substring(0, commaIdx).trim() : innerArgs
    const pretty = commaIdx >= 0 ? innerArgs.substring(commaIdx + 1).trim() : undefined

    try {
      const trimmedPath = dataPath.trim()
      let data: unknown
      if (isExpressionSafe(trimmedPath)) {
        const evalFn = createSafeFunction(trimmedPath, Object.keys(context))
        data = evalFn(...Object.values(context))
      }
else {
        data = undefined
      }

      let json: string
      if (pretty === 'true') {
        json = JSON.stringify(data, null, 2)
      }
else {
        json = JSON.stringify(data)
      }
      // Escape sequences that could break out of script tags or HTML context
      const escaped = json
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
      result = result.substring(0, start) + escaped + result.substring(pos + 1)
      jsonPat.lastIndex = start + escaped.length
    }
catch (error) {
      errorLogger.log(error instanceof Error ? error : new Error(String(error)), { directive: '@json' }, 'error')
      jsonPat.lastIndex = start + fullMatch.length
    }
  }
  return result
}

/**
 * Process @once directive blocks.
 * Primary deduplication is handled by processIncludes (context.__onceStore).
 * This function only strips remaining @once/@endonce tags, keeping content.
 */
export function processOnceDirective(template: string): string {
  if (!template.includes('@once'))
    return template
  return template.replace(/@once\s*([\s\S]*?)@endonce/g, '$1')
}

/**
 * Process @memo directive — memoize template subtrees.
 *
 * Two shapes are supported:
 *
 * 1. Attribute form on an element:
 *      <div @memo="[count(), name()]">Expensive content</div>
 *    Transforms to `data-stx-memo="[count(), name()]"`. The signals runtime
 *    skips re-processing elements whose deps haven't changed.
 *
 * 2. Blade-style block form wrapping arbitrary markup:
 *      @memo([])
 *        <section>...marketing content...</section>
 *      @endmemo
 *    The block is transformed by injecting `data-stx-memo` onto the first
 *    opening tag inside the block (or wrapping in a <div> if the contents
 *    don't start with a single element). Both `@memo(...)` and `@endmemo`
 *    are stripped from the output.
 */
export function processMemoDirective(template: string): string {
  if (!template.includes('@memo'))
    return template
  // 1) Block form first — `@memo(deps)...@endmemo`. Paren-balanced so a deps
  //    expression like `[count(), name()]` works correctly. We do this
  //    before the attribute replacement because after attribute rewriting
  //    the regex below would still match the remaining `@memo(` literal
  //    and leak it into the DOM.
  let output = template
  const openScan = /@memo\s*\(/g
  let match: RegExpExecArray | null
  const edits: Array<{ start: number, end: number, replacement: string }> = []

  // eslint-disable-next-line no-cond-assign
  while ((match = openScan.exec(output)) !== null) {
    const start = match.index
    const exprStart = start + match[0].length
    // Find balanced closing paren for the deps arg
    let depth = 1
    let i = exprStart
    while (i < output.length && depth > 0) {
      if (output[i] === '(') depth++
      else if (output[i] === ')') depth--
      i++
    }
    if (depth !== 0) continue
    const depsExpr = output.slice(exprStart, i - 1).trim()
    const afterOpen = i

    // Find matching @endmemo (innermost, supports no nesting needs — @memo
    // doesn't currently nest in practice, but this tolerates future depth).
    const tail = output.slice(afterOpen)
    const endIdx = tail.indexOf('@endmemo')
    if (endIdx === -1) continue
    const blockInner = tail.slice(0, endIdx)
    const blockEnd = afterOpen + endIdx + '@endmemo'.length

    // Skip leading whitespace and comments (real <!-- --> plus the
    // \x00STX_HTML_COMMENT_N\x00 placeholders that process.ts uses to
    // protect comments from directive expansion — see stacksjs/stx#1699)
    const leadingLen = skipLeadingHtmlTrivia(blockInner)
    const rest = blockInner.slice(leadingLen)
    const trailing = blockInner.match(/(\s*)$/)
    const trailingLen = trailing ? trailing[0].length : 0
    const body = rest.slice(0, rest.length - trailingLen)

    // If body starts with a single opening tag, splice the data-stx-memo
    // attribute in there. Otherwise wrap the whole body in a <div>.
    const firstTagMatch = body.match(/^<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)?(\/?)>/)
    let replacement: string
    if (firstTagMatch) {
      const [fullMatch, tagName, attrs = '', selfClose] = firstTagMatch
      const newOpenTag = `<${tagName}${attrs} data-stx-memo="${depsExpr}"${selfClose}>`
      replacement = blockInner.slice(0, leadingLen) + newOpenTag + body.slice(fullMatch.length) + blockInner.slice(leadingLen + body.length)
    }
    else {
      replacement = `${blockInner.slice(0, leadingLen)}<div data-stx-memo="${depsExpr}">${body}</div>${blockInner.slice(leadingLen + body.length)}`
    }

    edits.push({ start, end: blockEnd, replacement })
    // Resume scanning after this block
    openScan.lastIndex = blockEnd
  }

  // Apply edits end-to-start to preserve indices
  for (let k = edits.length - 1; k >= 0; k--) {
    const e = edits[k]
    output = output.slice(0, e.start) + e.replacement + output.slice(e.end)
  }

  // 2) Attribute form — `<div @memo="[...]">` stays as data-stx-memo.
  return output.replace(/@memo="([^"]*)"/g, 'data-stx-memo="$1"')
}

/**
 * Process ref attributes for DOM element references (Vue-style).
 *
 * Transforms:
 *   <input ref="inputRef" />
 *   <input @ref="inputRef" />
 *
 * Into:
 *   <input data-stx-ref="inputRef" />
 *
 * The client-side runtime will automatically bind these to ref objects.
 */
export function processRefAttributes(template: string): string {
  // Match ref="name" (Vue-style) and @ref="name" attributes
  // Use data-stx-ref to avoid conflicts with native ref attribute
  // Only match inside HTML opening tags (preceded by < tagname ... )
  let result = template.replace(/@ref="([^"]+)"/g, 'data-stx-ref="$1"')
  // Match ref="name" only when inside an HTML tag context (preceded by whitespace after other attrs)
  // Avoid matching ref= in text content by ensuring it follows a tag attr pattern
  result = result.replace(/(<[a-zA-Z][a-zA-Z0-9-]*\b[^>]*?)\sref="([^"]+)"/g, '$1 data-stx-ref="$2"')
  return result
}

/** Keep the caller of a projected ref explicit after slot content is flattened. */
/** Preserve lexical ownership without adding a wrapper between List and its rows. */
export function markProjectedSlotRoots(template: string, receiver: string): string {
  const tagPattern = /<\/?([a-zA-Z][\w-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/y
  const tags = scanAtElementPosition(template, (html, index) => {
    tagPattern.lastIndex = index
    const match = tagPattern.exec(html)
    if (!match || /^(?:script|style)$/i.test(match[1])) return -1
    return tagPattern.lastIndex
  })
  const ancestors: string[] = []
  let cursor = 0
  const output: string[] = []
  for (const { start, end, token } of tags) {
    const name = /^<\/?([\w-]+)/.exec(token)![1].toLowerCase()
    if (token.startsWith('</')) {
      while (ancestors.length && ancestors.pop() !== name) {}
      continue
    }
    if (!ancestors.length && !/\sdata-stx-slot-owner\s*=/.test(token)) {
      output.push(template.slice(cursor, start), token.replace(/\s*\/?>$/, ending => ` data-stx-slot-owner="${receiver}"${ending}`))
      cursor = end
    }
    if (!VOID_TAGS.has(name) && !/\/>$/.test(token)) ancestors.push(name)
  }
  output.push(template.slice(cursor))
  return output.join('')
}

export function markProjectedRefs(template: string, receiver: string): string {
  if (!/\bref\s*=/.test(template)) return template
  const tagPattern = /<\/?([a-zA-Z][\w-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/y
  const tags = scanAtElementPosition(template, (html, index) => {
    tagPattern.lastIndex = index
    const match = tagPattern.exec(html)
    if (!match || /^(?:script|style)$/i.test(match[1])) return -1
    return tagPattern.lastIndex
  })
  const ancestors: Array<{ name: string, scoped: boolean, scopeId?: string }> = []
  let scopedDepth = 0
  let cursor = 0
  const output: string[] = []
  for (const { start, end, token } of tags) {
    const name = /^<\/?([\w-]+)/.exec(token)![1].toLowerCase()
    if (token.startsWith('</')) {
      let ancestor
      while ((ancestor = ancestors.pop())) {
        if (ancestor.scoped) scopedDepth--
        if (ancestor.name === name) break
      }
      continue
    }
    // Kebab-case children may already have rendered before their parent.
    // Their refs belong to that child, not to this newly projected slot.
    const scoped = /\sdata-stx-scope\s*=/.test(token)
    const projected = /\sdata-stx-ref-caller\s*=\s*(["'])(.*?)\1/.exec(token)
    const boundary = ancestors.find(ancestor => ancestor.scoped)?.scopeId
    // Components can render before the component receiving this slot. A ref
    // already projected through the outermost rendered child still belongs
    // to this slot's caller. Forward that boundary, while leaving the child's
    // own refs and projections inside its implementation with their owners.
    if (projected && boundary && projected[2] === boundary) {
      output.push(template.slice(cursor, start), token.replace(projected[0], ` data-stx-ref-caller="${receiver}"`))
      cursor = end
    }
    else if (!scopedDepth && !scoped
      && /\s(?:ref|@ref|:ref|x-ref|data-stx-ref)\s*=/.test(token)
      && !/\sdata-stx-ref-caller\s*=/.test(token)) {
      output.push(template.slice(cursor, start), token.replace(/\s*\/?>$/, ending => ` data-stx-ref-caller="${receiver}"${ending}`))
      cursor = end
    }
    if (!VOID_TAGS.has(name) && !/\/>$/.test(token)) {
      const scopeId = /\sdata-stx-scope\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(token)
      ancestors.push({ name, scoped, scopeId: scopeId?.[1] ?? scopeId?.[2] })
      if (scoped) scopedDepth++
    }
  }
  output.push(template.slice(cursor))
  return output.join('')
}

// Elements that never have a closing tag, so they never open a subtree while
// we are measuring an element's own text.
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/**
 * The author's opt-out. `x-cloak` is `display:none`, so an element that stays
 * cloaked because its bundle never ran is gone for good — `x-no-cloak` is how a
 * page says "render this anyway, and let hydration correct it" (stacksjs/stx#1946).
 */
const NO_CLOAK_RE = /(?:^|\s)x-no-cloak(?:=|\s|\/|>|$)/

/**
 * Index of the `>` that closes the tag starting at `from`, ignoring any `>`
 * inside a quoted attribute value. -1 when the tag never closes.
 */
/** Tag name at a given offset, matched without copying the tag out. */
const TAG_NAME_AT = /<\/?\s*([a-z][\w-]*)/iy

/** Whitespace exactly as `\s` defines it, tested one character at a time. */
const WHITESPACE = /\s/

/**
 * Whether the tag closing at `tagEnd` is self-closing: a `/` before the `>`,
 * with optional whitespace between. The offset form of `/\/\s*>$/` on the tag.
 */
function isSelfClosingBefore(html: string, tagEnd: number): boolean {
  let j = tagEnd - 1
  while (j >= 0 && WHITESPACE.test(html[j]))
    j--
  return j >= 0 && html[j] === '/'
}

function findTagEnd(html: string, from: number): number {
  let inSingleQuote = false
  let inDoubleQuote = false
  for (let i = from; i < html.length; i++) {
    const ch = html[i]
    if (inSingleQuote) {
      if (ch === '\'') inSingleQuote = false
    }
    else if (inDoubleQuote) {
      if (ch === '"') inDoubleQuote = false
    }
    else if (ch === '\'') {
      inSingleQuote = true
    }
    else if (ch === '"') {
      inDoubleQuote = true
    }
    else if (ch === '>') {
      return i
    }
  }
  return -1
}

/**
 * An element's OWN text: the character data directly inside it, with every
 * descendant element's subtree removed.
 *
 * This is the whole of stacksjs/stx#1946's blank-panel half. The previous
 * version read "everything up to the first `</`", which is not text content —
 * it walks straight through child tags. So a container whose FIRST descendant
 * subtree reached a mustache was itself cloaked, and `display:none` on a
 * container takes the entire panel with it. Worse, it depended on sibling
 * order: `<div><button>{{ x }}</button></div>` cloaked the div, while
 * `<div><h2>t</h2><button>{{ x }}</button></div>` did not, because the h2's
 * `</h2>` arrived first. A panel disappearing or not came down to what its
 * first child happened to be.
 *
 * Text after a child element still counts — `<p><b>hi</b> {{ name }}</p>` is
 * p's own text and does need the cloak. We seek delimiters in those text
 * segments rather than allocating the concatenated text on every candidate.
 */
function ownTextContainsMustache(html: string, contentStart: number): boolean {
  // The delimiters can straddle child elements (see the test below), so a
  // document-wide `includes('{{')` guard is unsound. A lack of either brace
  // anywhere AFTER this element's opening tag, however, is conclusive.
  if (html.indexOf('{', contentStart) === -1 || html.indexOf('}', contentStart) === -1)
    return false

  let depth = 0
  let i = contentStart
  let openingBrace = false
  let opened = false
  let closingBrace = false

  while (i < html.length) {
    const nextTag = html.indexOf('<', i)
    const textEnd = nextTag === -1 ? html.length : nextTag
    if (textEnd > i) {
      if (depth === 0) {
        // Seek only braces in this OWN text segment. The old ownText() joined
        // every character into a new string before testing it; this keeps the
        // same state across child subtrees without copying their parent text.
        while (i < textEnd) {
          const brace = html.indexOf(opened ? '}' : '{', i)
          if (brace === -1 || brace >= textEnd) {
            if (opened) closingBrace = false
            else openingBrace = false
            break
          }
          if (brace > i) {
            if (opened) closingBrace = false
            else openingBrace = false
          }
          if (opened) {
            if (closingBrace)
              return true
            closingBrace = true
          }
          else if (openingBrace) {
            opened = true
            closingBrace = false
          }
          else {
            openingBrace = true
          }
          i = brace + 1
        }
      }
      i = textEnd
      continue
    }

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i)
      i = end === -1 ? html.length : end + 3
      continue
    }

    const tagEnd = findTagEnd(html, i)
    if (tagEnd === -1) break

    // Read the tag in place. This walk visits every tag in the subtree -- 7,326
    // on one render of form-examples -- and used to slice each one out to run
    // two regexes over the copy. Reading it at the offset instead cut that
    // page's median render from 70.95ms to 64.92ms.
    //
    // Not because the slices copied the tags: they did not. JSC shares the
    // parent's buffer for slices of every size measured, down to 256 bytes
    // (string-cost-model.ts). What each one still costs is a string OBJECT --
    // roughly 90 bytes resident per retained slice at that size -- and the
    // regexes that then ran over it. Which of those two dominated here was not
    // isolated.
    TAG_NAME_AT.lastIndex = i
    const name = TAG_NAME_AT.exec(html)?.[1]?.toLowerCase() ?? ''

    if (html[i + 1] === '/') {
      // Our own closing tag — anything past it belongs to an ancestor.
      if (depth === 0) break
      depth--
    }
    else if (!isSelfClosingBefore(html, tagEnd) && !VOID_TAGS.has(name)) {
      depth++
    }

    i = tagEnd + 1
  }

  return false
}

/**
 * Add x-cloak to HTML elements whose own text contains an unresolved {{ }}
 * expression. Those were preserved for client-side evaluation (signals, loop
 * vars, etc.), and x-cloak hides them until the runtime binds and reveals them,
 * so the raw mustache never flashes.
 *
 * Only the element that actually holds the expression is stamped — see
 * `ownTextContainsMustache` for why that scoping is the fix rather than a refinement. An
 * element carrying `x-no-cloak` is left visible regardless.
 */
// A cache hit saves the own-text walk (#1945). Store insertion positions so
// request-specific markup and its backing strings can be freed after render.
const cloakPositions = renderMemo<number[]>(256, {
  maxBytes: 1024 * 1024,
  sizeOf: positions => 32 + positions.length * 8,
})

export function addCloakToUnresolvedExpressions(html: string): string {
  const key = html.length >= 1024 ? contentKey(html) : undefined
  let positions = key === undefined ? undefined : cloakPositions.get(key)
  if (positions === undefined) {
    positions = findUnresolvedCloakPositions(html)
    if (key !== undefined) cloakPositions.set(key, positions)
  }
  if (!positions.length) return html

  let result = ''
  let offset = 0
  for (const position of positions) {
    result += html.slice(offset, position) + ' x-cloak>'
    offset = position + 1
  }
  return result + html.slice(offset)
}

function findUnresolvedCloakPositions(html: string): number[] {
  // A full preflight is cheaper than the nested own-text walk on assembled
  // documents, but not on tiny component fragments. Keep those on the normal
  // path; this threshold changes only how we decide, never what we cloak.
  if (html.length >= 32 * 1024 && !mightContainOwnTextMustache(html))
    return []

  // Add x-cloak to elements whose text content contains {{ }} expressions.
  // We parse tag boundaries carefully to avoid breaking attributes that contain ">".
  const tagNames = 'div|span|p|h[1-6]|td|th|li|a|button|label|section|article|header|footer|main|nav|aside|dd|dt|figcaption|summary|caption|blockquote|pre|code|em|strong|small|sub|sup|time|mark|abbr|cite|q|s|u|b|i'
  const tagStartRe = new RegExp(`<(${tagNames})\\b`, 'gi')
  const positions: number[] = []
  let tagMatch: RegExpExecArray | null

  // eslint-disable-next-line no-cond-assign
  while ((tagMatch = tagStartRe.exec(html)) !== null) {
    const tagOpenStart = tagMatch.index

    // Find the real closing ">" of this opening tag, skipping ">" inside quoted attributes
    let i = tagOpenStart + tagMatch[0].length
    let inSingleQuote = false
    let inDoubleQuote = false
    let tagCloseIdx = -1

    while (i < html.length) {
      const ch = html[i]
      if (inSingleQuote) {
        if (ch === '\'') inSingleQuote = false
      }
      else if (inDoubleQuote) {
        if (ch === '"') inDoubleQuote = false
      }
      else if (ch === '\'') {
        inSingleQuote = true
      }
      else if (ch === '"') {
        inDoubleQuote = true
      }
      else if (ch === '>') {
        tagCloseIdx = i
        break
      }
      i++
    }

    if (tagCloseIdx === -1) continue

    const fullTag = html.slice(tagOpenStart, tagCloseIdx + 1)

    // Skip if already has x-cloak. `x-no-cloak` also matches `includes('x-cloak')`,
    // so it short-circuits here too — but test it explicitly, because relying on
    // one attribute name being a substring of the other is an accident waiting
    // to be tidied away.
    if (NO_CLOAK_RE.test(fullTag)) continue
    if (fullTag.includes('x-cloak')) continue

    // This element's own text only. A mustache in a DESCENDANT belongs to the
    // descendant; cloaking the ancestor hides content that has nothing to do
    // with the expression.
    if (ownTextContainsMustache(html, tagCloseIdx + 1))
      positions.push(tagCloseIdx)
  }

  return positions
}

// Reactive conditional / visibility directives whose elements flash their
// false-branch (or hidden) content before the client runtime processes them.
// Auto-stamping x-cloak on these (paired with the inline cloak <style> shipped
// in the SSR <head>) hides them until the runtime mounts and removes the
// attribute. See stacksjs/stx#1736. `:else-if` MUST precede `:else` in the
// alternation so the longer token wins. `@if` / `@show` here are the
// element-attribute forms (e.g. `<div @if="…">`); the Blade `@if(...)`
// control-flow directive is resolved server-side long before this pass and
// never survives as an attribute.
// `:for` too: before hydration the loop element is the row template, with no
// item yet, so a styled card painted as one empty box and was then replaced by
// the real rows (#2283). Each rendered row drops the cloak once it is bound.
const CONDITIONAL_DIRECTIVE_RE
  = /(?:^|\s)(?::else-if|:if|:else|:show|:for|x-else-if|x-if|x-else|x-show|x-for|@if|@show|@for)(?:=|\s|\/|>|$)/
// A <template> never paints, so its loop needs no cloak; its conditionals keep
// theirs, as before.
const LOOP_ONLY_RE = /(?:^|\s)(?::else-if|:if|:else|:show|x-else-if|x-if|x-else|x-show|@if|@show)(?:=|\s|\/|>|$)/

/**
 * Add x-cloak to every element carrying a reactive conditional / visibility
 * directive (:if, :else, :else-if, :show, x-if, x-else, x-else-if, x-show,
 * and the @if / @show element-attribute forms).
 *
 * Without this, false branches and hidden elements paint before the runtime
 * hides them — the FOUC described in stacksjs/stx#1736. The runtime already
 * strips x-cloak the moment it processes each element, so this is purely an
 * SSR-side additive pass; hand-written x-cloak is preserved (we skip tags
 * that already have it).
 */
/** Exact closing tags, case-insensitive, matched in place. Global: set lastIndex before every use. */
const SCRIPT_CLOSE_TAG = /<\/script>/gi
const STYLE_CLOSE_TAG = /<\/style>/gi

export function addCloakToConditionalDirectives(html: string): string {
  if (!html.includes(':') && !html.includes('@') && !html.includes('x-'))
    return html
  const tagStartRe = /<[a-z][\w-]*/gi
  let result = ''
  let lastIndex = 0
  let tagMatch: RegExpExecArray | null

  // eslint-disable-next-line no-cond-assign
  while ((tagMatch = tagStartRe.exec(html)) !== null) {
    const tagOpenStart = tagMatch.index
    const tagName = tagMatch[0].slice(1).toLowerCase()

    // Skip <script> / <style> bodies entirely — their raw JS/CSS text (e.g.
    // `if (a < b)`) can contain `<`-prefixed substrings that look like tags
    // and could trip a conditional-directive false positive. Same lesson as
    // the component-scanner fix in stacksjs/stx#1730. Advance the regex
    // cursor past the matching close tag.
    if (tagName === 'script' || tagName === 'style') {
      // Searched in place. Lower-casing the whole document to locate one
      // closing tag copied the page once per script and once per style: 3.9MB
      // per render on a component-dense page (#1945). These match the exact
      // literal, case-insensitively, which is what the old
      // toLowerCase().indexOf did -- NOT a whitespace-tolerant `</script >`,
      // which would start closing skips that stay open today. One regex per
      // tag name, never a combined alternation: a literal `</style>` inside a
      // JS string would end a script skip early.
      const closeRe = tagName === 'script' ? SCRIPT_CLOSE_TAG : STYLE_CLOSE_TAG
      closeRe.lastIndex = tagOpenStart
      const close = closeRe.exec(html)
      if (close !== null)
        tagStartRe.lastIndex = close.index + close[0].length
      continue
    }

    // Find the real closing ">" of this opening tag, skipping ">" inside
    // quoted attribute values (same boundary logic as the {{ }} pass).
    let i = tagOpenStart + tagMatch[0].length
    let inSingleQuote = false
    let inDoubleQuote = false
    let tagCloseIdx = -1

    while (i < html.length) {
      const ch = html[i]
      if (inSingleQuote) {
        if (ch === '\'') inSingleQuote = false
      }
      else if (inDoubleQuote) {
        if (ch === '"') inDoubleQuote = false
      }
      else if (ch === '\'') {
        inSingleQuote = true
      }
      else if (ch === '"') {
        inDoubleQuote = true
      }
      else if (ch === '>') {
        tagCloseIdx = i
        break
      }
      i++
    }

    if (tagCloseIdx === -1) continue

    // Skip tags whose attribute span cannot possibly contain `:if`/`:show`/
    // `:for`/`x-*`/`@if`/`@show`/`@for` without slicing the attributes (#1945).
    // Requiring preceding whitespace (or start of span) skips Tailwind `dark:`
    // and inline `style="a: b"` colons in O(attrLen) with zero allocation.
    const attrStart = tagOpenStart + tagMatch[0].length
    let hasTrigger = false
    for (let j = attrStart; j < tagCloseIdx; j++) {
      if (j > attrStart && html.charCodeAt(j - 1) > 32)
        continue
      const code = html.charCodeAt(j)
      if (code === 58 || code === 64) {
        const next = j + 1 < tagCloseIdx ? html.charCodeAt(j + 1) : 0
        if (next === 105 || next === 101 || next === 115 || next === 102) {
          hasTrigger = true
          break
        }
      }
      else if (code === 120 && j + 2 < tagCloseIdx && html.charCodeAt(j + 1) === 45) {
        const next = html.charCodeAt(j + 2)
        if (next === 105 || next === 101 || next === 115 || next === 102) {
          hasTrigger = true
          break
        }
      }
    }
    if (!hasTrigger) continue

    // The attribute span is everything between the tag name and the ">".
    const attrSpan = html.slice(attrStart, tagCloseIdx)

    // Skip if opted out, already cloaked, or no conditional directive present.
    // `x-no-cloak` is honoured here as well as on the mustache pass: an author
    // saying "do not hide this" should not have to know which of the two passes
    // would have stamped it.
    if (NO_CLOAK_RE.test(attrSpan)) continue
    if (/(?:^|\s)x-cloak(?:=|\s|\/|>|$)/.test(attrSpan)) continue
    if (!CONDITIONAL_DIRECTIVE_RE.test(attrSpan)) continue
    if (tagName === 'template' && !LOOP_ONLY_RE.test(attrSpan)) continue

    // Self-closing tags end in "/>" — insert x-cloak before the trailing slash.
    const isSelfClosing = html[tagCloseIdx - 1] === '/'
    const insertAt = isSelfClosing ? tagCloseIdx - 1 : tagCloseIdx
    result += `${html.slice(lastIndex, insertAt)} x-cloak${isSelfClosing ? ' ' : ''}`
    lastIndex = insertAt
  }

  if (lastIndex === 0)
    return html

  result += html.slice(lastIndex)
  return result
}
