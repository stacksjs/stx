// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/magics/
// ($el.spec.js, $refs.spec.js, $nextTick.spec.js, $dispatch.spec.js, $watch.spec.js)
import { describe } from 'bun:test'
import { haveText, html, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/magics/$el', () => {
  test('$el returns the current element',
    html`
      <div x-data>
        <button @click="$el.textContent = 'foo'">click me</button>
      </div>
    `,
    ({ get }) => {
      get('button').should(haveText('click me'))
      get('button').click()
      get('button').should(haveText('foo'))
    },
  )
})

describe('alpine/magics/$refs', () => {
  test('can reference elements from event listeners',
    html`
      <div x-data="{}">
        <button x-on:click="$refs['bob'].textContent = 'lob'"></button>
        <span x-ref="bob"></span>
      </div>
    `,
    ({ get }) => {
      get('button').click()
      get('span').should(haveText('lob'))
    },
  )

  test('can reference elements from data object methods',
    html`
      <div x-data="{ foo() { this.$refs.bob.textContent = 'lob' } }">
        <button x-on:click="foo()"></button>
        <span x-ref="bob"></span>
      </div>
    `,
    ({ get }) => {
      get('button').click()
      get('span').should(haveText('lob'))
    },
  )

  test('can reference elements from x-init',
    html`
      <div x-data x-init="$refs.foo.textContent = 'lob'">
        <span x-ref="foo">bob</span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('lob'))
    },
  )
})

describe('alpine/magics/$nextTick', () => {
  test('$nextTick runs code on the next available managed tick',
    html`
      <div x-data="{foo: 'bar'}">
        <span x-text="foo" x-ref="span"></span>
        <button x-on:click="foo = 'baz'; $nextTick(() => {$refs.span.textContent = 'bob'})">click</button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('bob'))
    },
  )

  test('$nextTick waits for x-for to finish rendering',
    html`
      <div x-data="{list: ['one', 'two'], check: 2}">
        <template x-for="item in list">
          <span x-text="item"></span>
        </template>
        <p x-text="check"></p>
        <button x-on:click="list = ['one', 'two', 'three']; $nextTick(() => {check = document.querySelectorAll('span').length})">click</button>
      </div>
    `,
    ({ get }) => {
      get('p').should(haveText('2'))
      get('button').click()
      get('p').should(haveText('3'))
    },
  )
})

describe('alpine/magics/$dispatch', () => {
  test('$dispatch dispatches events properly',
    html`
      <div x-data="{ foo: 'bar' }" x-on:custom-event="foo = $event.detail.newValue">
        <span x-text="foo"></span>
        <button x-on:click="$dispatch('custom-event', {newValue: 'baz'})">click me</button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('baz'))
    },
  )

  test('$dispatch with bubbles overwrite to false should not bubble to parent',
    html`
      <div x-data="{ foo: 'bar' }" x-on:custom-event="foo = $event.detail.newValue">
        <span x-text="foo"></span>
        <button x-on:click="$dispatch('custom-event', {newValue: 'baz'}, {bubbles: false})">click me</button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('bar'))
    },
  )

  test('$dispatch with bubbles overwrite to false handles event on same element',
    html`
      <div x-data="{ foo: 'bar' }">
        <span x-text="foo"></span>
        <button
          x-on:custom-event="foo = $event.detail.newValue"
          x-on:click="$dispatch('custom-event', {newValue: 'baz'}, {bubbles: false})">click me</button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('baz'))
    },
  )

  test('$dispatch cancelable can be canceled by $event.preventDefault()',
    html`
      <div x-data="{ foo: 'bar' }" x-on:prevented-event="$event.preventDefault()">
        <span x-text="foo"></span>
        <button x-on:click="if($dispatch('not-prevented-event')){ foo = 'baz'; } if($dispatch('prevented-event')){ foo = 'bar'; }">
          click me
        </button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('bar'))
      get('button').click()
      get('span').should(haveText('baz'))
    },
  )
})

describe('alpine/magics/$watch', () => {
  test('$watch watches property changes',
    html`
      <div
        x-data="{ foo: 'bar', bob: 'lob' }"
        x-init="$watch('foo', value => { bob = value })"
      >
        <h1 x-text="foo"></h1>
        <h2 x-text="bob"></h2>
        <button x-on:click="foo = 'baz'"></button>
      </div>
    `,
    ({ get }) => {
      get('h1').should(haveText('bar'))
      get('h2').should(haveText('lob'))
      get('button').click()
      get('h1').should(haveText('baz'))
      get('h2').should(haveText('baz'))
    },
  )

  test('$watch receives old value',
    html`
      <div
        x-data="{ foo: 'bar', fresh: '', old: '' }"
        x-init="$watch('foo', (value, oldValue) => { fresh = value; old = oldValue; })"
      >
        <h1 x-text="fresh"></h1>
        <h2 x-text="old"></h2>
        <button x-on:click="foo = 'baz'"></button>
      </div>
    `,
    ({ get }) => {
      get('button').click()
      get('h1').should(haveText('baz'))
      get('h2').should(haveText('bar'))
    },
  )

  test('$watch ignores other dependencies',
    html`
      <div
        x-data="{ a: 0, b: 0, c: 0 }"
        x-init="$watch('a', () => { c = a + b })"
      >
        <button @click="a++" id="a">a</button>
        <button @click="b++" id="b">b</button>
        <span x-text="c"></span>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('0'))
      get('#a').click()
      get('span').should(haveText('1'))
      get('#b').click()
      get('span').should(haveText('1'))
    },
  )
})
