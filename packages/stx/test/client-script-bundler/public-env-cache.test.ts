/**
 * `import.meta.env.STX_PUBLIC_*` is written into a bundle when it is built, in
 * imported modules as well as the script itself. The cache key left it out, so
 * a value changed in `.env` kept being served as it was at the first build.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { bundleClientScript } from '../../src/client-script-bundler'
import { compileNativeBundle } from '../../src/native'
import { publicEnvFingerprint } from '../../src/public-env'

const KEY = 'STX_PUBLIC_CACHE_TEST'

describe('the public env in cached client bundles', () => {
  let root: string

  beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stx-public-env-')))
    await Bun.write(path.join(root, 'functions/key.ts'), `export const key = (): string => import.meta.env.${KEY} ?? 'unset'\n`)
  })

  afterEach(() => {
    delete process.env[KEY]
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('rebuilds a script whose helper reads a value that changed', async () => {
    const bundle = () => bundleClientScript(`import { key } from '../functions/key'\nconst shown = key()`, path.join(root, 'pages/index.stx'), { projectRoot: root, cacheDir: path.join(root, 'cache'), externalizeUserModules: false })
    process.env[KEY] = 'first-value'
    expect(await bundle()).toContain('first-value')
    process.env[KEY] = 'second-value'
    const second = await bundle()
    expect(second).toContain('second-value')
    expect(second).not.toContain('first-value')
    delete process.env[KEY]
    expect(await bundle()).not.toMatch(/first-value|second-value/)
    // Back to a value already built: that bundle is still the right one.
    process.env[KEY] = 'first-value'
    expect(await bundle()).toContain('first-value')
  })

  it('reaches a native screen, its imported helpers included', async () => {
    const screen = path.join(root, 'Key.stx')
    await Bun.write(screen, `<script client>
import { key } from './functions/key'
const own = import.meta.env.${KEY} ?? 'unset'
</script>
<div data-native="View"><span data-native="Text" :text="own + ' ' + key()"></span></div>
`)
    const compile = async () => (await compileNativeBundle({ screens: { Key: screen }, root })).code
    process.env[KEY] = 'native-first'
    expect((await compile()).match(/native-first/g)?.length).toBeGreaterThanOrEqual(2)
    process.env[KEY] = 'native-second'
    const second = await compile()
    expect(second).toContain('native-second')
    expect(second).not.toContain('native-first')
  })

  it('reaches the native app script', async () => {
    await Bun.write(path.join(root, 'Key.stx'), '<div data-native="View"></div>\n')
    await Bun.write(path.join(root, 'app.ts'), `import { key } from './functions/key'\nexport default () => { globalThis.started = key() }\n`)
    process.env[KEY] = 'for-the-app-script'
    const { code } = await compileNativeBundle({ screens: { Key: 'Key.stx' }, app: 'app.ts', root })
    expect(code).toContain('for-the-app-script')
    expect(code).not.toContain('import.meta')
  })

  it('fingerprints values, not the order they were set in', () => {
    process.env[KEY] = 'a'
    const a = publicEnvFingerprint()
    expect(publicEnvFingerprint()).toBe(a)
    process.env[KEY] = 'b'
    expect(publicEnvFingerprint()).not.toBe(a)
  })
})
