// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-text.spec.js
import { describe } from 'bun:test'
import { haveText, html, notHaveText, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-text', () => {
  test('sets text on init',
    html`
      <div x-data="{ foo: 'bar' }">
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => { get('span').should(haveText('bar')) },
  )

  test('sets text on update',
    html`
      <div x-data="{ foo: '' }">
        <button x-on:click="foo = 'bar'">Show "bar"</button>
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(notHaveText('bar'))
      get('button').click()
      get('span').should(haveText('bar'))
    },
  )

  test('sets text on SVG elements',
    html`
      <div x-data="{ foo: 'bar' }">
        <svg viewBox="0 0 240 80">
          <text x="30" y="50" x-text="foo"></text>
        </svg>
      </div>
    `,
    ({ get }) => get('svg text').should(haveText('bar')),
  )
})
