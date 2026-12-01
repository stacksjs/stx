import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { __setBuildIdForTest, BUILD_ID_META, buildIdFragment, getBuildId, injectBuildId } from '../../src/build-id'
import { detectBuildMode, validateComponentScripts } from '../../src/build-mode-detector'
import { collectRepeatedFlag } from '../../src/cli-flags'
import { clearOwnedRoutesCache, getOwnedRouteMatchers } from '../../src/owned-routes'
import { collectSlotScopes } from '../../src/slot-scopes'

describe('cli-flags edge cases', () => {
  it('collects space-separated and inline = values in order without consuming subsequent flags', () => {
    expect(collectRepeatedFlag([], '--lib')).toEqual([])
    expect(collectRepeatedFlag(['--lib', 'a.d.ts', '--other', 'x', '--lib=b.d.ts', '--lib', 'c.d.ts'], '--lib'))
      .toEqual(['a.d.ts', 'b.d.ts', 'c.d.ts'])
    // Missing value before another flag or at end of argv
    expect(collectRepeatedFlag(['--lib', '--verbose', '--lib=', '--lib'], '--lib')).toEqual([])
    // Preserves values with = inside them
    expect(collectRepeatedFlag(['--define=FOO=bar=baz'], '--define')).toEqual(['FOO=bar=baz'])
  })
})

describe('build-id edge cases', () => {
  const origBuildId = process.env.STX_BUILD_ID

  afterEach(() => {
    __setBuildIdForTest(null)
    if (origBuildId === undefined)
      delete process.env.STX_BUILD_ID
    else
      process.env.STX_BUILD_ID = origBuildId
  })

  it('generates stable process build id, honors STX_BUILD_ID, and injects idempotently into <head>', () => {
    delete process.env.STX_BUILD_ID
    const id1 = getBuildId()
    const id2 = getBuildId()
    expect(id1).toBe(id2)
    expect(id1.length).toBeGreaterThan(4)

    __setBuildIdForTest(null)
    process.env.STX_BUILD_ID = 'deploy-sha-999'
    expect(getBuildId()).toBe('deploy-sha-999')

    __setBuildIdForTest('forced-42')
    expect(getBuildId()).toBe('forced-42')

    const html = '<html><head class="h"><title>Hi</title></head><body></body></html>'
    const injected = injectBuildId(html, 'forced-42')
    expect(injected).toContain(`<meta name="${BUILD_ID_META}" content="forced-42">`)
    // Idempotent second call
    expect(injectBuildId(injected, 'forced-42')).toBe(injected)
    expect(buildIdFragment(injected)).toBeNull()
    // No <head> -> no-op
    expect(buildIdFragment('<div>fragment</div>')).toBeNull()
    expect(injectBuildId('<div>fragment</div>')).toBe('<div>fragment</div>')
  })
})

describe('build-mode-detector & owned-routes edge cases', () => {
  const dirs: string[] = []
  afterEach(() => {
    clearOwnedRoutesCache()
    while (dirs.length)
      rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('detects ssg vs ssr mode and flags components mixing server and client scripts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'stx-mode-'))
    dirs.push(root)
    mkdirSync(join(root, 'pages'), { recursive: true })
    mkdirSync(join(root, 'components'), { recursive: true })

    // Static-only project (bare <script> and <script client> stay ssg)
    writeFileSync(join(root, 'pages', 'index.stx'), '<script client>const x = 1</script><h1>Home</h1>')
    writeFileSync(join(root, 'components', 'Card.stx'), '<script>const y = 2</script><div>Card</div>')

    const ssg = await detectBuildMode(root)
    expect(ssg.mode).toBe('ssg')
    expect(ssg.serverScriptFiles).toEqual([])
    expect(ssg.totalFilesScanned).toBe(2)
    expect(await validateComponentScripts(root)).toEqual([])

    // Adding <script server> flips mode to ssr
    writeFileSync(join(root, 'pages', 'users.stx'), '<script server>const users = []</script><ul></ul>')
    const ssr = await detectBuildMode(root)
    expect(ssr.mode).toBe('ssr')
    expect(ssr.serverScriptFiles).toEqual([join('pages', 'users.stx')])

    // Component mixing <script server> and <script client> reports validation error
    writeFileSync(
      join(root, 'components', 'Mixed.stx'),
      '<script server>const a = 1</script><script client>console.log(1)</script><div>Mixed</div>',
    )
    const errs = await validateComponentScripts(root)
    expect(errs.length).toBe(1)
    expect(errs[0].file).toBe(join('components', 'Mixed.stx'))
    expect(errs[0].message).toContain('both <script server> and <script client>')

    // Owned route matchers discover routes and cache by pagesDir
    const matchers = await getOwnedRouteMatchers(join(root, 'pages'), root)
    expect(matchers.length).toBeGreaterThanOrEqual(2)
    expect(matchers.some(src => new RegExp(src).test('/users'))).toBe(true)
    // Cached identity
    const cached = await getOwnedRouteMatchers(join(root, 'pages'), root)
    expect(cached).toBe(matchers)
  })
})

describe('slot-scopes edge cases', () => {
  it('collects #slot, v-slot:, and encoded data-stx-slot-binding scopes while ignoring comments, scripts, styles, and self-closing templates', () => {
    expect(collectSlotScopes('<div>plain markup</div>')).toEqual([])

    const template = [
      '<!-- <template #ignored="x">nope</template> -->',
      '<script>const s = "<template #scripted=\\"y\\">"</script>',
      '<style>/* <template v-slot:styled="z"> */</style>',
      '<template #selfClosing="a" />',
      '<template #header="{ title }"><h1>{{ title }}</h1></template>',
      '<template v-slot:row="item"><template data-stx-slot-binding="%7B%20id%20%7D"><span>{{ id }}</span></template></template>',
      '<template data-stx-slot-binding="%E0%A4%A">bad-uri-encoding</template>',
      '<template #unclosed="u"><span>dangling',
    ].join('\n')

    const scopes = collectSlotScopes(template)
    expect(scopes.map(s => s.binding)).toEqual(['{ title }', 'item', '{ id }', 'u'])
    expect(template.slice(scopes[0].start, scopes[0].end)).toBe('<h1>{{ title }}</h1>')
    expect(template.slice(scopes[2].start, scopes[2].end)).toBe('<span>{{ id }}</span>')
    expect(scopes[3].end).toBe(template.length)
  })
})
