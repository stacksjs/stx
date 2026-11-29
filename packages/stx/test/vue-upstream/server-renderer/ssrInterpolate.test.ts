// Upstream: vuejs/core@009507782 packages/server-renderer/__tests__/ssrInterpolate.spec.ts
import { expect, test } from 'bun:test'
import { escapeHtml, h, renderToString } from '../../../src'

test('ssr: interpolate', () => {
  expect(renderToString(0)).toBe(`0`)
  expect(renderToString(`foo`)).toBe(`foo`)
  expect(renderToString(`<div>`)).toBe(`&lt;div&gt;`)
  expect(renderToString(h('span', null, `<div>`))).toBe(`<span>&lt;div&gt;</span>`)
  expect(escapeHtml(JSON.stringify([1, 2, 3], null, 2))).toBe(
    JSON.stringify([1, 2, 3], null, 2),
  )
  expect(
    renderToString(
      JSON.stringify(
        {
          foo: 1,
          bar: `<div>`,
        },
        null,
        2,
      ),
    ),
  ).toBe(
    escapeHtml(
      JSON.stringify(
        {
          foo: 1,
          bar: `<div>`,
        },
        null,
        2,
      ),
    ),
  )
})
