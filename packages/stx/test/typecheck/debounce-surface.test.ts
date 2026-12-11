import { afterAll, expect, it } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDir } from '../../src/temp-dir'
import { typecheckStxFiles } from '../../src/typecheck'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'

allowForATypeScriptProgram()

const directory = createTempDir('stx-debounce-')
afterAll(() => rm(directory, { recursive: true, force: true }))

it('types the browser debounce controls and preserves callback arguments', async () => {
  const file = join(directory, 'debounce.stx')
  await Bun.write(file, `<script client>
const search = useDebounce((term: string) => term.length, 250)
const pending: boolean = search.pending()
const scheduled: void = search('bakery')
search.cancel()
search.flush()
const refresh = useDebounceFn(() => {})
refresh.cancel()
// @ts-expect-error The callback accepts only strings.
search(123)
</script>
<main>{{ pending }}</main>`)

  const result = await typecheckStxFiles([file])
  expect(result.diagnostics).toEqual([])
})
