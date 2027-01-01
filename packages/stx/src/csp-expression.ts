import type { Node } from 'acorn'
import { analyzeScopes, parse } from './js-parser'
import { persistedMemo } from './persisted-memo'

interface CachedCspParts {
  run: string
  globals: ReadonlyArray<readonly [string, boolean]>
  bytes: number
}

// A render reads a page's expressions in the same order every time, so a cache
// smaller than the page drops each one just before it is wanted again and never
// hits. A large workspace page has about 3,600.
//
// Kept over a restart: compiling them parses each one twice, and was most of
// what a workspace page's first render after a start waited for.
const compiledCspExpressions = persistedMemo<CachedCspParts>('csp-expressions', 16384, {
  write: ({ run, globals }) => [run, ...globals],
  read: (stored) => {
    if (!Array.isArray(stored) || typeof stored[0] !== 'string') return undefined
    const [run, ...globals] = stored as [string, ...Array<[string, boolean]>]
    if (!globals.every(entry => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean')) return undefined
    return { run, globals, bytes: run.length * 4 + globals.length * 32 }
  },
}, {
  maxBytes: 8 * 1024 * 1024,
  sizeOf: entry => entry.bytes,
})

/** Server-only code generation. No expression is evaluated while compiling. */
export function compileCspExpression(body: string): string {
  const { run, globals } = compileCspExpressionParts(body)
  return `{run:${run},globals:${emitCspGlobalAccessors(globals)}}`
}

/**
 * Cached internal variant returning immutable `[name, writes]` pairs directly
 * so `precompileCspBindings` avoids allocating a throwaway `Map` per hit (#1945).
 */
export function compileCspExpressionPartsCached(body: string): { run: string, globals: ReadonlyArray<readonly [string, boolean]> } {
  const cached = compiledCspExpressions.get(body)
  if (cached !== undefined)
    return { run: cached.run, globals: cached.globals }

  const { run, globals } = compileCspExpressionParts(body)
  const hit = compiledCspExpressions.get(body)
  return { run, globals: hit ? hit.globals : [...globals.entries()] }
}

export function compileCspExpressionParts(body: string): { run: string, globals: Map<string, boolean> } {
  const cached = compiledCspExpressions.get(body)
  if (cached !== undefined) {
    return { run: cached.run, globals: new Map(cached.globals) }
  }

  const prefix = '(function(){\n'
  const source = prefix + body + '\n})'
  const ast = parse(source, { ecmaVersion: 'latest', ranges: true })
  const scopes = analyzeScopes(ast as Parameters<typeof analyzeScopes>[0], { ecmaVersion: 2024, sourceType: 'script', optimistic: true, ignoreEval: true })
  const parents = new Map<Node, Node>()
  const visit = (node: Node): void => {
    for (const key in node) {
      const value = (node as unknown as Record<string, unknown>)[key]
      if (!value || typeof value !== 'object')
        continue
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const child = value[i]
          if (child && typeof child === 'object' && typeof child.type === 'string') {
            parents.set(child as Node, node)
            visit(child as Node)
          }
        }
      }
      else if (typeof (value as { type?: unknown }).type === 'string') {
        parents.set(value as Node, node)
        visit(value as Node)
      }
    }
  }
  visit(ast)
  const unique = (name: string): string => {
    while (source.includes(name)) name += '_'
    return name
  }
  const frame = unique('__stx_csp_frame__')
  const args = unique('__stx_csp_arguments__')
  const typeOf = unique('__stx_csp_typeof__')
  const edits = new Map<number, { end: number, text: string }>()
  const globals = new Map<string, boolean>()
  for (const reference of scopes.globalScope!.through) {
    const id = reference.identifier as unknown as Node & { name: string, range: [number, number] }
    const name = id.name
    if (name === 'eval' || name === 'Function') throw new Error(`CSP precompilation does not allow ${name} in a template expression`)
    globals.set(name, globals.get(name) || reference.isWrite())
    const parent = parents.get(id) as (Node & { operator?: string, shorthand?: boolean, key?: Node, callee?: Node, tag?: Node, left?: Node }) | undefined
    let start = id.range![0]
    let end = id.range![1]
    let text = `${frame}[${JSON.stringify(name)}]`
    if (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') {
      start = parent.start
      end = parent.end
      text = `${typeOf}(${JSON.stringify(name)})`
    }
    else if (parent?.type === 'Property' && parent.shorthand) text = `${name}: ${text}`
    else if (parent?.type === 'AssignmentPattern' && parent.left === id) {
      const property = parents.get(parent) as Node & { shorthand?: boolean }
      if (property?.type === 'Property' && property.shorthand) text = `${name}: ${text}`
    }
    else if (parent?.callee === id || parent?.tag === id) text = `(0, ${text})`
    edits.set(start, { end, text })
  }
  // Preserve the outer function's arguments, including references captured by
  // arrows. Nested ordinary functions keep their own arguments object.
  const fnScope = scopes.scopes.find(scope => scope.type === 'function')!
  for (const reference of fnScope.variables.find(variable => variable.name === 'arguments')?.references ?? []) {
    const id = reference.identifier as unknown as Node & { range: [number, number] }
    const parent = parents.get(id) as Node & { shorthand?: boolean }
    edits.set(id.range[0], { end: id.range[1], text: parent?.type === 'Property' && parent.shorthand ? 'arguments: ' + args : args })
  }
  let rewritten: string
  if (edits.size === 0) {
    rewritten = body
  }
  else {
    const sorted = [...edits].sort((a, b) => a[0] - b[0])
    const chunks: string[] = []
    let cursor = prefix.length
    const bodyEnd = source.length - 3
    for (let i = 0; i < sorted.length; i++) {
      const [start, edit] = sorted[i]!
      chunks.push(source.slice(cursor, start), edit.text)
      cursor = edit.end
    }
    chunks.push(source.slice(cursor, bodyEnd))
    rewritten = chunks.join('')
  }
  const run = `function(${frame},${args},${typeOf}){\n${rewritten}\n}`
  parse('(' + run + ')', { ecmaVersion: 'latest' })
  const globalEntries = [...globals.entries()]
  compiledCspExpressions.set(body, {
    run,
    globals: globalEntries,
    bytes: run.length * 4 + globalEntries.length * 32,
  })
  return { run, globals }
}

/** Emit one set of lazy accessors for the names used by the registry. */
export function emitCspGlobalAccessors(globals: ReadonlyMap<string, boolean>): string {
  const fallbacks = [...globals].map(([name, writes]) => {
    const value = name === 'value' ? 'assigned' : 'value'
    const setter = writes ? `,set:function(${value}){${name}=${value}}` : ''
    return `[${JSON.stringify(name)}]:{get:function(){return ${name}},type:function(){return typeof ${name}}${setter}}`
  })
  return `{${fallbacks.join(',')}}`
}
