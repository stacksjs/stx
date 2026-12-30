import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { EXTERNALIZED_ASSET_DIR } from './build-externalize'
import { dedupeIconMaskUrls } from './dev-server/ts-css'
import {
  diagnoseCssOrderConflict,
  diagnoseSharedCssFailure,
  mergeCssOrders,
  type NamedCssGroupFallback,
  planSharedCss,
  splitTopLevelCss,
} from './build-share-css'
import { headCloseIndex, tagAttributes } from './document-tags'
import { scanHtmlTags } from './html-masking'
import { headTags } from './page-head'
import { canRelocateCss } from './relocate-css'

export interface DocumentStyle {
  start: number
  end: number
  css: string
  kind: 'generated' | 'shared' | 'local'
}

interface Page {
  file: string
  html: string
  bundled: boolean
  styles: DocumentStyle[] | null
}

export interface NamedCssGroupPlan {
  prefix: string[]
  generated: string[]
  suffix: string[]
  base: string
  pages: { styles: string[], css: string }[]
}

const HEAD_STYLE_TAGS = new Set(['head', 'style', 'link', 'template', 'noscript'])
// SSG emits web documents. Native compilation handles data-native-exclude
// on component source before this web-only bundling pass.
const STYLE_ATTRIBUTES = new Set(['data-css', 'data-stx-cloak', 'data-stx-shared-style', 'data-native-exclude', 'data-stx-public-style'])

/** This mode uses a document base followed by page CSS. Keep the ordinary build
 * when a document contains styles that cannot be moved as a group. */
export function readDocumentStyles(
  html: string,
  generatedAsset?: (hash: string) => string | undefined,
): DocumentStyle[] | null {
  const end = headCloseIndex(html)
  if (end < 0)
    return null
  const tags = scanHtmlTags(html.slice(0, end), HEAD_STYLE_TAGS)
  const opening = tags.findIndex(tag => tag.name.toLowerCase() === 'head' && !tag.closing)
  if (opening < 0)
    return null

  const styles: DocumentStyle[] = []
  for (let index = opening + 1; index < tags.length; index++) {
    const tag = tags[index]!
    const name = tag.name.toLowerCase()
    const attrs = tagAttributes(tag.attributes)
    // Native or inert template content can own its own stylesheet context.
    if (name === 'template' || name === 'noscript')
      return null
    if (name === 'link' && attrs.rel?.toLowerCase().split(/\s+/).includes('stylesheet')) {
      const hash = /^\/_stx\/css\.([a-f0-9]{16})\.css$/.exec(attrs.href ?? '')?.[1]
      const css = hash && attrs['data-css'] === 'generated' && generatedAsset?.(hash)
      if (!css || !canRelocateCss(css) || Object.keys(attrs).some(key => !['data-css', 'rel', 'href'].includes(key)))
        return null
      styles.push({ start: tag.start, end: tag.end, css, kind: 'generated' })
      continue
    }
    if (name !== 'style' || tag.closing)
      continue
    const close = tags[++index]
    if (close?.name.toLowerCase() !== 'style' || !close.closing || Object.keys(attrs).some(key => !STYLE_ATTRIBUTES.has(key)))
      return null
    const css = html.slice(tag.end, close.start)
    if (!canRelocateCss(css))
      return null
    const kind = attrs['data-css'] === 'generated' ? 'generated'
      : 'data-stx-cloak' in attrs || 'data-stx-shared-style' in attrs ? 'shared' : 'local'
    styles.push({ start: tag.start, end: close.end, css, kind })
  }

  const generated = styles.filter(style => style.kind === 'generated')
  if (generated.length !== 1 || styles.some(style => style.kind === 'local' && style.start < generated[0]!.start))
    return null
  return styles
}

function diagnoseDocumentStylesFailure(
  html: string,
  generatedAsset?: (hash: string) => string | undefined,
): string {
  const end = headCloseIndex(html)
  if (end < 0)
    return 'missing </head> tag'
  const tags = scanHtmlTags(html.slice(0, end), HEAD_STYLE_TAGS)
  const opening = tags.findIndex(tag => tag.name.toLowerCase() === 'head' && !tag.closing)
  if (opening < 0)
    return 'missing <head> tag'

  const styles: DocumentStyle[] = []
  for (let index = opening + 1; index < tags.length; index++) {
    const tag = tags[index]!
    const name = tag.name.toLowerCase()
    const attrs = tagAttributes(tag.attributes)
    if (name === 'template' || name === 'noscript')
      return `contains <${name}> inside <head>`
    if (name === 'link' && attrs.rel?.toLowerCase().split(/\s+/).includes('stylesheet')) {
      const hash = /^\/_stx\/css\.([a-f0-9]{16})\.css$/.exec(attrs.href ?? '')?.[1]
      const css = hash && attrs['data-css'] === 'generated' && generatedAsset?.(hash)
      const unsupported = Object.keys(attrs).filter(key => !['data-css', 'rel', 'href'].includes(key))
      if (!css)
        return `contains external stylesheet <link href="${attrs.href ?? ''}"> in <head>`
      if (!canRelocateCss(css))
        return 'contains non-relocatable CSS in linked generated stylesheet'
      if (unsupported.length > 0)
        return `contains <link> with unsupported attribute(s): ${unsupported.join(', ')}`
      styles.push({ start: tag.start, end: tag.end, css, kind: 'generated' })
      continue
    }
    if (name !== 'style' || tag.closing)
      continue
    const close = tags[++index]
    if (close?.name.toLowerCase() !== 'style' || !close.closing)
      return 'contains unclosed <style> tag in <head>'
    const unsupported = Object.keys(attrs).filter(key => !STYLE_ATTRIBUTES.has(key))
    if (unsupported.length > 0)
      return `contains <style> with unsupported attribute(s): ${unsupported.join(', ')}`
    const css = html.slice(tag.end, close.start)
    if (!canRelocateCss(css))
      return 'contains non-relocatable CSS (@import, @namespace, relative url(), or image-set())'
    const kind = attrs['data-css'] === 'generated' ? 'generated'
      : 'data-stx-cloak' in attrs || 'data-stx-shared-style' in attrs ? 'shared' : 'local'
    styles.push({ start: tag.start, end: close.end, css, kind })
  }

  const generated = styles.filter(style => style.kind === 'generated')
  if (generated.length === 0)
    return 'missing <style data-css="generated"> stylesheet'
  if (generated.length > 1)
    return `contains ${generated.length} generated stylesheets`
  if (styles.some(style => style.kind === 'local' && style.start < generated[0]!.start))
    return 'contains page-local <style> before generated stylesheet'
  return 'unsupported <head> stylesheet structure'
}

export function namedCssGroup(html: string): { name: string, bundled: boolean } | undefined {
  const attrs = headTags(html)
    .filter(token => /^<meta\s/i.test(token))
    .map(tagAttributes)
    .find(meta => meta.name?.toLowerCase() === 'stx-css-group')
  const name = attrs?.content?.trim()
  if (name && attrs) return { name, bundled: 'data-stx-bundle-styles' in attrs }
}

export function replaceDocumentStyles(
  html: string,
  styles: readonly DocumentStyle[],
  replacement: (style: DocumentStyle, index: number) => string,
): string {
  const chunks: string[] = []
  let cursor = 0
  for (const [index, style] of styles.entries()) {
    chunks.push(html.slice(cursor, style.start), replacement(style, index))
    cursor = style.end
  }
  chunks.push(html.slice(cursor))
  return chunks.join('')
}

async function minifyCss(css: string): Promise<string> {
  if (!css.trim())
    return ''
  const deduped = dedupeIconMaskUrls(css)
  const entry = 'stx-bundle-input.css'
  const build = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    minify: true,
    external: ['*'],
    plugins: [{
      name: 'STX document styles',
      setup(builder) {
        builder.onResolve({ filter: /^stx-bundle-input\.css$/ }, () => ({ path: entry, namespace: 'stx-css' }))
        builder.onLoad({ filter: /.*/, namespace: 'stx-css' }, () => ({ contents: deduped, loader: 'css' }))
      },
    }],
  })
  return build.outputs[0]!.text()
}

/**
 * An opted-in named group treats explicitly shared styles as base rules.
 * Merge the ordered generated utility sheets and document dependencies into
 * one cached base. Page-local styles follow it in their original order.
 * Ordinary generated sharing remains the fallback for unsupported groups.
 */
export async function bundleNamedCssGroups(
  outDir: string,
  files: readonly string[],
  plans?: Map<string, NamedCssGroupPlan>,
  onFallback?: (fallback: NamedCssGroupFallback) => void,
): Promise<number> {
  const groups = new Map<string, Page[]>()
  for (const file of [...new Set(files)].sort()) {
    const html = await readFile(file, 'utf8')
    const declaration = namedCssGroup(html)
    if (!declaration) continue
    const { name, bundled } = declaration
    let pages = groups.get(name)
    if (!pages) groups.set(name, pages = [])
    pages.push({ file, html, bundled, styles: bundled ? readDocumentStyles(html) : null })
  }

  const directory = join(outDir, EXTERNALIZED_ASSET_DIR)
  const saved = new Map<string, Promise<void>>()
  async function writeSheet(css: string): Promise<string> {
    if (!css.trim()) return ''
    const hash = createHash('sha256').update(css).digest('hex').slice(0, 16)
    const name = `style.${hash}.css`
    let write = saved.get(name)
    if (!write) {
      write = writeFile(join(directory, name), css)
      saved.set(name, write)
    }
    await write
    return `<link rel="stylesheet" href="/${EXTERNALIZED_ASSET_DIR}/${name}">`
  }

  let bundled = 0
  for (const [name, group] of groups) {
    if (group.length < 2)
      continue
    const pageLabels = group.map(page => relative(outDir, page.file) || page.file)
    const styles = group.map(page => page.styles).filter(value => value !== null)
    if (styles.length !== group.length) {
      if (onFallback && group.some(page => page.bundled)) {
        const unbundledPages = group
          .map((page, index) => (!page.bundled ? pageLabels[index]! : null))
          .filter((label): label is string => label !== null)
        if (unbundledPages.length > 0) {
          onFallback({
            group: name,
            reason: `missing data-stx-bundle-styles on ${unbundledPages.join(', ')}`,
            pages: unbundledPages,
          })
        }
        else {
          const incompatible = group
            .map((page, index) => (page.styles === null
              ? { page: pageLabels[index]!, reason: diagnoseDocumentStylesFailure(page.html) }
              : null))
            .filter((entry): entry is { page: string, reason: string } => entry !== null)
          onFallback({
            group: name,
            reason: incompatible.map(entry => `${entry.page} ${entry.reason}`).join('; '),
            pages: incompatible.map(entry => entry.page),
          })
        }
      }
      continue
    }

    const generated = styles.map(list => list.find(style => style.kind === 'generated')!)
    const generatedSheets = generated.map(style => splitTopLevelCss(style.css))
    const prefixOrders = styles.map((list, index) => list.filter(style => style.kind === 'shared' && style.start < generated[index]!.start).map(style => style.css))
    const suffixOrders = styles.map((list, index) => list.filter(style => style.kind === 'shared' && style.start > generated[index]!.start).map(style => style.css))
    const plan = planSharedCss(generatedSheets, 1)
    const prefix = mergeCssOrders(prefixOrders)
    const suffix = mergeCssOrders(suffixOrders)
    if (!plan || !prefix || !suffix) {
      if (onFallback) {
        if (!plan) {
          const failure = diagnoseSharedCssFailure(generatedSheets, pageLabels, 1)
          onFallback({
            group: name,
            reason: failure?.reason ?? 'could not merge generated utility stylesheets',
            pages: failure?.pages ?? pageLabels,
            ...(failure?.rules?.length ? { rules: failure.rules } : {}),
          })
        }
        else if (!prefix) {
          const conflict = diagnoseCssOrderConflict(prefixOrders, pageLabels)
          onFallback({
            group: name,
            reason: conflict ? `shared prefix styles: ${conflict.message}` : 'shared prefix styles have an order conflict',
            pages: conflict?.pages ?? pageLabels,
            ...(conflict?.rules.length ? { rules: conflict.rules } : {}),
          })
        }
        else {
          const conflict = diagnoseCssOrderConflict(suffixOrders, pageLabels)
          onFallback({
            group: name,
            reason: conflict ? `shared suffix styles: ${conflict.message}` : 'shared suffix styles have an order conflict',
            pages: conflict?.pages ?? pageLabels,
            ...(conflict?.rules.length ? { rules: conflict.rules } : {}),
          })
        }
      }
      continue
    }

    const baseCss = await minifyCss([...prefix, ...plan.shared, ...suffix].join('\n'))
    const local = styles.map(list => list.filter(style => style.kind === 'local').map(style => style.css))
    const pageCss = await Promise.all(local.map(sheet => minifyCss(sheet.join('\n'))))
    if (!canRelocateCss(baseCss) || pageCss.some(css => !canRelocateCss(css))) {
      if (onFallback) {
        if (!canRelocateCss(baseCss)) {
          onFallback({
            group: name,
            reason: 'merged base CSS is not relocatable after minification',
            pages: pageLabels,
          })
        }
        else {
          const failingPages = pageCss
            .map((css, index) => (!canRelocateCss(css) ? pageLabels[index]! : null))
            .filter((label): label is string => label !== null)
          onFallback({
            group: name,
            reason: `page-local CSS is not relocatable after minification on ${failingPages.join(', ')}`,
            pages: failingPages,
          })
        }
      }
      continue
    }
    await mkdir(directory, { recursive: true })
    const base = await writeSheet(baseCss)
    const links = await Promise.all(pageCss.map(writeSheet))
    await Promise.all(group.map(async ({ file, html }, index) => {
      const list = styles[index]!
      const output = replaceDocumentStyles(html, list, (_style, position) =>
        (position === 0 ? base : '') + (position === list.length - 1 ? links[index]! : ''))
      await writeFile(file, output)
    }))
    plans?.set(name, {
      prefix, generated: plan.shared, suffix, base: baseCss,
      pages: local.map((sheet, index) => ({ styles: sheet, css: pageCss[index]! })),
    })
    bundled += group.length
  }
  return bundled
}
