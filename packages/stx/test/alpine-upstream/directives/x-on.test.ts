// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-on.spec.js
import { describe } from 'bun:test'
import { haveAttribute, haveData, haveText, html, notBeChecked, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-on', () => {
  test('data modified in event listener updates affected attribute bindings',
    html`
      <div x-data="{ foo: 'bar' }">
        <button x-on:click="foo = 'baz'"></button>
        <span x-bind:foo="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveAttribute('foo', 'bar'))
      get('button').click()
      get('span').should(haveAttribute('foo', 'baz'))
    },
  )

  test('can call a method without parenthesis',
    html`
      <div x-data="{ foo: 'bar', baz($event) { this.foo = $event.target.dataset.bob } }">
        <button x-on:click="baz" data-bob="lob"></button>
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('lob'))
    },
  )

  test('event object is not passed if other params are present',
    html`
      <div x-data="{ foo: 'bar', baz(word) { this.foo = word } }">
        <button x-on:click="baz('foo')" data-bob="lob"></button>
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('foo'))
    },
  )

  test('increment / compound assignment in event listener updates signal',
    html`
      <div x-data="{ count: 0 }">
        <button id="inc" @click="count++">inc</button>
        <button id="add" @click="count += 5">add</button>
        <span x-text="count"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('0'))
      get('#inc').click()
      get('span').should(haveText('1'))
      get('#add').click()
      get('span').should(haveText('6'))
    },
  )

  test('.stop modifier',
    html`
      <div x-data="{ foo: 'bar' }">
        <button x-on:click="foo = 'baz'">
          <h1>h1</h1>
          <h2 @click.stop>h2</h2>
        </button>
      </div>
    `,
    ({ get }) => {
      get('div').should(haveData('foo', 'bar'))
      get('h2').click()
      get('div').should(haveData('foo', 'bar'))
      get('h1').click()
      get('div').should(haveData('foo', 'baz'))
    },
  )

  test('.capture modifier',
    html`
      <div x-data="{ foo: 'bar', count: 0 }">
        <button @click.capture="count = count + 1; foo = 'baz'">
          <h1>h1</h1>
          <h2 @click="foo = 'bob'">h2</h2>
        </button>
      </div>
    `,
    ({ get }) => {
      get('div').should(haveData('foo', 'bar'))
      get('h2').click()
      get('div').should(haveData('foo', 'bob'))
      get('div').should(haveData('count', 1))
    },
  )

  test('.capture modifier with @keyup and specified key',
    html`
      <div x-data="{ foo: 'bar', count: 0 }">
        <span @keyup.enter.capture="count = count + 1; foo = 'span'">
          <input type="text" @keyup.enter="foo = 'input'">
        </span>
      </div>
    `,
    ({ get }) => {
      get('div').should(haveData('foo', 'bar'))
      get('input').type('{enter}')
      get('div').should(haveData('foo', 'input'))
      get('div').should(haveData('count', 1))
    },
  )

  test('.self modifier',
    html`
      <div x-data="{ foo: 'bar' }">
        <h1 x-on:click.self="foo = 'baz'" id="selfTarget">
          content
          <button>click</button>
          content
        </h1>
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('bar'))
      get('h1').click()
      get('span').should(haveText('baz'))
    },
  )

  test('.prevent modifier',
    html`
      <div x-data="{}">
        <input type="checkbox" x-on:click.prevent>
      </div>
    `,
    ({ get }) => {
      get('input').check()
      get('input').should(notBeChecked())
    },
  )

  test('.once modifier',
    html`
      <div x-data="{ count: 0 }">
        <button @click.once="count++">click</button>
        <span x-text="count"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('0'))
      get('button').click()
      get('span').should(haveText('1'))
      get('button').click()
      get('span').should(haveText('1'))
    },
  )
})
