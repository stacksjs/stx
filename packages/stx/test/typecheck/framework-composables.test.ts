/**
 * The framework composables a client script calls bare and the page build
 * delivers on demand (framework-composables.ts): `useClipboard`, `useShare`,
 * `useGeolocation` and the rest of `SERVER_ONLY_COMPOSABLES`.
 *
 * They are not on the client runtime, so `stx.d.ts` does not declare them,
 * and the checker reported a working `useClipboard()` as "Cannot find name.
 * Did you mean 'clipboard'?". They are declared from the same list the
 * runtime scans for, each typed from its own module.
 */
import { afterAll, expect, it } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDir } from '../../src/temp-dir'
import { findFrameworkComposablesIndex, frameworkComposableDeclarations, typecheckStxFiles } from '../../src/typecheck'
import { SERVER_ONLY_COMPOSABLES } from '../../src/unresolved-identifiers'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'

allowForATypeScriptProgram()

const directory = createTempDir('stx-framework-composables-')
afterAll(() => rm(directory, { recursive: true, force: true }))

it('types an on-demand composable a client script calls without an import', async () => {
  const file = join(directory, 'share.stx')
  await Bun.write(file, `<script client>
const clipboard = useClipboard()
const copied: Promise<boolean> = clipboard.copy('https://example.test')
// @ts-expect-error copy takes the text to copy.
clipboard.copy(42)
</script>
<button @click="clipboard.copy('x')">Copy</button>`)

  const result = await typecheckStxFiles([file])
  expect(result.failure).toBeUndefined()
  expect(result.diagnostics.filter(d => d.category === 'error')).toEqual([])
})

it('still reports a composable that does not exist', async () => {
  const file = join(directory, 'typo.stx')
  await Bun.write(file, `<script client>
const clipboard = useClipbored()
</script>`)

  const result = await typecheckStxFiles([file])
  expect(result.diagnostics.filter(d => d.category === 'error').map(d => d.message.split('.')[0]))
    .toEqual([`Cannot find name 'useClipbored'`])
})

it('declares every on-demand name from its module, minus the ones already taken', () => {
  const index = findFrameworkComposablesIndex()
  expect(index).not.toBeNull()
  const declarations = frameworkComposableDeclarations(new Set(['useShare']))
  for (const name of SERVER_ONLY_COMPOSABLES.filter(name => name !== 'useShare'))
    expect(declarations).toContain(`declare const ${name}: typeof import(${JSON.stringify(index)})[${JSON.stringify(name)}]`)
  expect(declarations).not.toContain('declare const useShare:')
})
