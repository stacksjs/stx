import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { deferScripts } from '../../src/build-defer-scripts'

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
