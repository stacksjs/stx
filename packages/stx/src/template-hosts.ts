/**
 * The files a partial or layout is rendered inside, for type checking.
 *
 * A partial's markup is not a page. `@include('table-session')` puts it inside
 * the including page, where its `{{ }}` expressions read the page's server
 * values and its bindings (`@click`, `:text`, `{{ loading() }}`) read the
 * page's client script. Checked on its own, every one of those names was
 * "Cannot find name": one app had 212 such errors across its partials, on
 * markup that renders, and a gate that invents errors gets muted.
 *
 * So a template that other templates statically `@include`, `@extends` or
 * `@layout` is checked once per chain of hosts it is reachable from, against
 * the names those hosts' scripts declare (nearest host winning, as at
 * runtime), plus the data an `@include` passes. A template nothing hosts is
 * still checked on its own.
 *
 * The partial's own `<script server>` is unchanged: the server names it reads
 * from its caller are declared by its `InheritedContext` contract
 * (inherited-context.ts), which is checked at every leaf call site.
 *
 * @module template-hosts
 */
import fs from 'node:fs'
import path from 'node:path'
import { componentDirectiveExpression } from './component-library'
import { STX_ENGINE_BINDING_NAMES } from './engine-bindings'
import { layoutBase, nearestLayoutsDir } from './layout-paths'
import { bracketDepths, stripCommentsAndLiterals } from './strip-literals'
import {
  absolutizeRelativeSpecifiers,
  blankScriptDirectives,
  collectBlockDeclarations,
  extractScriptBlocks,
  interpolationScopeCode,
  maskNonTemplateRegions,
  projectScriptInterpolations,
  typeScopeImports,
} from './stx-virtual-ts'

const engineBindings = new Set<string>(STX_ENGINE_BINDING_NAMES)

/**
 * The value names a block's imports bind: named and default ones, not
 * type-only ones, and not the engine bindings a server block takes from `stx`,
 * which the server extractor does not republish.
 */
export function valueImportNames(code: string): string[] {
  const result: string[] = []
  const masked = stripCommentsAndLiterals(code)
  for (const match of code.matchAll(/\bimport\s+(type\s+)?([\w$*{}\s,]+?)\s+from\s*(['"])([^'"]+)\3/g)) {
    if (match[1] || masked.slice(match.index!, match.index! + 6) !== 'import')
      continue
    const clause = match[2]!.trim()
    const fromStx = ['stx', '@stacksjs/stx'].includes(match[4]!)
    if (/^[A-Za-z_$][\w$]*$/.test(clause)) {
      result.push(clause)
      continue
    }
    if (!clause.startsWith('{') || !clause.endsWith('}'))
      continue
    for (const entry of clause.slice(1, -1).split(',')) {
      if (/^\s*type\s+/.test(entry))
        continue
      const [imported, local = imported] = entry.trim().split(/\s+as\s+/)
      if (local && !(fromStx && engineBindings.has(imported!)))
        result.push(local)
    }
  }
  return result
}

export type TemplateEdgeKind = 'include' | 'extends' | 'layout'

/** One `@include` / `@extends` / `@layout` directive in a template. */
export interface TemplateEdge {
  kind: TemplateEdgeKind
  /** Offset of the directive in the template. */
  offset: number
  /** The literal name, or undefined for a dynamic path. */
  name?: string
  /** The file a literal name resolves to, whether or not it exists. */
  target?: string
  /** An `@include`'s data argument, as written. */
  args?: string
}

export interface TemplateDirectories {
  partials: string
  layouts: string
}

/**
 * Where a file's `@include` and `@layout` names resolve.
 *
 * The configured directories when there are any; otherwise beside the `views`
 * directory the file sits under, which is the renderer's default layout.
 */
export function templateDirectories(file: string, partialsDir?: string, layoutsDir?: string): TemplateDirectories {
  const resolved = path.resolve(file)
  const views = resolved.split(path.sep).lastIndexOf('views')
  const root = views >= 0 ? resolved.split(path.sep).slice(0, views).join(path.sep) : path.dirname(resolved)
  return {
    partials: path.resolve(partialsDir || path.join(root, 'partials')),
    layouts: path.resolve(layoutsDir || path.join(root, 'views/layouts')),
  }
}

function layoutTarget(file: string, name: string, layouts: string): string {
  const directory = path.dirname(file)
  const literal = name.endsWith('.stx') ? name : `${name}.stx`
  const direct = path.resolve(directory, literal)
  if (path.isAbsolute(name) || name.startsWith('.') || (direct !== file && fs.existsSync(direct)))
    return direct

  const configured = layoutBase(layouts, literal)
  if (configured !== file && fs.existsSync(configured))
    return configured
  const nearest = nearestLayoutsDir(directory)
  const local = nearest && layoutBase(nearest, literal)
  if (local && local !== file && fs.existsSync(local))
    return local
  // Leave missing targets visible to inherited-context diagnostics.
  return direct === file ? direct : configured
}

/**
 * The template directives in `text`, resolved the way inherited contexts are.
 *
 * Directives inside scripts, comments and `@verbatim` are not template
 * directives and are skipped (`maskNonTemplateRegions`).
 */
export function staticTemplateEdges(text: string, currentFile: string, directories: TemplateDirectories): TemplateEdge[] {
  const edges: TemplateEdge[] = []
  if (!/@(?:include|extends|layout)\s*\(/.test(text))
    return edges
  const masked = maskNonTemplateRegions(text)
  const directive = /@(include|extends|layout)\s*\(/g
  let match: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((match = directive.exec(masked))) {
    const parsed = componentDirectiveExpression(masked, directive.lastIndex - 1)
    if (!parsed)
      continue
    directive.lastIndex = parsed.end
    const kind = match[1] as TemplateEdgeKind
    const literal = /^\s*(['"])(.*?)\1\s*(?:,\s*([\s\S]*))?$/.exec(parsed.expression)
    if (!literal) {
      edges.push({ kind, offset: match.index })
      continue
    }
    const name = literal[2]!
    const target = kind === 'include'
      ? path.resolve(name.startsWith('.') ? path.dirname(currentFile) : directories.partials, name.endsWith('.stx') ? name : `${name}.stx`)
      : layoutTarget(currentFile, name, directories.layouts)
    edges.push({ kind, offset: match.index, name, target, ...(literal[3] !== undefined ? { args: literal[3].trim() } : {}) })
  }
  return edges
}

/** A file that renders a template, and how. */
export interface TemplateHost {
  host: string
  kind: TemplateEdgeKind
  /** The `@include` data argument, evaluated in the host's scope. */
  args?: string
}

/**
 * For every template some candidate statically hosts, the hosts.
 *
 * `read` returns a file's text, or undefined when it cannot be read.
 */
export function collectTemplateHosts(
  candidates: Iterable<string>,
  read: (file: string) => string | undefined,
  directoriesFor: (file: string) => TemplateDirectories,
): Map<string, TemplateHost[]> {
  const hosts = new Map<string, TemplateHost[]>()
  for (const candidate of new Set([...candidates].map(file => path.resolve(file)))) {
    const text = read(candidate)
    if (text === undefined)
      continue
    for (const edge of staticTemplateEdges(text, candidate, directoriesFor(candidate))) {
      if (!edge.target || edge.target === candidate || read(edge.target) === undefined)
        continue
      const list = hosts.get(edge.target) ?? []
      // One host including the same partial twice gives it the same scope twice.
      if (!list.some(entry => entry.host === candidate && entry.kind === edge.kind && entry.args === edge.args))
        list.push({ host: candidate, kind: edge.kind, ...(edge.args !== undefined ? { args: edge.args } : {}) })
      hosts.set(edge.target, list)
    }
  }
  return hosts
}

/**
 * Every chain of hosts `target` is rendered in, nearest host first.
 *
 * A host that is itself hosted continues the chain, so a partial inside a
 * partial is checked in the page that includes the outer one. Cycles end a
 * chain where they would repeat, and chains stop at 32 hosts, as the
 * inherited-context walk does.
 */
export function hostChains(target: string, hosts: ReadonlyMap<string, TemplateHost[]>, limit = 32): TemplateHost[][] {
  const chains: TemplateHost[][] = []
  const seen = new Set<string>()
  const walk = (file: string, chain: TemplateHost[], visited: ReadonlySet<string>): void => {
    const next = (hosts.get(file) ?? []).filter(edge => !visited.has(edge.host))
    if (next.length === 0 || chain.length >= limit) {
      if (chain.length === 0)
        return
      const key = chain.map(edge => `${edge.host}\0${edge.kind}\0${edge.args ?? ''}`).join('\n')
      if (!seen.has(key)) {
        seen.add(key)
        chains.push(chain)
      }
      return
    }
    for (const edge of next)
      walk(edge.host, [...chain, edge], new Set([...visited, edge.host]))
  }
  walk(path.resolve(target), [], new Set([path.resolve(target)]))
  return chains
}

/** Identifier keys of an object literal (`{ a: 1, b, 'c': 2 }` gives a, b and c). */
export function objectLiteralKeys(expression: string): string[] {
  const text = expression.trim()
  if (!text.startsWith('{') || !text.endsWith('}'))
    return []
  const body = text.slice(1, -1)
  const masked = stripCommentsAndLiterals(body)
  const { depths } = bracketDepths(masked)
  const keys: string[] = []
  let start = 0
  const take = (end: number): void => {
    const original = body.slice(start, end).trim()
    const entry = masked.slice(start, end).trim()
    start = end + 1
    if (!entry || entry.startsWith('...'))
      return
    const quoted = /^(['"])([A-Za-z_$][\w$]*)\1\s*:/.exec(original)
    const plain = /^([A-Za-z_$][\w$]*)\s*(?::|\(|$)/.exec(entry)
    const key = quoted?.[2] ?? plain?.[1]
    if (key)
      keys.push(key)
  }
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] === ',' && depths[i] === 0)
      take(i)
  }
  take(masked.length)
  return [...new Set(keys)]
}

/** The type scope a chain of hosts gives the template at its end. */
export interface HostScopeModule {
  /** A TypeScript module exporting `Scope`, the names in scope and their types. */
  text: string
  /** Every value name `Scope` carries. */
  names: string[]
}

/**
 * A module typing what `chain` puts in scope for the template it ends at.
 *
 * Each host's script blocks become the body of a function, outermost host
 * first, that receives the names of the hosts around it and returns them with
 * its own (and the include's data) on top. That is the runtime's order: a
 * nearer declaration shadows an outer one. Imports are lifted out under
 * private names, as for the inherited context, since an import cannot sit in
 * a function body.
 *
 * `prefix` names the module's private declarations.
 */
export function hostScopeModule(chain: readonly TemplateHost[], read: (file: string) => string | undefined, prefix = '__StxHost'): HostScopeModule {
  const declarations: string[] = []
  let parentType = '{}'
  let keys: string[] = []
  for (const [index, edge] of [...chain].reverse().entries()) {
    const id = `${prefix}${index}`
    const text = read(edge.host) ?? ''
    const directory = path.dirname(edge.host)
    const blocks = extractScriptBlocks(text)
    const scope = interpolationScopeCode(blocks)
    const bodies: string[] = []
    for (const [blockIndex, block] of blocks.entries()) {
      // A `{{ }}` in a script body is a syntax error to TypeScript; project it
      // the way the page's own buffer does.
      const projection = projectScriptInterpolations(block.code, scope, `${id}_${blockIndex}`)
      for (const declaration of projection.declarations)
        declarations.push(absolutizeRelativeSpecifiers(declaration.text, directory))
      bodies.push(blankScriptDirectives(projection.code))
    }
    const code = absolutizeRelativeSpecifiers(bodies.join('\n;\n'), directory)
    const lifted = typeScopeImports(code, id)
    declarations.push(...lifted.imports)
    const own = [...new Set([...collectBlockDeclarations(code), ...valueImportNames(code)])]
    const input = keys.filter(key => !own.includes(key))
    const body = lifted.body.replace(/^[ \t]*export[ \t]+(?=(?:const|let|var|function|async|class|interface|type|enum)\b)/gm, '')
    // Preserve declared union types on top-level `let x: Foo | null = null` so
    // TypeScript control-flow narrowing inside `read()` does not collapse `x` to
    // `null` or `undefined` when partials read `x?.prop` (which would narrow to `never`).
    const annotatedLets = new Map<string, string>()
    for (const match of body.matchAll(/^[ \t]*(?:let|var)\s+([A-Za-z_$][\w$]*)\s*:\s*([^=\n;]+?)\s*(?:=|;|$)/gm)) {
      const name = match[1]
      const typeText = match[2].trim()
      if (name && typeText && own.includes(name) && !typeText.includes('{') && !typeText.includes('}')) {
        annotatedLets.set(name, typeText)
      }
    }
    const returnProps = own.map(name => annotatedLets.has(name) ? `${name}: ${name} as (${annotatedLets.get(name)})` : name)
    const data = edge.kind === 'include' && edge.args ? edge.args : ''
    declarations.push(
      `type ${id}Parent = ${parentType};`,
      `namespace ${id} {`,
      ...lifted.aliases,
      `export async function read(__stxParent: ${id}Parent) {`,
      input.length > 0 ? `const { ${input.join(', ')} } = __stxParent;` : '',
      body,
      `;return { ...__stxParent${returnProps.length > 0 ? `, ${returnProps.join(', ')}` : ''}${data ? `, ...(${data})` : ''} };`,
      '}',
      '}',
    )
    parentType = `Awaited<ReturnType<typeof ${id}.read>>`
    keys = [...new Set([...keys, ...own, ...(data ? objectLiteralKeys(data) : [])])]
  }
  declarations.push(`export type Scope = ${parentType}`, 'export {}', '')
  return { text: declarations.join('\n'), names: keys }
}

/** Read a template from disk, or undefined when it is not there. */
export function readTemplateFile(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8')
  }
  catch {
    return undefined
  }
}

/**
 * The templates that might host one of `files`: those files, and every `.stx`
 * file under the directory each existing partials or layouts directory sits
 * in (`resources/` for `resources/partials`), skipping `node_modules` and
 * dot-directories.
 */
export async function templateHostCandidates(files: readonly string[], directoriesFor: (file: string) => TemplateDirectories): Promise<string[]> {
  const roots = new Set<string>()
  for (const file of files) {
    // A single framework layout may sit outside the configured app directories.
    // Its neighbouring pages are still hosts, even without a partials directory.
    const filePath = path.resolve(file)
    const marker = filePath.lastIndexOf(`${path.sep}layouts${path.sep}`)
    if (marker > 0)
      roots.add(filePath.slice(0, marker))
    const { partials, layouts } = directoriesFor(file)
    for (const directory of [partials, layouts]) {
      if (fs.existsSync(directory))
        roots.add(path.dirname(directory))
    }
  }
  // A root inside another root is scanned with it.
  const outermost = [...roots].filter(root => ![...roots].some(other => other !== root && root.startsWith(other + path.sep)))
  const candidates = new Set(files.map(file => path.resolve(file)))
  const glob = new Bun.Glob('**/*.stx')
  for (const root of outermost) {
    for await (const file of glob.scan({ cwd: root, absolute: true, onlyFiles: true })) {
      if (!/[\\/](?:node_modules|\.[^\\/]+)[\\/]/.test(path.relative(root, file).replace(/^/, '/')))
        candidates.add(path.resolve(file))
    }
  }
  return [...candidates]
}
