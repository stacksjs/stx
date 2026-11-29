import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDir } from '../../src/temp-dir'
import { processDirectives } from '../../src/process'
import { extractStaticFragments } from '../../src/static-fragments'
import { expect, test } from 'bun:test'
import { initializeComponentClientFactories, injectComponentClientFactories, registerComponentClientFactory } from '../../src/component-client-factories'

test('an inert first instance cannot hide the shared factories used by later active components', () => {
  const context = {}
  initializeComponentClientFactories(context)
  const factory = 'function(scope) { window.runs.push(scope) }'
  const id = registerComponentClientFactory(context, factory)
  registerComponentClientFactory(context, factory)
  const invoke = (scope: string) => `<script data-stx-scoped>window.__stxComponentFactories[${JSON.stringify(id)}](${JSON.stringify(scope)});</script>`
  const html = injectComponentClientFactories(`<!DOCTYPE html><html><head></head><body>
<!-- <template> --> <p title="<template>">Example</p>
<template>${invoke('inactive')}</template>${invoke('active')}</body></html>`, context)
  const prelude = html.match(/<script[^>]*data-stx-component-factories[^>]*>([\s\S]*?)<\/script>/)
  expect(prelude).not.toBeNull()
  expect(html.indexOf(prelude![0])).toBeLessThan(html.indexOf(`<template>${invoke('inactive')}`))
  expect(html.indexOf(prelude![0])).toBeGreaterThan(html.indexOf('Example</p>'))
  const host = { runs: [] as string[] }
  new Function('window', prelude![1]!)(host)
  // The inactive template does not execute its invocation at parse time.
  new Function('window', `window.__stxComponentFactories[${JSON.stringify(id)}]('active')`)(host)
  expect(host.runs).toEqual(['active'])
  new Function('window', `window.__stxComponentFactories[${JSON.stringify(id)}]('inactive')`)(host)
  expect(host.runs).toEqual(['active', 'inactive'])
})


test.each([1, 2])('minifies factory-local names while preserving the registry and instance values (%s call(s))', (count) => {
  const context = {}
  initializeComponentClientFactories(context)
  const body = `function (componentIdentifier) {
    const instanceValue = arguments[1][0];
    window.runs.push({ componentIdentifier, instanceValue });
  }`
  const calls = Array.from({ length: count }, (_unused, index) => {
    const id = registerComponentClientFactory(context, body)
    return `<script data-stx-scoped>window.__stxComponentFactories[${JSON.stringify(id)}]("root${index}", /*stx-values*/[${index}]);</script>`
  })
  const html = injectComponentClientFactories(calls.join(''), context, true)
  expect(html).not.toContain('const instanceValue')
  const host = { runs: [] as { componentIdentifier: string, instanceValue: number }[] }
  for (const script of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))
    new Function('window', script[1]!)(host)
  expect(host.runs).toEqual(Array.from({ length: count }, (_unused, instanceValue) => ({ componentIdentifier: `root${instanceValue}`, instanceValue })))
})

test('a factory used only by one deferred fragment travels with its instances', () => {
  const context = {}
  initializeComponentClientFactories(context)
  const onlyInCalendar = 'function(scope) { window.calendarRuns.push(scope) }'
  const shared = 'function(scope) { window.sharedRuns.push(scope) }'
  const invoke = (body: string, scope: string) => {
    const id = registerComponentClientFactory(context, body)
    return `<script data-stx-scoped>window.__stxComponentFactories[${JSON.stringify(id)}](${JSON.stringify(scope)});</script>`
  }
  const page = `<div data-stx-defer-fragment="calendar">
    <template>${invoke(onlyInCalendar, 'previous')}</template>
    ${invoke(onlyInCalendar, 'next')}${invoke(shared, 'inside')}
  </div>${invoke(shared, 'outside')}`
  const full = injectComponentClientFactories(page, context, false, true)
  const { html, assets } = extractStaticFragments(full)
  expect(html).not.toContain(onlyInCalendar)
  expect(html).toContain(shared)
  expect(assets).toHaveLength(1)
  const fragment = assets[0]!.html
  expect(fragment).toContain(onlyInCalendar)
  expect(fragment).not.toContain(shared)
  expect(fragment.indexOf('data-stx-component-factories')).toBeLessThan(fragment.indexOf('<template>'))
  expect(fragment.indexOf('data-stx-component-factories')).toBeGreaterThanOrEqual(0)
})

test('a removed server branch cannot remove the shared component prelude', async () => {
  const directory = createTempDir('stx-factory-branch-')
  try {
    await Bun.write(join(directory, 'Counter.stx'), '<script client>const value = state(0)</script><button :text="value"></button>')
    const output = await processDirectives('@if(hidden)<Counter />@endif<Counter />', { hidden: false }, join(directory, 'page.stx'), { componentsDir: directory }, new Set())
    const prelude = output.match(/<script[^>]*data-stx-component-factories[^>]*>([\s\S]*?)<\/script>/)
    expect(prelude).not.toBeNull()
    const invocation = output.match(/window\.__stxComponentFactories\["([a-f0-9]+)"\]/)
    expect(invocation).not.toBeNull()
    const host: Record<string, any> = {}
    new Function('window', prelude![1]!)(host)
    expect(typeof host.__stxComponentFactories[invocation![1]!]).toBe('function')
    expect(output.indexOf(prelude![0])).toBeLessThan(output.indexOf(invocation![0]))
  }
  finally { rmSync(directory, { recursive: true, force: true }) }
})
