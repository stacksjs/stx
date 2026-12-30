/** Parameter bindings shadow ambient helpers only inside their function. */
import { nameSetFormat, namesFormat, persistedMemo } from './persisted-memo'
import { contentKey, renderMemo } from './render-memo'
import { bracketDepths, stripBindingLiterals, stripCommentsAndLiterals } from './strip-literals'

interface Token { text: string, start: number, end: number }
interface Scope { start: number, end: number, bodyStart: number, functionBody: boolean, names: Set<string> }
interface Site { name: string, token: number, declarationToken?: number, file?: boolean, functionScoped?: boolean }
interface LoopScope { headStart: number, headEnd: number, start: number, end: number }
interface TopLevelDeclarationSite { name: string, start: number, nameEnd: number }
interface Analysis {
  code: string
  scopes: Scope[]
  loops: LoopScope[]
  declarations: Set<string>
  sites: Site[]
  tokens: Token[]
  pairs: Map<number, number>
  topLevelSites?: TopLevelDeclarationSite[]
  topLevelNames?: string[]
  enclosing?: Int32Array
  inImport?: Set<number>
}
// Callers alternate original, stripped and bundled scripts. A one-entry cache
// re-tokenized each of them on the next pass (#2158). Retain a small working
// set, bounded by entries and approximate UTF-16 + token-array footprint, and
// register with renderMemo so `clearDevCaches()` releases it (#1945).
const analyses = renderMemo<Analysis>(32, {
  maxBytes: 2 * 1024 * 1024,
  sizeOf: analysis => analysis.code.length * 4 + analysis.tokens.length * 48,
})
// Lightweight declaration summaries keyed by contentKey (never retaining
// source text or token arrays) so component-dense pages with 40+ distinct
// scripts avoid re-scanning top-level declarations or evicting the active
// 32-entry Analysis working set (#1945).
const topLevelSiteCache = persistedMemo<readonly TopLevelDeclarationSite[]>('top-level-sites', 256, {
  write: sites => sites.map(site => [site.name, site.start, site.nameEnd]),
  read: stored => Array.isArray(stored) && stored.every(site => Array.isArray(site) && typeof site[0] === 'string' && typeof site[1] === 'number' && typeof site[2] === 'number')
    ? stored.map(([name, start, nameEnd]) => ({ name, start, nameEnd }))
    : undefined,
})
const topLevelNameCache = persistedMemo('top-level-names', 256, namesFormat)
const unboundNameCache = persistedMemo('unbound-names', 256, nameSetFormat)

const identifier = /^[A-Za-z_$][\w$]*$/
const wordToken = /^[\w$]+$/
const prevWordOrClose = /^(?:[\w$]+|[)\]])$/
const TOKEN_RE = /[A-Za-z_$][\w$]*|=>|\.\.\.|[^\s]/g
const BOUNDARY_RE = /[A-Za-z_$][\w$]*|\d+(?:[.]\d+)?|[^\s]/g
const controls = new Set(['if', 'for', 'while', 'switch', 'with'])
const relationalKeywords = new Set(['in', 'of', 'instanceof'])
const declModifiers = new Set(['async', 'export', 'default', 'abstract'])
const exprPrefixKeywords = new Set(['return', 'throw', 'yield', 'await', 'new'])
// Words that can only start a statement. `function`, `class` and `import(…)`
// can also be an initialiser (`var a=function(){},b=1`), so they are not here.
const statements = new Set(['const', 'let', 'var', 'return', 'if', 'for', 'while', 'do', 'switch', 'try', 'throw', 'export'])

function isOpener(token: string): boolean {
  return token === '(' || token === '[' || token === '{'
}

function isCloser(token: string): boolean {
  return token === ')' || token === ']' || token === '}'
}

function matchesBracket(open: string, close: string): boolean {
  return (open === '(' && close === ')')
    || (open === '[' && close === ']')
    || (open === '{' && close === '}')
}

function hasLineBreak(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const ch = source.charCodeAt(i)
    if (ch === 10 || ch === 13)
      return true
  }
  return false
}

/** The shared literal scanner preserves interpolation code and UTF-16 offsets. */
function tokenize(source: string): { code: string, tokens: Token[] } {
  const code = stripCommentsAndLiterals(source)
  const tokens: Token[] = []
  TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TOKEN_RE.exec(code)) !== null) {
    const start = match.index
    const text = match[0]
    tokens.push({ text, start, end: start + text.length })
  }
  return { code, tokens }
}

function analyze(source: string): Analysis {
  const cached = analyses.get(source)
  if (cached) return cached
  const { code, tokens } = tokenize(source)
  const pairs = new Map<number, number>()
  const stack: number[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index].text
    if (isOpener(token)) stack.push(index)
    else if (isCloser(token)) {
      const open = stack.length > 0 ? stack[stack.length - 1] : undefined
      if (open !== undefined && matchesBracket(tokens[open].text, token)) {
        stack.pop()
        pairs.set(open, index)
        pairs.set(index, open)
      }
    }
  }

  function parts(start: number, end: number): Array<[number, number]> {
    const result: Array<[number, number]> = []
    let begin = start
    for (let index = start; index < end; index++) {
      const text = tokens[index].text
      if (isOpener(text)) {
        const close = pairs.get(index)
        if (close !== undefined && close < end) { index = close; continue }
      }
      if (text === ',') { result.push([begin, index]); begin = index + 1 }
    }
    result.push([begin, end])
    return result
  }
  // Where each declared name is declared, for unboundNames.
  const sites: Site[] = []
  function pattern(start: number, end: number, names: Set<string>, functionScoped = false, declarationToken?: number): void {
    if (tokens[start]?.text === '...') start++
    if (start >= end) return
    const first = tokens[start].text
    if (identifier.test(first)) {
      names.add(first)
      if (names === declarations) sites.push({ name: first, token: start, functionScoped, declarationToken })
      return
    }
    if (first !== '{' && first !== '[') return
    const close = pairs.get(start)
    if (close === undefined || close >= end) return
    for (const [begin, finish] of parts(start + 1, close)) {
      let binding = begin
      if (first === '{') {
        for (let index = begin; index < finish; index++) {
          const text = tokens[index].text
          if (text === ':') { binding = index + 1; break }
          if (text === '=') break
          if (isOpener(text)) {
            const paired = pairs.get(index)
            if (paired !== undefined) index = paired
          }
        }
      }
      pattern(binding, finish, names, functionScoped, declarationToken)
    }
  }
  function parameterNames(start: number, end: number): Set<string> {
    const names = new Set<string>()
    for (const [begin, finish] of parts(start, end)) pattern(begin, finish, names)
    return names
  }
  function expressionEnd(start: number): number {
    let index = start
    for (; index < tokens.length; index++) {
      const token = tokens[index].text
      if (isOpener(token)) {
        const paired = pairs.get(index)
        if (paired !== undefined) { index = paired; continue }
      }
      if (token === ',' || token === ';' || isCloser(token)) break
    }
    return tokens[Math.max(start, index - 1)]?.end ?? code.length
  }

  const declarations = new Set<string>()
  const scopes: Scope[] = []
  for (let index = 0; index < tokens.length; index++) {
    const tokenText = tokens[index].text
    if (tokenText === '=>') {
      const previous = index - 1
      let begin = previous
      let names: Set<string>
      if (tokens[previous]?.text === ')' && pairs.has(previous)) {
        begin = pairs.get(previous)!
        names = parameterNames(begin + 1, previous)
      }
      else if (tokens[previous] && identifier.test(tokens[previous].text)) names = new Set([tokens[previous].text])
      else continue
      const body = index + 1
      const end = tokens[body]?.text === '{' && pairs.has(body) ? tokens[pairs.get(body)!].end : expressionEnd(body)
      scopes.push({ start: tokens[begin].start, end, bodyStart: tokens[body]?.start ?? end, functionBody: true, names })
    }
    else if (tokenText === '(' && pairs.has(index)) {
      const previous = tokens[index - 1]?.text
      if (!previous || controls.has(previous) || (!identifier.test(previous) && previous !== '*' && previous !== ']')) continue
      const close = pairs.get(index)!
      let body = close + 1
      // TypeScript return annotations are still present on the pre-bundle pass.
      if (tokens[body]?.text === ':') {
        body++
        while (body < tokens.length) {
          const bt = tokens[body].text
          if (bt === '{' || bt === '=>' || bt === ';' || bt === '=') break
          body++
        }
      }
      if (tokens[body]?.text !== '{' || !pairs.has(body)) continue
      scopes.push({ start: tokens[index].start, end: tokens[pairs.get(body)!].end, bodyStart: tokens[body].start, functionBody: previous !== 'catch', names: parameterNames(index + 1, close) })
    }
  }
  // Every name the script declares, wherever it is declared.
  //
  // A regex over `const|let|var NAME` saw the first declarator of a list and
  // no other. Minified code declares in lists - `var bi=0,Fr=new Map` - so
  // `Fr` went unseen, and its `Fr.get(s)` read as a model query
  // (`Trail.get(…)`). @stacksjs/mobile's image cache, minified to `J` in
  // the phone build, was auto-imported from @stacksjs/browser that way, and
  // every phone page reported a "J" the client runtime does not provide.
  // Where a declaration list ends: a `;`, the bracket that encloses it (a
  // `for (…)` head), or a line break between two statements under ASI.
  function declarationEnd(start: number): number {
    let index = start
    for (; index < tokens.length; index++) {
      const token = tokens[index].text
      if (isOpener(token)) {
        const paired = pairs.get(index)
        if (paired !== undefined) { index = paired; continue }
      }
      if (token === ';' || isCloser(token)) break
      const previous = tokens[index - 1]
      // The next statement, whatever the previous line ended with (a string
      // is blanked to spaces, so `'x'\nlet b` reaches here after a bare `=`).
      if (index > start && statements.has(token) && previous.text !== '.') break
      if (index > start && hasLineBreak(code, previous.end, tokens[index].start)
        && (wordToken.test(previous.text) || isCloser(previous.text) || previous.text === '"' || previous.text === '\'' || previous.text === '`')
        && identifier.test(token) && !relationalKeywords.has(token))
        break
    }
    return index
  }
  // A let/const in a for head belongs to the loop, not the surrounding
  // function/file. Keeping that range separate preserves a free use after it.
  const loops: LoopScope[] = []
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].text !== 'for') continue
    const head = tokens[index + 1]?.text === 'await' ? index + 2 : index + 1
    if (tokens[head]?.text !== '(' || !pairs.has(head)) continue
    const close = pairs.get(head)!
    const body = close + 1
    const finish = tokens[body]?.text === '{' && pairs.has(body)
      ? pairs.get(body)!
      : declarationEnd(body)
    const end = tokens[finish]?.text === ';' || tokens[finish]?.text === '}'
      ? tokens[finish].end
      : tokens[Math.max(body, finish - 1)]?.end ?? code.length
    loops.push({ headStart: head, headEnd: close, start: tokens[head].start, end })
  }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index].text
    // `obj.var`, `{ let: 1 }` - a property name, not a keyword.
    const previous = tokens[index - 1]?.text
    if (previous === '.' || tokens[index + 1]?.text === ':') continue
    // `as const`, `<const T>` - TypeScript, not a declaration.
    if (previous === 'as' || previous === '<') continue
    if (token === 'const' || token === 'let' || token === 'var') {
      const end = declarationEnd(index + 1)
      // Split on the list's own commas: not those in brackets, nor in a type
      // annotation's arguments (`const m: Map<string, Trail> = …`).
      let begin = index + 1
      let inType = false
      let initialised = false
      let angles = 0
      for (let at = index + 1; at <= end; at++) {
        const text = tokens[at]?.text
        if (at < end && isOpener(text)) {
          const paired = pairs.get(at)
          if (paired !== undefined && paired < end) { at = paired; continue }
        }
        // Only the annotation before the initialiser: a ternary's `:` is not one.
        if (at < end && text === ':' && !initialised) inType = true
        else if (at < end && text === '=' && angles === 0) { inType = false; initialised = true }
        else if (at < end && inType && text === '<') angles++
        else if (at < end && inType && text === '>' && angles > 0) angles--
        else if (at === end || (text === ',' && angles === 0)) {
          pattern(begin, at, declarations, token === 'var', index)
          begin = at + 1
          inType = false
          initialised = false
        }
      }
    }
    else if (token === 'function' || token === 'class') {
      let name = index + 1
      if (tokens[name]?.text === '*') name++
      if (tokens[name] && identifier.test(tokens[name].text) && tokens[name].text !== 'extends') {
        declarations.add(tokens[name].text)
        sites.push({ name: tokens[name].text, token: name, declarationToken: index })
      }
    }
    else if (token === 'import') {
      // `import X from`, `import * as X from`, `import X, { … } from`. Named
      // specifiers are read by the callers, which know their aliases.
      let name = index + 1
      if (tokens[name]?.text === '*' && tokens[name + 1]?.text === 'as') name += 2
      const binding = tokens[name]?.text
      if (binding && identifier.test(binding) && binding !== 'type' && tokens[name + 1]?.text !== '(' && tokens[name + 1]?.text !== '.') {
        declarations.add(binding)
        sites.push({ name: binding, token: name, file: true })
      }
      // Named specifiers bind too, for the whole file: `{ a, b as c }`.
      const brace = tokens[name]?.text === '{' ? name : tokens[name + 1]?.text === ',' && tokens[name + 2]?.text === '{' ? name + 2 : -1
      if (brace !== -1 && pairs.has(brace)) {
        const close = pairs.get(brace)!
        for (const [begin, finish] of parts(brace + 1, close)) {
          let local = finish - 1
          while (local >= begin && !identifier.test(tokens[local].text)) local--
          if (local >= begin && tokens[local].text !== 'type')
            sites.push({ name: tokens[local].text, token: local, file: true })
        }
      }
    }
  }

  const analysis: Analysis = { code, scopes, loops, declarations, sites, tokens, pairs }
  analyses.set(source, analysis)
  return analysis
}

export function parameterAnalysis(source: string): { code: string, declares: (name: string) => boolean, shadows: (name: string, offset: number) => boolean } {
  const analysis = analyze(source)
  return {
    code: analysis.code,
    declares: name => analysis.declarations.has(name),
    shadows: (name, offset) => analysis.scopes.some(scope => offset >= scope.start && offset < scope.end && scope.names.has(name)),
  }
}

/**
 * Every name the script declares: each declarator of a `const`/`let`/`var`
 * list (destructuring included), function and class names, and default or
 * namespace imports. Parameters are scoped instead; see parameterAnalysis.
 */
export function declaredNames(source: string): Set<string> {
  return new Set(analyze(source).declarations)
}

function getTopLevelDeclarationSites(source: string, analysis: Analysis): TopLevelDeclarationSite[] {
  if (analysis.topLevelSites !== undefined)
    return analysis.topLevelSites

  let hasCandidateSite = false
  for (let i = 0; i < analysis.sites.length; i++) {
    const site = analysis.sites[i]!
    if (!site.file && site.declarationToken !== undefined) {
      hasCandidateSite = true
      break
    }
  }
  if (!hasCandidateSite) {
    analysis.topLevelSites = []
    return analysis.topLevelSites
  }

  const masked = stripBindingLiterals(source)
  const { depths } = bracketDepths(masked)
  // Binding boundaries differ from the general analysis tokens (literal
  // endings matter for ASI). Scan them once, then locate each declaration's
  // preceding token, rather than tokenizing its entire source prefix again.
  const boundaries: Array<{ text: string, index: number }> = []
  BOUNDARY_RE.lastIndex = 0
  let boundaryMatch: RegExpExecArray | null
  while ((boundaryMatch = BOUNDARY_RE.exec(masked)) !== null) {
    boundaries.push({ text: boundaryMatch[0], index: boundaryMatch.index })
  }

  const result: TopLevelDeclarationSite[] = []
  for (const site of analysis.sites) {
    if (site.file || site.declarationToken === undefined) continue
    const keyword = analysis.tokens[site.declarationToken]!
    if (depths[keyword.start] !== 0) continue
    let low = 0
    let high = boundaries.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (boundaries[middle]!.index < keyword.start) low = middle + 1
      else high = middle
    }
    let previousIndex = low - 1
    let previous = boundaries[previousIndex--]
    if (previous?.text === 'declare') continue
    if (keyword.text === 'function' || keyword.text === 'class') {
      while (previous && declModifiers.has(previous.text)) previous = boundaries[previousIndex--]
      if (previous && previous.text !== ';' && previous.text !== '}') {
        if (!hasLineBreak(masked, previous.index + previous.text.length, keyword.start)
          || !prevWordOrClose.test(previous.text)
          || exprPrefixKeywords.has(previous.text)) {
          continue
        }
      }
    }
    result.push({ name: site.name, start: keyword.start, nameEnd: analysis.tokens[site.token].end })
  }
  analysis.topLevelSites = result
  return result
}

/** Module declarations only; expressions, nested bindings and literal text never export names. */
export function topLevelDeclarationSites(source: string): TopLevelDeclarationSite[] {
  const key = contentKey(source)
  const cached = topLevelSiteCache.get(key)
  if (cached !== undefined)
    return cached.slice()
  const sites = getTopLevelDeclarationSites(source, analyze(source))
  topLevelSiteCache.set(key, sites)
  return sites.slice()
}

export function topLevelDeclaredNames(source: string): string[] {
  const key = contentKey(source)
  const cached = topLevelNameCache.get(key)
  if (cached !== undefined)
    return cached.slice()
  const analysis = analyze(source)
  if (analysis.topLevelNames === undefined) {
    const sites = getTopLevelDeclarationSites(source, analysis)
    topLevelSiteCache.set(key, sites)
    analysis.topLevelNames = [...new Set(sites.map(site => site.name))].sort()
  }
  topLevelNameCache.set(key, analysis.topLevelNames)
  return analysis.topLevelNames.slice()
}

function getUnboundTokenIndex(analysis: Analysis): { enclosing: Int32Array, inImport: Set<number> } {
  if (analysis.enclosing !== undefined && analysis.inImport !== undefined)
    return { enclosing: analysis.enclosing, inImport: analysis.inImport }

  const { tokens, pairs } = analysis
  // The innermost '{' enclosing each token, or -1 for the file.
  const enclosing = new Int32Array(tokens.length)
  const open: number[] = []
  // `import { a as b }`: the imported name is a module's export, not a use.
  const inImport = new Set<number>()
  for (let index = 0; index < tokens.length; index++) {
    enclosing[index] = open.length ? open[open.length - 1]! : -1
    const text = tokens[index].text
    if (text === '{' && pairs.has(index)) open.push(index)
    else if (text === '}' && open.length && pairs.get(index) === open[open.length - 1]) open.pop()
    else if (text === 'import' && tokens[index - 1]?.text !== '.') {
      // Only `import {`, `import type {` or `import X, {`: anything else
      // (a side-effect import, `import(`) has no specifier braces to skip.
      let at = index + 1
      if (tokens[at]?.text === 'type') at++
      if (tokens[at] && identifier.test(tokens[at].text) && tokens[at + 1]?.text === ',') at += 2
      if (tokens[at]?.text === '{' && pairs.has(at)) {
        const close = pairs.get(at)!
        for (let inner = at + 1; inner < close; inner++) inImport.add(inner)
      }
    }
  }
  analysis.enclosing = enclosing
  analysis.inImport = inImport
  return { enclosing, inImport }
}

/**
 * Which of `candidates` the source uses without binding them itself: a
 * mention that no declaration of the same name encloses, and no parameter
 * shadows. Block declarations bind their block, loop-head declarations their
 * loop, and var declarations their enclosing function (or the file). A
 * property (`x.name`), a key (`{ name: … }`) and a declaration itself are not uses.
 *
 * What it is for: a bundle that inlined a module refers to that module's
 * functions by name, and those mentions must not pull in a second, global
 * copy of the same functions (composable-loader's reachability scan).
 */
function allUnboundNames(source: string): ReadonlySet<string> {
  const key = contentKey(source)
  const cached = unboundNameCache.get(key)
  if (cached !== undefined)
    return cached

  const analysis = analyze(source)
  const { scopes, loops, sites, tokens, pairs } = analysis
  const { enclosing, inImport } = getUnboundTokenIndex(analysis)
  const declaredAt = new Set<number>()
  const ranges = new Map<string, Array<[number, number]>>()
  for (const site of sites) {
    declaredAt.add(site.token)
    const brace = site.file ? -1 : enclosing[site.token]!
    let range: [number, number] = brace === -1 ? [0, Number.POSITIVE_INFINITY] : [tokens[brace].start, tokens[pairs.get(brace)!].end]
    if (site.functionScoped) {
      const at = tokens[site.token].start
      const owner = scopes.filter(scope => scope.functionBody && at >= scope.bodyStart && at < scope.end)
        .sort((a, b) => (a.end - a.bodyStart) - (b.end - b.bodyStart))[0]
      range = owner ? [owner.bodyStart, owner.end] : [0, Number.POSITIVE_INFINITY]
    }
    else if (!site.file) {
      const owner = loops.filter(loop => site.token > loop.headStart && site.token < loop.headEnd)
        .sort((a, b) => (a.headEnd - a.headStart) - (b.headEnd - b.headStart))[0]
      if (owner) range = [owner.start, owner.end]
    }
    const list = ranges.get(site.name)
    if (list) list.push(range)
    else ranges.set(site.name, [range])
  }
  const unbound = new Set<string>()
  for (let index = 0; index < tokens.length; index++) {
    const name = tokens[index].text
    const first = name.charCodeAt(0)
    if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95 || first === 36)) continue
    if (unbound.has(name) || declaredAt.has(index) || inImport.has(index)) continue
    const previous = tokens[index - 1]?.text
    if (previous === '#' || previous === '.' && tokens[index - 2]?.text !== '..') continue
    if (tokens[index + 1]?.text === ':' && (previous === '{' || previous === ',')) continue
    const at = tokens[index].start
    if (ranges.get(name)?.some(([from, to]) => at >= from && at < to)) continue
    if (scopes.some(scope => at >= scope.start && at < scope.end && scope.names.has(name))) continue
    unbound.add(name)
  }
  unboundNameCache.set(key, unbound)
  return unbound
}

export function unboundNames(source: string, candidates: ReadonlySet<string>): Set<string> {
  if (candidates.size === 0)
    return new Set()
  const unbound = allUnboundNames(source)
  const found = new Set<string>()
  if (candidates.size < unbound.size) {
    for (const name of candidates) {
      if (unbound.has(name)) found.add(name)
    }
  }
  else {
    for (const name of unbound) {
      if (candidates.has(name)) found.add(name)
    }
  }
  return found
}

/** Await at module scope, using the same lexical function boundaries as binding injection. */
export function hasTopLevelAwait(source: string): boolean {
  // Text with no await at all has none at the top level, and needs none of
  // the tokenizing below, which allocates an object per token.
  if (!source.includes('await')) return false
  const analysis = analyze(stripBindingLiterals(source))
  return analysis.tokens.some((token, index) => {
    if (token.text !== 'await') return false
    if (analysis.tokens[index - 1]?.text === '.' || analysis.tokens[index + 1]?.text === ':') return false
    // An object/class method called `await` is a property name, not an operator.
    const next = index + 1
    if (analysis.tokens[next]?.text === '(' && analysis.tokens[(analysis.pairs.get(next) ?? -2) + 1]?.text === '{') return false
    return !analysis.scopes.some(scope => scope.functionBody && scope.start <= token.start && token.start < scope.end)
  })
}
