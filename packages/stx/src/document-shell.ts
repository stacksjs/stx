/**
 * Document Shell Generator
 *
 * Auto-generates the HTML document wrapper around page content.
 * No .stx file needs to write <!DOCTYPE>, <html>, <head>, or <body>.
 * The shell is configured via stx.config.ts `app.head` and enhanced
 * at build/serve time with runtime scripts, CSS, and meta tags.
 *
 * @module document-shell
 */

import { headCloseIndex } from './document-tags'
import { BEFORE_RUNTIME_SCRIPT_MARKER, headInsertionPoint } from './head-injection'
import { scanHtmlTags } from './html-masking'
import type { ColorModeBootConfig } from './color-mode-boot'
import type { AppHeadConfig } from './types/config-types'
import { generateColorModeBootScript } from './color-mode-boot'

/**
 * A component's root is wrapped in `<div data-stx-component-wrapper>` to carry
 * its scope. The wrapper is bookkeeping, not layout: as a grid or flex item it
 * took the track and broke `grid-template-columns` and `.parent > .child`
 * selectors, so it generates no box of its own. A deferred island
 * (`stx-hydrate`) keeps one, because its visibility trigger observes it and an
 * element with no box never intersects.
 *
 * The cost of generating no box is that the wrapper is still an ELEMENT to a
 * selector. Sibling-margin utilities set their margin on the parent's direct
 * children -- `space-y-*` and `space-x-*` compile to `> * + *` or
 * `> :not([hidden]) ~ :not([hidden])` -- so when that child is a component the
 * margin lands here and is dropped, and the component renders flush against
 * what is above it with nothing said (stacksjs/stx#2178). `gap` is unaffected,
 * because flex and grid items are this wrapper's children, which is the same
 * reason the rule exists.
 *
 * The wrapper cannot simply be dropped in favour of putting the scope on the
 * component's own root: the native host identifies component boundaries by this
 * attribute and UIKit and Android do not implement `display: contents`, so
 * `scopeOnRootElement` takes the root only where a wrapper would be hoisted out
 * by the parser. Letting it take an ordinary root as well fails 55 tests across
 * the native host, shared overlays, forms and popovers.
 */
export const COMPONENT_WRAPPER_RULE = '[data-stx-component-wrapper]:not([stx-hydrate]){display:contents}'

/**
 * Inline x-cloak rule shipped in the SSR <head> (stacksjs/stx#1736).
 *
 * Must be parsed by the browser BEFORE first paint — so it goes in the head
 * as static markup, not injected by the runtime script (which runs after the
 * body has already painted, the window where false `:if` branches / hidden
 * `:show` elements flash). The `data-stx-cloak` marker makes injection
 * idempotent. The runtime's own late injection (signals.ts) is retained as a
 * belt-and-suspenders for SPA-nav fragments that arrive without SSR head
 * emission.
 */
export const CLOAK_STYLE = `<style data-stx-cloak>[x-cloak]{display:none !important}${COMPONENT_WRAPPER_RULE}</style>`

/**
 * Markers recording which `<html>` attributes stx itself wrote from `htmlAttrs`
 * (stacksjs/stx#1798).
 *
 * The router needs them to reconcile the root element across an SPA layout
 * change. It cannot just diff `<html>` against the incoming document: by then
 * the color-mode boot script has added its own `dark` class / `data-theme`, and
 * `animation.ts` has added `data-reduced-motion`, none of which exist in the
 * server response — a blind diff would strip them on every navigation and
 * flash the wrong theme. These say exactly what stx put there, so the router
 * can remove precisely that much and leave runtime state alone.
 *
 * `class` is tracked separately because it is the one attribute that gets
 * *merged* into at runtime, so it has to be reconciled token-by-token rather
 * than replaced wholesale.
 */
export const HTML_ATTRS_MARKER = 'data-stx-html-attrs'
export const HTML_CLASS_MARKER = 'data-stx-html-class'

/** Attribute names safe to emit unquoted-name into an open tag. */
const SAFE_ATTR_NAME = /^[A-Za-z_:][\w:.-]*$/

function escapeAttr(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Escape a value being emitted as element TEXT rather than as an attribute.
 *
 * `<title>` is RCDATA: markup inside it is not parsed, but the closing tag is
 * still recognised, so an unescaped title containing a closing title tag ends
 * the element early and everything after it is parsed as markup. A title is
 * routinely user-influenced — frontmatter, a server script, a database row —
 * which made this a stored XSS (stacksjs/stx#1792, part one item 4).
 *
 * Escaping `<` is what closes it; `&` is escaped too so an existing entity in a
 * legitimate title round-trips instead of being double-decoded.
 */
function escapeText(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Emit `k="v"` pairs with every value attribute-escaped. */
/**
 * The identity of a `<meta>` tag, for deduplication.
 *
 * Shared by both places that merge config head tags into a page, because they
 * disagreed: injectConfigHeadTags deduped and generateDocumentShell just
 * concatenated, so the same `app.head.meta` produced one `<meta charset>` on a
 * page that owned its document and two on a page built through the shell
 * (stacksjs/stx#1840). One key, one answer.
 *
 * Returns '' for a tag with no identifying attribute, which the callers treat
 * as "cannot dedup, keep it".
 */
export function metaDedupKey(m: Record<string, string>): string {
  if (m.name)
    return `name="${m.name}"`
  if (m.property)
    return `property="${m.property}"`
  if (m.charset != null)
    return 'charset='
  if (m['http-equiv'])
    return `http-equiv="${m['http-equiv']}"`
  return ''
}

/** A `<meta>` tag's attributes, lowercased names; null for any other tag. */
function metaAttributes(tag: string): Record<string, string> | null {
  const open = /^\s*<meta\b([^>]*)>/i.exec(tag)
  if (!open) return null
  const attrs: Record<string, string> = {}
  for (const match of open[1].matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g))
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? ''
  return attrs
}

function attrPairs(entries: Record<string, unknown>, skip?: (key: string) => boolean): string {
  return Object.entries(entries)
    .filter(([k]) => !skip?.(k))
    .map(([k, v]) => `${k}="${escapeAttr(String(v))}"`)
    .join(' ')
}

/**
 * The body of an inline head script. A JSON data block (`application/ld+json`,
 * `application/json`, an importmap) gets `</` escaped as `<\/`, which JSON reads
 * as the same `/`, so a value containing `</script>` cannot close the block
 * and open markup of its own. JavaScript is left alone: `<\/` is only
 * equivalent inside a string literal.
 */
export function inlineScriptContent(s: { content?: unknown, type?: unknown }): string {
  const content = String(s.content)
  const type = typeof s.type === 'string' ? s.type.trim().toLowerCase() : ''
  return /json$|^importmap$/.test(type) ? content.replace(/<\//g, '<\\/') : content
}

/** Serialize the opt-in separately from ordinary HTML attributes. */
export function headScriptAttributes(script: Record<string, unknown>): Record<string, unknown> {
  const { content, beforeRuntime, ...attributes } = script
  if (beforeRuntime !== true) return attributes

  const type = String(attributes.type ?? '').trim().toLowerCase()
  if (typeof content !== 'string' || !content.trim() || attributes.src || attributes.async || attributes.defer
    || (type && type !== 'text/javascript' && type !== 'application/javascript'))
    throw new Error('A beforeRuntime head script must be synchronous inline JavaScript.')
  delete attributes.async
  delete attributes.defer
  return { ...attributes, [BEFORE_RUNTIME_SCRIPT_MARKER]: '' }
}

/**
 * An inline head `<script>` with its attributes. `useHead({ script: [{ type:
 * 'application/ld+json', id, content }] })` has to reach the browser as the
 * data block it declared, not as JavaScript, so `type`, `id` and the rest are
 * kept and only `content` becomes the body.
 */
function inlineScriptTag(s: Record<string, unknown>): string {
  const attrs = attrPairs(headScriptAttributes(s))
  return `<script${attrs ? ` ${attrs}` : ''}>${inlineScriptContent(s)}</script>`
}

/**
 * Build the attribute string for the shell's `<html>` open tag.
 *
 * `htmlAttrs.lang` wins over the `lang` option so `useHead({ htmlAttrs: { lang } })`
 * is not emitted twice (two `lang=` attributes on one element is a parse error
 * that browsers resolve by keeping the first — i.e. silently ignoring the
 * more specific one).
 *
 * @param htmlAttrs - Attributes from config `app.head.htmlAttrs` / `useHead()`
 * @param lang - The `lang` option, used unless `htmlAttrs.lang` overrides it
 * @returns Leading-space-prefixed attribute string, e.g. ` lang="en" class="marketing"`
 */
export function buildHtmlAttrs(htmlAttrs: Record<string, string> = {}, lang: string = 'en'): string {
  const rest: string[] = []
  const managed: string[] = []
  let className = ''
  let resolvedLang = lang

  for (const [rawName, value] of Object.entries(htmlAttrs || {})) {
    if (value == null)
      continue
    const name = rawName.trim()
    if (!SAFE_ATTR_NAME.test(name))
      continue
    const lower = name.toLowerCase()
    if (lower === 'lang') {
      resolvedLang = String(value)
      continue
    }
    if (lower === 'class') {
      className = String(value).trim()
      continue
    }
    rest.push(` ${name}="${escapeAttr(String(value))}"`)
    managed.push(name)
  }

  let out = ` lang="${escapeAttr(resolvedLang)}"`
  if (className)
    out += ` class="${escapeAttr(className)}"`
  out += rest.join('')
  // Markers only when there is something for the router to undo.
  if (className)
    out += ` ${HTML_CLASS_MARKER}="${escapeAttr(className)}"`
  if (managed.length)
    out += ` ${HTML_ATTRS_MARKER}="${escapeAttr(managed.join(' '))}"`
  return out
}

/**
 * Merge a page's `htmlAttrs` over the config's.
 *
 * Per-key override, except `class`, which unions: a global
 * `app.head.htmlAttrs.class` (`h-full`, a font class, …) shouldn't silently
 * vanish the moment one page adds a class of its own. Same rule as
 * `applyHtmlAttrs`, so "class unions, everything else overrides" holds at every
 * point htmlAttrs are combined.
 */
export function mergeHtmlAttrs(
  base: Record<string, string> = {},
  override: Record<string, string> = {},
): Record<string, string> {
  const merged = { ...base, ...override }
  if (base.class && override.class) {
    const tokens = base.class.split(/\s+/).filter(Boolean)
    for (const token of override.class.split(/\s+/).filter(Boolean)) {
      if (!tokens.includes(token))
        tokens.push(token)
    }
    merged.class = tokens.join(' ')
  }
  return merged
}

/**
 * Merge `htmlAttrs` into a document that rendered its OWN `<html>` tag.
 *
 * `generateDocumentShell` only runs for pages without a shell, so a page or
 * layout that writes `<html>` itself — the common case, and what SSG emits —
 * would otherwise drop `useHead({ htmlAttrs })` entirely. Whether the attribute
 * lands should not depend on who wrote the document element.
 *
 * `class` unions with what the template already put there (the template's own
 * classes are never dropped); every other attribute is overwritten. Only the
 * classes stx contributed are recorded in the marker, so an SPA navigation
 * removes those and leaves the hand-written ones in place.
 */
export function applyHtmlAttrs(html: string, htmlAttrs: Record<string, string> = {}): string {
  if (!htmlAttrs || Object.keys(htmlAttrs).length === 0)
    return html

  const openTag = html.match(/<html\b([^>]*)>/i)
  if (!openTag)
    return html

  const existing: Record<string, string> = {}
  const order: string[] = []
  const attrRe = /([A-Za-z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(openTag[1])) !== null) {
    const name = m[1]
    if (!(name in existing))
      order.push(name)
    existing[name] = m[2] ?? m[3] ?? m[4] ?? ''
  }

  const addedClasses: string[] = []
  const managed: string[] = []

  for (const [rawName, value] of Object.entries(htmlAttrs)) {
    if (value == null)
      continue
    const name = rawName.trim()
    if (!SAFE_ATTR_NAME.test(name))
      continue
    const lower = name.toLowerCase()

    if (lower === 'class') {
      const present = (existing.class || '').split(/\s+/).filter(Boolean)
      for (const token of String(value).split(/\s+/).filter(Boolean)) {
        if (!present.includes(token)) {
          present.push(token)
          addedClasses.push(token)
        }
      }
      if (!('class' in existing))
        order.push('class')
      existing.class = present.join(' ')
      continue
    }

    if (!(name in existing))
      order.push(name)
    existing[name] = String(value)
    if (lower !== 'lang')
      managed.push(name)
  }

  if (addedClasses.length) {
    if (!(HTML_CLASS_MARKER in existing))
      order.push(HTML_CLASS_MARKER)
    existing[HTML_CLASS_MARKER] = addedClasses.join(' ')
  }
  if (managed.length) {
    if (!(HTML_ATTRS_MARKER in existing))
      order.push(HTML_ATTRS_MARKER)
    existing[HTML_ATTRS_MARKER] = managed.join(' ')
  }

  const rebuilt = order.map(name => ` ${name}="${escapeAttr(existing[name])}"`).join('')
  // Function replacement: an attribute value containing `$&` or `$1` would
  // otherwise be re-expanded as a replacement pattern.
  return html.replace(openTag[0], () => `<html${rebuilt}>`)
}

/**
 * Insert the inline x-cloak <style> before </head> if a head exists and the
 * style isn't already present. Idempotent (guards on the data-stx-cloak
 * marker). No-op when the output has no </head> — those paths fall back to
 * the runtime's late injection.
 */
export function injectCloakStyle(html: string): string {
  const fragment = cloakStyleFragment(html)
  if (fragment === null)
    return html
  const headCloseIdx = headCloseIndex(html)
  return `${html.slice(0, headCloseIdx)}${fragment}${html.slice(headCloseIdx)}`
}

/**
 * The same decision as `injectCloakStyle`, without the splice
 * (stacksjs/stx#1945).
 *
 * Returns what belongs before `</head>`, or null when nothing does -- the style
 * is already present, or there is no head to put it in. A caller collecting
 * several of these rebuilds the document once instead of once each; the guards
 * stay here, because whether this applies is this module's business.
 */
export function cloakStyleFragment(html: string): string | null {
  if (html.includes('data-stx-cloak'))
    return null
  if (headCloseIndex(html) === -1)
    return null
  return `${CLOAK_STYLE}\n`
}

/**
 * Pull the page's own `<link>` / `<style>` off the front of a fragment so the
 * shell can put them in `<head>` where they belong.
 *
 * A fragment page (no `<html>/<head>/<body>` of its own) writes its font links
 * and scoped styles at the top of the file. Without this they land verbatim in
 * `<body>`, which *renders* fine — browsers honour `<link>` and `<style>` in
 * body — but breaks SPA navigation: the router reconciles `head style` and
 * `head link[rel=stylesheet]` only, so on a container-only swap the incoming
 * page's CSS is never applied and the form/page paints unstyled. It looked
 * correct on reload and wrong on navigation, which is what made it hard to see.
 *
 * Deliberately conservative: only the leading run is hoisted (whitespace,
 * comments and `<script>` blocks are stepped over, never moved), so a `<style>`
 * sitting next to the markup it styles further down the page is left alone.
 */
export function hoistLeadingHeadTags(content: string): { body: string, hoisted: string[] } {
  const hoisted: string[] = []
  const body: string[] = []
  let offset = 0
  let keptFrom = 0

  while (offset < content.length) {
    DOCUMENT_PREFIX_WHITESPACE.lastIndex = offset
    if (DOCUMENT_PREFIX_WHITESPACE.test(content)) {
      offset = DOCUMENT_PREFIX_WHITESPACE.lastIndex
      continue
    }
    if (content.startsWith('<!--', offset)) {
      const end = content.indexOf('-->', offset)
      if (end === -1) break
      offset = end + 3
      continue
    }

    HEAD_HOIST_OPEN.lastIndex = offset
    const open = HEAD_HOIST_OPEN.exec(content)
    if (!open) break
    const tag = open[1].toLowerCase()
    let end = HEAD_HOIST_OPEN.lastIndex
    if (tag === 'script' || tag === 'style') {
      const close = tag === 'script' ? DOCUMENT_PREFIX_SCRIPT_CLOSE : DOCUMENT_PREFIX_STYLE_CLOSE
      close.lastIndex = end
      if (!close.test(content)) break
      end = close.lastIndex
    }

    // Remove only the ranges found in this pass. Copies of a tag inside a
    // comment or script belong to the body, even if that tag was also hoisted.
    if (tag !== 'script') {
      if (keptFrom < offset) body.push(content.slice(keptFrom, offset))
      hoisted.push(content.slice(offset, end))
      keptFrom = end
    }
    offset = end
  }

  if (hoisted.length === 0)
    return { body: content, hoisted }

  body.push(content.slice(keptFrom))
  return { body: body.join(''), hoisted }
}

/**
 * Generate the full HTML document shell wrapping page content.
 *
 * @param content - The rendered page/layout HTML (no document wrapper)
 * @param headConfig - Head configuration from stx.config.ts
 * @param options - Additional options for script/style injection
 * @returns Complete HTML document
 */
export function generateDocumentShell(
  content: string,
  headConfig: AppHeadConfig = {},
  options: {
    /** Page-specific title (overrides config) */
    title?: string
    /**
     * The title is already HTML and must NOT be escaped again.
     *
     * Set when the title was lifted out of author-written markup — an
     * `@head <title>` block or `@section('title')` — where entities are already
     * in their final form and any interpolation has already been escaped by
     * `{{ }}`. Escaping it a second time renders `Caf&eacute; &amp; Bar` as
     * `Caf&amp;eacute; &amp;amp; Bar`.
     *
     * A title from `useHead({ title })` is a plain JS string and must stay
     * escaped — that is the XSS path (#1792 item 4).
     */
    titleIsHtml?: boolean
    /** Extra styles to inject in <head> (e.g. Css CSS, scoped styles) */
    styles?: string[]
    /** Extra scripts to inject before </body> (e.g. signals runtime, router) */
    bodyScripts?: string[]
    /** Extra scripts/tags for <head> */
    headScripts?: string[]
    /** Stacks to inject (from @push directives) */
    headStack?: string
    bodyStack?: string
    /**
     * Pre-paint color-mode config (stacksjs/stx#1794). When present, the boot
     * script is emitted at the very top of <head> — above the stylesheets,
     * because a stylesheet link ahead of it would block its execution and
     * delay the one thing it exists to do early.
     */
    colorMode?: ColorModeBootConfig
  } = {},
): string {
  const {
    title: configTitle = 'stx App',
    lang = 'en',
    meta = [],
    link = [],
    script: headScriptTags = [],
    headRaw = '',
    htmlAttrs = {},
    bodyClass = '',
    bodyAttrs = {},
  } = headConfig

  const pageTitle = options.title || configTitle

  // Build <meta> tags.
  //
  // The defaults yield to config rather than stacking with it. Declaring
  // `charset` or `viewport` in app.head.meta — the obvious place for site-wide
  // head tags — used to emit TWO of each on every page built through the shell,
  // while a page topped up by injectConfigHeadTags correctly got one. Same
  // config, different head, depending only on whether the page owned its own
  // document (stacksjs/stx#1840).
  //
  // Config wins for the same reason the page's own head wins in
  // injectConfigHeadTags: between an author's declaration and a framework
  // default, the author's is the more specific statement of intent.
  const defaultMeta: Record<string, string>[] = [
    { charset: 'UTF-8' },
    { name: 'viewport', content: 'width=device-width, initial-scale=1.0' },
  ]
  const configuredMetaKeys = new Set(
    (meta as Record<string, string>[]).map(metaDedupKey).filter(Boolean),
  )
  // The page's own head tags come out of the fragment body — see
  // hoistLeadingHeadTags. A <meta> the page or its layout writes itself is
  // the most specific statement of all, so config and defaults yield to it:
  // a phone layout's `viewport-fit=cover` beside the site's plain viewport
  // gave every page two, and WebKit kept the first, so the page never learned
  // its safe-area insets and content showed through under the status bar.
  const { body: pageBody, hoisted: pageHeadTags } = hoistLeadingHeadTags(content)
  const pageMetaKeys = new Set(pageHeadTags.flatMap(tag => {
    const attrs = metaAttributes(tag)
    return attrs ? [metaDedupKey(attrs)].filter(Boolean) : []
  }))
  const allMeta = [
    ...defaultMeta.filter(d => !configuredMetaKeys.has(metaDedupKey(d))),
    ...meta,
  ].filter(m => !pageMetaKeys.has(metaDedupKey(m)))
  const metaTags = allMeta.map(m => {
    return `  <meta ${attrPairs(m)}>`
  }).join('\n')

  // Build <link> tags
  const linkTags = link.map(l => {
    return `  <link ${attrPairs(l)}>`
  }).join('\n')

  // Build <head> script tags (from config)
  const configHeadScripts = headScriptTags.map(s => {
    if (s.src) {
      return `  <script ${attrPairs(headScriptAttributes(s))}></script>`
    }
    if (s.content) {
      return `  ${inlineScriptTag(s)}`
    }
    return ''
  }).filter(Boolean).join('\n')

  // Build <html> and <body> attributes
  const htmlAttrStr = buildHtmlAttrs(htmlAttrs, lang)
  const bodyAttrStr = Object.entries(bodyAttrs).map(([k, v]) => ` ${k}="${escapeAttr(String(v))}"`).join('')
  const bodyClassStr = bodyClass ? ` class="${escapeAttr(bodyClass)}"` : ''

  // Compose <head>. The cloak style goes in early (before user styles and
  // scripts) so the [x-cloak] rule is live before first paint — prevents the
  // conditional-directive FOUC (#1736).
  // The hoisted head tags (above) sit AFTER options.styles (Css) so the page
  // still wins the cascade exactly as it did when it rendered inside <body>.

  const headParts = [
    metaTags,
    // Directly after <meta charset>, ahead of every stylesheet: the theme has
    // to be on the root element before first paint, and CSS blocks scripts.
    options.colorMode ? `  ${generateColorModeBootScript(options.colorMode)}` : '',
    `  <title>${options.titleIsHtml ? pageTitle : escapeText(pageTitle)}</title>`,
    `  ${CLOAK_STYLE}`,
    linkTags,
    configHeadScripts,
    headRaw ? `  ${headRaw}` : '',
    ...(options.styles || []).map(s => `  ${s}`),
    ...pageHeadTags.map(s => `  ${s}`),
    ...(options.headScripts || []).map(s => `  ${s}`),
    options.headStack || '',
  ].filter(Boolean)

  // Compose body
  const bodyParts = [
    pageBody,
    ...(options.bodyScripts || []).map(s => s),
    options.bodyStack || '',
  ].filter(Boolean)

  return `<!DOCTYPE html>
<html${htmlAttrStr}>
<head>
${headParts.join('\n')}
</head>
<body${bodyClassStr}${bodyAttrStr}>
${bodyParts.join('\n')}
</body>
</html>`
}

/**
 * Check if HTML already has a document shell (<!DOCTYPE> or <html>).
 * Templates that extend layouts with document shells should not be
 * double-wrapped — the visible artifact of a double-wrap is the user's
 * `<title>` getting nested under the auto-shell's default `stx App`,
 * which then wins for `document.title` because it appears first.
 *
 * The check is permissive on placement: if the rendered output contains
 * a `<!DOCTYPE>` or `<html>` ANYWHERE, the user has supplied a shell.
 * Earlier this only checked the leading bytes after stripping comments,
 * but other directives (signals runtime, scoped scripts, theme guards)
 * happily prepend their own `<script>` tags before any layout markup,
 * which made the check spuriously fail and auto-shell wrap the user's
 * complete HTML doc as if it were just body content.
 */
/**
 * Does this string OPEN a full HTML document?
 *
 * Anchored, but tolerant of what stx's own pipeline prepends: whitespace, HTML
 * comments, and `<script>` blocks (the signals runtime, scoped setup scripts,
 * theme guards) all routinely land ahead of a layout's markup.
 *
 * The check used to be `/<!DOCTYPE\b/i` — unanchored — so the literal text
 * `<!DOCTYPE` ANYWHERE made a fragment look like a document and sent it through
 * wrapper-stripping. Easy to hit on any page that documents HTML: a doctype in
 * a comment, in a `<pre><code>` sample, or in a JS string (stacksjs#1787). The
 * `<html>` half was already anchored, so the asymmetry was clearly accidental.
 *
 * Note this is the opposite bias from `hasDocumentShell` in document-shell.ts,
 * which stays permissive on purpose: there, a false negative double-wraps a
 * complete document, so leaning towards "yes, it's a document" is the safe
 * direction. Here a false positive shreds a fragment, so it leans the other way.
 */
// Sticky prefix matchers inspect the original document at `lastIndex`. The old
// scanner sliced the whole remaining page for every prefix token, then
// lower-cased the complete page once per leading script/style just to find its
// close tag. On a rendered page those temporary strings are much larger than
// the handful of bytes this predicate needs to inspect (#1945).
const DOCUMENT_PREFIX_WHITESPACE = /\s+/y
const HEAD_HOIST_OPEN = /<(script|style|link|meta)\b[^>]*>/iy
const DOCUMENT_PREFIX_PREAMBLE = /<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*>/iy
const DOCUMENT_PREFIX_SCRIPT_CLOSE = /<\/script>/gi
const DOCUMENT_PREFIX_STYLE_CLOSE = /<\/style>/gi
const DOCUMENT_PREFIX_DOCTYPE = /<!DOCTYPE\b/iy
const DOCUMENT_PREFIX_HTML = /<html[\s>]/iy

function findDocumentStart(html: string): { offset: number, firstPreambleTag: number, doctype: boolean } | null {
  let i = 0
  let firstPreambleTag = -1
  while (i < html.length) {
    DOCUMENT_PREFIX_WHITESPACE.lastIndex = i
    const ws = DOCUMENT_PREFIX_WHITESPACE.exec(html)
    if (ws) {
      i = DOCUMENT_PREFIX_WHITESPACE.lastIndex
      continue
    }

    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i)
      if (end === -1)
        return null
      i = end + 3
      continue
    }

    // Step over leading <script> and <style>. Both legitimately precede the
    // wrapper in real output (an injected boot script, a hoisted style), and
    // treating such a document as a fragment would wrap it and nest <html>.
    DOCUMENT_PREFIX_PREAMBLE.lastIndex = i
    const preamble = DOCUMENT_PREFIX_PREAMBLE.exec(html)
    if (preamble) {
      if (firstPreambleTag === -1) firstPreambleTag = i
      // Match the same exact close tags as before, case-insensitively. A
      // whitespace-tolerant close would change whether a shell is detected.
      const close = preamble[1].toLowerCase() === 'script'
        ? DOCUMENT_PREFIX_SCRIPT_CLOSE
        : DOCUMENT_PREFIX_STYLE_CLOSE
      close.lastIndex = DOCUMENT_PREFIX_PREAMBLE.lastIndex
      const end = close.exec(html)
      if (end === null)
        return null
      i = end.index + end[0].length
      continue
    }

    DOCUMENT_PREFIX_DOCTYPE.lastIndex = i
    const doctype = DOCUMENT_PREFIX_DOCTYPE.test(html)
    DOCUMENT_PREFIX_HTML.lastIndex = i
    return doctype || DOCUMENT_PREFIX_HTML.test(html)
      ? { offset: i, firstPreambleTag, doctype }
      : null
  }
  return null
}

export function startsDocument(html: string): boolean {
  return findDocumentStart(html) !== null
}

const DOCUMENT_HEAD_TAGS = new Set(['html', 'head', 'body', 'script', 'style', 'textarea', 'title'])

/** Move rendered scripts and styles that precede a doctype into the document head. */
export function placeDocumentPreambleInHead(html: string): string {
  const start = findDocumentStart(html)
  if (!start?.doctype || start.firstPreambleTag === -1)
    return html

  const doctypeEnd = html.indexOf('>', start.offset)
  if (doctypeEnd === -1)
    return html

  const preamble = html.slice(start.firstPreambleTag, start.offset)
  // Scan directly from the doctype and stop at the first `<head>` or `<body>`
  // so we never copy or scan the rest of a multi-hundred-KB document (#1945).
  const tags = scanHtmlTags(
    html,
    DOCUMENT_HEAD_TAGS,
    () => false,
    start.offset,
    tag => !tag.closing && /^(?:head|body)$/i.test(tag.name),
  )
  const head = tags.find(tag => !tag.closing && /^(?:head|body)$/i.test(tag.name))
  // The browser creates an implicit head when one was omitted.
  const root = tags[0]?.name.toLowerCase() === 'html' ? tags[0].end : doctypeEnd + 1
  const at = head?.name.toLowerCase() === 'head' ? headInsertionPoint(html, head.end) : root
  return html.slice(0, start.firstPreambleTag) + html.slice(start.offset, at) + '\n' + preamble + html.slice(at)
}

/**
 * Does this output already carry a document wrapper?
 *
 * ANCHORED, and it has to be. The test used to be an unanchored
 * `/<html[\s>]/i.test(html)`, so a DOCTYPE or an html tag mentioned ANYWHERE —
 * including inside an HTML comment — reported a shell that was not there
 * (stacksjs/stx#1792, part one item 3).
 *
 * The cascade was silent and severe: no shell means no `<head>`, so
 * `injectCloakStyle` bails and every element stx deliberately cloaked renders
 * VISIBLE; no `<meta name="stx-layout">`; and with neither that meta nor
 * `data-stx-content` the router's document sniff fails, so every navigation
 * hard-reloads. One comment mentioning the root element was enough, and the
 * reporter ended up writing a house rule telling authors not to name the tag in
 * prose.
 *
 * Shares `startsDocument` with the app-shell path, which was anchored for the
 * same reason in #1787 and had been the outlier's correct twin ever since.
 */
export function hasDocumentShell(html: string): boolean {
  return startsDocument(html)
}

/**
 * Inject the config `app.head` tags — script / meta / link / headRaw, but NOT
 * `title` — into an EXISTING `<head>`.
 *
 * `generateDocumentShell` populates config head only when IT builds the shell.
 * A page whose layout already renders `<html><head>` (the common case, and what
 * SSG/static builds emit) skips that path, so global config head never lands —
 * most visibly a site-wide analytics `<script>` (Fathom/Contentsquare/…) that
 * silently never injects on layout-based or statically-built pages.
 *
 * Idempotent: skips a `<script src>`, `<link href>`, meta name/property/charset/
 * http-equiv, or inline `<script>` content already present in the head, so it's
 * safe to run even when the layout or `useHead` already emitted the same tag.
 * `title` is intentionally excluded — the page/layout owns its own title.
 */
export function injectConfigHeadTags(html: string, headConfig: AppHeadConfig = {}): string {
  const headCloseIdx = headCloseIndex(html)
  if (headCloseIdx === -1)
    return html

  const { meta = [], link = [], script = [], headRaw = '' } = headConfig
  const head = html.slice(0, headCloseIdx)
  const parts: string[] = []

  for (const m of meta as Record<string, string>[]) {
    const dedup = metaDedupKey(m)
    if (dedup && head.includes(dedup))
      continue
    parts.push(`  <meta ${attrPairs(m)}>`)
  }

  for (const l of link as Record<string, string>[]) {
    if (l.href && head.includes(`href="${l.href}"`))
      continue
    parts.push(`  <link ${attrPairs(l)}>`)
  }

  for (const s of script as Record<string, any>[]) {
    if (s.src) {
      if (head.includes(`src="${s.src}"`))
        continue
      parts.push(`  <script ${attrPairs(headScriptAttributes(s))}></script>`)
    }
    else if (s.content) {
      if (head.includes(inlineScriptContent(s)))
        continue
      parts.push(`  ${inlineScriptTag(s)}`)
    }
  }

  if (headRaw && !head.includes(headRaw))
    parts.push(`  ${headRaw}`)

  if (parts.length === 0)
    return html
  return `${html.slice(0, headCloseIdx)}${parts.join('\n')}\n${html.slice(headCloseIdx)}`
}

/**
 * Wrap HTML in a document shell if it doesn't already have one.
 * This is the main entry point — called at the top level after all
 * directive processing is complete.
 *
 * When the html ALREADY has a shell we don't re-wrap (and don't touch its
 * head here — the caller injects config-only head via `injectConfigHeadTags`,
 * so runtime `useHead` tags aren't double-emitted).
 */
export function ensureDocumentShell(
  html: string,
  headConfig: AppHeadConfig = {},
  options: Parameters<typeof generateDocumentShell>[2] = {},
  alreadyHasShell?: boolean,
): string {
  if (alreadyHasShell ?? hasDocumentShell(html)) {
    return html
  }
  return generateDocumentShell(html, headConfig, options)
}
