import { afterEach, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { buildComponentLibrary as sourceBuild } from '../../src/component-library'
import { createTempDir } from '../../src/temp-dir'
import { exerciseMethodScope, methodScopeExpected, methodScopeSource } from '../../test-utils/component-method-scope'
import { runInstalledTypeScript, TYPESCRIPT_INTEGRATION_BUDGET_MS } from '../../test-utils/typescript-compiler'

const buildComponentLibrary = process.env.STX_LIBRARY_DIST ? (await import('../../dist/component-library.js')).buildComponentLibrary : sourceBuild
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function buildAliasedMethodLibrary(prefix: string, bundle: boolean): Promise<{ root: string, outputDir: string }> {
  // Exercise canonical scratch identities even when the supplied root is an alias.
  const parent = createTempDir('stx-method-parent-')
  roots.push(parent)
  const target = join(parent, 'target')
  const alias = join(parent, 'alias')
  await mkdir(target)
  await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const root = createTempDir('stx-method-scope-', alias)
  const inputDir = join(root, 'source')
  const outputDir = join(root, 'dist')
  await Bun.write(join(inputDir, 'Probe.stx'), methodScopeSource)
  await buildComponentLibrary({ inputDir, outputDir, prefix, bundle, progressive: false })
  await rm(inputDir, { recursive: true })
  return { root, outputDir }
}

// Compile and call actual emitted elements. This catches stale prop closures and
// render reentry; the companion Chrome test adds native loading and strict CSP.
for (const bundle of [false, true]) test(`public helpers use current props during ${bundle ? 'standalone' : 'ESM'} renders and pending updates`, async () => {
  const prefix = bundle ? 'method-bundle' : 'method-esm'
  const { outputDir } = await buildAliasedMethodLibrary(prefix, bundle)
  await import(join(outputDir, bundle ? 'bundle.js' : 'index.js'))
  expect(await exerciseMethodScope(`${prefix}-probe`)).toEqual(methodScopeExpected)
})

// Separate compiler subprocess qualification from the runtime unit budget (#2315).
test('emitted ESM declarations satisfy strict TypeScript without package discovery', async () => {
  const { root } = await buildAliasedMethodLibrary('method-esm-types', false)
  await Bun.write(join(root, 'consumer.ts'), `import { Probe } from './dist/method-esm-types-probe.js'
const element = new Probe()
element.value = 'pending'
const current: string = element.read()
const incremented: string = element.increment()
const later: Promise<string> = element.readLater()
const recursed: string = element.recurse(4)
// @ts-expect-error Public prop remains a string.
element.value = 1
// @ts-expect-error Public helper keeps its required string argument.
element.label(1)
void [current, incremented, later, recursed]
`)
  await Bun.write(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      noEmit: true,
      strict: true,
      skipLibCheck: false,
      target: 'esnext',
      lib: ['esnext', 'dom'],
      module: 'esnext',
      moduleResolution: 'bundler',
      types: [],
    },
    files: ['consumer.ts'],
  }))
  const { code, output, command } = await runInstalledTypeScript(
    ['-p', join(root, 'tsconfig.json'), '--pretty', 'false'],
    { fromUrl: import.meta.url },
  )
  expect(command[0]).not.toBe('bunx')
  expect(command.slice(0, 2)).not.toEqual(['bun', 'x'])
  expect(existsSync(command.at(-1)!)).toBe(true)
  expect(code, output).toBe(0)
}, TYPESCRIPT_INTEGRATION_BUDGET_MS)
