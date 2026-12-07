/**
 * Browser-safe Native Power & Thermal State (`craft.power`).
 *
 * Unlike `power.ts` / `power-native.ts` (which use host `bun:ffi` IOKit
 * assertions), this module talks only to `window.craft.power` so it bundles
 * cleanly under `@stacksjs/desktop/browser`.
 */
import { hasBridge } from './_bridge'

export type PowerThermalState = 'nominal' | 'fair' | 'serious' | 'critical' | ''

export interface PowerStateSnapshot {
  thermalState: PowerThermalState
  lowPowerMode: boolean
}

interface CraftPowerBridge {
  thermalState?: () => Promise<string>
  isLowPowerMode?: () => Promise<boolean>
}

function bridge(): CraftPowerBridge | null {
  if (!hasBridge('power')) return null
  return (window.craft as unknown as { power: CraftPowerBridge }).power
}

function normalizeThermal(raw: unknown): PowerThermalState {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (value === 'nominal' || value === 'fair' || value === 'serious' || value === 'critical')
    return value
  return ''
}

export interface PowerStateAPI {
  readonly available: boolean
  thermalState: () => Promise<PowerThermalState>
  isLowPowerMode: () => Promise<boolean>
  get: () => Promise<PowerStateSnapshot>
}

export const powerState: PowerStateAPI = {
  get available(): boolean {
    return bridge() !== null
  },
  async thermalState(): Promise<PowerThermalState> {
    const fn = bridge()?.thermalState
    if (typeof fn !== 'function') return ''
    try { return normalizeThermal(await fn()) }
    catch { return '' }
  },
  async isLowPowerMode(): Promise<boolean> {
    const fn = bridge()?.isLowPowerMode
    if (typeof fn !== 'function') return false
    try { return Boolean(await fn()) }
    catch { return false }
  },
  async get(): Promise<PowerStateSnapshot> {
    const [thermal, lowPower] = await Promise.all([
      powerState.thermalState(),
      powerState.isLowPowerMode(),
    ])
    return { thermalState: thermal, lowPowerMode: lowPower }
  },
}
