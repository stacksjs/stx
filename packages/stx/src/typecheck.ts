/**
 * Type-check the TypeScript inside `.stx` files.
 *
 * `tsc` treats `.stx` as an unknown extension, so a page's `<script server>` and
 * `<script client>` blocks were checked by nothing. The only way to get coverage
 * on template logic was to move it into a `.ts` file on the tsconfig include
 * path — so apps split pages by "can tsc see it" rather than by cohesion, and
 * hand-wrote ambient interfaces that verify nothing. See #1852.
 *
 * ## How it works
 *
 * Each script block becomes its own virtual `.ts` file. Two properties matter:
 *
 *  - **Blocks are checked separately, never concatenated.** The editor plugin
 *    appends every block into one virtual file, which makes two blocks that
 *    legitimately declare the same local name collide, and lets a client block
 *    "see" server bindings it cannot reach at runtime. Both are false signals.
 *
 *  - **Line numbers are preserved by padding.** The virtual file is prefixed
 *    with one newline per line that preceded the block, so a diagnostic's line
 *    number IS the line number in the `.stx` file. No offset arithmetic, and
 *    nothing to get wrong when a file has several blocks.
 *
 * Runtime globals (`state`, `onMount`, `useQuery`, …) resolve because the
 * package's own `stx.d.ts` is added to the program. That is the difference
 * between this and the editor plugin, which instead *suppresses* every
 * "Cannot find name" diagnostic mentioning a known global — and so also
 * suppresses genuine typos.
 *
 * @module typecheck
 */

import type { MappedLine, ScriptBlock, ScriptKind, VirtualFile } from './stx-virtual-ts'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { BROWSER_CORE_IMPORTS } from './browser-core-imports'
import path from 'node:path'
import type { ComposableModule } from './composable-loader'
import { listComposableModules } from './composable-loader'
import { STX_RUNTIME_GLOBALS } from './runtime-globals'
import { SERVER_ONLY_COMPOSABLES } from './unresolved-identifiers'
import { stateDir } from './state-dir'
import { loadStxConfig } from './config'
import {
  rewriteRelativeSpecifiers,
  buildVirtualTypeScript,
  extractScriptBlocks,
  resolvePosition,
  clientPayloadDeclarations,
  scrapedBridgeNames,
  serverContextDeclarations,
  blankScriptDirectives,
  declaredGlobalNames,
  firstLinePadding,
  isTemplateArtefact,
  interpolationScopeCode,
  projectScriptInterpolations,
} from './stx-virtual-ts'
import { inheritedContextBindings, inheritedContextContract } from './inherited-context'
import { nativeComponentContext } from './native-component-context'
import type { NativeComponentContext } from './native-component-context'
import { stxImportDiagnostics } from './stx-module-imports'
import { stxReactivityDiagnostics } from './reactivity-diagnostics'
import { stxTemplateSafetyDiagnostics } from './template-safety-diagnostics'
import { findStxPluginEntry } from './stx-plugin-config'
import type { TemplateHost } from './template-hosts'
import { collectTemplateHosts, hostChains, hostScopeModule, readTemplateFile, templateDirectories, templateHostCandidates } from './template-hosts'
import { stripCommentsAndLiterals } from './strip-literals'
import { isJavaScriptScript } from './utils'

export type { ScriptBlock, ScriptKind } from './stx-virtual-ts'
export {
  extractScriptBlocks,
  extractTemplateExpressions,
  type TemplateExpression,
} from './stx-virtual-ts'

/** Where a diagnostic came from: a script block, or the markup itself. */
export type DiagnosticOrigin = ScriptKind | 'template' | 'component'

export interface TypecheckDiagnostic {
  file: string
  line: number
  column: number
  code: number
  /** Stable identifier for a framework diagnostic. */
  diagnosticId?: string
  message: string
  category: 'error' | 'warning' | 'suggestion' | 'message'
  blockKind: DiagnosticOrigin
  /** The template expression at fault, when the origin is `template`. */
  expression?: string
}

export interface TypecheckOptions {
  partialsDir?: string
  layoutsDir?: string
  /** Component directory, using the same lookup rules as rendering. */
  componentsDir?: string
  /** Extra ambient declaration files to include (e.g. an app's own types). */
  extraLibs?: string[]
  /** Check `<script client>` and bare `<script>` blocks. Default true. */
  client?: boolean
  /** Check `<script server>` blocks. Default true. */
  server?: boolean
  /** Check `{{ }}` and directive expressions in the markup. Default true. */
  templates?: boolean
  /** Compiler options to merge over the defaults. */
  compilerOptions?: Record<string, unknown>
}

export interface TypecheckResult {
  diagnostics: TypecheckDiagnostic[]
  /**
   * Set when the checker itself failed rather than the code being clean.
   *
   * `tsc` exiting non-zero while producing nothing this parser recognises means
   * it aborted — a syntax error in an ambient file does that, and
   * `skipLibCheck` does not help because it suppresses SEMANTIC diagnostics
   * only. Reported as zero errors, that is indistinguishable from success, and
   * the flag people reach for when the checker cannot see their types is
   * `--lib` — which is exactly how you would introduce such a file. One app's
   * 220 errors became 0 that way and read as "wired up correctly, codebase is
   * clean" (stacksjs/stx#1906).
   */
  failure?: string
  /** Files that contained at least one checkable block. */
  checkedFiles: string[]
  /** Number of script blocks checked. */
  blockCount: number
  /** Number of template expressions checked. */
  expressionCount: number
}

/**
 * Build the virtual TypeScript source for one block.
 *
 * The body is prefixed with blank lines so its first line lands on the same line
 * number it occupies in the `.stx` file — which makes every diagnostic's line
 * number directly usable with no mapping table.
 *
 * The trailing `export {}` makes the buffer a MODULE, and that is load-bearing.
 * Without it a block with no imports is a global script, so every top-level
 * declaration collides with the DOM lib: `const name = …` and `const status = …`
 * in a `<script server>` block both reported "Cannot redeclare block-scoped
 * variable", and those are ordinary names for server-rendered page data. It is
 * appended rather than prepended so the line numbers above it are untouched.
 *
 * `originDir` is the directory the `.stx` file really lives in. The buffer is
 * written into the state directory, and tsc resolves a relative specifier
 * against the file containing it — so without this, `../target` was looked for
 * next to `.stx/typecheck/` (#1928).
 */
export function buildScriptVirtualFile(block: ScriptBlock, serverCode = '', originDir = '', interpolationScope = serverCode, component?: NativeComponentContext): VirtualFile {
  const leadingNewlines = block.startLine > 1 ? '\n'.repeat(block.startLine - 1) : ''

  // A block may take a server value through an interpolation. As TypeScript
  // that is a syntax error, and a parse failure suppresses every real
  // diagnostic in the same file — so the checker was blind wherever this is
  // used, which is 48 of the framework's own 95 components.
  // Interpolations first: the directive matcher requires the directive to be
  // alone on its line. Projection retains each interpolation newline and
  // records width changes for diagnostic and editor positions.
  // Padded so a body that starts on the tag's own line keeps its column.
  // Inferred against the interpolation scope, which is the server code plus
  // the component's props (stacksjs/stx#2180); the payload declarations below
  // still read the server code alone.
  const projection = projectScriptInterpolations(firstLinePadding(block) + block.code, interpolationScope)
  const componentProjection = block.kind === 'client' && component ? component.project(projection.code) : undefined
  const code = blankScriptDirectives(componentProjection?.code ?? projection.code)

  /*
   * A client block is checked in its own buffer, so a value reaching it through
   * the server-to-client bridge was simply "Cannot find name" — which made
   * `stx typecheck` report an error on every page that used the bridge at all.
   * A checker that invents errors gets muted, and a muted gate catches nothing.
   *
   * Appended rather than prepended: every declaration it emits hoists, so the
   * block's own lines keep their numbers and a diagnostic still points where
   * the author wrote the code (#1868 ask 2).
   */
  const payload = block.kind === 'client' || block.kind === 'plain'
    ? clientPayloadDeclarations(serverCode, block.code)
    : ''

  // Applied to the whole buffer rather than to `code` alone: a hoisted server
  // type can carry an `import('./x').Foo`, and the rewrite adds no lines, so
  // the padding above still puts every diagnostic on the author's line.
  const lines = (leadingNewlines + code).split('\n')
  const sourceLineCount = lines.length
  const lineMap = new Map<number, MappedLine>()
  for (const declaration of projection.declarations) {
    for (const [index, text] of declaration.text.split('\n').entries()) {
      lines.push(text)
      if (declaration.origin) lineMap.set(lines.length, { ...declaration.origin, line: block.startLine + declaration.origin.line - 1 + index, column: index === 0 ? declaration.origin.column : 1 })
    }
  }
  lines.push(...payload.split('\n'), ...(component?.declarations ?? '').split('\n'), ...(block.kind === 'server' ? inheritedContextBindings(block.code) : '').split('\n'))
  const inheritedContract = block.kind === 'server' ? inheritedContextContract(block.code) : undefined
  if (inheritedContract?.unsupported) {
    const before = block.code.slice(0, inheritedContract.offset), line = block.startLine + before.split('\n').length - 1
    const column = inheritedContract.offset - block.code.lastIndexOf('\n', inheritedContract.offset - 1) + (line === block.startLine ? (block.startColumn ?? 1) - 1 : 0)
    lines.push(`;({})[${JSON.stringify(inheritedContract.unsupported)}];`)
    lineMap.set(lines.length, { line, column, anchor: true })
  }
  lines.push('export {}', '')
  // Padding above puts a body line at its authored line number, so the rewrite's
  // own line keys are already authored ones for everything inside the block.
  const rewritten = rewriteRelativeSpecifiers(lines.join('\n'), originDir)
  return { text: rewritten.code, sourceLineCount, lineMap,
    scriptColumns: new Map([...projection.columns].map(([line, edits]) => [line + block.startLine - 1, edits])),
    importColumns: rewritten.columns,
    componentColumns: componentProjection ? new Map([...componentProjection.columns].map(([line, edits]) => [line + block.startLine - 1, edits])) : undefined,
  }
}


/** Compatibility string surface; checking also retains the source edit map. */
export function buildVirtualSource(block: ScriptBlock, serverCode = '', originDir = ''): string {
  return buildScriptVirtualFile(block, serverCode, originDir).text
}

/**
 * Names the composable loader refuses to publish as bare globals.
 *
 * At runtime it skips any name already on `window`, warns, and tells the author
 * to import it instead. The checker cannot evaluate `in window`, so it mirrors
 * the decision with the properties a composable is plausibly named after. The
 * cost of a miss is small and one-directional: an unlisted collision produces a
 * redeclaration error in the generated ambient file rather than silence.
 *
 * Declaring these anyway would be worse than not declaring them — it would
 * typecheck a bare call that the runtime has refused to bind.
 */
const WINDOW_OWNED_NAMES = new Set([
  'name', 'status', 'length', 'location', 'history', 'origin', 'closed', 'close',
  'open', 'focus', 'blur', 'print', 'scroll', 'scrollTo', 'scrollBy', 'stop',
  'top', 'parent', 'self', 'frames', 'event', 'external', 'menubar', 'toolbar',
])

/**
 * Ambient declarations for an app's own `composablesDir` exports.
 *
 * The runtime publishes every one of them as a bare global, so a page calls
 * `useSessionToken()` with no import. The checker only knew the framework's
 * globals from `stx.d.ts`, so an app's own composable was a hard error — TS2552,
 * "Cannot find name", usually with a suggestion pointing at an unrelated
 * built-in — on code that works in dev and in the static build (#1934).
 *
 * Each name is bound to its real module through `typeof import(...)`, not to
 * `any`. Declaring `any` would silence the error while checking nothing, which
 * is the same shape as the bug: the checker reporting a verdict on a surface it
 * cannot see. With the real type, a wrong argument or a misspelled property on
 * the result is caught too.
 *
 * `@composables` is declared as a module in the same pass, so the explicit
 * import form typechecks as well — that is the documented escape hatch for a
 * name the runtime will not bind, and it would be odd for the escape hatch to
 * be the thing that fails.
 */
function composableGlobalDeclarations(modules: ComposableModule[]): string {
  if (modules.length === 0)
    return ''

  const lines = ['// Generated — the composables the runtime publishes as bare globals.']
  const taken = new Set<string>(STX_RUNTIME_GLOBALS)
  const reExports: string[] = []

  for (const { file, names } of modules) {
    const specifier = JSON.stringify(file.replace(/\\/g, '/').replace(/\.ts$/, ''))
    reExports.push(`  export * from ${specifier}`)

    for (const name of names) {
      // A duplicate across two composable files is the author's problem at
      // runtime too (last one wins); declaring it twice would only add a
      // confusing redeclaration error on top.
      if (taken.has(name) || WINDOW_OWNED_NAMES.has(name))
        continue
      taken.add(name)
      lines.push(`declare const ${name}: typeof import(${specifier})[${JSON.stringify(name)}]`)
    }
  }

  lines.push('declare module \'@composables\' {', ...reExports, '}')
  return lines.join('\n')
}

/** Virtual path for a block, stable and traceable back to its origin. */
export function virtualPathFor(filePath: string, kind: DiagnosticOrigin, index: number): string {
  return `${filePath}.__stx_${kind}${index}.ts`
}

/** Map a virtual path back to the `.stx` file it came from. */
export function sourcePathFor(virtualPath: string): string {
  return virtualPath.replace(/\.__stx_(?:server|client|plain|template)\d+\.[jt]s$/, '')
}

/** Stands in for the companion's written name until the buffers are written. */
const COMPANION_SPECIFIER = '__stx_companion__'

/**
 * A block marked as JavaScript (`lang="js"`, `js`) as a `.js` buffer and a
 * `.ts` companion, or null when the block cannot be checked that way.
 *
 * Every other client block is compiled as TypeScript before it ships, so it is
 * checked as TypeScript. A JavaScript block is not: it reaches the browser as
 * written. Checking it as TypeScript ignored its JSDoc, so an untyped
 * parameter had no fix but an annotation, and the annotation would have
 * shipped and broken the page (#2228). As JavaScript, JSDoc types it and an
 * annotation is the error.
 *
 * The declarations appended after the body (interpolated values, the server
 * bridge) are TypeScript, so they move to the companion and the script imports
 * them at its end, where an import still hoists. Both buffers keep the body's
 * line numbers, the companion by blanking them, so one line map serves both.
 * `// @ts-check` goes on line 1, which is padding unless the body starts on
 * the file's first line; if code is there, the block stays TypeScript.
 */
export function javaScriptBuffers(virtual: VirtualFile): { script: string, companion: string } | null {
  const lines = virtual.text.split('\n')
  const body = lines.slice(0, virtual.sourceLineCount)
  if (body.length === 0 || body[0]!.trim() !== '')
    return null
  body[0] = '// @ts-check'
  const appended = lines.slice(virtual.sourceLineCount)
    .map(line => /^declare (?:var|let|const|function|class|enum) /.test(line) ? `export ${line}` : line)
  const names = [...new Set(appended.flatMap(line => line.match(/^export declare (?:var|let|const|function|class|enum) ([A-Za-z_$][\w$]*)/)?.[1] ?? []))]
  const script = [
    ...body,
    ...(names.length > 0 ? [`import { ${names.join(', ')} } from ${JSON.stringify(COMPANION_SPECIFIER)}`] : []),
    'export {}',
    '',
  ].join('\n')
  return { script, companion: [...body.map(() => ''), ...appended].join('\n') }
}

/**
 * Locate the package's own `stx.d.ts`, which types the runtime globals.
 *
 * Checked rather than assumed: this module runs from `src/` in the repo and
 * from `dist/` when installed, and both sit one level under the package root.
 * Returns `null` when it is genuinely absent so the caller can fall back rather
 * than hand tsc a path to nothing.
 */
export function findRuntimeTypeDeclarations(): string | null {
  return findPackageDeclarations('stx.d.ts')
}

/**
 * Locate the package's own `stx-module.d.ts`, which declares the virtual `stx`
 * module a `.stx` block imports from.
 *
 * It used to be generated here as `declare module 'stx' { export * from
 * '@stacksjs/stx' }`, which typed `from 'stx'` as the whole package. That is
 * not what the specifier binds: a client block gets only what is destructured
 * off `window.stx`, a server block only what the engine passes in, and every
 * other name fails at runtime (stacksjs/stx#2028). The declaration file says
 * exactly that, and the editor plugin loads the same one, so the two checkers
 * cannot disagree about it.
 */
export function findStxModuleDeclarations(): string | null {
  return findPackageDeclarations('stx-module.d.ts')
}

/**
 * The framework's composables barrel, without its extension, or null.
 *
 * `src/composables/index.ts` in the repo and `dist/composables/index.d.ts`
 * once installed; the CLI runs from `dist/bin`, one level further down.
 */
export function findFrameworkComposablesIndex(): string | null {
  for (const dir of [import.meta.dir, path.resolve(import.meta.dir, '..')]) {
    for (const file of ['index.ts', 'index.d.ts']) {
      const candidate = path.join(dir, 'composables', file)
      if (existsSync(candidate))
        return candidate.replace(/(?:\.d)?\.ts$/, '')
    }
  }
  return null
}

/**
 * Ambient declarations for the framework composables a client script calls
 * without an import and the runtime delivers on demand (framework-composables.ts).
 *
 * `useClipboard`, `useGeolocation`, `useShare` and the rest are not on the
 * client runtime, so `stx.d.ts` does not declare them; the page build scans
 * the script for a call to one of them and ships that module. The checker
 * knew nothing of that, and reported a working `useClipboard()` as "Cannot
 * find name", suggesting a local variable instead.
 *
 * The list is the one the runtime scans for, `SERVER_ONLY_COMPOSABLES`, which
 * a test recomputes from the composables' real exports, and each name is
 * typed from its own module, so the checker cannot drift from what ships.
 * A name the typed runtime already declares is left to it.
 */
export function frameworkComposableDeclarations(taken: ReadonlySet<string>): string {
  const index = findFrameworkComposablesIndex()
  if (!index)
    return ''
  const specifier = JSON.stringify(index.replace(/\\/g, '/'))
  const lines = SERVER_ONLY_COMPOSABLES
    .filter(name => !taken.has(name))
    .map(name => `declare const ${name}: typeof import(${specifier})[${JSON.stringify(name)}]`)
  return lines.length > 0
    ? ['// Generated — framework composables the client runtime delivers on demand.', ...lines].join('\n')
    : ''
}

function findPackageDeclarations(name: string): string | null {
  for (const candidate of [
    path.resolve(import.meta.dir, '..', name),
    path.resolve(import.meta.dir, '..', '..', name),
  ]) {
    if (existsSync(candidate))
      return candidate
  }
  return null
}

/**
 * One diagnostic line as `tsc --pretty false` prints it:
 *
 *   path/to/file.ts(12,5): error TS2322: Type 'string' is not assignable …
 */
const TSC_LINE_RE = /^(.*?)\((\d+),(\d+)\):\s+(error|warning)\s+TS(\d+):\s+(.*)$/

/**
 * Whether a diagnostic code is one TypeScript raises while PARSING.
 *
 * TypeScript numbers its messages by phase: 1xxx is the syntactic and grammar
 * range ("';' expected", "Declaration or statement expected"), and everything
 * the type checker itself produces starts at 2000. The distinction matters
 * because tsc skips semantic checking for the entire program when any file has
 * a syntax error, so these are the codes that decide which buffers have to sit
 * out the second pass.
 *
 * Bounded below as well as above. This checker raises diagnostics of its own
 * under code 0 — the implicit-bridge warning — and a bare `code < 2000` would
 * count one of those as a parse failure.
 */
function isSyntactic(code: number): boolean {
  return code >= 1000 && code < 2000 || JAVASCRIPT_GRAMMAR_CODES.has(code)
}

/**
 * TypeScript-only syntax in a JavaScript buffer ("Type annotations can only be
 * used in TypeScript files", and its siblings). tsc reports these with the
 * syntax errors, so they hold back semantic checking program-wide in the same
 * way: one annotation in a `lang="js"` block (#2228) silenced every other file.
 */
const JAVASCRIPT_GRAMMAR_CODES = new Set([8002, 8003, 8004, 8005, 8006, 8008, 8009, 8010, 8011, 8012, 8013, 8016, 8017, 8037])

// Character scan, not regex. A glob is indistinguishable from a comment to a
// regex: `"app/Models/**/*.ts"` contains a literal `/**/`, which a block-comment
// pattern happily eats, and the result parses as garbage or — worse — as valid
// JSON with a silently wrong value. Only a scanner that knows whether it is
// inside a string can tell the two apart.
function stripJsonc(text: string): string {
  let out = ''
  let inString = false
  let escaped = false

  for (let i = 0; i < text.length; i++) {
    const c = text[i]

    if (inString) {
      out += c
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }

    if (c === '"') {
      inString = true
      out += c
      continue
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      continue
    }
    out += c
  }

  // Trailing commas are legal in tsconfig and not in JSON. Safe as a regex
  // now: every string has already survived the scan above intact.
  return out.replace(/,(\s*[}\]])/g, '$1')
}

/** A tsconfig as an object, or undefined when it cannot be read or parsed. */
function readJsoncConfig(file: string): Record<string, any> | undefined {
  try {
    return JSON.parse(stripJsonc(readFileSync(file, 'utf8')))
  }
  catch {
    return undefined
  }
}

/**
 * Type-check `.stx` files.
 *
 * Runs the `tsc` BINARY over generated virtual files rather than driving the
 * compiler API. TypeScript 7 ships as a Go port whose npm package exposes only
 * `version` — no `createProgram`, no `ScriptTarget` — so an API-based checker
 * would work on TS 5 and break on the version this repo actually resolves.
 * Shelling out works across both.
 *
 * TypeScript is not a declared dependency: anyone running a type-check already
 * has it, and making the package depend on a compiler to serve a page would be
 * the wrong trade.
 */
/**
 * The app's own path aliases, so an aliased import resolves.
 *
 * The generated tsconfig lives in a temp directory and declared nothing about
 * module resolution beyond `bundler`, so every alias an app defines —
 * `~/resources/types`, `@/components/Foo`, `Models/User` — was `TS2307 Cannot
 * find module`. A 77-file app reported 29 of them, none of which was a real
 * missing module. A checker that cannot resolve an app's own imports reports
 * noise in exactly the files that do the most work.
 *
 * Three details this has to get right:
 *
 *  - **`baseUrl` must come out absolute.** `paths` entries are relative to it,
 *    and the config they end up in is not in the project. With no `baseUrl`
 *    declared, TypeScript resolves `paths` against the tsconfig's own
 *    directory, so that is the default here.
 *  - **tsconfig is JSONC.** Comments and trailing commas are legal and common
 *    (the app that surfaced this opens with a four-line comment), so
 *    `JSON.parse` on the raw text throws.
 *  - **`extends` chains.** The nearest config wins; a base only supplies what
 *    the child left unset.
 *
 * Failure is silent and non-fatal: an unreadable or absent tsconfig just means
 * no aliases, which is what the checker did before.
 */
function resolveTsconfigExtends(fromConfig: string, spec: string): string | undefined {
  const expanded = spec.trim()
  if (!expanded)
    return undefined
  if (expanded.startsWith('.') || path.isAbsolute(expanded)) {
    const resolved = path.resolve(path.dirname(fromConfig), expanded.endsWith('.json') ? expanded : `${expanded}.json`)
    return existsSync(resolved) ? resolved : undefined
  }
  try {
    return createRequire(fromConfig).resolve(expanded)
  }
  catch {
    try {
      return createRequire(fromConfig).resolve(`${expanded}.json`)
    }
    catch {
      return undefined
    }
  }
}

function readProjectPathAliases(startDir: string): { paths?: Record<string, string[]> } {
  let dir = path.resolve(startDir)
  let configPath: string | undefined
  for (;;) {
    const candidate = path.join(dir, 'tsconfig.json')
    if (existsSync(candidate)) {
      configPath = candidate
      break
    }
    const parent = path.dirname(dir)
    if (parent === dir)
      break
    dir = parent
  }
  if (!configPath)
    return {}

  // TypeScript 5.5+ `${configDir}` always expands to the directory of the
  // initiating (root) tsconfig.json, even when declared in an extended base.
  const rootConfigDir = path.dirname(configPath)
  const expandConfigDir = (value: string): string => value.replace(/\$\{configDir\}/g, rootConfigDir)

  const seen = new Set<string>()
  const queue: string[] = [configPath]
  let paths: Record<string, string[]> | undefined
  let baseUrl: string | undefined
  let owner = configPath

  while (queue.length > 0) {
    const current = queue.shift()!
    if (seen.has(current))
      continue
    seen.add(current)

    let parsed: any
    try {
      parsed = JSON.parse(stripJsonc(readFileSync(current, 'utf8')))
    }
    catch {
      continue
    }

    const co = parsed?.compilerOptions ?? {}
    if (!paths && co.paths && typeof co.paths === 'object') {
      paths = co.paths
      owner = current
    }
    if (!baseUrl && typeof co.baseUrl === 'string') {
      baseUrl = path.resolve(path.dirname(current), expandConfigDir(co.baseUrl))
    }

    if (paths && baseUrl)
      break

    const extList = typeof parsed?.extends === 'string'
      ? [parsed.extends]
      : Array.isArray(parsed?.extends)
        ? [...parsed.extends].reverse()
        : []
    for (const ext of extList) {
      if (typeof ext !== 'string')
        continue
      const next = resolveTsconfigExtends(current, ext)
      if (next && !seen.has(next))
        queue.push(next)
    }
  }

  if (!paths)
    return {}

  // Absolute targets, and NO `baseUrl`.
  //
  // `paths` values resolve against `baseUrl`, and failing that against the
  // tsconfig's own directory — which for the generated config is a temp dir,
  // so relative targets would point at nothing. Emitting the app's `baseUrl`
  // instead looks like the obvious fix and is worse: it makes EVERY bare
  // specifier resolve against the app root first, which shadows real package
  // resolution. Rewriting just the alias targets to absolute leaves everything
  // else exactly as it was.
  const base = baseUrl ?? path.dirname(owner)
  const absolute: Record<string, string[]> = {}
  for (const [pattern, targets] of Object.entries(paths)) {
    if (!Array.isArray(targets))
      continue
    absolute[pattern] = targets.map((t) => {
      if (typeof t !== 'string')
        return t
      const expanded = expandConfigDir(t)
      return path.isAbsolute(expanded) ? expanded : path.resolve(base, expanded)
    })
  }

  return { paths: absolute }
}

export async function typecheckStxFiles(
  files: string[],
  options: TypecheckOptions = {},
): Promise<TypecheckResult> {
  const checkClient = options.client !== false
  const checkServer = options.server !== false
  const checkTemplates = options.templates !== false
  const templateConfig = checkTemplates ? await loadStxConfig() : undefined
  const componentsDir = options.componentsDir ?? templateConfig?.componentsDir
  const partialsDir = options.partialsDir ?? templateConfig?.partialsDir
  const layoutsDir = options.layoutsDir ?? templateConfig?.layoutsDir
  const pluginComponentDirs = (templateConfig as { _pluginComponentDirs?: string[] } | undefined)?._pluginComponentDirs
  const sources = new Map(await Promise.all(files.map(async file => [file, await Bun.file(file).text()] as const)))
  const inheritedContractsKnown = [...sources.values()].some(source => inheritedContextContract(extractScriptBlocks(source).filter(block => block.kind === 'server').map(block => block.code).join('\n')))

  interface VirtualEntry {
    source: string
    origin: string
    kind: DiagnosticOrigin
    /** A JavaScript block's companion, which its source imports (see javaScriptBuffers). */
    companion?: string
    /** Present for the whole-file template buffer, which needs a line map. */
    virtual?: VirtualFile
    /** For a template checked inside its hosts: the nearest host of this context. */
    host?: string
    /** The host-scope module this buffer imports, by its virtual name. */
    hostModule?: string
  }

  const virtualFiles = new Map<string, VirtualEntry>()
  /** Per file: the bridge names still crossing implicitly, and where to say so. */
  const scrapedByFile = new Map<string, { names: string[], line: number, kind: ScriptKind }>()
  /** Framework diagnostics from the original source. */
  const authoringDiagnostics: TypecheckDiagnostic[] = []
  const checkedFiles: string[] = []
  let blockCount = 0
  let expressionCount = 0

  // Resolved before the buffers are built: when the real declarations are
  // available, the buffers must NOT also emit `any` versions of the same names.
  const runtimeTypes = findRuntimeTypeDeclarations()

  /*
   * The templates that render each partial and layout (template-hosts.ts).
   *
   * Hosts are looked for beyond the files being checked, in the directories
   * the partials and layouts live beside, so `stx typecheck partials/x.stx`
   * checks x where it is used rather than as a page of its own.
   */
  const templateText = new Map<string, string | undefined>()
  const readTemplate = (file: string): string | undefined => {
    const resolved = path.resolve(file)
    if (!templateText.has(resolved))
      templateText.set(resolved, sources.get(file) ?? readTemplateFile(resolved))
    return templateText.get(resolved)
  }
  const directoriesFor = (file: string) => templateDirectories(file, partialsDir, layoutsDir)
  const hostsByTarget = checkTemplates ? collectTemplateHosts(await templateHostCandidates(files, directoriesFor), readTemplate, directoriesFor) : new Map<string, TemplateHost[]>()
  /** Host-scope modules, by chain, with the virtual name each is written under. */
  const hostModules = new Map<string, { virtualPath: string, text: string, names: string[] }>()
  const hostModuleFor = (chain: readonly TemplateHost[]) => {
    const key = chain.map(edge => `${edge.host}\0${edge.kind}\0${edge.args ?? ''}`).join('\n')
    let module = hostModules.get(key)
    if (!module) {
      module = { virtualPath: `__stx_host_${hostModules.size}.ts`, ...hostScopeModule(chain, readTemplate) }
      hostModules.set(key, module)
    }
    return module
  }
  /** How many host contexts each hosted file is checked in. */
  const contextCounts = new Map<string, number>()

  for (const file of files) {
    const source = sources.get(file)!
    const allBlocks = extractScriptBlocks(source)
    const blocks = allBlocks.filter((b) => {
      if (b.kind === 'server')
        return checkServer
      // A bare `<script>` is a client block — the `client` attribute is an
      // explicit alias, not a different thing — so it is checked under the same
      // switch. It used to be dropped here as "not part of the authored TS
      // surface", which is the one script form nobody writes an attribute for
      // and therefore the most common one in the wild: the framework's own
      // defaults shipped 18 blocks that could not parse and typecheck reported
      // the 2 that happened to say `client` (stacksjs/stx#1920).
      return checkClient
    })

    /*
     * The server blocks' source, for the client blocks' payload projection.
     * Taken from ALL server blocks rather than the first: a layout and the page
     * it wraps may each declare their own crossings, and `defineClientPayload`
     * merges rather than replaces.
     */
    const serverCode = allBlocks
      .filter(block => block.kind === 'server')
      .map(block => block.code)
      .join('\n')
    const interpolationScope = interpolationScopeCode(allBlocks)
    const component = nativeComponentContext(source)

    authoringDiagnostics.push(...stxReactivityDiagnostics(file, source, blocks))
    if (checkTemplates && !component)
      authoringDiagnostics.push(...stxTemplateSafetyDiagnostics(file, source, allBlocks))
    for (const d of stxImportDiagnostics(source, blocks)) {
      authoringDiagnostics.push({
        file,
        line: d.line,
        column: d.column,
        code: 0,
        message: d.message,
        category: 'error',
        blockKind: d.kind,
      })
    }

    // Recorded here, where both halves of the file are in hand, and reported
    // after tsc has run so the warning sits alongside the real diagnostics.
    if (checkClient && serverCode) {
      const clientBlocks = blocks.filter(block => block.kind !== 'server')
      const names = [...new Set(clientBlocks.flatMap(block => scrapedBridgeNames(serverCode, block.code)))]
      if (names.length > 0)
        scrapedByFile.set(file, { names, line: clientBlocks[0].startLine, kind: clientBlocks[0].kind })
    }

    // The template buffer inlines the script bodies, so an expression sees the
    // real types the blocks declare — which is what catches `{{ row.total_vists }}`
    // against a typed row rather than merely an undeclared name.
    // Where the file really is, so its relative imports resolve against it
    // rather than against the temp directory its buffers are written to (#1928).
    const originDir = path.dirname(path.resolve(file))

    const buildTemplate = (hostScope?: { declarations: string, type: string, names: readonly string[] }) =>
      buildVirtualTypeScript(source, { runtimeGlobals: !runtimeTypes, originDir, filePath: path.resolve(file), componentsDir, partialsDir, layoutsDir, pluginComponentDirs, inheritedContractsKnown, hostScope })
    // A partial or layout is checked once per chain of templates that render
    // it, against the names they put in scope, never as a page of its own.
    const chains = checkTemplates ? hostChains(path.resolve(file), hostsByTarget) : []
    let scopeAlias = '__StxHostScope'
    while (source.includes(scopeAlias)) scopeAlias += '_'
    const hostedBuffers = chains.map((chain) => {
      const module = hostModuleFor(chain)
      return {
        host: chain[0]!.host,
        hostModule: module.virtualPath,
        virtual: buildTemplate({
          declarations: `import type { Scope as ${scopeAlias} } from ${JSON.stringify(`./${module.virtualPath.replace(/\.ts$/, '')}`)}`,
          type: scopeAlias,
          names: module.names,
        }),
      }
    })
    if (hostedBuffers.length > 0)
      contextCounts.set(file, hostedBuffers.length)
    const templateBuffer = !checkTemplates ? null : hostedBuffers[0]?.virtual ?? buildTemplate()
    const expressions = templateBuffer
      ? [...templateBuffer.lineMap.values()].filter(m => m.expression).length
      : 0

    if (blocks.length === 0 && expressions === 0 && !component?.checks.length)
      continue

    checkedFiles.push(file)
    blockCount += blocks.length
    expressionCount += expressions

    if (component && checkClient && (blocks.some(block => block.kind !== 'server') || (!checkTemplates && component.checks.length))) {
      const virtual = buildVirtualTypeScript(source, { runtimeGlobals: false, globals: false, originDir, templateExpressions: false, scriptKinds: ['client', 'plain'], nativeChecks: !checkTemplates })
      virtualFiles.set(virtualPathFor(file, 'client', 0), { virtual, source: virtual.text, origin: file, kind: 'client' })
    }
    blocks.forEach((block, i) => {
      if (component && block.kind !== 'server') return
      const virtual = buildScriptVirtualFile(block, serverCode, originDir, interpolationScope)
      const javaScript = block.kind !== 'server' && isJavaScriptScript(block.attrs) ? javaScriptBuffers(virtual) : null
      if (javaScript) {
        const companion = virtualPathFor(file, block.kind, i)
        virtualFiles.set(companion, { virtual, source: javaScript.companion, origin: file, kind: block.kind })
        virtualFiles.set(companion.replace(/\.ts$/, '.js'), { virtual, source: javaScript.script, origin: file, kind: block.kind, companion })
        return
      }
      virtualFiles.set(virtualPathFor(file, block.kind, i), { virtual, source: virtual.text, origin: file, kind: block.kind })
    })

    if (templateBuffer && (expressions > 0 || component?.checks.length)) {
      const contexts = hostedBuffers.length > 0 ? hostedBuffers : [{ virtual: templateBuffer, host: undefined, hostModule: undefined }]
      contexts.forEach(({ virtual, host, hostModule }, index) => {
        virtualFiles.set(virtualPathFor(file, 'template', index), {
          source: virtual.text,
          origin: file,
          kind: 'template',
          virtual,
          ...(host ? { host, hostModule } : {}),
        })
      })
    }
  }

  if (virtualFiles.size === 0)
    return { diagnostics: authoringDiagnostics, checkedFiles, blockCount: 0, expressionCount: 0 }

  /*
   * Resolved against the caller's cwd, not left relative (#1906).
   *
   * The generated tsconfig lives in a temp directory, and tsc resolves a
   * relative entry in `files` against the tsconfig — so `--lib types/session.d.ts`,
   * the most natural way to write it, looked for
   * `.stx/typecheck/types/session.d.ts` and found nothing. tsc then aborted
   * with TS6053 and reported no diagnostics at all, which read as a clean run:
   * one app's 220 errors became 0 and looked like a correctly wired gate.
   *
   * An absolute path the caller passed is left exactly as it is.
   */
  const ambient: string[] = (options.extraLibs ?? []).map(lib => path.resolve(lib))

  // The app's own `libs`, from the stx entry in its tsconfig — the list the
  // editor plugin reads too, so a global the app declares there is known to
  // both rather than to whichever was handed a `--lib` (stacksjs/stx#2028).
  const pluginEntry = findStxPluginEntry(files.length > 0 ? path.dirname(path.resolve(files[0])) : process.cwd(), readJsoncConfig, existsSync)
  for (const lib of pluginEntry?.libs ?? []) {
    if (!ambient.includes(lib) && existsSync(lib))
      ambient.push(lib)
  }

  // The runtime globals come from the package's own `stx.d.ts`, which types
  // them properly — `state<T>(initial: T): StxSignal<T>` rather than `any`.
  //
  // That file was avoided at first on the belief that including it drags in the
  // built declarations, and `dist/composables.d.ts` has been syntactically
  // invalid before now (`navigate: (path: string)) => unknown;`); tsc aborts on
  // a SYNTAX error in a lib file, since skipLibCheck only suppresses semantic
  // ones, and the checker then reported nothing at all about the user's code.
  // That belief was wrong: `stx.d.ts` has no imports and no triple-slash
  // references — it is a self-contained ambient declaration file, so nothing
  // about `dist/` is reachable from it. It is also shipped (`files` in
  // package.json), so this resolves for an installed package too.
  //
  // With `any` globals, every client-side template expression was unchecked:
  // `const n = state(0)` gave `n: any`, so `{{ n.nosuch }}` passed. See #1889.
  if (runtimeTypes)
    ambient.push(runtimeTypes)
  // References `stx.d.ts` for its types, so it is only usable alongside it.
  const stxModule = runtimeTypes ? findStxModuleDeclarations() : null
  if (stxModule)
    ambient.push(stxModule)

  const globalsDts = `${stateDir()}/typecheck/__stx_globals.d.ts`
  const appComposables = await listComposableModules()
  const globalDecls = [
    '// Generated — the context serve.ts injects into <script server> blocks.',
    // Names stx.d.ts types are left to it: `declare var x: any` beside its
    // `declare function x()` is a conflict that types the name as neither.
    serverContextDeclarations(runtimeTypes ? declaredGlobalNames(readFileSync(runtimeTypes, 'utf8')) : undefined),
    ...(runtimeTypes
      ? []
      // Fallback only: if stx.d.ts cannot be found (an unusual install layout),
      // untyped globals still beat unresolved ones, because the alternative is
      // a wall of "Cannot find name" on working code.
      : ['declare const window: any', ...STX_RUNTIME_GLOBALS.map(name => `declare const ${name}: any`)]),
    /*
     * The names stx injects into a client script from `@stacksjs/browser` -
     * `debounce`, `throttle`, `sleep`, `useObjectUrl`, `useDocumentVisibility`
     * and the rest. They are declared for TEMPLATE expressions by
     * `buildVirtualTypeScript`, and script blocks assemble their globals here
     * instead - so a block calling one was told it was a typo, with the nearest
     * runtime global offered as a correction: "Cannot find name 'useObjectUrl'.
     * Did you mean 'useTimeout'?"
     *
     * `any` on purpose. Their real types live in a package these buffers do not
     * import, and a wrong type would be worse than a loose one.
     */
    ['// Generated — the names stx auto-imports from @stacksjs/browser.',
      ...BROWSER_CORE_IMPORTS.map(name => `declare const ${name}: any`)].join('\n'),
    // An app composable of the same name is the app's to declare (below).
    frameworkComposableDeclarations(new Set([
      ...(runtimeTypes ? declaredGlobalNames(readFileSync(runtimeTypes, 'utf8')) : []),
      ...STX_RUNTIME_GLOBALS,
      ...BROWSER_CORE_IMPORTS,
      ...appComposables.flatMap(module => module.names),
    ])),
    composableGlobalDeclarations(appComposables),
    /*
     * A stylesheet import in a client script (`import 'ts-maps/styles.css'`) is
     * taken out before the script ships and put on the page as a `<style>`
     * (`extractAndStripCssImports`), so it binds nothing. Without a module for
     * it, TypeScript reports every such import (TS2882, since side-effect
     * imports are checked).
     */
    '// Generated — stylesheets a script imports; stx puts them on the page.\ndeclare module \'*.css\' {}',
  ].filter(Boolean).join('\n')

  const workDir = `${stateDir()}/typecheck`
  await Bun.$`rm -rf ${workDir}`.quiet().nothrow()
  await Bun.$`mkdir -p ${workDir}`.quiet().nothrow()

  await Bun.write(globalsDts, globalDecls)

  // Written flat, keyed by BASENAME so a diagnostic resolves exactly.
  //
  // Two things were wrong with deriving the name from the path alone. Sanitising
  // is not injective — `a/b.stx` and `a_b.stx` both become `a_b.stx…` — so one
  // file silently overwrote the other and its blocks were never checked. And
  // resolving by `endsWith` misattributed: `sub/views/a.stx` ends with
  // `views/a.stx`, so its errors were reported against a different file. A
  // counter makes the name unique, and an exact lookup makes the way back exact.
  const writtenToOrigin = new Map<string, VirtualEntry>()
  const writtenAs = new Map<string, string>()
  let counter = 0
  for (const [virtualPath, meta] of virtualFiles) {
    const safe = `${counter++}_${virtualPath.replace(/[^\w.-]+/g, '_')}`
    writtenAs.set(virtualPath, safe)
    // The companion is registered first, so its written name is known here.
    const companion = meta.companion ? writtenAs.get(meta.companion) : undefined
    await Bun.write(`${workDir}/${safe}`, companion
      ? meta.source.replace(JSON.stringify(COMPANION_SPECIFIER), JSON.stringify(`./${companion.replace(/\.ts$/, '')}`))
      : meta.source)
    writtenToOrigin.set(safe, meta)
  }
  // The host scopes, under the names the hosted buffers import them by. Not in
  // `files`: tsc follows the import, so a module nothing imports stays out.
  for (const module of hostModules.values())
    await Bun.write(`${workDir}/${module.virtualPath}`, module.text)
  const hostModuleNames = new Set([...hostModules.values()].map(module => module.virtualPath))

  const compilerOptions = {
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      allowJs: true,
      esModuleInterop: true,
      resolveJsonModule: true,
      lib: ["ESNext", "DOM", "DOM.Iterable"],
      types: [],
      // The app's own aliases, ahead of the explicit override so a caller can
      // still replace them.
      //
      // Anchored on a FILE BEING CHECKED, not on `process.cwd()`. The checker
      // is routinely run from somewhere other than the project it is pointed
      // at — and resolving from the cwd picks up whatever tsconfig happens to
      // sit there and forces it on files that have nothing to do with it,
      // which broke this package's own fixtures the moment it was tried.
      ...readProjectPathAliases(files.length > 0 ? path.dirname(path.resolve(files[0])) : process.cwd()),
      ...(options.compilerOptions ?? {}),
  }

  /** Run tsc over a chosen subset of the generated buffers. */
  const runTsc = async (names: string[], pass: number): Promise<{ output: string, exitCode: number }> => {
    const tsconfigPath = `${workDir}/tsconfig${pass === 1 ? '' : `.${pass}`}.json`
    await Bun.write(tsconfigPath, JSON.stringify({
      compilerOptions,
      files: names.map(name => `${workDir}/${name}`).concat(globalsDts, ...ambient),
    }, null, 2))

    const proc = Bun.spawnSync(["bun", "x", "tsc", "-p", tsconfigPath, "--pretty", "false"], {
      stdout: "pipe",
      stderr: "pipe",
    })
    return {
      output: new TextDecoder().decode(proc.stdout) + new TextDecoder().decode(proc.stderr),
      exitCode: proc.exitCode ?? 0,
    }
  }

  const first = await runTsc([...writtenToOrigin.keys()], 1)
  const output = first.output

  const diagnostics: TypecheckDiagnostic[] = []
  const exitCode = first.exitCode
  // Diagnostic lines tsc PRINTED, before any are filtered for belonging to a
  // file we generated, and whether any landed in a file WE added to the
  // program. Both distinctions matter below.
  let printedDiagnostics = 0
  const ambientBasenames = new Set(ambient.map(lib => lib.split('/').pop()!))
  let ambientDiagnostics = 0
  /** Buffers that failed to PARSE — the ones that mute the rest of the run. */
  const unparseable = new Set<string>()
  /** Host-scope modules that failed to parse. */
  const unparseableHosts = new Set<string>()
  /** Which context of a hosted template a diagnostic came from. */
  const diagnosticHost = new Map<TypecheckDiagnostic, string>()
  /** The buffer a hosted diagnostic came from, by its written name. */
  const diagnosticBuffer = new Map<TypecheckDiagnostic, string>()

  const parseTscOutput = (text: string): void => {
  // Preserve TypeScript's indented explanation (e.g. the missing prop name).
  for (const rawLine of text.replace(/\n[\t ]+([^\n]*)/g, ' $1').split("\n")) {
    const m = rawLine.match(TSC_LINE_RE)
    if (!m)
      continue
    printedDiagnostics++
    if (ambientBasenames.has(m[1].split('/').pop()!))
      ambientDiagnostics++
    const [, filePart, lineStr, colStr, category, code, message] = m
    const written = filePart.split('/').pop()!
    // A host scope that does not parse mutes the program like any other
    // buffer, so it sits out the second pass with every buffer importing it.
    if (hostModuleNames.has(written) && isSyntactic(Number(code)))
      unparseableHosts.add(written)
    const entry = writtenToOrigin.get(written)
    if (!entry)
      continue
    if (isSyntactic(Number(code)))
      unparseable.add(written)

    let line = Number(lineStr)
    let column = Number(colStr)
    let expression: string | undefined
    let blockKind = entry.kind

    if (entry.virtual) {
      // An unfinished authored construct can make the parser complain at the
      // following synthetic declaration (or EOF). Keep that syntax diagnostic
      // at the block's end; dropping it would mute semantic checking too.
      const at = resolvePosition(entry.virtual, line, column)
        ?? (entry.kind !== 'template' && isSyntactic(Number(code))
          ? resolvePosition(entry.virtual, entry.virtual.sourceLineCount, 1)
          : null)
      // Only template-expression errors are new in the template buffer; its
      // script errors are already covered by the mapped per-block buffers.
      if (!at || (entry.kind === 'template' && !at.expression && !at.diagnosticOrigin))
        continue

      // The guard wrapper and TS2774 — see isTemplateArtefact.
      if (isTemplateArtefact(at, Number(code)))
        continue

      line = at.line
      column = at.column
      expression = at.expression?.code.trim()
      blockKind = at.diagnosticOrigin ?? blockKind
    }

    const diagnostic: TypecheckDiagnostic = {
      file: entry.origin,
      // Already the .stx line number: the virtual source was padded so the
      // block starts on the line it occupies in the original file.
      line,
      column,
      code: Number(code),
      message,
      category: category === "error" ? "error" : "warning",
      blockKind,
      expression,
    }
    diagnostics.push(diagnostic)
    if (entry.host) {
      diagnosticHost.set(diagnostic, entry.host)
      diagnosticBuffer.set(diagnostic, written)
    }
  }
  }

  parseTscOutput(output)
  // Snapshotted before any second pass: the checks below ask whether THIS run
  // aborted, and a retry's output would answer a different question.
  const firstPassPrinted = printedDiagnostics
  const firstPassAmbient = ambientDiagnostics

  /*
   * A second pass, without the buffers that could not be parsed.
   *
   * tsc collects SEMANTIC diagnostics only when the program has no SYNTACTIC
   * ones — not per file, program-wide (`emitFilesAndReportErrors`). So a single
   * unparseable block anywhere in the run silently disables type checking for
   * every other file in it: a corpus reporting 500 real type errors reported 52
   * syntax errors and nothing else once one broken block joined the program.
   *
   * That is the same shape as #1906 — a number that reads as a total while most
   * of the work never happened — and checking bare `<script>` blocks (#1920)
   * walked straight into it, because an unparseable bare block is exactly what
   * that issue is about. Fixing the blind spot would have created a new one.
   *
   * So the broken buffers are dropped and the rest are checked again. The user
   * gets both halves at once instead of discovering the second half only after
   * fixing the first. Costs a second tsc run, and only on a run that is already
   * failing.
   */
  const brokenHostBuffers = [...writtenToOrigin].filter(([, entry]) => entry.hostModule && unparseableHosts.has(entry.hostModule)).map(([name]) => name)
  if ((unparseable.size > 0 || brokenHostBuffers.length > 0) && unparseable.size + brokenHostBuffers.length < writtenToOrigin.size) {
    const survivors = [...writtenToOrigin.keys()].filter(name => !unparseable.has(name) && !brokenHostBuffers.includes(name))
    parseTscOutput((await runTsc(survivors, 2)).output)
  }
  // Said rather than skipped silently: these contexts were not checked, and
  // what the first pass made of them is not a verdict.
  for (let index = diagnostics.length - 1; index >= 0; index--) {
    const buffer = diagnosticBuffer.get(diagnostics[index]!)
    if (buffer && brokenHostBuffers.includes(buffer)) {
      diagnosticHost.delete(diagnostics[index]!)
      diagnostics.splice(index, 1)
    }
  }
  for (const name of brokenHostBuffers) {
    const entry = writtenToOrigin.get(name)!
    contextCounts.set(entry.origin, (contextCounts.get(entry.origin) ?? 1) - 1)
    diagnostics.push({
      file: entry.origin,
      line: 1,
      column: 1,
      code: 0,
      message: `Not checked inside ${displayPath(entry.host!)}: that template's scripts could not be read as one scope.`,
      category: 'warning',
      blockKind: 'template',
    })
  }

  /*
   * Names still crossing on the implicit bridge (#1868 ask 4).
   *
   * A warning, not an error. These pages work — the value does arrive — but it
   * arrives because its name happened to appear in the client source, and it
   * arrives untyped. Now that `defineClientPayload` gives them somewhere to go,
   * saying so is a nudge rather than the noise it would have been before.
   *
   * Reported once per file at the client block that reaches for them, rather
   * than once per name, so a page with a dozen crossings gets one line.
   */
  if (checkClient) {
    for (const [file, scraped] of scrapedByFile) {
      if (scraped.names.length === 0)
        continue

      diagnostics.push({
        file,
        line: scraped.line,
        column: 1,
        code: 0,
        message: `${scraped.names.length === 1 ? '1 value reaches' : `${scraped.names.length} values reach`} `
          + `this block on the implicit bridge and ${scraped.names.length === 1 ? 'is' : 'are'} untyped: ${scraped.names.join(', ')}. `
          + `Declare them with defineClientPayload({ ${scraped.names.join(', ')} }) in the server block to have them checked.`,
        category: 'warning',
        blockKind: scraped.kind,
      })
    }
  }

  diagnostics.push(...authoringDiagnostics)

  // A template name that is declared, just not where the template can see it
  // (#2211): say where, instead of only that it does not exist.
  for (const d of diagnostics) {
    if (d.code !== 2304 || d.blockKind !== 'template')
      continue
    const name = /^Cannot find name '([A-Za-z_$][\w$]*)'/.exec(d.message)?.[1]
    const source = name ? sources.get(d.file) : undefined
    const line = source ? nestedClientDeclarationLine(source, name!) : null
    if (line !== null)
      d.message += ` '${name}' is declared inside a function or block of the client script (line ${line}), and a template sees only that script's top-level declarations: move it to the top level.`
  }

  /*
   * A hosted template is checked once per context, so one fault in it is
   * reported once per host. Kept once; when only some contexts have it, the
   * message names them, since the fix may belong to the host.
   */
  const hostedKey = (d: TypecheckDiagnostic): string => `${d.file}:${d.line}:${d.column}:${d.code}:${d.message}`
  const hostedGroups = new Map<string, Set<string>>()
  for (const [diagnostic, host] of diagnosticHost) {
    const hosts = hostedGroups.get(hostedKey(diagnostic)) ?? new Set<string>()
    hosts.add(host)
    hostedGroups.set(hostedKey(diagnostic), hosts)
  }
  for (const [diagnostic] of diagnosticHost) {
    const hosts = hostedGroups.get(hostedKey(diagnostic))!
    if (hosts.size >= (contextCounts.get(diagnostic.file) ?? 0))
      continue
    const names = [...hosts].map(displayPath).sort()
    // Every copy gets the same suffix, so the deduplication below keeps one.
    diagnostic.message += ` (rendered inside ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''})`
  }

  // Deduplicate: an expression that appears twice in a file produces the same
  // diagnostic at the same place once per occurrence only if they really are
  // distinct positions, so the key includes them.
  const seen = new Set<string>()
  const unique = diagnostics.filter((d) => {
    const key = `${d.file}:${d.line}:${d.column}:${d.code}:${d.message}`
    if (seen.has(key))
      return false
    seen.add(key)
    return true
  })

  unique.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
  /*
   * tsc failed but said nothing this parser recognises: it aborted rather than
   * finding the code clean. Reporting zero errors here is the one outcome that
   * cannot be told apart from success (#1906).
   *
   * Two shapes, because one condition could not tell them apart:
   *
   * - tsc printed NOTHING positioned and exited non-zero. A missing `--lib`
   *   file does this (TS6053 carries no position), and it is the case that
   *   started the report.
   * - tsc printed diagnostics IN A FILE WE ADDED, and nothing of the user's
   *   survived. That is a broken lib taking the run down with it.
   *
   * Deliberately not "no diagnostics survived filtering": tsc can legitimately
   * report errors in files this checker does not own, all of which are
   * discarded, and calling that "did not run" would make the checker cry wolf
   * on a genuinely clean page.
   */
  const brokenLib = firstPassAmbient > 0 && !unique.some(d => !d.diagnosticId)
  const abortedSilently = exitCode !== 0 && firstPassPrinted === 0
  const failure = brokenLib || abortedSilently
    ? `${brokenLib
      ? 'a file passed with --lib has errors of its own, so nothing in your code was checked'
      : `tsc exited ${exitCode} without reporting any diagnostic, so nothing was checked`}. `
      + `A syntax error in an ambient declaration file does this — skipLibCheck suppresses `
      + `SEMANTIC diagnostics only. tsc said:\n${output.trim().split('\n').slice(0, 12).join('\n') || '(no output)'}`
    : undefined

  return { diagnostics: unique, checkedFiles, blockCount, expressionCount, failure }
}

/** A file as a message names it: relative to the working directory when inside it. */
function displayPath(file: string): string {
  const relative = path.relative(process.cwd(), file)
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : file
}

/** Render diagnostics the way a CLI should: file:line:col, then the message. */
export function formatTypecheckDiagnostics(diagnostics: TypecheckDiagnostic[]): string {
  return diagnostics
    .map((d) => {
      // `plain` is this checker's internal name for a block whose tag carries no
      // attribute. Printing it back as `<script plain>` would name a tag the
      // author cannot write and did not write; the tag they wrote is `<script>`.
      const where = d.blockKind === 'template'
        ? `[template: ${d.expression ?? ''}]`
        : `[${d.blockKind === 'plain' ? '<script>' : `<script ${d.blockKind}>`}]`
      return `${d.file}:${d.line}:${d.column}  ${d.category} ${d.diagnosticId ?? `TS${d.code}`}  ${d.message}  ${where}`
    })
    .join('\n')
}

/**
 * The line of the first declaration of `name` inside a function or block of
 * the file's client script, or `null` when there is none (#2211).
 *
 * The template binds to the setup function's top-level names only, so a signal
 * declared inside an IIFE or a helper resolved to nothing and the checker could
 * only say it did not exist. Bracket depth over the code with its comments and
 * strings blanked is enough to tell "nested" from "top level"; a declaration
 * this misses (a destructured one) only leaves the message as it was.
 */
export function nestedClientDeclarationLine(source: string, name: string): number | null {
  const declaration = new RegExp(`\\b(?:const|let|var|function\\*?|class)\\s+${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')
  for (const block of extractScriptBlocks(source)) {
    if (block.kind === 'server')
      continue
    const code = stripCommentsAndLiterals(block.code)
    let match: RegExpExecArray | null
    declaration.lastIndex = 0
    // eslint-disable-next-line no-cond-assign
    while ((match = declaration.exec(code)) !== null) {
      let depth = 0
      for (let i = 0; i < match.index; i++) {
        const char = code[i]
        if (char === '{' || char === '(' || char === '[')
          depth++
        else if (char === '}' || char === ')' || char === ']')
          depth--
      }
      if (depth > 0)
        return block.startLine + (code.slice(0, match.index).match(/\n/g)?.length ?? 0)
    }
  }
  return null
}
