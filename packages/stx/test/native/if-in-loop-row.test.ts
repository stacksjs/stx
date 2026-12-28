import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'

const root = mkdtempSync(join(tmpdir(), 'stx-if-in-row-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const rows = (words: string) => `<View><View :for="row in rows()" :key="row.id">
@if (row.kind === 'a')
<Text>${words} first {{ row.id }}</Text>
@elseif (row.kind === "b")
<Text>${words} second {{ row.id }}</Text>
<Text>and more</Text>
@else
<Text>${words} other {{ row.id }}</Text>
@endif
</View></View>`
const script = `<script client>
const rows = state([{ id: 1, kind: 'a' }])
globalThis.probes = [...(globalThis.probes ?? []), rows]
</script>`

async function mount(source: string) {
  const { code } = await compileNativeScreen(source, { minify: false })
  const phone = mountNativeScreen(code)
  await phone.settle()
  return phone
}

describe('@if on a :for row in a native screen', () => {
  it('draws the one branch each row picks, and follows the row', async () => {
    const phone = await mount(script + rows('screen'))
    try {
      expect(phone.texts()).toEqual(['screen first 1'])
      phone.context.probes.at(-1).set([{ id: 1, kind: 'b' }, { id: 2, kind: 'a' }, { id: 3, kind: 'c' }])
      await phone.settle()
      expect(phone.texts()).toEqual(['screen second 1', 'and more', 'screen first 2', 'screen other 3'])
    }
    finally { phone.unmount() }
  }, 30_000)

  it('does the same inside a component', async () => {
    const file = join(root, 'Rows.stx')
    writeFileSync(file, script + rows('component'))
    const phone = await mount(`@import('Rows', '${file}')\n<View><Rows /></View>`)
    try {
      phone.context.probes.at(-1).set([{ id: 1, kind: 'c' }, { id: 2, kind: 'a' }])
      await phone.settle()
      expect(phone.texts()).toEqual(['component other 1', 'component first 2'])
    }
    finally { phone.unmount() }
  }, 30_000)
})
