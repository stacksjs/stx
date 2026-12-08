/**
 * Pure re-export barrel unwrapping for the page module registry (stacksjs/stx#2333).
 *
 * The page registry registers each imported module as a namespace (`import * as ...`)
 * so shared module state stays page-wide. When a `<script client>` imports a single
 * symbol from a pure re-export barrel such as `@stacksjs/stx/composables`, registering
 * the barrel whole pulls in every re-exported module (~50 modules / ~38 KB gzipped).
 *
 * When a resolved module consists strictly of `export ... from ...` re-exports (no
 * executable statements or side-effect imports), this module resolves each named
 * import down to its owning source module and maps package targets back to their
 * canonical exported subpath (`npm:@stacksjs/stx/composables/use-keyboard`) when
 * available. A module imported through the barrel by one component and through its
 * subpath by another then receives the same registry id and is evaluated once.
 *
 * @module client-barrel-resolver
 */
import fs from 'node:fs'
import path from 'node:path'

export interface ResolvedBarrelExport {
  /** Target registry id (for example `npm:@stacksjs/stx/composables/use-keyboard` or `src/utils/foo.ts`). */
  id: string
  /** Export name on the target module, or `*` for `export * as ns from ...`. */
  exported: string
  /** Every file inspected along the barrel chain (including the target file) for cache invalidation. */
  files: string[]
}

export interface BarrelResolveOptions {
  /** Directory of the importing template, tried first when resolving bare specifiers. */
  fromDir: string
  /** Project root, tried next when resolving bare specifiers. */
  projectRoot: string
  /** Root used by `registryIdForPath` and `buildModuleRegistryScript` (normally `process.cwd()`). */
  registryRoot: string
  /** Substituted files from `withModuleSubstitutes` that must not be bypassed. */
  substitutes?: ReadonlyMap<string, string>
  /** Reject unwrapping into a private server-only API module. */
  isPrivate?: (resolvedFile: string) => boolean
}

export interface ParsedBarrel {
  named: Map<string, { source: string, imported: string }>
  stars: string[]
}

const REGISTRY_MODULE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/i
const SKIPPED_BARE_SPECIFIER = /^(?:node:|bun:|stx$|@stacksjs\/stx$|@stores(?:\/|$)|@composables(?:\/|$)|stx\/stores$)/
const MAX_BARREL_DEPTH = 16

const barrelParseCache = new Map<string, { mtimeMs: number, size: number, parsed: ParsedBarrel | null }>()
const moduleExportsCache = new Map<string, { mtimeMs: number, size: number, exports: Set<string> | null }>()

function registryIdForFile(registryRoot: string, resolved: string): string {
  return path.relative(registryRoot, resolved).split(path.sep).join('/')
}

function safeRealpath(file: string): string {
  try {
    return fs.realpathSync(file)
  }
  catch {
    return path.resolve(file)
  }
}

/**
 * Strip `//` and `/* ... *\/` comments while keeping single- and double-quoted
 * string literals intact. Comments become spaces so adjacent tokens never merge.
 */
function stripComments(source: string): string {
  let out = ''
  let i = 0
  const len = source.length
  while (i < len) {
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === '\'' || ch === '"') {
      const quote = ch
      out += ch
      i++
      while (i < len) {
        const c = source[i]!
        out += c
        i++
        if (c === '\\' && i < len) {
          out += source[i]!
          i++
          continue
        }
        if (c === quote)
          break
      }
      continue
    }
    if (ch === '/' && next === '/') {
      out += ' '
      i += 2
      while (i < len && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      out += ' '
      i += 2
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i++
      if (i < len)
        i += 2
      continue
    }
    out += ch
    i++
  }
  return out
}

function decodeModuleName(token: string): string | null {
  if (token.startsWith('"')) {
    try {
      return JSON.parse(token) as string
    }
    catch {
      return null
    }
  }
  if (token.startsWith('\'')) {
    const inner = token.slice(1, -1).replace(/\\'/g, '\'').replace(/"/g, '\\"')
    try {
      return JSON.parse(`"${inner}"`) as string
    }
    catch {
      return null
    }
  }
  return token
}

const USE_STRICT_RE = /['"]use strict['"]\s*;?/y
const EXPORT_TYPE_NAMED_RE = /export\s+type\s*\{[^}]*\}\s*from\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')\s*;?/y
const EXPORT_TYPE_STAR_RE = /export\s+type\s*\*(?:\s+as\s+(?:[\w$]+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*from\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')\s*;?/y
const EXPORT_NAMED_RE = /export\s*\{([^}]*)\}\s*from\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')\s*;?/y
const EXPORT_STAR_AS_RE = /export\s*\*\s*as\s+([\w$]+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s+from\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')\s*;?/y
const EXPORT_STAR_RE = /export\s*\*\s*from\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')\s*;?/y
const TYPE_SPECIFIER_RE = /^type\s+(?!as\b)(?:[\w$]+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?:\s+as\s+(?:[\w$]+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?$/
const VALUE_SPECIFIER_RE = /^([\w$]+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?:\s+as\s+([\w$]+|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?$/

/**
 * Parse a module as a pure re-export barrel.
 *
 * Returns `null` if the file contains any executable statement, side-effect
 * import, local declaration, or local export without `from`, so unwrapping can
 * never skip module initialization code.
 */
export function parsePureBarrel(source: string): ParsedBarrel | null {
  const cleaned = stripComments(source)
  const named = new Map<string, { source: string, imported: string }>()
  const stars: string[] = []
  const len = cleaned.length
  let pos = 0
  let seenExport = false

  while (pos < len) {
    while (pos < len && (cleaned[pos] === ' ' || cleaned[pos] === '\t' || cleaned[pos] === '\n' || cleaned[pos] === '\r' || cleaned[pos] === ';'))
      pos++
    if (pos >= len)
      break

    if (!seenExport) {
      USE_STRICT_RE.lastIndex = pos
      const strictMatch = USE_STRICT_RE.exec(cleaned)
      if (strictMatch) {
        pos = USE_STRICT_RE.lastIndex
        continue
      }
    }

    EXPORT_TYPE_NAMED_RE.lastIndex = pos
    if (EXPORT_TYPE_NAMED_RE.exec(cleaned)) {
      pos = EXPORT_TYPE_NAMED_RE.lastIndex
      seenExport = true
      continue
    }

    EXPORT_TYPE_STAR_RE.lastIndex = pos
    if (EXPORT_TYPE_STAR_RE.exec(cleaned)) {
      pos = EXPORT_TYPE_STAR_RE.lastIndex
      seenExport = true
      continue
    }

    EXPORT_NAMED_RE.lastIndex = pos
    const namedMatch = EXPORT_NAMED_RE.exec(cleaned)
    if (namedMatch) {
      const list = namedMatch[1]!
      const spec = namedMatch[2] ?? namedMatch[3]!
      for (const raw of list.split(',')) {
        const part = raw.trim()
        if (!part)
          continue
        if (TYPE_SPECIFIER_RE.test(part))
          continue
        const specMatch = VALUE_SPECIFIER_RE.exec(part)
        if (!specMatch)
          return null
        const imported = decodeModuleName(specMatch[1]!)
        const exported = specMatch[2] ? decodeModuleName(specMatch[2]) : imported
        if (!imported || !exported)
          return null
        named.set(exported, { source: spec, imported })
      }
      pos = EXPORT_NAMED_RE.lastIndex
      seenExport = true
      continue
    }

    EXPORT_STAR_AS_RE.lastIndex = pos
    const starAsMatch = EXPORT_STAR_AS_RE.exec(cleaned)
    if (starAsMatch) {
      const exported = decodeModuleName(starAsMatch[1]!)
      const spec = starAsMatch[2] ?? starAsMatch[3]!
      if (!exported)
        return null
      named.set(exported, { source: spec, imported: '*' })
      pos = EXPORT_STAR_AS_RE.lastIndex
      seenExport = true
      continue
    }

    EXPORT_STAR_RE.lastIndex = pos
    const starMatch = EXPORT_STAR_RE.exec(cleaned)
    if (starMatch) {
      const spec = starMatch[1] ?? starMatch[2]!
      stars.push(spec)
      pos = EXPORT_STAR_RE.lastIndex
      seenExport = true
      continue
    }

    return null
  }

  if (named.size === 0 && stars.length === 0)
    return null

  return { named, stars }
}

function readPureBarrel(file: string): ParsedBarrel | null {
  if (!REGISTRY_MODULE_EXTENSION.test(file))
    return null
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile())
      return null
    const cached = barrelParseCache.get(file)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size)
      return cached.parsed
    const parsed = parsePureBarrel(fs.readFileSync(file, 'utf8'))
    barrelParseCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, parsed })
    return parsed
  }
  catch {
    return null
  }
}

function readDirectExports(file: string): Set<string> | null {
  if (!REGISTRY_MODULE_EXTENSION.test(file))
    return null
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile())
      return null
    const cached = moduleExportsCache.get(file)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size)
      return cached.exports
    const ext = path.extname(file).toLowerCase()
    const loader = ext === '.tsx' ? 'tsx' : ext === '.jsx' ? 'jsx' : (ext === '.ts' || ext === '.mts' || ext === '.cts') ? 'ts' : 'js'
    const scanned = new Bun.Transpiler({ loader }).scan(fs.readFileSync(file, 'utf8'))
    const exports = new Set<string>(scanned.exports)
    moduleExportsCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, exports })
    return exports
  }
  catch {
    return null
  }
}

function probeModuleFile(basePath: string): string | undefined {
  const candidates: string[] = [basePath]
  // TypeScript ESM source often imports sibling `.ts` modules with `.js` suffixes.
  if (/\.(?:[cm]?js)$/i.test(basePath)) {
    const stem = basePath.replace(/\.(?:[cm]?js)$/i, '')
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`)
  }
  candidates.push(
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    `${basePath}.cjs`,
    `${basePath}.jsx`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.js'),
    path.join(basePath, 'index.mjs'),
  )
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile())
        return candidate
    }
    catch {}
  }
  return undefined
}

function resolveBareSpecifier(specifier: string, dirs: string[]): { file: string, resolvedFrom: string } | null {
  if (SKIPPED_BARE_SPECIFIER.test(specifier))
    return null
  const tried = new Set<string>()
  for (const dir of dirs) {
    if (!dir || tried.has(dir))
      continue
    tried.add(dir)
    try {
      const resolved = Bun.resolveSync(specifier, dir)
      if (resolved && fs.statSync(resolved, { throwIfNoEntry: false })?.isFile())
        return { file: resolved, resolvedFrom: dir }
    }
    catch {}
  }
  return null
}

function packageNameOf(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0]!
}

interface PackageInfo {
  dir: string
  exports?: unknown
}

function findPackageInfo(file: string, pkgName: string): PackageInfo | null {
  let dir = path.dirname(file)
  while (true) {
    const pkgPath = path.join(dir, 'package.json')
    try {
      if (fs.statSync(pkgPath, { throwIfNoEntry: false })?.isFile()) {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string, exports?: unknown }
        if (parsed.name === pkgName)
          return { dir, exports: parsed.exports }
      }
    }
    catch {}
    const parent = path.dirname(dir)
    if (parent === dir)
      return null
    dir = parent
  }
}

function collectExportTargets(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value)
      collectExportTargets(item, out)
    return
  }
  if (value && typeof value === 'object') {
    for (const [condition, nested] of Object.entries(value as Record<string, unknown>)) {
      if (condition === 'types')
        continue
      collectExportTargets(nested, out)
    }
  }
}

function matchExportTarget(exportKey: string, targetPattern: string, relToPkg: string): { subpath: string, priority: number } | null {
  if (!exportKey.startsWith('.'))
    return null
  if (!exportKey.includes('*') && !targetPattern.includes('*')) {
    if (targetPattern === relToPkg)
      return { subpath: exportKey, priority: 10_000 + exportKey.length }
    return null
  }
  const keyStar = exportKey.indexOf('*')
  const targetStar = targetPattern.indexOf('*')
  if (keyStar === -1 || targetStar === -1 || exportKey.indexOf('*', keyStar + 1) !== -1 || targetPattern.indexOf('*', targetStar + 1) !== -1)
    return null
  const prefix = targetPattern.slice(0, targetStar)
  const suffix = targetPattern.slice(targetStar + 1)
  if (!relToPkg.startsWith(prefix) || !relToPkg.endsWith(suffix) || relToPkg.length < prefix.length + suffix.length)
    return null
  const matched = relToPkg.slice(prefix.length, relToPkg.length - suffix.length)
  if (!matched)
    return null
  const subpath = `${exportKey.slice(0, keyStar)}${matched}${exportKey.slice(keyStar + 1)}`
  return { subpath, priority: prefix.length + suffix.length }
}

function canonicalPackageSpecifier(
  pkgName: string,
  currentFile: string,
  targetFile: string,
  verifyDirs: string[],
): string | null {
  const pkgInfo = findPackageInfo(currentFile, pkgName)
  if (!pkgInfo)
    return null
  const rawRel = path.relative(pkgInfo.dir, targetFile).split(path.sep).join('/')
  if (!rawRel || rawRel.startsWith('..') || path.isAbsolute(rawRel))
    return null
  const relToPkg = `./${rawRel}`
  const targetReal = safeRealpath(targetFile)

  // Match against the real file path and (for workspace source paths) the
  // corresponding built `./dist/*.js` shape so exports maps work in both
  // installed packages and monorepo checkouts.
  const relCandidates = [relToPkg]
  if (relToPkg.startsWith('./src/') && /\.tsx?$/i.test(relToPkg))
    relCandidates.push(`./dist/${relToPkg.slice('./src/'.length).replace(/\.tsx?$/i, '.js')}`)

  const candidates: Array<{ specifier: string, priority: number }> = []
  const seen = new Set<string>()
  const pushCandidate = (specifier: string, priority: number): void => {
    if (seen.has(specifier))
      return
    seen.add(specifier)
    candidates.push({ specifier, priority })
  }

  if (pkgInfo.exports && typeof pkgInfo.exports === 'object' && !Array.isArray(pkgInfo.exports)) {
    const entries = Object.entries(pkgInfo.exports as Record<string, unknown>)
    const hasSubpathKeys = entries.some(([k]) => k.startsWith('.'))
    const mapEntries: Array<[string, unknown]> = hasSubpathKeys ? entries : [['.', pkgInfo.exports]]
    for (const [exportKey, value] of mapEntries) {
      const targets: string[] = []
      collectExportTargets(value, targets)
      for (const targetPattern of targets) {
        for (const rel of relCandidates) {
          const matched = matchExportTarget(exportKey, targetPattern, rel)
          if (!matched)
            continue
          const spec = matched.subpath === '.' ? pkgName : `${pkgName}/${matched.subpath.slice(2)}`
          pushCandidate(spec, matched.priority)
        }
      }
    }
  }
  else if (typeof pkgInfo.exports === 'string') {
    for (const rel of relCandidates) {
      if (pkgInfo.exports === rel)
        pushCandidate(pkgName, 10_000)
    }
  }
  else {
    // Legacy package without `exports`: try subpath without extension first, then verbatim.
    const withoutExt = rawRel.replace(/\.(?:[cm]?js|tsx?)$/i, '')
    if (withoutExt && withoutExt !== 'index')
      pushCandidate(`${pkgName}/${withoutExt}`, 500)
    pushCandidate(`${pkgName}/${rawRel}`, 400)
  }

  candidates.sort((a, b) => b.priority - a.priority)

  for (const { specifier } of candidates) {
    for (const dir of verifyDirs) {
      if (!dir)
        continue
      try {
        const resolved = Bun.resolveSync(specifier, dir)
        if (resolved && safeRealpath(resolved) === targetReal)
          return specifier
      }
      catch {}
    }
  }

  return null
}

function resolveTarget(
  currentId: string,
  currentFile: string,
  targetSpecifier: string,
  verifyDirs: string[],
  options: BarrelResolveOptions,
): { id: string, file: string } | null {
  if (targetSpecifier.startsWith('./') || targetSpecifier.startsWith('../')) {
    const resolved = probeModuleFile(path.resolve(path.dirname(currentFile), targetSpecifier))
    if (!resolved || !REGISTRY_MODULE_EXTENSION.test(resolved))
      return null
    if (options.isPrivate?.(resolved))
      return null

    if (currentId.startsWith('npm:')) {
      const pkgName = packageNameOf(currentId.slice(4))
      const canonical = canonicalPackageSpecifier(pkgName, currentFile, resolved, verifyDirs)
      if (canonical)
        return { id: `npm:${canonical}`, file: resolved }
    }

    return { id: registryIdForFile(options.registryRoot, resolved), file: resolved }
  }

  if (targetSpecifier.startsWith('/'))
    return null

  // Bare package re-export inside a barrel (for example `export { useStorage } from 'composables-pkg'`).
  const fromBarrel = resolveBareSpecifier(targetSpecifier, [path.dirname(currentFile)])
  if (!fromBarrel || !REGISTRY_MODULE_EXTENSION.test(fromBarrel.file))
    return null
  if (options.isPrivate?.(fromBarrel.file))
    return null

  const targetReal = safeRealpath(fromBarrel.file)
  const fromRegistry = resolveBareSpecifier(targetSpecifier, verifyDirs)
  if (fromRegistry && safeRealpath(fromRegistry.file) === targetReal)
    return { id: `npm:${targetSpecifier}`, file: fromBarrel.file }

  return { id: registryIdForFile(options.registryRoot, fromBarrel.file), file: fromBarrel.file }
}

/**
 * Resolve a single named (or `default`) import from a registered module id
 * through any chain of pure re-export barrels to its owning module.
 *
 * Returns `null` when the module is not a pure re-export barrel or when the
 * requested export cannot be statically attributed to one target module.
 */
export function resolveBarrelExport(
  registryId: string,
  exportName: string,
  options: BarrelResolveOptions,
): ResolvedBarrelExport | null {
  const resolveDirs = [options.fromDir, options.projectRoot, options.registryRoot]
  let initialFile: string | undefined
  let verifyDirs: string[]

  if (registryId.startsWith('npm:')) {
    const found = resolveBareSpecifier(registryId.slice(4), resolveDirs)
    if (!found)
      return null
    initialFile = found.file
    // Prefer verifying canonical package subpaths against the registry root
    // (which buildModuleRegistryScript uses) and the directory that resolved
    // the barrel itself.
    verifyDirs = [options.registryRoot, found.resolvedFrom, options.projectRoot]
  }
  else {
    const candidate = path.resolve(options.registryRoot, registryId)
    if (!fs.statSync(candidate, { throwIfNoEntry: false })?.isFile())
      return null
    initialFile = candidate
    verifyDirs = [options.registryRoot, options.projectRoot, options.fromDir]
  }

  const visited = new Set<string>()

  const follow = (
    currentId: string,
    currentFile: string,
    wanted: string,
    depth: number,
  ): ResolvedBarrelExport | null => {
    if (depth > MAX_BARREL_DEPTH)
      return null
    const real = safeRealpath(currentFile)
    if (options.substitutes?.has(currentFile) || options.substitutes?.has(real))
      return null
    const visitKey = `${real}\0${wanted}`
    if (visited.has(visitKey))
      return null
    visited.add(visitKey)

    const barrel = readPureBarrel(currentFile)
    if (!barrel)
      return null

    const direct = barrel.named.get(wanted)
    if (direct) {
      const target = resolveTarget(currentId, currentFile, direct.source, verifyDirs, options)
      if (!target)
        return null
      if (direct.imported === '*') {
        return {
          id: target.id,
          exported: '*',
          files: [currentFile, target.file],
        }
      }
      const deeper = follow(target.id, target.file, direct.imported, depth + 1)
      if (deeper) {
        return {
          id: deeper.id,
          exported: deeper.exported,
          files: [currentFile, ...deeper.files],
        }
      }
      return {
        id: target.id,
        exported: direct.imported,
        files: [currentFile, target.file],
      }
    }

    // Per ESM spec, `export * from` never forwards `default`.
    if (wanted === 'default' || barrel.stars.length === 0)
      return null

    const matches: ResolvedBarrelExport[] = []
    for (const starSpec of barrel.stars) {
      const target = resolveTarget(currentId, currentFile, starSpec, verifyDirs, options)
      if (!target)
        continue
      const deeper = follow(target.id, target.file, wanted, depth + 1)
      if (deeper) {
        matches.push({
          id: deeper.id,
          exported: deeper.exported,
          files: [currentFile, ...deeper.files],
        })
        continue
      }
      const directExports = readDirectExports(target.file)
      if (directExports?.has(wanted)) {
        matches.push({
          id: target.id,
          exported: wanted,
          files: [currentFile, target.file],
        })
      }
    }

    // Only unwrap `export *` when the name maps unambiguously to a single target.
    return matches.length === 1 ? matches[0]! : null
  }

  return follow(registryId, initialFile, exportName, 0)
}
