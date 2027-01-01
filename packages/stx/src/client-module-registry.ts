import { minifyClassicScript } from './env'
import { isMemberDot } from './member-dot'
import { rememberAsyncBody, requiresAsyncBody } from './module-syntax'
/**
 * Page-level module registry (stacksjs/stx#1957).
 *
 * A component's `<script client>` bundle no longer inlines the modules it
 * imports. Its direct imports become reads of `globalThis.__stxModules[id]`
 * (see `rewriteRegistryImports` in client-script-bundler.ts), and this module
 * builds the ONE bundle per page that fills that registry. Every imported
 * module is therefore bundled once and evaluated once, so module state -- a
 * cache, a session, a list of registered hooks -- is page-wide, the way
 * `@stores` and `@composables` already are.
 *
 * Which modules a page needs is read from the page's own output, not tracked
 * while it renders. Component bundles are cached per script, and a cache hit
 * never runs the build that would have reported its imports; the reads it
 * emitted are in the HTML either way.
 *
 * @module client-module-registry
 */

import path from 'node:path'

/**
 * The read `rewriteRegistryImports` emits. Its exact shape is the contract:
 * `globalThis.__stxModules["<json-escaped id>"]`. Ids always contain `/`, `.`
 * or `:`, so a minifier cannot turn the bracket into dot access and hide it.
 */
const REGISTRY_READ = /__stxModules\["((?:[^"\\]|\\.)*)"\]/g

/**
 * The call `rewriteRegistryImports` makes of a dynamic `import()` (#2332):
 * `globalThis.__stxImport("<json-escaped id>")`, a promise of the module.
 */
const LAZY_READ = /__stxImport\("((?:[^"\\]|\\.)*)"\)/g

function idsMatching(pattern: RegExp, marker: string, sources: Array<string | null | undefined>, into: Set<string>): Set<string> {
  for (const source of sources) {
    if (!source || !source.includes(marker))
      continue
    for (const match of source.matchAll(pattern)) {
      try {
        into.add(JSON.parse(`"${match[1]}"`) as string)
      }
      catch {
        // Not one of ours; a hand-written read with an escape we did not emit.
      }
    }
  }
  return into
}

/**
 * Module ids read anywhere in `sources`, sorted so the bundle key is stable:
 * those imported statically and those imported with `import()`. A registry
 * built from these holds a lazily imported module too, which is what a page
 * that does not serve it apart (`lazyModuleIdsIn`) needs.
 */
export function registeredModuleIdsIn(...sources: Array<string | null | undefined>): string[] {
  const ids = idsMatching(REGISTRY_READ, '__stxModules[', sources, new Set())
  return [...idsMatching(LAZY_READ, '__stxImport(', sources, ids)].sort()
}

/** Module ids `sources` import statically, sorted. */
export function staticModuleIdsIn(...sources: Array<string | null | undefined>): string[] {
  return [...idsMatching(REGISTRY_READ, '__stxModules[', sources, new Set())].sort()
}

/** Module ids `sources` import with `import()` (#2332), sorted. */
export function lazyModuleIdsIn(...sources: Array<string | null | undefined>): string[] {
  return [...idsMatching(LAZY_READ, '__stxImport(', sources, new Set())].sort()
}

/**
 * `source` without its `import()` calls of the modules in `ids`, for a scan
 * that is to see only what else reads them: what the page registry is built
 * from, when those modules are served in a registry of their own.
 */
export function withoutLazyReads(source: string, ids: ReadonlySet<string>): string {
  if (!ids.size || !source.includes('__stxImport('))
    return source
  return source.replace(LAZY_READ, (call, raw: string) => {
    try {
      return ids.has(JSON.parse(`"${raw}"`) as string) ? '' : call
    }
    catch {
      return call
    }
  })
}

/** What each registered module is read for, by id: its names, or null for the whole module. */
export type RegistryNames = ReadonlyMap<string, ReadonlySet<string> | null>

/**
 * What each registered module is read for: the names its readers take from it,
 * by module id, or `null` for a module read whole (a namespace, a read of
 * anything but a named export, or a read this cannot make sense of).
 *
 * `rewriteRegistryImports` binds a module once, `var __stxMod0 = …["id"]`, and
 * every use after it is `__stxMod0["name"]` (`.default` for a default import),
 * so the names are read off the code that was emitted. A page serves one
 * registry for every script it will ever run, so only a host that builds a
 * registry for fixed code (a native route) can use it to leave names out.
 */
const REGISTRY_BINDING_RE = /([\w$]+)\s*=\s*globalThis\.__stxModules\s*&&\s*globalThis\.__stxModules\["((?:[^"\\]|\\.)*)"\]/g
const REGISTRY_ACCESS_RE = /__stxModules\["(?:[^"\\]|\\.)*"\]/g
const NAMED_BRACKET_RE = /\s*\[\s*(["'])([A-Za-z_$][\w$]*)\1\s*\]/y
const NAMED_DOT_RE = /\s*\.\s*([A-Za-z_$][\w$]*)/y
const UNDEF_CHECK_RE = /\s*[!=]==?\s*(?:undefined|void 0)\b/y
const EXPORT_MUTABLE_DECL_RE = /\bexport\s+(?:let|var)\b/
const EXPORT_LIST_RE = /\bexport\s*\{([^}]*)\}(?!\s*from\b)/g
const VALID_JS_IDENT_RE = /^[A-Za-z_$][\w$]*$/

function isIdentCharCode(code: number): boolean {
  return (code >= 48 && code <= 57) // 0-9
    || (code >= 65 && code <= 90) // A-Z
    || (code >= 97 && code <= 122) // a-z
    || code === 95 // _
    || code === 36 // $
}

function countNewlines(text: string): number {
  let count = 0
  let pos = text.indexOf('\n')
  while (pos !== -1) {
    count++
    pos = text.indexOf('\n', pos + 1)
  }
  return count
}

export function registeredModuleNamesIn(...sources: Array<string | null | undefined>): Map<string, Set<string> | null> {
  const result = new Map<string, Set<string> | null>()
  const read = (id: string, names: Iterable<string> | null): void => {
    const current = result.get(id)
    if (current === null) return
    if (names === null) {
      result.set(id, null)
      return
    }
    const into = current ?? new Set<string>()
    for (const name of names) into.add(name)
    result.set(id, into)
  }
  // A dynamic import resolves to the whole namespace.
  for (const id of lazyModuleIdsIn(...sources)) read(id, null)
  for (const source of sources) {
    if (!source || !source.includes('__stxModules['))
      continue
    // `var __stxMod0 = globalThis.__stxModules && globalThis.__stxModules["id"]`.
    // Several bundles are concatenated into one script and each numbers its
    // bindings from 0, so a name means the id of the binding before it.
    const bindings: Array<{ variable: string, id: string, start: number, end: number }> = []
    REGISTRY_BINDING_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = REGISTRY_BINDING_RE.exec(source)) !== null) {
      let id: string
      try {
        id = JSON.parse(`"${match[2]}"`) as string
      }
      catch {
        continue
      }
      bindings.push({ variable: match[1]!, id, start: match.index + match[0].length, end: source.length })
    }
    let total = 0
    REGISTRY_ACCESS_RE.lastIndex = 0
    while (REGISTRY_ACCESS_RE.exec(source) !== null) total++
    if (bindings.length === 0 || total !== bindings.length) {
      for (const id of staticModuleIdsIn(source)) read(id, null)
      continue
    }
    // Single reverse pass computes each binding's end offset in O(B) instead of O(B^2).
    const nextStartByVar = new Map<string, number>()
    for (let idx = bindings.length - 1; idx >= 0; idx--) {
      const binding = bindings[idx]!
      const nextStart = nextStartByVar.get(binding.variable)
      binding.end = nextStart !== undefined ? nextStart : source.length
      nextStartByVar.set(binding.variable, binding.start)
    }
    for (let idx = 0; idx < bindings.length; idx++) {
      const binding = bindings[idx]!
      const names = new Set<string>()
      let whole = false
      const varName = binding.variable
      const varLen = varName.length
      const regionEnd = binding.end
      let searchPos = binding.start
      while (searchPos < regionEnd) {
        const hit = source.indexOf(varName, searchPos)
        if (hit === -1 || hit >= regionEnd)
          break
        searchPos = hit + varLen
        // Enforce no word character or member dot before and (?![\w$]) after without allocating slices or regexes.
        if (hit > binding.start) {
          const prev = source.charCodeAt(hit - 1)
          if (isIdentCharCode(prev) || isMemberDot(source, hit - 1))
            continue
        }
        const afterPos = hit + varLen
        if (afterPos < regionEnd && isIdentCharCode(source.charCodeAt(afterPos)))
          continue

        NAMED_BRACKET_RE.lastIndex = afterPos
        const bracketMatch = NAMED_BRACKET_RE.exec(source)
        if (bracketMatch && bracketMatch.index + bracketMatch[0].length <= regionEnd) {
          names.add(bracketMatch[2]!)
          continue
        }
        NAMED_DOT_RE.lastIndex = afterPos
        const dotMatch = NAMED_DOT_RE.exec(source)
        if (dotMatch && dotMatch.index + dotMatch[0].length <= regionEnd) {
          names.add(dotMatch[1]!)
          continue
        }
        // The check that the binding found its module.
        UNDEF_CHECK_RE.lastIndex = afterPos
        const undefMatch = UNDEF_CHECK_RE.exec(source)
        if (undefMatch && undefMatch.index + undefMatch[0].length <= regionEnd)
          continue
        whole = true
        break
      }
      read(binding.id, whole ? null : names)
    }
  }
  return result
}

/**
 * The source of a registry build: it imports each module by absolute path (or
 * package name) and stores it under its id. With `names`, a module that has
 * some is imported by those names alone, so the build leaves out the rest of
 * what it exports and whatever only that needed.
 */
function registryEntry(ids: string[], root: string, names: RegistryNames | undefined): string {
  const imports: string[] = []
  const registrations: string[] = []
  ids.forEach((id, index) => {
    const specifier = id.startsWith('npm:') ? id.slice(4) : path.resolve(root, id)
    const local = `__stxRegistered${index}`
    const key = JSON.stringify(id)
    const wanted = names?.get(id)
    if (wanted && [...wanted].every(name => /^[A-Za-z_$][\w$]*$/.test(name))) {
      const list = [...wanted].sort()
      const bindings = list.map((name, at) => `${name} as ${local}_${at}`)
      imports.push(list.length > 0
        ? `import { ${bindings.join(', ')} } from ${JSON.stringify(specifier)};`
        : `import ${JSON.stringify(specifier)};`)
      // Multiple routes in a shared native bundle may each register a narrowed
      // subset of exports for the same module id. Merge any missing getters onto
      // the existing entry rather than skipping registration whenever the key
      // already exists, so a later route's additional named imports are never
      // left undefined while existing bindings keep their original identity.
      const target = `__stxTarget${index}`
      const defines = list
        .map((name, at) => `if (!(${JSON.stringify(name)} in ${target})) Object.defineProperty(${target}, ${JSON.stringify(name)}, { enumerable: true, get: function() { return ${local}_${at}; } });`)
        .join(' ')
      registrations.push(`var ${target} = globalThis.__stxModules[${key}] || (globalThis.__stxModules[${key}] = {});${defines ? ` ${defines}` : ''}`)
      return
    }
    imports.push(`import * as ${local} from ${JSON.stringify(specifier)};`)
    registrations.push(`__stxReg(${key}, ${local});`)
  })
  const needsRegHelper = registrations.some(line => line.startsWith('__stxReg('))
  return [
    ...imports,
    'globalThis.__stxModules = globalThis.__stxModules || {};',
    ...(needsRegHelper
      ? ['function __stxReg(id, mod) { var cur = globalThis.__stxModules[id]; if (!cur) { globalThis.__stxModules[id] = mod; return; } if (cur !== mod) { for (var k in mod) { if (!(k in cur)) Object.defineProperty(cur, k, { enumerable: true, get: (function(p) { return function() { return mod[p]; }; })(k) }); } } }']
      : []),
    ...registrations,
  ].join('\n')
}

/**
 * Build the script that registers every module in `ids`.
 *
 * Each module is imported as a namespace and stored under its id if nothing is
 * there yet, so re-running the script keeps the instance components already
 * hold. The whole bundle is additionally guarded by its own key: SPA
 * navigation re-executes page scripts, and without the guard every module's
 * top-level code would run again on each navigation.
 *
 * Returns null when there is nothing to register, and on a failed build --
 * the components then throw naming the missing module, which is the failure a
 * developer can act on, rather than the page silently losing its bundles.
 */
export async function buildModuleRegistryScript(
  ids: string[],
  options: {
    minify?: boolean
    /**
     * What each module is read for (`registeredModuleNamesIn`). A module with
     * names is registered with those alone, so the build leaves out the rest
     * of what it exports and whatever only that needed. Only for a registry
     * built for fixed code: a page's registry serves scripts it has not seen.
     */
    names?: RegistryNames
    /**
     * Receives the files the registry was built from - the modules' own
     * sources, `node_modules` included. The registry is inlined into the
     * page, so the page depends on them; a caller caching the page has to
     * know, or upgrading a package leaves the page serving the old one.
     */
    collectInputs?: string[]
    /**
     * Receives any transitive CSS emitted while bundling the registry's
     * modules (for example `import 'ts-maps/styles.css'` inside a helper).
     */
    collectCss?: string[]
    /**
     * Keep dynamic `import()` calls inside local modules externalized as
     * `globalThis.__stxImport(...)` so the page can serve them in a lazy
     * registry on first call instead of inlining them into the blocking page
     * registry (#2334).
     */
    externalizeDynamicImports?: boolean
    /**
     * Files the page's own registry bundles. A module here that imports one
     * reads it from that registry (`bundleClientScript`), for a registry built
     * apart from the page's: the lazy one (#2332).
     */
    pageRegistryFiles?: ReadonlySet<string>
  } = {},
): Promise<string | null> {
  if (ids.length === 0)
    return null

  // Ids are encoded against process.cwd() by the bundler; decode the same way.
  const root = process.cwd()
  let entry = registryEntry(ids, root, options.names)

  let code: string
  const collectedCss: string[] = []
  try {
    const { bundleClientScript } = await import('./client-script-bundler')
    // Inline, not externalised: this bundle is where the modules actually live.
    // Only local modules can host local dynamic imports; skip registering the
    // dynamic-import hook on pure-npm registries so package-internal resolution
    // stays untouched.
    const externalizeDynamicImports = Boolean(options.externalizeDynamicImports && ids.some(id => !id.startsWith('npm:')))
    const bundle = (attemptCss: string[]): Promise<string> => bundleClientScript(entry, path.join(root, '.stx-module-registry.ts'), {
      projectRoot: root,
      minify: options.minify,
      externalizeUserModules: false,
      externalizeDynamicImports,
      pageRegistryFiles: options.pageRegistryFiles,
      collectInputs: options.collectInputs,
      collectCss: attemptCss,
      throwOnFailure: true,
    })
    try {
      const attemptCss: string[] = []
      code = await bundle(attemptCss)
      collectedCss.push(...attemptCss)
    }
    catch (error) {
      // A name read that the module does not export (a type, a re-export the
      // build cannot follow) fails only the narrowed build: serve the modules whole.
      if (!options.names) throw error
      entry = registryEntry(ids, root, undefined)
      const attemptCss: string[] = []
      code = await bundle(attemptCss)
      collectedCss.push(...attemptCss)
    }
  }
  catch (error) {
    // Said in the browser too, where the failure shows. Without it every
    // module on the page reports only that it "is not registered", which
    // names the symptom on each one and the cause on none - a module the
    // registry imports that cannot run in a browser (a Node builtin, say)
    // takes every other module down with it.
    const { formatBuildFailure } = await import('./build-message')
    const failure = formatBuildFailure(error)
    console.warn(`[stx] could not build the page module registry (#1957): ${failure}`)
    const message = `[stx] the page module registry did not build, so ${ids.join(', ')} cannot load (#1957): ${failure}`
    return `;console.error(${JSON.stringify(message)});`
  }

  // The modules may import from `stx` or `@stores` / `@composables`. Give them
  // the same treatment a component script gets after bundling.
  const { transformAutoImports, generateAutoImportDestructuring } = await import('./client-script')
  const autoImports = transformAutoImports(code)
  const prelude = generateAutoImportDestructuring(autoImports.stxImports, autoImports.browserImports)
  const { transformStoreImports } = await import('./store-imports')
  code = transformStoreImports(autoImports.code)

  // The entry imports by absolute path. With the project's folder in the key, every
  // release directory gave the same modules a new bundle, and a page rendered just
  // before a deploy asked the next release for a script it did not know.
  const { withoutProjectRoot } = await import('./client-script-bundler')
  const bundleKey = JSON.stringify(new Bun.CryptoHasher('md5').update(withoutProjectRoot(entry, root)).digest('hex').slice(0, 12))
  const asynchronous = requiresAsyncBody(code)
  const wrapped = [
    asynchronous ? ';await (async function() {' : ';(function() {',
    `  var __stxBundles = globalThis.__stxModuleBundles || (globalThis.__stxModuleBundles = {});`,
    `  if (__stxBundles[${bundleKey}]) { ${asynchronous ? 'await __stxBundles[' + bundleKey + '];' : ''} return; }`,
    asynchronous ? `var __resolveBundle, __rejectBundle;
__stxBundles[${bundleKey}]=new Promise(function(resolve,reject){__resolveBundle=resolve;__rejectBundle=reject;});
__stxBundles[${bundleKey}].catch(function(){});
try {` : `__stxBundles[${bundleKey}] = true;`,
    prelude,
    code,
    asynchronous ? `__resolveBundle();
} catch(error) { delete __stxBundles[${bundleKey}]; __rejectBundle(error); throw error; }` : '',
    '})();',
  ].join('\n')
  if (collectedCss.length > 0)
    options.collectCss?.push(...collectedCss)

  // The wrapper awaits exactly when the body needed it; the tag builder asks
  // about the wrapped text, which would otherwise be analysed again.
  // Minifying whitespace here runs after bundleClientScript's line-based passes
  // are done, stripping indentation and blank lines from the final registry.
  const emitted = options.minify ? minifyClassicScript(wrapped) : wrapped
  rememberAsyncBody(emitted, asynchronous)
  return emitted
}

/** One route's registry: the modules its scripts read, and what they are read for. */
export interface SharedRegistryRoute {
  name: string
  ids: string[]
  names?: RegistryNames
}

export interface SharedRegistries {
  /**
   * The modules more than one route reaches, each chunk a function expression
   * `function (__stxChunk) { … return exports }` by chunk name, run the first
   * time a route (or another chunk) asks for it with `__stxChunk(name)`, so
   * a module's code runs when a route that reaches it does, and once.
   */
  chunks: Map<string, string>
  /** Each route's registry script, which asks the runtime (`__stxNativeRuntime.chunk`) for its chunks. */
  routes: Map<string, string>
  /** The chunks each route runs, those they run in turn included, by route name. */
  reads: Map<string, string[]>
}

interface ParsedModule {
  /** The statements that bind what the file imports from other chunks. */
  reads: string
  /** The chunks it imports, in order. */
  chunks: string[]
  /** The chunks it imports when a call to `import()` runs, not before. */
  lazy: string[]
  /** The file without its chunk imports and its exports. */
  body: string
  /** What it exports: the local binding and the name it goes by. */
  exports: Array<[local: string, name: string]>
}

// `import { a as b } from "./chunk-x.js"`, `import * as ns from …`, `import "./chunk-x.js"`.
const CHUNK_IMPORT = /^import(?:[ \t]*(\{[^}]*\})[ \t]*from|[ \t]*\*[ \t]*as[ \t]+([\w$]+)[ \t]+from)?[ \t]*["']\.\/(chunk-[\w-]+)\.js["'][ \t]*;?[ \t]*$/gm
const MODULE_EXPORT = /^export\s*\{([^}]*)\}\s*;?[ \t]*$/gm
/** Bun's module-preload helpers, which a script has no use for. */
const PRELOAD_HELPERS = new Set(['__preload', '__chunks'])
const NAMED_SPECIFIER = /^("[^"]*"|[\w$]+)(?:\s+as\s+("[^"]*"|[\w$]+))?$/

/** A file of a split build as the pieces a script needs, or null if it has a form this does not handle. */
function parseSplitModule(text: string): ParsedModule {
  const chunks: string[] = []
  const reads: string[] = []
  let ok = true
  // A file that imports a chunk lazily carries a browser's module-preload
  // machinery (`<link rel="modulepreload">` from `import.meta.url`), defined in
  // one chunk and called from the others, which has no place in a script and
  // names the build's temporary files.
  const withoutPreload = text
    .replace(/^var __chunkGraphs;[\s\S]*?^var __chunks = [\s\S]*?^\};[ \t]*\n?/m, '')
    .replace(/^__chunks\(import\.meta\.url,[^\n]*\);[ \t]*\n?/gm, '')
  let body = withoutPreload.replace(CHUNK_IMPORT, (_all, named: string | undefined, namespace: string | undefined, chunk: string) => {
    const variable = `__stxChunkExports${chunks.length}`
    chunks.push(chunk)
    reads.push(`var ${variable} = __stxChunk(${JSON.stringify(chunk)});`)
    if (namespace) {
      reads.push(`var ${namespace} = ${variable};`)
    }
    else if (named) {
      for (const raw of named.slice(1, -1).split(',')) {
        const specifier = raw.trim()
        if (!specifier)
          continue
        const match = NAMED_SPECIFIER.exec(specifier)
        if (!match) {
          ok = false
          continue
        }
        if (PRELOAD_HELPERS.has(match[1]!))
          continue
        const imported = match[1]!.startsWith('"') ? JSON.parse(match[1]!) as string : match[1]!
        const local = match[2] ?? match[1]!
        if (local.startsWith('"')) {
          ok = false
          continue
        }
        reads.push(`var ${local} = ${variable}[${JSON.stringify(imported)}];`)
      }
    }
    return ''
  })
  if (!ok)
    throw new Error('an import it does not read')
  // `import("./chunk-x.js")`, which Bun prints as `(__preload("x"), import("./chunk-x.js"))`.
  const lazy: string[] = []
  body = body.replace(/\(\s*__preload\([^)]*\)\s*,\s*import\(\s*["']\.\/(chunk-[\w-]+)\.js["']\s*\)\s*\)|\bimport\(\s*["']\.\/(chunk-[\w-]+)\.js["']\s*\)/g, (_all, preloaded: string | undefined, plain: string | undefined) => {
    const chunk = (preloaded ?? plain)!
    lazy.push(chunk)
    return `Promise.resolve().then(function () { return __stxChunk(${JSON.stringify(chunk)}); })`
  })
  const exports: Array<[string, string]> = []
  body = body.replace(MODULE_EXPORT, (_all, list: string) => {
    for (const raw of list.split(',')) {
      const specifier = raw.trim()
      if (!specifier)
        continue
      const match = NAMED_SPECIFIER.exec(specifier)
      if (!match || match[1]!.startsWith('"')) {
        ok = false
        continue
      }
      if (PRELOAD_HELPERS.has(match[1]!))
        continue
      const name = match[2] ?? match[1]!
      exports.push([match[1]!, name.startsWith('"') ? JSON.parse(name) as string : name])
    }
    return ''
  })
  // Anything else a module can export, or a chunk import in a form not read above.
  const left = [/\bimport\.meta\b/, /\b__chunks\b/, /\b__preload\b/, /^\s*export\s+(?:default\b|const\b|let\b|var\b|function\b|class\b|async\b|\*|\{)/m, /\bfrom\s*["']\.\/chunk-/, /^\s*import\s*["']\.\/chunk-/m].find(pattern => pattern.test(body))
  if (!ok || left)
    throw new Error(`${left ? `${left.source} is left in it` : 'an export it does not read'}`)
  return { reads: reads.join('\n'), chunks, lazy, body, exports }
}

/**
 * Whether a source file exports a binding that changes after the module has
 * run (`export let count`, or `let count … export { count }` with an
 * assignment elsewhere). Another chunk reads each export once, as it starts,
 * so such a binding would be read stale; the files a build reads are checked,
 * as the bundler's output has lost which bindings were `let`.
 *
 * A file whose lines are very long (a library's minified dist) is not read
 * for its export list: its short names are reused all over it, and a name
 * match would call nearly every one mutable.
 */
export function exportsMutableBinding(source: string): boolean {
  if (!source.includes('export'))
    return false
  if (EXPORT_MUTABLE_DECL_RE.test(source))
    return true
  if (source.length / (countNewlines(source) + 1) > 200)
    return false
  EXPORT_LIST_RE.lastIndex = 0
  let list: RegExpExecArray | null
  while ((list = EXPORT_LIST_RE.exec(source)) !== null) {
    for (const raw of list[1]!.split(',')) {
      const local = raw.trim().split(/\s+as\s+/)[0]!.trim()
      if (!VALID_JS_IDENT_RE.test(local))
        continue
      const escaped = local.replace(/[$]/g, '\\$&')
      const declared = new RegExp(`(?<![\\w$.])(?:let|var)\\s+${escaped}(?![\\w$])`, 'g')
      if (!declared.test(source))
        continue
      const assignment = new RegExp(`(?<![\\w$.])${escaped}\\s*(?:=(?![=>])|[-+*/%&|^]=|\\*\\*=|<<=|>>>?=|&&=|\\|\\|=|\\?\\?=|\\+\\+|--)|(?:\\+\\+|--)\\s*${escaped}(?![\\w$])`, 'g')
      const declarations = new RegExp(`(?<![\\w$.])(?:let|var|const)\\s+${escaped}\\s*=`, 'g')
      if ((source.match(assignment)?.length ?? 0) > (source.match(declarations)?.length ?? 0))
        return true
    }
  }
  return false
}

/**
 * Build the registries of several routes together, so the modules more than
 * one of them reaches are in the output once (HQ: its 74 routes each carried
 * their own copy of the same 100 modules, 84% of every registry).
 *
 * A route's own registry is still a script of its own; the modules routes
 * share become chunks, which belong in the runtime they all evaluate first
 * (`__stxNativeRuntime.chunks`). A chunk runs when a route that reaches it
 * first asks for it, in the order ES modules would run, so a module's code
 * runs in a route exactly when it would have in a registry built for that
 * route alone, and once.
 *
 * Returns null when the output has a form this does not handle (a cycle
 * between chunks, an exported binding that changes after it is read, a build
 * error): the caller builds each route's registry alone instead.
 */
export async function buildSharedModuleRegistries(
  routes: SharedRegistryRoute[],
  options: { collectInputs?: string[] } = {},
): Promise<SharedRegistries | null> {
  const wanted = routes.filter(route => route.ids.length > 0)
  if (wanted.length === 0)
    return { chunks: new Map(), routes: new Map(), reads: new Map() }
  const root = process.cwd()
  try {
    const { bundleClientEntriesSplit } = await import('./client-script-bundler')
    const inputs: string[] = []
    const split = await bundleClientEntriesSplit(
      new Map(wanted.map(route => [route.name, registryEntry(route.ids, root, route.names)])),
      { projectRoot: root, filePath: path.join(root, '.stx-module-registry.ts'), collectInputs: inputs },
    )
    options.collectInputs?.push(...inputs)
    const { transformAutoImports, generateAutoImportDestructuring } = await import('./client-script')
    const { transformStoreImports } = await import('./store-imports')

    const parsed = new Map<string, ParsedModule>()
    for (const [name, text] of [...split.chunks, ...split.entries]) {
      try {
        parsed.set(name, parseSplitModule(text))
      }
      catch (error) {
        throw new Error(`cannot read ${name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    // The chunks hand each export over once, as the chunk that imports it
    // starts: a lazily initialised module (`__esm`) or a binding that changes
    // later would be read before it is made, or stale.
    for (const [name, text] of [...split.chunks, ...split.entries]) {
      if (/\b__esm\(/.test(text))
        throw new Error(`${name} initialises a module lazily`)
    }
    for (const input of inputs) {
      if (/\.(?:[cm]?[jt]sx?)$/.test(input) && exportsMutableBinding(await Bun.file(input).text()))
        throw new Error(`${input} exports a binding that changes after it is read`)
    }
    // The chunks form a graph that must have no cycle: a chunk that is
    // reached while it runs would hand out exports it has not made yet.
    const visiting = new Set<string>()
    const settled = new Set<string>()
    const visit = (name: string): void => {
      if (settled.has(name))
        return
      if (visiting.has(name))
        throw new Error(`the chunks import each other (${name})`)
      visiting.add(name)
      for (const dependency of parsed.get(name)?.chunks ?? []) {
        if (!parsed.has(dependency))
          throw new Error(`${name} imports ${dependency}, which was not built`)
        visit(dependency)
      }
      for (const dependency of parsed.get(name)?.lazy ?? []) {
        if (!parsed.has(dependency))
          throw new Error(`${name} imports ${dependency}, which was not built`)
      }
      visiting.delete(name)
      settled.add(name)
    }
    for (const name of parsed.keys())
      visit(name)

    // The modules may import from `stx` or `@stores` / `@composables`: they
    // get the treatment a component script gets after bundling.
    const wrap = (module: ParsedModule): { prelude: string, body: string } => {
      const autoImports = transformAutoImports(module.body)
      return {
        prelude: generateAutoImportDestructuring(autoImports.stxImports, autoImports.browserImports),
        body: transformStoreImports(autoImports.code),
      }
    }
    const chunks = new Map<string, string>()
    for (const name of split.chunks.keys()) {
      const module = parsed.get(name)!
      const { prelude, body } = wrap(module)
      const getters = module.exports.map(([local, exported]) => `get ${JSON.stringify(exported)}() { return ${local}; }`).join(', ')
      chunks.set(name, `function (__stxChunk) {\n${prelude}\n${module.reads}\n${body}\nreturn { ${getters} };\n}`)
    }
    const scripts = new Map<string, string>()
    const reads = new Map<string, string[]>()
    for (const name of split.entries.keys()) {
      const module = parsed.get(name)!
      const { prelude, body } = wrap(module)
      scripts.set(name, `;(function() {\nvar __stxChunk = function (name) { return globalThis.__stxNativeRuntime.chunk(name); };\n${prelude}\n${module.reads}\n${body}\n})();`)
      const reached = new Set<string>()
      const reach = (chunk: string): void => {
        if (reached.has(chunk))
          return
        reached.add(chunk)
        const next = parsed.get(chunk)!
        for (const dependency of [...next.chunks, ...next.lazy])
          reach(dependency)
      }
      for (const chunk of [...module.chunks, ...module.lazy])
        reach(chunk)
      reads.set(name, [...reached].sort())
    }
    return { chunks, routes: scripts, reads }
  }
  catch (error) {
    const { formatBuildFailure } = await import('./build-message')
    console.warn(`[stx] could not share the native routes' modules, building each route's alone: ${formatBuildFailure(error)}`)
    return null
  }
}

/**
 * The script a page runs, ahead of its component scripts, when it serves the
 * modules it imports only with `import()` in a registry of their own (#2332):
 * it records which file holds each module and defines `__stxImport` to load
 * that file the first time one of them is asked for. The file is requested
 * once per page, by the first call, however many modules and components read
 * it, and kept for SPA navigation: a page that names it again finds its
 * modules registered and loads nothing. Every page that runs this defines the
 * same function, so the one defined last serves every component.
 */
export function lazyModuleLoaderScript(sources: Readonly<Record<string, string>>): string {
  const entries = Object.entries(sources)
    .map(([id, src]) => `s[${JSON.stringify(id)}]=${JSON.stringify(src)};`)
    .join('')
  return `(function(){var g=globalThis,s=g.__stxLazyModules||(g.__stxLazyModules={}),l=g.__stxLazyLoads||(g.__stxLazyLoads={});${entries}`
    + `function read(id){var m=g.__stxModules&&g.__stxModules[id];if(m===undefined)throw new Error('[stx] module '+JSON.stringify(id)+' is not registered on this page (#2332)');return m}`
    + `g.__stxImport=function(id){var m=g.__stxModules&&g.__stxModules[id];if(m!==undefined)return Promise.resolve(m);var src=s[id];if(!src)return Promise.resolve().then(function(){return read(id)});`
    + `var load=l[src]||(l[src]=new Promise(function(resolve,reject){var e=document.createElement('script');e.src=src;var n=document.querySelector('script[nonce]');if(n&&n.nonce)e.nonce=n.nonce;`
    + `e.onload=function(){resolve()};e.onerror=function(){delete l[src];reject(new Error('[stx] could not load the modules in '+src+' (#2332)'))};document.head.appendChild(e)}));`
    + `return load.then(function(){return read(id)})}})();`
}
