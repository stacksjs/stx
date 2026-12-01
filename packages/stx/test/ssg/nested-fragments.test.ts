/**
 * A fragment inside another, marked `data-stx-defer-nested`, defers on its own
 * (stacksjs/stx#2275): the outer fragment holds an empty host for it, in a
 * static build and under request serving alike. Without the mark a nested
 * host still travels with its parent.
 */
import { describe, expect, it } from 'bun:test'
import { deferredDocumentHeader, deferredFragmentHeader } from '../../src/fragment-protocol'
import { createRequestFragmentStore } from '../../src/request-fragment-store'
import { everyStaticFragmentRange, extractStaticFragments, prepareRequestFragments, staticFragmentPaths, staticFragmentRanges } from '../../src/static-fragments'

const pane = `<!doctype html><html><head></head><body><main>
  <section id="channels" data-stx-defer-fragment="channels" data-stx-fragment-index="data-row data-label" data-stx-fragment-index-boundary="data-skip">
    <p data-row data-label="Accounts">Accounts</p>
    <section id="sessions" data-stx-defer-fragment="sessions" data-stx-defer-nested>
      <p data-row data-label="Desktop sessions">Desktop X sessions</p>
      <section><p>A section inside the nested host</p></section>
    </section>
    <section><p>After the nested host</p></section>
  </section>
  <p id="outside">Outside</p>
</main></body></html>`

describe('the range scanner', () => {
  it('records an opted-in nested host as a child, and leaves the top level as it was', () => {
    const ranges = staticFragmentRanges(pane)
    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.key).toBe('channels')
    expect(ranges[0]!.children.map(range => range.key)).toEqual(['sessions'])
    // Same-name elements inside and after the nested host close the right ones.
    const outer = pane.slice(ranges[0]!.openEnd, ranges[0]!.closeStart)
    expect(outer).toContain('After the nested host')
    expect(outer).not.toContain('Outside')
    const inner = ranges[0]!.children[0]!
    expect(pane.slice(inner.openEnd, inner.closeStart)).toContain('A section inside the nested host')
    expect(pane.slice(inner.openEnd, inner.closeStart)).not.toContain('After the nested host')
    expect(everyStaticFragmentRange(pane).map(range => range.key)).toEqual(['channels', 'sessions'])
  })

  it('keeps an unmarked nested host, and one inside a template, with its parent', () => {
    const html = `<section data-stx-defer-fragment="outer">
      <div data-stx-defer-fragment="plain"><p>Plain</p></div>
      <template><div data-stx-defer-fragment="templated" data-stx-defer-nested>T</div></template>
    </section>`
    const ranges = staticFragmentRanges(html)
    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.children).toEqual([])
    const { assets } = extractStaticFragments(html)
    expect(assets).toHaveLength(1)
    expect(assets[0]!.html).toContain('<p>Plain</p>')
  })
})

describe('a static build', () => {
  it('writes the nested fragment on its own and leaves its host in the parent', () => {
    const { html, assets } = extractStaticFragments(pane)
    expect(assets).toHaveLength(2)
    const [outerPath] = staticFragmentPaths(html)
    const outer = assets.find(asset => outerPath === `/_stx-fragments/${asset.hash}.json`)!
    const inner = assets.find(asset => asset !== outer)!
    expect(html).not.toContain('>Accounts<')
    expect(outer.html).toContain('Accounts')
    expect(outer.html).toContain('After the nested host')
    expect(outer.html).not.toContain('Desktop X sessions')
    expect(outer.html).toContain(`<section id="sessions" data-stx-defer-fragment="sessions" data-stx-defer-nested data-stx-fragment="/_stx-fragments/${inner.hash}.json"></section>`)
    expect(staticFragmentPaths(outer.html)).toEqual([`/_stx-fragments/${inner.hash}.json`])
    expect(inner.html).toContain('Desktop X sessions')
    expect(inner.html).toContain('A section inside the nested host')
    // The parent's search index still finds the nested pane's rows.
    expect(JSON.parse(html.match(/data-stx-fragment-metadata="([^"]*)"/)![1]!.replaceAll('&quot;', '"'))).toEqual([['Accounts'], ['Desktop sessions']])
  })
})

describe('request serving', () => {
  const render = (key?: string, document?: string): Request => new Request('https://app.test/settings?pane=channels', {
    headers: { cookie: 'session=a', ...(key ? { [deferredFragmentHeader]: key } : {}), ...(document ? { [deferredDocumentHeader]: document } : {}) },
  })
  const page = (html = pane): Response => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  const url = new URL('https://app.test/settings?pane=channels')

  it('keeps both regions for the owning document, the nested one held by an empty host', async () => {
    const store = createRequestFragmentStore('csrf')
    const response = await prepareRequestFragments(render(), url, page(), store)
    const html = await response.text()
    expect(html).toContain('data-stx-fragment="request:channels"')
    expect(html).not.toContain('>Accounts<')
    expect(html).not.toContain('request:sessions')
    const document = html.match(/data-stx-fragment-document="([^"]+)"/)![1]!

    const outer = (await store.respond(render('channels', document), url)!.json()).html as string
    expect(outer).toContain('Accounts')
    expect(outer).not.toContain('Desktop X sessions')
    expect(outer).toContain(`data-stx-fragment="request:sessions" data-stx-fragment-source="/settings?pane=channels" data-stx-fragment-document="${document}"></section>`)
    const inner = (await store.respond(render('sessions', document), url)!.json()).html as string
    expect(inner).toContain('Desktop X sessions')
    // Another browser cannot read the document's regions.
    expect(store.respond(new Request(url, { headers: { [deferredFragmentHeader]: 'sessions', [deferredDocumentHeader]: document } }), url)).toBeUndefined()
  })

  it('answers the nested region from a fresh render of its owning route', async () => {
    const response = await prepareRequestFragments(render('sessions'), url, page())
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const { html } = await response.json() as { html: string }
    expect(html).toContain('Desktop X sessions')
    expect(html).not.toContain('>Accounts<')
    const outer = (await (await prepareRequestFragments(render('channels'), url, page())).json() as { html: string }).html
    expect(outer).toContain('data-stx-fragment="request:sessions" data-stx-fragment-source="/settings?pane=channels"></section>')
  })

  it('defers a named nested region whose parent stays in the page', async () => {
    const html = pane.replace('data-stx-defer-fragment="channels"', 'data-stx-defer-fragment')
    const served = await (await prepareRequestFragments(render(), url, page(html))).text()
    expect(served).toContain('Accounts')
    expect(served).toContain('data-stx-fragment="request:sessions"')
    expect(served).not.toContain('Desktop X sessions')
  })

  it('leaves a key used at two depths in place', async () => {
    const html = pane.replace('<p id="outside">Outside</p>', '<section data-stx-defer-fragment="sessions"><p>Other</p></section>')
    const served = await (await prepareRequestFragments(render(), url, page(html))).text()
    expect(served).not.toContain('request:sessions')
    expect((await prepareRequestFragments(render('sessions'), url, page(html))).status).toBe(404)
    const outer = (await (await prepareRequestFragments(render('channels'), url, page(html))).json() as { html: string }).html
    expect(outer).toContain('Desktop X sessions')
  })
})
