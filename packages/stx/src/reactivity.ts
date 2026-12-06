/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */

/**
 * ## Which of the two sets to reach for (stacksjs/stx#1885 asks 3 and 4)
 *
 * stx exports two families of reactive primitives from one entry, and they
 * are now backed by one dependency tracker (`reactive-tracking.ts`), so every
 * combination works — `ref()` with `effect()`, `state()` with `watchEffect()`,
 * and the rest. Four of the six used to be silently inert.
 *
 * **`state` / `derived` / `effect` is the canonical set.** It is what the
 * client runtime exposes on `window.stx`, what a `<script client>` block gets
 * as bare identifiers, and what the framework's own composables and stores are
 * written against — so it is the only set that reads the same in a module, in
 * a component, and in a template.
 *
 * The Vue-shaped names here — `ref`, `reactive`, `computed`, `watch`,
 * `watchEffect` — stay exported and stay supported. They are kept rather than
 * removed because the correctness argument for removing them is gone: they no
 * longer trap anyone in a dead pairing, so taking them away would break code
 * for familiarity's sake alone. Prefer them only when porting Vue code that
 * already reads that way.
 *
 * The one thing to know: `ref()` returns a `.value` object and `state()`
 * returns a callable signal. They are not interchangeable at the call site
 * even though both are reactive.
 */
/**
 * Vue-Style Reactivity Module
 *
 * Provides Vue 3 Composition API-style reactivity for STX templates.
 * This module is designed to feel familiar to Vue developers while
 * leveraging STX's template processing capabilities.
 *
 * ## Core Primitives
 *
 * - `ref()` - Create a reactive reference
 * - `reactive()` - Create a reactive object
 * - `computed()` - Create a computed value
 * - `watch()` - Watch reactive sources
 * - `watchEffect()` - Auto-track dependencies
 *
 * ## Lifecycle Hooks
 *
 * - `onBeforeMount()` - Before DOM insertion
 * - `onMounted()` - Component in DOM
 * - `onBeforeUpdate()` - Before re-render
 * - `onUpdated()` - After re-render
 * - `onBeforeUnmount()` - Before cleanup
 * - `onUnmounted()` - After cleanup
 *
 * ## Usage
 *
 * ```html
 * <script client>
 *   import { ref, onMounted, watch } from 'stx'
 *
 *   const count = ref(0)
 *   const users = ref([])
 *
 *   onMounted(async () => {
 *     users.value = await fetch('/api/users').then(r => r.json())
 *   })
 *
 *   watch(count, (newVal, oldVal) => {
 *     console.log(`Count changed: ${oldVal} -> ${newVal}`)
 *   })
 * </script>
 *
 * <button @click="count++">Count: {{ count }}</button>
 * ```
 *
 * @module reactivity
 */

// =============================================================================
// Types
// =============================================================================

/** Reactive reference wrapper */
export interface Ref<T = any> {
  value: T
  /** Subscribe to value changes */
  subscribe: (callback: (value: T, oldValue: T) => void) => () => void
}

/** Readonly computed reference */
export interface ComputedRef<T = any> extends Ref<T> {
  readonly value: T
}

/** Writable computed options */
export interface WritableComputedOptions<T, S = T> {
  get: (previous?: T) => T
  set: (value: S) => void
}

/** Writable computed reference */
export interface WritableComputedRef<T, S = T> extends Ref<T> {
  get value(): T
  set value(val: S)
}

/** MaybeRef / MaybeRefOrGetter utility types (Vue 3.3+) */
export type MaybeRef<T = any> = T | Ref<T>
export type MaybeRefOrGetter<T = any> = MaybeRef<T> | (() => T)

/** Vue-compatible component type alias */
// eslint-disable-next-line ts/no-empty-object-type
export type DefineComponent<Props = {}, RawBindings = {}, D = any> = {
  new (...args: any[]): { $props: Props & Record<string, any> }
  props?: Props
  setup?: (props: Props) => RawBindings | void
  render?: () => any
  [key: string]: any
}

/** Generic component type */
export type Component<Props = any> = DefineComponent<Props>

/** Cleanup registrar passed to watch / watchEffect callbacks */
export type OnCleanup = (cleanupFn: () => void) => void

/** Subscriber callback */
// eslint-disable-next-line pickier/no-unused-vars
export type WatchCallback<T> = (newValue: T, oldValue: T | undefined, onCleanup: OnCleanup) => void

/** Watch options */
export interface WatchOptions {
  /** Run callback immediately with current value */
  immediate?: boolean
  /** Deep watch nested objects */
  deep?: boolean | number
  /** Flush timing: 'pre' | 'post' | 'sync' */
  flush?: 'pre' | 'post' | 'sync'
  /** Stop after the first call */
  once?: boolean
}

/** WatchEffect options */
export interface WatchEffectOptions {
  /** Flush timing: 'pre' | 'post' | 'sync' */
  flush?: 'pre' | 'post' | 'sync'
}

/** Callable watch handle with Vue 3.5 stop / pause / resume controls */
export interface WatchHandle {
  (): void
  stop: () => void
  pause: () => void
  resume: () => void
}

/** Lifecycle hook callback */
export type LifecycleHook = () => void | Promise<void>

/** Component instance for tracking lifecycle */
export interface ComponentInstance {
  isMounted: boolean
  isUnmounted: boolean
  hooks: {
    beforeMount: LifecycleHook[]
    mounted: LifecycleHook[]
    beforeUpdate: LifecycleHook[]
    updated: LifecycleHook[]
    beforeUnmount: LifecycleHook[]
    unmounted: LifecycleHook[]
  }
  effects: (() => void)[]
  scope: ReactiveScope
}

/** Reactive scope for tracking dependencies */
export interface ReactiveScope {
  refs: Map<symbol, Ref<unknown>>
  effects: Set<() => void>
  cleanups: (() => void)[]
}

// =============================================================================
// Current Instance Tracking
// =============================================================================

import { canWrapReactive, createReactiveProxy, isLockedReactiveProperty } from './reactive-target'
import {
  bumpSourceVersion,
  clearDependencies,
  collectSubscribers,
  enableTracking,
  getActiveSubscriber,
  hasDependencyChanged,
  isTrackingActive,
  ITERATE_KEY,
  markAsDeferredScheduler,
  markAsForwarder,
  notifySubscribers,
  pauseTracking,
  recordScopeEffect,
  registerComputedSource,
  registerDebugHooks,
  resetTracking,
  restoreActiveSubscriber,
  runBatched,
  setActiveSubscriber,
  setScopeEffectRecorder,
  trackDependency,
  TrackOpTypes,
  TriggerOpTypes,
  type DebuggerEvent,
  type DebuggerOptions,
  type ScopeEffectHandle,
} from './reactive-tracking'

export {
  enableTracking,
  ITERATE_KEY,
  pauseTracking,
  resetTracking,
  TrackOpTypes,
  TriggerOpTypes,
  type DebuggerEvent,
  type DebuggerOptions,
}

let currentInstance: ComponentInstance | null = null

/*
 * Dependency tracking lives in `reactive-tracking.ts`, not here.
 *
 * This module used to own `currentEffect` while `signals-api.ts` owned
 * `activeEffect` — two variables of the same shape, in two modules, both
 * exported from the same package entry. That, and nothing else, is what made
 * `ref()` with `effect()` and `reactive()` with `effect()` silently inert: a
 * read recorded itself against whichever variable happened to be set, and an
 * effect from the other module was never in it (stacksjs/stx#1885).
 */

/**
 * Structural equality for deep-watch comparison.
 *
 * Walks objects/arrays/Map/Set and uses `Object.is` for primitives. Handles
 * NaN, +0/-0, Date, RegExp, and circular references via a seen-pairs WeakSet.
 * Returns `false` for type mismatches (e.g. Date vs string of same content).
 *
 * Replaces the previous `JSON.stringify(a) !== JSON.stringify(b)` approach
 * which silently mis-compared: undefined-valued props were stripped, NaN
 * collapsed to null, Date/RegExp/Map/Set turned into "{}", and any cyclic
 * structure crashed. See stacksjs/stx#1713.
 */
function structuralEqual(a: unknown, b: unknown, seen: WeakMap<object, WeakSet<object>> = new WeakMap()): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  // Dates compare by epoch (handling NaN Invalid Date via Object.is)
  if (a instanceof Date || b instanceof Date)
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  // RegExp compare by source + flags
  if (a instanceof RegExp || b instanceof RegExp)
    return a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags

  // Cycle guard scoped to the (a, b) pair so shared references like [x, x] vs [y, z]
  // are never falsely short-circuited when x equals y but differs from z.
  let paired = seen.get(a as object)
  if (paired?.has(b as object)) return true
  if (!paired) {
    paired = new WeakSet()
    seen.set(a as object, paired)
  }
  paired.add(b as object)

  // Arrays: same length + every element structurally equal
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!structuralEqual(a[i], b[i], seen)) return false
    return true
  }
  if (Array.isArray(b)) return false
  // Map: same size + same keys + structurally-equal values
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false
    for (const [k, v] of a) if (!b.has(k) || !structuralEqual(v, b.get(k), seen)) return false
    return true
  }
  if (b instanceof Map) return false
  // Set: same size + every element present
  if (a instanceof Set) {
    if (!(b instanceof Set) || a.size !== b.size) return false
    for (const v of a) if (!b.has(v)) return false
    return true
  }
  if (b instanceof Set) return false
  // Plain objects: same enumerable own keys (string + symbol) + structurally-equal values
  const aKeys: PropertyKey[] = [
    ...Object.keys(a as object),
    ...Object.getOwnPropertySymbols(a as object).filter(s => Object.prototype.propertyIsEnumerable.call(a, s)),
  ]
  const bKeys: PropertyKey[] = [
    ...Object.keys(b as object),
    ...Object.getOwnPropertySymbols(b as object).filter(s => Object.prototype.propertyIsEnumerable.call(b, s)),
  ]
  if (aKeys.length !== bKeys.length) return false
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false
    if (!structuralEqual((a as Record<PropertyKey, unknown>)[k], (b as Record<PropertyKey, unknown>)[k], seen)) return false
  }
  return true
}

/**
 * Set the current component instance for lifecycle hook registration.
 */
export function setCurrentInstance(instance: ComponentInstance | null): void {
  currentInstance = instance
}

/**
 * Get the current component instance.
 */
export function getCurrentInstance(): ComponentInstance | null {
  return currentInstance
}

/**
 * Create a new component instance.
 */
export function createComponentInstance(): ComponentInstance {
  return {
    isMounted: false,
    isUnmounted: false,
    hooks: {
      beforeMount: [],
      mounted: [],
      beforeUpdate: [],
      updated: [],
      beforeUnmount: [],
      unmounted: [],
    },
    effects: [],
    scope: createScope(),
  }
}

/**
 * Create a new reactive scope.
 */
export function createScope(): ReactiveScope {
  return {
    refs: new Map(),
    effects: new Set(),
    cleanups: [],
  }
}

// =============================================================================
// EffectScope (Vue 3.2+ / 3.5 pause & resume)
// =============================================================================

let activeEffectScope: EffectScope | undefined
const activeScopeStack: EffectScope[] = []

function removeFromScopeStack(scope: EffectScope): void {
  const index = activeScopeStack.lastIndexOf(scope)
  if (index !== -1) {
    activeScopeStack.splice(index, 1)
  }
  activeEffectScope = activeScopeStack[activeScopeStack.length - 1]
}

export class EffectScope {
  private _active = true
  private _paused = false
  effects: ScopeEffectHandle[] = []
  cleanups: (() => void)[] = []
  parent: EffectScope | undefined
  scopes: EffectScope[] | undefined
  private index: number | undefined

  constructor(public detached = false) {
    this.parent = activeEffectScope
    if (!detached && activeEffectScope) {
      this.index = (activeEffectScope.scopes || (activeEffectScope.scopes = [])).push(this) - 1
    }
  }

  get active(): boolean {
    return this._active
  }

  pause(): void {
    if (this._active) {
      this._paused = true
      if (this.scopes) {
        for (const child of [...this.scopes]) {
          child.pause()
        }
      }
      for (const eff of [...this.effects]) {
        eff.pause?.()
      }
    }
  }

  resume(): void {
    if (this._active && this._paused) {
      this._paused = false
      if (this.scopes) {
        for (const child of [...this.scopes]) {
          child.resume()
        }
      }
      for (const eff of [...this.effects]) {
        eff.resume?.()
      }
    }
  }

  run<T>(fn: () => T): T | undefined {
    if (this._active) {
      activeScopeStack.push(this)
      activeEffectScope = this
      try {
        return fn()
      }
      finally {
        removeFromScopeStack(this)
      }
    }
    else {
      console.warn('[Vue warn] cannot run an inactive effect scope.')
      return undefined
    }
  }

  on(): void {
    activeScopeStack.push(this)
    activeEffectScope = this
  }

  off(): void {
    removeFromScopeStack(this)
  }

  stop(fromParent?: boolean): void {
    if (this._active) {
      this._active = false
      const effectsSnapshot = [...this.effects]
      this.effects.length = 0
      for (let i = 0, l = effectsSnapshot.length; i < l; i++) {
        effectsSnapshot[i].stop()
      }

      const cleanupsSnapshot = [...this.cleanups]
      this.cleanups.length = 0
      for (let i = 0, l = cleanupsSnapshot.length; i < l; i++) {
        cleanupsSnapshot[i]()
      }

      if (this.scopes) {
        const scopesSnapshot = [...this.scopes]
        this.scopes.length = 0
        for (let i = 0, l = scopesSnapshot.length; i < l; i++) {
          scopesSnapshot[i].stop(true)
        }
      }

      if (!this.detached && this.parent && !fromParent) {
        const idx = this.parent.scopes ? this.parent.scopes.indexOf(this) : -1
        if (idx !== -1 && this.parent.scopes) {
          const last = this.parent.scopes.pop()
          if (last && last !== this) {
            this.parent.scopes[idx] = last
            last.index = idx
          }
        }
      }
      this.parent = undefined
    }
  }
}

setScopeEffectRecorder((handle) => {
  const scope = activeEffectScope
  if (scope && scope.active) {
    const origStop = handle.stop
    const wrappedHandle: ScopeEffectHandle = {
      stop: () => {
        const idx = scope.effects.indexOf(wrappedHandle)
        if (idx !== -1) {
          scope.effects.splice(idx, 1)
        }
        origStop()
      },
      pause: handle.pause,
      resume: handle.resume,
    }
    scope.effects.push(wrappedHandle)
    handle.stop = wrappedHandle.stop
  }
})

/** Create an EffectScope to collect and dispose reactive effects together. */
export function effectScope(detached?: boolean): EffectScope {
  return new EffectScope(detached)
}

/** Return the currently active EffectScope, if any. */
export function getCurrentScope(): EffectScope | undefined {
  return activeEffectScope
}

/** Register a dispose callback on the currently active EffectScope. */
export function onScopeDispose(fn: () => void, failSilently = false): void {
  if (activeEffectScope) {
    if (activeEffectScope.active) {
      activeEffectScope.cleanups.push(fn)
    }
    else {
      fn()
    }
  }
  else if (!failSilently) {
    console.warn('[Vue warn] onScopeDispose() is called when there is no active effect scope to be associated with.')
  }
}

// =============================================================================
// Reactive Introspection & Readonly Utilities
// =============================================================================

const refTriggers = new WeakMap<object, () => void>()
const readonlyMap = new WeakMap<object, object>()
const shallowReadonlyMap = new WeakMap<object, object>()

/** Check whether a value is a ref (or computed ref). */
export function isRef<T>(r: Ref<T> | unknown): r is Ref<T> {
  return Boolean(r && typeof r === 'object' && (r as Record<string, unknown>).__v_isRef === true)
}

/** Return the inner value if the argument is a ref, otherwise return the argument itself. */
export function unref<T>(ref: MaybeRef<T>): T {
  return isRef(ref) ? ref.value : ref
}

/** Normalize values, refs, or getters to their current value (Vue 3.3+). */
export function toValue<T>(source: MaybeRefOrGetter<T>): T {
  return typeof source === 'function' ? (source as () => T)() : unref(source)
}

/** Check whether an object is a reactive proxy (or a readonly proxy wrapping a reactive proxy). */
export function isReactive(value: unknown): boolean {
  if (isReadonly(value)) {
    return isReactive((value as Record<string, unknown>).__v_raw)
  }
  return Boolean(value && typeof value === 'object' && (value as Record<string, unknown>).__v_isReactive === true)
}

/** Check whether a value is readonly (readonly proxy, shallowReadonly proxy, or readonly computed). */
export function isReadonly(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && (value as Record<string, unknown>).__v_isReadonly === true)
}

/** Check whether a value is shallow (shallowRef, shallowReactive, shallowReadonly). */
export function isShallow(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && (value as Record<string, unknown>).__v_isShallow === true)
}

/** Check whether an object is a proxy created by reactive(), readonly(), shallowReactive(), or shallowReadonly(). */
export function isProxy(value: unknown): boolean {
  return Boolean(value && typeof value === 'object' && !isRef(value) && (isReactive(value) || isReadonly(value)))
}

/** Return the raw, original object of a reactive or readonly proxy. */
export function toRaw<T>(observed: T): T {
  const raw = observed && typeof observed === 'object' ? (observed as Record<string, unknown>).__v_raw : undefined
  return raw ? toRaw(raw as T) : observed
}

/** Mark an object so that it will never be converted to a reactive or readonly proxy. */
export function markRaw<T extends object>(value: T): T {
  if (Object.isExtensible(value)) {
    Object.defineProperty(value, '__v_skip', {
      configurable: true,
      enumerable: false,
      value: true,
    })
  }
  return value
}

function canWrapReadonly(value: unknown): value is object {
  if (!value || typeof value !== 'object') return false
  if ((value as Record<string, unknown>).__v_skip) return false
  if (value instanceof Map || value instanceof Set || value instanceof WeakMap || value instanceof WeakSet) {
    return true
  }
  return canWrapReactive(value)
}

function createReadonlyProxy<T extends object>(target: T, isShallowMode: boolean): T {
  if (!target || typeof target !== 'object') {
    console.warn(`value cannot be made readonly: ${String(target)}`)
    return target
  }
  if ((target as Record<string, unknown>).__v_skip) return target
  const isTargetRef = Boolean((target as Record<string, unknown>).__v_isRef)
  if (!isTargetRef && (target as Record<string, unknown>).__v_isReadonly && Boolean((target as Record<string, unknown>).__v_isShallow) === isShallowMode) {
    return target
  }

  const cache = isShallowMode ? shallowReadonlyMap : readonlyMap
  const existing = cache.get(target)
  if (existing) return existing as T

  const isCollection = target instanceof Map || target instanceof Set || target instanceof WeakMap || target instanceof WeakSet
  const isMap = target instanceof Map
  const isArr = Array.isArray(target)

  const wrapReadonlyValue = (val: unknown) => {
    return !isShallowMode && canWrapReadonly(val) ? createReadonlyProxy(val, false) : val
  }

  const wrapReadonlyIterator = (rawIter: any, isEntries: boolean) => {
    const iter = Object.create(Object.getPrototypeOf(rawIter))
    iter.next = () => {
      const { value, done } = rawIter.next()
      return done
        ? { value, done }
        : {
            value: isEntries ? [wrapReadonlyValue(value[0]), wrapReadonlyValue(value[1])] : wrapReadonlyValue(value),
            done,
          }
    }
    iter[Symbol.iterator] = () => iter
    return iter
  }

  const proxy = new Proxy(target, {
    get(obj, key, receiver) {
      if (key === '__v_isReadonly') return true
      if (key === '__v_isReactive') return false
      if (key === '__v_isShallow') return isShallowMode
      if (key === '__v_raw') {
        return receiver === proxy || (Object.getPrototypeOf(obj) === Object.getPrototypeOf(receiver) && receiver !== obj)
          ? obj
          : undefined
      }

      if (isCollection) {
        if (key === 'set' || key === 'add' || key === 'delete' || key === 'clear') {
          return (...args: unknown[]) => {
            const opName = key[0].toUpperCase() + key.slice(1)
            if (key === 'clear') {
              console.warn(`Clear operation failed: target is readonly.`)
            }
            else {
              console.warn(`${opName} operation on key "${String(args[0])}" failed: target is readonly.`)
            }
            return key === 'delete' ? false : key === 'clear' ? undefined : proxy
          }
        }
        if (key === 'get') {
          return (k: unknown) => {
            const col = obj as Map<unknown, unknown>
            const val = col.has(k) ? col.get(k) : col.get(toRaw(k))
            return wrapReadonlyValue(val)
          }
        }
        if (key === 'has') {
          return (k: unknown) => (obj as Set<unknown>).has(k) || (obj as Set<unknown>).has(toRaw(k))
        }
        if (key === 'forEach') {
          return (cb: (val: unknown, k: unknown, self: unknown) => void, thisArg?: unknown) => {
            ;(obj as Map<unknown, unknown>).forEach((v, k) => {
              cb.call(thisArg, wrapReadonlyValue(v), wrapReadonlyValue(k), proxy)
            })
          }
        }
        if (key === 'keys' || key === 'values' || key === 'entries' || key === Symbol.iterator) {
          return () => {
            const rawIter = (obj as any)[key]()
            const isEntries = key === 'entries' || (key === Symbol.iterator && isMap)
            return wrapReadonlyIterator(rawIter, isEntries)
          }
        }
        const rawVal = Reflect.get(obj, key, obj)
        return typeof rawVal === 'function' ? rawVal.bind(obj) : rawVal
      }

      // If wrapping a Ref, use obj as receiver so ref getter tracks properly
      const val = Reflect.get(obj, key, isTargetRef ? obj : receiver)
      if (isLockedReactiveProperty(obj, key)) return val
      if (isShallowMode) return val
      if (!isArr && !isTargetRef && isRef(val)) {
        const inner = val.value
        return canWrapReadonly(inner) ? createReadonlyProxy(inner, false) : inner
      }
      return canWrapReadonly(val) ? createReadonlyProxy(val, false) : val
    },
    set(_obj, key) {
      console.warn(`Set operation on key "${String(key)}" failed: target is readonly.`)
      return true
    },
    deleteProperty(_obj, key) {
      console.warn(`Delete operation on key "${String(key)}" failed: target is readonly.`)
      return true
    },
    defineProperty(_obj, key) {
      console.warn(`DefineProperty operation on key "${String(key)}" failed: target is readonly.`)
      return true
    },
  })

  cache.set(target, proxy)
  return proxy
}

/** Create a deeply readonly proxy of an object, array, ref, or collection. */
export function readonly<T extends object>(target: T): Readonly<T> {
  return createReadonlyProxy(target, false)
}

/** Create a shallow readonly proxy (only root-level properties are readonly). */
export function shallowReadonly<T extends object>(target: T): Readonly<T> {
  return createReadonlyProxy(target, true)
}

// =============================================================================
// Reactive Primitives
// =============================================================================

function toReactiveValue<T>(value: T): T {
  return value && typeof value === 'object' ? reactive(value as unknown as object) as unknown as T : value
}

function doesProxyUnwrapRefs(source: unknown, propKey: PropertyKey): boolean {
  if (Array.isArray(toRaw(source)) && typeof propKey === 'string' && /^\d+$/.test(propKey)) {
    return false
  }
  let current: any = source
  while (current && typeof current === 'object') {
    const isRO = current.__v_isReadonly === true
    const isRe = current.__v_isReactive === true
    const isSh = current.__v_isShallow === true
    if (!isRO && !isRe) return false
    if (!isSh) return true
    if (isRO) {
      current = current.__v_raw
      continue
    }
    return false
  }
  return false
}

function createRefImpl<T>(initialValue: T, shallow: boolean): Ref<T> {
  const subscribers = new Set<(value: T, oldValue: T) => void>()
  const effectSubscribers = new Set<() => void>()
  const useDirectInitial = shallow || isShallow(initialValue) || isReadonly(initialValue)
  let rawValue: T = useDirectInitial ? initialValue : toRaw(initialValue)
  let value: T = useDirectInitial ? initialValue : toReactiveValue(initialValue)
  const id = Symbol('ref')

  const notifyAll = (newValue: T, oldValue: T) => {
    for (const callback of subscribers) {
      callback(newValue, oldValue)
    }
    /*
     * Effect subscribers go through the shared batch queue, so a `batch()`
     * spanning a ref and a state runs its effects once rather than twice.
     * Before this, `batch()` only knew about signals-api values and a ref
     * written inside one notified immediately — which is the same "two
     * systems, one entry point" seam as the tracking variable, just on the
     * write side (stacksjs/stx#1885).
     */
    notifySubscribers(effectSubscribers, {
      target: refObj,
      type: TriggerOpTypes.SET,
      key: 'value',
      oldValue,
      newValue,
    })
  }

  const refObj: Ref<T> & { _value?: T } = {
    get value() {
      // Track dependency if we're in an effect (computed / watchEffect)
      trackDependency(effectSubscribers, {
        target: refObj,
        type: TrackOpTypes.GET,
        key: 'value',
      })
      return value
    },
    set value(newValue: T) {
      const useDirect = shallow || isShallow(newValue) || isReadonly(newValue)
      const nextRaw = useDirect ? newValue : toRaw(newValue)
      if (!Object.is(nextRaw, rawValue)) {
        const oldValue = value
        rawValue = nextRaw
        value = useDirect ? newValue : toReactiveValue(newValue)
        refObj._value = value
        notifyAll(value, oldValue)
      }
    },
    subscribe(callback: (value: T, oldValue: T) => void) {
      subscribers.add(callback)
      return () => {
        subscribers.delete(callback)
      }
    },
  }

  Object.defineProperty(refObj, '_value', { value, writable: true, enumerable: false, configurable: true })
  Object.defineProperty(refObj, '__v_isRef', { value: true, enumerable: false })
  if (shallow) {
    Object.defineProperty(refObj, '__v_isShallow', { value: true, enumerable: false })
  }
  refTriggers.set(refObj, () => notifyAll(value, value))

  // Register in current scope
  if (currentInstance) {
    currentInstance.scope.refs.set(id, refObj as Ref<unknown>)
  }

  return refObj
}

/**
 * Create a reactive reference.
 *
 * @example
 * ```typescript
 * const count = ref(0)
 * count.value++
 * console.log(count.value) // 1
 * ```
 */
export function ref<T>(initialValue: T): Ref<T>
export function ref<T = any>(): Ref<T | undefined>
export function ref<T>(initialValue?: T): Ref<T | undefined> {
  if (isRef(initialValue)) return initialValue as Ref<T | undefined>
  return createRefImpl(initialValue, false)
}

/** Create a shallow reactive reference whose inner value is not made deeply reactive. */
export function shallowRef<T>(initialValue: T): Ref<T>
export function shallowRef<T = any>(): Ref<T | undefined>
export function shallowRef<T>(initialValue?: T): Ref<T | undefined> {
  return createRefImpl(initialValue, true)
}

/** Force trigger effects and subscribers depending on a ref (especially shallowRef). */
export function triggerRef(r: Ref<any>): void {
  const trigger = r && typeof r === 'object' ? (refTriggers.get(r) ?? refTriggers.get(toRaw(r))) : undefined
  if (trigger) {
    trigger()
  }
}

/** Create a customized ref with explicit control over dependency tracking and updates triggering. */
export function customRef<T>(
  factory: (track: () => void, trigger: () => void) => { get: () => T, set: (value: T) => void },
): Ref<T> {
  const subscribers = new Set<(value: T, oldValue: T) => void>()
  const effectSubscribers = new Set<() => void>()
  let lastNotified: T | undefined

  const track = () => {
    trackDependency(effectSubscribers)
  }
  const trigger = () => {
    const next = get()
    const prev = lastNotified as T
    lastNotified = next
    refObj._value = next
    for (const callback of subscribers) {
      callback(next, prev)
    }
    notifySubscribers(effectSubscribers)
  }

  const { get, set } = factory(track, trigger)
  const refObj: Ref<T> & { _value?: T } = {
    get value() {
      const v = get()
      refObj._value = v
      return v
    },
    set value(v: T) {
      set(v)
    },
    subscribe(callback: (value: T, oldValue: T) => void) {
      subscribers.add(callback)
      return () => subscribers.delete(callback)
    },
  }
  Object.defineProperty(refObj, '_value', { value: undefined, writable: true, enumerable: false, configurable: true })
  Object.defineProperty(refObj, '__v_isRef', { value: true, enumerable: false })
  refTriggers.set(refObj, trigger)
  return refObj
}

/** Normalize a value, ref, getter, or reactive object property into a Ref. */
export function toRef<T>(value: T): T extends Ref ? T : Ref<T>
export function toRef<T>(getter: () => T): ComputedRef<T>
export function toRef<T extends object, K extends keyof T>(object: T, key: K): Ref<T[K]>
export function toRef<T extends object, K extends keyof T>(object: T, key: K, defaultValue: Exclude<T[K], undefined>): Ref<Exclude<T[K], undefined>>
export function toRef(source: any, key?: PropertyKey, defaultValue?: any): Ref<any> {
  if (arguments.length === 1) {
    if (isRef(source)) return source
    if (typeof source === 'function') {
      const getterRef: any = {
        get value() {
          const v = source()
          getterRef._value = v
          return v
        },
        subscribe() {
          return () => {}
        },
      }
      Object.defineProperty(getterRef, '_value', { value: undefined, writable: true, enumerable: false, configurable: true })
      Object.defineProperty(getterRef, '__v_isRef', { value: true, enumerable: false })
      Object.defineProperty(getterRef, '__v_isReadonly', { value: true, enumerable: false })
      return getterRef
    }
    return ref(source)
  }

  const propKey = typeof key === 'symbol' ? key : String(key)
  const unwrapsRefs = doesProxyUnwrapRefs(source, propKey)
  const objRef: any = {
    get value() {
      const rawProp = source[propKey]
      const val = !unwrapsRefs && isRef(rawProp) ? rawProp.value : rawProp
      const resolved = val === undefined ? defaultValue : val
      objRef._value = resolved
      return resolved
    },
    set value(newVal: any) {
      if (!unwrapsRefs) {
        const current = source[propKey]
        if (isRef(current) && !isRef(newVal)) {
          current.value = newVal
          return
        }
      }
      source[propKey] = newVal
    },
    subscribe(callback: (value: any, oldValue: any) => void) {
      return watch(() => objRef.value, (v, old) => callback(v, old), { flush: 'sync' })
    },
  }
  Object.defineProperty(objRef, '_value', { value: undefined, writable: true, enumerable: false, configurable: true })
  Object.defineProperty(objRef, '__v_isRef', { value: true, enumerable: false })
  refTriggers.set(objRef, () => {
    const triggerKey = (source as Record<string, unknown>)?.__stx_trigger_key
    if (typeof triggerKey === 'function') {
      triggerKey(propKey)
    }
  })
  return objRef
}

/** Convert a reactive (or plain) object into a plain object where each property is a ref pointing to the corresponding property. */
export function toRefs<T extends object>(object: T): { [K in keyof T]: Ref<T[K]> } {
  if (!isProxy(object)) {
    console.warn(`toRefs() expects a reactive object but received a plain one.`)
  }
  const ret: any = Array.isArray(object) ? new Array(object.length) : {}
  for (const key in object) {
    ret[key] = toRef(object, key)
  }
  return ret
}

/** Return a proxy that automatically unwraps refs on get and writes through to ref.value on set. */
export function proxyRefs<T extends object>(objectWithRefs: T): T {
  if (isReactive(objectWithRefs)) return objectWithRefs
  return new Proxy(objectWithRefs, {
    get(target, key, receiver) {
      return unref(Reflect.get(target, key, receiver))
    },
    set(target, key, value, receiver) {
      const oldValue = (target as any)[key]
      if (isRef(oldValue) && !isRef(value)) {
        oldValue.value = value
        return true
      }
      return Reflect.set(target, key, value, receiver)
    },
  })
}

/**
 * Create a reactive object (proxy-based).
 *
 * @example
 * ```typescript
 * const state = reactive({ count: 0, name: 'STX' })
 * state.count++
 * state.name = 'Vue-style STX'
 * ```
 */
const reactiveImpl: <T extends object>(target: T) => T = createReactiveProxy(
  canWrapReactive,
  isLockedReactiveProperty,
  isTrackingActive,
  () => {
    const subscribers = new Set<() => void>()
    return {
      track: (debugInfo?: any) => trackDependency(subscribers, debugInfo),
      notify: (debugInfo?: any) => notifySubscribers(subscribers, debugInfo),
    }
  },
  runBatched,
  false,
  ITERATE_KEY,
)

export function reactive<T extends object>(target: T): T {
  if (!target || typeof target !== 'object') {
    console.warn(`value cannot be made reactive: ${String(target)}`)
    return target
  }
  return reactiveImpl(target)
}

/** Create a shallow reactive proxy (only root-level properties are reactive). */
export const shallowReactive: <T extends object>(target: T) => T = createReactiveProxy(
  canWrapReactive,
  isLockedReactiveProperty,
  isTrackingActive,
  () => {
    const subscribers = new Set<() => void>()
    return {
      track: (debugInfo?: any) => trackDependency(subscribers, debugInfo),
      notify: (debugInfo?: any) => notifySubscribers(subscribers, debugInfo),
    }
  },
  runBatched,
  true,
  ITERATE_KEY,
)

/**
 * Create a lazy, cached computed value (readonly or writable).
 *
 * @example
 * ```typescript
 * const count = ref(0)
 * const doubled = computed(() => count.value * 2)
 * console.log(doubled.value) // 0
 * count.value = 5
 * console.log(doubled.value) // 10
 * ```
 */
export function computed<T>(getter: (previous?: T) => T, debugOptions?: DebuggerOptions): ComputedRef<T>
export function computed<T, S = T>(options: WritableComputedOptions<T, S>, debugOptions?: DebuggerOptions): WritableComputedRef<T, S>
export function computed<T, S = T>(
  getterOrOptions: ((previous?: T) => T) | WritableComputedOptions<T, S>,
  debugOptions?: DebuggerOptions,
): ComputedRef<T> | WritableComputedRef<T, S> {
  const isFn = typeof getterOrOptions === 'function'
  const getter = isFn ? getterOrOptions : getterOrOptions.get
  const setter = isFn ? undefined : getterOrOptions.set

  let cachedValue: T | undefined
  let dirty = true
  let hasComputed = false
  let disposed = false
  let computingDepth = 0
  const subscribers = new Set<(value: T, oldValue: T) => void>()
  const effectSubscribers = new Set<() => void>()

  const recompute = (): T => {
    const oldValue = cachedValue
    const hadComputed = hasComputed
    dirty = false
    computingDepth++
    const prevEffect = setActiveSubscriber(markDirty)
    enableTracking()
    try {
      cachedValue = getter(hadComputed ? cachedValue : undefined)
      hasComputed = true
    }
    catch (error) {
      dirty = true
      clearDependencies(markDirty)
      throw error
    }
    finally {
      resetTracking()
      computingDepth--
      restoreActiveSubscriber(prevEffect)
    }

    if (subscribers.size > 0 && (!hadComputed || !Object.is(cachedValue, oldValue))) {
      for (const callback of subscribers) {
        callback(cachedValue as T, oldValue as T)
      }
    }
    return cachedValue as T
  }

  const refresh = (allowSelfReentry = false): void => {
    if (!dirty) return
    if (computingDepth > 0 && !(allowSelfReentry && computingDepth < 10)) return
    if (computingDepth === 0 && hasComputed && !hasDependencyChanged(markDirty)) {
      dirty = false
      return
    }
    const prev = cachedValue
    const hadPrev = hasComputed
    recompute()
    if (!hadPrev || !Object.is(cachedValue, prev)) {
      bumpSourceVersion(effectSubscribers)
    }
  }

  registerComputedSource(effectSubscribers, () => refresh(false))

  // Forwarder registered with reactive-tracking so diamonds & chained computeds
  // mark dirty in O(N) in phase 1 and pull-verify lazily in phase 2.
  const markDirty = () => {
    if (disposed) return
    dirty = true
    if (subscribers.size > 0 && computingDepth === 0) {
      const prev = cachedValue
      const hadPrev = hasComputed
      recompute()
      if (!hadPrev || !Object.is(cachedValue, prev)) {
        bumpSourceVersion(effectSubscribers)
        notifySubscribers(effectSubscribers)
      }
      return
    }
    notifySubscribers(effectSubscribers)
  }

  markAsForwarder(markDirty, (into, visited) => {
    if (disposed) return
    dirty = true
    if (subscribers.size > 0 && computingDepth === 0) {
      const prev = cachedValue
      const hadPrev = hasComputed
      recompute()
      if (!hadPrev || !Object.is(cachedValue, prev)) {
        bumpSourceVersion(effectSubscribers)
        collectSubscribers(effectSubscribers, into, visited)
      }
      return
    }
    collectSubscribers(effectSubscribers, into, visited)
  })

  const stop = () => {
    disposed = true
    clearDependencies(markDirty)
    dirty = true
  }

  currentInstance?.scope.cleanups.push(stop)
  recordScopeEffect({ stop })

  const computedObj: Ref<T> = {
    get value() {
      if (dirty) {
        refresh(getActiveSubscriber() === markDirty)
      }
      // Track dependency AFTER refresh so the recorded version reflects the current value
      trackDependency(effectSubscribers)
      return cachedValue as T
    },
    set value(newValue: any) {
      if (setter) {
        setter(newValue)
      }
      else {
        console.warn('Write operation failed: computed value is readonly')
      }
    },
    subscribe(callback: (value: T, oldValue: T) => void) {
      // Ensure dependencies are tracked so future mutations notify subscribers
      if (dirty && !hasComputed) {
        refresh()
      }
      subscribers.add(callback)
      return () => {
        subscribers.delete(callback)
      }
    },
  }

  if (debugOptions) {
    registerDebugHooks(markDirty, computedObj, debugOptions)
  }

  Object.defineProperty(computedObj, '__v_isRef', { value: true, enumerable: false })
  Object.defineProperty(computedObj, '__v_isReadonly', { value: !setter, enumerable: false })
  refTriggers.set(computedObj, () => {
    dirty = true
    bumpSourceVersion(effectSubscribers)
    notifySubscribers(effectSubscribers)
  })

  return computedObj as ComputedRef<T> | WritableComputedRef<T, S>
}

// =============================================================================
// Watch API
// =============================================================================

/**
 * Run `fn` after the next render.
 *
 * In a browser that means a double `requestAnimationFrame` — the first frame
 * lands before the browser paints, the second after, which is what makes
 * `flush: 'post'` observe an updated DOM.
 *
 * Outside a browser there is no rAF and no DOM to wait for, so this falls back
 * to a macrotask. It used to call `requestAnimationFrame` unconditionally,
 * which threw `TypeError: requestAnimationFrame is not a function` in every
 * non-DOM runtime — SSR, bun, node — for any `watch(..., { flush: 'post' })`.
 * Because the throw happened inside a scheduled callback rather than the
 * caller's stack, it surfaced as an unhandled error detached from the code
 * that caused it.
 *
 * Matches the guarded pattern already used in `signals.ts`.
 */
function afterRender(fn: () => void): void {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(fn)
        return
      }
      setTimeout(fn, 0)
    })
    return
  }

  setTimeout(fn, 0)
}

let activeWatcherCleanups: Array<() => void> | null = null

/**
 * Register a cleanup callback for the currently executing watcher or watchEffect (Vue 3.5+).
 */
export function onWatcherCleanup(cleanupFn: () => void, failSilently = false): void {
  if (activeWatcherCleanups) {
    activeWatcherCleanups.push(cleanupFn)
  }
  else if (!failSilently) {
    console.warn('[Vue warn] onWatcherCleanup() was called when there was no active watcher to associate with.')
  }
}

function traverseReactive(
  value: unknown,
  depth = Infinity,
  seen: Map<unknown, number> = new Map(),
): unknown {
  if (depth <= 0 || !value || typeof value !== 'object') {
    return value
  }
  const prevDepth = seen.get(value)
  if (prevDepth !== undefined && prevDepth >= depth) {
    return value
  }
  seen.set(value, depth)
  if (isRef(value)) {
    traverseReactive(value.value, depth - 1, seen)
  }
  else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      traverseReactive(value[i], depth - 1, seen)
    }
  }
  else if (value instanceof Set || value instanceof Map) {
    value.forEach((v: unknown) => {
      traverseReactive(v, depth - 1, seen)
    })
  }
  else {
    for (const key in value as Record<string, unknown>) {
      traverseReactive((value as Record<string, unknown>)[key], depth - 1, seen)
    }
    for (const sym of Object.getOwnPropertySymbols(value)) {
      if (Object.prototype.propertyIsEnumerable.call(value, sym)) {
        traverseReactive((value as Record<PropertyKey, unknown>)[sym], depth - 1, seen)
      }
    }
  }
  return value
}

/** Shallowly track root keys / array indices of a reactive target without unwrapping or recursing. */
function trackShallowReactive(value: unknown): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      void value[i]
    }
    return
  }
  for (const key in value as Record<string, unknown>) {
    void (value as Record<string, unknown>)[key]
  }
  for (const sym of Object.getOwnPropertySymbols(value)) {
    if (Object.prototype.propertyIsEnumerable.call(value, sym)) {
      void (value as Record<PropertyKey, unknown>)[sym]
    }
  }
}

function cloneForDeepWatch<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== 'object') return value
  const raw = toRaw(value as unknown as object)
  if (seen.has(raw)) return seen.get(raw) as T
  if (raw instanceof Date) return new Date(raw.getTime()) as unknown as T
  if (raw instanceof RegExp) return new RegExp(raw.source, raw.flags) as unknown as T
  if (Array.isArray(raw)) {
    const arr: unknown[] = []
    seen.set(raw, arr)
    for (let i = 0; i < raw.length; i++) arr[i] = cloneForDeepWatch(raw[i], seen)
    return arr as unknown as T
  }
  if (raw instanceof Map) {
    const map = new Map()
    seen.set(raw, map)
    raw.forEach((v, k) => map.set(k, cloneForDeepWatch(v, seen)))
    return map as unknown as T
  }
  if (raw instanceof Set) {
    const set = new Set()
    seen.set(raw, set)
    raw.forEach(v => set.add(cloneForDeepWatch(v, seen)))
    return set as unknown as T
  }
  const proto = Object.getPrototypeOf(raw)
  if (proto === Object.prototype || proto === null) {
    const out: Record<PropertyKey, unknown> = proto === null ? Object.create(null) : {}
    seen.set(raw, out)
    for (const key of Object.keys(raw)) {
      out[key] = cloneForDeepWatch((raw as Record<string, unknown>)[key], seen)
    }
    for (const sym of Object.getOwnPropertySymbols(raw)) {
      if (Object.prototype.propertyIsEnumerable.call(raw, sym)) {
        out[sym] = cloneForDeepWatch((raw as Record<PropertyKey, unknown>)[sym], seen)
      }
    }
    return out as unknown as T
  }
  try {
    return structuredClone(raw) as T
  }
  catch {
    return raw as T
  }
}

/** What `watch` can follow: a ref, a reactive object, a signal or derived, a getter, or an array of those. */
export type WatchSource<T = any> = Ref<T> | (() => T) | (T extends object ? T : never)

type WatchSourceValues<S extends readonly unknown[]> = {
  [K in keyof S]: S[K] extends Ref<infer V> ? V : S[K] extends () => infer V ? V : S[K]
}

/**
 * Watch a reactive source and run a callback when its value changes.
 *
 * The source is a ref, a reactive object, a signal or derived (`state()`/`derived()`),
 * a getter (`() => user().id`), or an array of those. The callback gets the new value,
 * the previous one, and an `onCleanup` registrar, and runs only when the value changed
 * (`Object.is`, or structurally with `deep`) - not when the watch is created, unless
 * `immediate`. It runs at `flush` timing: `'post'` (the default, after the
 * next render), `'pre'` (a microtask) or `'sync'`. Returns a callable `WatchHandle`
 * with `.stop()`, `.pause()`, and `.resume()`.
 */
export function watch<const S extends readonly WatchSource<unknown>[]>(
  source: S,
  callback: WatchCallback<WatchSourceValues<S>>,
  options?: WatchOptions,
): WatchHandle
export function watch<T>(
  source: WatchSource<T>,
  callback: WatchCallback<T>,
  options?: WatchOptions,
): WatchHandle
export function watch<T>(
  source: WatchSource<T> | readonly WatchSource<unknown>[],
  callback: WatchCallback<T>,
  options: WatchOptions = {},
): WatchHandle {
  const isReactiveSource = isReactive(source)
  const isShallowSource = isShallow(source)
  const { immediate = false, flush = 'pre' } = options
  const multi = Array.isArray(source) && !isReactiveSource
  const deep = options.deep !== undefined
    ? options.deep
    : isReactiveSource && !isShallowSource
  const deepDepth = deep === true ? Infinity : typeof deep === 'number' ? deep : 0
  const shallowReactiveWatch = isReactiveSource && (options.deep === false || (isShallowSource && options.deep === undefined))

  let forceTrigger = isReactiveSource || (isRef(source) && isShallowSource)
  if (multi) {
    for (const item of source as readonly unknown[]) {
      if (isReactive(item) || (isRef(item) && isShallow(item))) {
        forceTrigger = true
      }
      if (!isRef(item) && !isReactive(item) && typeof item !== 'function') {
        console.warn('Invalid watch source: ', item)
      }
    }
  }
  else if (!isRef(source) && !isReactiveSource && typeof source !== 'function') {
    console.warn('Invalid watch source: ', source)
  }

  let oldValue: T | undefined
  let cleanup: (() => void) | undefined
  let stopped = false
  let paused = false
  let pendingWhilePaused = false
  let watcherCleanups: Array<() => void> = []
  let boundStop: (() => void) | undefined
  // `immediate` calls back once whatever the value; after that, only a change does.
  let forceNext = immediate

  const runWatcherCleanups = () => {
    if (watcherCleanups.length === 0) return
    const list = watcherCleanups
    watcherCleanups = []
    for (const fn of list) fn()
  }

  const read = (item: unknown): unknown => {
    if (typeof item === 'function')
      return (item as () => unknown)()
    if (isRef(item))
      return (item as Ref<unknown>).value
    if (isReactive(item)) {
      if (isShallow(item) && options.deep === undefined) {
        trackShallowReactive(item)
      }
      else if (options.deep === false) {
        trackShallowReactive(item)
      }
      else {
        traverseReactive(item, deepDepth || Infinity)
      }
      return item
    }
    if (item && typeof item === 'object' && 'value' in item)
      return (item as Ref<unknown>).value
    return item
  }

  const changed = (next: T, prev: T | undefined): boolean => {
    if (forceTrigger)
      return true
    if (deep)
      return !structuralEqual(toRaw(next), prev)
    if (multi) {
      const a = next as unknown as unknown[]
      const b = prev as unknown as unknown[] | undefined
      if (!b || a.length !== b.length)
        return true
      return a.some((value, i) => !Object.is(value, b[i]))
    }
    return !Object.is(next, prev)
  }

  const shouldCloneDeep = Boolean(deep) && !isReactiveSource

  const job = () => {
    if (stopped) return
    if (paused) {
      pendingWhilePaused = true
      return
    }
    const newValue = getValueTracking()

    const force = forceNext
    forceNext = false
    if (force || isReactiveSource || changed(newValue, oldValue)) {
      const previous = force && immediate
        ? (multi ? ([] as unknown as T) : undefined)
        : oldValue
      if (shouldCloneDeep && newValue !== null && typeof newValue === 'object') {
        oldValue = cloneForDeepWatch(newValue)
      }
      else {
        oldValue = newValue
      }

      // Run cleanups registered by the previous callback invocation
      runWatcherCleanups()

      // Stop before invoking callback when `once: true` so mutating the source
      // inside a sync once-watcher cannot re-trigger it.
      if (options.once) {
        if (boundStop) boundStop()
        else {
          stopped = true
          cleanup?.()
        }
      }

      const nextCleanups: Array<() => void> = []
      const onCleanup: OnCleanup = (fn) => { nextCleanups.push(fn) }
      const prevCleanups = activeWatcherCleanups
      activeWatcherCleanups = nextCleanups
      try {
        callback(newValue, previous, onCleanup)
      }
      finally {
        activeWatcherCleanups = prevCleanups
        if (stopped) {
          for (const fn of nextCleanups) fn()
        }
        else {
          watcherCleanups = nextCleanups
        }
      }
    }
  }

  // Schedule the job based on flush timing
  const scheduler = (fn: () => void) => {
    if (flush === 'sync') {
      fn()
    }
    else if (flush === 'pre') {
      Promise.resolve().then(fn)
    }
    else {
      // 'post' - after DOM updates
      afterRender(fn)
    }
  }

  let scheduled = false
  const onChange = () => {
    if (stopped) return
    if (paused) {
      pendingWhilePaused = true
      return
    }
    if (scheduled) return
    scheduled = true
    scheduler(() => {
      scheduled = false
      job()
    })
  }

  const useTracking = typeof source === 'function' || multi || isReactiveSource || Boolean(deep)

  const getValueTracking = (): T => {
    if (useTracking) {
      const prevEffect = setActiveSubscriber(onChange)
      try {
        const val = multi
          ? (source as readonly unknown[]).map(read) as unknown as T
          : typeof source === 'function'
            ? (source as () => T)()
            : isReactiveSource
              ? (source as unknown as T)
              : isRef(source)
                ? (source as Ref<T>).value
                : (source as unknown as T)
        if (shallowReactiveWatch) {
          trackShallowReactive(val)
        }
        else if (deepDepth > 0) {
          traverseReactive(val, deepDepth)
        }
        return val
      }
      finally {
        restoreActiveSubscriber(prevEffect)
      }
    }
    if (isRef(source)) return (source as Ref<T>).value
    return source as unknown as T
  }

  // Subscribe to source changes
  if (!useTracking && source && typeof source === 'object' && typeof (source as Ref<T>).subscribe === 'function') {
    const unsubscribe = (source as Ref<T>).subscribe(() => {
      onChange()
    })
    cleanup = () => {
      stopped = true
      unsubscribe()
      runWatcherCleanups()
    }
  }
  else {
    cleanup = () => {
      stopped = true
      clearDependencies(onChange)
      runWatcherCleanups()
    }
  }

  // Get the initial value and release partial subscriptions if it throws.
  try {
    oldValue = getValueTracking()
  }
  catch (error) {
    cleanup?.()
    throw error
  }
  if (shouldCloneDeep && oldValue !== null && typeof oldValue === 'object') {
    oldValue = cloneForDeepWatch(oldValue)
  }

  const stop = () => {
    cleanup?.()
  }
  const pause = () => {
    paused = true
  }
  const resume = () => {
    if (!paused) return
    paused = false
    if (pendingWhilePaused && !stopped) {
      pendingWhilePaused = false
      scheduler(job)
    }
  }

  // Register cleanup in current instance and active EffectScope BEFORE immediate run
  // so `{ once: true, immediate: true }` cleanly unlinks itself from the scope.
  const scopeHandle: ScopeEffectHandle = { stop, pause, resume }
  recordScopeEffect(scopeHandle)
  boundStop = () => {
    scopeHandle.stop()
  }
  if (currentInstance) {
    currentInstance.scope.cleanups.push(boundStop)
  }

  // Run immediately synchronously if requested (Vue 3 semantics)
  if (immediate) {
    job()
  }

  const handle = (() => boundStop!()) as WatchHandle
  handle.stop = boundStop
  handle.pause = pause
  handle.resume = resume
  return handle
}

/**
 * Watch multiple sources.
 *
 * @example
 * ```typescript
 * const count = ref(0)
 * const name = ref('STX')
 *
 * watch([count, name], ([newCount, newName], [oldCount, oldName]) => {
 *   console.log(`Count: ${oldCount} -> ${newCount}`)
 *   console.log(`Name: ${oldName} -> ${newName}`)
 * })
 * ```
 */
export function watchMultiple<T extends readonly Ref<unknown>[]>(
  sources: T,
  callback: (
    newValues: { [K in keyof T]: T[K] extends Ref<infer V> ? V : never },
    oldValues: { [K in keyof T]: T[K] extends Ref<infer V> ? V : never },
  ) => void,
  options: WatchOptions = {},
): () => void {
  const cleanups: (() => void)[] = []

  let oldValues = sources.map(s => s.value) as { [K in keyof T]: T[K] extends Ref<infer V> ? V : never }

  for (const source of sources) {
    const unwatch = source.subscribe(() => {
      const newValues = sources.map(s => s.value) as { [K in keyof T]: T[K] extends Ref<infer V> ? V : never }
      callback(newValues, oldValues)
      oldValues = [...newValues] as typeof oldValues
    })
    cleanups.push(unwatch)
  }

  if (options.immediate) {
    const newValues = sources.map(s => s.value) as { [K in keyof T]: T[K] extends Ref<infer V> ? V : never }
    callback(newValues, oldValues)
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup()
    }
  }
}

/**
 * Automatically track reactive dependencies and re-run on changes.
 *
 * Supports both Vue's `onCleanup` callback parameter, `onWatcherCleanup()`,
 * and stx's returned cleanup function.
 *
 * @example
 * ```typescript
 * const count = ref(0)
 *
 * watchEffect((onCleanup) => {
 *   console.log(`Count is: ${count.value}`)
 *   onCleanup(() => console.log('cleaning up'))
 * })
 * ```
 */
export function watchEffect(
  effectFn: (onCleanup: OnCleanup) => void | (() => void),
  options: WatchEffectOptions = {},
): WatchHandle {
  if ('immediate' in options) {
    console.warn(`"immediate" option is only respected when using the watch(source, callback, options?) signature.`)
  }
  if ('deep' in options) {
    console.warn(`"deep" option is only respected when using the watch(source, callback, options?) signature.`)
  }
  const flush = options.flush ?? 'sync'
  let cleanup: (() => void) | void
  let registeredCleanups: Array<() => void> = []
  let stopped = false
  let paused = false
  let pendingWhilePaused = false
  let scheduled = false
  let running = false

  const flushCleanups = () => {
    const previousCleanup = cleanup
    cleanup = undefined
    previousCleanup?.()
    if (registeredCleanups.length > 0) {
      const list = registeredCleanups
      registeredCleanups = []
      for (const fn of list) fn()
    }
  }

  const dispose = () => {
    if (stopped) return
    stopped = true
    pendingWhilePaused = false
    clearDependencies(trigger)
    flushCleanups()
  }

  const run = () => {
    if (stopped) return
    if (paused) {
      pendingWhilePaused = true
      return
    }
    flushCleanups()

    const nextCleanups: Array<() => void> = []
    const onCleanup: OnCleanup = (fn) => { nextCleanups.push(fn) }
    const prevCleanups = activeWatcherCleanups
    activeWatcherCleanups = nextCleanups
    const previous = setActiveSubscriber(trigger)
    enableTracking()
    running = true
    try {
      const result = effectFn(onCleanup)
      cleanup = typeof result === 'function' ? result : undefined
    }
    catch (error) {
      clearDependencies(trigger)
      throw error
    }
    finally {
      running = false
      resetTracking()
      activeWatcherCleanups = prevCleanups
      if (stopped) {
        clearDependencies(trigger)
        for (const fn of nextCleanups) fn()
        const returned = cleanup
        cleanup = undefined
        returned?.()
      }
      else {
        registeredCleanups = nextCleanups
      }
      restoreActiveSubscriber(previous)
    }
  }

  const trigger = () => {
    if (stopped || running) return
    if (paused) {
      pendingWhilePaused = true
      return
    }
    if (flush === 'sync') {
      run()
    }
    else if (flush === 'pre') {
      if (scheduled) return
      scheduled = true
      Promise.resolve().then(() => {
        scheduled = false
        if (!stopped && hasDependencyChanged(trigger)) {
          run()
        }
      })
    }
    else {
      if (scheduled) return
      scheduled = true
      afterRender(() => {
        scheduled = false
        if (!stopped && hasDependencyChanged(trigger)) {
          run()
        }
      })
    }
  }

  if (flush !== 'sync') {
    markAsDeferredScheduler(trigger)
  }

  const pause = () => { paused = true }
  const resume = () => {
    if (!paused) return
    paused = false
    if (pendingWhilePaused && !stopped) {
      pendingWhilePaused = false
      trigger()
    }
  }

  run()
  const scopeHandle: ScopeEffectHandle = { stop: dispose, pause, resume }
  recordScopeEffect(scopeHandle)
  const boundStop = () => {
    scopeHandle.stop()
  }
  currentInstance?.scope.cleanups.push(boundStop)

  const handle = (() => boundStop()) as WatchHandle
  handle.stop = boundStop
  handle.pause = pause
  handle.resume = resume
  return handle
}

/** Alias of `watchEffect` with `{ flush: 'post' }`. */
export function watchPostEffect(effectFn: (onCleanup: OnCleanup) => void | (() => void)): WatchHandle {
  return watchEffect(effectFn, { flush: 'post' })
}

/** Alias of `watchEffect` with `{ flush: 'sync' }`. */
export function watchSyncEffect(effectFn: (onCleanup: OnCleanup) => void | (() => void)): WatchHandle {
  return watchEffect(effectFn, { flush: 'sync' })
}

// =============================================================================
// Lifecycle Hooks
// =============================================================================

/**
 * Register a callback to run before component mounts.
 */
export function onBeforeMount(callback: LifecycleHook): void {
  if (currentInstance) {
    currentInstance.hooks.beforeMount.push(callback)
  }
  else {
    console.warn('[stx] onBeforeMount called outside of component setup')
  }
}

/**
 * Register a callback to run when component is mounted to DOM.
 *
 * @example
 * ```typescript
 * onMounted(async () => {
 *   const data = await fetch('/api/data').then(r => r.json())
 *   items.value = data
 * })
 * ```
 */
export function onMounted(callback: LifecycleHook): void {
  if (currentInstance) {
    currentInstance.hooks.mounted.push(callback)
  }
  else {
    console.warn('[stx] onMounted called outside of component setup')
  }
}

/**
 * Register a callback to run before component updates.
 */
export function onBeforeUpdate(callback: LifecycleHook): void {
  if (currentInstance) {
    currentInstance.hooks.beforeUpdate.push(callback)
  }
  else {
    console.warn('[stx] onBeforeUpdate called outside of component setup')
  }
}

/**
 * Register a callback to run after component updates.
 */
export function onUpdated(callback: LifecycleHook): void {
  if (currentInstance) {
    currentInstance.hooks.updated.push(callback)
  }
  else {
    console.warn('[stx] onUpdated called outside of component setup')
  }
}

/**
 * Register a callback to run before component unmounts.
 */
export function onBeforeUnmount(callback: LifecycleHook): void {
  if (currentInstance) {
    currentInstance.hooks.beforeUnmount.push(callback)
  }
  else {
    console.warn('[stx] onBeforeUnmount called outside of component setup')
  }
}

/**
 * Register a callback to run after component unmounts.
 * Use this for cleanup: removing event listeners, clearing timers, etc.
 *
 * @example
 * ```typescript
 * let interval: number
 *
 * onMounted(() => {
 *   interval = setInterval(refresh, 5000)
 * })
 *
 * onUnmounted(() => {
 *   clearInterval(interval)
 * })
 * ```
 */
export function onUnmounted(callback: LifecycleHook): void {
  if (currentInstance) {
    currentInstance.hooks.unmounted.push(callback)
  }
  else {
    console.warn('[stx] onUnmounted called outside of component setup')
  }
}

// =============================================================================
// Lifecycle Execution
// =============================================================================

/**
 * Run all hooks of a specific type for an instance.
 */
export async function runHooks(
  instance: ComponentInstance,
  hookName: keyof ComponentInstance['hooks'],
): Promise<void> {
  const hooks = instance.hooks[hookName]
  for (const hook of hooks) {
    await hook()
  }
}

/**
 * Mount a component instance.
 */
export async function mountInstance(instance: ComponentInstance): Promise<void> {
  await runHooks(instance, 'beforeMount')
  instance.isMounted = true
  await runHooks(instance, 'mounted')
}

/**
 * Update a component instance.
 */
export async function updateInstance(instance: ComponentInstance): Promise<void> {
  if (!instance.isMounted || instance.isUnmounted) return
  await runHooks(instance, 'beforeUpdate')
  await runHooks(instance, 'updated')
}

/**
 * Unmount a component instance.
 */
export async function unmountInstance(instance: ComponentInstance): Promise<void> {
  if (instance.isUnmounted) return
  await runHooks(instance, 'beforeUnmount')

  // Run all cleanups
  for (const cleanup of instance.scope.cleanups) {
    cleanup()
  }

  instance.isUnmounted = true
  await runHooks(instance, 'unmounted')
}

// =============================================================================
// Client Script Runtime Generator
// =============================================================================

/**
 * Generate the client-side runtime script.
 * This is injected into the page to enable reactivity.
 */
export function generateClientRuntime(): string {
  return `
<script data-stx-client-runtime>
(function() {
  'use strict';

  // Reactive ref implementation
  function ref(initialValue) {
    const subscribers = new Set();
    let value = initialValue;

    return {
      get value() { return value; },
      set value(newValue) {
        if (!Object.is(newValue, value)) {
          const oldValue = value;
          value = newValue;
          subscribers.forEach(cb => cb(newValue, oldValue));
        }
      },
      subscribe(callback) {
        subscribers.add(callback);
        return () => subscribers.delete(callback);
      }
    };
  }

  // Reactive object implementation
  function reactive(target) {
    const subscribers = new Map();

    const notify = (key) => {
      const subs = subscribers.get(key);
      if (subs) subs.forEach(cb => cb());
    };

    return new Proxy(target, {
      get(obj, prop, receiver) {
        const value = Reflect.get(obj, prop, receiver);
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          return reactive(value);
        }
        return value;
      },
      set(obj, prop, value, receiver) {
        const oldValue = Reflect.get(obj, prop, receiver);
        const result = Reflect.set(obj, prop, value, receiver);
        if (!Object.is(value, oldValue)) notify(prop);
        return result;
      }
    });
  }

  // Computed implementation
  function computed(getter) {
    let cachedValue;
    let dirty = true;
    const subscribers = new Set();

    return {
      get value() {
        if (dirty) {
          cachedValue = getter();
          dirty = false;
        }
        return cachedValue;
      },
      subscribe(callback) {
        subscribers.add(callback);
        return () => subscribers.delete(callback);
      }
    };
  }

  // Watch implementation
  function watch(source, callback, options = {}) {
    const { immediate = false } = options;
    let oldValue = typeof source === 'function' ? source() : source.value;

    const unsubscribe = (typeof source === 'function' ? { subscribe: () => {} } : source)
      .subscribe((newValue) => {
        callback(newValue, oldValue);
        oldValue = newValue;
      });

    if (immediate) {
      callback(oldValue, undefined);
    }

    return unsubscribe;
  }

  // Lifecycle hooks
  const lifecycleHooks = {
    beforeMount: [],
    mounted: [],
    beforeUpdate: [],
    updated: [],
    beforeUnmount: [],
    unmounted: []
  };

  function onBeforeMount(cb) { lifecycleHooks.beforeMount.push(cb); }
  function onMounted(cb) { lifecycleHooks.mounted.push(cb); }
  function onBeforeUpdate(cb) { lifecycleHooks.beforeUpdate.push(cb); }
  function onUpdated(cb) { lifecycleHooks.updated.push(cb); }
  function onBeforeUnmount(cb) { lifecycleHooks.beforeUnmount.push(cb); }
  function onUnmounted(cb) { lifecycleHooks.unmounted.push(cb); }

  // Run lifecycle hooks
  async function runHooks(hookName) {
    for (const hook of lifecycleHooks[hookName]) {
      await hook();
    }
  }

  // Initialize on DOM ready
  document.addEventListener('DOMContentLoaded', async () => {
    await runHooks('beforeMount');
    await runHooks('mounted');
  });

  // Cleanup on page unload
  window.addEventListener('beforeunload', async () => {
    await runHooks('beforeUnmount');
    await runHooks('unmounted');
  });

  // Internal state (hidden from developers)
  var __stores = {};
  var __routeParams = {};
  var __middlewareState = {};

  // provide() — share values across components (like Vue's provide/inject)
  function provide(name, value) {
    window[name] = value;
  }

  // Expose globally for <script client> blocks.
  // MERGE, never replace (#1804): several client bundles write window.stx
  // and a wholesale assignment erases whichever ran first.
  window.stx = Object.assign(window.stx || {}, {
    // Reactivity
    ref,
    reactive,
    computed,
    watch,
    onBeforeMount,
    onMounted,
    onBeforeUpdate,
    onUpdated,
    onBeforeUnmount,
    onUnmounted,
    provide,

    // Store access (clean API - no window.* exposure)
    useStore: function(name) { return __stores[name] || null; },
    hasStore: function(name) { return name in __stores; },
    getStoreNames: function() { return Object.keys(__stores); },

    // Route params (clean API)
    useRouteParams: function() { return __routeParams; },
    useRouteParam: function(name) { return __routeParams[name]; },

    // Middleware state (clean API)
    useMiddlewareState: function() { return __middlewareState; },

    // Internal setters (used by framework, not exposed in docs)
    // eslint-disable-next-line pickier/no-unused-vars
    setRouteParams: function(params) { __routeParams = params || {}; },
    // eslint-disable-next-line pickier/no-unused-vars
    setMiddlewareState: function(state) { __middlewareState = state || {}; },
    registerStore: function(name, store) { __stores[name] = store; },

    // SSR detection
    isClient: function() { return true; },
    isServer: function() { return false; }
  });
  window.provide = provide;
})();
</script>`;
}

// =============================================================================
// Exports
// =============================================================================

export {
  ref as createRef,
  reactive as createReactive,
  computed as createComputed,
}
