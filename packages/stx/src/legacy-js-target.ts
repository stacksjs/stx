/**
 * Legacy browser JavaScript downleveling and offline relative-path rewriting
 * for constrained WebView environments (e.g., Android 10 / Chrome 74 floor,
 * stacksjs/stx#2355).
 *
 * Uses `acorn` (already a direct runtime dependency of `@stacksjs/stx`) so
 * static builds and signals runtimes can downlevel ES2020–ES2022 syntax and
 * helpers (`?.`, `??`, `??=`, `||=`, `&&=`, numeric separators, `Object.hasOwn`)
 * to ES2019 without adding third-party build dependencies.
 *
 * @module legacy-js-target
 */

import fs from 'node:fs'
import path from 'node:path'
import type { AnyNode } from 'acorn'
import { parse } from './js-parser'

/** Supported JavaScript syntax targets for emitted browser bundles. */
export type BrowserJsTarget = 'esnext' | 'es2019' | 'chrome74'

interface Scope {
  temps: string[]
  alloc: () => string
}

type AstNode = AnyNode & Record<string, any>

const CHROME_TARGET_RE = /^chrome\s*(?:>=\s*)?(\d+)$/i
const POST_ES2019_API_RE = /\bObject\.hasOwn\s*\(/
const UNSUPPORTED_CHROME74_APIS: ReadonlyArray<{ name: string, pattern: RegExp }> = [
  { name: 'Object.hasOwn', pattern: /\bObject\.hasOwn\s*\(/ },
  { name: 'String.prototype.replaceAll', pattern: /\.replaceAll\s*\(/ },
  { name: 'structuredClone', pattern: /\bstructuredClone\s*\(/ },
]
const INLINE_SCRIPT_RE = /(<script\b([^>]*)>)([\s\S]*?)(<\/script>)/gi
const EXTERNAL_OR_SPECIAL_URL_RE = /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i

/**
 * Normalize a configured JS target string (`'chrome74'`, `'chrome >= 74'`,
 * `'es2019'`, `'esnext'`) into a canonical `BrowserJsTarget`.
 */
export function normalizeBrowserJsTarget(target?: string | null): BrowserJsTarget {
  if (!target)
    return 'esnext'
  const normalized = target.trim().toLowerCase()
  if (normalized === 'es2019')
    return 'es2019'
  if (normalized === 'chrome74')
    return 'chrome74'
  const chromeMatch = CHROME_TARGET_RE.exec(normalized)
  if (chromeMatch) {
    const version = Number(chromeMatch[1])
    if (Number.isFinite(version) && version < 80)
      return 'chrome74'
  }
  return 'esnext'
}

/** Whether a configured target requires ES2019 / Chrome 74 downleveling. */
export function isLegacyEs2019Target(target?: string | null): boolean {
  const canonical = normalizeBrowserJsTarget(target)
  return canonical === 'es2019' || canonical === 'chrome74'
}

function chooseTempPrefix(source: string): string {
  let prefix = '__stx_t'
  while (source.includes(prefix))
    prefix += '_'
  return prefix
}

function findArrowTokenEnd(source: string, node: AstNode): number {
  let i = node.params.length > 0 ? (node.params[node.params.length - 1] as AstNode).end : node.start
  const limit = node.body.start
  while (i < limit) {
    const ch = source[i]
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2)
      i = nl === -1 ? limit : nl + 1
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? limit : end + 2
      continue
    }
    if (ch === '=' && source[i + 1] === '>')
      return i + 2
    i++
  }
  return node.body.start
}

function isDirectiveStatement(node: AstNode): boolean {
  return node.type === 'ExpressionStatement'
    && typeof node.directive === 'string'
}

function findDirectivePrologueEnd(body: readonly AstNode[], fallbackStart: number): number {
  let insertAt = fallbackStart
  for (const stmt of body) {
    if (!isDirectiveStatement(stmt))
      break
    insertAt = stmt.end
  }
  return insertAt
}

const SAFE_MEMBER_BASE_TYPES = new Set([
  'Identifier',
  'ThisExpression',
  'Super',
  'MemberExpression',
  'CallExpression',
  'ChainExpression',
  'ArrayExpression',
])

function wrapIfLowPrecedence(code: string, node: AstNode): string {
  if (
    node.type === 'SequenceExpression'
    || node.type === 'AssignmentExpression'
    || node.type === 'ConditionalExpression'
    || node.type === 'LogicalExpression'
    || node.type === 'YieldExpression'
  ) {
    return `(${code})`
  }
  return code
}

function wrapMemberBase(code: string, node: AstNode): string {
  if (SAFE_MEMBER_BASE_TYPES.has(node.type))
    return code
  return `(${code})`
}

function isObjectHasOwnCall(node: AstNode): boolean {
  return node.type === 'CallExpression'
    && !node.optional
    && node.callee?.type === 'MemberExpression'
    && !node.callee.computed
    && !node.callee.optional
    && node.callee.object?.type === 'Identifier'
    && node.callee.object.name === 'Object'
    && node.callee.property?.type === 'Identifier'
    && node.callee.property.name === 'hasOwn'
    && Array.isArray(node.arguments)
    && node.arguments.length === 2
}

function isNumericSeparatorLiteral(node: AstNode): boolean {
  return node.type === 'Literal'
    && typeof node.value === 'number'
    && typeof node.raw === 'string'
    && node.raw.includes('_')
}

function flattenChain(expr: AstNode): { base: AstNode, steps: AstNode[] } {
  const steps: AstNode[] = []
  let current = expr
  while (current && (current.type === 'MemberExpression' || current.type === 'CallExpression')) {
    steps.push(current)
    current = current.type === 'MemberExpression' ? current.object : current.callee
  }
  steps.reverse()
  return { base: current, steps }
}

function isAstNode(value: unknown): value is AstNode {
  return Boolean(value)
    && typeof value === 'object'
    && typeof (value as AstNode).type === 'string'
    && typeof (value as AstNode).start === 'number'
    && typeof (value as AstNode).end === 'number'
}

/**
 * Downlevel ES2020–ES2022 syntax (`?.`, `??`, `??=`, `||=`, `&&=`, numeric
 * separators) and `Object.hasOwn()` into ES2019-compatible JavaScript suitable
 * for Chrome 74+ WebViews.
 */
export function downlevelJsToEs2019(
  source: string,
  options: { sourceType?: 'script' | 'module' } = {},
): string {
  if (!source.trim())
    return source

  const sourceType = options.sourceType ?? 'script'

  // Fast path: already parses cleanly as ES2019 and has no Object.hasOwn().
  if (!POST_ES2019_API_RE.test(source)) {
    try {
      parse(source, { ecmaVersion: 2019, sourceType })
      return source
    }
    catch {
      // Needs ES2019 downleveling; continue below.
    }
  }

  let ast: AstNode
  try {
    ast = parse(source, { ecmaVersion: 'latest', sourceType }) as AstNode
  }
  catch {
    // If parsing as script failed (e.g., module syntax inside an inline tag),
    // retry as the alternate sourceType before giving up.
    try {
      const alt = sourceType === 'script' ? 'module' : 'script'
      ast = parse(source, { ecmaVersion: 'latest', sourceType: alt }) as AstNode
    }
    catch {
      return source
    }
  }

  const prefix = chooseTempPrefix(source)
  let counter = 0
  const makeScope = (): Scope => {
    const temps: string[] = []
    return {
      temps,
      alloc() {
        const name = `${prefix}${counter++}`
        temps.push(name)
        return name
      },
    }
  }

  function emitChildren(node: AstNode, scope: Scope): string {
    const replacements: Array<{ start: number, end: number, text: string }> = []
    const visit = (child: unknown): void => {
      if (Array.isArray(child)) {
        for (const entry of child)
          visit(entry)
        return
      }
      if (!isAstNode(child))
        return
      const emitted = emit(child, scope)
      if (emitted !== source.slice(child.start, child.end))
        replacements.push({ start: child.start, end: child.end, text: emitted })
    }

    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range')
        continue
      visit(node[key])
    }

    if (replacements.length === 0)
      return source.slice(node.start, node.end)

    replacements.sort((a, b) => a.start - b.start || a.end - b.end)
    const parts: string[] = []
    let cursor = node.start
    for (const rep of replacements) {
      if (rep.start < cursor)
        continue
      if (rep.start > cursor)
        parts.push(source.slice(cursor, rep.start))
      parts.push(rep.text)
      cursor = rep.end
    }
    if (cursor < node.end)
      parts.push(source.slice(cursor, node.end))
    return parts.join('')
  }

  function emitBlockWithScope(block: AstNode, blockScope: Scope): string {
    const prologueEnd = findDirectivePrologueEnd(block.body, block.start + 1)
    const restParts: string[] = []
    let cursor = prologueEnd
    for (const stmt of block.body as AstNode[]) {
      if (stmt.end <= prologueEnd)
        continue
      if (stmt.start > cursor)
        restParts.push(source.slice(cursor, stmt.start))
      restParts.push(emit(stmt, blockScope))
      cursor = stmt.end
    }
    if (cursor < block.end)
      restParts.push(source.slice(cursor, block.end))

    const prologue = source.slice(block.start + 1, prologueEnd)
    const rest = restParts.join('')
    if (blockScope.temps.length === 0)
      return `{${prologue}${rest}`

    const decl = `var ${blockScope.temps.join(',')};`
    if (prologueEnd === block.start + 1)
      return `{${decl}${rest}`
    const sep = prologue.trimEnd().endsWith(';') ? '' : ';'
    return `{${prologue}${sep}${decl}${rest}`
  }

  function emitChainExpression(chainNode: AstNode, scope: Scope, isDelete: boolean): string {
    const { base, steps } = flattenChain(chainNode.expression)
    const fallback = isDelete ? 'true' : 'void 0'

    const walk = (baseCode: string, recvCode: string | null, index: number): string => {
      if (index >= steps.length)
        return isDelete ? `delete ${baseCode}` : baseCode

      const step = steps[index]!
      const nextStep = steps[index + 1]

      if (step.type === 'MemberExpression') {
        const propCode = step.computed ? emit(step.property, scope) : ((step.property as AstNode).name as string)
        if (step.optional) {
          const t = scope.alloc()
          const access = step.computed ? `${t}[${propCode}]` : `${t}.${propCode}`
          const rest = walk(access, t, index + 1)
          return `((${t}=${baseCode})==null?${fallback}:${rest})`
        }
        if (nextStep?.type === 'CallExpression' && nextStep.optional) {
          if (baseCode === 'super') {
            const access = step.computed ? `super[${propCode}]` : `super.${propCode}`
            return walk(access, 'this', index + 1)
          }
          const t = scope.alloc()
          const access = step.computed ? `(${t}=${baseCode})[${propCode}]` : `(${t}=${baseCode}).${propCode}`
          return walk(access, t, index + 1)
        }
        const access = step.computed ? `${baseCode}[${propCode}]` : `${baseCode}.${propCode}`
        return walk(access, baseCode, index + 1)
      }

      // CallExpression
      const args = (step.arguments as AstNode[]).map(arg => emit(arg, scope)).join(',')
      if (step.optional) {
        const t = scope.alloc()
        const callExpr = recvCode !== null
          ? `${t}.call(${recvCode}${args ? `,${args}` : ''})`
          : `${t}(${args})`
        const rest = walk(callExpr, null, index + 1)
        return `((${t}=${baseCode})==null?${fallback}:${rest})`
      }
      const callExpr = `${baseCode}(${args})`
      return walk(callExpr, null, index + 1)
    }

    const baseCode = wrapMemberBase(emit(base, scope), base)
    return walk(baseCode, null, 0)
  }

  function emit(node: AstNode, scope: Scope): string {
    if (isNumericSeparatorLiteral(node))
      return (node.raw as string).replace(/_/g, '')

    if (isObjectHasOwnCall(node)) {
      const target = emit(node.arguments[0], scope)
      const prop = emit(node.arguments[1], scope)
      return `Object.prototype.hasOwnProperty.call(${target},${prop})`
    }

    if (node.type === 'UnaryExpression' && node.operator === 'delete' && node.argument?.type === 'ChainExpression')
      return emitChainExpression(node.argument, scope, true)

    if (node.type === 'ChainExpression')
      return emitChainExpression(node, scope, false)

    if (node.type === 'LogicalExpression' && node.operator === '??') {
      const t = scope.alloc()
      const left = wrapIfLowPrecedence(emit(node.left, scope), node.left)
      const right = wrapIfLowPrecedence(emit(node.right, scope), node.right)
      return `((${t}=${left})!=null?${t}:${right})`
    }

    if (
      node.type === 'AssignmentExpression'
      && (node.operator === '??=' || node.operator === '||=' || node.operator === '&&=')
    ) {
      const right = wrapIfLowPrecedence(emit(node.right, scope), node.right)
      if (node.left.type === 'Identifier') {
        const id = node.left.name as string
        if (node.operator === '??=')
          return `(${id}!=null?${id}:(${id}=${right}))`
        if (node.operator === '||=')
          return `(${id}||(${id}=${right}))`
        return `(${id}&&(${id}=${right}))`
      }
      if (node.left.type === 'MemberExpression') {
        const to = scope.alloc()
        const tv = scope.alloc()
        const obj = wrapIfLowPrecedence(emit(node.left.object, scope), node.left.object)
        if (node.left.computed) {
          const tk = scope.alloc()
          const key = wrapIfLowPrecedence(emit(node.left.property, scope), node.left.property)
          const access = `${to}[${tk}]`
          if (node.operator === '??=')
            return `(${to}=${obj},${tk}=${key},(${tv}=${access})!=null?${tv}:(${access}=${right}))`
          if (node.operator === '||=')
            return `(${to}=${obj},${tk}=${key},(${tv}=${access})||(${access}=${right}))`
          return `(${to}=${obj},${tk}=${key},(${tv}=${access})&&(${access}=${right}))`
        }
        const prop = (node.left.property as AstNode).name as string
        const access = `${to}.${prop}`
        if (node.operator === '??=')
          return `(${to}=${obj},(${tv}=${access})!=null?${tv}:(${access}=${right}))`
        if (node.operator === '||=')
          return `(${to}=${obj},(${tv}=${access})||(${access}=${right}))`
        return `(${to}=${obj},(${tv}=${access})&&(${access}=${right}))`
      }
    }

    if (
      node.type === 'FunctionDeclaration'
      || node.type === 'FunctionExpression'
      || node.type === 'ArrowFunctionExpression'
    ) {
      const bodyScope = makeScope()
      const replacements: Array<{ start: number, end: number, text: string }> = []
      for (const param of (node.params as AstNode[])) {
        const paramCode = emit(param, scope)
        if (paramCode !== source.slice(param.start, param.end))
          replacements.push({ start: param.start, end: param.end, text: paramCode })
      }
      if (node.type === 'ArrowFunctionExpression' && node.expression) {
        const bodyCode = emit(node.body, bodyScope)
        if (bodyScope.temps.length > 0) {
          replacements.push({
            start: findArrowTokenEnd(source, node),
            end: node.end,
            text: `{var ${bodyScope.temps.join(',')};return (${bodyCode})}`,
          })
        }
        else if (bodyCode !== source.slice(node.body.start, node.body.end)) {
          replacements.push({ start: node.body.start, end: node.body.end, text: bodyCode })
        }
      }
      else {
        const bodyCode = emitBlockWithScope(node.body, bodyScope)
        if (bodyCode !== source.slice(node.body.start, node.body.end))
          replacements.push({ start: node.body.start, end: node.body.end, text: bodyCode })
      }

      if (replacements.length === 0)
        return source.slice(node.start, node.end)

      replacements.sort((a, b) => a.start - b.start || a.end - b.end)
      const parts: string[] = []
      let cursor = node.start
      for (const rep of replacements) {
        if (rep.start > cursor)
          parts.push(source.slice(cursor, rep.start))
        parts.push(rep.text)
        cursor = rep.end
      }
      if (cursor < node.end)
        parts.push(source.slice(cursor, node.end))
      return parts.join('')
    }

    if (node.type === 'StaticBlock')
      return emitBlockWithScope(node, makeScope())

    return emitChildren(node, scope)
  }

  const rootScope = makeScope()
  const prologueEnd = findDirectivePrologueEnd(ast.body, 0)
  const restParts: string[] = []
  let cursor = prologueEnd
  for (const stmt of ast.body as AstNode[]) {
    if (stmt.end <= prologueEnd)
      continue
    if (stmt.start > cursor)
      restParts.push(source.slice(cursor, stmt.start))
    restParts.push(emit(stmt, rootScope))
    cursor = stmt.end
  }
  if (cursor < source.length)
    restParts.push(source.slice(cursor))

  const prologue = source.slice(0, prologueEnd)
  const rest = restParts.join('')
  if (rootScope.temps.length === 0)
    return `${prologue}${rest}`

  const decl = `var ${rootScope.temps.join(',')};`
  if (prologueEnd === 0)
    return `${decl}${rest}`
  const sep = prologue.trimEnd().endsWith(';') ? '' : ';'
  return `${prologue}${sep}${decl}${rest}`
}

/**
 * Verify that JavaScript source parses cleanly under ES2019 (Chrome 74 V8 7.4)
 * and does not reference post-Chrome-74 standard library APIs.
 */
export function assertEs2019Compatible(
  source: string,
  options: { sourceType?: 'script' | 'module' } = {},
): { ok: boolean, error?: string, unsupportedApis: string[] } {
  const unsupportedApis = UNSUPPORTED_CHROME74_APIS
    .filter(({ pattern }) => pattern.test(source))
    .map(({ name }) => name)

  const sourceType = options.sourceType ?? 'script'
  try {
    parse(source, { ecmaVersion: 2019, sourceType })
  }
  catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      unsupportedApis,
    }
  }

  return { ok: unsupportedApis.length === 0, unsupportedApis }
}

function listFilesByExtension(dir: string, extensions: readonly string[]): string[] {
  const found: string[] = []
  if (!fs.existsSync(dir))
    return found
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory())
        walk(full)
      else if (entry.isFile() && extensions.some(ext => full.endsWith(ext)))
        found.push(full)
    }
  }
  walk(dir)
  return found
}

function isExecutableInlineScript(attrs: string): { executable: boolean, sourceType: 'script' | 'module' } {
  if (/\bsrc\s*=/i.test(attrs))
    return { executable: false, sourceType: 'script' }
  const typeMatch = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
  const rawType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase()
  if (!rawType || rawType === 'text/javascript' || rawType === 'application/javascript')
    return { executable: true, sourceType: 'script' }
  if (rawType === 'module')
    return { executable: true, sourceType: 'module' }
  return { executable: false, sourceType: 'script' }
}

/**
 * Downlevel every emitted `.js`/`.mjs` asset and inline `<script>` inside a
 * static build directory to ES2019 (Chrome 74).
 */
export function downlevelBuiltOutputToEs2019(outDir: string): { jsFiles: number, htmlFiles: number } {
  let jsFiles = 0
  let htmlFiles = 0

  for (const file of listFilesByExtension(outDir, ['.js', '.mjs'])) {
    const original = fs.readFileSync(file, 'utf8')
    const sourceType: 'script' | 'module' = file.endsWith('.mjs') || /\b(?:import|export)\b/.test(original)
      ? 'module'
      : 'script'
    const transformed = downlevelJsToEs2019(original, { sourceType })
    if (transformed !== original) {
      fs.writeFileSync(file, transformed)
      jsFiles++
    }
  }

  for (const file of listFilesByExtension(outDir, ['.html'])) {
    const original = fs.readFileSync(file, 'utf8')
    const transformed = original.replace(INLINE_SCRIPT_RE, (whole, open: string, attrs: string, body: string, close: string) => {
      if (!body.trim())
        return whole
      const check = isExecutableInlineScript(attrs)
      if (!check.executable)
        return whole
      const next = downlevelJsToEs2019(body, { sourceType: check.sourceType })
      return next === body ? whole : `${open}${next}${close}`
    })
    if (transformed !== original) {
      fs.writeFileSync(file, transformed)
      htmlFiles++
    }
  }

  return { jsFiles, htmlFiles }
}

/**
 * Rewrite root-relative local asset URLs (`/_stx/...`, `/_stx-fragments/...`,
 * and any `/path` whose target file exists inside `outDir`) to page-relative
 * paths (`./...` or `../...`) so offline WebViews (e.g., Craft Android
 * `WebViewAssetLoader`) and subpath static servers resolve all assets cleanly.
 */
export function rewriteBuiltOutputToRelativePaths(outDir: string): { htmlFiles: number } {
  let htmlFiles = 0
  const resolvedOutDir = path.resolve(outDir)

  for (const file of listFilesByExtension(resolvedOutDir, ['.html'])) {
    const original = fs.readFileSync(file, 'utf8')
    const rel = path.relative(path.dirname(file), resolvedOutDir).replace(/\\/g, '/')
    const prefix = rel ? `${rel}/` : './'

    const rewriteUrl = (rawUrl: string): string => {
      if (!rawUrl.startsWith('/') || EXTERNAL_OR_SPECIAL_URL_RE.test(rawUrl))
        return rawUrl
      const cleanPath = rawUrl.split(/[?#]/, 1)[0]!.slice(1)
      if (!cleanPath)
        return rawUrl
      if (cleanPath.startsWith('_stx/') || cleanPath.startsWith('_stx-fragments/'))
        return `${prefix}${rawUrl.slice(1)}`
      const candidate = path.resolve(resolvedOutDir, cleanPath)
      if (candidate.startsWith(`${resolvedOutDir}${path.sep}`) && fs.existsSync(candidate) && fs.statSync(candidate).isFile())
        return `${prefix}${rawUrl.slice(1)}`
      return rawUrl
    }

    const transformed = original.replace(
      /\b(src|href|data-stx-chunk|data-stx-fragment)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
      (whole, attr: string, dq?: string, sq?: string) => {
        const value = dq ?? sq ?? ''
        const next = rewriteUrl(value)
        if (next === value)
          return whole
        const quote = dq !== undefined ? '"' : '\''
        return `${attr}=${quote}${next}${quote}`
      },
    )

    if (transformed !== original) {
      fs.writeFileSync(file, transformed)
      htmlFiles++
    }
  }

  return { htmlFiles }
}
