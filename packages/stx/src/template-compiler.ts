/**
 * Template Compiler
 *
 * Pre-compiles .stx templates at build time by running the full processDirectives
 * pipeline with a recording context. Dynamic expressions that can't be evaluated
 * at build time are replaced with placeholder tokens.
 *
 * @module template-compiler
 */

import { scriptAttributes } from './script-attributes'
import path from 'node:path'
import { processDirectives } from './process'
import { defaultConfig, loadStxConfig } from './config'
import { extractVariables } from './variable-extractor'
import { createPlaceholder, resetPlaceholders, getPlaceholderRegistry, type PlaceholderMap } from './placeholder'
import { stripDocumentWrapper } from './app-shell'
import { createHash } from 'node:crypto'
import { collectBlockDeclarations } from './stx-virtual-ts'
import { extractPageResponseStatus } from './page-response'
import { pageCssFragment, pageHeadFragment } from './page-head'

/**
 * A pre-compiled template ready for serve-time hydration.
 */
export interface CompiledTemplate {
  /** The route this template serves */
  route: string
  /** Source file path */
  sourceFile: string
  /** Pre-rendered HTML (with placeholders for dynamic content) */
  html: string
  /** SPA fragment (main content only, no document wrapper) */
  fragment: string
  /** Map of placeholder tokens to their original expressions */
  placeholders: PlaceholderMap
  /** Whether this page has server scripts that need request-time execution */
  hasServerScripts: boolean
  /** Raw server script content (for serve-time execution) */
  serverScriptContent: string[]
  /** All file dependencies (for cache invalidation) */
  dependencies: string[]
  /** Content hash of the source file */
  contentHash: string
  /**
   * The status this page declared with `definePageMeta({ status })`.
   *
   * Static by nature — it is read out of the source, not decided per request —
   * so it is the right answer for a page that is always an error page and the
   * wrong one for a page that only sometimes is. A page in the second group
   * calls `notFound()` from `<script server>`, which the hydrator re-runs per
   * request and which wins over this.
   */
  status?: number
  /**
   * Streaming-SSR `@stream` inner templates captured at compile time (#1746):
   * boundary id → raw template, re-rendered per request with `$boundary` data.
   * Present only for pages using the `@stream` directive.
   */
  streamTemplates?: Record<string, string>
}

/**
 * Create a recording context proxy that tracks which variables were accessed
 * but had no value. These become placeholder candidates.
 */
function createRecordingContext(baseContext: Record<string, any> = {}): {
  context: Record<string, any>
  accessedKeys: Set<string>
} {
  const accessedKeys = new Set<string>()

  const context = new Proxy(baseContext, {
    get(target, prop: string) {
      if (prop in target) {
        return target[prop]
      }
      // Record the access — this key was requested but doesn't exist
      if (typeof prop === 'string' && !prop.startsWith('__')) {
        accessedKeys.add(prop)
      }
      return undefined
    },
    has(target, prop: string) {
      if (prop in target) return true
      if (typeof prop === 'string' && !prop.startsWith('__')) {
        accessedKeys.add(prop)
      }
      return false
    },
  })

  return { context, accessedKeys }
}

/**
 * Compile a single .stx template file.
 *
 * Runs the full processDirectives pipeline in build mode ('compile'),
 * producing pre-rendered HTML with placeholder tokens for dynamic content.
 *
 * @param filePath - Absolute path to the .stx file
 * @param route - The URL route this page serves (e.g. '/jobs')
 * @param options - Additional compilation options
 */
export async function compileTemplate(
  filePath: string,
  route: string,
  options: {
    configDir?: string
    componentsDir?: string
    partialsDir?: string
    layoutsDir?: string
    debug?: boolean
  } = {},
): Promise<CompiledTemplate> {
  const absolutePath = path.resolve(filePath)
  const content = await Bun.file(absolutePath).text()
  const contentHash = createHash('sha256').update(content).digest('hex').slice(0, 16)

  // Reset placeholder counter for deterministic output
  resetPlaceholders()

  // Load project config
  let projectConfig: Record<string, any> = {}
  try {
    projectConfig = await loadStxConfig(options.configDir)
  }
  catch {
    // No config file — use defaults
  }

  // Extract server scripts for serve-time execution
  const serverScriptContent: string[] = []
  const scriptRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let scriptMatch: RegExpExecArray | null
  while ((scriptMatch = scriptRegex.exec(content)) !== null) {
    const attrs = scriptMatch[1]
    if (scriptAttributes(attrs).has('server')) {
      serverScriptContent.push(scriptMatch[2])
    }
  }

  // Server scripts DO execute during compilation — the pipeline needs their
  // values to build the page's structure. Expressions that read what they
  // declare are emitted as placeholders and re-resolved per request; see below.
  /*
   * The names the server block declares, so an expression reading one becomes a
   * placeholder rather than a baked value (stacksjs/stx#1895).
   *
   * The server block still RUNS during compilation — loops and conditionals
   * need real values to produce the page's structure, and that is why the
   * comment below used to claim otherwise. What changes is that a `{{ }}`
   * reading one of these names is resolved per request by
   * `hydrateTemplateStream`, which re-runs the same block, instead of being
   * frozen at whatever the build happened to compute.
   */
  const serverDeclared = new Set(serverScriptContent.flatMap(code => collectBlockDeclarations(code)))

  const { context } = createRecordingContext({
    __filename: absolutePath,
    __dirname: path.dirname(absolutePath),
    __stx_serverDeclared: serverDeclared,
  })

  // Track dependencies
  const dependencies = new Set<string>()

  // Build the options for processDirectives
  const opts = {
    ...defaultConfig,
    ...projectConfig,
    ...options,
    buildMode: 'compile' as const,
    strict: false,
  }

  // Run the full pipeline in compile mode
  const html = await processDirectives(content, context, absolutePath, opts, dependencies)

  // Extract the SPA fragment (content inside <main> or the body without document wrapper)
  const fragment = pageHeadFragment(html) + pageCssFragment(html) + stripDocumentWrapper(html)

  // Build placeholder map from the registry (populated during processDirectives)
  // The registry stores each token → expression mapping when createPlaceholder() is called
  const placeholders = getPlaceholderRegistry()

  return {
    route,
    sourceFile: filePath,
    html,
    fragment,
    placeholders,
    hasServerScripts: serverScriptContent.length > 0,
    serverScriptContent,
    dependencies: Array.from(dependencies),
    contentHash,
    status: extractPageResponseStatus(content),
    // @stream inner templates captured during processDirectives (#1746) — so the
    // production server can re-render them per request with $boundary data.
    streamTemplates: context.__streamTemplates as Record<string, string> | undefined,
  }
}
