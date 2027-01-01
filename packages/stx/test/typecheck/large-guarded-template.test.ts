/**
 * Regression tests for stacksjs/stx#2407:
 * every template statement carries its own `@if` guards, and TypeScript walks
 * back through each earlier branch to narrow a reference. With all of a large
 * template in one wrapper function that walk passed the checker's depth limit:
 * TS2563 at the reference, and control flow analysis switched off for the rest
 * of the run, so typed code in other files came back as implicit `any`.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { buildVirtualTypeScript, TEMPLATE_CHUNK } from '../../src/stx-virtual-ts'
import { createTempDir } from '../../src/temp-dir'
import { typecheckStxFiles } from '../../src/typecheck'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'

allowForATypeScriptProgram()

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function guardedPage(rows: number): string {
  const markup = Array.from({ length: rows }, (_, index) =>
    `@if(open)\n<p>{{ current?.name }} ${index}</p>\n@endif`).join('\n')
  return `<script client>
const open = Math.random() > 0.5
let current: { name: string } | null = null
function pick(row: { name: string }) { current = row }
</script>
${markup}
<button @click="pick({ name: 'first' })">Pick</button>
`
}

describe('large guarded templates (#2407)', () => {
  it('checks 700 guarded expressions without TS2563', async () => {
    const dir = createTempDir('stx-large-guarded-template-')
    dirs.push(dir)
    const page = join(dir, 'page.stx')
    await Bun.write(page, guardedPage(700))

    const result = await typecheckStxFiles([page], {})

    expect(result.failure).toBeUndefined()
    expect(result.diagnostics.map(d => `${d.code} ${d.message}`)).toEqual([])
  })

  it('still reports a real error in a large guarded template', async () => {
    const dir = createTempDir('stx-large-guarded-template-')
    dirs.push(dir)
    const page = join(dir, 'page.stx')
    await Bun.write(page, guardedPage(700).replace('{{ current?.name }} 650', '{{ current?.nmae }} 650'))

    const result = await typecheckStxFiles([page], {})

    expect(result.failure).toBeUndefined()
    const diags = result.diagnostics.filter(d => d.file === page)
    expect(diags).toHaveLength(1)
    expect(diags[0]!.message).toContain('nmae')
    expect(diags[0]!.line).toBe(6 + 650 * 3 + 1)
  })

  it('splits a large template into wrappers of at most TEMPLATE_CHUNK statements', () => {
    const wrapperOpen = ';((current: __StxT_current, open: __StxT_open, pick: __StxT_pick) => {'
    const bodies = (text: string) => text.split(wrapperOpen).slice(1).map(body =>
      body.split('\n}); ')[0]!.split('\n').filter(line => line.trim().length > 0 && line.trim() !== '});').length)

    const large = bodies(buildVirtualTypeScript(guardedPage(700)).text)
    expect(large.length).toBeGreaterThan(1)
    expect(Math.max(...large)).toBeLessThanOrEqual(TEMPLATE_CHUNK)

    // Under the limit the template stays in the single wrapper it always had.
    expect(bodies(buildVirtualTypeScript(guardedPage(10)).text)).toHaveLength(1)
  })
})
