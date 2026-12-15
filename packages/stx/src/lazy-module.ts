/**
 * Deduplicate cold dynamic imports across concurrent template renders.
 *
 * Bun normally caches evaluated modules, but separate first-use import()
 * calls can still enter its TypeScript compilation path concurrently. A dev
 * server prewarming several routes exposed that race as partial module builds
 * such as "Unexpected end of file" from forms-validation.ts. Keeping the
 * pending promise makes first compilation single-flight while preserving lazy
 * loading and the circular-dependency boundaries that require import().
 */

import { version } from '../package.json' with { type: 'json' }

// Compiled binaries collapse import.meta.url to the executable's URL. Version
// the registry itself so bundled copies cannot share incompatible compilers.
const LAZY_MODULE_PROMISES = Symbol.for(`stx.lazy-module-promises.${version}`)
const LAZY_MODULE_RESOLVED = Symbol.for(`stx.lazy-module-resolved.${version}`)

interface LazyModuleGlobal {
  [LAZY_MODULE_PROMISES]?: Map<string, Promise<unknown>>
  [LAZY_MODULE_RESOLVED]?: Map<string, unknown>
}

function modulePromises(): Map<string, Promise<unknown>> {
  const shared = globalThis as LazyModuleGlobal
  shared[LAZY_MODULE_PROMISES] ??= new Map<string, Promise<unknown>>()
  return shared[LAZY_MODULE_PROMISES]
}

function moduleResolved(): Map<string, unknown> {
  const shared = globalThis as LazyModuleGlobal
  shared[LAZY_MODULE_RESOLVED] ??= new Map<string, unknown>()
  return shared[LAZY_MODULE_RESOLVED]
}

/** Return an already-loaded lazy module synchronously to avoid microtask overhead. */
export function getLoadedModule<T>(key: string): T | undefined {
  return moduleResolved().get(`${import.meta.url}\0${key}`) as T | undefined
}

export function importOnce<T>(key: string, importer: () => Promise<T>): Promise<T> {
  const promises = modulePromises()
  // Include the physical helper URL so two installed STX versions in one
  // process never exchange incompatible compiler modules through globalThis.
  const scopedKey = `${import.meta.url}\0${key}`
  const pending = promises.get(scopedKey) as Promise<T> | undefined
  if (pending)
    return pending

  const resolved = moduleResolved()
  const imported = importer()
  promises.set(scopedKey, imported)
  void imported.then(
    (mod) => {
      if (promises.get(scopedKey) === imported)
        resolved.set(scopedKey, mod)
    },
    () => {
      if (promises.get(scopedKey) === imported)
        promises.delete(scopedKey)
    },
  )
  return imported
}
