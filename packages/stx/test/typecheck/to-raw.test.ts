import { expect, it } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDir } from '../../src/temp-dir'
import { typecheckStxFiles } from '../../src/typecheck'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'

allowForATypeScriptProgram()

it('preserves toRaw types in ambient, imported and window APIs (#2313)', async () => {
  const root = createTempDir('stx-to-raw-types-')
  try {
    const file = join(root, 'page.stx')
    await Bun.write(file, `<script client>
import { toRaw as unwrap } from 'stx'
const ambient = toRaw(reactive({ count: 1 }))
const imported = unwrap(reactive({ count: 2 }))
const browser = window.stx.toRaw(reactive({ count: 3 }))
const counts: number[] = [ambient.count, imported.count, browser.count]
// @ts-expect-error The generic return must preserve count as a number, not any.
const badAmbient: string = ambient.count
// @ts-expect-error Imported toRaw preserves the same type.
const badImported: string = imported.count
// @ts-expect-error The window API preserves the same type.
const badBrowser: string = browser.count
</script>`)
    const result = await typecheckStxFiles([file], { templates: false })
    expect(result.diagnostics.map(d => `${d.code} ${d.message}`)).toEqual([])
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
