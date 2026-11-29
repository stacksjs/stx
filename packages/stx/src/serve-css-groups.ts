import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { NamedCssGroupPlan } from './build-css-bundles'
import type { CspConfig } from './types'
import { namedCssGroup, readDocumentStyles, replaceDocumentStyles } from './build-css-bundles'
import { planCssRemainder, splitTopLevelCss } from './build-share-css'
import { cssServeAssetHash, getCssServeAsset, registerCssServeAsset } from './dev-server/serve-css-assets'
import { allowsLocalStylesheets } from './serve-page-assets'

function orderedSubset(values: readonly string[], full: readonly string[]): boolean {
  let position = 0
  for (const value of full) {
    if (values[position] === value) position++
  }
  return position === values.length
}

/** Write only build-origin CSS to the configured server artifact. */
export async function writeServeCssGroups(
  path: string,
  groups: ReadonlyMap<string, NamedCssGroupPlan>,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${crypto.randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, groups: [...groups] }), { flag: 'wx' })
    await rename(temporary, path)
  }
  finally {
    await unlink(temporary).catch(() => {})
  }
}

function strings(values: unknown): values is string[] {
  return Array.isArray(values) && values.every(value => typeof value === 'string')
}

function entry(value: unknown): value is [string, NamedCssGroupPlan] {
  if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string')
    return false
  const group: Partial<NamedCssGroupPlan> | null = value[1]
  return !!group && strings(group.prefix) && strings(group.generated) && strings(group.suffix)
    && typeof group.base === 'string' && group.base.length > 0
    && Array.isArray(group.pages)
    && group.pages.every(page => page && strings(page.styles) && typeof page.css === 'string')
}

export async function loadServeCssGroups(path: string): Promise<ReadonlyMap<string, NamedCssGroupPlan>> {
  const data = JSON.parse(await readFile(path, 'utf8'))
  if (data?.version !== 1 || !Array.isArray(data.groups) || !data.groups.every(entry))
    throw new Error(`Invalid STX stylesheet group artifact at ${path}. Rebuild the static styles before serving them.`)
  return new Map(data.groups)
}

/** Recognize generated assets eligible for stronger compression from build data. */
export function serveCssGroupHashes(groups: ReadonlyMap<string, NamedCssGroupPlan>): ReadonlySet<string> {
  const hashes = new Set<string>()
  for (const { base, pages } of groups.values()) {
    hashes.add(cssServeAssetHash(base))
    for (const page of pages) {
      if (page.css) hashes.add(cssServeAssetHash(page.css))
    }
  }
  return hashes
}

/** The public link always identifies build bytes. Request-only rules stay inline. */
export function reuseServeCssGroup(
  html: string,
  groups: ReadonlyMap<string, NamedCssGroupPlan>,
  csp?: Partial<CspConfig>,
): string {
  if (!html.includes('stx-css-group') || !allowsLocalStylesheets(csp)) return html
  const declaration = namedCssGroup(html)
  const group = declaration?.bundled && groups.get(declaration.name)
  if (!group) return html
  const styles = readDocumentStyles(html, getCssServeAsset)
  if (!styles) return html

  const generatedIndex = styles.findIndex(style => style.kind === 'generated')
  const prefix = styles.slice(0, generatedIndex).map(style => style.css)
  const after = styles.slice(generatedIndex + 1)
  const suffix = after.filter(style => style.kind === 'shared').map(style => style.css)
  if (!orderedSubset(prefix, group.prefix) || !orderedSubset(suffix, group.suffix))
    return html
  const generated = planCssRemainder(group.generated, splitTopLevelCss(styles[generatedIndex]!.css))
  if (!generated) return html
  // Keep shared suffix declarations after the generated rules and before
  // page-local styles, as in the static group.
  const privateCss = generated.length ? [...generated, ...suffix].join('\n') : ''
  if (/<\/style/i.test(privateCss)) return html

  const local = after.filter(style => style.kind === 'local').map(style => style.css)
  const page = group.pages.find(page => local.length === page.styles.length && local.every((style, index) => style === page.styles[index]))
  const baseHash = registerCssServeAsset(group.base)
  if (!baseHash) return html
  const pageHash = page?.css ? registerCssServeAsset(page.css) : undefined
  const link = (hash: string): string => `<link data-css="group" rel="stylesheet" href="/_stx/css.${hash}.css">`
  const remainder = privateCss ? `<style data-stx-css-group>${privateCss}</style>` : ''
  return replaceDocumentStyles(html, styles, (style, index) => {
    if (index === 0) return link(baseHash) + remainder + (pageHash ? link(pageHash) : '')
    if (style.kind !== 'local' || pageHash) return ''
    return `<style data-stx-css-group>${style.css}</style>`
  })
}
