import { keepMinifiedScript } from './bundle-source-maps'
import { scanAtElementPosition, scanHtmlScriptElements } from './html-masking'
import { escapeScriptBody } from './script-emit'
import { clientFactoryCall, componentFactoryId, type SharedClientScripts } from './shared-client-scripts'
import { staticFragmentRanges } from './static-fragments'

export const COMPONENT_CLIENT_FACTORIES_CONTEXT_KEY = '__stx_component_client_factories'

/**
 * The form of a factory a shared file may hold: the body with nothing of the
 * request's in it, the file it was written in, and the expressions the body
 * read from the page, which the call passes instead.
 */
export interface SharedFactoryForm {
  code: string
  file: string
  references: string[]
}

interface ComponentClientFactory {
  body: string
  instances: number
  shared?: SharedFactoryForm
}

type ComponentClientFactoryRegistry = Map<string, ComponentClientFactory>

function registryFrom(context: Record<string, unknown>): ComponentClientFactoryRegistry | null {
  const registry = context[COMPONENT_CLIENT_FACTORIES_CONTEXT_KEY]
  return registry instanceof Map ? registry as ComponentClientFactoryRegistry : null
}

export function initializeComponentClientFactories(context: Record<string, unknown>): void {
  context[COMPONENT_CLIENT_FACTORIES_CONTEXT_KEY] = new Map<string, ComponentClientFactory>()
}

export function registerComponentClientFactory(
  context: Record<string, unknown>,
  factoryBody: string,
  shared?: SharedFactoryForm,
): string | null {
  const registry = registryFrom(context)
  if (!registry)
    return null

  const id = componentFactoryId(factoryBody)
  const existing = registry.get(id)
  if (existing)
    existing.instances++
  else
    registry.set(id, { body: factoryBody, instances: 1, ...(shared && { shared }) })

  return id
}

let factoryMinifier: Bun.Transpiler | undefined

function emitFactoryScript(source: string, minify: boolean): string {
  if (minify) {
    try {
      // The generated factory invocations and the registry prelude are closed
      // scripts. Their shared interface uses properties, so lexical names can
      // be shortened without renaming a binding that another script reads.
      factoryMinifier ??= new Bun.Transpiler({
        loader: 'js',
        minify: { whitespace: true, identifiers: true, syntax: true },
      } as ConstructorParameters<typeof Bun.Transpiler>[0])
      const minified = factoryMinifier.transformSync(source).trim()
      keepMinifiedScript(source, escapeScriptBody(minified))
      source = minified
    }
    catch { /* The original generated script remains usable. */ }
  }
  return escapeScriptBody(source)
}

export interface FactoryEdit {
  start: number
  end: number
  replacement: string
}

export function injectComponentClientFactories(
  html: string,
  context: Record<string, unknown>,
  minify = false,
  deferFragments = false,
  extraEdits?: readonly FactoryEdit[],
  sharedScripts?: SharedClientScripts,
): string {
  const registry = registryFrom(context)
  if (!registry?.size)
    return extraEdits?.length ? applyFactoryEditsChecked(html, [], extraEdits) : html

  // One pass over the document, not one per factory.
  //
  // This was a whole-document `replace` inside the registry loop, so a page with
  // three inlinable factories rebuilt its own markup three times — 427KB per
  // render on the #1945 fixture. The invocations are disjoint (each names
  // exactly one id), so a single alternation resolves all of them in one
  // rebuild.
  //
  // Ids are escaped for the regex, which the per-id version did not do: it
  // interpolated `JSON.stringify(id)` straight into the pattern, so an id
  // carrying a regex metacharacter silently failed to match and its factory was
  // never inlined. Nothing generates such an id today; escaping means nothing
  // starts to.
  const inlinable = new Map<string, string>()
  for (const [id, factory] of registry) {
    if (factory.instances === 1)
      inlinable.set(id, factory.body)
  }

  const edits: Array<{ start: number, end: number, replacement: string }> = []
  if (inlinable.size > 0) {
    const alternation = [...inlinable.keys()]
      .map(id => JSON.stringify(id).replace(/[$()*+.?[\\\]^{|}]/g, '\\$&'))
      .join('|')
    // A call may carry the instance's lifted values after its scope id
    // (`, /*stx-values*/[…]`, #2219). They are JSON with `<` escaped, so they
    // end at the `);` that closes the script, and are kept as they are.
    const invocation = new RegExp(
      `window\\.__stxComponentFactories\\[(${alternation})\\]\\(("[^"]+")(?:(, \\/\\*stx-values\\*\\/[\\s\\S]*?)\\);(?=\\s*<\\/script>)|\\);)`,
      'g',
    )
    // A replacement is never rescanned, so an inlined body that happens to
    // contain another factory invocation is left alone. The per-id loop would
    // have rewritten inside it on a later iteration; not doing that is the safer
    // of the two, and matches how the other batched restores in this pipeline
    // behave.
    let match = invocation.exec(html)
    while (match !== null) {
      const id = JSON.parse(match[1]) as string
      const body = inlinable.get(id)
      if (body !== undefined) {
        const replacement = emitFactoryScript(`(${body})(${match[2]}${match[3] ?? ''});`, minify)
        const shared = sharedScripts && registry.get(id)!.shared
        if (shared) {
          // The values the call already carries, then the references the body held.
          const values = match[3] ? match[3].slice(match[3].indexOf('[') + 1, match[3].lastIndexOf(']')) : ''
          sharedScripts.set(replacement, {
            factories: [shared],
            call: clientFactoryCall(shared.code, JSON.parse(match[2]!) as string, [...(values ? [values] : []), ...shared.references]),
          })
        }
        edits.push({
          start: match.index,
          end: match.index + match[0].length,
          // The body is inlined after the script it lands in was escaped, so a
          // value in it holding a closing script tag (markup handed to a prop)
          // would end that script here.
          replacement,
        })
      }
      match = invocation.exec(html)
    }
  }

  const repeatedFactories = [...registry].filter(([, factory]) => factory.instances > 1)
  if (repeatedFactories.length === 0)
    return applyFactoryEditsChecked(html, edits, extraEdits)

  // The first invocation can be inside an inert <template>. Its shared
  // definitions must execute even when that branch never mounts, because
  // later active instances use them too. Place the prelude before the first
  // template or scoped script, ignoring tag-like text in comments/attributes.
  let insertionPoint: number | undefined
  const boundary = /<(?:template\b|script\b(?=[^>]*\bdata-stx-scoped\b))/iy
  scanAtElementPosition(html, (source, index) => {
    if (insertionPoint === undefined) {
      boundary.lastIndex = index
      if (boundary.test(source)) insertionPoint = index
    }
    return -1
  })

  const locations = new Map<string, { start: number, instances: number }>()
  const fragments = deferFragments ? staticFragmentRanges(html) : []
  const eagerStart = insertionPoint ?? 0
  const eagerFragment = fragments.find(fragment => eagerStart >= fragment.openEnd && eagerStart < fragment.closeStart)
  if (fragments.length) {
    for (const script of scanHtmlScriptElements(html)) {
      if (!script.attrs.includes('data-stx-scoped')) continue
      const invocation = /^\s*window\.__stxComponentFactories\["([a-f0-9]{16})"\]\(/.exec(html.slice(script.bodyStart, script.bodyEnd))
      if (!invocation) continue
      const id = invocation[1]!
      const start = fragments.find(fragment => script.start >= fragment.openEnd && script.end <= fragment.closeStart)?.openEnd ?? -1
      const location = locations.get(id)
      locations.set(id, { start: !location || location.start === start ? start : -1, instances: (location?.instances ?? 0) + 1 })
    }
  }

  const definitions = new Map<number, string[]>()
  const sharedDefinitions = new Map<number, Array<SharedFactoryForm | undefined>>()
  for (const [id, factory] of repeatedFactories) {
    const location = locations.get(id)
    // Definitions shared by several hosts must be available whichever loads first.
    const start = location && location.start >= 0 && location.instances === factory.instances ? location.start : eagerFragment?.openStart ?? eagerStart
    const group = definitions.get(start) ?? []
    const key = JSON.stringify(id)
    // A failed registration must leave the rest of the components usable (#1773).
    group.push(`  try { factories[${key}] = factories[${key}] || ${factory.body}; }\n`
      + `  catch (e) { console.error('[stx] component factory ' + ${key} + ' failed to register; instances of it will not hydrate.', e); }`)
    definitions.set(start, group)
    sharedDefinitions.set(start, [...sharedDefinitions.get(start) ?? [], factory.shared])
  }
  for (const [start, group] of definitions) {
    const registration = emitFactoryScript(`(function() {
  const factories = window.__stxComponentFactories = window.__stxComponentFactories || {};
${group.join('\n')}
})();`, minify)
    const factories = sharedDefinitions.get(start)!
    // Every instance calls these by the id of the body as it is, so only one
    // that is already free of the request's data can come from a file.
    if (factories.every(shared => shared && !shared.references.length))
      sharedScripts?.set(`\n${registration}\n`, { factories: factories as SharedFactoryForm[], call: '' })
    edits.push({
      start,
      end: start,
      replacement: `<script data-stx-scoped data-stx-run="always" data-stx-component-factories>\n${registration}\n</script>\n`,
    })
  }
  return applyFactoryEditsChecked(html, edits, extraEdits)
}

function applyFactoryEditsChecked(
  html: string,
  factoryEdits: FactoryEdit[],
  extraEdits?: readonly FactoryEdit[],
): string {
  if (!extraEdits?.length)
    return applyFactoryEdits(html, factoryEdits)

  const combined = factoryEdits.length ? [...factoryEdits, ...extraEdits] : [...extraEdits]
  combined.sort((a, b) => a.start - b.start || a.end - b.end)
  for (let i = 1; i < combined.length; i++) {
    if (combined[i]!.start < combined[i - 1]!.end)
      return applyFactoryEdits(html, factoryEdits)
  }
  return applySortedFactoryEdits(html, combined)
}

function applyFactoryEdits(
  html: string,
  edits: FactoryEdit[],
): string {
  if (edits.length === 0)
    return html

  // Inline one-off calls and insert the shared prelude in one forward rebuild.
  // These were consecutive whole-document replacements on mixed pages (#1945).
  edits.sort((a, b) => a.start - b.start || a.end - b.end)
  return applySortedFactoryEdits(html, edits)
}

function applySortedFactoryEdits(
  html: string,
  edits: readonly FactoryEdit[],
): string {
  const chunks = new Array<string>(edits.length * 2 + 1)
  let cursor = 0
  let chunk = 0
  for (const edit of edits) {
    chunks[chunk++] = html.slice(cursor, edit.start)
    chunks[chunk++] = edit.replacement
    cursor = edit.end
  }
  chunks[chunk] = html.slice(cursor)
  return chunks.join('')
}

/**
 * The registrations a memoised component render would otherwise not make
 * (stacksjs/stx#1945).
 *
 * `instances` decides how a factory reaches the page: at one instance
 * `injectComponentClientFactories` inlines the definition over the call, and at
 * more than one it emits a shared prelude instead. So the count is an input to
 * the document's final bytes, not bookkeeping. A component whose output is
 * served from a cache never reaches `registerComponentClientFactory`, the count
 * stays at zero, and the definition is never inlined — the call survives into
 * the page referring to a factory nothing ever defined, and the component does
 * not hydrate. The whole page also stops being byte-identical between renders,
 * which is the property #1945 exists to establish.
 *
 * Replaying the registrations on a cache hit keeps the count exactly what a
 * full render would have produced. Bodies are replayed rather than ids because
 * the id is derived from the body, so re-registering reproduces it.
 */
export function snapshotComponentClientFactoryCounts(
  context: Record<string, unknown>,
): Map<string, number> {
  const registry = registryFrom(context)
  const counts = new Map<string, number>()
  if (registry) {
    for (const [id, factory] of registry)
      counts.set(id, factory.instances)
  }
  return counts
}

export interface RegisteredClientFactory {
  body: string
  count: number
  shared?: SharedFactoryForm
}

/** The factories registered since `before`, with how many instances each gained. */
export function componentClientFactoriesRegisteredSince(
  context: Record<string, unknown>,
  before: Map<string, number>,
): RegisteredClientFactory[] {
  const registry = registryFrom(context)
  if (!registry)
    return []

  const registered: RegisteredClientFactory[] = []
  for (const [id, factory] of registry) {
    const gained = factory.instances - (before.get(id) ?? 0)
    if (gained > 0)
      registered.push({ body: factory.body, count: gained, ...(factory.shared && { shared: factory.shared }) })
  }
  return registered
}

/** Re-register what a cached render registered, so the instance counts match. */
export function replayComponentClientFactories(
  context: Record<string, unknown>,
  registered: RegisteredClientFactory[],
): void {
  for (const { body, count, shared } of registered) {
    for (let instance = 0; instance < count; instance++)
      registerComponentClientFactory(context, body, shared)
  }
}
