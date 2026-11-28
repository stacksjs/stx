import { expect, it } from 'bun:test'
import { hoistDocumentStyles } from '../../src/document-styles'
import { extractStaticFragments, staticFragmentPaths } from '../../src/static-fragments'

it('preserves an opted-in host and writes its nested markup and styles to a content-addressed asset', () => {
  const doc = `<!doctype html><html><head></head><body>
    <section id="eager"><style>.row { color: red }</style><p>General</p></section>
    <section id="later" data-stx-defer-fragment hidden>
      <section><style>.row { color: blue }</style><p>Preference</p></section>
      <section data-stx-defer-fragment><p>Nested preference</p></section>
    </section>
    <section id="last"><p>Last pane</p></section>
  </body></html>`
  const prepared = hoistDocumentStyles(doc, true)
  const { html, assets } = extractStaticFragments(prepared)
  expect(assets).toHaveLength(1)
  expect(html).toContain('<head><style>.row { color: red }</style>')
  expect(html).toContain('<section id="later" data-stx-defer-fragment hidden data-stx-fragment=')
  expect(html).toContain('<section id="last"><p>Last pane</p></section>')
  expect(html).not.toContain('Preference')
  expect(html).not.toContain('color: blue')
  expect(assets[0]?.html).toContain('<section><style>.row { color: blue }</style><p>Preference</p></section>')
  expect(assets[0]?.html).toContain('Nested preference')
  expect(staticFragmentPaths(html)).toEqual([`/_stx-fragments/${assets[0]?.hash}.json`])
  expect(extractStaticFragments(html)).toEqual({ html, assets: [] })
  expect(extractStaticFragments(prepared).assets).toEqual(assets)
})

it('leaves quoted attributes, scripts, comments, and template contents alone', () => {
  const html = `<template><section data-stx-defer-fragment>template</section></template>
  <section title="data-stx-defer-fragment">quoted</section>
  <!-- <section data-stx-defer-fragment>comment</section> -->
  <script>const html = '<section data-stx-defer-fragment>script</section>'</script>`
  expect(extractStaticFragments(html)).toEqual({ html, assets: [] })
})
