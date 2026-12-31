/**
 * Pre-paint color-mode bootstrap (stacksjs/stx#1794).
 *
 * `useColorMode` is part of the client signals runtime: it reads localStorage
 * at call time, after the runtime bundle has loaded and hydration has begun.
 * That is too late. Applying the theme post-hydration guarantees a flash of the
 * wrong theme on every cold load for every user whose stored preference differs
 * from the default — which is why apps hand-write a render-blocking snippet in
 * `<head>` and why `useColorMode` could not replace it.
 *
 * This module emits that snippet from the *same* option surface `useColorMode`
 * takes, so the duplication collapses into one declaration in `stx.config.ts`:
 *
 * ```ts
 * // stx.config.ts
 * export default {
 *   app: {
 *     colorMode: { storageKey: 'theme', attribute: 'data-theme' },
 *   },
 * }
 * ```
 *
 * The generated script is deliberately render-blocking, is injected as the
 * first thing inside `<head>` (above any stylesheet), and touches the root
 * element synchronously.
 *
 * ## Staying in lockstep with useColorMode
 *
 * The boot script must apply *exactly* what `useColorMode` will apply on
 * hydration. If they disagree the flash comes back — the boot script would set
 * one thing and hydration would immediately undo it, which is worse than not
 * having a boot script at all. So this mirrors the runtime's `applyDOM` and
 * preference reading precisely:
 *
 *   - `attribute` and `darkClass` both apply when both are configured, and
 *     `darkClass: null` opts out of the class (stacksjs/stx#1788)
 *   - the accepted vocabulary is `light | dark | auto | system`, with
 *     `'system'` an alias for `'auto'` (also #1788)
 *
 * `test/directives/color-mode-boot.test.ts` pins both sides to the same
 * expectations so drift fails the suite rather than shipping a flash. This
 * script never writes to storage — reading is all it needs, and a write here
 * would race the composable's own persistence.
 *
 * The script publishes its resolved configuration on `window.__STX_COLOR_MODE__`
 * so a bare `useColorMode()` call picks up the app's configured storage key and
 * attribute without the options having to be repeated at the call site.
 *
 * @module color-mode-boot
 */
import { headCloseIndex, tagAttributes } from './document-tags'
import { BEFORE_RUNTIME_SCRIPT_MARKER, headInsertionPoint } from './head-injection'
import { matchScriptElement, scanAtElementPosition } from './html-masking'
import { decodeTitleEntities } from './spa-nav'

/** Marker attribute — makes injection idempotent and findable by tests. */
export const COLOR_MODE_BOOT_MARKER = 'data-stx-color-mode-boot'

/** The global the boot script publishes its resolved config on. */
export const COLOR_MODE_BOOT_GLOBAL = '__STX_COLOR_MODE__'

export type ColorModeBootMode = 'light' | 'dark' | 'auto' | 'system'

/** Spelling written to storage for "follow the system". */
export type ColorModeBootAutoValue = 'auto' | 'system'

/**
 * Pre-paint options. A strict subset of `ColorModeOptions` — only the fields
 * that affect what lands on the root element before paint. `disableTransitions`
 * is deliberately absent: nothing has painted yet, so there is no transition to
 * suppress, and forcing a reflow in the critical path would only cost time.
 */
export interface ColorModeBootConfig {
  /** localStorage key holding the preference. @default 'stx-color-mode' */
  storageKey?: string
  /**
   * Mode used when nothing valid is stored. @default 'auto'
   * `'system'` is accepted as an alias for `'auto'`.
   */
  initialMode?: ColorModeBootMode
  /**
   * Class applied to `<html>` when dark. @default 'dark'
   * Pass `null` to opt out — the attribute alone then carries the mode.
   */
  darkClass?: string | null
  /**
   * Attribute set to the resolved mode on `<html>`, e.g. `'data-theme'`.
   * Applied *alongside* `darkClass`, mirroring `useColorMode` (#1788).
   */
  attribute?: string | null
  /**
   * Spelling `useColorMode` writes back for "follow the system". Published to
   * the client so the composable doesn't convert an app's existing `'system'`
   * key to `'auto'`. @default whatever is stored, else 'auto'
   */
  autoValue?: ColorModeBootAutoValue
  /**
   * Leave `attribute` alone when it already carries a concrete mode, and
   * render that instead of the visitor's stored preference. @default false
   *
   * For a page whose theme is not the visitor's to choose: a public status
   * page whose owner forces light or dark for everyone, stamped server-side
   * during render. Without this the boot script computes from storage and
   * stamps unconditionally, so a visitor who had browsed in dark saw the
   * forced-light page in dark (stacksjs/stx#2050).
   *
   * Only `'light'` and `'dark'` count as concrete. `'auto'` and `'system'`
   * are instructions to resolve, not answers, so they are ignored here and
   * the stored preference wins as usual.
   *
   * The adopted value is published as `forced` on the boot global, because
   * once this script has stamped the attribute nothing downstream can tell a
   * forced value from a computed one by looking at the DOM. `useColorMode`
   * reads it and renders it over its own resolution.
   */
  respectExisting?: boolean
}

interface ResolvedBootConfig {
  storageKey: string
  initialMode: 'light' | 'dark' | 'auto'
  darkClass: string | null
  attribute: string | null
  autoValue: ColorModeBootAutoValue | null
  respectExisting: boolean
}

const MODES = new Set<string>(['light', 'dark', 'auto', 'system'])
const AUTO_VALUES = new Set<string>(['auto', 'system'])
// Deliberately narrow: these values are interpolated into an inline <script>,
// and into setAttribute/classList calls. Anything outside these shapes is a
// configuration mistake worth failing loudly on rather than escaping around.
const ATTRIBUTE_PATTERN = /^[a-z][\w:-]*$/i
const CLASS_PATTERN = /^[\w-]+$/

function resolveConfig(options: ColorModeBootConfig): ResolvedBootConfig {
  const storageKey = options.storageKey ?? 'stx-color-mode'
  const rawInitial = options.initialMode ?? 'auto'
  // `=== undefined`, not `??` — an explicit null is an opt-out, not an absence.
  const darkClass = options.darkClass === undefined ? 'dark' : options.darkClass
  const attribute = options.attribute ?? null
  const autoValue = options.autoValue ?? null
  const respectExisting = options.respectExisting === true

  if (typeof storageKey !== 'string' || storageKey.length === 0)
    throw new Error('colorMode.storageKey must be a non-empty string')
  if (!MODES.has(rawInitial))
    throw new Error(`colorMode.initialMode must be one of light, dark, auto, system — got ${JSON.stringify(rawInitial)}`)
  if (darkClass !== null && (typeof darkClass !== 'string' || !CLASS_PATTERN.test(darkClass)))
    throw new Error(`colorMode.darkClass must be a single CSS class name, or null to opt out — got ${JSON.stringify(darkClass)}`)
  if (attribute !== null && (typeof attribute !== 'string' || !ATTRIBUTE_PATTERN.test(attribute)))
    throw new Error(`colorMode.attribute must be a valid HTML attribute name — got ${JSON.stringify(attribute)}`)
  if (autoValue !== null && !AUTO_VALUES.has(autoValue))
    throw new Error(`colorMode.autoValue must be 'auto' or 'system' — got ${JSON.stringify(autoValue)}`)
  if (darkClass === null && attribute === null)
    throw new Error('colorMode needs at least one of darkClass or attribute — with both null nothing would mark the mode on <html>')
  // Without an attribute there is nothing already-stamped to respect: the dark
  // class alone cannot distinguish "the server chose light" from "no one has
  // chosen yet", so honouring it would be guesswork.
  if (respectExisting && attribute === null)
    throw new Error('colorMode.respectExisting needs an attribute to read — the dark class alone cannot say whether a mode was chosen')

  // Normalised for the script: 'system' is an input spelling, not a distinct
  // mode. The spelling survives via autoValue, which is what gets written back.
  const initialMode = rawInitial === 'system' ? 'auto' : rawInitial

  return { storageKey, initialMode, darkClass, attribute, autoValue, respectExisting }
}

/**
 * JSON, escaped for embedding inside a `<script>` element.
 *
 * Even with the validation above this stays — `storageKey` is free-form, and a
 * key containing `</script>` would otherwise terminate the element early.
 */
function serializeForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Build the synchronous pre-paint `<script>`.
 *
 * Every storage access is wrapped: a sandboxed origin or disabled storage must
 * degrade to the default mode, never throw. A throw here is unusually costly
 * because the script sits above the application shell — an uncaught error would
 * block the rest of the document.
 */
export function generateColorModeBootScript(options: ColorModeBootConfig = {}): string {
  const config = resolveConfig(options)
  const c = serializeForScript(config)

  // `a` carries the spelling actually found in storage so the composable writes
  // the same one back — an app persisting 'system' must not have it converted.
  // `f` is a mode already on the attribute when `respectExisting` is set: the
  // server stamped it deliberately and it outranks the visitor's own stored
  // preference. Read BEFORE anything is written, because the stamp below makes
  // the attribute concrete either way and the distinction is unrecoverable
  // afterwards -- which is why `f` is published rather than re-derived.
  //
  // `p` stays the stored preference even when forced, so a settings panel
  // shows the visitor what they chose rather than what the page is showing.
  //
  // After the first stamp the script stays on duty for the document's life.
  // Following the system used to be left to useColorMode, whose listener
  // lives and dies with the component that called it - so a page whose
  // component had been torn down, or never hydrated, stopped following the
  // system while everything around it (a native screen beside a web view,
  // say) switched. The mode is the document's, not a component's: `sync`
  // re-resolves on a system change, on return to the foreground, on a
  // back/forward restore and on another tab's write, stamps the root, and
  // announces it as `stx:color-mode` for every useColorMode to follow.
  // Running it twice in one document (a whole-document swap carrying the
  // head again) re-syncs instead of adding a second set of listeners.
  const body = `(function(){"use strict";var o=window.${COLOR_MODE_BOOT_GLOBAL};if(o&&typeof o.sync==="function"){o.sync();return}var c=${c};var r=document.documentElement;function read(){var p=c.initialMode,a=c.autoValue;try{var v=localStorage.getItem(c.storageKey);if(v==="light"||v==="dark"){p=v}else if(v==="auto"||v==="system"){p="auto";if(!a)a=v}}catch(e){}return{p:p,a:a}}function sys(){try{return matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}catch(e){return"light"}}function stamp(m){if(c.attribute)r.setAttribute(c.attribute,m);if(c.darkClass){if(m==="dark")r.classList.add(c.darkClass);else r.classList.remove(c.darkClass)}}var s=read();var f=null;if(c.respectExisting&&c.attribute){var x=r.getAttribute(c.attribute);if(x==="light"||x==="dark")f=x}var m=f||(s.p==="auto"?sys():s.p);var p=s.p;stamp(m);var g=null;function sync(){var t=read(),n=f||(t.p==="auto"?sys():t.p);var moved=n!==m,chose=t.p!==p;if(moved){r.style.setProperty("transition","none","important");stamp(n);void r.offsetHeight;r.style.removeProperty("transition")}else stamp(n);m=n;p=t.p;if(g){g.mode=n;g.preference=t.p;if(t.a)g.autoValue=t.a}if(moved||chose){try{window.dispatchEvent(new CustomEvent("stx:color-mode",{detail:{storageKey:c.storageKey,mode:n,preference:t.p}}))}catch(e){}}}try{g=window.${COLOR_MODE_BOOT_GLOBAL}={storageKey:c.storageKey,initialMode:c.initialMode,darkClass:c.darkClass,attribute:c.attribute,autoValue:s.a||"auto",respectExisting:c.respectExisting,forced:f,preference:p,mode:m,watching:true,sync:sync}}catch(e){}try{var q=matchMedia("(prefers-color-scheme: dark)");if(q.addEventListener)q.addEventListener("change",sync);else if(q.addListener)q.addListener(sync)}catch(e){}try{addEventListener("pageshow",sync);addEventListener("storage",function(e){if(e.key===null||e.key===c.storageKey)sync()});document.addEventListener("visibilitychange",function(){if(document.visibilityState==="visible")sync()})}catch(e){}}());`

  return `<script ${COLOR_MODE_BOOT_MARKER}>${body}</script>`
}

/**
 * Insert the boot script as the first thing in `<head>`.
 *
 * Placement matters twice over: the script must run before the browser paints,
 * and a stylesheet `<link>` above it would block its execution (CSS blocks JS),
 * delaying the very thing it exists to make early.
 *
 * `<meta charset>` is stepped over when it leads the head, so the encoding
 * declaration keeps its place at the top of the document.
 *
 * Idempotent — a document that already carries the marker is returned
 * unchanged, so this is safe on paths that run it more than once.
 */
export function injectColorModeBootScript(html: string, options: ColorModeBootConfig = {}): string {
  if (html.includes(COLOR_MODE_BOOT_MARKER))
    return html

  const insertAt = bootInsertionPoint(html)
  if (insertAt === null)
    return html

  const script = generateColorModeBootScript(options)
  return `${html.slice(0, insertAt)}\n  ${script}${html.slice(insertAt)}`
}

/**
 * Offset of the canonical boot-script position: just inside `<head>`, after a
 * leading `<meta charset>` — the same position every other head injector uses,
 * so it is defined once, in head-injection.ts.
 */
const bootInsertionPoint = headInsertionPoint

const BOOT_SCRIPT_TAG = new RegExp(`<script\\b[^>]*\\b${COLOR_MODE_BOOT_MARKER}\\b[^>]*>[\\s\\S]*?<\\/script>`, 'i')
const CHARSET_META = /<meta\b[^>]*\bcharset\b[^>]*>/gi
const HEAD_CLOSE = /<\/head>/gi

/**
 * Pull `<meta charset>` to the top of `<head>`.
 *
 * The SEO meta block is injected at the head opening, which pushes a
 * page-supplied `<meta charset>` down behind it and the `<title>`. The spec
 * wants the encoding declaration inside the document's first 1024 bytes, and
 * hoisting the boot script above it (see below) spends ~800 of those — so
 * without this, the two fixes together would push charset out of budget on any
 * page with a normal-sized SEO block.
 *
 * A no-op when there is no charset meta, no `<head>`, or it already leads.
 */
function hoistCharsetMeta(html: string): string {
  const headOpen = /<head\b[^>]*>/i.exec(html)
  if (!headOpen)
    return html

  const headStart = headOpen.index + headOpen[0].length
  // Searched in place: lower-casing the document to find one tag copied the
  // whole page — a few hundred KB with a component bundle inlined — on every
  // render (#1945).
  HEAD_CLOSE.lastIndex = headStart
  const headClose = HEAD_CLOSE.exec(html)
  const headEnd = headClose ? headClose.index : html.length

  // Searched at an offset in `html`, not in a copy of the head. Slicing the
  // head out first cost ~170KB per render even when the answer was "already in
  // place and nothing to do" -- the head carries the inlined signals runtime,
  // so it IS most of the page. That copy outlived the fix in 53d7f2e6ae, which
  // made this function a no-op in result without making it free to reach that
  // result (#1945).
  CHARSET_META.lastIndex = headStart
  const meta = CHARSET_META.exec(html)
  if (!meta || meta.index >= headEnd)
    return html

  // Bounded by the meta, so on the common path -- charset already leading --
  // this is a few characters of whitespace rather than the whole head.
  if (html.slice(headStart, meta.index).trim() === '')
    return html

  const metaEnd = meta.index + meta[0].length
  return `${html.slice(0, headStart)}\n  ${meta[0]}${html.slice(headStart, meta.index)}${html.slice(metaEnd, headEnd)}${html.slice(headEnd)}`
}

/** Re-assert charset, appearance and document-boot ordering after all head injections. */
export function normalizeCriticalHeadOrder(html: string): string {
  return hoistBeforeRuntimeScripts(hoistColorModeBootScript(hoistCharsetMeta(html)))
}

const HEAD_POLICY_TAG = /<(?:base|meta)\b(?:"[^"]*"|'[^']*'|[^'">])*>/iy
const SCRIPT_START_TAG = /^<script\b(?:"[^"]*"|'[^']*'|[^'">])*>/i

function hoistBeforeRuntimeScripts(html: string): string {
  if (!html.includes(`${BEFORE_RUNTIME_SCRIPT_MARKER}=""`)) return html
  const start = headInsertionPoint(html)
  const end = headCloseIndex(html)
  if (start === null || end === -1) return html

  const head = html.slice(start, end)
  const headScripts = scanAtElementPosition(head, matchScriptElement)
    .map(script => ({ ...script, attrs: tagAttributes(SCRIPT_START_TAG.exec(script.token)?.[0] ?? '') }))
  const scripts = headScripts.filter(({ attrs }) => BEFORE_RUNTIME_SCRIPT_MARKER in attrs)
  if (!scripts.length) return html

  // Respect the document's declared base and meta CSP before any opted-in
  // code executes. Moving an inline script ahead of a meta policy weakens it.
  const policies = scanAtElementPosition(head, (source, index) => {
    HEAD_POLICY_TAG.lastIndex = index
    const candidate = HEAD_POLICY_TAG.exec(source)?.[0]
    if (!candidate) return -1
    const policy = decodeTitleEntities(tagAttributes(candidate)['http-equiv'] ?? '').toLowerCase()
    return /^<base\b/i.test(candidate) || policy === 'content-security-policy' ? index + candidate.length : -1
  })
  const appearance = headScripts.find(({ attrs }) => COLOR_MODE_BOOT_MARKER in attrs)
  const insertion = Math.max(policies.at(-1)?.end ?? 0, appearance?.end ?? 0)
  let cursor = insertion
  if (scripts.every((script) => {
    if (script.start < cursor || head.slice(cursor, script.start).trim()) return false
    cursor = script.end
    return true
  })) return html

  const parts: string[] = []
  let adjustedInsertion = insertion
  cursor = 0
  for (const script of scripts) {
    parts.push(head.slice(cursor, script.start))
    cursor = script.end
    if (script.end <= insertion) adjustedInsertion -= script.end - script.start
  }
  parts.push(head.slice(cursor))
  const remaining = parts.join('')
  const boot = scripts.map(script => script.token).join('\n  ')
  return html.slice(0, start) + remaining.slice(0, adjustedInsertion) + '\n  ' + boot + remaining.slice(adjustedInsertion) + html.slice(end)
}

/**
 * Move an already-injected boot script back to the top of `<head>`.
 *
 * `injectColorModeBootScript` puts it first, but later stages of the pipeline
 * then insert *ahead* of it and push it down (#1803): the signals runtime is
 * relocated before the first `<script>` on the page — which is this one — and
 * the store and composable bundles anchor themselves to the runtime tag. The
 * boot script ended up fifth, behind all three.
 *
 * That is not merely a paint-timing problem. The bundles that overtook it read
 * `window.__STX_COLOR_MODE__`, which this script publishes, so a `useColorMode()`
 * inside a store saw `undefined` and silently fell back to the default storage
 * key and a null attribute — writing the user's preference somewhere the boot
 * script will never read it back, and never applying the configured attribute.
 *
 * Run this last, after every other head injection. Ordering the injectors
 * against each other would work only until the next one is added; re-asserting
 * the position once at the end holds regardless of what ran before.
 *
 * A no-op when the document has no boot script or it is already in place.
 */
export function hoistColorModeBootScript(html: string): string {
  if (!html.includes(COLOR_MODE_BOOT_MARKER))
    return html

  const tag = BOOT_SCRIPT_TAG.exec(html)
  if (!tag)
    return html

  const target = bootInsertionPoint(html)
  if (target === null)
    return html

  // Already in place. Compare on content, not offset: the tag is inserted with
  // leading whitespace, so an exact-offset test would re-hoist every time and
  // grow the indentation on each pass.
  if (tag.index <= target || html.slice(target, tag.index).trim() === '')
    return html

  const withoutTag = html.slice(0, tag.index) + html.slice(tag.index + tag[0].length)
  // Recompute against the shortened string: removing the tag cannot move the
  // insertion point (the tag always follows <head>), but deriving it again
  // keeps this correct if that ever stops holding.
  const insertAt = bootInsertionPoint(withoutTag)
  if (insertAt === null)
    return html

  return `${withoutTag.slice(0, insertAt)}\n  ${tag[0]}${withoutTag.slice(insertAt)}`
}
