// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-init.spec.js
// & x-cloak.spec.js & x-ignore.spec.js
import { describe } from 'bun:test'
import { haveClasses, haveText, html, notHaveAttribute, notHaveClasses, notHaveText, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-init', () => {
  test('sets text on init',
    html`
      <div x-data="{ foo: 'bar' }" x-init="foo = 'baz'">
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => get('span').should(haveText('baz')),
  )

  test('changes made in x-init happen before the rest of the component',
    html`
      <div x-data="{ foo: 'bar' }" x-init="$refs.foo.textContent = 'yo'">
        <span x-text="foo" x-ref="foo">baz</span>
      </div>
    `,
    ({ get }) => get('span').should(haveText('bar')),
  )

  test('can make deferred changes with $nextTick',
    html`
      <div x-data="{ foo: 'bar' }" x-init="$nextTick(() => $refs.foo.textContent = 'yo')">
        <span x-text="foo" x-ref="foo">baz</span>
      </div>
    `,
    ({ get }) => get('span').should(haveText('yo')),
  )

  test('x-init will not evaluate expression if it is empty',
    html`
      <div x-data="{ foo: 'bar' }" x-init=" ">
        <span x-text="foo" x-ref="foo">baz</span>
      </div>
    `,
    ({ get }) => get('span').should(haveText('bar')),
  )
})

describe('alpine/directives/x-cloak', () => {
  test('x-cloak is removed',
    html`
      <div x-data="{ hidden: true }">
        <span x-cloak></span>
      </div>
    `,
    ({ get }) => get('span').should(notHaveAttribute('x-cloak')),
  )
})

describe('alpine/directives/x-ignore', () => {
  test('x-ignore skips subtree bindings',
    html`
      <div x-data="{ foo: 'bar' }">
        <div x-ignore>
          <span x-text="foo"></span>
        </div>
      </div>
    `,
    ({ get }) => {
      get('span').should(notHaveText('bar'))
    },
  )

  test('x-ignore.self skips own element bindings but processes children',
    html`
      <div x-data="{ foo: 'bar' }">
        <h1 x-ignore.self :class="foo">
          <span x-text="foo"></span>
        </h1>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('h1').should(notHaveClasses(['bar']))
    },
  )
})
