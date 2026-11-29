# Upstream Vue 3 Compatibility Test Suite (`vuejs/core`)

This directory contains applicable upstream test suites imported from [`vuejs/core`](https://github.com/vuejs/core) (`main` @ `009507782ab7bd1ee3b280b91406e54b904f12d5`) and executed directly against `stx`.

## Suites Included

- `reactivity/`
  - `reactive.test.ts` (`packages/reactivity/__tests__/reactive.spec.ts`)
  - `reactiveArray.test.ts` (`packages/reactivity/__tests__/reactiveArray.spec.ts`)
  - `ref.test.ts` (`packages/reactivity/__tests__/ref.spec.ts`)
  - `computed.test.ts` (`packages/reactivity/__tests__/computed.spec.ts`)
  - `effect.test.ts` (`packages/reactivity/__tests__/effect.spec.ts` — applicable public reactive tracking tests)
  - `effectScope.test.ts` (`packages/reactivity/__tests__/effectScope.spec.ts`)
  - `watch.test.ts` (`packages/runtime-core/__tests__/apiWatch.spec.ts` — applicable watch/watchEffect/once/depth/pause-resume tests)
  - `readonly.test.ts` (`packages/reactivity/__tests__/readonly.spec.ts`)
  - `shallowReactive.test.ts` (`packages/reactivity/__tests__/shallowReactive.spec.ts`)
  - `shallowReadonly.test.ts` (`packages/reactivity/__tests__/shallowReadonly.spec.ts`)
  - `collections/Map.test.ts` (`packages/reactivity/__tests__/collections/Map.spec.ts`)
  - `collections/Set.test.ts` (`packages/reactivity/__tests__/collections/Set.spec.ts`)
  - `collections/WeakMap.test.ts` (`packages/reactivity/__tests__/collections/WeakMap.spec.ts`)
  - `collections/WeakSet.test.ts` (`packages/reactivity/__tests__/collections/WeakSet.spec.ts`)
  - `collections/shallowReadonly.test.ts` (`packages/reactivity/__tests__/collections/shallowReadonly.spec.ts`)
- `shared/`
  - `normalizeProp.test.ts` (`packages/shared/__tests__/normalizeProp.spec.ts`)
  - `escapeHtml.test.ts` (`packages/shared/__tests__/escapeHtml.spec.ts`)
- `server-renderer/`
  - `ssrRenderAttrs.test.ts` (`packages/server-renderer/__tests__/ssrRenderAttrs.spec.ts`)
  - `ssrInterpolate.test.ts` (`packages/server-renderer/__tests__/ssrInterpolate.spec.ts`)
- `runtime-core/`
  - `h.test.ts` (`packages/runtime-core/__tests__/h.spec.ts` & `vnode.spec.ts` `mergeProps`)
  - `apiInject.test.ts` (`packages/runtime-core/__tests__/apiInject.spec.ts`)
  - `apiCreateApp.test.ts` (`packages/runtime-core/__tests__/apiCreateApp.spec.ts`)
- `template-directives.test.ts` (applicable `v-if`, `v-else-if`, `v-else`, `v-for`, `v-html`, `v-text`, `v-show`, `v-bind`, `v-on`, `<template>` assertions)

## Harness & Documented Skips

- `_vue-test-helpers.ts` provides minimal Vitest compatibility on `bun:test` (`vi.fn`, `toHaveBeenWarned`, `toHaveBeenWarnedLast`, `toHaveBeenWarnedTimes`).
- Only **1** test is skipped across the entire suite (`effect > should observe class method invocations`): `stx` intentionally leaves custom class instances unwrapped so JS `#private` fields never throw `TypeError` on Proxy receivers (verified by `test/signals/reactive-proxy.test.ts`).
- Six `toStrictEqual` calls comparing a reactive `Proxy` to a plain object use `toEqual` because `bun:test`'s `toStrictEqual` treats `Proxy` and plain object prototypes as unequal even when values match.

## Running

```bash
bun test packages/stx/test/vue-upstream/
```
