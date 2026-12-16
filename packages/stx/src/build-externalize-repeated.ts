/**
 * Lift inline blobs that repeat across pages, whatever they are.
 *
 * `build-externalize` handles the three blobs stx knows by name — the signals
 * runtime, the router, and the generated stylesheet. Everything else it emits
 * inline stays inline, and on a real multi-page site that is where the bytes
 * actually are: the ts-cloud dashboard ships 54 pages at 12.5MB, of which
 * 10.3MB is byte-identical `<script data-stx-scoped>` and unattributed
 * `<style>` blocks repeated page after page. None of it is cacheable across a
 * navigation, and it is 4x the size of the three named blobs combined.
 *
 * The rule here needs no allowlist: a blob that appears byte-for-byte on two
 * or more pages is shared by construction, so hoisting it into one
 * content-addressed file is a pure win — every page that referenced it now
 * downloads it once for the whole site instead of once per page. A blob that
 * appears on exactly one page is left alone, because turning it into a second
 * request would make that page slower, not smaller.
 *
 * Requires the whole output directory, which is why it is a separate pass from
 * the pure per-document `externalizeHtml`: "does this appear elsewhere" is not
 * a question one document can answer, and SSR (which shares that function) has
 * no elsewhere to look at.
 *
 * @module build-externalize-repeated
 */

import fs from 'node:fs'
import path from 'node:path'
import { EXTERNALIZED_ASSET_DIR, type ExternalizedAsset, type ExternalizeResult } from './build-externalize'

/**
 * Smallest blob worth its own request.
 *
 * Below this an extra round trip costs more than the bytes it saves, even
 * repeated across every page of the site.
 */
const MIN_BLOB_BYTES = 1024

/** Matches an inline `<script>` or `<style>` with its attributes and body. */
const INLINE_BLOB = /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi

/**
 * `type` values that are really JavaScript.
 *
 * A `<script type="application/ld+json">` is structured data, not code: giving
 * it a `src` would stop search engines reading it, since they parse the
 * document, not its subresources. Same for import maps and speculation rules,
 * which the browser only honours inline. Anything not on this list stays put.
 */
const JS_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'module/javascript'])
const INLINE_GUARD_RE = /(?:^|\s)stx-inline(?:\s|=|$)|\bdata-stx-(?:color-mode-boot|appearance-bootstrap|theme-guard)\b/i
const SRC_OR_HREF_RE = /\b(?:src|href)\s*=/i
const TYPE_ATTR_RE = /\btype\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i
const TEMPLATE_OPEN_TEST_RE = /<template\b/i
const TEMPLATE_BLOCK_RE = /<template\b[^>]*>[\s\S]*?<\/template>/gi

function contentHash(source: string): string {
  return Bun.hash(source).toString(16).slice(0, 8)
}

function listHtmlFiles(dir: string): string[] {
  const found: string[] = []
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory())
        walk(full)
      else if (entry.isFile() && full.endsWith('.html'))
        found.push(full)
    }
  }
  if (fs.existsSync(dir))
    walk(dir)
  return found
}

function typeAttrValue(attrs: string): string | undefined {
  const match = TYPE_ATTR_RE.exec(attrs)
  if (!match)
    return undefined
  return match[2] ?? match[3] ?? match[4] ?? ''
}

/**
 * Whether this tag may be replaced by a reference to an external file.
 *
 * Conservative on purpose: the pass runs over every page of every stx build,
 * so a wrong "yes" here is a silently broken site, while a wrong "no" only
 * leaves bytes on the table.
 */
function isExternalizable(tag: string, attrs: string, body: string): boolean {
  // Critical CSS and preferences must remain available before the first paint.
  if (body.length < MIN_BLOB_BYTES)
    return false
  if (INLINE_GUARD_RE.test(attrs))
    return false

  // Already a reference, so there is no inline body to lift.
  if (SRC_OR_HREF_RE.test(attrs))
    return false

  if (tag.toLowerCase() === 'script') {
    if (!JS_TYPES.has((typeAttrValue(attrs) ?? '').trim().toLowerCase()))
      return false

    // A closing tag inside a string literal is written `<\/script>` by the
    // emitter; anything else that contains the sequence would have terminated
    // the tag early and the body we captured would be a fragment.
    return true
  }

  // `<style>` inside `<template>` or a web component's shadow markup is part
  // of that subtree, not the document, and a `<link>` in its place would apply
  // to the whole page instead. Those never repeat across pages anyway.
  return true
}

/** Ranges of the document covered by `<template>` elements. */
function templateRanges(html: string): Array<[number, number]> {
  if (!TEMPLATE_OPEN_TEST_RE.test(html))
    return []
  const ranges: Array<[number, number]> = []
  TEMPLATE_BLOCK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TEMPLATE_BLOCK_RE.exec(html)) !== null)
    ranges.push([match.index, match.index + match[0].length])
  return ranges
}

interface Occurrence {
  file: string
  start: number
  end: number
  tag: string
  attrs: string
  body: string
}

/**
 * Hoist every inline script/style body that appears on more than one page.
 *
 * Runs after {@link externalizeSharedAssets}, over the same directory, and is
 * equally safe to run twice: the second pass sees `src`/`href` references with
 * no inline body and matches nothing.
 */
export function externalizeRepeatedAssets(outDir: string): ExternalizeResult {
  const result: ExternalizeResult = { pages: 0, assets: 0, bytesInlined: 0 }
  const files = listHtmlFiles(outDir)
  if (files.length < 2)
    return result

  const sources = new Map<string, string>()
  const occurrences = new Map<string, Occurrence[]>()

  for (const file of files) {
    const html = fs.readFileSync(file, 'utf8')
    sources.set(file, html)
    const templates = templateRanges(html)

    INLINE_BLOB.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = INLINE_BLOB.exec(html)) !== null) {
      const [whole, tag, attrs, body] = match
      if (!isExternalizable(tag, attrs, body))
        continue
      if (templates.length > 0 && templates.some(([start, end]) => match!.index >= start && match!.index < end))
        continue

      const key = `${tag.toLowerCase()}\u0000${body}`
      const occ: Occurrence = { file, start: match.index, end: match.index + whole.length, tag, attrs, body }
      const list = occurrences.get(key)
      if (list)
        list.push(occ)
      else
        occurrences.set(key, [occ])
    }
  }

  // Only blobs on two or more distinct pages. A blob repeated twice within one
  // page is already one download.
  const shared: Occurrence[][] = []
  for (const list of occurrences.values()) {
    const firstFile = list[0].file
    for (let i = 1; i < list.length; i++) {
      if (list[i].file !== firstFile) {
        shared.push(list)
        break
      }
    }
  }
  if (shared.length === 0)
    return result

  const assetDir = path.join(outDir, EXTERNALIZED_ASSET_DIR)
  const editsByFile = new Map<string, Array<{ start: number, end: number, replacement: string, bodyLen: number }>>()
  const assets: ExternalizedAsset[] = []

  for (const list of shared) {
    const { tag, body } = list[0]
    const isScript = tag.toLowerCase() === 'script'
    const filename = `${isScript ? 'chunk' : 'style'}.${contentHash(body)}.${isScript ? 'js' : 'css'}`
    assets.push({
      filename,
      contents: body,
      contentType: isScript ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8',
    })

    const href = `/${EXTERNALIZED_ASSET_DIR}/${filename}`
    for (const occurrence of list) {
      // Attributes are carried over verbatim: `type="module"`, `defer`, and
      // stx's own `data-*` markers all change how the tag behaves, and a
      // reference that drops them is not the same tag.
      const replacement = isScript
        ? `<script${occurrence.attrs} src="${href}"></script>`
        : `<link${occurrence.attrs} rel="stylesheet" href="${href}">`

      let fileEdits = editsByFile.get(occurrence.file)
      if (!fileEdits) {
        fileEdits = []
        editsByFile.set(occurrence.file, fileEdits)
      }
      fileEdits.push({
        start: occurrence.start,
        end: occurrence.end,
        replacement,
        bodyLen: occurrence.body.length,
      })
    }
  }

  fs.mkdirSync(assetDir, { recursive: true })
  for (const asset of assets) {
    fs.writeFileSync(path.join(assetDir, asset.filename), asset.contents)
    result.assets++
  }

  // Rebuild each modified HTML file in one linear pass using exact match spans
  for (const [file, edits] of editsByFile) {
    const original = sources.get(file)!
    edits.sort((a, b) => a.start - b.start)
    const parts: string[] = []
    let cursor = 0
    let bytesSaved = 0
    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i]
      if (edit.start < cursor)
        continue
      parts.push(original.slice(cursor, edit.start), edit.replacement)
      cursor = edit.end
      bytesSaved += edit.bodyLen
    }
    parts.push(original.slice(cursor))
    fs.writeFileSync(file, parts.join(''))
    result.pages++
    result.bytesInlined += bytesSaved
  }

  return result
}
