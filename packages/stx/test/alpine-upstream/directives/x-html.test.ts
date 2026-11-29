// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-html.spec.js
import { describe } from 'bun:test'
import { haveText, html, notHaveText, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-html', () => {
  test('sets html on init',
    html`
      <div x-data="{ foo: '<h1>hey</h1>' }">
        <span x-html="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('h1').should(haveText('hey'))
    },
  )

  test('sets html on update',
    html`
      <div x-data="{ foo: '' }">
        <button x-on:click="foo = '<h1>hey</h1>'">Show "bar"</button>
        <span x-html="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(notHaveText('hey'))
      get('button').click()
      get('h1').should(haveText('hey'))
    },
  )

  test('x-html sets HTML to a blank string when value is null',
    html`
      <div x-data="{ html: null }">
        <span x-html="html">original HTML</span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText(''))
    },
  )

  test('x-html sets HTML to a blank string when value is undefined',
    html`
      <div x-data="{ html: undefined }">
        <span x-html="html">original HTML</span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText(''))
    },
  )
})
