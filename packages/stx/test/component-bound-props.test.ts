/**
 * `$bound`: the props a caller binds to its client state.
 *
 * `<LineChart :data="rows()" />` on a page whose rows are fetched in the
 * browser gives the component's server script no `data` at all, the same as
 * leaving the prop out. A component that can follow the binding in the browser
 * has to draw the containers its client script fills, so it needs to tell the
 * two apart: `$bound.includes('data')`.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { clearDevCaches } from '../src/caching'
import { defaultConfig } from '../src/config'
import { processDirectives } from '../src/process'
import { createTempDir } from '../src/temp-dir'

const made: string[] = []

afterEach(() => {
  clearDevCaches()
  for (const dir of made.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

async function render(component: string, page: string, dir = createTempDir('stx-bound-')): Promise<string> {
  made.push(dir)
  const componentsDir = path.join(dir, 'components')
  fs.mkdirSync(componentsDir, { recursive: true })
  fs.writeFileSync(path.join(componentsDir, 'Probe.stx'), component)
  const file = path.join(dir, 'page.stx')
  fs.writeFileSync(file, page)
  return processDirectives(page, { __filename: file, __dirname: dir }, file, { ...defaultConfig, componentsDir, cache: false } as any, new Set<string>())
}

const PROBE = `<script server>
export const bound = $bound.join(',') || 'none'
</script>
<p class="probe">{{ bound }}</p>`

describe('$bound', () => {
  it('lists the props bound to client state, and only those', async () => {
    const html = await render(PROBE, `<script client>
const rows = state([])
const busy = state(false)
</script>
<Probe :data="rows()" :loading="busy()" label="Static" :height="240" />`)
    expect(html).toMatch(/class="probe"[^>]*>data,loading<\/p>/)
  })

  it('is empty when every prop has a server value', async () => {
    const html = await render(PROBE, `<script server>
const rows = [1, 2]
</script>
<Probe :data="rows" label="Static" />`)
    expect(html).toMatch(/class="probe"[^>]*>none<\/p>/)
  })

  it('leaves out the structural bindings', async () => {
    const html = await render(PROBE, `<script client>
const open = state(true)
const rows = state([])
</script>
<Probe :if="open()" :data="rows()" />`)
    expect(html).toMatch(/class="probe"[^>]*>data<\/p>/)
  })

  it('keys a cached component, so a bound and a static render never share an entry', async () => {
    // The same page and instance, so the same scope id: only `$bound` differs.
    const cached = PROBE.replace('<script server>', '<script server cache>')
    const dir = createTempDir('stx-bound-')
    const script = `<script client>
const rows = state([])
</script>
`
    expect(await render(cached, `${script}<Probe label="a" />`, dir)).toMatch(/class="probe"[^>]*>none<\/p>/)
    expect(await render(cached, `${script}<Probe label="a" :data="rows()" />`, dir)).toMatch(/class="probe"[^>]*>data<\/p>/)
  })
})
