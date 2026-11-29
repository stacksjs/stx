// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-bind.spec.js
// & x-bind-class.spec.js & x-bind-style.spec.js
import { describe } from 'bun:test'
import {
  haveAttribute,
  haveClasses,
  html,
  notBeChecked,
  notHaveAttribute,
  notHaveClasses,
  alpineTest as test,
} from '../_alpine-test-helpers'

describe('alpine/directives/x-bind', () => {
  test('sets attribute bindings on initialize',
    html`
      <div x-data="{ foo: 'bar' }">
        <span x-ref="me" x-bind:foo="foo">[Subject]</span>
      </div>
    `,
    ({ get }) => get('span').should(haveAttribute('foo', 'bar')),
  )

  test('object bound to regular attribute is serialized as JSON',
    html`
      <div x-data="{ config: { year: 2024, month: 3 } }">
        <span :data-config="config"></span>
      </div>
    `,
    ({ get }) => get('span').should(haveAttribute('data-config', '{"year":2024,"month":3}')),
  )

  test('array bound to regular attribute is serialized as JSON',
    html`
      <div x-data="{ items: [1, 2, 3] }">
        <span :data-items="items"></span>
      </div>
    `,
    ({ get }) => get('span').should(haveAttribute('data-items', '[1,2,3]')),
  )

  test('aria-pressed/checked/expanded/selected attribute boolean values are cast to a true/false string',
    html`
      <div x-data="{ open: true }">
        <span x-bind:aria-pressed="open"></span>
        <span x-bind:aria-checked="open"></span>
        <span x-bind:aria-expanded="open"></span>
        <span x-bind:aria-selected="open"></span>

        <span x-bind:aria-pressed="false"></span>
        <span x-bind:aria-checked="false"></span>
        <span x-bind:aria-expanded="false"></span>
        <span x-bind:aria-selected="false"></span>
      </div>
    `,
    ({ get }) => {
      get('span:nth-of-type(1)').should(haveAttribute('aria-pressed', 'true'))
      get('span:nth-of-type(2)').should(haveAttribute('aria-checked', 'true'))
      get('span:nth-of-type(3)').should(haveAttribute('aria-expanded', 'true'))
      get('span:nth-of-type(4)').should(haveAttribute('aria-selected', 'true'))
      get('span:nth-of-type(5)').should(haveAttribute('aria-pressed', 'false'))
      get('span:nth-of-type(6)').should(haveAttribute('aria-checked', 'false'))
      get('span:nth-of-type(7)').should(haveAttribute('aria-expanded', 'false'))
      get('span:nth-of-type(8)').should(haveAttribute('aria-selected', 'false'))
    },
  )

  test('non-boolean attributes set to null/undefined/false are removed from the element',
    html`
      <div x-data="{}">
        <a href="#hello" x-bind:href="null">null</a>
        <a href="#hello" x-bind:href="false">false</a>
        <a href="#hello" x-bind:href="undefined">undefined</a>
        <span visible="true" x-bind:visible="null">null</span>
        <span visible="true" x-bind:visible="false">false</span>
        <span visible="true" x-bind:visible="undefined">undefined</span>
        <span hidden="true" x-bind:hidden="null">null</span>
        <span hidden="true" x-bind:hidden="false">false</span>
        <span hidden="true" x-bind:hidden="undefined">undefined</span>
      </div>
    `,
    ({ get }) => {
      get('a:nth-of-type(1)').should(notHaveAttribute('href'))
      get('a:nth-of-type(2)').should(notHaveAttribute('href'))
      get('a:nth-of-type(3)').should(notHaveAttribute('href'))
      get('span:nth-of-type(1)').should(notHaveAttribute('visible'))
      get('span:nth-of-type(2)').should(notHaveAttribute('visible'))
      get('span:nth-of-type(3)').should(notHaveAttribute('visible'))
      get('span:nth-of-type(4)').should(notHaveAttribute('hidden'))
      get('span:nth-of-type(5)').should(notHaveAttribute('hidden'))
      get('span:nth-of-type(6)').should(notHaveAttribute('hidden'))
    },
  )

  test('non-boolean empty string attributes are not removed',
    html`
      <div x-data>
        <a href="#hello" x-bind:href="''"></a>
      </div>
    `,
    ({ get }) => get('a').should(haveAttribute('href', '')),
  )

  test('boolean attribute values are present when true and removed when false',
    html`
      <div x-data="{ isSet: true }">
        <span @click="isSet = false" id="setToFalse">Set To False</span>
        <input x-bind:disabled="isSet">
        <input x-bind:required="isSet">
        <details x-bind:open="isSet"></details>
        <select x-bind:multiple="isSet"></select>
        <button x-bind:formnovalidate="isSet"></button>
      </div>
    `,
    ({ get }) => {
      get('input:nth-of-type(1)').should(haveAttribute('disabled'))
      get('input:nth-of-type(2)').should(haveAttribute('required'))
      get('details').should(haveAttribute('open'))
      get('select').should(haveAttribute('multiple'))
      get('button').should(haveAttribute('formnovalidate'))

      get('#setToFalse').click()

      get('input:nth-of-type(1)').should(notHaveAttribute('disabled'))
      get('input:nth-of-type(2)').should(notHaveAttribute('required'))
      get('details').should(notHaveAttribute('open'))
      get('select').should(notHaveAttribute('multiple'))
      get('button').should(notHaveAttribute('formnovalidate'))
    },
  )

  test('binding supports short syntax',
    html`
      <div x-data="{ foo: 'bar' }">
        <span :class="foo"></span>
      </div>
    `,
    ({ get }) => get('span').should(haveClasses(['bar'])),
  )

  test('checkbox is unchecked by default with x-bind:value',
    html`
      <div x-data="{foo: {bar: 'baz'}}">
        <input type="checkbox" x-bind:value="''">
        <input type="checkbox" x-bind:value="'test'">
        <input type="checkbox" x-bind:value="foo.bar">
      </div>
    `,
    ({ get }) => {
      get('input:nth-of-type(1)').should(notBeChecked())
      get('input:nth-of-type(2)').should(notBeChecked())
      get('input:nth-of-type(3)').should(notBeChecked())
    },
  )
})

describe('alpine/directives/x-bind:class', () => {
  test('class attribute bindings are merged by string syntax',
    html`
      <div x-data="{ isOn: false }">
        <span class="foo" x-bind:class="isOn ? 'bar': ''"></span>
        <button @click="isOn = ! isOn">button</button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveClasses(['foo']))
      get('span').should(notHaveClasses(['bar']))
      get('button').click()
      get('span').should(haveClasses(['foo', 'bar']))
    },
  )

  test('class attribute bindings are added by array syntax',
    html`
      <div x-data="{ initialClass: 'foo' }">
        <span x-bind:class="[initialClass, 'bar']"></span>
      </div>
    `,
    ({ get }) => get('span').should(haveClasses(['foo', 'bar'])),
  )

  test('class attribute bindings are added by object syntax',
    html`
      <div x-data="{ mode: 0 }">
        <span class="foo baz"
              x-bind:class="{
                'foo bar border-blue-900' : mode === 0,
                'foo bar border-red-900' : mode === 1,
                'bar border-red-900' : mode === 2,
              }"
        ></span>
        <button @click="mode = (mode + 1) % 3">button</button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveClasses(['foo', 'baz', 'bar', 'border-blue-900']))
      get('span').should(notHaveClasses(['border-red-900']))
      get('button').click()
      get('span').should(haveClasses(['foo', 'baz', 'bar', 'border-red-900']))
      get('span').should(notHaveClasses(['border-blue-900']))
      get('button').click()
      get('span').should(haveClasses(['baz', 'bar', 'border-red-900']))
      get('span').should(notHaveClasses(['foo', 'border-blue-900']))
    },
  )

  test('classes are removed before being added',
    html`
      <div x-data="{ isOpen: true }">
        <span class="text-red" :class="isOpen ? 'block' : 'hidden'">Span</span>
        <button @click="isOpen = !isOpen">click me</button>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveClasses(['block', 'text-red']))
      get('button').click()
      get('span').should(haveClasses(['hidden', 'text-red']))
      get('span').should(notHaveClasses(['block']))
    },
  )

  test('extra whitespace in class binding string syntax is ignored',
    html`
      <div x-data>
        <span x-bind:class="'  foo  bar \n baz '"></span>
      </div>
    `,
    ({ get }) => get('span').should(haveClasses(['foo', 'bar', 'baz'])),
  )

  test('undefined class binding resolves to empty string',
    html`
      <div x-data="{ errorClass: (hasError) => { if (hasError) { return 'red' } } }">
        <span id="error" x-bind:class="errorClass(true)">should be red</span>
        <span id="empty" x-bind:class="errorClass(false)">should be empty</span>
      </div>
    `,
    ({ get }) => {
      get('#error').should(haveClasses(['red']))
      get('#empty').should(notHaveClasses(['red']))
    },
  )
})

describe('alpine/directives/x-bind:style', () => {
  test('style attribute object binding',
    html`
      <div x-data>
        <span x-bind:style="{ color: 'red' }">I should be red</span>
      </div>
    `,
    ({ get }) => {
      get('span').should((els) => {
        const style = els[0].getAttribute('style') ?? ''
        if (!style.includes('color') || !style.includes('red')) {
          throw new Error(`Expected style to include color: red, got "${style}"`)
        }
      })
    },
  )

  test('style attribute object binding using camelCase syntax',
    html`
      <div x-data>
        <span x-bind:style="{ backgroundColor: 'red' }">I should be red</span>
      </div>
    `,
    ({ get }) => {
      get('span').should((els) => {
        const style = els[0].getAttribute('style') ?? ''
        if (!style.includes('background-color') || !style.includes('red')) {
          throw new Error(`Expected style to include background-color: red, got "${style}"`)
        }
      })
    },
  )

  test('style attribute object binding using kebab-case syntax',
    html`
      <div x-data>
        <span x-bind:style="{ 'background-color': 'red' }">I should be red</span>
      </div>
    `,
    ({ get }) => {
      get('span').should((els) => {
        const style = els[0].getAttribute('style') ?? ''
        if (!style.includes('background-color') || !style.includes('red')) {
          throw new Error(`Expected style to include background-color: red, got "${style}"`)
        }
      })
    },
  )

  test('style attribute object bindings are merged with existing styles',
    html`
      <div x-data>
        <span style="display: block" x-bind:style="{ color: 'red' }">I should be red</span>
      </div>
    `,
    ({ get }) => {
      get('span').should((els) => {
        const style = els[0].getAttribute('style') ?? ''
        if (!style.includes('display') || !style.includes('block') || !style.includes('color') || !style.includes('red')) {
          throw new Error(`Expected merged style, got "${style}"`)
        }
      })
    },
  )

  test('CSS custom properties are set',
    html`
      <div x-data="{custom_color: '#f00'}">
        <span style="color: var(--custom-prop)" x-bind:style="{ '--custom-prop': custom_color }">I should be red</span>
      </div>
    `,
    ({ get }) => {
      get('span').should((els) => {
        const style = els[0].getAttribute('style') ?? ''
        if (!style.includes('--custom-prop') || !style.includes('#f00')) {
          throw new Error(`Expected CSS custom prop, got "${style}"`)
        }
      })
    },
  )
})
