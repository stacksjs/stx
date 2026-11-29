// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-for.spec.js
import { describe } from 'bun:test'
import { exist, haveText, html, notExist, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-for', () => {
  test('renders loops with x-for',
    html`
      <div x-data="{ items: ['foo'] }">
        <button x-on:click="items = ['foo', 'bar']">click me</button>
        <template x-for="item in items">
          <span x-text="item"></span>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span:nth-of-type(1)').should(haveText('foo'))
      get('span:nth-of-type(2)').should(notExist())
      get('button').click()
      get('span:nth-of-type(1)').should(haveText('foo'))
      get('span:nth-of-type(2)').should(haveText('bar'))
    },
  )

  test('renders loops with x-for that have space or newline',
    html`
      <div x-data="{ items: ['foo'] }">
        <button x-on:click="items = ['foo', 'bar']">click me</button>
        <div id="one">
          <template x-for="
            (
              item
            ) in items
          ">
            <span x-text="item"></span>
          </template>
        </div>
        <div id="two">
          <template x-for=" (
              item,
              index
            ) in items
          ">
            <span x-text="item"></span>
          </template>
        </div>
      </div>
    `,
    ({ get }) => {
      get('#one span:nth-of-type(1)').should(haveText('foo'))
      get('#one span:nth-of-type(2)').should(notExist())
      get('#two span:nth-of-type(1)').should(haveText('foo'))
      get('#two span:nth-of-type(2)').should(notExist())
      get('button').click()
      get('#one span:nth-of-type(1)').should(haveText('foo'))
      get('#one span:nth-of-type(2)').should(haveText('bar'))
      get('#two span:nth-of-type(1)').should(haveText('foo'))
      get('#two span:nth-of-type(2)').should(haveText('bar'))
    },
  )

  test('removes all elements when array is empty and previously had one item',
    html`
      <div x-data="{ items: ['foo'] }">
        <button x-on:click="items = []">click me</button>
        <template x-for="item in items">
          <span x-text="item"></span>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span').should(exist())
      get('button').click()
      get('span').should(notExist())
    },
  )

  test('removes all elements when array is empty and previously had multiple items',
    html`
      <div x-data="{ items: ['foo', 'bar', 'world'] }">
        <button x-on:click="items = []">click me</button>
        <template x-for="item in items">
          <span x-text="item"></span>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span:nth-of-type(1)').should(exist())
      get('span:nth-of-type(2)').should(exist())
      get('span:nth-of-type(3)').should(exist())
      get('button').click()
      get('span:nth-of-type(1)').should(notExist())
      get('span:nth-of-type(2)').should(notExist())
      get('span:nth-of-type(3)').should(notExist())
    },
  )

  test('elements inside of loop are reactive',
    html`
      <div x-data="{ items: ['first'], foo: 'bar' }">
        <button x-on:click="foo = 'baz'">click me</button>
        <template x-for="item in items">
          <span>
            <h1 x-text="item"></h1>
            <h2 x-text="foo"></h2>
          </span>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span').should(exist())
      get('h1').should(haveText('first'))
      get('h2').should(haveText('bar'))
      get('button').click()
      get('span').should(exist())
      get('h1').should(haveText('first'))
      get('h2').should(haveText('baz'))
    },
  )

  test('supports index variable in x-for',
    html`
      <div x-data="{ items: ['a', 'b', 'c'] }">
        <template x-for="(item, index) in items">
          <span x-text="index + ':' + item"></span>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span:nth-of-type(1)').should(haveText('0:a'))
      get('span:nth-of-type(2)').should(haveText('1:b'))
      get('span:nth-of-type(3)').should(haveText('2:c'))
    },
  )

  test('adding key attribute moves dom nodes properly',
    html`
      <div x-data="{ items: ['foo', 'bar'] }">
        <button x-on:click="items = ['bob', 'bar', 'foo', 'baz']" id="reorder">click me</button>
        <template x-for="item in items" :key="item">
          <span x-text="item"></span>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span:nth-of-type(1)').should(haveText('foo'))
      get('span:nth-of-type(2)').should(haveText('bar'))
      get('#reorder').click()
      get('span:nth-of-type(1)').should(haveText('bob'))
      get('span:nth-of-type(2)').should(haveText('bar'))
      get('span:nth-of-type(3)').should(haveText('foo'))
      get('span:nth-of-type(4)').should(haveText('baz'))
    },
  )
})
