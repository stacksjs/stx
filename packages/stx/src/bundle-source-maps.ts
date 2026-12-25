/**
 * Source maps for the scripts a served page links (stacksjs/stx#2361).
 *
 * A page's script is not Bun's output. After `Bun.build` the text goes through
 * half a dozen passes (registry reads, hoisted imports, the wrapper function,
 * auto-imports, whitespace) before it is written as `/_stx/modules.<hash>.js`,
 * so the map Bun made for it points at lines that no longer exist.
 *
 * Those passes move, drop and add text, and none of them reorders or renames
 * what a developer wrote. So the map is not carried through each of them. With
 * `STX_SOURCE_MAPS=1` the build keeps what Bun gave it, code and map, beside
 * the cached bundle, and the finished file is lined up with that word by word:
 *
 *   finished file -> Bun's output -> Bun's map -> the script's source -> the .stx file
 *
 * The lining up costs a few milliseconds for a page bundle and happens only
 * when a map is asked for, never while a page is rendered. Nothing here is
 * served, and no bundle gets a `sourceMappingURL`.
 */

import type { SourceMapV3 } from './source-maps'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { encodeVLQ } from './source-maps'
import { stateDir } from './state-dir'

/** Whether builds keep what a source map is made from. */
export function clientSourceMapsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.STX_SOURCE_MAPS === '1' || env.STX_SOURCE_MAPS === 'true'
}

/**
 * Where the bundle cache lives. `STX_BUNDLE_CACHE_DIR` puts it outside the
 * project, so a deploy that unpacks every release into a new directory can
 * share one cache between them; the entries are portable (see `CachedInput`
 * in client-script-bundler.ts).
 */
export function bundleCacheDir(projectRoot: string): string {
  const shared = process.env.STX_BUNDLE_CACHE_DIR?.trim()
  return shared ? path.resolve(shared) : stateDir(projectRoot, 'bundle-cache')
}

/** What one `bundleClientScript` build leaves for a later map: Bun's own output, and whose script it was. */
export interface BundleOrigin {
  /** Bun's output, before any pass changed it. */
  code: string
  map: SourceMapV3
  /** The virtual entry's name in `map.sources`, which holds the script as it was handed to the bundler. */
  entry: string
  /** The file the script is written in, relative to the project where it lies inside it. */
  file: string
}

/** A build's origin, its sources named from the project instead of from Bun's output directory. */
export function bundleOrigin(code: string, map: SourceMapV3, build: { projectRoot: string, outDir: string, entry: string, file: string }): BundleOrigin {
  // Bun reports real paths, and the project can be reached through a link (`/var` on a Mac).
  const roots = [build.projectRoot]
  try {
    const real = fs.realpathSync(build.projectRoot)
    if (real !== build.projectRoot) roots.push(real)
  }
  catch {}
  const named = (file: string): string => {
    if (!path.isAbsolute(file)) return file.replaceAll('\\', '/')
    const inside = roots.map(root => path.relative(root, file)).find(relative => !relative.startsWith('..') && !path.isAbsolute(relative))
    return (inside ?? file).replaceAll('\\', '/')
  }
  return {
    code,
    map: { ...map, sources: map.sources.map(source => named(path.resolve(build.outDir, source))) },
    entry: named(build.entry),
    file: named(build.file),
  }
}

export const bundleOriginFile = (cacheDir: string, hash: string): string => path.join(cacheDir, `${hash}.origin.json`)

/** Every distinct word of the texts being compared, numbered. */
type Dictionary = Map<string, number>

/** The words of a text (identifiers, numbers, the words inside strings) by number, with where each begins. */
export interface Words {
  id: Int32Array
  at: Int32Array
}

function isWordCode(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57)
    || code === 95 || code === 36 || code >= 128
}

/**
 * Bundles run to megabytes, so words are numbers in flat arrays: as strings
 * and objects, lining up one 2 MB script took over half a gigabyte.
 */
export function wordsOf(source: string, dictionary: Dictionary, ranges: Array<[start: number, end: number]> = [[0, source.length]]): Words {
  let id = new Int32Array(1024)
  let at = new Int32Array(1024)
  let count = 0
  for (const [start, end] of ranges) {
    for (let i = start; i < end; i++) {
      if (!isWordCode(source.charCodeAt(i))) continue
      const begin = i
      while (i < end && isWordCode(source.charCodeAt(i))) i++
      const word = source.slice(begin, i)
      let number = dictionary.get(word)
      if (number === undefined) dictionary.set(word, number = dictionary.size)
      if (count === id.length) {
        id = grown(id)
        at = grown(at)
      }
      id[count] = number
      at[count++] = begin
    }
  }
  return { id: id.subarray(0, count), at: at.subarray(0, count) }
}

function grown(array: Int32Array): Int32Array<ArrayBuffer> {
  const larger = new Int32Array(array.length * 2)
  larger.set(array)
  return larger
}

/** Words in a row that must agree before two texts count as back in step. */
const RUN = 3
/** How far ahead, in words, the changed text is searched for the place it comes back in step. */
const LOOK_AHEAD = 2000

/** Where each run of words occurs in a text. */
class RunIndex {
  private readonly first: Int32Array
  private readonly following: Int32Array
  private readonly mask: number

  constructor(private readonly id: Int32Array) {
    let size = 16
    while (size < id.length) size *= 2
    this.mask = size - 1
    this.first = new Int32Array(size).fill(-1)
    this.following = new Int32Array(id.length)
    // Backwards, so each chain runs from the first occurrence to the last.
    for (let i = id.length - RUN; i >= 0; i--) {
      const slot = this.slot(id, i)
      this.following[i] = this.first[slot]
      this.first[slot] = i
    }
  }

  private slot(id: Int32Array, i: number): number {
    const hash = Math.imul(Math.imul(Math.imul(id[i], 0x9E3779B1) ^ id[i + 1], 0x85EBCA6B) ^ id[i + 2], 0xC2B2AE35)
    return (hash ^ (hash >>> 15)) & this.mask
  }

  private same(id: Int32Array, i: number, j: number): boolean {
    return id[i] === this.id[j] && id[i + 1] === this.id[j + 1] && id[i + 2] === this.id[j + 2]
  }

  has(id: Int32Array, i: number): boolean {
    let j = this.first[this.slot(id, i)]
    while (j !== -1 && !this.same(id, i, j)) j = this.following[j]
    return j !== -1
  }

  /** The first occurrence at or after `from`, which may never go back between calls: what lies before it is let go. */
  next(id: Int32Array, i: number, from: number): number {
    const slot = this.slot(id, i)
    while (this.first[slot] !== -1 && this.first[slot] < from) this.first[slot] = this.following[this.first[slot]]
    let j = this.first[slot]
    while (j !== -1 && !this.same(id, i, j)) j = this.following[j]
    return j
  }
}

/**
 * For each word of `changed`, the index of the same word in `original`, or -1
 * for one a pass added. Both are read forwards once: a pass may add and drop
 * words, never reorder them.
 */
export function alignWords(changed: Int32Array, original: Int32Array): Int32Array {
  const out = new Int32Array(changed.length).fill(-1)
  const runs = new RunIndex(original)
  let i = 0
  let j = 0
  while (i < changed.length && j < original.length) {
    if (changed[i] === original[j]) {
      out[i++] = j++
      continue
    }
    // Out of step: the nearest pair of places where both agree again. The first
    // one found bounds the search, since every further word skipped costs one.
    let best = Infinity
    let bestI = -1
    let bestJ = -1
    const end = Math.min(changed.length - RUN + 1, i + LOOK_AHEAD)
    for (let k = i; k < end && k - i < best; k++) {
      const found = runs.next(changed, k, j)
      if (found !== -1 && k - i + found - j < best) {
        best = k - i + found - j
        bestI = k
        bestJ = found
      }
    }
    if (bestI === -1) {
      i = Math.max(end, i + 1)
      continue
    }
    i = bestI
    j = bestJ
  }
  return out
}

function lineStartsOf(source: string): number[] {
  const starts = [0]
  for (let at = source.indexOf('\n'); at !== -1; at = source.indexOf('\n', at + 1)) starts.push(at + 1)
  return starts
}

/** The index of the last entry at or before `value` in an ascending list, or -1. */
function lastAtOrBefore(list: ArrayLike<number>, value: number): number {
  let low = 0
  let high = list.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (list[middle] <= value) low = middle + 1
    else high = middle
  }
  return low - 1
}

interface Position {
  /** From 1. */
  line: number
  /** From 0. */
  column: number
}

function positionIn(lineStarts: readonly number[], offset: number): Position {
  const line = lastAtOrBefore(lineStarts, offset)
  return { line: line + 1, column: offset - lineStarts[line] }
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_VALUE = new Int8Array(128)
for (let i = 0; i < BASE64.length; i++) BASE64_VALUE[BASE64.charCodeAt(i)] = i

interface Segment {
  line: number
  column: number
  /** -1 for text no source accounts for. */
  source: number
  originalLine: number
  originalColumn: number
}

/**
 * Reads a map for positions asked for in ascending order, decoding as it goes:
 * the answer is the last segment at or before the position, on its line.
 */
function mapReader(mappings: string): (at: Position) => { source: number, line: number, column: number } | null {
  let pos = 0
  let line = 1
  let column = 0
  const original = { source: 0, line: 1, column: 0 }
  // The segment read last, not yet passed, and the one before it.
  let ahead: Segment | null = null
  let current: Segment | null = null
  const number = (): number => {
    let value = 0
    let shift = 0
    let digit: number
    do {
      digit = BASE64_VALUE[mappings.charCodeAt(pos++)]
      value += (digit & 31) << shift
      shift += 5
    } while (digit & 32)
    return value & 1 ? -(value >>> 1) : value >>> 1
  }
  const read = (): Segment | null => {
    while (pos < mappings.length) {
      const code = mappings.charCodeAt(pos)
      if (code === 59) {
        line++
        column = 0
        pos++
        continue
      }
      if (code === 44) {
        pos++
        continue
      }
      column += number()
      const ended = (): boolean => pos >= mappings.length || mappings.charCodeAt(pos) === 44 || mappings.charCodeAt(pos) === 59
      if (ended()) return { line, column, source: -1, originalLine: 0, originalColumn: 0 }
      original.source += number()
      original.line += number()
      original.column += number()
      if (!ended()) number()
      return { line, column, source: original.source, originalLine: original.line, originalColumn: original.column }
    }
    return null
  }
  ahead = read()
  return (at) => {
    while (ahead && (ahead.line < at.line || (ahead.line === at.line && ahead.column <= at.column))) {
      current = ahead
      ahead = read()
    }
    if (!current || current.line !== at.line || current.source === -1) return null
    return { source: current.source, line: current.originalLine, column: current.originalColumn }
  }
}

/** Where the `<script>` bodies of a template that reach the browser begin and end. */
function scriptBodies(source: string): Array<[start: number, end: number]> {
  const bodies: Array<[number, number]> = []
  for (const match of source.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/(?:^|\s)server(?:\s|=|$)/i.test(match[1])) continue
    const start = match.index + '<script'.length + match[1].length + 1
    bodies.push([start, start + match[2].length])
  }
  return bodies
}

export interface MapServedBundleOptions {
  /** The origin a build of this hash kept, or undefined when it kept none. */
  origin: (hash: string) => BundleOrigin | undefined
  /** The text of a source file, for the script's place in it. Undefined leaves the map at the script itself. */
  read?: (file: string) => string | undefined
  /**
   * The project's templates. A script without imports is never built, so
   * nothing names its file: it is recognized by its words. Omitted, only what
   * went through a build is mapped.
   */
  templates?: Iterable<ProjectTemplate>
  /** Scripts whose names a last pass shortened (`readMinifiedScripts`). */
  minified?: Iterable<MinifiedScript>
  /** The file name the map is for, e.g. `modules.<hash>.js`. */
  file?: string
}

export interface ProjectTemplate {
  /** Its path from the project. */
  file: string
  content: string
}

/** A script body is the one in the file when this share of its runs of words is there. */
const RECOGNIZED = 0.6
/** Bodies shorter than this many words are too common to recognize. */
const RECOGNIZABLE_WORDS = 8

/** Words of a finished file and where each was written: parallel lists, in no order until `sorted`. */
class Mappings {
  at: number[] = []
  source: number[] = []
  line: number[] = []
  column: number[] = []

  constructor(readonly files: Map<string, { index: number, content: string | undefined }> = new Map()) {}

  /** The number a source file goes by. */
  file(name: string, content: string | undefined): number {
    let known = this.files.get(name)
    if (!known) this.files.set(name, known = { index: this.files.size, content })
    return known.index
  }

  add(at: number, source: number, line: number, column: number): void {
    this.at.push(at)
    this.source.push(source)
    this.line.push(line)
    this.column.push(column)
  }

  sorted(): Mappings {
    let ordered = true
    for (let i = 1; i < this.at.length && ordered; i++) ordered = this.at[i - 1] <= this.at[i]
    if (ordered) return this
    const order = this.at.map((_, i) => i).sort((a, b) => this.at[a] - this.at[b])
    const out = new Mappings(this.files)
    for (const i of order) out.add(this.at[i], this.source[i], this.line[i], this.column[i])
    return out
  }
}

/**
 * The source map of a finished page bundle, or null when nothing in it can be
 * traced to a file. A file can hold several builds; each begins at its
 * `__stxBundle_<hash>` wrapper.
 */
export async function mapServedBundle(code: string, options: MapServedBundleOptions): Promise<SourceMapV3 | null> {
  const found = await trace(code, options, new Mappings())
  if (!found.at.length) return null
  // Only the files a word was traced to, in the order they were met.
  const used = new Map<number, number>()
  for (const source of found.source) if (!used.has(source)) used.set(source, used.size)
  const files = [...found.files]
  const sources = [...used.keys()].map(index => files[index])

  const starts = lineStartsOf(code)
  let line = 0
  let column = 0
  const last = { source: 0, line: 1, column: 0 }
  const segments: string[] = []
  for (let i = 0; i < found.at.length; i++) {
    let separator = i ? ',' : ''
    while (line + 1 < starts.length && starts[line + 1] <= found.at[i]) {
      separator = separator === ',' ? ';' : `${separator};`
      line++
      column = 0
    }
    const generated = found.at[i] - starts[line]
    const source = used.get(found.source[i])!
    segments.push(separator + encodeVLQ(generated - column) + encodeVLQ(source - last.source)
      + encodeVLQ(found.line[i] - last.line) + encodeVLQ(found.column[i] - last.column))
    column = generated
    last.source = source
    last.line = found.line[i]
    last.column = found.column[i]
  }
  return {
    version: 3,
    file: options.file ?? '',
    sources: sources.map(([name]) => name),
    sourcesContent: sources.map(([, { content }]) => content ?? null),
    names: [],
    mappings: segments.join(''),
  }
}

/** Every word of `code` that can be traced, in order. */
async function trace(code: string, options: MapServedBundleOptions, found: Mappings): Promise<Mappings> {
  /** One byte a character: whether something already accounts for it. */
  const taken = new Uint8Array(code.length)
  // Scripts whose names were shortened first: nothing else can read those.
  for (const kept of options.minified ?? []) {
    const start = kept.minified ? code.indexOf(kept.minified) : -1
    const end = start + kept.minified.length
    if (start === -1 || taken[start] || taken[end - 1]) continue
    if (await traceMinified(kept, options, found, start)) taken.fill(1, start, end)
  }

  const builds = [...code.matchAll(/\b__stxBundle_([0-9a-f]{12})\s*=/g)].filter(build => !taken[build.index])
  for (const [index, build] of builds.entries()) {
    const origin = options.origin(build[1])
    if (origin) traceBuild(code, [build.index + build[0].length, builds[index + 1]?.index ?? code.length], origin, options, found, taken)
  }
  if (options.templates) recognize(code, options.templates, found, taken)
  return found.sorted()
}

function traceBuild(code: string, range: [start: number, end: number], origin: BundleOrigin, options: MapServedBundleOptions, found: Mappings, taken: Uint8Array): void {
  const dictionary: Dictionary = new Map()
  const words = wordsOf(code, dictionary, [range])
  const raw = wordsOf(origin.code, dictionary)
  const pairs = alignWords(words.id, raw.id)
  const rawStarts = lineStartsOf(origin.code)
  const original = mapReader(origin.map.mappings)
  const template = options.read?.(origin.file)
  const entry = origin.map.sources.indexOf(origin.entry)
  const entryText = origin.map.sourcesContent?.[entry]
  const inFile = template !== undefined && typeof entryText === 'string' ? traceToFile(entryText, template) : undefined
  const files = new Map<number, number>()
  for (let k = 0; k < pairs.length; k++) {
    if (pairs[k] === -1 || taken[words.at[k]]) continue
    const written = original(positionIn(rawStarts, raw.at[pairs[k]]))
    if (!written) continue
    let at: Position | null = written
    if (written.source === entry && inFile) {
      at = inFile(written.line, written.column)
      if (!at) continue
    }
    let file = files.get(written.source)
    if (file === undefined) {
      const isEntry = written.source === entry
      file = found.file(isEntry ? origin.file : origin.map.sources[written.source],
        (isEntry && inFile ? template : origin.map.sourcesContent?.[written.source]) ?? undefined)
      files.set(written.source, file)
    }
    found.add(words.at[k], file, at.line, at.column)
    taken[words.at[k]] = 1
  }
}

/** Traces a position in the script handed to the bundler to its place in the template it was taken from. */
function traceToFile(script: string, template: string): (line: number, column: number) => Position | null {
  const dictionary: Dictionary = new Map()
  const words = wordsOf(script, dictionary)
  const target = wordsOf(template, dictionary, /<script\b/i.test(template) ? scriptBodies(template) : undefined)
  const pairs = alignWords(words.id, target.id)
  const scriptStarts = lineStartsOf(script)
  const templateStarts = lineStartsOf(template)
  return (line, column) => {
    const start = scriptStarts[line - 1] ?? 0
    // The word at or before the position, on the same line.
    for (let k = lastAtOrBefore(words.at, start + column); k >= 0 && words.at[k] >= start; k--) {
      if (pairs[k] !== -1) return positionIn(templateStarts, target.at[pairs[k]])
    }
    // A line the bundler was given and the file does not have: glue, not code.
    return null
  }
}

/** A script a last pass shortened the names of, with the text it was made from. */
export interface MinifiedScript {
  source: string
  minified: string
}

/** How far, in characters, a shortened name may lie behind the last word its source could trace. */
const NEAREST = 200

/**
 * Traces a shortened script by shortening its source again, this time asking
 * for the map. `Bun.Transpiler` makes none; `Bun.build` with the same settings
 * writes the same script and does.
 */
async function traceMinified({ source, minified }: MinifiedScript, options: MapServedBundleOptions, found: Mappings, offset: number): Promise<boolean> {
  const written = await trace(source, { ...options, minified: undefined }, new Mappings(found.files))
  if (!written.at.length) return false
  const entry = path.join(process.cwd(), '.stx-shortened.js')
  const built = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    format: 'esm',
    minify: { whitespace: true, identifiers: true, syntax: true },
    sourcemap: 'external',
    throw: false,
    plugins: [{
      name: 'stx-shortened-script',
      setup(build) {
        build.onResolve({ filter: /\.stx-shortened\.js$/ }, () => ({ path: entry }))
        build.onLoad({ filter: /\.stx-shortened\.js$/ }, () => ({ contents: source, loader: 'js' }))
      },
    }],
  })
  const script = built.outputs.find(output => output.kind === 'entry-point')
  const map = built.outputs.find(output => output.kind === 'sourcemap')
  if (!built.success || !script || !map) return false
  const again = await script.text()
  const original = mapReader((JSON.parse(await map.text()) as SourceMapV3).mappings)
  const dictionary: Dictionary = new Map()
  const words = wordsOf(minified, dictionary)
  const raw = wordsOf(again, dictionary)
  const pairs = alignWords(words.id, raw.id)
  const rawStarts = lineStartsOf(again)
  const sourceStarts = lineStartsOf(source)
  const before = found.at.length
  for (let k = 0; k < pairs.length; k++) {
    if (pairs[k] === -1) continue
    const place = original(positionIn(rawStarts, raw.at[pairs[k]]))
    if (!place) continue
    const at = sourceStarts[place.line - 1] + place.column
    const nearest = lastAtOrBefore(written.at, at)
    if (nearest !== -1 && at - written.at[nearest] <= NEAREST)
      found.add(offset + words.at[k], written.source[nearest], written.line[nearest], written.column[nearest])
  }
  return found.at.length > before
}

/** Maps the words nothing else accounts for to the template script they are, by the words themselves. */
function recognize(code: string, templates: Iterable<ProjectTemplate>, found: Mappings, taken: Uint8Array): void {
  const dictionary: Dictionary = new Map()
  const all = wordsOf(code, dictionary)
  const free = all.at.map((at, i) => taken[at] ? -1 : i).filter(i => i !== -1)
  if (free.length < RECOGNIZABLE_WORDS) return
  const id = free.map(i => all.id[i])
  const at = free.map(i => all.at[i])
  const runs = new RunIndex(id)

  const matches: Array<{ template: ProjectTemplate, body: Words, share: number }> = []
  for (const template of templates) {
    for (const range of scriptBodies(template.content)) {
      const body = wordsOf(template.content, dictionary, [range])
      if (body.id.length < RECOGNIZABLE_WORDS) continue
      let known = 0
      for (let i = 0; i + RUN <= body.id.length; i++) if (runs.has(body.id, i)) known++
      const share = known / (body.id.length - RUN + 1)
      if (share >= RECOGNIZED) matches.push({ template, body, share })
    }
  }
  // The best match first: a word belongs to one script.
  matches.sort((a, b) => b.share - a.share || b.body.id.length - a.body.id.length || (a.template.file < b.template.file ? -1 : 1))
  for (const { template, body } of matches) {
    const pairs = alignWords(id, body.id)
    const starts = lineStartsOf(template.content)
    const file = found.file(template.file, template.content)
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i] === -1 || taken[at[i]]) continue
      taken[at[i]] = 1
      const place = positionIn(starts, body.at[pairs[i]])
      found.add(at[i], file, place.line, place.column)
    }
  }
}

/** Reads the origin a build kept in `cacheDir`. */
export function readBundleOrigin(cacheDir: string, hash: string): BundleOrigin | undefined {
  try {
    return JSON.parse(fs.readFileSync(bundleOriginFile(cacheDir, hash), 'utf8')) as BundleOrigin
  }
  catch {
    return undefined
  }
}

const MINIFIED_SUFFIX = '.minified.json'

/**
 * How many shortened scripts one process keeps. A script that carries a
 * request's own data is new on every render, and must not fill the disk.
 */
const MAX_MINIFIED_SCRIPTS = 2000
const keptScripts = new Set<string>()

/** Keeps the text a shortened script was made from. Does nothing unless source maps are asked for. */
export function keepMinifiedScript(source: string, minified: string, projectRoot: string = process.cwd()): void {
  if (!clientSourceMapsEnabled() || !minified || source === minified || keptScripts.size >= MAX_MINIFIED_SCRIPTS) return
  try {
    const file = path.join(bundleCacheDir(projectRoot), `${Bun.hash(minified).toString(16).padStart(16, '0')}${MINIFIED_SUFFIX}`)
    if (keptScripts.has(file)) return
    keptScripts.add(file)
    if (fs.existsSync(file)) return
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ source, minified } satisfies MinifiedScript))
  }
  catch {
    // A map less, never a page less.
  }
}

/** Every shortened script kept for this project. Read once for many maps. */
export function readMinifiedScripts(projectRoot: string = process.cwd()): MinifiedScript[] {
  const dir = bundleCacheDir(projectRoot)
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter(name => name.endsWith(MINIFIED_SUFFIX)).sort()
  }
  catch {
    return []
  }
  return names.flatMap((name) => {
    try {
      return [JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as MinifiedScript]
    }
    catch {
      return []
    }
  // The longest first: one script can be part of another.
  }).sort((a, b) => b.minified.length - a.minified.length)
}

/** The page bundles this machine has served, as the file names pages link them by. */
export function servedBundleFiles(projectRoot: string = process.cwd()): string[] {
  try {
    return fs.readdirSync(stateDir(projectRoot, 'module-bundles'))
      .filter(name => /^[0-9a-f]{16}\.js$/.test(name))
      .sort()
      .map(name => `modules.${name}`)
  }
  catch {
    return []
  }
}

/** Every template of a project, for `servedBundleSourceMap` to recognize scripts by. Read once for many maps. */
export function projectTemplates(projectRoot: string = process.cwd()): ProjectTemplate[] {
  const templates: ProjectTemplate[] = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'pantry' || entry.name === 'dist') continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && entry.name.endsWith('.stx'))
        templates.push({ file: path.relative(projectRoot, file).replaceAll('\\', '/'), content: fs.readFileSync(file, 'utf8') })
    }
  }
  walk(projectRoot)
  return templates.sort((a, b) => (a.file < b.file ? -1 : 1))
}

/**
 * The source map of one page bundle this machine served (`modules.<hash>.js`),
 * or null when it holds nothing the project wrote. For an error reporter to
 * upload: a bundle is made when a page is first rendered, so there is nothing
 * to collect at build time. Never answer a browser with it.
 */
export async function servedBundleSourceMap(file: string, options: { projectRoot?: string, templates?: Iterable<ProjectTemplate>, minified?: Iterable<MinifiedScript> } = {}): Promise<SourceMapV3 | null> {
  const name = /^modules\.([0-9a-f]{16}\.js)$/.exec(file)?.[1]
  if (!name) return null
  const projectRoot = options.projectRoot ?? process.cwd()
  let code: string
  try {
    code = fs.readFileSync(stateDir(projectRoot, 'module-bundles', name), 'utf8')
  }
  catch {
    return null
  }
  const cacheDir = bundleCacheDir(projectRoot)
  return mapServedBundle(code, {
    file,
    origin: hash => readBundleOrigin(cacheDir, hash),
    read: (source) => {
      try {
        return fs.readFileSync(path.resolve(projectRoot, source), 'utf8')
      }
      catch {
        return undefined
      }
    },
    templates: options.templates ?? projectTemplates(projectRoot),
    minified: options.minified ?? readMinifiedScripts(projectRoot),
  })
}
