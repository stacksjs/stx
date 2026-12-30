/**
 * Per-page and per-group scoping for Crosswind / ts-css `content` glob scanning
 * during static builds (stacksjs/stx#2381).
 *
 * Scanning `config/css.ts` `content` globs into a single global class union and
 * injecting it into every rendered page breaks `<meta name="stx-css-group">`
 * isolation and bloats standalone pages (such as `login.html`) with unrelated
 * utilities and inline SVG icon masks.
 *
 * Instead, each statically rendered page receives candidate classes from:
 * 1. Its own template plus its transitive layout, partial, component, and
 *    client-script source graph (including files referenced inside build-time
 *    false `@if` branches).
 * 2. Unrendered dynamic routes (without `getStaticPaths`) scoped strictly to
 *    their matching `<meta name="stx-css-group">` (or matching layout when
 *    ungrouped).
 * 3. Only when a project uses NO `<meta name="stx-css-group">` boundaries at
 *    all and has unrendered dynamic routes, remaining unclaimed `content`-glob
 *    files (for example a layout used only by a dynamic route) join the
 *    ungrouped build so `#2369` keeps working without leaking across pages or
 *    groups.
 *
 * @module ssg-css-scope
 */

import fs from 'node:fs'
import path from 'node:path'
import type { CssContentGlobIndex } from './dev-server/ts-css'
import { tagAttributes } from './document-tags'
import { extractPageMetaFromSource } from './page-meta'

export interface SsgCssScopeRoute {
  filePath: string
  isDynamic: boolean
}

export interface SsgCssScopeOptions {
  projectRoot: string
  pagesDir: string
  outputDir?: string
  layoutsDir?: string
  partialsDir?: string
  componentsDir?: string
  defaultLayout?: string
  contentIndex: CssContentGlobIndex
  routes: readonly SsgCssScopeRoute[]
  renderedRouteFiles: ReadonlySet<string>
}

export interface ScopedPageCssClasses {
  /** Sorted candidate utility classes scoped to this page. */
  classes: string[]
  /** Absolute source file paths that contributed classes to this page. */
  files: string[]
}

export interface SsgCssScope {
  /** True when any rendered page or matched layout declares `<meta name="stx-css-group">`. */
  readonly hasNamedGroups: boolean
  /**
   * Digest of unrendered dynamic routes / unclaimed files and group topology
   * for build-cache invalidation. Changes to a rendered page invalidate that
   * page via its own dependency list instead of busting the whole build cache.
   */
  readonly unrenderedFingerprint: string
  /** Resolve candidate utility classes for a rendered page. */
  resolveForPage: (
    routeFilePath: string,
    runtimeDependencies?: Iterable<string>,
    renderedGroup?: string,
  ) => Promise<ScopedPageCssClasses>
}

const TEMPLATE_EXTS = new Set(['.stx', '.html', '.htm'])
const SCRIPT_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts'])
const EXTENDS_RE = /@extends\s*\(\s*['"]([^'"]+)['"]\s*\)/g
const INCLUDE_SINGLE_RE = /@(?:include|includeIf|component)\s*\(\s*['"]([^'"]+)['"]/g
const INCLUDE_COND_RE = /@(?:includeWhen|includeUnless)\s*\([^,]+,\s*['"]([^'"]+)['"]/g
const INCLUDE_FIRST_RE = /@includeFirst\s*\(\s*\[([^\]]+)\]/g
const QUOTED_LITERAL_RE = /['"]([^'"]+)['"]/g
const PASCAL_TAG_RE = /<([A-Z][A-Za-z0-9_-]*)(?=[\s/>])/g
const RELATIVE_IMPORT_RE = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]|import\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g
const META_GROUP_TAG_RE = /<meta\b[^>]*stx-css-group[^>]*>/gi
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g

function normalizeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
}

function toKebabCase(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile()
  }
  catch {
    return false
  }
}

function isInsideDir(filePath: string, dirPath: string): boolean {
  const rel = path.relative(dirPath, filePath)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function extractDirectCssGroup(source: string): string | null {
  if (!source.includes('stx-css-group'))
    return null
  const stripped = source.replace(HTML_COMMENT_RE, '')
  META_GROUP_TAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = META_GROUP_TAG_RE.exec(stripped)) !== null) {
    const attrs = tagAttributes(match[0])
    if (attrs.name?.toLowerCase() === 'stx-css-group') {
      const content = attrs.content?.trim()
      if (content)
        return content
    }
  }
  return null
}

function resolveWithExtensions(basePath: string, extensions: readonly string[]): string | null {
  if (isFile(basePath))
    return path.resolve(basePath)
  for (const ext of extensions) {
    const withExt = `${basePath}${ext}`
    if (isFile(withExt))
      return path.resolve(withExt)
  }
  for (const ext of extensions) {
    const indexCandidate = path.join(basePath, `index${ext}`)
    if (isFile(indexCandidate))
      return path.resolve(indexCandidate)
  }
  return null
}

function uniqueDirs(projectRoot: string, candidates: Array<string | undefined>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of candidates) {
    if (!raw)
      continue
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(projectRoot, raw)
    if (seen.has(abs))
      continue
    seen.add(abs)
    try {
      if (fs.statSync(abs).isDirectory())
        out.push(abs)
    }
    catch {}
  }
  return out
}

interface StaticFileInspection {
  refs: string[]
  layoutPath: string | null
  directGroup: string | null
}

export function createSsgCssScope(options: SsgCssScopeOptions): SsgCssScope {
  const projectRoot = path.resolve(options.projectRoot)
  const pagesDir = path.isAbsolute(options.pagesDir)
    ? path.resolve(options.pagesDir)
    : path.resolve(projectRoot, options.pagesDir)
  const outputDir = options.outputDir
    ? (path.isAbsolute(options.outputDir) ? path.resolve(options.outputDir) : path.resolve(projectRoot, options.outputDir))
    : null
  const { contentIndex } = options

  const layoutDirs = uniqueDirs(projectRoot, [
    options.layoutsDir,
    path.join(pagesDir, 'layouts'),
    path.join(projectRoot, 'resources/layouts'),
    path.join(projectRoot, 'layouts'),
    options.partialsDir ? path.join(path.resolve(projectRoot, options.partialsDir), 'layouts') : undefined,
  ])
  const partialDirs = uniqueDirs(projectRoot, [
    options.partialsDir,
    path.join(pagesDir, 'partials'),
    path.join(projectRoot, 'resources/partials'),
    path.join(projectRoot, 'partials'),
    pagesDir,
  ])
  const componentDirs = uniqueDirs(projectRoot, [
    options.componentsDir,
    path.join(pagesDir, 'components'),
    path.join(projectRoot, 'resources/components'),
    path.join(projectRoot, 'components'),
  ])

  // Build deterministic single-target lookup table for local project components.
  // Exact name / kebab-case matches at shallower paths win first so an unrelated
  // component in another directory is never pulled in by accident.
  const componentLookup = new Map<string, string>()
  const registerComponentFile = (absFile: string, baseDir: string): void => {
    const ext = path.extname(absFile).toLowerCase()
    if (ext !== '.stx')
      return
    const rel = path.relative(baseDir, absFile)
    const noExt = rel.slice(0, -ext.length)
    const parsed = path.parse(noExt)
    const baseName = parsed.base.toLowerCase() === 'index' && parsed.dir
      ? path.basename(parsed.dir)
      : parsed.base
    const keys = [
      baseName,
      baseName.toLowerCase(),
      toKebabCase(baseName),
      normalizeKey(baseName),
    ]
    for (const key of keys) {
      if (key && !componentLookup.has(key))
        componentLookup.set(key, absFile)
    }
  }

  for (const dir of componentDirs) {
    const candidates = contentIndex.files
      .filter(file => isInsideDir(file, dir) && file.endsWith('.stx'))
      .sort((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b))
    for (const file of candidates)
      registerComponentFile(file, dir)
    // Also index components inside `dir` even if `content` globs omitted them
    try {
      for (const rel of new Bun.Glob('**/*.stx').scanSync({ cwd: dir, onlyFiles: true })) {
        const abs = path.resolve(dir, rel)
        if (!contentIndex.isExcluded(abs))
          registerComponentFile(abs, dir)
      }
    }
    catch {}
  }

  const isTrackableProjectFile = (filePath: string): boolean => {
    const abs = path.resolve(filePath)
    if (contentIndex.isExcluded(abs))
      return false
    if (abs.includes(`${path.sep}node_modules${path.sep}`) || abs.includes(`${path.sep}.git${path.sep}`))
      return false
    if (outputDir && (abs === outputDir || isInsideDir(abs, outputDir)))
      return false
    return contentIndex.fileSet.has(abs) || isInsideDir(abs, projectRoot)
  }

  const resolveLayoutName = (layoutName: string, fromFile: string): string | null => {
    const trimmed = layoutName.trim()
    if (!trimmed)
      return null
    const slashName = trimmed.replace(/\.stx$/i, '').replaceAll('.', '/')
    const rawName = trimmed.replace(/\.stx$/i, '')
    const candidates: string[] = []
    if (path.isAbsolute(trimmed)) {
      candidates.push(trimmed)
    }
    else {
      candidates.push(path.resolve(path.dirname(fromFile), rawName))
      for (const dir of layoutDirs) {
        candidates.push(path.join(dir, rawName))
        if (slashName !== rawName)
          candidates.push(path.join(dir, slashName))
        // Allow `@extends('layouts/app')` when `dir` already ends with `/layouts`
        const strippedLayouts = rawName.replace(/^layouts\//, '')
        if (strippedLayouts !== rawName)
          candidates.push(path.join(dir, strippedLayouts))
      }
      candidates.push(path.resolve(projectRoot, rawName))
      candidates.push(path.resolve(projectRoot, 'resources', rawName))
    }
    for (const candidate of candidates) {
      const resolved = resolveWithExtensions(candidate, ['.stx', '.html'])
      if (resolved && isTrackableProjectFile(resolved))
        return resolved
    }
    return null
  }

  const resolveAutoLayout = (fromFile: string): string | null => {
    if (!isInsideDir(fromFile, pagesDir))
      return null
    let current = path.dirname(fromFile)
    while (true) {
      const candidate = path.join(current, '_layout.stx')
      if (candidate !== fromFile && isFile(candidate) && isTrackableProjectFile(candidate))
        return path.resolve(candidate)
      if (current === pagesDir)
        break
      const parent = path.dirname(current)
      if (parent === current)
        break
      current = parent
    }
    if (options.defaultLayout)
      return resolveLayoutName(options.defaultLayout, fromFile)
    return null
  }

  const resolvePartialName = (partialName: string, fromFile: string): string | null => {
    const trimmed = partialName.trim()
    if (!trimmed)
      return null
    const rawName = trimmed.replace(/\.stx$/i, '')
    const slashName = rawName.replaceAll('.', '/')
    const candidates: string[] = [
      path.resolve(path.dirname(fromFile), rawName),
    ]
    for (const dir of [...partialDirs, ...componentDirs]) {
      candidates.push(path.join(dir, rawName))
      if (slashName !== rawName)
        candidates.push(path.join(dir, slashName))
      const stripped = rawName.replace(/^(?:partials|components)\//, '')
      if (stripped !== rawName)
        candidates.push(path.join(dir, stripped))
    }
    candidates.push(path.resolve(projectRoot, rawName))
    candidates.push(path.resolve(projectRoot, 'resources', rawName))
    for (const candidate of candidates) {
      const resolved = resolveWithExtensions(candidate, ['.stx', '.html'])
      if (resolved && isTrackableProjectFile(resolved))
        return resolved
    }
    return null
  }

  const resolveRelativeImport = (specifier: string, fromFile: string): string | null => {
    const base = path.resolve(path.dirname(fromFile), specifier)
    const resolved = resolveWithExtensions(base, ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.stx'])
    if (resolved && isTrackableProjectFile(resolved))
      return resolved
    return null
  }

  const sourceCache = new Map<string, string | null>()
  const readSource = (filePath: string): string | null => {
    const abs = path.resolve(filePath)
    if (sourceCache.has(abs))
      return sourceCache.get(abs)!
    try {
      const stat = fs.statSync(abs)
      if (!stat.isFile() || stat.size === 0 || stat.size > 2 * 1024 * 1024) {
        sourceCache.set(abs, null)
        return null
      }
      const text = fs.readFileSync(abs, 'utf8')
      sourceCache.set(abs, text)
      return text
    }
    catch {
      sourceCache.set(abs, null)
      return null
    }
  }

  const inspectionCache = new Map<string, StaticFileInspection>()
  const inspectFile = (filePath: string): StaticFileInspection => {
    const abs = path.resolve(filePath)
    const cached = inspectionCache.get(abs)
    if (cached)
      return cached

    const ext = path.extname(abs).toLowerCase()
    const source = readSource(abs)
    if (!source) {
      const empty: StaticFileInspection = { refs: [], layoutPath: null, directGroup: null }
      inspectionCache.set(abs, empty)
      return empty
    }

    const refs = new Set<string>()
    let layoutPath: string | null = null
    let directGroup: string | null = null

    if (TEMPLATE_EXTS.has(ext)) {
      directGroup = extractDirectCssGroup(source)

      // 1. Explicit @extends('...') or definePageMeta({ layout: '...' })
      EXTENDS_RE.lastIndex = 0
      let extMatch: RegExpExecArray | null
      while ((extMatch = EXTENDS_RE.exec(source)) !== null) {
        const resolved = resolveLayoutName(extMatch[1]!, abs)
        if (resolved) {
          layoutPath ??= resolved
          refs.add(resolved)
        }
      }

      if (!layoutPath && source.includes('definePageMeta')) {
        const meta = extractPageMetaFromSource(source)
        if (typeof meta?.layout === 'string' && meta.layout.trim()) {
          const resolved = resolveLayoutName(meta.layout, abs)
          if (resolved) {
            layoutPath = resolved
            refs.add(resolved)
          }
        }
        else if (meta?.layout === false) {
          layoutPath = null
        }
      }

      // Check auto-layout (_layout.stx or defaultLayout) only for page templates
      // that did not declare an explicit layout or `layout: false`.
      if (!layoutPath && isInsideDir(abs, pagesDir) && !path.basename(abs).startsWith('_')) {
        const hasDisabledLayout = source.includes('definePageMeta') && extractPageMetaFromSource(source)?.layout === false
        const isStandaloneDoc = /<!doctype\s+html|<html\b/i.test(source)
        if (!hasDisabledLayout && !isStandaloneDoc) {
          const autoLayout = resolveAutoLayout(abs)
          if (autoLayout) {
            layoutPath = autoLayout
            refs.add(autoLayout)
          }
        }
      }

      // 2. @include / @includeIf / @includeWhen / @includeUnless / @includeFirst / @component
      for (const re of [INCLUDE_SINGLE_RE, INCLUDE_COND_RE]) {
        re.lastIndex = 0
        let incMatch: RegExpExecArray | null
        while ((incMatch = re.exec(source)) !== null) {
          const resolved = resolvePartialName(incMatch[1]!, abs)
          if (resolved)
            refs.add(resolved)
        }
      }
      INCLUDE_FIRST_RE.lastIndex = 0
      let firstMatch: RegExpExecArray | null
      while ((firstMatch = INCLUDE_FIRST_RE.exec(source)) !== null) {
        QUOTED_LITERAL_RE.lastIndex = 0
        let qMatch: RegExpExecArray | null
        while ((qMatch = QUOTED_LITERAL_RE.exec(firstMatch[1]!)) !== null) {
          const resolved = resolvePartialName(qMatch[1]!, abs)
          if (resolved)
            refs.add(resolved)
        }
      }

      // 3. Local <PascalCase> component tags
      if (componentLookup.size > 0) {
        const stripped = source.replace(HTML_COMMENT_RE, '')
        PASCAL_TAG_RE.lastIndex = 0
        let tagMatch: RegExpExecArray | null
        while ((tagMatch = PASCAL_TAG_RE.exec(stripped)) !== null) {
          const tag = tagMatch[1]!
          const target = componentLookup.get(tag)
            ?? componentLookup.get(tag.toLowerCase())
            ?? componentLookup.get(toKebabCase(tag))
            ?? componentLookup.get(normalizeKey(tag))
          if (target && isTrackableProjectFile(target))
            refs.add(target)
        }
      }

      // 4. Relative imports in <script> blocks
      if (source.includes('<script')) {
        RELATIVE_IMPORT_RE.lastIndex = 0
        let impMatch: RegExpExecArray | null
        while ((impMatch = RELATIVE_IMPORT_RE.exec(source)) !== null) {
          const spec = impMatch[1] ?? impMatch[2]
          if (!spec)
            continue
          const resolved = resolveRelativeImport(spec, abs)
          if (resolved)
            refs.add(resolved)
        }
      }
    }
    else if (SCRIPT_EXTS.has(ext)) {
      RELATIVE_IMPORT_RE.lastIndex = 0
      let impMatch: RegExpExecArray | null
      while ((impMatch = RELATIVE_IMPORT_RE.exec(source)) !== null) {
        const spec = impMatch[1] ?? impMatch[2]
        if (!spec)
          continue
        const resolved = resolveRelativeImport(spec, abs)
        if (resolved)
          refs.add(resolved)
      }
    }

    const inspection: StaticFileInspection = {
      refs: [...refs],
      layoutPath,
      directGroup,
    }
    inspectionCache.set(abs, inspection)
    return inspection
  }

  const collectGraph = (entries: Iterable<string>): Set<string> => {
    const visited = new Set<string>()
    const queue: string[] = []
    for (const entry of entries) {
      const abs = path.resolve(entry)
      if (visited.has(abs) || !isTrackableProjectFile(abs))
        continue
      visited.add(abs)
      queue.push(abs)
    }
    while (queue.length > 0) {
      const current = queue.shift()!
      const info = inspectFile(current)
      for (const ref of info.refs) {
        if (!visited.has(ref) && isTrackableProjectFile(ref)) {
          visited.add(ref)
          queue.push(ref)
        }
      }
    }
    return visited
  }

  const resolveStaticGroup = (entryFile: string): string => {
    const visited = new Set<string>()
    const queue = [path.resolve(entryFile)]
    while (queue.length > 0) {
      const current = queue.shift()!
      if (visited.has(current))
        continue
      visited.add(current)
      const info = inspectFile(current)
      if (info.directGroup)
        return info.directGroup
      if (info.layoutPath && !visited.has(info.layoutPath))
        queue.push(info.layoutPath)
      // Also check direct refs (e.g. a shared head partial declaring stx-css-group)
      for (const ref of info.refs) {
        if (!visited.has(ref) && TEMPLATE_EXTS.has(path.extname(ref).toLowerCase()))
          queue.push(ref)
      }
    }
    return ''
  }

  const renderedAbsFiles = new Set<string>([...options.renderedRouteFiles].map(file => path.resolve(file)))
  const claimedFiles = new Set<string>()
  let hasNamedGroups = false

  for (const routeFile of renderedAbsFiles) {
    const graph = collectGraph([routeFile])
    for (const file of graph)
      claimedFiles.add(file)
    if (resolveStaticGroup(routeFile))
      hasNamedGroups = true
  }

  // Also detect named groups declared in any matched layout/template file
  if (!hasNamedGroups) {
    for (const file of contentIndex.files) {
      if (TEMPLATE_EXTS.has(path.extname(file).toLowerCase()) && inspectFile(file).directGroup) {
        hasNamedGroups = true
        break
      }
    }
  }

  const dynamicFilesByGroup = new Map<string, Set<string>>()
  const dynamicFilesByLayout = new Map<string, Set<string>>()
  const ungroupedFallbackFiles = new Set<string>()
  const unrenderedDynamicRoutes = options.routes.filter(
    route => route.isDynamic && !renderedAbsFiles.has(path.resolve(route.filePath)),
  )

  const addAll = (map: Map<string, Set<string>>, key: string, files: Iterable<string>): void => {
    let bucket = map.get(key)
    if (!bucket) {
      bucket = new Set<string>()
      map.set(key, bucket)
    }
    for (const file of files)
      bucket.add(file)
  }

  const dynamicVisitedFiles = new Set<string>()
  for (const dyn of unrenderedDynamicRoutes) {
    const dynAbs = path.resolve(dyn.filePath)
    if (contentIndex.isExcluded(dynAbs))
      continue
    const graph = collectGraph([dynAbs])
    for (const file of graph)
      dynamicVisitedFiles.add(file)

    const group = resolveStaticGroup(dynAbs)
    const layout = inspectFile(dynAbs).layoutPath
    if (group) {
      addAll(dynamicFilesByGroup, group, graph)
    }
    else if (layout) {
      addAll(dynamicFilesByLayout, layout, graph)
      if (!hasNamedGroups) {
        for (const file of graph)
          ungroupedFallbackFiles.add(file)
      }
    }
    else if (!hasNamedGroups) {
      for (const file of graph)
        ungroupedFallbackFiles.add(file)
    }
  }

  // Remaining unclaimed content-glob files (neither part of any rendered page's
  // graph nor an unrendered dynamic route's graph):
  // - If an unclaimed file explicitly declares a named group (for example a
  //   group-specific layout), scope it strictly to that group.
  // - Only when the project has NO `<meta name="stx-css-group">` boundaries
  //   AND has unrendered dynamic routes (#2369 statushq pattern), attach
  //   unclaimed non-rendered content files to the ungrouped fallback so layouts
  //   used solely by dynamic routes still receive CSS rules.
  for (const file of contentIndex.files) {
    if (claimedFiles.has(file) || dynamicVisitedFiles.has(file))
      continue
    const group = TEMPLATE_EXTS.has(path.extname(file).toLowerCase()) ? resolveStaticGroup(file) : ''
    if (group) {
      if (dynamicFilesByGroup.has(group))
        addAll(dynamicFilesByGroup, group, [file])
    }
    else if (!hasNamedGroups && unrenderedDynamicRoutes.length > 0) {
      ungroupedFallbackFiles.add(file)
    }
  }

  // Compute cache-salt fingerprint for unrendered files and group topology.
  const unrenderedFiles = new Set<string>(ungroupedFallbackFiles)
  for (const bucket of dynamicFilesByGroup.values()) {
    for (const file of bucket)
      unrenderedFiles.add(file)
  }
  for (const bucket of dynamicFilesByLayout.values()) {
    for (const file of bucket)
      unrenderedFiles.add(file)
  }
  const unrenderedClassesDigest = contentIndex.fingerprintFiles(unrenderedFiles)
  const unrenderedFingerprint = [
    hasNamedGroups ? 'g1' : 'g0',
    unrenderedClassesDigest,
  ].filter(Boolean).join(':')

  const resolveForPage = async (
    routeFilePath: string,
    runtimeDependencies?: Iterable<string>,
    renderedGroup?: string,
  ): Promise<ScopedPageCssClasses> => {
    const entryFiles: string[] = [path.resolve(routeFilePath)]
    if (runtimeDependencies) {
      for (const dep of runtimeDependencies)
        entryFiles.push(path.resolve(dep))
    }

    const pageFiles = collectGraph(entryFiles)
    const group = renderedGroup !== undefined ? renderedGroup.trim() : resolveStaticGroup(routeFilePath)
    const layout = inspectFile(routeFilePath).layoutPath

    if (group) {
      const groupDynamic = dynamicFilesByGroup.get(group)
      if (groupDynamic) {
        for (const file of groupDynamic)
          pageFiles.add(file)
      }
    }
    else {
      if (layout) {
        const layoutDynamic = dynamicFilesByLayout.get(layout)
        if (layoutDynamic) {
          for (const file of layoutDynamic)
            pageFiles.add(file)
        }
      }
      if (!hasNamedGroups) {
        for (const file of ungroupedFallbackFiles)
          pageFiles.add(file)
      }
    }

    const sortedFiles = [...pageFiles].sort()
    const classSet = new Set<string>()
    for (const file of sortedFiles) {
      const classes = await contentIndex.scanFile(file)
      for (const cls of classes)
        classSet.add(cls)
    }

    return {
      classes: [...classSet].sort(),
      files: sortedFiles,
    }
  }

  return {
    hasNamedGroups,
    unrenderedFingerprint,
    resolveForPage,
  }
}
