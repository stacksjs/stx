/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * STX Head Management
 *
 * Manage document head (title, meta, links, scripts) with a simple API.
 *
 * @example
 * ```typescript
 * import { useHead, useSeoMeta, definePageMeta } from 'stx'
 *
 * // Full control
 * useHead({
 *   title: 'My Page',
 *   meta: [{ name: 'description', content: '...' }]
 * })
 *
 * // SEO shorthand
 * useSeoMeta({
 *   title: 'My Page',
 *   description: 'Page description',
 *   ogImage: '/og.png'
 * })
 *
 * // Page configuration
 * definePageMeta({
 *   title: 'My Page',
 *   layout: 'default'
 * })
 * ```
 */
import { replaceDirectiveCalls, reportDirectiveFailure, splitTopLevelArgs } from './directive-arguments'
import { headScriptAttributes, inlineScriptContent } from './document-shell'
import { ErrorCodes } from './error-handling'
import { resolveMetaArguments } from './meta-arguments'
import { normalizeHeadKeys, USE_HEAD_KEYS } from './head-keys'

// =============================================================================
// Types
// =============================================================================

export interface MetaTag {
  name?: string
  property?: string
  content: string
  httpEquiv?: string
  charset?: string
  /** The media query this tag applies to, as with a `theme-color` per color scheme. */
  media?: string
}

export interface LinkTag {
  rel: string
  href: string
  type?: string
  sizes?: string
  crossorigin?: string
  as?: string
  media?: string
}

export interface ScriptTag {
  src?: string
  type?: string
  async?: boolean
  defer?: boolean
  /** Execute trusted inline classic JavaScript before the runtime on a full document load. */
  beforeRuntime?: boolean
  content?: string
  id?: string
}

export interface HeadConfig {
  title?: string
  // eslint-disable-next-line pickier/no-unused-vars
  titleTemplate?: string | ((title: string) => string)
  base?: { href?: string; target?: string }
  meta?: MetaTag[]
  link?: LinkTag[]
  script?: ScriptTag[]
  style?: { content: string; type?: string }[]
  htmlAttrs?: Record<string, string>
  bodyAttrs?: Record<string, string>
}

export interface SeoMeta {
  title?: string
  titleTemplate?: string
  description?: string
  keywords?: string | string[]
  author?: string
  robots?: string
  canonical?: string
  // Open Graph
  ogTitle?: string
  ogDescription?: string
  ogImage?: string
  /** Describes the image for people who cannot see it. Also the card's alt. */
  ogImageAlt?: string
  /** Pixel size, so a scraper can lay the card out before fetching the image. */
  ogImageWidth?: number
  ogImageHeight?: number
  /** MIME type, `image/jpeg` */
  ogImageType?: string
  ogUrl?: string
  ogType?: string
  ogSiteName?: string
  ogLocale?: string
  // Profile (for `ogType: 'profile'`, which is otherwise nobody's profile)
  profileFirstName?: string
  profileLastName?: string
  profileUsername?: string
  // Twitter
  twitterCard?: 'summary' | 'summary_large_image' | 'app' | 'player'
  twitterTitle?: string
  twitterDescription?: string
  twitterImage?: string
  /** Defaults to `ogImageAlt` when the card falls back to `ogImage`. */
  twitterImageAlt?: string
  twitterSite?: string
  twitterCreator?: string
  // Article (for blog posts)
  articleAuthor?: string
  articlePublishedTime?: string
  articleModifiedTime?: string
  articleSection?: string
  articleTags?: string[]
}

/**
 * Layouts that exist on disk, augmented by the generated
 * `<state-dir>/layout-types.d.ts` (stacksjs/stx#1879).
 *
 * Empty here on purpose. A project that has not generated the declaration —
 * or has not added the state directory to its tsconfig — keeps `layout` typed
 * as `string`, so nothing breaks; a project that has gets a type error for a
 * name with no layout behind it.
 */
export interface KnownLayouts {}

/**
 * A layout name: the generated union when one is available, otherwise any
 * string.
 *
 * `keyof KnownLayouts` is `never` while the interface is empty, which is what
 * makes the fallback work.
 */
export type LayoutName = keyof KnownLayouts extends never ? string : keyof KnownLayouts

export interface PageMeta {
  title?: string
  description?: string
  /** Static HTTP response status for this page. */
  status?: number
  /** Use false on pages that render live or request-specific data. */
  cache?: boolean
  /**
   * Layout for this page, by name (`'app'` → `<layoutsDir>/app.stx`), or
   * `false` for none — the same as `@nolayout`.
   *
   * Precedence: `@extends`/`@layout` in the template wins, then this, then an
   * auto-discovered `_layout.stx`, then `defaultLayout`.
   *
   * Do NOT hand-write `<meta name="stx-layout" content="…">` instead. That tag
   * is stx *output*: the router reads it to decide between a fragment swap and
   * a full-document swap, and a page asserting a group it does not belong to
   * mis-routes rather than mis-styles. This field is the authoring surface; the
   * meta tag is derived from the layout that actually resolved (#1879).
   *
   * Typed as the union of layouts on disk when the generated
   * `<state-dir>/layout-types.d.ts` is in scope, so a typo is a type error
   * rather than an unlayouted page.
   */
  layout?: LayoutName | false
  middleware?: string | string[]
  transition?: string | { name: string; mode?: string }
  keepAlive?: boolean
  // eslint-disable-next-line pickier/no-unused-vars
  key?: string | ((route: unknown) => string)
  validate?: (route: { params: Record<string, string> }) => boolean | Promise<boolean>
  [key: string]: unknown
}

// =============================================================================
// Head State
// =============================================================================

/** Current head configuration */
let currentHead: HeadConfig = {}

/** Head config stack for nested components */
const headStack: HeadConfig[] = []

/** Page meta for current page */
let currentPageMeta: PageMeta = {}

/**
 * Get the current accumulated head config.
 */
export function getHead(): HeadConfig {
  return currentHead
}

/**
 * Get current page meta.
 */
export function getPageMeta(): PageMeta {
  return currentPageMeta
}

/**
 * Reset head state (for SSR).
 */
export function resetHead(): void {
  currentHead = {}
  headStack.length = 0
  currentPageMeta = {}
}

// =============================================================================
// useHead
// =============================================================================

/**
 * Set document head configuration.
 *
 * @example
 * ```typescript
 * useHead({
 *   title: 'My Page',
 *   meta: [
 *     { name: 'description', content: 'Page description' },
 *     { property: 'og:image', content: '/og.png' }
 *   ],
 *   link: [
 *     { rel: 'canonical', href: 'https://example.com/page' }
 *   ],
 *   script: [
 *     { src: 'https://example.com/analytics.js', async: true }
 *   ]
 * })
 * ```
 */
export function useHead(config: HeadConfig): void {
  // Merge with current head. `links` reads as `link`, and an unknown key is
  // warned about once rather than dropped without a word (head-keys.ts).
  currentHead = mergeHeadConfigs(currentHead, normalizeHeadKeys(config, { known: USE_HEAD_KEYS, source: 'useHead()' }))
}

/**
 * Merge two head configs.
 */
/** A page can replace the application identity without retaining its old metadata. */
function mergeHeadTags<T>(base: T[] | undefined, override: T[] | undefined, identity: (tag: T) => string | undefined): T[] {
  if (!override || override.length === 0)
    return base ? [...base] : []
  if (!base || base.length === 0)
    return [...override]

  const merged = [...base]
  const indexByKey = new Map<string, number>()
  for (let i = 0; i < merged.length; i++) {
    const key = identity(merged[i]!)
    if (key && !indexByKey.has(key))
      indexByKey.set(key, i)
  }
  for (let i = 0; i < override.length; i++) {
    const tag = override[i]!
    const key = identity(tag)
    const index = key ? indexByKey.get(key) : undefined
    if (index === undefined) {
      if (key) indexByKey.set(key, merged.length)
      merged.push(tag)
    }
    else {
      merged[index] = tag
    }
  }
  return merged
}

/**
 * A page's metas replace the ones the app set under the same name.
 *
 * `media` narrows that: two `theme-color` metas for light and dark are two
 * tags. A tag without `media` replaces every one of its name, because a
 * browser uses the first that matches and would go on using the app's.
 *
 * Tags that repeat a name within one call (`article:tag`, several `og:image`)
 * are a list the page wrote, so all of them stay.
 */
function mergeMetaTags(base: MetaTag[] = [], override: MetaTag[] = []): MetaTag[] {
  const nameOf = (tag: MetaTag): string | undefined => tag.name || tag.property || (tag.httpEquiv ? `http:${tag.httpEquiv}` : undefined)
  const pending = new Set(override)
  const merged: MetaTag[] = []
  for (const tag of base) {
    const name = nameOf(tag)
    const replacements = name
      ? override.filter(other => nameOf(other) === name && (!other.media || !tag.media || other.media === tag.media))
      : []
    if (replacements.length === 0)
      merged.push(tag)
    // The first tag replaced gives its place to all of its replacements.
    for (const replacement of replacements) {
      if (pending.delete(replacement))
        merged.push(replacement)
    }
  }
  return [...merged, ...pending]
}

export function mergeHeadConfigs(base: HeadConfig, override: HeadConfig): HeadConfig {
  return {
    title: override.title ?? base.title,
    titleTemplate: override.titleTemplate ?? base.titleTemplate,
    base: override.base ?? base.base,
    meta: mergeMetaTags(base.meta, override.meta),
    link: mergeHeadTags(base.link, override.link, tag => ['icon', 'apple-touch-icon', 'canonical'].includes(tag.rel || '') ? [tag.rel, tag.type, tag.media, tag.sizes].join(':') : undefined),
    script: [...(base.script || []), ...(override.script || [])],
    style: [...(base.style || []), ...(override.style || [])],
    htmlAttrs: { ...base.htmlAttrs, ...override.htmlAttrs },
    bodyAttrs: { ...base.bodyAttrs, ...override.bodyAttrs }
  }
}

// =============================================================================
// useSeoMeta
// =============================================================================

/**
 * Set SEO meta tags with a simplified API.
 *
 * @example
 * ```typescript
 * useSeoMeta({
 *   title: 'My Page',
 *   description: 'This is my awesome page',
 *   ogImage: 'https://example.com/og.png',
 *   twitterCard: 'summary_large_image'
 * })
 * ```
 */
export function useSeoMeta(config: SeoMeta): void {
  useHead(seoMetaToHeadConfig(config))
}

/**
 * Convert SEO metadata into a head configuration without mutating global state.
 */
export function seoMetaToHeadConfig(config: SeoMeta): HeadConfig {
  const meta: MetaTag[] = []

  // Basic meta
  if (config.description) {
    meta.push({ name: 'description', content: config.description })
  }
  if (config.keywords) {
    const keywords = Array.isArray(config.keywords)
      ? config.keywords.join(', ')
      : config.keywords
    meta.push({ name: 'keywords', content: keywords })
  }
  if (config.author) {
    meta.push({ name: 'author', content: config.author })
  }
  if (config.robots) {
    meta.push({ name: 'robots', content: config.robots })
  }

  // Open Graph
  const ogTitle = config.ogTitle ?? config.title
  const ogDescription = config.ogDescription ?? config.description

  if (ogTitle) {
    meta.push({ property: 'og:title', content: ogTitle })
  }
  if (ogDescription) {
    meta.push({ property: 'og:description', content: ogDescription })
  }
  if (config.ogImage) {
    meta.push({ property: 'og:image', content: config.ogImage })

    // Structured properties follow the og:image they describe; a scraper
    // attaches each one to the most recent og:image before it.
    if (config.ogImageType)
      meta.push({ property: 'og:image:type', content: config.ogImageType })
    if (config.ogImageWidth)
      meta.push({ property: 'og:image:width', content: String(config.ogImageWidth) })
    if (config.ogImageHeight)
      meta.push({ property: 'og:image:height', content: String(config.ogImageHeight) })
    if (config.ogImageAlt)
      meta.push({ property: 'og:image:alt', content: config.ogImageAlt })
  }
  if (config.ogUrl) {
    meta.push({ property: 'og:url', content: config.ogUrl })
  }
  if (config.ogType) {
    meta.push({ property: 'og:type', content: config.ogType })
  }
  if (config.ogSiteName) {
    meta.push({ property: 'og:site_name', content: config.ogSiteName })
  }
  if (config.ogLocale) {
    meta.push({ property: 'og:locale', content: config.ogLocale })
  }
  if (config.profileFirstName) {
    meta.push({ property: 'profile:first_name', content: config.profileFirstName })
  }
  if (config.profileLastName) {
    meta.push({ property: 'profile:last_name', content: config.profileLastName })
  }
  if (config.profileUsername) {
    meta.push({ property: 'profile:username', content: config.profileUsername })
  }

  // Twitter
  const twitterTitle = config.twitterTitle ?? config.title
  const twitterDescription = config.twitterDescription ?? config.description
  const twitterImage = config.twitterImage ?? config.ogImage

  if (config.twitterCard) {
    meta.push({ name: 'twitter:card', content: config.twitterCard })
  }
  if (twitterTitle) {
    meta.push({ name: 'twitter:title', content: twitterTitle })
  }
  if (twitterDescription) {
    meta.push({ name: 'twitter:description', content: twitterDescription })
  }
  if (twitterImage) {
    meta.push({ name: 'twitter:image', content: twitterImage })

    // The Open Graph alt describes a different picture when the card has its
    // own image, so it is only borrowed when the card falls back to ogImage.
    const twitterImageAlt = config.twitterImageAlt ?? (config.twitterImage ? undefined : config.ogImageAlt)
    if (twitterImageAlt)
      meta.push({ name: 'twitter:image:alt', content: twitterImageAlt })
  }
  if (config.twitterSite) {
    meta.push({ name: 'twitter:site', content: config.twitterSite })
  }
  if (config.twitterCreator) {
    meta.push({ name: 'twitter:creator', content: config.twitterCreator })
  }

  // Article meta
  if (config.articleAuthor) {
    meta.push({ property: 'article:author', content: config.articleAuthor })
  }
  if (config.articlePublishedTime) {
    meta.push({ property: 'article:published_time', content: config.articlePublishedTime })
  }
  if (config.articleModifiedTime) {
    meta.push({ property: 'article:modified_time', content: config.articleModifiedTime })
  }
  if (config.articleSection) {
    meta.push({ property: 'article:section', content: config.articleSection })
  }
  if (config.articleTags) {
    for (const tag of config.articleTags) {
      meta.push({ property: 'article:tag', content: tag })
    }
  }

  // Canonical link
  const link: LinkTag[] = []
  if (config.canonical) {
    link.push({ rel: 'canonical', href: config.canonical })
  }

  return {
    title: config.title,
    titleTemplate: config.titleTemplate,
    meta,
    link,
  }
}

// =============================================================================
// definePageMeta
// =============================================================================

/**
 * Define page-level metadata.
 *
 * @example
 * ```typescript
 * definePageMeta({
 *   title: 'Dashboard',
 *   layout: 'admin',
 *   middleware: ['auth', 'admin'],
 *   keepAlive: true
 * })
 * ```
 */
export function definePageMeta(config: PageMeta): void {
  currentPageMeta = { ...currentPageMeta, ...config }

  // Also set title/description in head
  if (config.title || config.description) {
    useSeoMeta({
      title: config.title,
      description: config.description
    })
  }
}

// =============================================================================
// useTitle
// =============================================================================

/**
 * Set just the page title.
 *
 * @example
 * ```typescript
 * useTitle('My Page')
 * useTitle(() => `${productName} - My Store`)
 * ```
 */
export function usePageTitle(title: string | (() => string)): void {
  const resolvedTitle = typeof title === 'function' ? title() : title
  useHead({ title: resolvedTitle })
}

// =============================================================================
// Head Rendering
// =============================================================================

/**
 * Render head config to HTML string.
 */
export function renderHead(config: HeadConfig = currentHead): string {
  const parts: string[] = []

  // Title
  if (config.title) {
    let title = config.title
    if (config.titleTemplate) {
      title = typeof config.titleTemplate === 'function'
        ? config.titleTemplate(title)
        : config.titleTemplate.replace('%s', title)
    }
    parts.push(`<title>${escapeHtml(title)}</title>`)
  }

  // Base
  if (config.base) {
    const attrs = Object.entries(config.base)
      .map(([k, v]) => `${k}="${escapeHtml(v)}"`)
      .join(' ')
    parts.push(`<base ${attrs}>`)
  }

  // Meta tags
  for (const meta of config.meta || []) {
    const attrs = Object.entries(meta)
      .filter(([_, v]) => v !== undefined)
      .map(([k, v]) => {
        const key = k === 'httpEquiv' ? 'http-equiv' : k
        return `${key}="${escapeHtml(String(v))}"`
      })
      .join(' ')
    parts.push(`<meta ${attrs}>`)
  }

  // Link tags
  for (const link of config.link || []) {
    const attrs = Object.entries(link)
      .filter(([_, v]) => v !== undefined)
      .map(([k, v]) => `${k}="${escapeHtml(String(v))}"`)
      .join(' ')
    parts.push(`<link ${attrs}>`)
  }

  // Script tags
  for (const script of config.script || []) {
    const { content } = script
    const attrs = headScriptAttributes({ ...script })
    const attrStr = Object.entries(attrs)
      .filter(([_, v]) => v !== undefined)
      .map(([k, v]) => {
        if (typeof v === 'boolean') return v ? k : ''
        return `${k}="${escapeHtml(String(v))}"`
      })
      .filter(Boolean)
      .join(' ')

    if (content) {
      parts.push(`<script ${attrStr}>${inlineScriptContent(script)}</script>`)
    }
else {
      parts.push(`<script ${attrStr}></script>`)
    }
  }

  // Style tags
  for (const style of config.style || []) {
    const type = style.type ? ` type="${style.type}"` : ''
    parts.push(`<style${type}>${style.content}</style>`)
  }

  return parts.join('\n')
}

/**
 * Get HTML attributes string.
 */
export function renderHtmlAttrs(config: HeadConfig = currentHead): string {
  if (!config.htmlAttrs) return ''
  return Object.entries(config.htmlAttrs)
    .map(([k, v]) => `${k}="${escapeHtml(v)}"`)
    .join(' ')
}

/**
 * Get body attributes string.
 */
export function renderBodyAttrs(config: HeadConfig = currentHead): string {
  if (!config.bodyAttrs) return ''
  return Object.entries(config.bodyAttrs)
    .map(([k, v]) => `${k}="${escapeHtml(v)}"`)
    .join(' ')
}

/**
 * Escape HTML entities.
 */
function escapeHtml(str: string): string {
  const len = str.length
  let out = ''
  let last = 0
  for (let i = 0; i < len; i++) {
    const code = str.charCodeAt(i)
    let esc: string | null = null
    if (code === 38) esc = '&amp;'
    else if (code === 60) esc = '&lt;'
    else if (code === 62) esc = '&gt;'
    else if (code === 34) esc = '&quot;'
    else if (code === 39) esc = '&#039;'
    if (esc !== null) {
      if (last !== i) out += str.slice(last, i)
      out += esc
      last = i + 1
    }
  }
  if (last === 0) return str
  return last < len ? out + str.slice(last) : out
}

// =============================================================================
// Client-side Head Updates
// =============================================================================

/**
 * Apply head config to the actual document (client-side).
 */
export function applyHead(config: HeadConfig = currentHead): void {
  if (typeof document === 'undefined') return

  // Update title
  if (config.title) {
    let title = config.title
    if (config.titleTemplate) {
      title = typeof config.titleTemplate === 'function'
        ? config.titleTemplate(title)
        : config.titleTemplate.replace('%s', title)
    }
    document.title = title
  }

  // Update meta tags
  for (const meta of config.meta || []) {
    const selector = meta.name
      ? `meta[name="${meta.name}"]`
      : meta.property
        ? `meta[property="${meta.property}"]`
        : null

    if (selector) {
      const media = meta.media || ''
      let el: Element | undefined = [...document.querySelectorAll(selector)].find(tag => (tag.getAttribute('media') || '') === media)
      if (!el) {
        el = document.createElement('meta')
        if (meta.name) el.setAttribute('name', meta.name)
        if (meta.property) el.setAttribute('property', meta.property)
        if (media) el.setAttribute('media', media)
        document.head.appendChild(el)
      }
      el.setAttribute('content', meta.content)
    }
  }

  // Update link tags
  for (const link of config.link || []) {
    const selector = `link[rel="${link.rel}"]${link.href ? `[href="${link.href}"]` : ''}`
    let el = document.querySelector(selector)
    if (!el) {
      el = document.createElement('link')
      document.head.appendChild(el)
    }
    for (const [key, value] of Object.entries(link)) {
      if (value !== undefined) {
        el.setAttribute(key, String(value))
      }
    }
  }

  // Update html attributes.
  // `class` merges instead of replacing — the pre-paint color-mode boot script
  // owns a class on this same element, and setAttribute('class', …) would drop
  // it and flash the wrong theme. Kept in step with the runtime impl in
  // signals.ts (stacksjs/stx#1798); see CLAUDE.md on the dual implementations.
  if (config.htmlAttrs) {
    for (const [key, value] of Object.entries(config.htmlAttrs)) {
      if (key === 'class') {
        for (const cls of String(value).split(/\s+/).filter(Boolean))
          document.documentElement.classList.add(cls)
      }
      else {
        document.documentElement.setAttribute(key, value)
      }
    }
  }

  // Update body attributes
  if (config.bodyAttrs) {
    for (const [key, value] of Object.entries(config.bodyAttrs)) {
      document.body.setAttribute(key, value)
    }
  }
}

// =============================================================================
// Template Directive Processing
// =============================================================================

/**
 * Process @head directive.
 *
 * @example
 * ```html
 * @head
 *   <title>My Page</title>
 *   <meta name="description" content="...">
 * @endhead
 * ```
 */
export function processHeadDirective(content: string): { content: string; headContent: string } {
  if (!content.includes('@head'))
    return { content, headContent: '' }

  let headContent = ''

  const processed = content.replace(
    /@head\s*([\s\S]*?)@endhead/g,
    (_, inner) => {
      headContent += inner.trim() + '\n'
      return ''
    }
  )

  return { content: processed, headContent: headContent.trim() }
}

/**
 * Process @title directive.
 *
 * @example
 * ```html
 * @title('My Page Title')
 * @title(pageTitle)
 * ```
 */
export function processTitleDirective(
  content: string,
  context: Record<string, unknown>
): string {
  if (!content.includes('@title'))
    return content

  return content.replace(
    /@title\s*\(\s*(?:(['"`])(.+?)\1|([^)]+))\s*\)/g,
    (_, quote, quotedTitle, unquotedTitle) => {
      // If quoted, use literal string; otherwise evaluate from context
      const resolvedTitle = quote
        ? quotedTitle
        : (context[(unquotedTitle || '').trim()] as string) ?? unquotedTitle
      const existing = (context.__stx_runtime_head as HeadConfig | undefined) ?? {}
      context.__stx_runtime_head = mergeHeadConfigs(existing, { title: resolvedTitle })
      return ''
    }
  )
}

/**
 * Process @meta directive.
 *
 * Stages each tag on the render's head. Reached only when the render has no
 * custom directives, since the registered `metaDirective` (seo.ts) takes every
 * `@meta` first; both resolve their arguments with `resolveMetaArguments`, so
 * a quoted value is text and anything else is an expression.
 *
 * @example
 * ```html
 * @meta('description', 'Page description')
 * @meta('og:image', ogImageUrl)
 * @meta('author', post.author)
 * ```
 */
export function processMetaDirective(
  content: string,
  context: Record<string, unknown>,
  filePath: string = '',
): string {
  if (!content.includes('@meta'))
    return content

  return replaceDirectiveCalls(content, /(?<![\w$@])@meta\s*\(/g, (args, call) => {
    const resolved = resolveMetaArguments(splitTopLevelArgs(args), context)
    if (resolved.kind === 'error')
      return reportDirectiveFailure('Meta', call, resolved.message, filePath, resolved.code)
    if (resolved.kind === 'tag') {
      const existing = (context.__stx_runtime_head as HeadConfig | undefined) ?? {}
      context.__stx_runtime_head = mergeHeadConfigs(existing, { meta: [resolved.tag] })
    }
    return ''
  }, call => reportDirectiveFailure('Meta', call, 'the call has no closing parenthesis', filePath, ErrorCodes.INVALID_DIRECTIVE_SYNTAX))
}

// =============================================================================
// Exports
// =============================================================================

export {
  usePageTitle as useTitle
}
