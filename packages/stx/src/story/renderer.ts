/**
 * STX Story - Component Renderer
 * Real component rendering using the STX process module
 */

import type { ServerStoryFile, StoryContext } from './types'
import fs from 'node:fs'
import { isUsableParamName } from '../safe-evaluator'
import { extractVariables } from '../utils'

const BLOCKED_STORY_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function assignSafeProps(target: Record<string, any>, props: Record<string, any> | undefined): void {
  if (!props || typeof props !== 'object' || Array.isArray(props))
    return
  for (const [key, value] of Object.entries(props)) {
    if (BLOCKED_STORY_PROP_KEYS.has(key) || !isUsableParamName(key))
      continue
    target[key] = value
  }
}

/**
 * Story render options
 */
export interface StoryRenderOptions {
  /** Props to pass to the component */
  props?: Record<string, any>
  /** Slots content */
  slots?: Record<string, string>
  /** Include global styles */
  includeStyles?: boolean
  /** Include Css CSS */
  includeCss?: boolean
}

/**
 * Story render result
 */
export interface StoryRenderResult {
  /** Rendered HTML */
  html: string
  /** CSS extracted from component */
  css: string
  /** JavaScript extracted from component */
  js: string
  /** Errors during rendering */
  errors: string[]
  /** Render duration in ms */
  duration: number
}

/**
 * Component cache for faster re-renders
 */
const componentCache = new Map<string, {
  content: string
  mtime: number
  analyzed: any
}>()

/**
 * Render a story component with props
 */
// eslint-disable-next-line pickier/no-unused-vars
export async function renderStoryComponent(
  ctx: StoryContext,
  componentPath: string,
  options: StoryRenderOptions = {},
): Promise<StoryRenderResult> {
  const startTime = performance.now()
  const errors: string[] = []

  try {
    // Check cache
    const stat = await fs.promises.stat(componentPath)
    const cached = componentCache.get(componentPath)

    let content: string
    if (cached && cached.mtime === stat.mtimeMs) {
      content = cached.content
    }
    else {
      content = await fs.promises.readFile(componentPath, 'utf-8')
      componentCache.set(componentPath, {
        content,
        mtime: stat.mtimeMs,
        analyzed: null,
      })
    }

    // Process the component using STX
    const { processDirectives } = await import('../process')

    // Build props context - extract from script first, then override with provided props
    const propsContext: Record<string, any> = {}

    // Extract variables from script tag to populate context
    const scriptContent = extractScripts(content)
    if (scriptContent) {
      try {
        await extractVariables(scriptContent, propsContext, componentPath)
      }
      catch (extractError) {
        // Log but continue - some scripts might have issues
        errors.push(`Warning: Could not extract script variables: ${extractError instanceof Error ? extractError.message : String(extractError)}`)
      }
    }

    // Override with provided props (these take precedence), accepting only
    // safe identifier keys so crafted prop names cannot inject code or mutate prototypes.
    assignSafeProps(propsContext, options.props)

    // Process the template
    const dependencies = new Set<string>()
    let html = await processDirectives(content, propsContext, componentPath, {}, dependencies)

    // Extract CSS
    const css = extractStyles(content)

    // Extract JS
    const js = extractScripts(content)

    // Strip script/style tags from HTML for clean preview
    html = stripTagsForPreview(html)

    // Inject props into rendered output
    html = injectPropsIntoHtml(html, propsContext)

    return {
      html,
      css,
      js,
      errors,
      duration: performance.now() - startTime,
    }
  }
  catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
    return {
      html: `<div class="stx-render-error">${escapeHtml(errors[0])}</div>`,
      css: '',
      js: '',
      errors,
      duration: performance.now() - startTime,
    }
  }
}

/**
 * Variant extracted from script (may have optional fields)
 */
interface ExtractedVariant {
  id: string
  title?: string
  state?: Record<string, any>
  source?: string
}

/**
 * Extract variants from script content
 */
async function extractVariantsFromScript(componentPath: string): Promise<ExtractedVariant[] | null> {
  try {
    const content = await fs.promises.readFile(componentPath, 'utf-8')
    const scriptContent = extractScripts(content)
    if (!scriptContent)
      return null

    // Extract the variants array from script
    const context: Record<string, any> = {}
    await extractVariables(scriptContent, context, componentPath)

    if (Array.isArray(context.variants)) {
      return context.variants
    }
    return null
  }
  catch {
    return null
  }
}

/**
 * Render a story variant
 */
export async function renderStoryVariant(
  ctx: StoryContext,
  story: ServerStoryFile,
  variantId: string,
  props?: Record<string, any>,
): Promise<StoryRenderResult> {
  // Try to get variants from story metadata first
  let variants: ExtractedVariant[] | undefined = story.story?.variants

  // If not available, try to extract from script content
  if (!variants) {
    const extractedVariants = await extractVariantsFromScript(story.path)
    if (extractedVariants) {
      variants = extractedVariants
    }
  }

  // If still no variants and variantId is default, just render the component
  if (!variants && variantId === 'default') {
    return renderStoryComponent(ctx, story.path, { props: props || {} })
  }

  // If no variants at all, render with provided props
  if (!variants) {
    return renderStoryComponent(ctx, story.path, { props: props || {} })
  }

  const variant = variants.find(v => v.id === variantId)

  // If variant not found but we have the default variant ID, just render the component
  if (!variant && variantId === 'default') {
    return renderStoryComponent(ctx, story.path, { props: props || {} })
  }

  if (!variant) {
    return {
      html: '<div class="stx-render-error">Variant not found</div>',
      css: '',
      js: '',
      errors: [`Variant '${variantId}' not found`],
      duration: 0,
    }
  }

  // Merge variant state with provided props
  const mergedProps = { ...variant.state, ...props }

  // If variant has source, render it directly
  if (variant.source) {
    return renderInlineTemplate(ctx, variant.source, mergedProps)
  }

  // Otherwise render the component file
  return renderStoryComponent(ctx, story.path, { props: mergedProps })
}

/**
 * Render an inline template string
 */
// eslint-disable-next-line pickier/no-unused-vars
export async function renderInlineTemplate(
  ctx: StoryContext,
  template: string,
  props: Record<string, any> = {},
): Promise<StoryRenderResult> {
  const startTime = performance.now()
  const errors: string[] = []

  try {
    const { processDirectives } = await import('../process')

    // Build context with safe identifier props only
    const context: Record<string, any> = {}
    assignSafeProps(context, props)

    // Extract variables from script tags
    const scriptContent = extractScripts(template)
    if (scriptContent) {
      try {
        await extractVariables(scriptContent, context, 'inline-template.stx')
      }
      catch {
        // Continue even if extraction fails
      }
    }

    const dependencies = new Set<string>()
    let html = await processDirectives(template, context, 'inline-template.stx', {}, dependencies)

    // Strip script/style tags from HTML for clean preview
    html = stripTagsForPreview(html)

    html = injectPropsIntoHtml(html, context)

    return {
      html,
      css: extractStyles(template),
      js: extractScripts(template),
      errors,
      duration: performance.now() - startTime,
    }
  }
  catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
    return {
      html: `<div class="stx-render-error">${escapeHtml(errors[0])}</div>`,
      css: '',
      js: '',
      errors,
      duration: performance.now() - startTime,
    }
  }
}

/**
 * Extract <style> content from template
 */
function extractStyles(content: string): string {
  const styles: string[] = []
  const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi

  let match = styleRegex.exec(content)
  while (match !== null) {
    styles.push(match[1].trim())
    match = styleRegex.exec(content)
  }

  return styles.join('\n')
}

/**
 * Strip <style> and <script> tags and HTML comments from content for clean preview
 */
function stripTagsForPreview(content: string): string {
  return content
    // Remove HTML comments (including story metadata comments)
    .replace(/<!--[\s\S]*?-->/g, '')
    // Remove style tags
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    // Remove script tags
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    // Clean up excessive whitespace but preserve structure
    .replace(/^\s*\n/gm, '')
    .trim()
}

/**
 * Extract <script> content from template
 */
function extractScripts(content: string): string {
  const scripts: string[] = []
  const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi

  let match = scriptRegex.exec(content)
  while (match !== null) {
    scripts.push(match[1].trim())
    match = scriptRegex.exec(content)
  }

  return scripts.join('\n')
}

/**
 * Inject props into HTML for client-side access
 */
function injectPropsIntoHtml(html: string, props: Record<string, any>): string {
  const propsScript = `<script>window.__stxProps = ${JSON.stringify(props)};</script>`
  return html + propsScript
}

/**
 * Escape HTML entities
 */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Clear the story component cache
 */
export function clearStoryCache(): void {
  componentCache.clear()
}

/**
 * Get cache statistics
 */
export function getCacheStats(): { size: number, entries: string[] } {
  return {
    size: componentCache.size,
    entries: Array.from(componentCache.keys()),
  }
}

/**
 * Preload components into cache
 */
export async function preloadComponents(paths: string[]): Promise<number> {
  let loaded = 0

  for (const componentPath of paths) {
    try {
      const stat = await fs.promises.stat(componentPath)
      const content = await fs.promises.readFile(componentPath, 'utf-8')

      componentCache.set(componentPath, {
        content,
        mtime: stat.mtimeMs,
        analyzed: null,
      })

      loaded++
    }
    catch {
      // Skip files that can't be read
    }
  }

  return loaded
}

/**
 * Generate preview HTML document
 */
export function generatePreviewDocument(
  result: StoryRenderResult,
  options: {
    title?: string
    theme?: 'light' | 'dark'
    background?: string
    cssCss?: string
  } = {},
): string {
  const { title = 'Preview', theme = 'light', background = '#ffffff', cssCss = '' } = options

  return `<!DOCTYPE html>
<html lang="en" class="${theme === 'dark' ? 'dark' : ''}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: ${background};
    }
    .stx-render-error {
      padding: 16px;
      background: #fee2e2;
      border: 1px solid #ef4444;
      border-radius: 4px;
      color: #dc2626;
      font-family: monospace;
      white-space: pre-wrap;
    }
    ${cssCss}
    ${result.css}
  </style>
</head>
<body>
  ${result.html}
  <script>
    ${result.js}
  </script>
</body>
</html>`
}
