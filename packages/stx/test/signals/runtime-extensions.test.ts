import { describe, expect, it } from 'bun:test'
import {
  generateSignalsRuntime,
  generateSignalsRuntimeExtension,
  hasRuntimeExtensionFeatures,
  withoutOptionalRuntimeExtensions,
  type SignalsRuntimeFeatures,
} from '../../src/signals'

function runScript(code: string): void {
  // eslint-disable-next-line no-new-func
  new Function(code)()
}

describe('optional data and overlay runtime extensions (#2316)', () => {
  it('shrinks the base runtime substantially when data and overlays are split out', () => {
    const full = generateSignalsRuntime({
      features: { devtools: false, hydrationAudit: false, hmr: false },
    })
    const baseFeatures = withoutOptionalRuntimeExtensions(
      { devtools: false, hydrationAudit: false, hmr: false },
      ['data', 'overlays'],
    )
    const base = generateSignalsRuntime({ features: baseFeatures })
    const dataExt = generateSignalsRuntimeExtension('data', {
      features: { devtools: false, hydrationAudit: false, hmr: false },
    })
    const overlaysExt = generateSignalsRuntimeExtension('overlays', {
      features: { devtools: false, hydrationAudit: false, hmr: false },
    })

    const fullGz = Bun.gzipSync(Buffer.from(full)).length
    const baseGz = Bun.gzipSync(Buffer.from(base)).length
    const dataGz = Bun.gzipSync(Buffer.from(dataExt)).length
    const overlaysGz = Bun.gzipSync(Buffer.from(overlaysExt)).length

    expect(hasRuntimeExtensionFeatures(baseFeatures, 'data')).toBe(false)
    expect(hasRuntimeExtensionFeatures(baseFeatures, 'overlays')).toBe(false)
    // Splitting both groups saves > 18 KB gzipped on the initial runtime.
    expect(fullGz - baseGz).toBeGreaterThan(18_000)
    expect(dataGz).toBeGreaterThan(5_000)
    expect(overlaysGz).toBeGreaterThan(3_000)
  })

  it('attaches synchronous data and overlay APIs onto a live lean base runtime idempotently', async () => {
    const prevStx = (window as any).stx
    const prevGlobals: Record<string, unknown> = {}
    const globalNames = [
      'state', 'derived', 'effect', 'batch', 'onMount', 'onDestroy',
      'useQuery', 'useMutation', 'useFetch', 'useAsyncData', 'clearServerData',
      'useStream', 'useEventSource', 'useWebSocket', 'keptState', 'cachedQuery',
      'toast', 'useToast', 'overlays', 'modal', 'drawer', 'stxAlert', 'stxConfirm',
    ]
    for (const name of globalNames)
      prevGlobals[name] = (window as any)[name]

    try {
      delete (window as any).stx
      for (const name of globalNames)
        delete (window as any)[name]

      const siteFeatures: SignalsRuntimeFeatures = {
        devtools: false,
        hydrationAudit: false,
        hmr: false,
      }
      const baseFeatures = withoutOptionalRuntimeExtensions(siteFeatures, ['data', 'overlays'])
      const baseCode = generateSignalsRuntime({ features: baseFeatures })
      const dataExt = generateSignalsRuntimeExtension('data', { features: siteFeatures })
      const overlaysExt = generateSignalsRuntimeExtension('overlays', { features: siteFeatures })

      // 1. Boot the lean base runtime — optional data/overlays APIs are absent.
      runScript(baseCode)
      const stx = (window as any).stx
      expect(typeof stx.state).toBe('function')
      expect(typeof stx.derived).toBe('function')
      expect(stx.useQuery).toBeUndefined()
      expect(stx.useFetch).toBeUndefined()
      expect(stx.overlays).toBeUndefined()
      expect(stx.modal).toBeUndefined()
      expect(stx.toast).toBeUndefined()
      expect(stx._extLoaded.data).toBeUndefined()
      expect(stx._extLoaded.overlays).toBeUndefined()

      // 2. Load the overlays extension — synchronous overlay/modal/toast/dialog APIs appear.
      runScript(overlaysExt)
      expect(stx._extLoaded.overlays).toBe(true)
      expect(typeof stx.overlays.open).toBe('function')
      expect(typeof stx.modal.open).toBe('function')
      expect(typeof stx.drawer.open).toBe('function')
      expect(typeof stx.useToast).toBe('function')
      expect(typeof stx.alert).toBe('function')
      expect(typeof stx.confirm).toBe('function')
      expect((window as any).overlays).toBe(stx.overlays)
      expect((window as any).modal).toBe(stx.modal)
      expect((window as any).useToast).toBe(stx.useToast)
      expect(typeof (window as any).stxAlert).toBe('function')
      expect(typeof (window as any).stxConfirm).toBe('function')

      // Loading again is a no-op and preserves identity.
      const overlaysRef = stx.overlays
      runScript(overlaysExt)
      expect(stx.overlays).toBe(overlaysRef)

      // 3. Load the data extension — synchronous data APIs attach and share reactive core.
      runScript(dataExt)
      expect(stx._extLoaded.data).toBe(true)
      expect(typeof stx.useQuery).toBe('function')
      expect(typeof stx.useMutation).toBe('function')
      expect(typeof stx.useFetch).toBe('function')
      expect(typeof stx.useAsyncData).toBe('function')
      expect(typeof stx.configureFetch).toBe('function')
      expect(typeof stx.useOptimistic).toBe('function')
      expect(typeof stx.keptState).toBe('function')
      expect((window as any).useQuery).toBe(stx.useQuery)
      expect((window as any).useFetch).toBe(stx.useFetch)

      // Exercise useOptimistic and useFetch(immediate: false) to prove core reactivity integration.
      const count = stx.state(10)
      const [optimistic, addOptimistic] = stx.useOptimistic(count, (cur: number, delta: number) => cur + delta)
      expect(optimistic()).toBe(10)
      const settle = addOptimistic(5)
      expect(optimistic()).toBe(15)
      settle(() => count.set(15))
      expect(optimistic()).toBe(15)

      const deferred = stx.useFetch('/api/test', { immediate: false, initialData: { ok: true } })
      expect(deferred.loading()).toBe(false)
      expect(deferred.data()).toEqual({ ok: true })

      // Idempotent reload keeps the same function identity.
      const useQueryRef = stx.useQuery
      runScript(dataExt)
      expect(stx.useQuery).toBe(useQueryRef)
    }
    finally {
      ;(window as any).stx = prevStx
      for (const name of globalNames) {
        if (prevGlobals[name] === undefined) delete (window as any)[name]
        else (window as any)[name] = prevGlobals[name]
      }
    }
  })

  it('returns an empty string when a feature set uses none of an extension group', () => {
    const bare = withoutOptionalRuntimeExtensions({}, ['data', 'overlays'])
    expect(generateSignalsRuntimeExtension('data', { features: bare })).toBe('')
    expect(generateSignalsRuntimeExtension('overlays', { features: bare })).toBe('')
  })
})
