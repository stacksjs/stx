/**
 * A client script may import a stylesheet: stx takes the import out and puts
 * the stylesheet on the page. The checker reported each one as TS2882 ("Cannot
 * find module or type declarations for side-effect import"), so a page using a
 * map library's stylesheet could never typecheck clean.
 */

import { afterAll, describe, expect, it } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { typecheckStxFiles } from '../../src/typecheck'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'
import { createTempDir } from '../../src/temp-dir'

allowForATypeScriptProgram()

const dir = createTempDir('stx-css-import-')

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('a stylesheet imported by a client script', () => {
  it('is not a type error, from a package or a relative path', async () => {
    const file = join(dir, 'map.stx')
    await Bun.write(join(dir, 'local.css'), '.x { color: red; }\n')
    await Bun.write(file, `<div>{{ label }}</div>
<script client>
  import 'map-kit/styles.css'
  import './local.css'
  const label = state('map')
</script>`)
    const result = await typecheckStxFiles([file], { templates: false })
    expect(result.diagnostics.map(d => `${d.code} ${d.message}`)).toEqual([])
  })

  it('still reports a real module that is missing', async () => {
    const file = join(dir, 'broken.stx')
    await Bun.write(file, `<script client>
  import { nothing } from 'not-a-real-module-anywhere'
  const label = state(nothing)
</script>`)
    const result = await typecheckStxFiles([file], { templates: false })
    expect(result.diagnostics.some(d => /not-a-real-module-anywhere/.test(d.message))).toBe(true)
  })
})
