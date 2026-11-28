import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EXTERNALIZED_ASSET_DIR } from './build-externalize'
import { mergeCssOrders, planSharedCss, splitTopLevelCss } from './build-share-css'
import { headCloseIndex, tagAttributes } from './document-tags'
import { scanHtmlTags } from './html-masking'
import { headTags } from './page-head'

interface Style {
  start: number
  end: number
  css: string
  kind: 'generated' | 'shared' | 'local'
}

interface Page {
  file: string
  html: string
  styles: Style[] | null
}

const HEAD_STYLE_TAGS = new Set(['head', 'style', 'link', 'template', 'noscript'])
// SSG emits web documents. Native compilation handles data-native-exclude
// on component source before this web-only bundling pass.
const STYLE_ATTRIBUTES = new Set(['data-css', 'data-stx-cloak', 'data-stx-shared-style', 'data-native-exclude'])

/** Only lift CSS with an unchanged URL base and no sheet-local at-rules. */
function canBundle(css: string): boolean {
  if (/@(?:charset|import|namespace|scope)\b|\b(?:-webkit-)?image-set\s*\(/i.test(css))
    return false
  for (const match of css.matchAll(/\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))/gi)) {
    if (!/^(?:\/|data:|https?:)/i.test(match[1] ?? match[2] ?? match[3] ?? ''))
      return false
  }
  return true
}

/** This mode uses a document base followed by page CSS. Keep the ordinary build
 * when a document contains styles that cannot be moved as a group. */
function readStyles(html: string): Style[] | null {
  const end = headCloseIndex(html)
  if (end < 0)
    return null
  const tags = scanHtmlTags(html.slice(0, end), HEAD_STYLE_TAGS)
  const opening = tags.findIndex(tag => tag.name.toLowerCase() === 'head' && !tag.closing)
  if (opening < 0)
    return null

  const styles: Style[] = []
  for (let index = opening + 1; index < tags.length; index++) {
    const tag = tags[index]!
    const name = tag.name.toLowerCase()
    const attrs = tagAttributes(tag.attributes)
    // Native or inert template content can own its own stylesheet context.
    if (name === 'template' || name === 'noscript')
      return null
    if (name === 'link' && attrs.rel?.toLowerCase().split(/\s+/).includes('stylesheet'))
      return null
    if (name !== 'style' || tag.closing)
      continue
    const close = tags[++index]
    if (close?.name.toLowerCase() !== 'style' || !close.closing || Object.keys(attrs).some(key => !STYLE_ATTRIBUTES.has(key)))
      return null
    const css = html.slice(tag.end, close.start)
    if (!canBundle(css))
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

async function minifyCss(css: string): Promise<string> {
  if (!css.trim())
    return ''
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
        builder.onLoad({ filter: /.*/, namespace: 'stx-css' }, () => ({ contents: css, loader: 'css' }))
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
export async function bundleNamedCssGroups(outDir: string, files: readonly string[]): Promise<number> {
  const groups = new Map<string, Page[]>()
  for (const file of new Set(files)) {
    const html = await readFile(file, 'utf8')
    const attrs = headTags(html)
      .filter(token => /^<meta\s/i.test(token))
      .map(tagAttributes)
      .find(meta => meta.name?.toLowerCase() === 'stx-css-group')
    if (!attrs?.content?.trim())
      continue
    const name = attrs.content.trim()
    let pages = groups.get(name)
    if (!pages) groups.set(name, pages = [])
    pages.push({ file, html, styles: 'data-stx-bundle-styles' in attrs ? readStyles(html) : null })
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
  for (const group of groups.values()) {
    const styles = group.map(page => page.styles).filter(value => value !== null)
    if (styles.length < 2 || styles.length !== group.length)
      continue
    const generated = styles.map(list => list.find(style => style.kind === 'generated')!)
    const plan = planSharedCss(generated.map(style => splitTopLevelCss(style.css)), 1)
    const prefix = mergeCssOrders(styles.map((list, index) => list.filter(style => style.kind === 'shared' && style.start < generated[index]!.start).map(style => style.css)))
    const suffix = mergeCssOrders(styles.map((list, index) => list.filter(style => style.kind === 'shared' && style.start > generated[index]!.start).map(style => style.css)))
    if (!plan || !prefix || !suffix)
      continue

    const baseCss = await minifyCss([...prefix, ...plan.shared, ...suffix].join('\n'))
    const pageCss = await Promise.all(styles.map(list => minifyCss(list.filter(style => style.kind === 'local').map(style => style.css).join('\n'))))
    if (!canBundle(baseCss) || pageCss.some(css => !canBundle(css)))
      continue
    await mkdir(directory, { recursive: true })
    const base = await writeSheet(baseCss)
    const links = await Promise.all(pageCss.map(writeSheet))
    await Promise.all(group.map(async ({ file, html }, index) => {
      const list = styles[index]!
      const chunks: string[] = []
      let cursor = 0
      for (const style of list) {
        chunks.push(html.slice(cursor, style.start))
        if (style === list[0]) chunks.push(base)
        if (style === list.at(-1)) chunks.push(links[index]!)
        cursor = style.end
      }
      chunks.push(html.slice(cursor))
      await writeFile(file, chunks.join(''))
    }))
    bundled += group.length
  }
  return bundled
}
