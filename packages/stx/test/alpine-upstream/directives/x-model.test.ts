// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-model.spec.js
import { describe } from 'bun:test'
import { beChecked, haveData, haveText, haveValue, html, notBeChecked, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-model', () => {
  test('x-model has value binding when initialized',
    html`
      <div x-data="{ foo: 'bar' }">
        <input x-model="foo">
      </div>
    `,
    ({ get }) => { get('input').should(haveValue('bar')) },
  )

  test('x-model updates value when updated via input event',
    html`
      <div x-data="{ foo: 'bar' }">
        <input x-model="foo">
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('input').type('baz')
      get('span').should(haveText('barbaz'))
    },
  )

  test('x-model has value binding when updated',
    html`
      <div x-data="{ foo: 'bar' }">
        <input x-model="foo">
        <button x-on:click="foo = 'baz'">click me</button>
      </div>
    `,
    ({ get }) => {
      get('input').should(haveValue('bar'))
      get('button').click()
      get('input').should(haveValue('baz'))
    },
  )

  test('x-model casts value to number if number modifier is present',
    html`
      <div x-data="{ foo: null }">
        <input type="number" x-model.number="foo">
      </div>
    `,
    ({ get }) => {
      get('input').type('123')
      get('div').should(haveData('foo', 123))
    },
  )

  test('x-model trims value if trim modifier is present',
    html`
      <div x-data="{ foo: '' }">
        <input x-model.trim="foo">
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('input').type('bar     ')
      get('div').should(haveData('foo', 'bar'))
    },
  )

  test('x-model binds checkbox boolean',
    html`
      <div x-data="{ checked: false }">
        <input type="checkbox" x-model="checked">
        <span x-text="checked"></span>
      </div>
    `,
    ({ get }) => {
      get('input').should(notBeChecked())
      get('input').check()
      get('input').should(beChecked())
      get('span').should(haveText('true'))
      get('input').uncheck()
      get('input').should(notBeChecked())
      get('span').should(haveText('false'))
    },
  )

  test('x-model binds checkbox array',
    html`
      <div x-data="{ items: ['foo'] }">
        <input id="a" type="checkbox" value="foo" x-model="items">
        <input id="b" type="checkbox" value="bar" x-model="items">
        <span x-text="items.join(',')"></span>
      </div>
    `,
    ({ get }) => {
      get('#a').should(beChecked())
      get('#b').should(notBeChecked())
      get('#b').check()
      get('span').should(haveText('foo,bar'))
      get('#a').uncheck()
      get('span').should(haveText('bar'))
    },
  )

  test('x-model binds radio buttons',
    html`
      <div x-data="{ choice: 'a' }">
        <input id="ra" type="radio" name="choice" value="a" x-model="choice">
        <input id="rb" type="radio" name="choice" value="b" x-model="choice">
        <span x-text="choice"></span>
      </div>
    `,
    ({ get }) => {
      get('#ra').should(beChecked())
      get('#rb').should(notBeChecked())
      get('#rb').click()
      get('#rb').should(beChecked())
      get('span').should(haveText('b'))
    },
  )

  test('x-model binds select element',
    html`
      <div x-data="{ color: 'blue' }">
        <select x-model="color">
          <option value="red">Red</option>
          <option value="blue">Blue</option>
          <option value="green">Green</option>
        </select>
        <span x-text="color"></span>
      </div>
    `,
    ({ get }) => {
      get('select').should(haveValue('blue'))
      get('select').select('green')
      get('span').should(haveText('green'))
    },
  )

  test('x-model.lazy updates only on change event',
    html`
      <div x-data="{ foo: 'bar' }">
        <input x-model.lazy="foo">
        <span x-text="foo"></span>
      </div>
    `,
    ({ get }) => {
      get('input').type('baz')
      get('span').should(haveText('bar'))
      get('input').trigger('change')
      get('span').should(haveText('barbaz'))
    },
  )
})
