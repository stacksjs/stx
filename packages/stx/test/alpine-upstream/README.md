# Upstream Alpine.js Compatibility Test Suite

This directory runs applicable integration tests from upstream [`alpinejs/alpine`](https://github.com/alpinejs/alpine) (`main` @ `8d3d9a2f98385d4c879f4b5be080a0221279ed4d`) against `stx`'s reactive directive and signals runtime (`packages/stx/src/reactive.ts` and `packages/stx/src/client/signals-*-runtime.ts`).

## Harness

[`_alpine-test-helpers.ts`](./_alpine-test-helpers.ts) provides a minimal Cypress-compatible queued command harness (`html`, `alpineTest`, `get`, `.click()`, `.type()`, `.clear()`, `.check()`, `.uncheck()`, `.select()`, `.trigger()`, `.then()`, and assertions `haveText`, `notHaveText`, `contain`, `haveAttribute`, `notHaveAttribute`, `haveClasses`, `notHaveClasses`, `haveValue`, `beVisible`, `beHidden`, `beChecked`, `notBeChecked`, `exist`, `notExist`, `haveLength`, `haveData`) running in `bun:test` + `very-happy-dom`.

## Suites Included (11 files, 91 tests)

| File | Upstream Source (`tests/cypress/integration/`) | Coverage |
| --- | --- | --- |
| `directives/x-data.test.ts` | `directives/x-data.spec.js` | Optional/bare `x-data`, nested scopes, reusable functions, `$el` in `x-data`, reactive methods & `this` binding, parent-scope getters |
| `directives/x-text.test.ts` | `directives/x-text.spec.js` | Reactive text binding, siblings, boolean `false` coercion |
| `directives/x-html.test.ts` | `directives/x-html.spec.js` | Reactive HTML binding & updates |
| `directives/x-show.test.ts` | `directives/x-show.spec.js` | Visibility toggling, initial `display: none`, preserving sibling inline styles, precedence over `:style` |
| `directives/x-bind.test.ts` | `directives/x-bind.spec.js`, `x-bind-class.spec.js`, `x-bind-style.spec.js` | Attribute binding, boolean attributes, `:attr` shorthand, checkbox `:value`, class string/array/object syntax & whitespace, style object/string syntax |
| `directives/x-if.test.ts` | `directives/x-if.spec.js` | `<template x-if>` conditional mount/unmount, nested conditionals, event listeners inside `x-if` |
| `directives/x-for.test.ts` | `directives/x-for.spec.js` | `<template x-for>` list rendering, `(item, index)`, numeric ranges, reactive updates, nested loops, object/index iteration |
| `directives/x-model.test.ts` | `directives/x-model.spec.js` | Text, textarea, checkbox (boolean & array), radio, select (single & multiple), `.lazy`, `.number`, `.trim` |
| `directives/x-on.test.ts` | `directives/x-on.spec.js` | `x-on:*` and `@*`, `.prevent`, `.stop`, `.self`, `.once`, `.capture`, key modifiers, method shorthand with `$event`, multi-statement handlers |
| `directives/x-init-cloak-ignore.test.ts` | `directives/x-init.spec.js`, `x-cloak.spec.js`, `x-ignore.spec.js` | `x-init` execution order, `$nextTick`, empty `x-init`, `x-cloak` removal, `x-ignore` & `x-ignore.self` |
| `magics/magics.test.ts` | `magics/$el.spec.js`, `$refs.spec.js`, `$nextTick.spec.js`, `$dispatch.spec.js`, `$watch.spec.js` | `$el` per element, `$refs` in listeners/methods/`x-init`, `$nextTick`, `$dispatch` (bubbling/cancelable), `$watch` (new/old values, dep isolation) |

## Out-of-Scope Upstream Specs

Upstream specs that rely on Alpine-specific global APIs or browser-only features not part of `stx`'s reactive directive layer are intentionally excluded:

- Global Alpine registration/customization APIs (`Alpine.data`, `Alpine.store`, `Alpine.directive`, `Alpine.magic`, `Alpine.plugin`, `Alpine.prefix`, `Alpine.bind`, `Alpine.clone`, `Alpine.mutateDom`, `entangle`).
- Alpine official plugins (`plugins/*`: anchor, collapse, focus, history, intersect, mask, morph, navigate, persist, resize, sort, ui/*).
- Browser-layout / CSS-animation-dependent specs (`x-transition` frame timing, `x-teleport`, `x-modelable`, `$id`, `$root`, `$data`).
