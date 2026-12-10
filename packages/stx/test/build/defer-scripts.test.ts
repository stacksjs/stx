import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { deferFragmentScripts, deferScripts } from '../../src/build-defer-scripts'

test('template mentions in runtime strings and comments do not hide later setup', () => {
  const result = deferScripts('<script>// A <template :if> is inert\nwindow.runtimeReady=true;</script><!-- <template> --><script>window.setupReady=true;</script>')
  expect(result.html.match(/ defer /g)?.length).toBe(2)
  expect(result.assets[1]?.contents).toContain('window.setupReady')
})

test('defers runtime and dependent setup in document order, preserving attributes', () => {
  const input = '<head><script data-stx-runtime src="/_stx/runtime.js"></script><script nonce="test" data-stx-modules>window.setup = true</script></head><body><script client>window.setup()</script></body>'
  const result = deferScripts(input)
  expect(result.html).toContain('data-stx-runtime src="/_stx/runtime.js" defer')
  expect(result.assets.map(asset => asset.contents)).toEqual(['window.setup = true', 'window.setup()'])
  expect(result.html).toContain('nonce="test" data-stx-modules defer src="/_stx/modules.')
  expect(result.html.indexOf(result.assets[0]!.filename)).toBeLessThan(result.html.indexOf(result.assets[1]!.filename))
  expect(result.bytesInlined).toBe('window.setup = truewindow.setup()'.length)
  for (const { contents, filename } of result.assets) {
    const integrity = createHash('sha256').update(contents).digest('base64')
    expect(result.html).toContain(`src="/_stx/${filename}" data-stx-externalized integrity="sha256-${integrity}"`)
  }
  expect(deferScripts(result.html)).toEqual({ html: result.html, assets: [], bytesInlined: 0 })
})

test('keeps pre-paint, data, module, async and inert template scripts untouched', () => {
  const preserved = '<script data-stx-appearance-bootstrap>preferences()</script><script data-stx-color-mode-boot>theme()</script><script stx-inline>paint()</script><script type="application/ld+json">{}</script><script type=module src="/module.js"></script><script async src="/third-party.js"></script><template><template><script>nested()</script></template><script>later()</script></template>'
  expect(deferScripts(preserved)).toEqual({ html: preserved, assets: [], bytesInlined: 0 })
})

test('deduplicates identical setup and supports a custom asset base', () => {
  const result = deferScripts('<script>same()</script><script>same()</script>', '/assets')
  expect(result.assets).toHaveLength(1)
  expect(result.html.match(/src="\/assets\//g)).toHaveLength(2)
})

test('shares one integrity-protected asset for eager component factory calls across markup', () => {
  const firstCall = 'window.__stxComponentFactories["435878c55a1da733"]("stx_button_first", /*stx-values*/["First"]);'
  const secondCall = 'window.__stxComponentFactories["435878c55a1da733"]("stx_button_second",["Second"]);'
  const input = `<main><!-- A comment with <script> markup. --><button data-stx-scope="stx_button_first">First</button>
    <script data-stx-csp-script data-stx-scoped data-stx-run="always" data-stx-owner="stx_button_first" client>${firstCall}</script>
    <section><button data-stx-scope="stx_button_second">Second</button>
    <script data-stx-csp-script data-stx-scoped data-stx-run="always" data-stx-owner="stx_button_second" client>${secondCall}</script></section></main>`
  const result = deferScripts(input)

  expect(result.assets).toHaveLength(1)
  const asset = result.assets[0]!
  expect(asset.contents).toContain(firstCall)
  expect(asset.contents).toContain(secondCall)
  expect(asset.contents.indexOf(firstCall)).toBeLessThan(asset.contents.indexOf(secondCall))
  expect(result.html.match(/data-stx-externalized/g)).toHaveLength(1)
  expect(result.html).toContain(`integrity="sha256-${createHash('sha256').update(asset.contents).digest('base64')}"`)
  expect(result.html).toContain('<button data-stx-scope="stx_button_second">Second</button>')
  expect(result.html).toContain('<!-- A comment with <script> markup. -->')

  const mounted: Array<[string, string[]]> = []
  const rootFirst = { __stx_disposers: () => {} }
  const rootSecond = {}
  const run = new Function('window', 'document', asset.contents)
  run({ __stxComponentFactories: { '435878c55a1da733': (owner: string, values: string[]) => mounted.push([owner, values]) } }, {
    querySelector: (selector: string) => selector.includes('first') ? rootFirst : rootSecond,
  })
  expect(mounted).toEqual([['stx_button_second', ['Second']]])
})

test('defers only the scripts that fragment hydration runs', () => {
  const inline = '<script>authorSetup()</script><script data-stx-scoped stx-inline>paint()</script>'
  const result = deferFragmentScripts(`${inline}<script data-stx-scoped>fragmentSetup()</script>`, '/_stx-fragments')
  expect(result.html.startsWith(inline)).toBe(true)
  expect(result.html).toContain('data-stx-scoped defer src="/_stx-fragments/modules.')
  expect(result.assets.map(asset => asset.contents)).toEqual(['fragmentSetup()'])
})

test('keeps a precompiled clone setup as an inert descriptor beside the component', () => {
  const attrs = 'data-stx-scoped data-stx-owner="scope" data-stx-csp-setup="factory"'
  const setup = 'window.setup()'
  const result = deferScripts(`<div data-stx-scope="scope"></div><script ${attrs} type="text/javascript">${setup}</script>`)
  expect(result).toEqual({
    html: `<div data-stx-scope="scope"></div><script ${attrs} type="application/stx-pending"></script>`,
    assets: [],
    bytesInlined: setup.length,
  })
  expect(deferScripts(result.html)).toEqual({ html: result.html, assets: [], bytesInlined: 0 })
})

test('drops duplicate setup source inside an inert loop template', () => {
  const attrs = 'data-stx-scoped data-stx-owner="scope" data-stx-csp-setup="factory"'
  const content = '<div data-stx-scope="scope"></div><script>authorSetup()</script>'
  const setup = 'window.setup()'
  const result = deferScripts(`<template :for="item in items">${content}<script ${attrs}>${setup}</script></template>`)
  expect(result).toEqual({
    html: `<template :for="item in items">${content}<script ${attrs} type="application/stx-pending"></script></template>`,
    assets: [],
    bytesInlined: setup.length,
  })
})

test('never groups a factory call into one outside the nested fragment holding it (#2275)', () => {
  const call = (owner: string) => `<script data-stx-scoped data-stx-run="always" data-stx-owner="${owner}" client>window.__stxComponentFactories["435878c55a1da733"]("${owner}",["${owner}"]);</script>`
  const input = `<section data-stx-defer-fragment>
    <button data-stx-scope="stx_button_outer">Outer</button>${call('stx_button_outer')}
    <button data-stx-scope="stx_button_outer_two">Outer two</button>${call('stx_button_outer_two')}
    <div data-stx-defer-fragment data-stx-defer-nested>
      <button data-stx-scope="stx_button_inner">Inner</button>${call('stx_button_inner')}
      <button data-stx-scope="stx_button_inner_two">Inner two</button>${call('stx_button_inner_two')}
    </div>
  </section>`
  const { assets } = deferScripts(input)
  // One group for each fragment: a nested fragment loads after its parent, and
  // a group the parent ran would find its components missing.
  expect(assets).toHaveLength(2)
  expect(assets.map(asset => [asset.contents.includes('stx_button_outer"]'), asset.contents.includes('stx_button_inner"]')])).toEqual([[true, false], [false, true]])
})

test('groups the inline setup of components used once with their neighbours', () => {
  const setup = (owner: string, values = '') => `(function(n){window.mounted.push([n,arguments[1]])})(${JSON.stringify(owner)}${values})`
  const tag = (owner: string, body: string) => `<div data-stx-scope="${owner}"></div><script data-stx-csp-script data-stx-scoped data-stx-run="always" data-stx-owner="${owner}" client>${body}</script>`
  const input = `<main>${tag('stx_header_1', setup('stx_header_1'))}
    ${tag('stx_drawer_2', `${setup('stx_drawer_2', ', /*stx-values*/["Menu"]')};`)}
    ${tag('stx_button_3', 'window.__stxComponentFactories["435878c55a1da733"]("stx_button_3",["Go"]);')}</main>`
  const result = deferScripts(input)

  expect(result.assets).toHaveLength(1)
  expect(result.html.match(/data-stx-externalized/g)).toHaveLength(1)
  expect(result.html).toContain('data-stx-factory-group data-stx-csp-script defer src="/_stx/modules.')
  const asset = result.assets[0]!.contents
  expect(asset.indexOf('stx_header_1')).toBeLessThan(asset.indexOf('stx_drawer_2'))
  expect(asset.indexOf('stx_drawer_2')).toBeLessThan(asset.indexOf('stx_button_3'))

  // Each call keeps its owner check: a root already bound is left alone.
  const mounted: unknown[] = []
  const roots: Record<string, object> = { stx_header_1: {}, stx_drawer_2: { __stx_disposers: () => {} }, stx_button_3: {} }
  new Function('window', 'document', asset)(
    { mounted, __stxComponentFactories: { '435878c55a1da733': (owner: string, values: string[]) => mounted.push([owner, values]) } },
    { querySelector: (selector: string) => roots[/"([^"]+)"/.exec(selector)![1]!] },
  )
  expect(mounted).toEqual([['stx_header_1', undefined], ['stx_button_3', ['Go']]])
})

test('leaves an inline setup alone unless it is one call for its own root', () => {
  const tag = (owner: string, body: string) => `<script data-stx-scoped data-stx-run="always" data-stx-owner="${owner}" client>${body}</script>`
  const call = (owner: string) => `(function(n){window.mounted.push(n)})("${owner}")`
  for (const body of [
    // A declaration after the call is global as written, and would not be inside a group.
    `${call('stx_a_1')};function helper(){}`,
    // It reads its own tag.
    `(function(n){window.mounted.push(document.currentScript)})("stx_a_1")`,
    // It sets up a different root.
    call('stx_other_9'),
    // Not a function call at all.
    `("stx_a_1")`,
  ]) {
    const result = deferScripts(tag('stx_a_1', body) + tag('stx_b_2', call('stx_b_2')))
    expect(result.html).not.toContain('data-stx-factory-group')
    expect(result.assets).toHaveLength(2)
  }
})
