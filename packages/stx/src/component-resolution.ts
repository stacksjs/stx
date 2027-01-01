import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Convert PascalCase to kebab-case with proper handling of consecutive uppercase letters.
 *
 * Examples:
 * - `UserCard` → `user-card`
 * - `XMLParser` → `xml-parser` (not `x-m-l-parser`)
 * - `HTMLElement` → `html-element`
 * - `MyURLParser` → `my-url-parser`
 * - `IOStream` → `io-stream`
 *
 * The algorithm:
 * 1. Insert hyphen before uppercase letters that follow lowercase letters
 * 2. Insert hyphen before the last uppercase in a sequence of uppercase letters (before lowercase)
 * 3. Convert to lowercase
 */
const PASCAL_TO_KEBAB_CACHE_MAX = 512
const pascalToKebabCache = new Map<string, string>()

export function pascalToKebab(str: string): string {
  const cached = pascalToKebabCache.get(str)
  if (cached !== undefined)
    return cached
  const result = str
    // Insert hyphen between lowercase and uppercase: userCard → user-Card
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    // Insert hyphen between consecutive uppercase and lowercase: XMLParser → XML-Parser
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
  if (pascalToKebabCache.size >= PASCAL_TO_KEBAB_CACHE_MAX) {
    const oldest = pascalToKebabCache.keys().next().value
    if (oldest !== undefined)
      pascalToKebabCache.delete(oldest)
  }
  pascalToKebabCache.set(str, result)
  return result
}

const pkgStxIndexCache = new Map<string, Map<string, string>>()

/** Shared package component index; editor checks bypass the renderer's cache. */
export function buildStxIndex(pkgDir: string, cache = true): Map<string, string> {
  const cached = pkgStxIndexCache.get(pkgDir)
  if (cache && cached) return cached

  const index = new Map<string, string>()
  const roots = [path.join(pkgDir, 'src'), path.join(pkgDir, 'dist'), pkgDir]

  function walk(dir: string, depth: number) {
    if (depth > 6) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
        walk(full, depth + 1)
      }
      else if (entry.isFile() && entry.name.endsWith('.stx')) {
        const base = entry.name.slice(0, -4)
        // Prefer shallower matches — only set if not already present
        if (!index.has(base)) index.set(base, full)
        const lower = base.toLowerCase()
        if (!index.has(lower)) index.set(lower, full)
        const kebab = pascalToKebab(base)
        if (!index.has(kebab)) index.set(kebab, full)
      }
    }
  }

  for (const root of roots) {
    walk(root, 0)
    if (index.size > 0) break
  }

  if (cache) pkgStxIndexCache.set(pkgDir, index)
  return index
}

/**
 * Resolve a module specifier (e.g. '@stacksjs/components' or './foo') to a
 * package directory on disk, walking up node_modules from `fromDir`.
 */
export function resolvePackageDir(spec: string, fromDir: string): string | null {
  // Handle relative paths — caller should resolve those before calling here
  if (spec.startsWith('.') || spec.startsWith('/')) return null

  // Walk up looking for node_modules/<spec>
  let dir = fromDir
  while (true) {
    const candidate = path.join(dir, 'node_modules', spec)
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate
    }
    catch {
      // Not here — keep walking
    }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

export interface ComponentLookupOptions {
  componentsDir?: string
  projectRoot?: string
  pluginComponentDirs?: readonly string[]
}

export interface ComponentLookupContext {
  __importedComponents?: Map<string, string>
  __originalFilePath?: string
}

export function componentImportCandidates(componentPath: string, filePath: string, options: ComponentLookupOptions = {}): string[] {
  return [
    path.resolve(path.dirname(filePath), `${componentPath}.stx`),
    path.resolve(path.dirname(filePath), componentPath),
    path.resolve(options.componentsDir || 'components', `${componentPath}.stx`),
    path.resolve(options.componentsDir || 'components', componentPath),
    componentPath.endsWith('.stx') ? componentPath : `${componentPath}.stx`,
  ]
}

function variants(name: string): string[] {
  const base = name.endsWith('.stx') ? name.slice(0, -4) : name
  const pascal = base.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('')
  const kebab = pascalToKebab(base)
  return [base, pascal, kebab]
}

export function importedComponentPath(name: string, context?: ComponentLookupContext): string | undefined {
  const [base, pascal, kebab] = variants(name)
  for (const candidate of [base, base.toLowerCase(), pascal, kebab]) {
    const imported = context?.__importedComponents?.get(candidate)
    if (imported !== undefined)
      return imported
  }
}

/**
 * The package a file belongs to, when that is not the project being built.
 *
 * Walking up to the nearest package.json answers "whose file is this" for both
 * an installed dependency and a workspace package symlinked into node_modules,
 * where a realpath would land outside node_modules and look like the app's own.
 * A file in the host project returns undefined, so nothing about app
 * resolution changes.
 */
export function owningPackageRoot(fromFile: string, projectRoot?: string): string | undefined {
  const root = projectRoot ? path.resolve(projectRoot) : undefined
  const startDir = path.dirname(path.resolve(fromFile))
  const active = componentResolution.getStore()
  const memo = active?.active ? active.owningRoots : undefined
  if (memo) {
    const cached = memo.get(startDir)
    if (cached !== undefined)
      return cached === null || (root && cached === root) ? undefined : cached
  }
  let dir = startDir
  const visited: string[] = []
  for (;;) {
    if (memo) {
      const hit = memo.get(dir)
      if (hit !== undefined) {
        for (let i = 0; i < visited.length; i++) memo.set(visited[i]!, hit)
        return hit === null || (root && hit === root) ? undefined : hit
      }
      visited.push(dir)
    }
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      if (memo) {
        for (let i = 0; i < visited.length; i++) memo.set(visited[i]!, dir)
      }
      return root && dir === root ? undefined : dir
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      if (memo) {
        for (let i = 0; i < visited.length; i++) memo.set(visited[i]!, null)
      }
      return undefined
    }
    dir = parent
  }
}

/** Conventional component roots inside a package that declares none. */
const PACKAGE_COMPONENT_DIRS = ['src/ui', 'src/components', 'components', 'dist']

const componentResolution = new AsyncLocalStorage<{
  active: boolean
  directories: Map<string, readonly string[]>
  packageRoots: Map<string, readonly string[]>
  owningRoots: Map<string, string | null>
}>()

/** Keep repeated package discovery in the render that observed the manifests. */
export function withComponentResolutionMemos<T>(render: () => Promise<T>): Promise<T> {
  if (componentResolution.getStore()?.active) return render()
  const memo = {
    active: true,
    directories: new Map<string, readonly string[]>(),
    packageRoots: new Map<string, readonly string[]>(),
    owningRoots: new Map<string, string | null>(),
  }
  return componentResolution.run(memo, async () => {
    try { return await render() }
    finally {
      memo.active = false
      memo.directories.clear()
      memo.packageRoots.clear()
      memo.owningRoots.clear()
    }
  })
}

/**
 * Where a tag written INSIDE a package should look first (stacksjs/stx#2170).
 *
 * Resolution ranked the host's directories ahead of the referencing file's own,
 * so `<Avatar>` written inside `@stacksjs/components` was answered by the app's
 * `Avatar`, and the package's component rendered against markup it was never
 * written for. In stacksjs/stacks#3213 that produced three native diagnostics
 * per avatar, and moving the host's Avatar aside took them from nine to zero.
 *
 * It cannot be fixed by ranking packages first everywhere: an app writing
 * `<EmptyState>` must still get the framework's (stacksjs/stx#2927). The two
 * are different questions, and the file holding the tag is what separates them.
 *
 * A package may name its own roots in package.json, which is the only thing
 * that works for one shipping a flat, content-hashed dist where neither a
 * `components/` sibling nor a plain `Name.stx` exists:
 *
 *   { "stx": { "components": ["./src/ui", "./src/components"] } }
 *
 * Otherwise the conventional roots are tried, plus the directory holding the
 * file itself, which is what a flat package needs.
 */
export function packageComponentDirs(fromFile: string, projectRoot?: string): readonly string[] {
  const resolved = path.resolve(fromFile)
  const active = componentResolution.getStore()
  if (!active?.active) return readPackageComponentDirs(resolved, projectRoot)
  // Ownership depends on the referencing directory, not the name of its file.
  const key = `${projectRoot ? path.resolve(projectRoot) : ''}\0${path.dirname(resolved)}`
  const cached = active.directories.get(key)
  if (cached) return cached
  const directories = readPackageComponentDirs(resolved, projectRoot, active.packageRoots)
  active.directories.set(key, directories)
  return directories
}

function readPackageComponentDirs(fromFile: string, projectRoot?: string, packageRoots?: Map<string, readonly string[]>): readonly string[] {
  // Without a known project root, only node_modules identifies a dependency.
  if (!projectRoot && !fromFile.split(path.sep).includes('node_modules')) return []
  const pkg = owningPackageRoot(fromFile, projectRoot)
  if (!pkg) return []
  let roots = packageRoots?.get(pkg)
  if (!roots) {
    let declared: string[] = []
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')) as { stx?: { components?: unknown } }
      const listed = manifest.stx?.components
      if (Array.isArray(listed))
        declared = listed.filter((entry): entry is string => typeof entry === 'string')
    }
    catch {
      // An unreadable or malformed manifest means no declared roots.
    }
    roots = (declared.length ? declared : PACKAGE_COMPONENT_DIRS).map(entry => path.resolve(pkg, entry))
    packageRoots?.set(pkg, roots)
  }
  // The file's own directory is first for flat packages with sibling files.
  return [path.dirname(fromFile), ...roots]
}

/** The renderer and editor walk exactly the same ordered file candidates. */
export function* componentFileCandidates(name: string, fromFile: string, options: ComponentLookupOptions = {}, context?: ComponentLookupContext): Generator<string> {
  const names = variants(name)
  if (names[0].startsWith('./') || names[0].startsWith('../')) {
    yield path.resolve(path.dirname(fromFile), `${names[0]}.stx`)
    return
  }
  const files = [...new Set(names.map(base => `${base}.stx`))]
  const projectRoot = options.projectRoot || process.cwd()
  const directories = [
    // A tag inside a package is that package's question first; for a file in
    // the project this list is empty and the order below is unchanged.
    ...packageComponentDirs(fromFile, options.projectRoot),
    ...(context?.__originalFilePath ? [path.join(path.dirname(context.__originalFilePath), 'components')] : []),
    ...(options.componentsDir ? [options.componentsDir] : []),
    path.join(path.dirname(fromFile), 'components'),
    path.resolve(projectRoot, 'src/components'),
    path.resolve(projectRoot, 'components'),
    ...(options.pluginComponentDirs ?? []),
    ...(import.meta.dir ? [path.resolve(import.meta.dir, 'components')] : []),
  ]
  for (const directory of new Set(directories)) {
    for (const file of files)
      yield path.join(directory, file)
    try {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          for (const file of files)
            yield path.join(directory, entry.name, file)
        }
      }
    }
    catch {
      // Missing or unreadable directories are not component candidates.
    }
  }
}

/** Synchronous counterpart for TypeScript's synchronous language-service host. */
export function resolveComponentFileSync(name: string, fromFile: string, options: ComponentLookupOptions = {}, context?: ComponentLookupContext): string | null {
  const imported = importedComponentPath(name, context)
  if (imported !== undefined)
    return imported
  for (const candidate of componentFileCandidates(name, fromFile, options, context)) {
    try {
      if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile())
        return candidate
    }
    catch {
      // Match the renderer's non-throwing file-existence check.
    }
  }
  return null
}
