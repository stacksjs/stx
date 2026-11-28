import path from 'node:path'
import { scanHtmlTags } from './html-masking'

const styleTags = new Set(['style'])
const attributes = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g

/** Read a component's authored style blocks, including local CSS sources. */
export async function readComponentStyles(
  source: string,
  filePath: string,
  options: { dependencies?: Set<string>, native?: boolean } = {},
): Promise<Array<{ attributes: string, css: string, shared?: boolean }>> {
  const tags = scanHtmlTags(source, styleTags)
  const styles: Array<{ attributes: string, css: string, shared?: boolean }> = []
  for (let index = 0; index < tags.length; index++) {
    const open = tags[index]
    const close = tags[index + 1]
    if (open.closing || !close?.closing) continue
    index++

    const attrs = [...open.attributes.matchAll(attributes)]
    if (options.native && attrs.some(match => match[1].toLowerCase() === 'data-native-exclude')) continue

    const inline = source.slice(open.end, close.start)
    const src = attrs.find(match => match[1].toLowerCase() === 'src')
    if (!src) {
      styles.push({ attributes: open.attributes, css: inline })
      continue
    }

    const location = src[2] ?? src[3] ?? src[4] ?? ''
    if (!/^\.\.?\//.test(location) || path.extname(location) !== '.css' || inline.trim())
      throw new Error(`${filePath}: a style source needs a relative CSS file and an empty inline body`)

    const cssPath = path.resolve(path.dirname(filePath), location)
    options.dependencies?.add(cssPath)
    const remaining = open.attributes.slice(0, src.index) + open.attributes.slice(src.index + src[0].length)
    styles.push({ attributes: remaining, css: await Bun.file(cssPath).text(), shared: !attrs.some(match => match[1].toLowerCase() === 'scoped') })
  }
  return styles
}
