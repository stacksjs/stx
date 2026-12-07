/** Return the original object behind reactive or readonly proxies. Closure-free for the browser runtime. */
export function toRaw<T>(observed: T): T {
  const raw = observed && typeof observed === 'object' ? (observed as Record<string, unknown>).__v_raw : undefined
  return raw ? toRaw(raw as T) : observed
}

/** Plain containers and built-in collections can be proxied reactively. */
export function canWrapReactive(value: unknown): value is object {
  if (!value || typeof value !== 'object' || (value as Record<string, unknown>).__v_skip || !Object.isExtensible(value)) return false
  if (Array.isArray(value) || value instanceof Map || value instanceof Set || value instanceof WeakMap || value instanceof WeakSet) return true
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Proxy reads must return a locked own data property's exact value. */
export function isLockedReactiveProperty(target: object, key: PropertyKey): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(target, key)
  return descriptor?.configurable === false && descriptor.writable === false
}

/** @internal Closure-free so the module and generated runtime share proxy semantics. */
export function createReactiveProxy(
  canWrap: typeof canWrapReactive,
  isLocked: typeof isLockedReactiveProperty,
  isTracking: () => boolean,
  createDependency: () => { track: (debugInfo?: any) => void, notify: (debugInfo?: any) => void },
  batch: (fn: () => void) => void,
  unwrapRaw: typeof toRaw,
  isShallow = false,
  iterateKeySymbol?: symbol,
): <T>(target: T) => T {
  const proxies = new WeakMap<object, object>()
  const keys = iterateKeySymbol ?? Symbol('own keys')
  let pausedTracking = 0
  const mutators = new Map<PropertyKey, Function>()
  for (const name of ['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift'])
    mutators.set(name, Reflect.get(Array.prototype, name))
  const lengthMutators = new Set<Function>([
    Array.prototype.push,
    Array.prototype.pop,
    Array.prototype.shift,
    Array.prototype.unshift,
    Array.prototype.splice,
  ])
  const batchedMethods = new WeakMap<Function, Function>()
  const identityMethodNames = new Set<PropertyKey>(['includes', 'indexOf', 'lastIndexOf'])
  const builtInSymbols = new Set<symbol>(
    Object.getOwnPropertyNames(Symbol)
      .filter(k => k !== 'arguments' && k !== 'caller')
      .map(k => (Symbol as unknown as Record<string, unknown>)[k])
      .filter((v): v is symbol => typeof v === 'symbol'),
  )

  function wrapChild<U>(value: U): U {
    if (isShallow || !value || typeof value !== 'object') return value
    const record = value as Record<string, unknown>
    if (record.__v_isShallow || record.__v_isReadonly) return value
    return reactive(value)
  }

  function toStored<U>(value: U): U {
    if (isShallow || !value || typeof value !== 'object') return value
    const record = value as Record<string, unknown>
    if (record.__v_isShallow || record.__v_isReadonly) return value
    return unwrapRaw(value)
  }

  function batchMethod(method: Function): Function {
    let wrapped = batchedMethods.get(method)
    if (!wrapped) {
      const pauseReads = lengthMutators.has(method)
      wrapped = function (this: unknown, ...args: unknown[]) {
        let result: unknown
        batch(() => {
          if (pauseReads) pausedTracking++
          try { result = Reflect.apply(method, this, args) }
          finally { if (pauseReads) pausedTracking-- }
        })
        return result
      }
      batchedMethods.set(method, wrapped)
    }
    return wrapped
  }

  function createCollectionProxy<T extends object>(target: T): T {
    const isMap = target instanceof Map || target instanceof WeakMap
    const isWeak = target instanceof WeakMap || target instanceof WeakSet
    const iterateKey = Symbol('iterate')
    const mapKeysKey = Symbol('map keys')
    const deps = new Map<unknown, ReturnType<typeof createDependency>>()

    function trackCol(key: unknown, opType: string = 'get') {
      if (!isTracking()) return
      let dep = deps.get(key)
      if (!dep) deps.set(key, dep = createDependency())
      dep.track({ target, type: opType, key: key === iterateKey ? keys : key })
    }

    function notifyCol(key: unknown) {
      deps.get(key)?.notify()
    }

    function warnIdentityCollision(key: unknown) {
      console.warn(
        `Reactive ${isMap ? 'Map' : 'Set'} contains both the raw and reactive versions of the same object${isMap ? ' as keys' : ''}: ${String(key)}`,
      )
    }

    function wrapIterator(rawIter: any, isEntries: boolean) {
      const wrapped = Object.create(Object.getPrototypeOf(rawIter))
      wrapped[Symbol.iterator] = () => wrapped
      wrapped.next = () => {
        const { value, done } = rawIter.next()
        if (done) return { value, done }
        if (isEntries) {
          return { value: [wrapChild(value[0]), wrapChild(value[1])], done }
        }
        return { value: wrapChild(value), done }
      }
      return wrapped
    }

    const proxy = new Proxy(target, {
      get(obj: any, key, receiver) {
        if (key === '__v_isReactive') return true
        if (key === '__v_isReadonly') return false
        if (key === '__v_isShallow') return isShallow
        if (key === '__v_raw') {
          return receiver === proxy || (Object.getPrototypeOf(obj) === Object.getPrototypeOf(receiver) && receiver !== obj)
            ? obj
            : undefined
        }

        if (key === 'size' && !isWeak) {
          trackCol(iterateKey)
          return Reflect.get(obj, 'size', obj)
        }

        if (key === 'get' && isMap) {
          return (k: unknown) => {
            const rawKey = unwrapRaw(k)
            if (k !== rawKey) trackCol(k)
            trackCol(rawKey)
            if (k === rawKey) {
              return wrapChild(obj.get(k))
            }
            const res = obj.has(k) ? obj.get(k) : obj.get(rawKey)
            return wrapChild(res)
          }
        }

        if (key === 'has') {
          return (k: unknown) => {
            const rawKey = unwrapRaw(k)
            if (k !== rawKey) trackCol(k)
            trackCol(rawKey)
            if (k === rawKey) return obj.has(k)
            return obj.has(k) || obj.has(rawKey)
          }
        }

        if (key === 'set' && isMap) {
          return (k: unknown, v: unknown) => {
            const rawKey = unwrapRaw(k)
            const storedVal = toStored(v)
            const hadKey = obj.has(k)
            const hadRawKey = k !== rawKey && obj.has(rawKey)
            if (hadKey && hadRawKey) warnIdentityCollision(k)
            const targetKey = hadKey ? k : rawKey
            const had = hadKey || hadRawKey
            const oldVal = had ? obj.get(targetKey) : undefined
            obj.set(targetKey, storedVal)
            if (!had) {
              batch(() => {
                notifyCol(rawKey)
                if (k !== rawKey) notifyCol(k)
                if (!isWeak) {
                  notifyCol(iterateKey)
                  notifyCol(mapKeysKey)
                }
              })
            }
            else if (!Object.is(storedVal, oldVal)) {
              batch(() => {
                notifyCol(rawKey)
                if (k !== rawKey) notifyCol(k)
                if (!isWeak) notifyCol(iterateKey)
              })
            }
            return proxy
          }
        }

        if (key === 'add' && !isMap) {
          return (v: unknown) => {
            const rawCheck = unwrapRaw(v)
            const storedVal = toStored(v)
            const hadKey = obj.has(v)
            const hadRaw = v !== rawCheck && obj.has(rawCheck)
            if (hadKey && hadRaw) warnIdentityCollision(v)
            if (!hadKey && !hadRaw) {
              obj.add(storedVal)
              batch(() => {
                notifyCol(rawCheck)
                if (v !== rawCheck) notifyCol(v)
                if (!isWeak) notifyCol(iterateKey)
              })
            }
            return proxy
          }
        }

        if (key === 'delete') {
          return (k: unknown) => {
            const rawKey = unwrapRaw(k)
            const hadKey = obj.has(k)
            const hadRawKey = k !== rawKey && obj.has(rawKey)
            if (hadKey && hadRawKey) warnIdentityCollision(k)
            const res = k === rawKey ? obj.delete(k) : (obj.delete(k) || obj.delete(rawKey))
            if (res) {
              batch(() => {
                notifyCol(rawKey)
                if (k !== rawKey) notifyCol(k)
                if (!isWeak) {
                  notifyCol(iterateKey)
                  if (isMap) notifyCol(mapKeysKey)
                }
              })
            }
            return res
          }
        }

        if (key === 'clear' && !isWeak) {
          return () => {
            const hadItems = obj.size !== 0
            const keysToNotify = hadItems ? Array.from(obj.keys()) : []
            const res = obj.clear()
            if (hadItems) {
              batch(() => {
                for (const k of keysToNotify) {
                  notifyCol(k)
                  const rk = unwrapRaw(k)
                  if (rk !== k) notifyCol(rk)
                }
                notifyCol(iterateKey)
                if (isMap) notifyCol(mapKeysKey)
              })
            }
            return res
          }
        }

        if (key === 'forEach' && !isWeak) {
          return (cb: Function, thisArg?: unknown) => {
            trackCol(iterateKey)
            return obj.forEach((v: unknown, k: unknown) => {
              cb.call(thisArg, wrapChild(v), wrapChild(k), proxy)
            })
          }
        }

        if (!isWeak && (key === 'keys' || key === 'values' || key === 'entries' || key === Symbol.iterator)) {
          return () => {
            trackCol(key === 'keys' && isMap ? mapKeysKey : iterateKey)
            const rawIter = obj[key]()
            const isEntries = key === 'entries' || (key === Symbol.iterator && isMap)
            return wrapIterator(rawIter, isEntries)
          }
        }

        const val = Reflect.get(obj, key, obj)
        return typeof val === 'function' ? val.bind(obj) : val
      },
    })

    proxies.set(target, proxy)
    proxies.set(proxy, proxy)
    return proxy
  }

  function reactive<T>(target: T): T {
    if (!canWrap(target)) return target
    if ((target as Record<string, unknown>).__v_isReadonly) return target
    // Do not re-wrap a shallow reactive proxy when deep reactive() is called on it (and vice versa)
    if ((target as Record<string, unknown>).__v_isReactive && Boolean((target as Record<string, unknown>).__v_isShallow) === isShallow) {
      return target
    }
    const existing = proxies.get(target)
    if (existing) return existing as T

    if (target instanceof Map || target instanceof Set || target instanceof WeakMap || target instanceof WeakSet) {
      return createCollectionProxy(target)
    }

    const values = new Map<PropertyKey, ReturnType<typeof createDependency>>()
    const presence = new Map<PropertyKey, ReturnType<typeof createDependency>>()
    const raw: object = target
    const array = Array.isArray(target) ? target : undefined
    const isTargetRef = Boolean((target as Record<string, unknown>).__v_isRef)
    let setting: PropertyKey | undefined

    function track(dependencies: typeof values, key: PropertyKey, opType: string = 'get') {
      if (pausedTracking > 0 || !isTracking()) return
      let dependency = dependencies.get(key)
      if (!dependency) dependencies.set(key, dependency = createDependency())
      dependency.track({ target: raw, type: opType, key })
    }

    function removedIndex(key: PropertyKey, length: number, oldLength: number) {
      if (typeof key !== 'string') return false
      const index = Number(key)
      return index >= length && index < oldLength && Number.isInteger(index) && String(index) === key
    }

    function mutate(key: PropertyKey, update: () => boolean, observeSetter = false, requestedLength?: unknown): boolean {
      const before = Reflect.getOwnPropertyDescriptor(raw, key)
      const had = Reflect.has(raw, key)
      const hadOwn = Object.hasOwn(raw, key)
      const oldLength = array?.length
      // Length writes can delete own slots without going through a proxy trap.
      // A native push's final length write cannot shrink the array.
      const slots = key === 'length' && oldLength !== undefined
        && (typeof requestedLength !== 'number' || requestedLength < oldLength)
        ? (requestedLength === oldLength - 1
            ? [String(requestedLength)]
            : values.has(keys) ? Reflect.ownKeys(raw) : [...new Set([...values.keys(), ...presence.keys()])])
            .filter(index => removedIndex(index, 0, oldLength) && Object.hasOwn(raw, index))
        : []
      let applied = false
      batch(() => {
        try { applied = update() }
        finally {
          const after = Reflect.getOwnPropertyDescriptor(raw, key)
          const length = array?.length
          const wasLocked = before?.configurable === false && before.writable === false
          const locked = after?.configurable === false && after.writable === false
          const beforeVal = isShallow ? before?.value : unwrapRaw(before?.value)
          const afterVal = isShallow ? after?.value : unwrapRaw(after?.value)
          if (!!before !== !!after
            || !Object.is(beforeVal, afterVal)
            || before?.get !== after?.get
            || (wasLocked !== locked && canWrap(after?.value))
            || (applied && observeSetter && (!!after?.set || !after))) {
            const triggerInfo = before && !after
              ? { target: raw, type: 'delete', key, oldValue: beforeVal }
              : !before && after
                  ? { target: raw, type: 'add', key, newValue: afterVal }
                  : { target: raw, type: 'set', key, oldValue: beforeVal, newValue: afterVal }
            values.get(key)?.notify(triggerInfo)
          }
          if (had !== Reflect.has(raw, key) || hadOwn !== Object.hasOwn(raw, key)) presence.get(key)?.notify()
          if (length !== oldLength && key !== 'length') values.get('length')?.notify()
          let shapeChanged = !!before !== !!after || before?.enumerable !== after?.enumerable
          if (length !== undefined && oldLength !== undefined && length < oldLength) {
            for (const index of slots) {
              if (!removedIndex(index, length, oldLength)) continue
              shapeChanged = true
              values.get(index)?.notify()
              if (!Reflect.has(raw, index)) presence.get(index)?.notify()
            }
          }
          if (shapeChanged) values.get(keys)?.notify()
        }
      })
      return applied
    }

    const proxy = new Proxy(target, {
      get(obj, key, receiver) {
        if (key === '__v_isReactive') return true
        if (key === '__v_isReadonly') return false
        if (key === '__v_isShallow') return isShallow
        if (key === '__v_raw') {
          return receiver === proxy || (Object.getPrototypeOf(obj) === Object.getPrototypeOf(receiver) && receiver !== obj)
            ? obj
            : undefined
        }
        if (key === '__stx_trigger_key') {
          return (prop: PropertyKey) => { values.get(prop)?.notify() }
        }
        if (typeof key === 'symbol' && builtInSymbols.has(key)) {
          return Reflect.get(obj, key, receiver)
        }
        if (key === 'hasOwnProperty' && !Object.hasOwn(obj, 'hasOwnProperty')) {
          return (prop: unknown) => {
            const propKey = typeof prop === 'symbol' ? prop : String(prop)
            track(presence, propKey)
            return Object.prototype.hasOwnProperty.call(obj, propKey)
          }
        }
        if (array && identityMethodNames.has(key)) {
          const protoMethod = (Array.prototype as any)[key]
          const ownOrInherited = Reflect.get(obj, key, receiver)
          if (ownOrInherited === protoMethod || Object.hasOwn(obj, key)) {
            return function (this: unknown, ...args: unknown[]) {
              track(values, keys)
              track(values, 'length')
              const rawArr = unwrapRaw(this) as any
              for (let i = 0; i < rawArr.length; i++) {
                track(values, String(i))
              }
              const res = rawArr[key](...args)
              if (res === -1 || res === false) {
                const rawArg = unwrapRaw(args[0])
                if (rawArg !== args[0]) {
                  const nextArgs = args.slice()
                  nextArgs[0] = rawArg
                  return rawArr[key](...nextArgs)
                }
              }
              return res
            }
          }
        }
        track(values, key)
        const value = Reflect.get(obj, key, receiver)
        if (isLocked(obj, key)) return value
        if (array && typeof value === 'function' && value === mutators.get(key) && !Object.hasOwn(obj, key))
          return batchMethod(value)
        if (isShallow) return value
        // Preserve nested shallowReactive / readonly proxies intact
        if (value && typeof value === 'object' && ((value as Record<string, unknown>).__v_isShallow || (value as Record<string, unknown>).__v_isReadonly)) {
          // If it's a readonly Ref on a plain object, still unwrap .value
          if (!(value as Record<string, unknown>).__v_isRef) return value
        }
        // Unwrap nested refs on plain objects (not arrays, not ref objects themselves)
        if (value && typeof value === 'object' && (value as Record<string, unknown>).__v_isRef) {
          if (array && typeof key === 'string' && /^\d+$/.test(key)) return value
          if (!isTargetRef) return (value as unknown as { value: unknown }).value
        }
        return reactive(value)
      },
      has(obj, key) {
        track(presence, key, 'has')
        return Reflect.has(obj, key)
      },
      ownKeys(obj) {
        track(values, keys, 'iterate')
        return Reflect.ownKeys(obj)
      },
      set(obj, key, value, receiver) {
        // Ignore inherited prototype writes whose receiver is a different target (e.g. toRaw(child).prop = v)
        if (receiver !== proxy && unwrapRaw(receiver) !== obj) {
          return Reflect.set(obj, key, value, receiver)
        }
        const isNewValueRef = Boolean(value && typeof value === 'object' && (value as Record<string, unknown>).__v_isRef)
        const isArrayIndex = Boolean(array && typeof key === 'string' && /^\d+$/.test(key))
        // Unwrap ref assignment on plain objects and non-index array properties: `obj.a = 2` updates `a.value = 2`
        if (!isShallow && !isArrayIndex && !isTargetRef && !isNewValueRef) {
          const existingValue = Reflect.get(obj, key, obj)
          if (existingValue && typeof existingValue === 'object' && (existingValue as Record<string, unknown>).__v_isRef) {
            if ((existingValue as Record<string, unknown>).__v_isReadonly) {
              console.warn(`Set operation on key "${String(key)}" failed: target is readonly.`)
              return true
            }
            ;(existingValue as unknown as { value: unknown }).value = value
            return true
          }
        }
        const storedValue = toStored(value)
        return mutate(key, () => {
          const previous = setting
          setting = key
          try { return Reflect.set(obj, key, storedValue, receiver) }
          finally { setting = previous }
        }, true, storedValue)
      },
      defineProperty(obj, key, descriptor) {
        // A native set through the proxy receiver can reach this same trap.
        if (setting === key) return Reflect.defineProperty(obj, key, descriptor)
        return mutate(key, () => Reflect.defineProperty(obj, key, descriptor), false, descriptor.value)
      },
      deleteProperty(obj, key) {
        return mutate(key, () => Reflect.deleteProperty(obj, key))
      },
    })
    proxies.set(target, proxy)
    proxies.set(proxy, proxy)
    return proxy
  }

  return reactive
}
