/**
 * The one piece of state that decides what is reactive to what.
 *
 * stx shipped two independent reactive systems in the same package entry, and
 * the only thing keeping them apart was a variable name: `signals-api.ts` had
 * `activeEffect`, `reactivity.ts` had `currentEffect`, and each recorded its
 * dependencies against its own. Both are the same shape — the nullary function
 * to re-run — so which system a value belonged to was decided entirely by
 * which module happened to declare the variable that was set when it was read.
 *
 * Measured before this module existed, on `import { … } from 'stx'`:
 *
 *     reactive() + effect()        INERT      reactive() + watchEffect()  REACTIVE
 *     ref()      + effect()        INERT      ref()      + watchEffect()  REACTIVE
 *     state()    + effect()        REACTIVE   state()    + watchEffect()  INERT
 *
 * Four of six silently dead. Not an error, not a warning — the effect ran once
 * and never again, which reads as "the value never changed". All eight names
 * come from the same entry point with nothing to tell an author which half of
 * the matrix they are standing in (stacksjs/stx#1885).
 *
 * Owning the state here rather than in either module is what makes the two
 * interoperate without one importing the other, which would be a cycle. It is
 * also why this file is small and has no opinions: everything else about a
 * signal — how it stores its value, when it considers itself changed, what it
 * exposes — stays where it was.
 *
 * ## What this does NOT bridge
 *
 * The client runtime in `signals.ts` is generated as a template literal and
 * owns a third copy of this state inside that string. No module can import it,
 * so the runtime is unaffected by this file and stays a separate system. See
 * CLAUDE.md item 40; the parity suites are what hold those two in step.
 *
 * @module reactive-tracking
 */

import { createDependencyTracker } from './reactive-dependencies'

const dependencyTracker = createDependencyTracker()
export const clearDependencies = dependencyTracker.clear

/** Per-source monotonic version counter for push-dirty / pull-verify computed checks. */
const sourceVersions = new WeakMap<Set<() => void>, number>()
/** Registered lazy refreshers for computed dependency sets. */
const sourceRefreshers = new WeakMap<Set<() => void>, () => void>()
/** Per-subscriber map of `{ sourceSet -> versionAtLastRead }`. */
const subscriberDepVersions = new WeakMap<() => void, Map<Set<() => void>, number>>()

/** Increment a dependency source's version so downstream pull-verify checks detect a change. */
export function bumpSourceVersion(source: Set<() => void>): void {
  sourceVersions.set(source, (sourceVersions.get(source) ?? 0) + 1)
}

/** Register a lazy refresher for a computed's subscriber set. */
export function registerComputedSource(source: Set<() => void>, refresh: () => void): void {
  sourceRefreshers.set(source, refresh)
}

/** Check whether any dependency tracked by `subscriber` has changed version (lazily refreshing computeds). */
export function hasDependencyChanged(subscriber: () => void): boolean {
  const deps = subscriberDepVersions.get(subscriber)
  if (!deps) return true
  if (deps.size === 0) return false
  for (const [source, lastVersion] of deps) {
    const refresh = sourceRefreshers.get(source)
    if (refresh) refresh()
    if ((sourceVersions.get(source) ?? 0) !== lastVersion) {
      return true
    }
  }
  return false
}

/** Track operation kinds (Vue reactivity debugger compatibility). */
export const TrackOpTypes = {
  GET: 'get',
  HAS: 'has',
  ITERATE: 'iterate',
} as const

/** Trigger operation kinds (Vue reactivity debugger compatibility). */
export const TriggerOpTypes = {
  SET: 'set',
  ADD: 'add',
  DELETE: 'delete',
  CLEAR: 'clear',
} as const

/** Shared iterate dependency key for object/collection key iteration. */
export const ITERATE_KEY: unique symbol = Symbol('iterate')

export interface DebuggerEvent {
  effect: any
  target: object
  type: string
  key: any
  newValue?: any
  oldValue?: any
}

export interface DebuggerOptions {
  onTrack?: (event: DebuggerEvent) => void
  onTrigger?: (event: DebuggerEvent) => void
}

const subscriberDebugHooks = new WeakMap<() => void, {
  effect: any
  onTrack?: (event: DebuggerEvent) => void
  onTrigger?: (event: DebuggerEvent) => void
}>()

/** Register optional Vue-compatible `onTrack` / `onTrigger` debugger hooks for a subscriber. */
export function registerDebugHooks(
  subscriber: () => void,
  effect: any,
  options?: DebuggerOptions,
): void {
  if (!options || (!options.onTrack && !options.onTrigger)) return
  subscriberDebugHooks.set(subscriber, {
    effect,
    onTrack: options.onTrack,
    onTrigger: options.onTrigger,
  })
}

let shouldTrack = true
const trackingStack: boolean[] = []

/** Suspend dependency tracking until matching {@link resetTracking}. */
export function pauseTracking(): void {
  trackingStack.push(shouldTrack)
  shouldTrack = false
}

/** Force dependency tracking on until matching {@link resetTracking}. */
export function enableTracking(): void {
  trackingStack.push(shouldTrack)
  shouldTrack = true
}

/** Restore dependency tracking state from the previous pause/enable call. */
export function resetTracking(): void {
  const last = trackingStack.pop()
  shouldTrack = last === undefined ? true : last
}

/** Whether a subscriber is currently active and tracking is enabled. */
export function isTrackingActive(): boolean {
  return activeSubscriber !== null && shouldTrack
}

/** Record the source against the current calculation for its next rerun or disposal. */
export function trackDependency(source: Set<() => void>, debugInfo?: Omit<DebuggerEvent, 'effect'>): void {
  if (activeSubscriber && shouldTrack) {
    dependencyTracker.track(activeSubscriber, source)
    if (activeSubscriberDeps) {
      activeSubscriberDeps.set(source, sourceVersions.get(source) ?? 0)
    }
    const hooks = subscriberDebugHooks.get(activeSubscriber)
    if (hooks?.onTrack) {
      hooks.onTrack(debugInfo
        ? { effect: hooks.effect, ...debugInfo }
        : { effect: hooks.effect, target: source, type: TrackOpTypes.GET, key: 'value' })
    }
  }
}

/** The effect currently collecting dependencies, if any. */
let activeSubscriber: (() => void) | null = null
let activeSubscriberDeps: Map<Set<() => void>, number> | null = null

/**
 * Nesting stack.
 *
 * Kept because an effect that runs another effect has to restore the outer one
 * rather than clear it — `setActiveSubscriber` returning the previous value is
 * what callers use to do that, and the stack makes the depth observable for
 * anything that needs it.
 */
const subscriberStack: Array<(() => void) | null> = []

/** Batching depth. Nested `batch()` calls flush once, at the outermost exit. */
let batchDepth = 0

/** Effects deferred until the current batch ends, de-duplicated by identity. */
const pendingEffects = new Set<() => void>()

/**
 * The effect currently collecting dependencies.
 *
 * A reactive read calls this and, when it is not null, records the result as a
 * subscriber. That is the whole of dependency tracking.
 */
export function getActiveSubscriber(): (() => void) | null {
  return activeSubscriber
}

/**
 * Make `subscriber` the one collecting dependencies, and return the previous.
 *
 * Returning the previous value rather than requiring the caller to read it
 * first is deliberate: the restore is the step that gets forgotten, and a
 * forgotten restore leaks the inner effect's identity into the outer scope, so
 * every subsequent read subscribes the wrong function. Pair with
 * {@link restoreActiveSubscriber} in a `finally`.
 */
export function setActiveSubscriber(subscriber: () => void): (() => void) | null {
  const previous = activeSubscriber

  clearDependencies(subscriber)
  let existingDeps = subscriberDepVersions.get(subscriber)
  if (existingDeps) {
    existingDeps.clear()
  }
  else {
    existingDeps = new Map()
    subscriberDepVersions.set(subscriber, existingDeps)
  }
  subscriberStack.push(subscriber)
  activeSubscriber = subscriber
  activeSubscriberDeps = existingDeps

  return previous
}

/** Undo a {@link setActiveSubscriber}, restoring what was listening before. */
export function restoreActiveSubscriber(previous: (() => void) | null): void {
  subscriberStack.pop()
  activeSubscriber = previous
  activeSubscriberDeps = previous ? (subscriberDepVersions.get(previous) ?? null) : null
}

/** How deeply effects are currently nested. */
export function subscriberDepth(): number {
  return subscriberStack.length
}

/** Whether updates are currently being collected rather than applied. */
export function isBatching(): boolean {
  return batchDepth > 0
}

/**
 * Defer an effect to the end of the current batch.
 *
 * A `Set` rather than an array, so a signal written five times in one batch
 * still runs its subscribers once.
 */
export function enqueueEffect(effect: () => void): void {
  pendingEffects.add(effect)
}

/**
 * What a derived value hands {@link notifySubscribers} instead of re-running:
 * marks itself stale and adds the effects that read it to `into`.
 */
const collectors = new WeakMap<() => void, (into: Set<() => void>, visited?: Set<() => void>) => void>()

/**
 * Register `subscriber` (a derived value's mark-dirty function) as one that
 * forwards a change rather than reacting to it.
 */
export function markAsForwarder(
  subscriber: () => void,
  collect: (into: Set<() => void>, visited?: Set<() => void>) => void,
): void {
  collectors.set(subscriber, collect)
}

function emitTriggerDebug(subscriber: () => void, debugInfo?: Omit<DebuggerEvent, 'effect'>): void {
  if (!debugInfo) return
  const hooks = subscriberDebugHooks.get(subscriber)
  if (hooks?.onTrigger) {
    hooks.onTrigger({ effect: hooks.effect, ...debugInfo })
  }
}

/** Gather the effects a change reaches, walking through derived values. */
export function collectSubscribers(
  subscribers: Iterable<() => void>,
  into: Set<() => void>,
  visited: Set<() => void> = new Set(),
  debugInfo?: Omit<DebuggerEvent, 'effect'>,
): void {
  if (subscribers instanceof Set) {
    const isComputedSet = sourceRefreshers.has(subscribers)
    if (!isComputedSet) {
      bumpSourceVersion(subscribers)
    }
    if (subscribers.size === 0) return
    if (isComputedSet || subscribers.size === 1) {
      for (const subscriber of subscribers) {
        if (visited.has(subscriber)) continue
        visited.add(subscriber)
        emitTriggerDebug(subscriber, debugInfo)
        const collect = collectors.get(subscriber)
        if (collect) collect(into, visited)
        else into.add(subscriber)
      }
      return
    }
  }
  // Snapshot when there are multiple subscribers on a non-computed source (an eager memo may mutate edges)
  for (const subscriber of [...subscribers]) {
    if (visited.has(subscriber)) continue
    visited.add(subscriber)
    emitTriggerDebug(subscriber, debugInfo)
    const collect = collectors.get(subscriber)
    if (collect)
      collect(into, visited)
    else
      into.add(subscriber)
  }
}

/** Deferred schedulers (e.g. `watchEffect({ flush: 'pre' | 'post' })`) verify deps when flushed, not at schedule time. */
const deferredSchedulers = new WeakSet<() => void>()

export function markAsDeferredScheduler(subscriber: () => void): void {
  deferredSchedulers.add(subscriber)
}

/**
 * Tell everything that read a value that it changed.
 *
 * Two phases: first every derived value on the way is marked stale and the
 * effects it reaches are gathered, then each effect runs once. Running them
 * as they were found ran an effect that reads a signal both directly and
 * through a `derived` twice for one change, the first time against the
 * derived's old value (a page loaded its data twice).
 */
export function notifySubscribers(
  subscribers: Iterable<() => void>,
  debugInfo?: Omit<DebuggerEvent, 'effect'>,
): void {
  if (batchDepth > 0) {
    collectSubscribers(subscribers, pendingEffects, new Set(), debugInfo)
    return
  }
  const reached = new Set<() => void>()
  collectSubscribers(subscribers, reached, new Set(), debugInfo)
  for (const effect of reached) {
    if (deferredSchedulers.has(effect) || hasDependencyChanged(effect)) {
      effect()
    }
  }
}

/**
 * Collect updates rather than applying them, and run each affected effect once
 * when the outermost batch ends.
 *
 * Nested calls do not flush early — a `batch` inside a `batch` would otherwise
 * run the outer batch's pending effects against half-applied state.
 */
export function runBatched(fn: () => void): void {
  batchDepth++

  try {
    fn()
  }
  finally {
    batchDepth--

    if (batchDepth === 0) {
      // Drain into a local list first: an effect may write a signal, which
      // enqueues into the same set while it is being iterated.
      const queued = [...pendingEffects]
      pendingEffects.clear()

      for (const effect of queued) {
        if (deferredSchedulers.has(effect) || hasDependencyChanged(effect)) {
          effect()
        }
      }
    }
  }
}

/**
 * Run `fn` with dependency tracking suspended.
 *
 * Reads inside are not recorded against the enclosing effect, which is what
 * `untrack`/`peek` are for in both modules.
 */
export function withoutTracking<T>(fn: () => T): T {
  const previous = activeSubscriber
  const previousDeps = activeSubscriberDeps
  activeSubscriber = null
  activeSubscriberDeps = null

  try {
    return fn()
  }
  finally {
    activeSubscriber = previous
    activeSubscriberDeps = previousDeps
  }
}

/**
 * Lightweight handle registered with the active `EffectScope` (if any) so both
 * `signals-api.ts` (`effect`) and `reactivity.ts` (`watchEffect`, `watch`,
 * `computed`) participate in Vue-compatible effect scopes without circular
 * module imports.
 */
export interface ScopeEffectHandle {
  stop: () => void
  pause?: () => void
  resume?: () => void
}

let scopeEffectRecorder: ((handle: ScopeEffectHandle) => void) | null = null

/** @internal Register the active EffectScope recorder from `reactivity.ts`. */
export function setScopeEffectRecorder(recorder: ((handle: ScopeEffectHandle) => void) | null): void {
  scopeEffectRecorder = recorder
}

/** @internal Record an effect/watcher handle in the currently active EffectScope, if any. */
export function recordScopeEffect(handle: ScopeEffectHandle): void {
  scopeEffectRecorder?.(handle)
}
