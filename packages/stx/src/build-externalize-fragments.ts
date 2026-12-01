import { createHash } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deferFragmentScripts } from './build-defer-scripts'
import { scanHtmlTags } from './html-masking'
import { staticFragmentDirectory, staticFragmentPaths } from './static-fragments'

/** Rewrite references in real tags, outside authored scripts and comments. */
function rewriteFragmentSources(html: string, sources: ReadonlyMap<string, string>): string {
  const pieces: string[] = []
  let cursor = 0
  for (const tag of scanHtmlTags(html)) {
    if (tag.closing || !tag.attributes.includes('data-stx-fragment')) continue
    const current = html.slice(tag.start, tag.end)
    const rewritten = current.replace(/(\sdata-stx-fragment\s*=\s*)(["'])([^"']+)\2|"[^"]*"|'[^']*'/g, (source, prefix, quote, url) => {
      const next = sources.get(url)
      return next ? `${prefix}${quote}${next}${quote}` : source
    })
    if (current === rewritten) continue
    pieces.push(html.slice(cursor, tag.start), rewritten)
    cursor = tag.end
  }
  return pieces.length ? pieces.join('') + html.slice(cursor) : html
}

/** Externalize scoped scripts repeated across distinct generated fragments. */
export function externalizeStaticFragmentScripts(outputDir: string, pagePaths: readonly string[]): void {
  // The desktop and request servers may allow /_stx/ before authenticating.
  // Keep the script files with the protected fragment content that owned them.
  const base = `/${staticFragmentDirectory}`
  const pages = new Map<string, string>()
  // Each fragment after the fragments nested in it: a nested fragment's
  // address is in its parent (stacksjs/stx#2275), and rewriting it changes
  // the parent's markup.
  const fragments = new Map<string, string>()
  const visited = new Set<string>()
  const read = (url: string): void => {
    const path = join(outputDir, url)
    if (visited.has(url) || !existsSync(path)) return
    visited.add(url)
    const html: string = JSON.parse(readFileSync(path, 'utf8')).html
    for (const nested of staticFragmentPaths(html)) read(nested)
    fragments.set(url, html)
  }
  for (const file of new Set(pagePaths)) {
    const html = readFileSync(file, 'utf8')
    const sources = staticFragmentPaths(html)
    if (!sources.length) continue
    pages.set(file, html)
    for (const url of sources) read(url)
  }

  const seen = new Set<string>()
  const shared = new Set<string>()
  for (const html of fragments.values()) {
    for (const { filename } of deferFragmentScripts(html, base).assets) {
      if (seen.has(filename)) shared.add(filename)
      seen.add(filename)
    }
  }

  const written = new Set<string>()
  const rewrites = new Map<string, string>()
  const finalSources = new Set<string>()
  for (const [url, original] of fragments) {
    const html = rewriteFragmentSources(original, rewrites)
    const compiled = deferFragmentScripts(html, base, shared)
    if (compiled.html === original) {
      finalSources.add(url)
      continue
    }
    for (const { filename, contents } of compiled.assets) {
      if (written.has(filename)) continue
      written.add(filename)
      writeFileSync(join(outputDir, staticFragmentDirectory, filename), contents)
    }
    const next = `${base}/${createHash('sha256').update(compiled.html).digest('hex')}.json`
    rewrites.set(url, next)
    finalSources.add(next)
    writeFileSync(join(outputDir, next), JSON.stringify({ html: compiled.html }))
  }

  if (!rewrites.size) return
  for (const [file, html] of pages) {
    const rewritten = rewriteFragmentSources(html, rewrites)
    if (rewritten !== html) writeFileSync(file, rewritten)
  }
  for (const url of rewrites.keys()) {
    if (!finalSources.has(url)) unlinkSync(join(outputDir, url))
  }
}
