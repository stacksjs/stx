/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * App Shell Module (Phase 3c)
 *
 * Provides single-shell architecture for stx applications.
 * One `app.stx` shell wraps all pages — its `<slot />` is the page injection point.
 *
 * - Direct requests: full shell + page content pre-rendered into `<slot />`
 * - SPA navigation (`X-STX-Router: true`): page fragment only (no shell wrapper)
 *
 * @module app-shell
 */

import { findSfcTemplateBlock } from './sfc-template'
import { bodyCloseIndex } from './document-tags'
import type { StxOptions } from './types'
import path from 'node:path'
import { classifyAllScripts } from './script-classifier'
import { startsDocument } from './document-shell'
import { findContainerRegion } from './fragment-container'
import type { ContainerRegion } from './fragment-container'
import { matchScriptElement, scanAtElementPosition } from './html-masking'
import { BEFORE_RUNTIME_SCRIPT_MARKER } from './head-injection'
import { isDevelopment } from './env'
import { isSpaNavRequest } from './spa-nav'
import { pageCssFragment, pageHeadFragment } from './page-head'
export { extractLayoutMetadata, HAVE_LAYOUT_GROUP_HEADER, HAVE_LAYOUT_HEADER, layoutChanges, layoutTheRouterHas } from 'stx-router/layout-metadata'
export type { LayoutMetadata } from 'stx-router/layout-metadata'

// Marker comment carrying page-authored head tags (base64) through a
// stripped fragment so composeShellWithPage can hoist them (#1756)
const PAGE_HEAD_MARKER = 'stx-page-head:'
const PAGE_HEAD_MARKER_RE = /<!--stx-page-head:([A-Za-z0-9+/=]+)-->\n?/

// Cache router script at module level (loaded once), per variant: the shipped
// script has its debug logging stripped, and development keeps it so the
// router's own trace is still there to read. Same split as the signals runtime
// (generateSignalsRuntime vs generateSignalsRuntimeDev).
const _cachedRouterScripts: Record<'dev' | 'prod', string | null> = { dev: null, prod: null }
function getRouterScriptCached(): string {
  const variant = isDevelopment() ? 'dev' : 'prod'
  const cached = _cachedRouterScripts[variant]
  if (cached !== null) return cached
  try {
    const router = require('stx-router')
    const generate = variant === 'dev' && typeof router.getRouterScriptDev === 'function'
      ? router.getRouterScriptDev
      : router.getRouterScript
    _cachedRouterScripts[variant] = `<script>${generate()}</script>`
  }
  catch {
    _cachedRouterScripts[variant] = ''
  }
  return _cachedRouterScripts[variant] as string
}

/**
 * Processed shell ready for page injection
 */
export interface ProcessedShell {
  /** The processed shell HTML with a placeholder where page content goes */
  beforeSlot: string
  afterSlot: string
  /** Shell file path */
  filePath: string
  /** Shell's own scripts (to avoid re-injecting on SPA navigation) */
  shellScripts: string[]
  /** Shell's own styles */
  shellStyles: string[]
}

/**
 * Detect an app shell file in the given directory.
 *
 * @deprecated Use `layouts/default.stx` instead. The framework now auto-generates
 * the document shell from `stx.config.ts` `app.head` configuration.
 * The app.stx shell pattern is kept for backwards compatibility.
 *
 * Checks for `app.stx` in the project root (or configured shell path).
 * Returns the absolute path if found, null otherwise.
 */
export async function detectShell(appDir: string, shellConfig?: string | false): Promise<string | null> {
  // Explicitly disabled
  if (shellConfig === false) {
    return null
  }

  // Explicit shell path
  if (shellConfig && typeof shellConfig === 'string') {
    const shellPath = path.resolve(appDir, shellConfig)
    if (await Bun.file(shellPath).exists()) {
      return shellPath
    }
    return null
  }

  // Auto-detect: check for app.stx in project root
  const defaultShellPath = path.join(appDir, 'app.stx')
  if (await Bun.file(defaultShellPath).exists()) {
    return defaultShellPath
  }

  return null
}

/**
 * Process the app shell template and split it at the `<slot />` injection point.
 *
 * The shell is processed through `processDirectives()` with a placeholder
 * for the slot, then split into before/after parts for fast page composition.
 */
export async function processShell(
  shellPath: string,
  options: StxOptions,
): Promise<ProcessedShell | null> {
  try {
    const content = await Bun.file(shellPath).text()

    // Extract <template> block if SFC format
    let shellTemplate = content
    // The bare wrapper only: a slot or loop <template> inside the shell is its content (see sfc-template.ts).
    const sfcTemplate = findSfcTemplateBlock(content)
    if (sfcTemplate) {
      shellTemplate = sfcTemplate.content.trim()
    }

    // Classify shell scripts using the unified classifier
    const classified = classifyAllScripts(content)

    // Shell scripts that persist across navigations (client + signals, not server)
    const shellScripts = [
      ...classified.client.map(s => s.fullTag),
      ...classified.signals.map(s => s.fullTag),
    ]

    // Extract shell styles
    const shellStyles: string[] = []
    const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi
    let styleMatch: RegExpExecArray | null
    while ((styleMatch = styleRegex.exec(content)) !== null) {
      shellStyles.push(styleMatch[0])
    }

    // Remove server and client scripts from template, keep signals scripts
    // so processDirectives can handle them (signals runtime injection, setup functions)
    let cleanTemplate = shellTemplate
    for (const s of classified.server) {
      cleanTemplate = cleanTemplate.replace(s.fullTag, '')
    }
    for (const s of classified.client) {
      cleanTemplate = cleanTemplate.replace(s.fullTag, '')
    }
    // Remove styles from template (re-injected in shell composition)
    cleanTemplate = cleanTemplate.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')

    // Replace <slot /> or <slot></slot> with a unique placeholder
    const SLOT_PLACEHOLDER = '<!--__STX_PAGE_SLOT__-->'
    cleanTemplate = cleanTemplate
      .replace(/<slot\s*\/>/gi, SLOT_PLACEHOLDER)
      .replace(/<slot\s*>\s*<\/slot>/gi, SLOT_PLACEHOLDER)

    if (!cleanTemplate.includes(SLOT_PLACEHOLDER)) {
      console.warn(`[stx] Shell ${shellPath} has no <slot /> — pages won't be injected`)
      return null
    }

    // Process shell directives (server-side evaluation of @if, expressions, etc.)
    const { processDirectives, extractVariables, defaultConfig, loadStxConfig } = await import('./')
    const projectConfig = await loadStxConfig()

    const shellContext: Record<string, any> = {
      __filename: shellPath,
      __dirname: path.dirname(shellPath),
    }

    // Execute server scripts for shell context
    for (const script of shellScripts) {
      const scriptContent = script.match(/<script\b[^>]*>([\s\S]*?)<\/script>/i)
      if (scriptContent && !script.includes('client') && !script.includes('type="module"')) {
        await extractVariables(scriptContent[1], shellContext, shellPath)
      }
    }

    const processedShell = await processDirectives(
      cleanTemplate,
      shellContext,
      shellPath,
      { ...defaultConfig, ...projectConfig, ...options },
      new Set<string>(),
    )

    // Split at the slot placeholder
    const slotIndex = processedShell.indexOf(SLOT_PLACEHOLDER)
    if (slotIndex === -1) {
      console.warn(`[stx] Shell slot placeholder lost during processing`)
      return null
    }

    return {
      beforeSlot: processedShell.substring(0, slotIndex),
      afterSlot: processedShell.substring(slotIndex + SLOT_PLACEHOLDER.length),
      filePath: shellPath,
      shellScripts,
      shellStyles,
    }
  }
  catch (error) {
    console.error(`[stx] Error processing shell ${shellPath}:`, error)
    return null
  }
}

/**
 * Compose a full page by injecting page content into the processed shell.
 *
 * Wraps the page content in a document structure with the shell's layout,
 * shell scripts, shell styles, and the router.
 */
export function composeShellWithPage(
  shell: ProcessedShell,
  pageContent: string,
  pageTitle?: string,
): string {
  // Hoist page-authored head tags carried through the fragment by
  // stripDocumentWrapper({ preserveHead: true }) — see #1756. A page <title>
  // wins over the default; remaining tags (meta/link) join the shell head.
  let hoistedTitle: string | undefined
  let hoistedHead = ''
  const markerMatch = pageContent.match(PAGE_HEAD_MARKER_RE)
  if (markerMatch) {
    pageContent = pageContent.replace(markerMatch[0], '')
    try {
      const tags = Buffer.from(markerMatch[1], 'base64').toString('utf8')
      const titleMatch = tags.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
      if (titleMatch)
        hoistedTitle = titleMatch[1].trim()
      hoistedHead = tags.replace(/<title[^>]*>[\s\S]*?<\/title>/i, '').trim()
    }
    catch {
      // malformed marker — ignore and fall through to defaults
    }
  }

  const title = pageTitle || hoistedTitle || 'stx App'

  // Router script (cached at module level)
  const routerScript = getRouterScriptCached()

  // Configure router to use data-stx-content as the swap container
  const routerConfig = `<script>window.__stxRouterConfig={container:'[data-stx-content]'};</script>`

  // Build the full HTML document
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
${hoistedHead ? `  ${hoistedHead}\n` : ''}  ${shell.shellStyles.join('\n  ')}
</head>
<body>
${shell.beforeSlot}
<div data-stx-content>${pageContent}</div>
${shell.afterSlot}
${shell.shellScripts.filter(s => !s.includes('server')).join('\n')}
${routerConfig}
${routerScript}
</body>
</html>`

  return html
}


/**
 * Strip document wrapper (DOCTYPE, html, head, body) from page content,
 * returning just the body content as a fragment.
 *
 * If the content has no document wrapper, it's returned as-is.
 *
 * Preserves:
 * - `<script>` tags from `<body>` (page scripts)
 * - `<style>` tags from `<head>` (page styles, moved to fragment)
 * - Body content
 *
 * Strips:
 * - `<!DOCTYPE>`, `<html>`, `<head>`, `<body>` wrappers
 * - `<meta>`, `<title>`, `<link>` tags from `<head>` — unless
 *   `preserveHead` is set, which carries them through the fragment as an
 *   inert marker comment for `composeShellWithPage` to hoist (#1756)
 */
export function stripDocumentWrapper(html: string, options: { preserveHead?: boolean } = {}): string {
  const trimmed = html.trim()

  // No document wrapper — already a fragment
  if (!startsDocument(trimmed)) {
    return html
  }

  // Extract <style> tags from <head> (page-specific styles to preserve)
  const headStyles: string[] = []
  const headMatch = trimmed.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)
  if (headMatch) {
    const headContent = headMatch[1]
    const styleRegex = /<style\b[^>]*>[\s\S]*?<\/style>/gi
    let m: RegExpExecArray | null
    while ((m = styleRegex.exec(headContent)) !== null) {
      headStyles.push(m[0])
    }
    const dataTag = headContent.match(/<script\b[^>]*data-stx-server-data[^>]*>[\s\S]*?<\/script>/i)
    if (dataTag) headStyles.push(dataTag[0])
    const clientPayload = headContent.match(/<script\b[^>]*data-stx-client-payload[^>]*>[\s\S]*?<\/script>/i)
    if (clientPayload) headStyles.push(clientPayload[0])
    const runtimeTag = headContent.match(/<script\b[^>]*data-stx-runtime-config[^>]*>[\s\S]*?<\/script>/i)
    if (runtimeTag) headStyles.push(runtimeTag[0])
  }

  // preserveHead (#1756): carry the page's <title>/<meta>/<link> through the
  // fragment in-band (the stripped fragment is cached between strip and
  // compose, so a side-channel would be lost). Base64 keeps any `-->` inside
  // tag content from terminating the comment. Default charset/viewport metas
  // are skipped — the shell always emits its own.
  if (options.preserveHead && headMatch) {
    const headTags: string[] = []
    const tagRegex = /<title\b[^>]*>[\s\S]*?<\/title>|<meta\b[^>]*>|<link\b[^>]*>/gi
    let m: RegExpExecArray | null
    while ((m = tagRegex.exec(headMatch[1])) !== null) {
      if (/<meta\b[^>]*(?:\bcharset|name="viewport")/i.test(m[0]))
        continue
      headTags.push(m[0])
    }
    if (headTags.length > 0)
      headStyles.unshift(`<!--${PAGE_HEAD_MARKER}${Buffer.from(headTags.join('\n'), 'utf8').toString('base64')}-->`)
  }

  // Use index-based extraction for <body> — more robust than regex with [\s\S]*?
  // which can match the wrong </body> if one appears in a string literal
  const bodyOpenMatch = trimmed.match(/<body\b[^>]*>/i)
  const bodyCloseIdx = bodyCloseIndex(trimmed)
  if (bodyOpenMatch && bodyCloseIdx !== -1) {
    const bodyStart = bodyOpenMatch.index! + bodyOpenMatch[0].length
    const bodyContent = trimmed.slice(bodyStart, bodyCloseIdx).trim()
    if (headStyles.length > 0) {
      return headStyles.join('\n') + '\n' + bodyContent
    }
    return bodyContent
  }

  // Fallback: strip tags manually if structure doesn't match cleanly
  let result = trimmed
  result = result.replace(/<!DOCTYPE\b[^>]*>/i, '')
  result = result.replace(/<html\b[^>]*>/i, '')
  result = result.replace(/<\/html\s*>/i, '')
  if (headMatch) {
    result = result.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, headStyles.join('\n'))
  }
  result = result.replace(/<body\b[^>]*>/i, '')
  result = result.replace(/<\/body\s*>/i, '')

  return result.trim()
}

/**
 * A script that sets up one component instance (stacksjs/stx#1958), matched in
 * its opening tag: data-stx-owner names the scope root it binds, and
 * data-stx-instance marks one whose component has no scope root. Whole
 * attribute names only.
 *
 * bun-plugin's serve.ts assembles its fragments separately and carries the
 * same test (INSTANCE_SCRIPT_OPEN_TAG there).
 */
const COMPONENT_INSTANCE_SCRIPT = /^<script\b[^>]*\sdata-stx-(?:owner|instance)(?=[\s=/>])/i

/**
 * Whether a component instance script outside the container is the layout's
 * own chrome, to be left out of a fragment (#1958).
 *
 * Where the script sits does not say: an instance script is emitted after the
 * component that holds it, so in a layout that wraps the container in a
 * component (an app shell around `<main>`) every component on the PAGE has its
 * script after the container too. One that names its root in data-stx-owner
 * belongs to whichever side that root is on. One with no root to name
 * (data-stx-instance) still counts as chrome.
 */
export function isChromeInstanceScript(html: string, script: string, containerStart: number, containerEnd: number): boolean {
  if (!COMPONENT_INSTANCE_SCRIPT.test(script))
    return false
  const openTag = script.slice(0, script.indexOf('>') + 1)
  const owner = /\sdata-stx-owner="([^"]+)"/i.exec(openTag)?.[1]
  if (!owner)
    return true
  const root = `data-stx-scope="${owner}"`
  for (let at = html.indexOf(root); at !== -1; at = html.indexOf(root, at + root.length)) {
    if (at >= containerStart && at < containerEnd)
      return false
  }
  return true
}

/**
 * Check if a request is an SPA navigation request (from the stx router).
 */
export function isSpaNavigation(request: Request): boolean {
  return isSpaNavRequest(request)
}

/** Page dependencies outside the swap container still belong to its fragment. */
export function externalScriptsOutsideContainer(html: string, container: ContainerRegion): string[] {
  const scripts: string[] = []
  const seen = new Set<string>()
  for (const element of scanAtElementPosition(html, matchScriptElement)) {
    if (element.start >= container.start && element.start < container.end)
      continue
    const opening = element.token.match(/^<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i)?.[1] ?? ''
    const attrs = new Map<string, string>()
    for (const attr of opening.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
      attrs.set(attr[1].toLowerCase(), attr[2] ?? attr[3] ?? attr[4] ?? '')
    const src = attrs.get('src')?.trim()
    const type = attrs.get('type')?.trim().toLowerCase()
    if (!src || attrs.has('server') || (type && !['module', 'text/javascript', 'application/javascript'].includes(type)))
      continue
    if (attrs.has(BEFORE_RUNTIME_SCRIPT_MARKER) || attrs.has('data-stx-runtime') || attrs.has('data-stx-router')
      || /^\/_stx\/(?:runtime|router)(?:\.[a-f0-9]{16})?\.js(?:[?#]|$)/i.test(src))
      continue
    if (isChromeInstanceScript(html, element.token, container.start, container.end) || seen.has(element.token))
      continue
    seen.add(element.token)
    scripts.push(element.token)
  }
  return scripts
}

/**
 * Whether a page has the router's container element at all.
 *
 * A page without one cannot be answered with a fragment: `extractContainerContent`
 * falls back to the whole body for it, and the router would then drop that
 * page's header and footer inside the current page's container, stacking two
 * headers (stacksjs/stx#2143). The servers send such a page as a whole
 * document instead, which the router loads in full.
 */
export function hasContainerRegion(html: string, containerSelector: string = 'main'): boolean {
  return !!findContainerRegion(html.trim(), containerSelector)
}

/**
 * Extract the inner content of the router container element from a full HTML
 * document, preserving page styles and route state found in `<head>`.
 *
 * This is what fragment files should contain — NOT the whole body. The SPA
 * router injects fragments directly into the container element via innerHTML,
 * so the fragment must already match the shape of the container's content.
 * If you pass it the whole body (nav + main + footer), the router will dump
 * all of that inside `<main>`, producing a duplicated nav.
 *
 * Falls back to `stripDocumentWrapper` if the container cannot be located.
 *
 * @param html - Full HTML document (with or without doctype/html/head/body)
 * @param containerSelector - Tag name or selector for the router container (e.g. `main`)
 * @param includePageHead - Include the versioned, inert page metadata contract for router responses,
 *   and the page's own stylesheet links beside it
 */
export function extractContainerContent(html: string, containerSelector: string = 'main', includePageHead = false): string {
  const trimmed = html.trim()

  // Preserve <style> tags from <head> so css / scoped styles still apply,
  // plus the route-param handoff required before routed components mount.
  const headStyles: string[] = []
  const headScripts: string[] = []
  const headMatch = trimmed.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)
  if (headMatch) {
    const headContent = headMatch[1]
    const styleRegex = /<style\b[^>]*>[\s\S]*?<\/style>/gi
    let m: RegExpExecArray | null
    while ((m = styleRegex.exec(headContent)) !== null) {
      headStyles.push(m[0])
    }
    const routeParamsRegex = /<script\b[^>]*data-stx-(?:route-params|server-data|scoped|component-factories)[^>]*>[\s\S]*?<\/script>/gi
    while ((m = routeParamsRegex.exec(headContent)) !== null) {
      // A page setup may be moved into the head by runtime placement. Carry
      // it with the payload, but don't remount persistent layout components
      // or reinstall the shared runtime during a fragment navigation.
      if (COMPONENT_INSTANCE_SCRIPT.test(m[0]) || m[0].includes('__stx_early_mounts')
        || /^<script\b[^>]*\bdata-stx-before-runtime(?=[\s=>])/i.test(m[0])
        || /^<script\b[^>]*\bdata-stx-runtime(?=[\s=>])/i.test(m[0])) continue
      headScripts.push(m[0])
    }
  }

  const containerRegion = findContainerRegion(trimmed, containerSelector)
  if (!containerRegion) {
    // Container not found — fall back to full body extraction
    return (includePageHead ? pageHeadFragment(html) + pageCssFragment(html) : '') + stripDocumentWrapper(html)
  }
  const externalScripts = externalScriptsOutsideContainer(trimmed, containerRegion)
  const externalSet = new Set(externalScripts)

  const tag = containerRegion.tagName
  const openEnd = containerRegion.start
  const closeIdx = containerRegion.end
  const innerContent = trimmed.slice(openEnd, closeIdx).trim()

  // Preserve <script> tags from the body that live OUTSIDE the container
  // (e.g. the setup script injected before the layout's <nav>). Without these,
  // SPA navigation swaps the fragment into <main> but never re-registers the
  // page's signals, so reactive :for / :text / :if directives find no data.
  // The router extracts and re-runs scripts from the fragment on navigation.
  //
  // Except the layout chrome's own component scripts (#1958, and
  // isChromeInstanceScript for which those are). The chrome is what a
  // same-layout navigation leaves in place,
  // instance and bindings included, so running it again set up a second
  // instance the markup never saw. Navigation swaps a fragment in only when
  // the layout is unchanged; a layout change fetches the whole document. A
  // form the router submits still swaps a fragment response in without that
  // check, so a form that lands on another layout is not covered here.
  const bodyScripts: string[] = []
  const bodyOpenMatch = trimmed.match(/<body\b[^>]*>/i)
  const bodyCloseIdx = bodyCloseIndex(trimmed)
  if (bodyOpenMatch && bodyOpenMatch.index !== undefined && bodyCloseIdx !== -1) {
    const bodyStart = bodyOpenMatch.index + bodyOpenMatch[0].length
    // Only scan body regions OUTSIDE the container: [bodyStart, openMatch.index) and (closeIdx + closeTagLength, bodyCloseIdx)
    const regions: Array<[number, number]> = [
      [bodyStart, containerRegion.openIndex],
      [closeIdx + `</${tag}>`.length, bodyCloseIdx],
    ]
    const scriptRe = /<script\b[^>]*>[\s\S]*?<\/script>/gi
    for (const [start, end] of regions) {
      if (start >= end) continue
      const region = trimmed.slice(start, end)
      let sm: RegExpExecArray | null
      scriptRe.lastIndex = 0
      while ((sm = scriptRe.exec(region)) !== null) {
        if (isChromeInstanceScript(trimmed, sm[0], openEnd, closeIdx))
          continue
        bodyScripts.push(sm[0])
      }
    }
  }

  const parts: string[] = []
  if (includePageHead) parts.push(pageHeadFragment(html) + pageCssFragment(html))
  if (headStyles.length > 0) parts.push(headStyles.join('\n'))
  if (externalScripts.length > 0) parts.push(externalScripts.join('\n'))
  if (headScripts.length > 0) parts.push(headScripts.filter(script => !externalSet.has(script)).join('\n'))
  if (bodyScripts.length > 0) parts.push(bodyScripts.filter(script => !externalSet.has(script)).join('\n'))
  parts.push(innerContent)
  return parts.join('\n')
}
