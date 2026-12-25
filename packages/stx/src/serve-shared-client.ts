/**
 * Link the client code every request of a page has in common, instead of
 * writing it into each response (`externalizePageSetup` in serve mode).
 *
 * The files are public and kept for a year, so nothing a request supplied may
 * reach one. That is settled by where their contents come from: expressions
 * are read out of the template files themselves, never out of the rendered
 * page, which only says which of them it needs; setup code is what the
 * compiler made of an authored script before any value was written into it
 * (shared-client-scripts.ts). An expression the render wrote a value into is
 * in no template file, so it is left for the page's own inline registry.
 *
 * A template with enough code of its own is one file, so its URL does not
 * depend on what else the page rendered: a layout's navigation is the same
 * file on every page. Everything that comes and goes with a request's data
 * shares one more: the page's small templates, and what the others read inside
 * a short `@if` or loop. One listing with opening hours and one without then
 * differ by that file alone. Which expressions share a file is only a matter
 * of caching; either way they are ones the page asked for, so a branch no
 * visitor was served is never published.
 *
 * @module serve-shared-client
 */

import fs from 'node:fs'
import { keepMinifiedScript } from './bundle-source-maps'
import { registerServeModuleBundle } from './caching'
import type { SharedBindings } from './csp-precompile'
import { authoredBindings, bindingRegistryCode } from './csp-precompile'
import { scanHtmlScriptElements } from './html-masking'
import { contentKey, renderMemo } from './render-memo'
import { componentFactoryId, type SharedClientFactory, type SharedClientScripts } from './shared-client-scripts'
import { staticFragmentRanges } from './static-fragments'

/** Code from one template worth a request of its own; less joins the page's shared file. */
const OWN_FILE_BYTES = 8 * 1024
/** The markup below which a branch is a detail of its template rather than most of it. */
const SMALL_BRANCH_CHARS = 4096
/** Directives whose body a request's data can leave out of the page. */
const BRANCH_DIRECTIVE_RE = /@(end)?(if|unless|foreach|forelse|for|while|switch|isset|empty|auth|guest|cannot|can|env)\b|@(?:elseif|else|case|default)\b/g
/** Expressions alone, below which a request costs more than the bytes. */
const MIN_FILE_BYTES = 4096

interface AuthoredFile {
  version: string
  bindings: Map<string, string>
  /** Those read only inside a small branch. */
  optional: Set<string>
  bytes: number
}

/** Whether a position in a template is inside a small branch. A misread directive only moves code between files. */
function smallBranches(source: string): (position: number) => boolean {
  const ranges: Array<[start: number, end: number]> = []
  const open: Array<{ name: string, at: number }> = []
  const close = (at: number, end: number): void => {
    if (end - at < SMALL_BRANCH_CHARS) ranges.push([at, end])
  }
  for (const match of source.matchAll(BRANCH_DIRECTIVE_RE)) {
    const at = match.index
    const name = match[2]
    if (match[1]) {
      const opened = open.findLastIndex(block => block.name === name)
      if (opened === -1) continue
      close(open[opened]!.at, at)
      open.length = opened
    }
    else if (name) {
      open.push({ name, at })
    }
    else if (open.length) {
      const block = open[open.length - 1]!
      close(block.at, at)
      block.at = at
    }
  }
  return position => ranges.some(([start, end]) => position >= start && position < end)
}

const authoredFiles = renderMemo<AuthoredFile>(1024, { maxBytes: 16 * 1024 * 1024, sizeOf: file => file.bytes })

/** What a template file's text registers, read again when the file changes. */
function authoredFile(file: string): AuthoredFile | null {
  try {
    const { mtimeMs, size } = fs.statSync(file)
    const version = `${mtimeMs}:${size}`
    const known = authoredFiles.get(file)
    if (known?.version === version) return known
    const source = fs.readFileSync(file, 'utf8')
    const inSmallBranch = smallBranches(source)
    const always = new Set<string>()
    let position = -1
    let small = false
    const bindings = authoredBindings(source, (key, at) => {
      if (at !== position) small = inSmallBranch(position = at)
      if (!small) always.add(key)
    })
    const optional = new Set([...bindings.keys()].filter(key => !always.has(key)))
    let bytes = 256
    for (const [key, body] of bindings) bytes += (key.length + body.length) * 2 + 128
    const read = { version, bindings, optional, bytes }
    authoredFiles.set(file, read)
    return read
  }
  catch {
    // Unreadable, or markup the scanner refuses: its expressions stay inline.
    return null
  }
}

const registries = renderMemo<ReturnType<typeof bindingRegistryCode>>(512, {
  maxBytes: 16 * 1024 * 1024,
  sizeOf: ({ code, keys }) => code.length * 2 + keys.size * 128,
})

function registryOf(id: string, bindings: ReadonlyMap<string, string>, minify: boolean): ReturnType<typeof bindingRegistryCode> {
  const key = `${minify}\0${id}`
  const known = registries.get(key)
  if (known) return known
  const built = bindingRegistryCode(bindings, minify)
  registries.set(key, built)
  return built
}

const factoryCode = renderMemo<{ code: string | null }>(512, {
  maxBytes: 16 * 1024 * 1024,
  sizeOf: ({ code }) => (code?.length ?? 0) * 2 + 64,
})
let factoryMinifier: Bun.Transpiler | undefined

/**
 * The statement registering a factory, or null for code that does not parse:
 * a file holds many, and one bad script must not take the others with it.
 */
function factoryRegistration({ code }: SharedClientFactory, minify: boolean): string | null {
  const key = contentKey(code, minify)
  const known = factoryCode.get(key)
  if (known) return known.code
  const id = JSON.stringify(componentFactoryId(code))
  const source = `(function() {
  const factories = window.__stxComponentFactories = window.__stxComponentFactories || {};
  try { factories[${id}] = factories[${id}] || ${code}; }
  catch (e) { console.error('[stx] component factory ' + ${id} + ' failed to register; instances of it will not hydrate.', e); }
})();`
  let registration: string | null = null
  try {
    factoryMinifier ??= new Bun.Transpiler({ loader: 'js', minify: { whitespace: true, identifiers: true, syntax: true } } as ConstructorParameters<typeof Bun.Transpiler>[0])
    const minified = factoryMinifier.transformSync(source).trim()
    registration = minify ? minified : source
    if (minify) keepMinifiedScript(source, minified)
  }
  catch {}
  factoryCode.set(key, { code: registration })
  return registration
}

/** One template's part of the page's shared code. */
interface FilePart {
  id: string
  bindings: Map<string, string>
  factories: Map<string, string>
}

export class SharedClient implements SharedBindings {
  private readonly parts = new Map<string, FilePart>()
  /** What the page's own data decides whether it needs. */
  private readonly rest: FilePart = { id: '', bindings: new Map(), factories: new Map() }
  private readonly files: string[]
  private linked: string | null = null

  constructor(files: Iterable<string>, private readonly minify: boolean) {
    // Sorted, so a page reaches the same bytes whichever order it rendered in.
    this.files = [...new Set(files)].filter(file => /\.(?:stx|vue)$/i.test(file)).sort()
  }

  /** Swap each setup script that has a shared form for the call into it. */
  replaceScripts(html: string, scripts: SharedClientScripts): string {
    if (!scripts.size) return html
    // A deferred fragment brings its own scripts when it loads.
    const fragments = staticFragmentRanges(html)
    const chunks: string[] = []
    let cursor = 0
    for (const script of scanHtmlScriptElements(html)) {
      if (!script.attrs.includes('data-stx-scoped')) continue
      const shared = scripts.get(html.slice(script.bodyStart, script.bodyEnd))
      if (!shared || fragments.some(({ openEnd, closeStart }) => script.start >= openEnd && script.end <= closeStart)) continue
      const registrations = shared.factories.map(factory => factoryRegistration(factory, this.minify))
      if (registrations.includes(null)) continue
      shared.factories.forEach((factory, index) => {
        this.partOf(factory.file).factories.set(componentFactoryId(factory.code), registrations[index]!)
      })
      if (shared.call) {
        chunks.push(html.slice(cursor, script.bodyStart), shared.call)
        cursor = script.bodyEnd
      }
      else {
        chunks.push(html.slice(cursor, script.start))
        cursor = script.end
      }
    }
    if (!chunks.length) return html
    chunks.push(html.slice(cursor))
    return chunks.join('')
  }

  take(keys: ReadonlyMap<string, string>): Set<string> {
    for (const file of this.files) {
      const authored = authoredFile(file)
      if (!authored) continue
      const bindings = new Map<string, string>()
      const picked: number[] = []
      const optional: number[] = []
      let index = 0
      for (const [key, source] of authored.bindings) {
        if (keys.has(key)) {
          const small = authored.optional.has(key)
          ;(small ? optional : picked).push(index)
          ;(small ? this.rest.bindings : bindings).set(key, source)
        }
        index++
      }
      if (optional.length) this.rest.id += `${file}\0${authored.version}\0?${optional.join()}\x01`
      if (!picked.length) continue
      const part = this.partOf(file)
      part.bindings = bindings
      part.id = `${file}\0${authored.version}\0${picked.join()}`
    }
    return this.link()
  }

  tags(): string {
    if (this.linked === null) this.link()
    return this.linked!
  }

  private partOf(file: string): FilePart {
    let part = this.parts.get(file)
    if (!part) {
      part = { id: '', bindings: new Map(), factories: new Map() }
      this.parts.set(file, part)
    }
    return part
  }

  /** Register the page's files, and answer which expressions they hold. */
  private link(): Set<string> {
    const taken = new Set<string>()
    let tags = ''
    const rest = this.rest
    const emit = (part: FilePart, minimum: number): boolean => {
      const registry = part.bindings.size ? registryOf(part.id, part.bindings, this.minify) : null
      const code = [registry?.code, ...part.factories.values()].filter(Boolean).join('\n')
      if (!code || code.length < minimum) return false
      for (const key of registry?.keys ?? []) taken.add(key)
      // Loaded once per document by the router, ahead of every inline script.
      // A page whose setup calls a shared factory keeps its values in the
      // HTML, so it is not deferred either (build-defer-scripts.ts).
      const setup = part.factories.size ? ' data-stx-page-factory' : ''
      tags += `<script data-stx-scoped data-stx-run="always" data-stx-modules${setup} src="${registerServeModuleBundle(code)}"></script>\n`
      return true
    }
    for (const [, part] of [...this.parts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      if (emit(part, OWN_FILE_BYTES)) continue
      rest.id += `${part.id}\x01`
      for (const [key, source] of part.bindings) rest.bindings.set(key, source)
      for (const [id, code] of part.factories) rest.factories.set(id, code)
    }
    emit(rest, rest.factories.size ? 0 : MIN_FILE_BYTES)
    this.linked = tags
    return taken
  }
}

/** Put the links ahead of a document's first script, for a page with no registry to place them with. */
export function insertSharedClientTags(html: string, tags: string): string {
  if (!tags) return html
  const first = scanHtmlScriptElements(html)[0]
  if (!first) return tags + html
  // Ahead of a deferred fragment, not inside it: the rest of the page calls into these files.
  const fragment = staticFragmentRanges(html).find(({ openEnd, closeStart }) => first.start >= openEnd && first.start < closeStart)
  const at = fragment?.openStart ?? first.start
  return html.slice(0, at) + tags + html.slice(at)
}
