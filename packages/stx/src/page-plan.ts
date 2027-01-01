/**
 * Page plans: a page compiled once, then filled in for each request.
 *
 * A render works on the whole document in one string pass after another, and
 * most of what those passes do is the same for every request: the client
 * script, the shell and every partial are read again to reach the same text. A
 * plan does that work once. Each server directive in the source is replaced by
 * a mark, the ordinary pipeline renders the marked page with every branch and
 * partial in place, and the finished document is cut at the marks. A request
 * then runs the page's server script and walks the pieces.
 *
 * Two rules keep a plan honest:
 *
 *   - The pipeline renders the marked page WITHOUT the request's data in scope,
 *     so nothing of one request can be part of a plan.
 *   - Anything the marks cannot stand for makes the page unplannable, and it
 *     renders as it always did. There is no approximate plan.
 *
 * @module page-plan
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { startsDocument } from './document-shell'
import { BUILD_ID_META, getBuildId } from './build-id'
import { minifiesClientCode } from './env'
import { clientPayloadReference, clientPayloadTag } from './client-payload'
import { clientScriptNames } from './stx-virtual-ts'
import { requestBindingsTag } from './csp-precompile'
import { escapeAttributeValue, escapeHtmlValue, escapeWithClassifiedContext, evaluateExpression, expressionUsesOnlyContextVars } from './expressions'
import { classifyHtmlInterpolation, type HtmlInterpolationContext, UnsafeInterpolationContextError } from './interpolation-context'
import { loopBoundNames, parseLoopBinding, readsAnyName } from './loop-binding'
import { findMustacheEnd } from './mustache-span'
import { persistedMemo } from './persisted-memo'
import { hasPlanMark, planMark, planMarkPattern } from './plan-marks'
import { hasAutoLayoutCandidate, processDirectives } from './process'
import { evaluateCompiledExpression, freeIdentifiers, getExpressionSafetyRule, safeEvaluateCondition, safeEvaluateObject, SANITIZE_CACHE } from './safe-evaluator'
import { BOOLEAN_ATTRS, reactiveLoopScopes, resolveClassBinding, SERVER_BINDING_BUILTINS } from './server-bindings'
import { escapeSeoText } from './seo'
import { extractClientSignalNames } from './signal-processing'
import { isRuntimeOwnedColonAttr } from './runtime-globals'
import type { StxOptions } from './types'

type Context = Record<string, any>

/** Why a page has no plan. Its message names the construct, for `debug`. */
export class UnplannablePage extends Error {}

/** A value was not what the plan was compiled for; render this request in full. */
export class PlanBailout extends Error {}

interface Value { type: 'value', expression: string, raw: boolean, context: HtmlInterpolationContext, after: string, classes: boolean }
/** A value the SEO tags repeat. */
interface SeoText { type: 'seo', expression: string }
interface Binding { type: 'binding', name: string, expression: string }
interface Branch { condition: string | null, children: PlanNode[] }
interface Choice { type: 'if', branches: Branch[] }
interface Loop { type: 'each', list: string, item: string, index: string | null, valueFirst: boolean, children: PlanNode[] }
interface Scope { type: 'with', variables: string, children: PlanNode[] }
interface PayloadTable { type: 'payload' }
/** Which run of the server this is, for a client to notice a new one. */
interface BuildId { type: 'build-id' }
interface PayloadRead { type: 'payload-read', name: string }
/** An attribute the browser evaluates that has server values written into it. */
interface ClientExpression { type: 'client-expression', name: string, quote: string, children: PlanNode[] }
interface RequestBindings { type: 'request-bindings' }
/** Where styles go that only this request's components have: before one the page has, or after them all. */
interface ComponentStyles { type: 'styles', before: string }

/** What a component given server data rendered. */
interface Component { type: 'component', index: number }

type PlanNode = string | Component | Value | Binding | Choice | Loop | Scope | PayloadTable | PayloadRead | ClientExpression | RequestBindings | BuildId | SeoText | ComponentStyles

type Mark =
  | Value
  | Binding
  | { type: 'if', condition: string }
  | { type: 'elseif', condition: string }
  | { type: 'else' }
  | { type: 'endif' | 'endeach' | 'endwith' }
  | { type: 'each', list: string, item: string, index: string | null, valueFirst: boolean }
  | { type: 'with', variables: string }
  | { type: 'component', index: number }
  | { type: 'endcomponent' }

export interface PagePlan {
  nodes: PlanNode[]
  /** Payload entries that are the same for every request, by their JSON. */
  payload: Array<[json: string, key: string]>
  payloadNames: string[]
  components: PlannedComponents | null
  /** Classes the page's stylesheet answers for. */
  classes: string[]
  /** How many of them came with a request's values. */
  addedClasses: number
  /** The generated files the page links. */
  assets: string[]
}

/**
 * The page's components that take server data, on a page of their own. When
 * their data changes, that page is rendered again and nothing else is.
 */
interface PlannedComponents {
  template: string
  /** The server values they are given. */
  names: string[]
  clientNames: string[]
  signalNames: string[]
  /** What the page around the components must keep saying, besides their styles and the files it links. */
  around: string
  /** Whether the page loads the runtime without them. */
  runtime: boolean
  /** The styles they brought when the page was compiled. */
  styles: string[]
}

/** Where the scanner is in the markup. */
interface Position { tag: string | null, component: boolean, quote: string, attribute: string }

/** Directives that read the request, or that change more than the place they are written in. */
const UNSUPPORTED_DIRECTIVES = new Set([
  'auth', 'guest', 'can', 'cannot', 'csrf', 'method', 'error', 'errors', 'hasErrors', 'env', 'production', 'development', 'staging', 'testing',
  'for', 'endfor', 'forelse', 'endforelse', 'while', 'endwhile', 'switch', 'case', 'default', 'endswitch', 'unless', 'endunless', 'isset', 'endisset', 'empty', 'endempty',
  'break', 'continue', 'each', 'includeIf', 'includeFirst', 'partial', 'component', 'endcomponent', 'slot', 'endslot',
  'js', 'endjs', 'ts', 'endts', 'json', 'once', 'endonce', 'memo', 'endmemo', 'stream', 'endstream', 'defer', 'enddefer',
  'section', 'endsection', 'yield', 'extends', 'layout', 'push', 'endpush', 'prepend', 'endprepend', 'stack', 'parent',
  'translate', 'markdown', 'endmarkdown', 'head', 'endhead', 'title', 'meta', 'seo', 'structuredData', 'csp', 'session', 'status', 'route', 'old',
])

const DIRECTIVES = /\{\{|\{!!|@@|@\{\{|@([a-zA-Z]+)/g
const MAX_PARTIAL_DEPTH = 32

function closingParen(text: string, open: number): number {
  let depth = 0
  let quote = ''
  for (let i = open; i < text.length; i++) {
    const c = text[i]!
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    }
    else if (c === '"' || c === '\'' || c === '`') quote = c
    else if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) return i
    }
  }
  return -1
}

function topLevelComma(text: string): number {
  let depth = 0
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    }
    else if (c === '"' || c === '\'' || c === '`') quote = c
    else if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) return i
  }
  return -1
}

/** The names an include's `{ name: value }` declares. */
function variableNames(variables: string): string[] {
  const inner = variables.trim()
  if (!inner.startsWith('{') || !inner.endsWith('}')) throw new UnplannablePage(`include variables ${inner}`)
  const names: string[] = []
  let rest = inner.slice(1, -1)
  while (rest.trim()) {
    const end = topLevelComma(rest)
    const entry = (end === -1 ? rest : rest.slice(0, end)).trim()
    rest = end === -1 ? '' : rest.slice(end + 1)
    if (!entry) continue
    const name = /^(?:([A-Za-z_$][\w$]*)|'([^']+)'|"([^"]+)")\s*(?::|$)/.exec(entry)
    if (!name) throw new UnplannablePage(`include variable ${entry}`)
    names.push(name[1] ?? name[2] ?? name[3]!)
  }
  return names
}

function loopNames(itemVar: string): { item: string, index: string | null, valueFirst: boolean } {
  const pair = /^([A-Za-z_$][\w$]*)\s*(=>|,)\s*([A-Za-z_$][\w$]*)$/.exec(itemVar)
  if (pair) return pair[2] === '=>' ? { item: pair[3]!, index: pair[1]!, valueFirst: false } : { item: pair[1]!, index: pair[3]!, valueFirst: true }
  if (!/^[A-Za-z_$][\w$]*$/.test(itemVar)) throw new UnplannablePage(`loop variable ${itemVar}`)
  return { item: itemVar, index: null, valueFirst: false }
}

/** What the arrow functions written in an expression call their arguments, when those are plain names. */
function arrowParameters(expression: string): Context {
  const names: Context = {}
  for (const [, one, several] of expression.matchAll(/(?:([A-Za-z_$][\w$]*)|\(([\w$\s,]*)\))\s*=>/g)) {
    for (const name of (one ?? several!).split(',')) if (name.trim()) names[name.trim()] = null
  }
  return names
}

/** A page's text, with the blocks that decide its scripts, styles, and head tags taken out. */
type HeadPart = string | { branches: Array<{ condition: string | null, parts: HeadPart[] }> }

export interface HeadBlocks { parts: HeadPart[], clientNames: ReadonlySet<string> }

/** The same, as where each piece of text starts and ends. */
type HeadRange = [start: number, end: number] | { branches: Array<{ condition: string | null, parts: HeadRange[] }> }

interface FoundHeadBlocks { parts: HeadRange[] | null, clientNames: string[] }

const HEAD_ELEMENTS = new Set(['html', 'head', 'title', 'base', 'link', 'meta', 'script', 'style'])

function resolvePartial(name: string, from: string, options: StxOptions): string {
  const file = name.endsWith('.stx') ? name : `${name}.stx`
  return path.normalize(file.startsWith('./') || file.startsWith('../')
    ? path.resolve(path.dirname(from), file)
    : path.resolve(options.partialsDir ?? path.dirname(from), file))
}

const isHeadRange = (part: unknown): part is HeadRange => Array.isArray(part)
  ? part.length === 2 && part.every(Number.isInteger)
  : Array.isArray((part as { branches?: unknown } | null)?.branches)
    && (part as { branches: Array<{ condition: unknown, parts: unknown }> }).branches.every(({ condition, parts }) => (condition === null || typeof condition === 'string') && Array.isArray(parts) && parts.every(isHeadRange))

/** Kept between starts by a hash of the page, whose text this would otherwise hold twice. */
const foundHeadBlocks = persistedMemo<FoundHeadBlocks>('head-blocks', 256, {
  write: found => found,
  read: (stored) => {
    const { parts, clientNames } = (stored ?? {}) as Partial<FoundHeadBlocks>
    const isFound = (parts === null || (Array.isArray(parts) && parts.every(isHeadRange))) && Array.isArray(clientNames) && clientNames.every(name => typeof name === 'string')
    return isFound ? { parts, clientNames } : undefined
  },
})

/** Whether a page's partial has a script, which the page then has as well. */
function hasScript(partial: string, filePath: string, options: StxOptions): boolean {
  const file = resolvePartial(partial, filePath, options)
  return existsSync(file) && /<script\b/i.test(readFileSync(file, 'utf8'))
}

/**
 * Find the `@if` blocks that decide which scripts, styles, and head tags a page
 * has. The pipeline gathers those from all over the page, so there is no one
 * place in the finished page for a plan to put them back in. `null` without any.
 */
export function findHeadBlocks(template: string, filePath: string, options: StxOptions): HeadBlocks | null {
  const text = template.replace(/\{\{--[\s\S]*?--\}\}/g, '')
  const scripted = new Set<string>()
  for (const [, , partial] of text.matchAll(/@include\s*\(\s*(['"])([^'"]+)\1/g)) {
    if (!scripted.has(partial!) && hasScript(partial!, filePath, options)) scripted.add(partial!)
  }
  const key = [Bun.hash(text).toString(36), text.length, ...[...scripted].sort()].join('\0')
  let found = foundHeadBlocks.get(key)
  if (!found) foundHeadBlocks.set(key, found = locateHeadBlocks(text, scripted))
  if (!found.parts) return null
  const cut = (parts: HeadRange[]): HeadPart[] => parts.map(part => Array.isArray(part)
    ? text.slice(part[0], part[1])
    : { branches: part.branches.map(({ condition, parts: inner }) => ({ condition, parts: cut(inner) })) })
  return { parts: cut(found.parts), clientNames: new Set(found.clientNames) }
}

function locateHeadBlocks(text: string, scripted: ReadonlySet<string>): FoundHeadBlocks {
  const none: FoundHeadBlocks = { parts: null, clientNames: [] }
  interface Frame { isLoop: boolean, start: number, hasHead: boolean, branches: Array<{ condition: string | null, parts: HeadRange[] }>, cursor: number }
  const page: Frame = { isLoop: false, start: 0, hasHead: false, branches: [{ condition: null, parts: [] }], cursor: 0 }
  const open: Frame[] = [page]
  const token = /<!--|<([a-z][\w-]*)|@(if|elseif|else|endif|foreach|endforeach|include)\b/gi
  let isLeading = true
  const holdHead = (): void => { for (const frame of open) frame.hasHead = true }
  const finish = (frame: Frame, end: number): void => { frame.branches.at(-1)!.parts.push([frame.cursor, end]) }

  for (let found = token.exec(text); found; found = token.exec(text)) {
    const at = found.index
    if (found[0] === '<!--') {
      const close = text.indexOf('-->', at)
      if (close === -1) break
      token.lastIndex = close + 3
      continue
    }
    const element = found[1]?.toLowerCase()
    if (element) {
      if (!HEAD_ELEMENTS.has(element)) isLeading = false
      if (element === 'script' || element === 'style') {
        holdHead()
        const close = new RegExp(`</${element}\\s*>`, 'gi')
        close.lastIndex = at
        if (!close.exec(text)) return none
        token.lastIndex = close.lastIndex
      }
      else if (isLeading && (element === 'link' || element === 'meta')) { holdHead() }
      continue
    }

    const name = found[2]!
    let end = token.lastIndex
    let args = ''
    if (name !== 'else' && !name.startsWith('end')) {
      while (text[end] === ' ') end++
      if (text[end] !== '(') continue
      const close = closingParen(text, end)
      if (close === -1) return none
      args = text.slice(end + 1, close).trim()
      end = token.lastIndex = close + 1
    }
    const frame = open.at(-1)!
    if (name === 'include') {
      const partial = /^(['"])([^'"]+)\1/.exec(args)?.[2]
      if (open.length > 1 && partial && scripted.has(partial)) holdHead()
    }
    else if (name === 'if' || name === 'foreach') {
      open.push({ isLoop: name === 'foreach', start: at, hasHead: false, branches: [{ condition: args, parts: [] }], cursor: end })
    }
    else {
      if (frame === page || frame.isLoop !== (name === 'endforeach')) return none
      finish(frame, at)
      if (name === 'elseif' || name === 'else') {
        frame.branches.push({ condition: name === 'else' ? null : args, parts: [] })
        frame.cursor = end
        continue
      }
      open.pop()
      // A block in a loop may be decided differently each time around.
      if (frame.isLoop || !frame.hasHead || open.some(({ isLoop }) => isLoop)) continue
      const outer = open.at(-1)!
      finish(outer, frame.start)
      outer.branches.at(-1)!.parts.push({ branches: frame.branches })
      outer.cursor = end
    }
  }
  if (open.length > 1 || page.branches[0]!.parts.length === 0) return none
  finish(page, text.length)
  return { parts: page.branches[0]!.parts, clientNames: [...extractClientSignalNames(text)] }
}

/** The page with those blocks decided, and which way. `null` when the browser has a say in one. */
export function settleHeadBlocks({ parts, clientNames }: HeadBlocks, context: Context): { choices: string, template: string } | null {
  let choices = ''
  const settle = (pieces: HeadPart[]): string | null => {
    let settled = ''
    for (const piece of pieces) {
      if (typeof piece === 'string') { settled += piece; continue }
      let chosen = -1
      for (const [i, { condition }] of piece.branches.entries()) {
        if (condition !== null && (readsAnyName(condition, clientNames) || !expressionUsesOnlyContextVars(condition, { ...context, ...arrowParameters(condition) }))) return null
        if (condition !== null && !safeEvaluateCondition(condition, context)) continue
        chosen = i
        break
      }
      choices += `${chosen},`
      const inner = chosen === -1 ? '' : settle(piece.branches[chosen]!.parts)
      if (inner === null) return null
      settled += inner
    }
    return settled
  }
  const template = settle(parts)
  return template === null ? null : { choices, template }
}

/** Replaces the server's part of a page with marks. */
class Marker {
  readonly marks: Mark[] = []
  /** Marks padded with a space on each side, to stay an attribute of their own. */
  readonly padded = new Set<number>()
  /** The quote around each mark written inside an attribute's value. */
  readonly quotes = new Map<number, string>()
  /** Values written where only the page's own names are in scope. */
  readonly pageValues = new Set<number>()
  /** Server values given to components, and the elements that take them. */
  readonly componentNames = new Set<string>()
  readonly components: Array<{ source: string, fed: boolean }> = []
  /** Partials with a client script. The pipeline includes these, marks and all, for each is a scope of its own. */
  readonly partials = new Map<string, string>()
  private chunks: string[] = []
  /** Blocks open around the text being marked, in every file. */
  private openBlocks = 0

  constructor(
    private readonly files: Set<string>,
    private readonly options: StxOptions,
    /** The browser's signals, which decide who evaluates text and blocks. */
    private clientNames: ReadonlySet<string>,
    /** Everything the page's client scripts declare, which decides bindings. */
    private declaredNames: ReadonlySet<string>,
  ) {}

  get output(): string { return this.chunks.join('') }

  private add(mark: Mark, position: Position): void {
    const id = this.marks.push(mark) - 1
    const pad = position.tag !== null && (position.quote === '' || position.attribute === 'class')
    if (pad) this.padded.add(id)
    if (position.quote) this.quotes.set(id, position.quote)
    this.chunks.push(pad ? ` ${planMark(id)} ` : planMark(id))
  }

  /** A partial with client code of its own, left for the pipeline to include. */
  private markScriptedPartial(source: string, partial: string, target: RegExpExecArray, known: Context, local: ReadonlySet<string>, position: Position, depth: number): void {
    const [, , written, variables] = target
    if (this.openBlocks > 0) throw new UnplannablePage(`${partial}: a script in a block`)
    if (/<script\b[^>]*\bserver\b/i.test(source)) throw new UnplannablePage(`${partial}: a server script`)
    if (variables || local.size > 0) throw new UnplannablePage(`${partial}: a script in a partial given values`)
    if (this.partials.has(partial)) throw new UnplannablePage(`${partial}: a partial with a script, included twice`)
    if (position.tag !== null) throw new UnplannablePage(`${partial}: a script inside a tag`)
    // Its path is written from there.
    if (depth > 1) throw new UnplannablePage(`${partial}: a script in a partial of a partial`)
    this.partials.set(partial, '')
    const outer = { chunks: this.chunks, clientNames: this.clientNames, declaredNames: this.declaredNames }
    this.chunks = []
    this.clientNames = new Set([...outer.clientNames, ...extractClientSignalNames(source)])
    this.declaredNames = new Set([...outer.declaredNames, ...clientScriptNames(source)])
    this.mark(source, partial, known, local, position, false, depth)
    this.partials.set(partial, this.output)
    Object.assign(this, outer)
    this.chunks.push(`@include('${written}')`)
  }

  /**
   * `known` holds what the server can read here; `local` the names of loops and
   * includes around this text, which the browser never has.
   */
  mark(text: string, file: string, known: Context, local: ReadonlySet<string>, position: Position, isPage: boolean, depth = 0): void {
    if (depth > MAX_PARTIAL_DEPTH) throw new UnplannablePage(`includes nested ${depth} deep in ${file}`)
    const clientLoops = reactiveLoopScopes(text)
    const blocks: Array<{ type: 'if' | 'each', at: Position, known: Context, local: ReadonlySet<string>, closed: boolean }> = []
    let cursor = 0
    let copied = 0
    let openTag = -1
    let fedComponent = -1

    const copyTo = (end: number): void => {
      if (end > copied) this.chunks.push(text.slice(copied, end))
      copied = end
    }
    const clientNamesAt = (at: number): string[] => clientLoops.flatMap(loop => at >= loop.start && at < loop.end ? loop.names : [])
    /** Whether the server evaluates this, as the pipeline would decide it. */
    const isServers = (expression: string, at: number, readable = known): boolean => {
      const loops = clientNamesAt(at)
      const servers = !readsAnyName(expression, this.clientNames) && !(loops.length > 0 && readsAnyName(expression, loops))
        && expressionUsesOnlyContextVars(expression, readable)
      if (!servers && local.size > 0 && readsAnyName(expression, local))
        throw new UnplannablePage(`${file}: "${expression}" reads both a server loop and the browser`)
      return servers
    }
    /** For what a block or an include takes: the server runs it, with whatever functions are written in it. */
    const demandServers = (expression: string, at: number): void => {
      if (!isServers(expression, at, { ...known, ...arrowParameters(expression) })) throw new UnplannablePage(`${file}: "${expression}" is not the server's alone`)
    }

    /** The whole of a component that takes server data, between marks of its own. */
    const takeComponent = (element: string, tagEnd: number): void => {
      const start = openTag
      const isFed = fedComponent !== -1
      fedComponent = -1
      const content = cursor
      if (text[tagEnd - 1] !== '/') {
        const close = text.indexOf(`</${element}>`, tagEnd)
        if (close === -1) throw new UnplannablePage(`${file}: unclosed <${element}>`)
        cursor = close + element.length + 3
      }
      const source = text.slice(start, cursor)
      const isWhole = copied <= start && !/\{\{|\{!!|@[a-zA-Z]+\s*\(/.test(source)
      if (!isFed) {
        // Fixed, but components are numbered across the page.
        if (isWhole) this.components.push({ source, fed: false })
        else cursor = content
        return
      }
      if (!isWhole) throw new UnplannablePage(`${file}: server values in <${element}>`)
      copyTo(start)
      this.add({ type: 'component', index: this.components.filter(({ fed }) => fed).length }, position)
      this.components.push({ source, fed: true })
      copyTo(cursor)
      this.add({ type: 'endcomponent' }, position)
    }

    const skipRawBody = (element: string): void => {
      if (!isPage && !this.partials.has(file)) throw new UnplannablePage(`${file}: <${element}> in a partial`)
      if (this.openBlocks > 0) throw new UnplannablePage(`${file}: <${element}> in a block`)
      const close = new RegExp(`</${element}\\s*>`, 'gi')
      close.lastIndex = cursor
      const found = close.exec(text)
      if (!found) throw new UnplannablePage(`${file}: unclosed <${element}>`)
      const body = text.slice(cursor, found.index)
      for (const value of body.matchAll(/\{\{([\s\S]*?)\}\}|\{!!([\s\S]*?)!!\}/g)) {
        if (isServers((value[1] ?? value[2]!).trim(), cursor)) throw new UnplannablePage(`${file}: server values in <${element}>`)
      }
      cursor = found.index + found[0].length
    }

    /** Move through plain markup up to `end`, keeping `position` right. */
    const advance = (end: number): void => {
      while (cursor < end) {
        if (position.tag === null) {
          const open = text.indexOf('<', cursor)
          if (open === -1 || open >= end) { cursor = end; return }
          if (text.startsWith('<!--', open)) {
            const close = text.indexOf('-->', open + 4)
            cursor = close === -1 ? text.length : close + 3
            continue
          }
          const name = /^<\/?([A-Za-z][\w:-]*)/.exec(text.slice(open, open + 64))
          if (!name) { cursor = open + 1; continue }
          if (text[open + 1] === '/') {
            const close = text.indexOf('>', open)
            cursor = close === -1 ? text.length : close + 1
            continue
          }
          position.tag = name[1]!
          position.component = /[A-Z-]/.test(name[1]!)
          openTag = open
          cursor = open + name[0].length
        }
        else if (position.quote) {
          const close = text.indexOf(position.quote, cursor)
          if (close === -1 || close >= end) { cursor = end; return }
          cursor = close + 1
          position.quote = ''
          position.attribute = ''
        }
        else {
          const next = /["'>]|\s:[\w-]+\s*=\s*"/g
          next.lastIndex = cursor
          const found = next.exec(text)
          if (!found || found.index >= end) { cursor = end; return }
          const c = found[0]
          if (c === '>') {
            const element = position.tag!
            position.tag = null
            cursor = found.index + 1
            if (/^(?:script|style)$/i.test(element)) skipRawBody(element)
            else if (/[A-Z]/.test(element) || fedComponent !== -1) takeComponent(element, found.index)
          }
          else if (c.length === 1) {
            position.quote = c
            position.attribute = /([^\s"'<>=/]+)\s*=\s*$/.exec(text.slice(Math.max(0, found.index - 80), found.index))?.[1]?.toLowerCase() ?? ''
            cursor = found.index + 1
          }
          else bind(found.index + 1, found.index + c.length)
        }
      }
    }

    /** `:name="…"` in an open tag: the server's own becomes a mark, the browser's stays. */
    const bind = (start: number, valueStart: number): void => {
      const close = text.indexOf('"', valueStart)
      if (close === -1) throw new UnplannablePage(`${file}: unclosed attribute`)
      const name = text.slice(start + 1, text.indexOf('=', start)).trim()
      const written = text.slice(valueStart, close)
      // Who owns a binding is decided by its code, not by the values written into it.
      const expression = written.replace(/\{\{[\s\S]*?\}\}/g, '0')
      const stay = (): void => {
        position.quote = '"'
        position.attribute = `:${name.toLowerCase()}`
        cursor = valueStart
      }
      // Its own values, or a loop the pipeline would run on the server.
      const root = /^\s*([A-Za-z_$][\w$]*)/.exec(expression)?.[1]
      if (name === 'for') {
        const list = /\s(?:in|of)\s+([\s\S]+)$/.exec(expression)?.[1] ?? ''
        const listRoot = /^\s*([A-Za-z_$][\w$]*)\s*(\(?)/.exec(list)
        if (listRoot && !listRoot[2] && listRoot[1]! in known && !this.clientNames.has(listRoot[1]!))
          throw new UnplannablePage(`${file}: :for over server data (${list})`)
      }
      if (position.component) {
        // The component renders inside the plan, so what it is given is part of it.
        for (const read of freeIdentifiers(expression)) {
          if (local.has(read)) throw new UnplannablePage(`${file}: a component in a server loop`)
          if (read in known && !this.declaredNames.has(read)) {
            this.componentNames.add(read)
            fedComponent = openTag
          }
        }
        return stay()
      }
      const loops = clientNamesAt(start)
      const clients = isRuntimeOwnedColonAttr(name)
        || (expression.includes('()') && !expression.includes('.get('))
        || expression.includes('$store') || expression.includes('$ref')
        || (root !== undefined && !(root in known) && !SERVER_BINDING_BUILTINS.has(root))
        || readsAnyName(expression, this.declaredNames)
        || loops.length > 0
        || this.readsUnknown(expression, known, `${file}: :${name}`)
      if (clients) {
        if (local.size > 0 && readsAnyName(expression, local))
          throw new UnplannablePage(`${file}: :${name}="${expression}" reads a server loop in the browser`)
        return stay()
      }
      const rule = getExpressionSafetyRule(`(${expression})`)
      if (rule) throw new UnplannablePage(`${file}: :${name}="${expression}" is rejected (${rule})`)
      if (/\{\{|\{!!|@if/.test(written)) throw new UnplannablePage(`${file}: interpolation inside :${name}`)
      if (name === 'class' && /\sclass\s*=/.test(text.slice(text.lastIndexOf('<', start), text.indexOf('>', close))))
        throw new UnplannablePage(`${file}: :class beside class`)
      if (name === 'value' && position.tag?.toLowerCase() === 'textarea') throw new UnplannablePage(`${file}: a textarea's :value`)
      copyTo(start)
      this.add({ type: 'binding', name, expression }, position)
      copied = cursor = close + 1
    }

    const finder = new RegExp(DIRECTIVES.source, 'g')
    while (true) {
      finder.lastIndex = cursor
      const found = finder.exec(text)
      const at = found?.index ?? text.length
      const before = cursor
      advance(at)
      if (cursor > at || !found) {
        if (!found) break
        if (cursor === before) cursor = at + 1
        continue
      }
      const token = found[0]
      if (token === '@@' || token === '@{{') throw new UnplannablePage(`${file}: ${token}`)

      if (token === '{{' || token === '{!!') {
        const raw = token === '{!!'
        if (text[at + 2] === '{' && !raw) throw new UnplannablePage(`${file}: triple braces`)
        const close = raw ? text.indexOf('!!}', at) : findMustacheEnd(text, at)
        if (close === -1) throw new UnplannablePage(`${file}: unclosed ${token}`)
        const end = raw ? close + 3 : close + 2
        const expression = text.slice(at + (raw ? 3 : 2), close).trim()
        if (isServers(expression, at)) {
          const rule = getExpressionSafetyRule(expression)
          if (rule && !expression.includes('|')) throw new UnplannablePage(`${file}: "${expression}" is rejected (${rule})`)
          copyTo(at)
          const context = classifyHtmlInterpolation(text, at)
          this.add({ type: 'value', expression, raw, context, after: context?.kind === 'tag' ? text.slice(end, end + 64) : '', classes: position.quote !== '' && position.attribute === 'class' }, position)
          if (local.size === 0) this.pageValues.add(this.marks.length - 1)
          copied = end
        }
        else if (!isPage && !readsAnyName(expression, this.clientNames) && !(this.partials.has(file) && readsAnyName(expression, this.declaredNames))) {
          throw new UnplannablePage(`${file}: "${expression}" is unknown in a partial`)
        }
        cursor = end
        continue
      }

      const name = found[1]!
      let paren = at + token.length
      while (text[paren] === ' ') paren++
      const hasArguments = text[paren] === '('
      // `@click="…"`, `@if="…"`: an attribute of the browser's.
      if (position.tag !== null && !position.quote && /^[\w.:-]*\s*=/.test(text.slice(at + token.length, at + token.length + 80))) { cursor = at + token.length; continue }
      const end = hasArguments ? closingParen(text, paren) + 1 : at + token.length
      if (hasArguments && end === 0) throw new UnplannablePage(`${file}: unbalanced @${name}`)
      const args = hasArguments ? text.slice(paren + 1, end - 1).trim() : ''
      const replace = (mark: Mark): void => {
        copyTo(at)
        this.add(mark, position)
        copied = cursor = end
      }
      const samePlace = (block: { at: Position }): void => {
        if (block.at.tag !== position.tag || block.at.quote !== position.quote)
          throw new UnplannablePage(`${file}: @${name} ends in another part of a tag`)
      }

      if (name === 'if' && hasArguments) {
        demandServers(args, at)
        replace({ type: 'if', condition: args })
        blocks.push({ type: 'if', at: { ...position }, known, local, closed: false })
        this.openBlocks++
      }
      else if (name === 'elseif' || name === 'else' || name === 'endif') {
        const block = blocks.at(-1)
        if (block?.type !== 'if') throw new UnplannablePage(`${file}: @${name} without @if`)
        samePlace(block)
        if (name === 'elseif') demandServers(args, at)
        replace(name === 'elseif' ? { type: 'elseif', condition: args } : { type: name })
        if (name === 'endif') {
          blocks.pop()
          this.openBlocks--
        }
      }
      else if (name === 'foreach' && hasArguments) {
        const binding = parseLoopBinding(args)
        if (!binding) throw new UnplannablePage(`${file}: @foreach(${args})`)
        demandServers(binding.arrayExpr, at)
        const names = loopNames(binding.itemVar)
        replace({ type: 'each', list: binding.arrayExpr, ...names })
        blocks.push({ type: 'each', at: { ...position }, known, local, closed: false })
        this.openBlocks++
        const bound = [...loopBoundNames(args), 'loop', '$loop']
        known = { ...known, ...Object.fromEntries(bound.map(bind => [bind, null])) }
        local = new Set([...local, ...bound])
      }
      else if (name === 'endforeach') {
        const block = blocks.pop()
        if (block?.type !== 'each') throw new UnplannablePage(`${file}: @endforeach without @foreach`)
        samePlace(block)
        this.openBlocks--
        replace({ type: 'endeach' })
        known = block.known
        local = block.local
      }
      else if ((name === 'include' || name === 'includeWhen' || name === 'includeUnless') && hasArguments) {
        let rest = args
        if (name !== 'include') {
          const comma = topLevelComma(args)
          const condition = args.slice(0, comma).trim()
          if (comma === -1) throw new UnplannablePage(`${file}: @${name}(${args})`)
          demandServers(condition, at)
          rest = args.slice(comma + 1).trim()
          copyTo(at)
          this.add({ type: 'if', condition: name === 'includeWhen' ? condition : `!(${condition})` }, position)
          this.openBlocks++
        }
        else { copyTo(at) }
        const target = /^(['"])([^'"]+)\1\s*(?:,\s*([\s\S]+))?$/.exec(rest)
        if (!target) throw new UnplannablePage(`${file}: @${name}(${args})`)
        const partial = this.resolve(target[2]!, file)
        const source = readFileSync(partial, 'utf8').replace(/\{\{--[\s\S]*?--\}\}/g, '')
        if (/^\s*<template\b(?![^>]*\s(?::|x-|@|#|v-))/i.test(source)) throw new UnplannablePage(`${partial}: a <template> wrapper`)
        this.files.add(partial)
        let inner = known
        let innerLocal = local
        if (target[3]) {
          demandServers(target[3], at)
          const names = variableNames(target[3])
          this.add({ type: 'with', variables: target[3] }, position)
          inner = { ...known, ...Object.fromEntries(names.map(name => [name, null])) }
          innerLocal = new Set([...local, ...names])
        }
        const start = { ...position }
        if (/<script\b/i.test(source)) this.markScriptedPartial(source, partial, target, inner, innerLocal, position, depth + 1)
        else this.mark(source, partial, inner, innerLocal, position, false, depth + 1)
        if (start.tag !== position.tag || start.quote !== position.quote) throw new UnplannablePage(`${partial}: ends inside a tag`)
        if (target[3]) this.add({ type: 'endwith' }, position)
        if (name !== 'include') {
          this.add({ type: 'endif' }, position)
          this.openBlocks--
        }
        copied = cursor = end
      }
      else if (UNSUPPORTED_DIRECTIVES.has(name) && (hasArguments || !position.quote)) {
        throw new UnplannablePage(`${file}: @${name}`)
      }
      else {
        if (hasArguments && freeIdentifiers(args || 'null').some(read => read in known)) throw new UnplannablePage(`${file}: @${name}(${args})`)
        cursor = end
      }
    }
    copyTo(text.length)
    if (blocks.length > 0) throw new UnplannablePage(`${file}: unclosed @${blocks.at(-1)!.type}`)
  }

  /**
   * The binding pass leaves an attribute to the browser when evaluating it
   * throws, which a name it does not know makes certain only while nothing in
   * the expression can decide it first.
   */
  private readsUnknown(expression: string, known: Context, where: string): boolean {
    const names = freeIdentifiers(expression).filter(name => !SERVER_BINDING_BUILTINS.has(name))
    if (names.every(name => name in known)) return false
    if (names.some(name => name in known)) throw new UnplannablePage(`${where}="${expression}" reads both the server and the browser`)
    return true
  }

  private resolve(name: string, from: string): string {
    if (this.options._layerPartialDirs?.length) throw new UnplannablePage('layered partials')
    const resolved = resolvePartial(name, from, this.options)
    if (!existsSync(resolved)) throw new UnplannablePage(`${from}: no partial ${name}`)
    return resolved
  }
}

/** Markup in a raw value that a later pass of the pipeline would act on. */
const PROCESSED_MARKUP = /<(?:script|style)\b|<[a-z][^>]*\s(?:ref=|[@:][a-z]|x-[a-z])|\{\{/i
const CLIENT_ATTRIBUTE = /^(?:@|:|x-)/

/** Cut the finished page at its marks and put the pieces back in a tree. */
function assemble(html: string, marker: Marker, cuts: ReadonlyArray<{ start: number, end: number, node: PlanNode }>): PlanNode[] {
  const root: PlanNode[] = []
  const open: Array<{ mark: number, children: PlanNode[], node: PlanNode, client?: boolean }> = []
  let children = root
  let cursor = 0
  let expected = 0
  const text = (end: number): void => {
    if (end > cursor) children.push(html.slice(cursor, end))
    cursor = end
  }
  const pieces: Array<{ start: number, end: number, id?: number, node?: PlanNode, client?: string, quote?: string, clientEnd?: boolean }> = [...cuts]
  const attributes = new Set<number>()
  const taken = new Set(cuts.map(({ start }) => start))
  for (const found of html.matchAll(planMarkPattern())) {
    if (taken.has(found.index!)) continue
    const id = Number(found[1])
    let start = found.index!
    let end = start + found[0].length
    if (marker.padded.has(id)) {
      if (html[start - 1] !== ' ' || (html[end] !== ' ' && html[end] !== '>' && html[end] !== '/')) throw new UnplannablePage(`a pass moved mark ${id}`)
      start--
      if (html[end] === ' ') end++
    }
    const quote = marker.quotes.get(id)
    if (quote) {
      // An attribute the browser evaluates is compiled for this request, whole.
      const before = html.lastIndexOf(quote, start - 1)
      const name = /\s([^\s"'<>=/]+)\s*=\s*$/.exec(html.slice(Math.max(0, before - 80), before))?.[1]
      if (!name) throw new UnplannablePage(`a pass moved mark ${id} out of its attribute`)
      if (CLIENT_ATTRIBUTE.test(name) && !attributes.has(before)) {
        const close = html.indexOf(quote, end)
        attributes.add(before)
        pieces.push({ start: before + 1, end: before + 1, client: name, quote }, { start: close, end: close, clientEnd: true })
      }
    }
    pieces.push({ start, end, id })
  }
  pieces.sort((a, b) => a.start - b.start || Number(b.client !== undefined) - Number(a.client !== undefined) || a.end - b.end)
  const enter = (node: PlanNode, into: PlanNode[], mark: number): void => {
    children.push(node)
    open.push({ mark, children, node })
    children = into
  }
  const leave = (type: string): PlanNode => {
    const block = open.pop()
    if (!block || (block.node as { type: string }).type !== type) throw new UnplannablePage(`a pass reordered the page near a mark (${type})`)
    children = block.children
    return block.node
  }
  for (const piece of pieces) {
    if (piece.start < cursor) throw new UnplannablePage('overlapping marks')
    text(piece.start)
    cursor = piece.end
    if (piece.node !== undefined) { children.push(piece.node); continue }
    if (piece.client !== undefined) {
      const into: PlanNode[] = []
      enter({ type: 'client-expression', name: piece.client, quote: piece.quote!, children: into }, into, -1)
      continue
    }
    if (piece.clientEnd) { leave('client-expression'); continue }
    const id = piece.id!
    if (id !== expected++) throw new UnplannablePage(`a pass moved or repeated mark ${id}, not ${expected - 1}`)
    const mark = marker.marks[id]!
    switch (mark.type) {
      case 'value':
      case 'binding':
        children.push(mark)
        break
      case 'if': {
        const branch: Branch = { condition: mark.condition, children: [] }
        enter({ type: 'if', branches: [branch] }, branch.children, id)
        break
      }
      case 'elseif':
      case 'else': {
        const choice = open.at(-1)?.node as Choice | undefined
        if (choice?.type !== 'if') throw new UnplannablePage(`a pass reordered the page near mark ${id}`)
        const branch: Branch = { condition: mark.type === 'else' ? null : mark.condition, children: [] }
        choice.branches.push(branch)
        children = branch.children
        break
      }
      case 'endif': leave('if'); break
      case 'each': {
        const into: PlanNode[] = []
        enter({ ...mark, children: into }, into, id)
        break
      }
      case 'endeach': leave('each'); break
      case 'with': {
        const into: PlanNode[] = []
        enter({ ...mark, children: into }, into, id)
        break
      }
      case 'endwith': leave('with'); break
      case 'component':
        enter(mark, [], id)
        break
      case 'endcomponent': leave('component'); break
    }
  }
  text(html.length)
  if (open.length > 0 || expected !== marker.marks.length) throw new UnplannablePage(`a pass dropped mark ${expected} of ${marker.marks.length}`)
  return root
}

const BUILD_ID = `<meta name="${BUILD_ID_META}" content="`
const ASSET = /\/_stx\/(?:modules|css)\.[0-9a-f]{16}\.(?:js|css)/g

/** Every class written in a piece of markup. */
function classTokens(html: string, into: Set<string> = new Set()): Set<string> {
  for (const [, quoted, single] of html.matchAll(/\sclass=(?:"([^"]*)"|'([^']*)')/g)) {
    for (const token of (quoted ?? single!).split(/\s+/)) {
      if (token && !hasPlanMark(token)) into.add(token)
    }
  }
  return into
}

/**
 * Page data the SEO tags are written from without the template naming it. Each
 * is copied whole, so a mark in its place comes out where the value would.
 */
export const SEO_VALUES = ['title', 'description', 'image'] as const
const SEO_TAGS = /<!-- stx SEO Tags -->(?:\s*<meta [^>]*>)*/

const PAYLOAD_TAG = /<script data-stx-scoped data-stx-client-payload type="application\/json">[\s\S]*?<\/script>/
const REQUEST_TAG = /<script data-stx-csp data-stx-modules data-stx-csp-script data-stx-request>[\s\S]*?<\/script>/

/** Compile a page whose server script has run in `context`. Throws `UnplannablePage`. */
export async function compilePagePlan(template: string, context: Context, filePath: string, options: StxOptions, dependencies: Set<string> = new Set()): Promise<PagePlan> {
  if (planMarkPattern().test(template)) throw new UnplannablePage('the page contains a mark')
  if (options.csp?.enabled) throw new UnplannablePage('csp')
  if (options.middleware?.length) throw new UnplannablePage('middleware')
  if (options.runtimeConfig) throw new UnplannablePage('runtimeConfig')
  // Custom directives may read anything. The page can still use none of them.
  const custom = (options.customDirectives ?? []).map(({ name }) => name).filter(name => new RegExp(`@${name}\\b`).test(template))
  if (custom.length > 0) throw new UnplannablePage(`@${custom[0]}`)
  if (options.defaultLayout && !startsDocument(template) && hasAutoLayoutCandidate(filePath, options)) throw new UnplannablePage('a layout')
  if (context.__stx_runtime_head) throw new UnplannablePage('useHead() in the server script')
  const payload = context.__stxClientPayload as Context | undefined
  if (!payload && /<script\b(?![^>]*\bserver\b)/i.test(template)) throw new UnplannablePage('client scripts without defineClientPayload')

  const source = template.replace(/\{\{--[\s\S]*?--\}\}/g, '')
  const marker = new Marker(dependencies, options, extractClientSignalNames(source), clientScriptNames(source))
  marker.mark(source, filePath, context, new Set(), { tag: null, component: false, quote: '', attribute: '' }, true)

  // A declared value crosses as a mark of its own, found again by its JSON.
  const payloadNames = Object.keys(payload ?? {}).filter(name => typeof payload![name] !== 'function')

  // Nothing of the request but what a component is given, and that is cut out again.
  const planContext: Context = { __filename: context.__filename, __dirname: context.__dirname }
  for (const name of ['meta', 'openGraph']) {
    if (context[name]) throw new UnplannablePage(`SEO tags from ${name}`)
  }
  const seoMark = (i: number): string => planMark(marker.marks.length + payloadNames.length + i)
  SEO_VALUES.forEach((name, i) => {
    if (context[name]) planContext[name] = seoMark(i)
  })
  for (const name of marker.componentNames) planContext[name] = context[name]
  const payloadMark = (i: number): string => `payload ${planMark(marker.marks.length + i)}`
  if (payload) planContext.__stxClientPayload = Object.fromEntries(payloadNames.map((name, i) => [name, payloadMark(i)]))

  let html = await processDirectives(marker.output, planContext, filePath, { ...options, _partialSources: marker.partials }, dependencies)

  const cuts: Array<{ start: number, end: number, node: PlanNode }> = []
  const constant = new Map<string, string>()
  const table = PAYLOAD_TAG.exec(html)
  if (table) {
    const entries = JSON.parse(table[0].slice(table[0].indexOf('>') + 1, table[0].lastIndexOf('<'))) as Record<string, string>
    for (const [key, json] of Object.entries(entries)) {
      if (!planMarkPattern().test(json)) constant.set(json, key)
    }
    html = html.slice(0, table.index) + html.slice(table.index + table[0].length)
    cuts.push({ start: table.index, end: table.index, node: { type: 'payload' } })
  }
  const components = marker.componentNames.size > 0 ? await planComponents(marker, html, planContext, source, filePath, options, dependencies) : null
  payloadNames.forEach((name, i) => {
    const read = clientPayloadReference(new Map(), JSON.stringify(payloadMark(i)))
    for (let at = html.indexOf(read); at !== -1; at = html.indexOf(read, at + 1))
      cuts.push({ start: at, end: at + read.length, node: { type: 'payload-read', name } })
  })
  const request = REQUEST_TAG.exec(html)
  const bindingsAt = request ? request.index + request[0].length : html.search(/<script\b/i)
  if (bindingsAt !== -1) cuts.push({ start: bindingsAt, end: bindingsAt, node: { type: 'request-bindings' } })
  if (components) {
    const styles = [...html.matchAll(COMPONENT_STYLE)].filter(([style]) => components.styles.includes(styleKey(style)))
    if (styles.length !== components.styles.length) throw new UnplannablePage('component styles the page does not have')
    for (const { 0: style, index } of styles) cuts.push({ start: index, end: index, node: { type: 'styles', before: styleKey(style) } })
    const last = styles.at(-1)
    const end = last ? last.index + last[0].length : html.search(/<\/head\s*>/i)
    if (end !== -1) cuts.push({ start: end, end, node: { type: 'styles', before: '' } })
  }

  const written = (expression: string): SeoText => ({ type: 'seo', expression })
  SEO_VALUES.forEach((name, i) => {
    for (const found of html.matchAll(new RegExp(seoMark(i), 'g')))
      cuts.push({ start: found.index!, end: found.index! + found[0].length, node: written(name) })
  })
  // The page's own <title> is copied into them too.
  const seo = SEO_TAGS.exec(html)
  for (const found of seo?.[0].matchAll(planMarkPattern()) ?? []) {
    const id = Number(found[1])
    if (id >= marker.marks.length) continue
    const mark = marker.marks[id]!
    if (mark.type !== 'value' || !marker.pageValues.has(id)) throw new UnplannablePage('a <title> with more than values in it')
    const start = seo!.index + found.index!
    cuts.push({ start, end: start + found[0].length, node: written(mark.expression) })
  }
  const buildId = html.indexOf(BUILD_ID)
  if (buildId !== -1) cuts.push({ start: buildId + BUILD_ID.length, end: html.indexOf('"', buildId + BUILD_ID.length), node: { type: 'build-id' } })

  const nodes = assemble(html, marker, cuts)
  return {
    nodes,
    classes: [...classTokens(html)],
    addedClasses: 0,
    assets: [...new Set(html.match(ASSET))],
    payload: [...constant],
    payloadNames,
    components,
  }
}

/** What is different each time and says nothing about the components. */
const UNRELATED = /<meta name="stx-build"[^>]*>|<link\b[^>]*\srel="stylesheet"[^>]*>/g
const COMPONENT_STYLE = /<style data-stx-scoped\b[^>]*>[\s\S]*?<\/style>/g
/** A file that registers expressions and setup functions. It runs nothing, so a page can link more of them than it needs. */
const SHARED_SCRIPT = /<script\b[^>]*\sdata-stx-modules\b[^>]*\ssrc="([^"]*)"[^>]*><\/script>/g

/** The runtime goes before a page's first script, wherever that is. */
const RUNTIME_SCRIPT = /<script\b[^>]*\sdata-stx-runtime\b[^>]*>[\s\S]*?<\/script>/g

const styleKey = (style: string): string => Bun.hash(style).toString(36)

/** What the page around the components says, without what a filled page can be given more of. */
function aroundKey(around: string): string {
  return Bun.hash(around.replace(UNRELATED, '').replace(SHARED_SCRIPT, '').replace(RUNTIME_SCRIPT, '').replace(COMPONENT_STYLE, '').replace(/\s+/g, ' ')).toString(36)
}

/** A component's script follows its markup after one line break or several. */
const BEFORE_SCRIPT = /\n+(?=<script\b|$)/g

/**
 * The components on their page, without what a document has in its head: here
 * there is none, so styles, shared files and the runtime land in a component.
 */
function cutAlone(html: string, marks: ReadonlyArray<readonly [start: string, end: string]>): { regions: string[], around: string } {
  const { regions, around } = cutComponents(html, marks)
  const moved: string[] = []
  const move = (tag: string): string => { moved.push(tag); return '' }
  const own = regions.map(region => region.replace(SHARED_SCRIPT, move).replace(RUNTIME_SCRIPT, move).replace(COMPONENT_STYLE, move))
  return { regions: own, around: around + moved.join('') }
}

/** The components' HTML in a rendered page, and the page around them. */
function cutComponents(html: string, marks: ReadonlyArray<readonly [start: string, end: string]>): { regions: string[], around: string } {
  const regions: string[] = []
  let around = ''
  let cursor = 0
  for (const [startMark, endMark] of marks) {
    const start = html.indexOf(startMark, cursor)
    const end = html.indexOf(endMark, start)
    if (start === -1 || end === -1) throw new UnplannablePage('a component lost its marks')
    around += html.slice(cursor, start)
    regions.push(html.slice(start + startMark.length, end))
    cursor = end + endMark.length
  }
  return { regions, around: around + html.slice(cursor) }
}

async function planComponents(marker: Marker, html: string, planContext: Context, source: string, filePath: string, options: StxOptions, dependencies: Set<string>): Promise<PlannedComponents> {
  const inPage = marker.marks.flatMap((mark, id) => mark.type === 'component' ? [[planMark(id), planMark(id + 1)] as const] : [])
  const elements = marker.components
  const own: Array<readonly [string, string]> = []
  const template = elements.map(({ source, fed }) => {
    if (!fed) return source
    const marks = [planMark(2 * own.length), planMark(2 * own.length + 1)] as const
    own.push(marks)
    return `${marks[0]}${source}${marks[1]}`
  }).join('\n')
  const planned: PlannedComponents = {
    template,
    names: [...marker.componentNames],
    clientNames: [...clientScriptNames(source)],
    signalNames: [...extractClientSignalNames(source)],
    around: '',
    runtime: false,
    styles: [],
  }
  const alone = await renderComponentPage(planned, planContext, filePath, options, dependencies)
  const { regions, around } = cutAlone(alone, own)
  const page = cutComponents(html, inPage)
  page.regions.forEach((region, i) => {
    const there = region.replace(BEFORE_SCRIPT, '\n')
    const here = regions[i]!.replace(BEFORE_SCRIPT, '\n')
    if (there === here) return
    let at = 0
    while (there[at] === here[at]) at++
    const near = (text: string): string => JSON.stringify(text.slice(Math.max(0, at - 40), at + 40))
    throw new UnplannablePage(`${elements.filter(({ fed }) => fed)[i]!.source.split('\n')[0]} renders differently on its own: ${near(here)} is ${near(there)} on the page`)
  })
  planned.around = aroundKey(around)
  planned.runtime = page.around.search(RUNTIME_SCRIPT) !== -1
  planned.styles = (around.match(COMPONENT_STYLE) ?? []).map(styleKey)
  return planned
}

function renderComponentPage(planned: PlannedComponents, context: Context, filePath: string, options: StxOptions, dependencies: Set<string>): Promise<string> {
  const given: Context = { __filename: context.__filename, __dirname: context.__dirname }
  for (const name of planned.names) given[name] = context[name]
  // The page's stylesheet answers for these classes, and is checked for them.
  given.__stx_inject_css = false
  given.__stx_client_signal_names = planned.signalNames
  given.__stx_client_declared_names = planned.clientNames
  return processDirectives(planned.template, given, filePath, options, dependencies)
}

export interface PlannedParts {
  html: string[]
  classes: string[]
  /** Shared files the page does not link yet. */
  scripts: string
  /** Styles the page does not have yet, by the one they go before. */
  styles: ReadonlyMap<string, string>
}

/** What each component renders for this request. Throws `PlanBailout` when its data changes more than a page can be given. */
export async function renderPlanComponents(plan: PagePlan, context: Context, filePath: string, options: StxOptions): Promise<PlannedParts> {
  const planned = plan.components
  if (!planned) return { html: [], classes: [], scripts: '', styles: new Map() }
  const html = await renderComponentPage(planned, context, filePath, options, new Set())
  const marks = (planned.template.match(planMarkPattern()) ?? [])
  const { regions, around } = cutAlone(html, marks.flatMap((mark, i) => i % 2 ? [] : [[mark, marks[i + 1]!] as const]))
  if (aroundKey(around) !== planned.around) throw new PlanBailout('a component whose scripts depend on its data')
  if (!planned.runtime && around.search(RUNTIME_SCRIPT) !== -1) throw new PlanBailout('a component with the only script on the page')

  const styles = new Map<string, string>()
  let before = ''
  for (const style of (around.match(COMPONENT_STYLE) ?? []).reverse()) {
    const key = styleKey(style)
    if (planned.styles.includes(key)) before = key
    else styles.set(before, `${style}\n${styles.get(before) ?? ''}`)
  }
  const scripts = [...around.matchAll(SHARED_SCRIPT)].filter(([, src]) => !plan.assets.includes(src!)).map(([tag]) => `${tag}\n`).join('')
  return { html: regions, classes: [...classTokens(regions.join(''))], scripts, styles }
}

/** The components' data, to keep what they rendered by. */
export function componentKey(plan: PagePlan, context: Context): string {
  return JSON.stringify(plan.components?.names.map(name => context[name]) ?? [])
}

function listOf(node: Loop, context: Context): { items: unknown[], entries: boolean } {
  const value = evaluateExpression(node.list, context, true)
  if (Array.isArray(value)) return { items: value, entries: false }
  if (value instanceof Map) return { items: [...value], entries: true }
  if (value instanceof Set || typeof value === 'string') return { items: [...value], entries: false }
  if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof RegExp)) return { items: Object.entries(value), entries: true }
  throw new PlanBailout(`${node.list} is not iterable`)
}

/** Calls that change the array they are made on. */
const CHANGES_ITS_DATA = /\.\s*(?:copyWithin|fill|pop|push|reverse|shift|sort|splice|unshift)\s*\(/

/** An expression that changes its values gets copies of its own, or the next one to read them would see that. */
const scopeFor = (expression: string, scope: Context): Context =>
  CHANGES_ITS_DATA.test(expression) ? { ...scope, [SANITIZE_CACHE]: undefined } : scope

export interface FilledPage {
  html: string
  /** Classes that came with the request's values. */
  classes: Set<string>
}

/** All the markup of a plan, whichever parts of it a request shows. */
export function planMarkup(nodes: readonly PlanNode[]): string {
  return nodes.map((node) => {
    if (typeof node === 'string') return node
    if (node.type === 'if') return node.branches.map(branch => planMarkup(branch.children)).join('')
    return 'children' in node ? planMarkup(node.children) : ''
  }).join('')
}

/** Have a plan link another generated file in place of one it links now. */
export function replacePlanAsset(plan: PagePlan, asset: string, replacement: string): void {
  const inside = (nodes: PlanNode[]): PlanNode[] => nodes.map((node) => {
    if (typeof node === 'string') return node.replaceAll(asset, replacement)
    if (node.type === 'if') return { ...node, branches: node.branches.map(branch => ({ ...branch, children: inside(branch.children) })) }
    return 'children' in node ? { ...node, children: inside(node.children) } : node
  })
  plan.nodes = inside(plan.nodes)
  plan.assets = plan.assets.map(name => name === asset ? replacement : name)
}

/** Fill a plan in for one request. Throws `PlanBailout` when this request needs the full render. */
export function renderPagePlan(plan: PagePlan, context: Context, options: StxOptions, components: PlannedParts): FilledPage {
  const payload = new Map(plan.payload)
  const values = context.__stxClientPayload as Context | undefined
  const reads = new Map<string, string>()
  for (const name of [...plan.payloadNames].sort()) {
    const json = JSON.stringify(values?.[name])
    reads.set(name, json === undefined ? 'undefined' : clientPayloadReference(payload, json))
  }
  const bindings: string[] = []
  let bindingsAt = -1
  const classes = new Set<string>()
  const addClasses = (text: string): void => {
    for (const token of text.split(/\s+/)) if (token) classes.add(token)
  }
  const out: string[] = []

  const walk = (nodes: readonly PlanNode[], scope: Context): void => {
    for (const node of nodes) {
      if (typeof node === 'string') { out.push(node); continue }
      switch (node.type) {
        case 'value': {
          const value = evaluateExpression(node.expression, scope, true)
          if (value === undefined || value === null) break
          const text = String(value)
          if (!node.raw) out.push(node.context ? escapeWithClassifiedContext(node.after, 0, text, node.context, 0) : escapeHtmlValue(text))
          else if (PROCESSED_MARKUP.test(text)) throw new PlanBailout('markup the pipeline would process')
          else {
            classTokens(text, classes)
            out.push(text)
          }
          if (node.classes) addClasses(text)
          break
        }
        case 'seo':
          out.push(escapeSeoText(evaluateExpression(node.expression, scope, true) ?? ''))
          break
        case 'binding': {
          let value: unknown
          try { value = evaluateCompiledExpression(`(${node.expression})`, scope) }
          catch { throw new PlanBailout(`:${node.name}="${node.expression}" is left to the browser`) }
          if (node.name === 'class') {
            const resolved = resolveClassBinding(value)
            if (resolved) out.push(` class="${escapeHtmlValue(resolved)}"`)
            addClasses(resolved)
          }
          else if (BOOLEAN_ATTRS.has(node.name)) {
            if (value) out.push(` ${node.name}`)
          }
          else if (value !== null && value !== undefined && value !== false) {
            out.push(` ${node.name}="${escapeAttributeValue(node.name, String(value))}"`)
          }
          break
        }
        case 'if': {
          const branch = node.branches.find(({ condition }) => condition === null || safeEvaluateCondition(condition, scopeFor(condition, scope)))
          if (branch) walk(branch.children, scope)
          break
        }
        case 'each': {
          const { items, entries } = listOf(node, scope)
          const loop = { index: 0, iteration: 1, first: true, last: false, count: items.length }
          const row: Context = { ...scope, loop, $loop: loop, [SANITIZE_CACHE]: (scope as Record<symbol, unknown>)[SANITIZE_CACHE] ?? new WeakMap() }
          items.forEach((item, index) => {
            Object.assign(loop, { index, iteration: index + 1, first: index === 0, last: index === items.length - 1 })
            const pair = node.index && !node.valueFirst && entries ? item as [unknown, unknown] : null
            row[node.item] = pair ? pair[1] : item
            if (node.index) row[node.index] = pair ? pair[0] : index
            walk(node.children, row)
          })
          break
        }
        case 'with':
          walk(node.children, { ...scope, ...safeEvaluateObject(node.variables, scopeFor(node.variables, scope)) })
          break
        case 'client-expression': {
          const start = out.length
          walk(node.children, scope)
          bindings.push(`${node.name}=${node.quote}${out.slice(start).join('')}${node.quote}`)
          break
        }
        case 'component':
          out.push(components.html[node.index]!)
          break
        case 'payload':
          out.push(clientPayloadTag(payload))
          break
        case 'payload-read':
          out.push(reads.get(node.name)!)
          break
        case 'build-id':
          out.push(getBuildId())
          break
        case 'request-bindings':
          bindingsAt = out.push('') - 1
          break
        case 'styles':
          out.push(components.styles.get(node.before) ?? '')
          break
      }
    }
  }
  // Nothing else runs until the page is filled, so the conditions on it can
  // share one sanitized copy of each object, as the rows of a loop do.
  try { walk(plan.nodes, { ...context, [SANITIZE_CACHE]: new WeakMap() }) }
  catch (error) {
    // The full render reports an unsafe value where it was written.
    if (error instanceof UnsafeInterpolationContextError) throw new PlanBailout(error.message)
    throw error
  }
  if (bindings.length > 0 || components.scripts) {
    if (bindingsAt === -1) throw new PlanBailout('client expressions on a page without scripts')
    out[bindingsAt] = components.scripts + (bindings.length > 0 ? requestBindingsTag(bindings, minifiesClientCode(options.buildMode, options.minifyClient)) : '')
  }
  return { html: out.join(''), classes }
}
