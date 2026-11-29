// Upstream: alpinejs/alpine@8d3d9a2f9 tests/cypress/integration/directives/x-if.spec.js
import { describe } from 'bun:test'
import { exist, haveText, html, notExist, alpineTest as test } from '../_alpine-test-helpers'

describe('alpine/directives/x-if', () => {
  test('x-if',
    html`
      <div x-data="{ show: false }">
        <button @click="show = ! show">Toggle</button>
        <template x-if="show">
          <h1>Toggle Me</h1>
        </template>
      </div>
    `,
    ({ get }) => {
      get('h1').should(notExist())
      get('button').click()
      get('h1').should(exist())
      get('button').click()
      get('h1').should(notExist())
    },
  )

  test('x-if inside x-for allows nested directives',
    html`
      <div x-data="{items: [{id: 1, label: '1'}]}">
        <template x-for="item in items" :key="item.id">
          <div>
            <template x-if="item.label">
              <span x-text="item.label"></span>
            </template>
          </div>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('1'))
    },
  )

  test('x-if removed dom does not evaluate reactive expressions in dom tree',
    html`
      <div x-data="{user: {name: 'lebowski'}}">
        <button @click="user = null">Log out</button>
        <template x-if="user">
          <span x-text="user.name"></span>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span').should(haveText('lebowski'))
      get('button').click()
      get('span').should(notExist())
    },
  )

  test('x-if removes a nested x-for before the loop evaluates invalidated state',
    html`
      <div x-data="{ user: { items: ['one', 'two'] } }">
        <button @click="user = null">Log out</button>
        <template x-if="user">
          <div>
            <template x-for="item in user.items" :key="item">
              <span x-text="item"></span>
            </template>
          </div>
        </template>
      </div>
    `,
    ({ get }) => {
      get('span').should('have.length', 2)
      get('button').click()
      get('span').should(notExist())
    },
  )

  test('x-if removed dom does not attempt skipping already-processed reactive effects in dom tree',
    html`
      <div x-data="{
        isEditing: true,
        foo: 'random text',
        stopEditing() {
          this.foo = '';
          this.isEditing = false;
        },
      }">
        <button @click="stopEditing">Stop editing</button>
        <template x-if="isEditing">
          <div id="div-editing">
            <h2>Editing</h2>
            <input id="foo" name="foo" type="text" x-model="foo" />
          </div>
        </template>

        <template x-if="!isEditing">
          <div id="div-not-editing"><h2>Not editing</h2></div>
        </template>

        <template x-if="!isEditing">
          <div id="div-also-not-editing"><h2>Also not editing</h2></div>
        </template>
      </div>
    `,
    ({ get }) => {
      get('button').click()
      get('div#div-editing').should(notExist())
      get('div#div-not-editing').should(exist())
      get('div#div-also-not-editing').should(exist())
    },
  )
})
