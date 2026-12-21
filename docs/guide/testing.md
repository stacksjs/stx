# Testing

stx provides comprehensive testing utilities to ensure your application's reliability. This guide covers unit testing, component testing, and integration testing approaches.

## Setup

### Test Configuration

Create a `bun.test.ts` file in your project root:

```ts
import { expect, test, describe } from 'bun:test'
import { mount } from '@stacksjs/stx/test-utils'

// Configure test environment
export default {
  testMatch: ['**/*.test.ts'],
  testTimeout: 5000,
  setupFiles: ['./test/setup.ts']
}
```

### Test Utils

stx provides test utilities for component testing:

```ts
import { mount, shallowMount } from '@stacksjs/stx/test-utils'
```

## Testing native screens

A native screen (`@stacksjs/stx/native`) is tested on a fake phone:
`mountNativeScreen(code, screen, options)` from `@stacksjs/stx/native/testing`
runs the compiled bundle in a vm against a fake `craft` and host, and returns
the tree it draws plus `press`, `type`, `settle`, `requests` and the rest. See
[Native Screens: Testing screens](./native.md#testing-screens).

## Testing reactive directives (DOM runtime shim)

The client signals runtime — the engine behind `:if` / `:else` / `:for` /
`:show` and the `x-*` directives — is written against real-browser DOM
semantics that `happy-dom` doesn't fully provide: `Node.ELEMENT_NODE` is
`undefined`, and `el.attributes` is a `Map` rather than a `NamedNodeMap`.
Without bridging those, the runtime's `processElement` bails on every element
and your reactive directives never run in a test.

`stx/testing` ships a shim that closes both gaps so you can drive a
component's reactive directives end-to-end and assert on the resulting DOM:

```ts
import { describe, expect, it } from 'bun:test'
import { generateSignalsRuntimeDev, state } from '@stacksjs/stx'
import { flushEffects, setupStxTestDom, shimAttributes } from '@stacksjs/stx/testing'

describe('Comments list', () => {
  // Install Node.nodeType constants + a requestAnimationFrame polyfill once,
  // then execute the signals runtime into the test's window.
  setupStxTestDom()
  // eslint-disable-next-line no-new-func
  new Function(generateSignalsRuntimeDev())()

  it('shows the skeleton while loading, the list when loaded', async () => {
    const loading = state(true)
    const items = state<string[]>([])
    window.stx._scopes = { comments: { loading, items } }

    document.body.innerHTML = `
      <section data-stx-scope="comments">
        <ul :if="loading()">skeleton</ul>
        <div :else-if="items().length === 0">empty</div>
        <ul :else>list</ul>
      </section>`

    shimAttributes(document.body)             // after every innerHTML assignment
    document.dispatchEvent(new Event('DOMContentLoaded'))
    await flushEffects()                       // drain the runtime's deferred work

    expect(document.body.textContent).toContain('skeleton')
  })
})
```

Helpers:

| Export | Purpose |
|---|---|
| `setupStxTestDom()` | Install the `Node.*_NODE` constants + a `requestAnimationFrame` polyfill. Call once before running the runtime. Idempotent. |
| `shimAttributes(root)` | Give `root` and its descendants a `NamedNodeMap`-shaped `attributes` accessor (while preserving `get`/`set`). Call after each `innerHTML` write. |
| `flushEffects(ms?)` | Await the runtime's deferred (`setTimeout(0)`) child processing before asserting. |

> Cross-`.set()` reactivity (flip a signal, assert the DOM updated) works when
> a single runtime instance is active. If you run many test files that each
> execute the runtime IIFE in one process, effect tracking can drift across
> instances — keep each runtime-driven file focused, or assert the
> initial-render state, which is always deterministic.

## Running a component's client scripts

`mount(template, { runScripts: true })` runs the rendered client side as a
browser would, so a test drives a component's state, handlers and lifecycle
with no hand-written runtime setup: the signals runtime, the page's module
registry and each `<script client>` setup run in document order, then
`DOMContentLoaded` and `load` fire. A script src of the form
`/_stx/<kind>.<hash>.js` (the runtime, the router or a module registry, as
`buildMode: 'serve'` links them) runs the file this process serves under that
name, and a module the script imports with `import()` loads on the first call.
`unmount()` releases the component the way a navigation does, so its
`onDestroy` hooks run.

```ts
import { afterEach, expect, it } from 'bun:test'
import { cleanup, mount } from '@stacksjs/stx/testing'

afterEach(cleanup)

it('counts clicks', async () => {
  const wrapper = await mount(`<script client>
const count = state(0)
function add() { count.set(count() + 1) }
</script>
<div><button @click="add()">add</button><p class="count" :text="count()"></p></div>`, { runScripts: true })

  document.querySelector('button')!.click()
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(document.querySelector('.count')!.textContent).toBe('1')
  expect(wrapper.scriptErrors()).toEqual([])
})
```

It needs a DOM (happy-dom or very-happy-dom) in the test process. A script
that throws is reported in `wrapper.scriptErrors()` without stopping the rest,
and so is a throw the runtime catches and logs: an `onMount`, an effect or a
component's `onDestroy` (`runtime: [stx] scope destroy error: ...`).

To mount a view or component as it is written, read the file and pass its
path as `filePath`: its imports, in `<script server>` and `<script client>`,
and its `@include`s then resolve from that file, as when it is served.

```ts
const file = 'resources/views/orders.stx'
const wrapper = await mount(await Bun.file(file).text(), { filePath: file, runScripts: true })
```

`runClientScripts()` is the same machinery on its own, for a test that loads a
whole document itself; its `dispose()` undoes the DOM patches and drops the
module registry the page's scripts filled, which `cleanup()` does for every
`mount`. Each mount is then a page load of its own: a module's state does not
carry over from the last one.

## Unit Testing

### Testing Functions and Utilities

```ts
// utils/format.ts
export function formatPrice(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD'
  }).format(amount)
}

// utils/format.test.ts
import { expect, test } from 'bun:test'
import { formatPrice } from './format'

test('formatPrice formats numbers as USD currency', () => {
  expect(formatPrice(10)).toBe('$10.00')
  expect(formatPrice(10.5)).toBe('$10.50')
  expect(formatPrice(1000)).toBe('$1,000.00')
})
```

### Testing TypeScript Code

```ts
// types/user.ts
interface User {
  id: number
  name: string
  role: 'admin' | 'user'
}

function isAdmin(user: User): boolean {
  return user.role === 'admin'
}

// types/user.test.ts
import { expect, test } from 'bun:test'

test('isAdmin correctly identifies admin users', () => {
  const admin = { id: 1, name: 'Admin', role: 'admin' }
  const user = { id: 2, name: 'User', role: 'user' }

  expect(isAdmin(admin)).toBe(true)
  expect(isAdmin(user)).toBe(false)
})
```

## Component Testing

### Testing Basic Components

```stx
// components/Button.stx
@component('Button')
  @ts
  interface Props {
    type?: 'primary' | 'secondary'
    disabled?: boolean
  }
  @endts

  <button
    class="btn btn-{{ type }}"
    x-disabled="disabled"
  >
    <slot></slot>
  </button>
@endcomponent

// components/Button.test.ts
import { expect, test } from 'bun:test'
import { mount } from '@stacksjs/stx/test-utils'
import Button from './Button.stx'

test('Button renders correctly', () => {
  const wrapper = mount(Button, {
    props: {
      type: 'primary'
    },
    slots: {
      default: 'Click me'
    }
  })

  expect(wrapper.text()).toBe('Click me')
  expect(wrapper.classes()).toContain('btn-primary')
})

test('Button handles disabled state', () => {
  const wrapper = mount(Button, {
    props: {
      disabled: true
    }
  })

  expect(wrapper.attributes('disabled')).toBeDefined()
})
```

### Testing Component Events

```stx
// components/Counter.stx
@component('Counter')
  @ts
  let count = 0

  function increment() {
    count++
    emit('change', count)
  }
  @endts

  <div>
    <span>{{ count }}</span>
    <button @click="increment">Increment</button>
  </div>
@endcomponent

// components/Counter.test.ts
import { expect, test } from 'bun:test'
import { mount } from '@stacksjs/stx/test-utils'
import Counter from './Counter.stx'

test('Counter emits change event on increment', async () => {
  const wrapper = mount(Counter)
  const button = wrapper.find('button')

  await button.trigger('click')

  expect(wrapper.emitted().change).toBeTruthy()
  expect(wrapper.emitted().change[0]).toEqual([1])
})
```

## Integration Testing

### Testing Page Components

```ts
import { expect, test } from 'bun:test'
import { mount } from '@stacksjs/stx/test-utils'
import UserDashboard from '../pages/UserDashboard.stx'

test('UserDashboard integrates components correctly', async () => {
  const wrapper = mount(UserDashboard)

  // Test navigation component
  expect(wrapper.find('nav').exists()).toBe(true)

  // Test user profile component
  const profile = wrapper.findComponent({ name: 'UserProfile' })
  expect(profile.exists()).toBe(true)

  // Test interaction between components
  await wrapper.find('[data-test="edit-profile"]').trigger('click')
  expect(wrapper.findComponent({ name: 'ProfileEditor' }).exists()).toBe(true)
})
```

### Testing Routing

```ts
import { expect, test } from 'bun:test'
import { mount } from '@stacksjs/stx/test-utils'
import { createRouter } from '@stacksjs/stx/router'
import App from '../App.stx'

test('routing works correctly', async () => {
  const router = createRouter({
    routes: [
      { path: '/', component: Home },
      { path: '/about', component: About }
    ]
  })

  const wrapper = mount(App, {
    global: {
      plugins: [router]
    }
  })

  // Test navigation
  await router.push('/about')
  expect(wrapper.findComponent(About).exists()).toBe(true)
})
```

## Best Practices

1. **Test Organization**
   - Keep tests close to components
   - Use descriptive test names
   - Group related tests
   - Mock external dependencies

2. **Testing Strategy**
   - Unit test utilities and functions
   - Component test in isolation
   - Integration test key workflows
   - End-to-end test critical paths

3. **Performance**
   - Mock heavy operations
   - Use shallow mounting when possible
   - Clean up after tests
   - Run tests in parallel

4. **Continuous Integration**
   - Run tests on every commit
   - Maintain test coverage
   - Monitor test performance
   - Automate test runs

## Next Steps

- Explore [Deployment](/features/deployment)
- Learn about [State Management](/features/state)
- Check out [Performance Optimization](/features/performance)
- Review [Security Guidelines](/features/security)
