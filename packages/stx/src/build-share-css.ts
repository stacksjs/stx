/**
 * One generated stylesheet shared across a static build's pages, plus a small
 * one per page (stacksjs/stx#2230).
 *
 * Each page's utility stylesheet is generated from that page alone, so every
 * page carries its own copy of the design tokens, the preflight and every
 * utility it happens to share with the others. `externalizeSharedAssets`
 * content-hashes each sheet, which collapses only byte-identical ones: on
 * Postline the 12 sheets shared a 27.5 KB prefix and were all different.
 *
 * This splits them. A top-level rule that enough pages carry goes into one
 * shared sheet, which every page links first; what is left stays on the page,
 * in a sheet right after it. The browser caches the shared sheet once, and a
 * navigation downloads only the next page's remainder.
 *
 * Order is the hard part. The generator emits rules in one canonical order and
 * the cascade depends on it: `md:p-8` beats `p-4` at that width because it
 * comes later. Pulling shared rules into an earlier sheet moves them before
 * every rule the page kept, so a page rule that canonically came before a
 * shared one would now come after it and win. The page sheet therefore repeats
 * each shared rule that follows one of its own and touches a property one of
 * them touched, and does so transitively, so the last occurrence of any two
 * rules that can compete is still in canonical order. Property overlap is read
 * conservatively (a shorthand and its longhands are one family, `all` is
 * everything): a false overlap costs a repeated rule, never a wrong cascade.
 *
 * Nothing is split when it cannot be done safely: fewer than two pages, a page
 * whose shared rules disagree with another page's about their order, or an
 * `@import`/`@charset`, which must lead its sheet.
 *
 * @module build-share-css
 */

import fs from 'node:fs'
import path from 'node:path'
import { EXTERNALIZED_ASSET_DIR } from './build-externalize'
import { minifyCssText } from './dev-server/ts-css'
import { tagAttributes } from './document-tags'
import { headTags } from './page-head'

/** The inline generated stylesheet a rendered page carries. */
const GENERATED_STYLE = /<style\b([^>]*\bdata-css=(?:"generated"|'generated')[^>]*)>([\s\S]*?)<\/style>/gi

export interface ShareCssResult {
  /** Pages whose generated stylesheet was split. */
  pages: number
  /** The first shared sheet's file name under `_stx/`, when one was written. */
  shared?: string
  /** Combined size of the shared sheets written. */
  sharedBytes: number
  /** Generated CSS bytes the pages carried before. */
  bytesBefore: number
  /** What the pages carry now, shared sheet excluded. */
  bytesAfter: number
}

export interface SharedCssPlan {
  /** The shared rules, in canonical order. */
  shared: string[]
  /** Each page's own rules, with the shared rules it has to repeat, in canonical order. */
  pages: string[][]
}

export interface CssOrderConflictEdge {
  /** Concise label of the rule that appeared earlier. */
  before: string
  /** Concise label of the rule that appeared later. */
  after: string
  /** Page label that ordered `before` ahead of `after`. */
  page: string
}

export interface CssOrderConflict {
  kind: 'duplicate' | 'cycle'
  /** Distinct page labels involved in the conflict. */
  pages: string[]
  /** Concise rule labels participating in the conflict. */
  rules: string[]
  /** Directed edges forming the cycle (for `kind === 'cycle'`). */
  edges: CssOrderConflictEdge[]
  /** Human-readable explanation naming the page(s) and conflicting rule(s). */
  message: string
}

export interface NamedCssGroupFallback {
  group: string
  reason: string
  pages: string[]
  rules?: string[]
}

/** Format a named CSS group fallback diagnostic for CLI / build logs. */
export function formatNamedCssGroupFallback(fallback: NamedCssGroupFallback): string {
  const pages = fallback.pages.length > 0 ? ` (${fallback.pages.join(', ')})` : ''
  return `[stx:css-group] Falling back from shared CSS for group "${fallback.group}"${pages}: ${fallback.reason}`
}

/** Produce a concise, single-line label for a top-level CSS rule or at-rule. */
export function describeCssRule(chunk: string): string {
  const stripped = chunk.replace(/^(?:\s*\/\*[\s\S]*?\*\/)*\s*/, '')
  const brace = stripped.indexOf('{')
  const raw = (brace >= 0 ? stripped.slice(0, brace) : stripped).replace(/\s+/g, ' ').trim()
  const label = raw || stripped.replace(/\s+/g, ' ').trim()
  return label.length > 80 ? `${label.slice(0, 77)}...` : label
}

const CSS_DECL_PROP_RE = /[{;]\s*(--[\w-]+|-?[a-z][a-z-]*)\s*:/gi
const VENDOR_PREFIX_RE = /^-(?:webkit|moz|ms|o)-/
const INSET_PROP_RE = /^(?:top|right|bottom|left|inset)(?:-|$)/
const GAP_PROP_RE = /^(?:gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap)$/
const ALIGN_PROP_RE = /^(?:place|align|justify)-/
const COLUMN_PROP_RE = /^columns?(?:-|$)/

/**
 * A stylesheet's top-level statements, in order: each rule, each at-rule block,
 * and each `@layer a, b;`-style statement, trimmed. A top-level comment is kept
 * with the statement after it.
 */
export function splitTopLevelCss(css: string): string[] {
  const chunks: string[] = []
  let start = 0
  let depth = 0
  let i = 0
  const len = css.length
  const push = (end: number): void => {
    const chunk = css.slice(start, end).trim()
    if (chunk)
      chunks.push(chunk)
    start = end
  }
  const mark = /["'{};]|\/\*/g
  while (i < len) {
    // Nothing between here and the next of these matters.
    mark.lastIndex = i
    const next = mark.exec(css)
    if (!next) break
    i = next.index
    const code = css.charCodeAt(i)
    if (code === 47) {
      const close = css.indexOf('*/', i + 2)
      i = close < 0 ? len : close + 2
      continue
    }
    if (code === 34 || code === 39) {
      const quote = css[i]!
      let close = css.indexOf(quote, i + 1)
      // A quote after an odd number of backslashes is part of the string.
      while (close > 0) {
        let before = close
        while (css.charCodeAt(before - 1) === 92) before--
        if ((close - before) % 2 === 0) break
        close = css.indexOf(quote, close + 1)
      }
      i = close < 0 ? len : close + 1
      continue
    }
    if (code === 123) depth++ // '{'
    else if (code === 125) { // '}'
      depth--
      if (depth === 0) {
        i++
        push(i)
        continue
      }
    }
    else if (code === 59 && depth === 0) { // ';'
      i++
      push(i)
      continue
    }
    i++
  }
  push(len)
  return chunks
}

/**
 * The property families a statement declares. A shorthand and the longhands it
 * sets are one family, so `p-4` (padding) and `px-2` (padding-left/right) are
 * seen to compete; a custom property is its own family. `all` resets every
 * property and is returned as `*`.
 */
export function propertyFamilies(chunk: string): Set<string> {
  const families = new Set<string>()
  CSS_DECL_PROP_RE.lastIndex = 0
  let match = CSS_DECL_PROP_RE.exec(chunk)
  while (match !== null) {
    const property = match[1]!.toLowerCase()
    if (property.charCodeAt(0) === 45 && property.charCodeAt(1) === 45) {
      families.add(property)
      match = CSS_DECL_PROP_RE.exec(chunk)
      continue
    }
    const plain = property.charCodeAt(0) === 45 ? property.replace(VENDOR_PREFIX_RE, '') : property
    if (plain === 'all') families.add('*')
    else if (INSET_PROP_RE.test(plain)) families.add('inset')
    else if (GAP_PROP_RE.test(plain)) families.add('gap')
    else if (ALIGN_PROP_RE.test(plain)) families.add('align')
    else if (plain === 'line-height') families.add('font')
    else if (COLUMN_PROP_RE.test(plain)) families.add('column')
    else {
      const dash = plain.indexOf('-')
      families.add(dash === -1 ? plain : plain.slice(0, dash))
    }
    match = CSS_DECL_PROP_RE.exec(chunk)
  }
  return families
}

function overlaps(a: Set<string>, b: Set<string>): boolean {
  if (a.has('*') ? b.size > 0 : b.has('*') && a.size > 0)
    return true
  for (const family of a) {
    if (b.has(family))
      return true
  }
  return false
}

function keepAfterShared(
  sheet: readonly string[],
  isShared: (chunk: string) => boolean,
  familiesOf: (chunk: string) => Set<string>,
): string[] {
  const kept: string[] = []
  const held = new Set<string>()
  for (const chunk of sheet) {
    const own = familiesOf(chunk)
    if (isShared(chunk) && !overlaps(own, held))
      continue
    kept.push(chunk)
    for (const family of own) held.add(family)
  }
  return kept
}

const CONDITIONAL_AT_RULE_RE = /^@(?:media|supports)(?=[\s(])/i

/**
 * Parse a top-level `@media` or `@supports` block into its normalized prelude
 * and trimmed body, or return `null` for any other rule/at-rule (such as
 * `@keyframes`, `@layer`, `@font-face`, or a rule with a leading comment).
 */
function parseConditionalAtRule(chunk: string): { prelude: string, body: string } | null {
  if (!CONDITIONAL_AT_RULE_RE.test(chunk) || !chunk.endsWith('}'))
    return null
  const len = chunk.length
  let i = 0
  let openBrace = -1
  let depth = 0
  while (i < len) {
    const code = chunk.charCodeAt(i)
    if (code === 47 && i + 1 < len && chunk.charCodeAt(i + 1) === 42) {
      const close = chunk.indexOf('*/', i + 2)
      if (close < 0) return null
      i = close + 2
      continue
    }
    if (code === 34 || code === 39) {
      i++
      while (i < len) {
        const q = chunk.charCodeAt(i)
        if (q === 92) {
          i += 2
          continue
        }
        if (q === code) break
        i++
      }
      i++
      continue
    }
    if (code === 123) { // '{'
      if (depth === 0) openBrace = i
      depth++
    }
    else if (code === 125) { // '}'
      depth--
      if (depth === 0) {
        if (i !== len - 1) return null
        break
      }
    }
    i++
  }
  if (openBrace < 0 || depth !== 0)
    return null
  const prelude = chunk.slice(0, openBrace).replace(/\s+/g, ' ').trim()
  const body = chunk.slice(openBrace + 1, len - 1).trim()
  return prelude && body ? { prelude, body } : null
}

function conditionalPrelude(chunk: string): string | null {
  return parseConditionalAtRule(chunk)?.prelude ?? null
}

function expandConditionalCssChunk(chunk: string): string[] {
  const parsed = parseConditionalAtRule(chunk)
  if (!parsed)
    return [chunk]
  const inner = splitTopLevelCss(parsed.body)
  if (inner.length === 0 || inner.some(statement => !statement.includes('{')))
    return [chunk]
  const expanded: string[] = []
  for (const statement of inner) {
    for (const unit of expandConditionalCssChunk(statement))
      expanded.push(`${parsed.prelude} { ${unit} }`)
  }
  return expanded
}

/**
 * Split `@media` and `@supports` blocks into single-rule conditional statements
 * so identical inner utilities deduplicate across pages that use different
 * subsets of a breakpoint or feature query (#2374).
 */
export function expandConditionalCssChunks(chunks: readonly string[]): string[] {
  const out: string[] = []
  for (const chunk of chunks) {
    for (const unit of expandConditionalCssChunk(chunk))
      out.push(unit)
  }
  return out
}

/**
 * Re-group adjacent `@media` / `@supports` chunks that share the exact same
 * prelude without reordering across intervening rules (#2374).
 */
export function compactConditionalCssChunks(chunks: readonly string[]): string[] {
  const out: string[] = []
  let activePrelude: string | null = null
  let activeBodies: string[] = []

  const flush = (): void => {
    if (activePrelude === null) return
    if (activeBodies.length === 1) {
      out.push(`${activePrelude} { ${activeBodies[0]} }`)
    }
    else {
      const merged = compactConditionalCssChunks(activeBodies)
      out.push(`${activePrelude} {\n${merged.join('\n')}\n}`)
    }
    activePrelude = null
    activeBodies = []
  }

  for (const chunk of chunks) {
    const parsed = parseConditionalAtRule(chunk)
    if (!parsed) {
      flush()
      out.push(chunk)
      continue
    }
    if (parsed.prelude === activePrelude) {
      activeBodies.push(parsed.body)
    }
    else {
      flush()
      activePrelude = parsed.prelude
      activeBodies = [parsed.body]
    }
  }
  flush()
  return out
}

/**
 * Keep a request's additional CSS after an existing public base. The known
 * rules must still occur in the same order. Rules that affect the ordering
 * of entire sheets or layers cannot be added after a prebuilt base.
 */
export function planCssRemainder(base: readonly string[], sheet: readonly string[]): string[] | null {
  const expandedBase = expandConditionalCssChunks(base)
  const expandedSheet = expandConditionalCssChunks(sheet)
  const positions = new Map(expandedBase.map((chunk, index) => [chunk, index]))
  let previous = -1
  let matches = false
  for (const chunk of expandedSheet) {
    const index = positions.get(chunk)
    if (index === undefined) {
      const rule = chunk.replace(/^(?:\s*\/\*[\s\S]*?\*\/)*\s*/, '')
      if (/^@(?:charset|import|namespace|layer)\b/i.test(rule)) return null
      continue
    }
    if (index < previous) return null
    matches = true
    previous = index
  }
  return matches
    ? compactConditionalCssChunks(keepAfterShared(expandedSheet, chunk => positions.has(chunk), propertyFamilies))
    : null
}

/** Default sharing only moves rules every receiving page already uses. */
export function sharedThreshold(pageCount: number): number {
  return Math.max(2, pageCount)
}

/**
 * Which rules to share and what each page keeps, or null when the sheets
 * cannot be split without changing what any page looks like.
 */
export function planSharedCss(sheets: readonly string[][], threshold = sharedThreshold(sheets.length)): SharedCssPlan | null {
  if (sheets.length < 2)
    return null
  if (sheets.some(sheet => sheet.some(chunk => /^@(?:import|charset)\b/i.test(chunk))))
    return null

  const expandedSheets = sheets.map(expandConditionalCssChunks)
  const pagesWith = new Map<string, number>()
  for (const sheet of expandedSheets) {
    for (const chunk of new Set(sheet))
      pagesWith.set(chunk, (pagesWith.get(chunk) ?? 0) + 1)
  }
  const isShared = (chunk: string): boolean => (pagesWith.get(chunk) ?? 0) >= threshold
  if (![...pagesWith.keys()].some(isShared))
    return null

  // One order for the shared sheet that every page agrees with: the pages'
  // shared rules merged, refusing when two pages order a pair differently.
  const shared = mergeCssOrders(expandedSheets.map(sheet => sheet.filter(isShared)))
  if (!shared)
    return null

  const families = new Map<string, Set<string>>()
  const familiesOf = (chunk: string): Set<string> => {
    let found = families.get(chunk)
    if (!found) families.set(chunk, found = propertyFamilies(chunk))
    return found
  }

  const pages = expandedSheets.map(sheet => compactConditionalCssChunks(keepAfterShared(sheet, isShared, familiesOf)))

  return { shared: compactConditionalCssChunks(shared), pages }
}

/**
 * Merge sequences that each list some of the same items into one order all of
 * them respect, or null if two disagree. Ties prefer continuing the active
 * `@media`/`@supports` prelude so unconstrained rules stay grouped, then fall
 * back to the item seen first.
 */
export function mergeCssOrders(sequences: readonly string[][]): string[] | null {
  const after = new Map<string, Set<string>>()
  const incoming = new Map<string, number>()
  const firstSeen = new Map<string, number>()
  const preludes = new Map<string, string | null>()
  for (const sequence of sequences) {
    sequence.forEach((item, index) => {
      if (!firstSeen.has(item)) {
        firstSeen.set(item, firstSeen.size)
        preludes.set(item, conditionalPrelude(item))
      }
      if (!incoming.has(item)) incoming.set(item, 0)
      if (index === 0) return
      const before = sequence[index - 1]!
      let next = after.get(before)
      if (!next) after.set(before, next = new Set())
      if (!next.has(item)) {
        next.add(item)
        incoming.set(item, incoming.get(item)! + 1)
      }
    })
  }
  const ready = [...incoming].filter(([, count]) => count === 0).map(([item]) => item)
  const order: string[] = []
  let lastPrelude: string | null = null
  while (ready.length) {
    ready.sort((a, b) => {
      if (lastPrelude !== null) {
        const aMatches = preludes.get(a) === lastPrelude ? 0 : 1
        const bMatches = preludes.get(b) === lastPrelude ? 0 : 1
        if (aMatches !== bMatches) return aMatches - bMatches
      }
      return firstSeen.get(a)! - firstSeen.get(b)!
    })
    const item = ready.shift()!
    order.push(item)
    lastPrelude = preludes.get(item) ?? null
    for (const next of after.get(item) ?? []) {
      const left = incoming.get(next)! - 1
      incoming.set(next, left)
      if (left === 0) ready.push(next)
    }
  }
  return order.length === incoming.size ? order : null
}

/**
 * Identify the concrete page(s) and rule-order conflict that caused
 * {@link mergeCssOrders} to return `null`, or `null` if the sequences merge cleanly.
 */
export function diagnoseCssOrderConflict(
  sequences: readonly string[][],
  labels?: readonly string[],
): CssOrderConflict | null {
  const pageLabel = (index: number): string => labels?.[index] ?? `page #${index + 1}`

  // A repeated rule within a single page creates a self-cycle or cycle through
  // intervening rules (e.g. duplicate `@keyframes pulse` in one sheet, #2314).
  for (let seqIndex = 0; seqIndex < sequences.length; seqIndex++) {
    const seen = new Set<string>()
    for (const item of sequences[seqIndex]!) {
      if (seen.has(item)) {
        const rule = describeCssRule(item)
        const page = pageLabel(seqIndex)
        return {
          kind: 'duplicate',
          pages: [page],
          rules: [rule],
          edges: [],
          message: `${page} repeats rule \`${rule}\``,
        }
      }
      seen.add(item)
    }
  }

  const after = new Map<string, Set<string>>()
  const edgePage = new Map<string, Map<string, string>>()
  const incoming = new Map<string, number>()
  const firstSeen = new Map<string, number>()

  for (let seqIndex = 0; seqIndex < sequences.length; seqIndex++) {
    const sequence = sequences[seqIndex]!
    const page = pageLabel(seqIndex)
    for (let index = 0; index < sequence.length; index++) {
      const item = sequence[index]!
      if (!firstSeen.has(item)) firstSeen.set(item, firstSeen.size)
      if (!incoming.has(item)) incoming.set(item, 0)
      if (index === 0) continue
      const before = sequence[index - 1]!
      let next = after.get(before)
      if (!next) after.set(before, next = new Set())
      if (!next.has(item)) {
        next.add(item)
        incoming.set(item, incoming.get(item)! + 1)
        let owners = edgePage.get(before)
        if (!owners) edgePage.set(before, owners = new Map())
        owners.set(item, page)
      }
    }
  }

  const ready = [...incoming].filter(([, count]) => count === 0).map(([item]) => item)
  let resolved = 0
  while (ready.length) {
    ready.sort((a, b) => firstSeen.get(a)! - firstSeen.get(b)!)
    const item = ready.shift()!
    resolved++
    for (const next of after.get(item) ?? []) {
      const left = incoming.get(next)! - 1
      incoming.set(next, left)
      if (left === 0) ready.push(next)
    }
  }
  if (resolved === incoming.size)
    return null

  const remaining = new Set<string>()
  for (const [node, count] of incoming) {
    if (count > 0) remaining.add(node)
  }

  // Prefer a direct 2-rule order inversion when one exists (the clearest case).
  let cycleNodes: string[] | null = null
  for (const a of remaining) {
    for (const b of after.get(a) ?? []) {
      if (remaining.has(b) && after.get(b)?.has(a)) {
        cycleNodes = [a, b, a]
        break
      }
    }
    if (cycleNodes) break
  }

  if (!cycleNodes) {
    const state = new Map<string, 0 | 1 | 2>()
    const stack: string[] = []
    const dfs = (node: string): boolean => {
      state.set(node, 1)
      stack.push(node)
      for (const next of after.get(node) ?? []) {
        if (!remaining.has(next)) continue
        const s = state.get(next) ?? 0
        if (s === 1) {
          const startAt = stack.indexOf(next)
          cycleNodes = [...stack.slice(startAt), next]
          return true
        }
        if (s === 0 && dfs(next))
          return true
      }
      stack.pop()
      state.set(node, 2)
      return false
    }
    for (const node of remaining) {
      if ((state.get(node) ?? 0) === 0 && dfs(node))
        break
    }
  }

  if (!cycleNodes || cycleNodes.length < 2) {
    return {
      kind: 'cycle',
      pages: [...new Set(sequences.map((_, i) => pageLabel(i)))],
      rules: [...remaining].slice(0, 4).map(describeCssRule),
      edges: [],
      message: 'rule-order cycle prevented merging stylesheets',
    }
  }

  const edges: CssOrderConflictEdge[] = []
  const pagesSet = new Set<string>()
  const rulesSet = new Set<string>()
  for (let i = 0; i < cycleNodes.length - 1; i++) {
    const from = cycleNodes[i]!
    const to = cycleNodes[i + 1]!
    const before = describeCssRule(from)
    const afterRule = describeCssRule(to)
    const page = edgePage.get(from)?.get(to) ?? pageLabel(0)
    edges.push({ before, after: afterRule, page })
    pagesSet.add(page)
    rulesSet.add(before)
    rulesSet.add(afterRule)
  }

  const pages = [...pagesSet]
  const rules = [...rulesSet]
  const message = edges.length === 2
    ? `rule-order conflict: ${edges[0]!.page} orders \`${edges[0]!.before}\` before \`${edges[0]!.after}\`, while ${edges[1]!.page} orders \`${edges[1]!.before}\` before \`${edges[1]!.after}\``
    : `rule-order cycle across ${pages.join(', ')}: ${edges.map(e => `${e.page} (\`${e.before}\` before \`${e.after}\`)`).join(' -> ')}`

  return { kind: 'cycle', pages, rules, edges, message }
}

/**
 * Explain why {@link planSharedCss} returned `null` for a set of sheets.
 */
export function diagnoseSharedCssFailure(
  sheets: readonly string[][],
  labels?: readonly string[],
  threshold = sharedThreshold(sheets.length),
): { reason: string, pages: string[], rules?: string[] } | null {
  const pageLabel = (index: number): string => labels?.[index] ?? `page #${index + 1}`

  if (sheets.length < 2) {
    return {
      reason: 'fewer than 2 pages in group',
      pages: sheets.map((_, i) => pageLabel(i)),
    }
  }

  for (let i = 0; i < sheets.length; i++) {
    const blocked = sheets[i]!.find(chunk => /^@(?:import|charset)\b/i.test(chunk))
    if (blocked) {
      const rule = describeCssRule(blocked)
      const page = pageLabel(i)
      return {
        reason: `${page} contains non-shareable at-rule \`${rule}\``,
        pages: [page],
        rules: [rule],
      }
    }
  }

  const expandedSheets = sheets.map(expandConditionalCssChunks)
  const pagesWith = new Map<string, number>()
  for (const sheet of expandedSheets) {
    for (const chunk of new Set(sheet))
      pagesWith.set(chunk, (pagesWith.get(chunk) ?? 0) + 1)
  }
  const isShared = (chunk: string): boolean => (pagesWith.get(chunk) ?? 0) >= threshold
  if (![...pagesWith.keys()].some(isShared)) {
    return {
      reason: 'no shared rules met the sharing threshold',
      pages: sheets.map((_, i) => pageLabel(i)),
    }
  }

  const conflict = diagnoseCssOrderConflict(expandedSheets.map(sheet => sheet.filter(isShared)), labels)
  if (conflict) {
    return {
      reason: conflict.message,
      pages: conflict.pages,
      rules: conflict.rules,
    }
  }

  return null
}

function contentHash(source: string): string {
  return Bun.hash(source).toString(16).slice(0, 8)
}

function listHtmlFiles(dir: string): string[] {
  const found: string[] = []
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && full.endsWith('.html')) found.push(full)
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  found.sort()
  return found
}

/**
 * Split the generated stylesheet of every page under `outDir`: write the shared
 * sheet to `_stx/` and link it in place of each page's inline sheet, followed by
 * what the page keeps (which `externalizeSharedAssets` then lifts into a file of
 * its own). Pages are left as they are when no safe split exists.
 *
 * A page can opt into sharing the full stylesheet of a named group. The
 * remaining pages still share rules according to the automatic threshold.
 *
 * Runs before `externalizeSharedAssets`; a page whose generated sheet is
 * already a link has nothing to split and is skipped.
 */
export function shareGeneratedCss(
  outDir: string,
  basePath = `/${EXTERNALIZED_ASSET_DIR}`,
  onFallback?: (fallback: NamedCssGroupFallback) => void,
): ShareCssResult {
  const result: ShareCssResult = { pages: 0, sharedBytes: 0, bytesBefore: 0, bytesAfter: 0 }
  const groups = new Map<string, Array<{ file: string, html: string, body: string, chunks: string[] }>>()
  for (const file of listHtmlFiles(outDir)) {
    const html = fs.readFileSync(file, 'utf8')
    const styles = [...html.matchAll(GENERATED_STYLE)]
    // One inline sheet, or the page is not one this pass understands.
    if (styles.length !== 1 || /(?:^|\s)stx-inline(?:\s|=|$)/i.test(styles[0]![1]!) || !styles[0]![2]!.trim())
      continue

    let group = ''
    if (/stx-css-group/i.test(html)) {
      for (const token of headTags(html)) {
        if (!/^<meta\s/i.test(token)) continue
        const attrs = tagAttributes(token)
        if (attrs.name?.toLowerCase() === 'stx-css-group') {
          group = attrs.content?.trim() ?? ''
          break
        }
      }
    }
    let pages = groups.get(group)
    if (!pages) groups.set(group, pages = [])
    pages.push({ file, html, body: styles[0]![2]!, chunks: splitTopLevelCss(styles[0]![2]!) })
  }

  const assetDir = path.join(outDir, EXTERNALIZED_ASSET_DIR)
  const written = new Set<string>()
  for (const [group, pages] of groups) {
    // Pages that opt into a named group share the whole generated stylesheet.
    // Unmarked pages keep the automatic split and can cache its own assets.
    const sheets = pages.map(page => page.chunks)
    const threshold = group ? 1 : undefined
    const plan = planSharedCss(sheets, threshold)
    if (!plan) {
      if (group && pages.length >= 2 && onFallback) {
        const labels = pages.map(page => path.relative(outDir, page.file) || page.file)
        const failure = diagnoseSharedCssFailure(sheets, labels, 1)
        if (failure) {
          onFallback({
            group,
            reason: failure.reason,
            pages: failure.pages,
            ...(failure.rules?.length ? { rules: failure.rules } : {}),
          })
        }
      }
      continue
    }

    const sharedCss = minifyCssText(plan.shared.join('\n'))
    if (!sharedCss)
      continue
    const shared = `css.${contentHash(sharedCss)}.css`
    if (!written.has(shared)) {
      fs.mkdirSync(assetDir, { recursive: true })
      fs.writeFileSync(path.join(assetDir, shared), sharedCss)
      written.add(shared)
      result.shared ??= shared
      result.sharedBytes += sharedCss.length
    }

    const link = `<link data-css="generated" rel="stylesheet" href="${basePath}/${shared}">`
    pages.forEach((page, index) => {
      const kept = plan.pages[index]!
      const remainder = kept.length ? minifyCssText(kept.join('\n')) : ''
      // The shared sheet where the page's sheet was, and what the page keeps
      // right after it: authored styles around them keep their places.
      const html = page.html.replace(GENERATED_STYLE, (_whole, attrs: string) =>
        remainder ? `${link}<style${attrs}>${remainder}</style>` : link)
      fs.writeFileSync(page.file, html)
      result.pages++
      result.bytesBefore += page.body.length
      result.bytesAfter += remainder.length
    })
  }
  return result
}
