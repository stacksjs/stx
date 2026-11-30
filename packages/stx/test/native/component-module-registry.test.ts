import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { compileNativeBundle, compileSharedScreenBundle } from '../../src/native/compiler/bundle'
import { mountNativeScreen } from '../../src/native/testing'
import { createTempDir } from '../../src/temp-dir'
import { rm } from 'node:fs/promises'

it.each([false, true])('embeds component helper modules once before native setup (minify=%s)', async (minify) => {
  const root = createTempDir('native-module-registry-')
  try {
    await Bun.write(join(root, 'stx.config.ts'), 'export default {}')
    await Bun.write(join(root, 'counter.ts'), 'let count = 0; export const next = () => ++count')
    await Bun.write(join(root, 'components/Probe.stx'), `<script client>
import { next } from '../counter'
const value = state(next())
</script><p x-text="value"></p>`)
    await Bun.write(join(root, 'Screen.stx'), '<div><Probe /><Probe /></div>')
    const result = await compileSharedScreenBundle(join(root, 'Screen.stx'), { root, minify })
    expect(result.dependencies).toContain(join(root, 'counter.ts'))
    const phone = mountNativeScreen(result.code)
    try {
      await phone.settle()
      expect(phone.texts()).toContain('1')
      expect(phone.texts()).toContain('2')
      expect(phone.mutationErrors).toEqual([])
    }
    finally { phone.unmount() }
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 30_000)

it('merges narrowed module exports across routed native screens sharing __stxModules', async () => {
  const root = createTempDir('native-routed-registry-')
  try {
    await Bun.write(join(root, 'stx.config.ts'), 'export default {}')
    await Bun.write(join(root, 'prefs.ts'), 'let value = "initial"; export const readPref = () => value; export const writePref = (next: string) => { value = next; return value }')
    await Bun.write(join(root, 'screens/home.stx'), `<script client>
import { readPref } from '../prefs'
const label = state(readPref())
</script><view><text :text="label()"></text></view>`)
    await Bun.write(join(root, 'screens/settings.stx'), `<script client>
import { readPref, writePref } from '../prefs'
const label = state(readPref())
const update = () => { label.set(writePref('updated')) }
</script><view><text :text="label()"></text><Button title="Save" testID="save" @click="update" /></view>`)

    const result = await compileNativeBundle({
      screens: { home: 'screens/home.stx', settings: 'screens/settings.stx' },
      routed: true,
      root,
      minify: true,
    })
    // Simulate a single shared JSC global across screens: home registers a
    // narrowed subset ({ readPref }) first, and settings must merge writePref
    // into the same __stxModules entry rather than skipping registration.
    const sharedModules: Record<string, Record<string, unknown>> = {}
    const home = mountNativeScreen(result.code, 'home', { globals: { __stxModules: sharedModules } })
    await home.settle()
    expect(home.texts()).toContain('initial')
    home.unmount()

    const settings = mountNativeScreen(result.code, 'settings', { globals: { __stxModules: sharedModules } })
    try {
      await settings.settle()
      expect(settings.texts()).toContain('initial')
      settings.press(settings.byTestID('save')!)
      await settings.settle()
      expect(settings.texts()).toContain('updated')
      expect(settings.mutationErrors).toEqual([])
    }
    finally { settings.unmount() }
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 30_000)
