// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-show.spec.js
import { describe } from 'bun:test'
import { beHidden, beVisible, haveAttribute, html, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-show', () => {
  test('x-show toggles display: none; with no other style attributes',
    html`
      <div x-data="{ show: true }">
        <span x-show="show">thing</span>
        <button x-on:click="show = false"></button>
      </div>
    `,
    ({ get }) => {
      get('span').should(beVisible())
      get('button').click()
      get('span').should(beHidden())
    },
  )

  test('x-show (with true default) toggles display: none; even if it exists with the page load',
    html`
      <div x-data="{ show: true }">
        <span x-show="show" style="display: none;">thing</span>
        <button x-on:click="show = false"></button>
      </div>
    `,
    ({ get }) => {
      get('span').should(beVisible())
      get('button').click()
      get('span').should(beHidden())
    },
  )

  test('x-show (with false default) toggles display: none; even if it exists with the page load',
    html`
      <div x-data="{ show: false }">
        <span x-show="show" style="display: none;">thing</span>
        <button x-on:click="show = true"></button>
      </div>
    `,
    ({ get }) => {
      get('span').should(beHidden())
      get('button').click()
      get('span').should(beVisible())
    },
  )

  test('x-show toggles display: none; with other style attributes',
    html`
      <div x-data="{ show: true }">
        <span x-show="show" style="color: blue;">thing</span>
        <button x-on:click="show = false"></button>
      </div>
    `,
    ({ get }) => {
      get('span').should(beVisible())
      get('span').should(haveAttribute('style', 'color: blue;'))
      get('button').click()
      get('span').should(beHidden())
    },
  )

  test('x-show takes precedence over style bindings for display property',
    html`
      <div x-data="{ show: false }">
        <span x-show="show" :style="'color: red;'">thing</span>
        <span :style="'color: red;'" x-show="show">thing</span>
      </div>
    `,
    ({ get }) => {
      get('span:nth-of-type(1)').should(beHidden())
      get('span:nth-of-type(2)').should(beHidden())
    },
  )
})
