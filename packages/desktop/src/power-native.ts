import type { CaffeinateOptions } from './power'

/** Native battery and AC power snapshot read directly from macOS IOKit. */
export interface HostBatterySnapshot {
  /** True when the machine has an internal battery (false on desktop Macs). */
  hasBattery: boolean
  /** Charge percentage 0..100, or null when no battery is present. */
  level: number | null
  /** True when currently plugged into AC power. */
  pluggedIn: boolean
  /** True when actively charging. */
  charging: boolean
  /** Estimated minutes remaining (to empty on battery, or to full when charging), or null if unknown. */
  timeRemainingMinutes: number | null
  state: 'charging' | 'charged' | 'unplugged' | 'noBattery'
}

const NO_BATTERY: HostBatterySnapshot = {
  hasBattery: false,
  level: null,
  pluggedIn: true,
  charging: false,
  timeRemainingMinutes: null,
  state: 'noBattery',
}

interface BatteryFfiHandles {
  ptr: typeof import('bun:ffi')['ptr']
  cf: {
    symbols: {
      CFStringCreateWithCString: (alloc: null, cstr: ReturnType<typeof import('bun:ffi')['ptr']>, encoding: number) => number | bigint | null
      CFStringGetCString: (str: number | bigint, buf: ReturnType<typeof import('bun:ffi')['ptr']>, bufSize: number, encoding: number) => boolean
      CFRelease: (obj: number | bigint) => void
      CFArrayGetCount: (arr: number | bigint) => number | bigint
      CFArrayGetValueAtIndex: (arr: number | bigint, idx: number) => number | bigint | null
      CFDictionaryGetValue: (dict: number | bigint, key: number | bigint) => number | bigint | null
      CFNumberGetValue: (num: number | bigint, type: number, out: ReturnType<typeof import('bun:ffi')['ptr']>) => boolean
      CFBooleanGetValue: (val: number | bigint) => boolean
      CFGetTypeID: (val: number | bigint) => number | bigint
      CFNumberGetTypeID: () => number | bigint
      CFBooleanGetTypeID: () => number | bigint
      CFStringGetTypeID: () => number | bigint
    }
  }
  io: {
    symbols: {
      IOPSCopyPowerSourcesInfo: () => number | bigint | null
      IOPSCopyPowerSourcesList: (blob: number | bigint) => number | bigint | null
      IOPSGetPowerSourceDescription: (blob: number | bigint, ps: number | bigint) => number | bigint | null
    }
  }
}

let cachedBatteryFfi: BatteryFfiHandles | null | undefined

function getBatteryFfi(): BatteryFfiHandles | null {
  if (cachedBatteryFfi !== undefined) return cachedBatteryFfi
  if (typeof process === 'undefined' || process.platform !== 'darwin') {
    cachedBatteryFfi = null
    return null
  }
  try {
    const { dlopen, ptr } = require('bun:ffi') as typeof import('bun:ffi')
    const cf = dlopen('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation', {
      CFStringCreateWithCString: { args: ['ptr', 'ptr', 'u32'], returns: 'ptr' },
      CFStringGetCString: { args: ['ptr', 'ptr', 'i64', 'u32'], returns: 'bool' },
      CFRelease: { args: ['ptr'], returns: 'void' },
      CFArrayGetCount: { args: ['ptr'], returns: 'i64' },
      CFArrayGetValueAtIndex: { args: ['ptr', 'i64'], returns: 'ptr' },
      CFDictionaryGetValue: { args: ['ptr', 'ptr'], returns: 'ptr' },
      CFNumberGetValue: { args: ['ptr', 'i64', 'ptr'], returns: 'bool' },
      CFBooleanGetValue: { args: ['ptr'], returns: 'bool' },
      CFGetTypeID: { args: ['ptr'], returns: 'u64' },
      CFNumberGetTypeID: { args: [], returns: 'u64' },
      CFBooleanGetTypeID: { args: [], returns: 'u64' },
      CFStringGetTypeID: { args: [], returns: 'u64' },
    }) as unknown as BatteryFfiHandles['cf']
    const io = dlopen('/System/Library/Frameworks/IOKit.framework/IOKit', {
      IOPSCopyPowerSourcesInfo: { args: [], returns: 'ptr' },
      IOPSCopyPowerSourcesList: { args: ['ptr'], returns: 'ptr' },
      IOPSGetPowerSourceDescription: { args: ['ptr', 'ptr'], returns: 'ptr' },
    }) as unknown as BatteryFfiHandles['io']
    cachedBatteryFfi = { ptr, cf, io }
    return cachedBatteryFfi
  }
  catch {
    cachedBatteryFfi = null
    return null
  }
}

/**
 * Read current battery and AC power state directly from macOS IOKit in the host
 * process. Works inside the App Sandbox and while any UI window is hidden.
 */
export function getHostBatteryInfo(): HostBatterySnapshot {
  const handles = getBatteryFfi()
  if (!handles) return { ...NO_BATTERY }

  const { ptr, cf, io } = handles
  const UTF8 = 0x08000100
  const K_CF_NUMBER_SINT32 = 3

  const info = io.symbols.IOPSCopyPowerSourcesInfo()
  if (!info) return { ...NO_BATTERY }

  try {
    const list = io.symbols.IOPSCopyPowerSourcesList(info)
    if (!list) return { ...NO_BATTERY }

    try {
      const count = Number(cf.symbols.CFArrayGetCount(list))
      const numberType = cf.symbols.CFNumberGetTypeID()
      const boolType = cf.symbols.CFBooleanGetTypeID()
      const stringType = cf.symbols.CFStringGetTypeID()

      const withKey = <T>(key: string, fn: (cfKey: number | bigint) => T): T => {
        const bytes = Buffer.from(`${key}\0`)
        const cfKey = cf.symbols.CFStringCreateWithCString(null, ptr(bytes), UTF8)
        if (!cfKey) throw new Error('Could not create CFString key')
        try {
          return fn(cfKey)
        }
        finally {
          cf.symbols.CFRelease(cfKey)
        }
      }

      const readInt = (dict: number | bigint, key: string): number | null => withKey(key, (cfKey) => {
        const val = cf.symbols.CFDictionaryGetValue(dict, cfKey)
        if (!val || cf.symbols.CFGetTypeID(val) !== numberType) return null
        const out = new Int32Array(1)
        return cf.symbols.CFNumberGetValue(val, K_CF_NUMBER_SINT32, ptr(out)) ? out[0]! : null
      })

      const readBool = (dict: number | bigint, key: string): boolean | null => withKey(key, (cfKey) => {
        const val = cf.symbols.CFDictionaryGetValue(dict, cfKey)
        if (!val || cf.symbols.CFGetTypeID(val) !== boolType) return null
        return Boolean(cf.symbols.CFBooleanGetValue(val))
      })

      const readString = (dict: number | bigint, key: string): string | null => withKey(key, (cfKey) => {
        const val = cf.symbols.CFDictionaryGetValue(dict, cfKey)
        if (!val || cf.symbols.CFGetTypeID(val) !== stringType) return null
        const buf = Buffer.alloc(128)
        if (!cf.symbols.CFStringGetCString(val, ptr(buf), buf.length, UTF8)) return null
        const end = buf.indexOf(0)
        return buf.subarray(0, end === -1 ? buf.length : end).toString('utf8')
      })

      for (let i = 0; i < count; i++) {
        const ps = cf.symbols.CFArrayGetValueAtIndex(list, i)
        if (!ps) continue
        const desc = io.symbols.IOPSGetPowerSourceDescription(info, ps)
        if (!desc) continue

        const current = readInt(desc, 'Current Capacity')
        const max = readInt(desc, 'Max Capacity') ?? 100
        if (current === null || max <= 0) continue

        const level = Math.min(100, Math.max(0, Math.round((current / max) * 100)))
        const charging = readBool(desc, 'Is Charging') ?? false
        const charged = readBool(desc, 'Is Charged') ?? false
        const powerSource = readString(desc, 'Power Source State') ?? ''
        const pluggedIn = powerSource === 'AC Power'
        const rawRemaining = charging
          ? readInt(desc, 'Time to Full Charge')
          : !pluggedIn
          ? readInt(desc, 'Time to Empty')
          : null
        const timeRemainingMinutes = rawRemaining !== null && rawRemaining >= 0 ? rawRemaining : null
        const state: HostBatterySnapshot['state'] = charging
          ? 'charging'
          : pluggedIn && (charged || level >= 99)
          ? 'charged'
          : pluggedIn
          ? 'charging'
          : 'unplugged'

        return {
          hasBattery: true,
          level,
          pluggedIn,
          charging,
          timeRemainingMinutes,
          state,
        }
      }

      return { ...NO_BATTERY }
    }
    finally {
      cf.symbols.CFRelease(list)
    }
  }
  catch {
    return { ...NO_BATTERY }
  }
  finally {
    cf.symbols.CFRelease(info)
  }
}

/** Acquire native assertions in the host process, independent of popup visibility. */
export function createPowerAssertion(options: CaffeinateOptions): () => void {
  if (typeof process === 'undefined' || process.platform !== 'darwin')
    throw new Error('Caffeinate requires macOS')

  // Load lazily: importing desktop APIs on other platforms must remain safe.
  const { dlopen, ptr } = require('bun:ffi') as typeof import('bun:ffi')
  const cf = dlopen('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation', {
    CFStringCreateWithCString: { args: ['ptr', 'ptr', 'u32'], returns: 'ptr' },
    CFRelease: { args: ['ptr'], returns: 'void' },
  })
  const io = dlopen('/System/Library/Frameworks/IOKit.framework/IOKit', {
    IOPMAssertionCreateWithName: { args: ['ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
    IOPMAssertionRelease: { args: ['u32'], returns: 'i32' },
    IOPMAssertionDeclareUserActivity: { args: ['ptr', 'u32', 'ptr'], returns: 'i32' },
  })
  const ids: number[] = []
  let closed = false
  function release() {
    if (closed) return
    closed = true
    for (const id of ids) io.symbols.IOPMAssertionRelease(id)
    io.close()
    cf.close()
  }
  function string(value: string) {
    const bytes = Buffer.from(`${value}\0`)
    const result = cf.symbols.CFStringCreateWithCString(null, ptr(bytes), 0x08000100)
    if (!result) throw new Error('Could not create power assertion name')
    return result
  }
  try {
    const types = [
      [options.preventDisplaySleep ?? true, 'PreventUserIdleDisplaySleep'],
      [options.preventIdleSleep ?? true, 'PreventUserIdleSystemSleep'],
      [options.preventSystemSleep ?? true, 'PreventSystemSleep'],
      [options.preventDiskSleep ?? false, 'PreventDiskIdle'],
    ] as const
    for (const [enabled, type] of types) {
      if (!enabled) continue
      const name = string(options.reason || 'stx: keeping your Mac awake')
      const assertionType = string(type)
      const id = new Uint32Array(1)
      try {
        const result = io.symbols.IOPMAssertionCreateWithName(assertionType, 255, name, ptr(id))
        if (result !== 0) throw new Error(`Could not acquire ${type} (${result})`)
        ids.push(id[0])
      }
      finally {
        cf.symbols.CFRelease(name)
        cf.symbols.CFRelease(assertionType)
      }
    }
    if (!ids.length) throw new Error('At least one sleep prevention option must be enabled')
    if (options.assertUserActivity ?? true) {
      const name = string('stx: user activity')
      const id = new Uint32Array(1)
      try {
        const result = io.symbols.IOPMAssertionDeclareUserActivity(name, 0, ptr(id))
        if (result !== 0) throw new Error(`Could not declare user activity (${result})`)
        ids.push(id[0])
      }
      finally {
        cf.symbols.CFRelease(name)
      }
    }
    return release
  }
  catch (error) {
    release()
    throw error
  }
}
