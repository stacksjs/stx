/**
 * Regression tests for stacksjs/stx#2395:
 * `stx typecheck` validates native primitives against their declared `*Props`
 * interfaces in `native/components/primitives.ts`, reporting missing required
 * props, unknown bound/static props, and prop type mismatches while allowing
 * local/plugin component overrides and universal fallthrough attributes.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { createTempDir } from '../../src/temp-dir'
import { typecheckStxFiles } from '../../src/typecheck'
import { allowForATypeScriptProgram } from '../../test-utils/checker-timeout'

allowForATypeScriptProgram()

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function checkSource(source: string, extraFiles: Record<string, string> = {}) {
  const dir = createTempDir('stx-native-primitive-contracts-')
  dirs.push(dir)
  for (const [rel, content] of Object.entries(extraFiles))
    await Bun.write(join(dir, rel), content)
  const page = join(dir, 'screen.stx')
  await Bun.write(page, source)
  const result = await typecheckStxFiles([page], { componentsDir: join(dir, 'components') })
  expect(result.failure).toBeUndefined()
  return { dir, page, result }
}

describe('native primitive prop contracts (#2395)', () => {
  it('reports missing required items and unknown bound props on NativeSegmentedControl', async () => {
    const { page, result } = await checkSource(`<script client>
const RANGES = ['24h', '7d', '30d', '90d'] as const
const range = state<string>('24h')
function handleRangeChange(event: { value: string, index: number }) {
  range.set(event.value)
}
</script>
<NativeSegmentedControl
  :segments="['24h', '7d', '30d', '90d']"
  :selectedIndex="RANGES.indexOf(range() as any)"
  @change="handleRangeChange($event)"
/>`)
    const diags = result.diagnostics.filter(d => d.file === page && d.blockKind === 'template')
    expect(diags.map(d => d.line)).toEqual([8, 9, 10])
    expect(diags[0]!.message).toContain('items')
    expect(diags[1]!.message).toContain('segments')
    expect(diags[2]!.message).toContain('selectedIndex')
  })

  it('passes NativeSegmentedControl with valid items, value, and typed @change event', async () => {
    const { page, result } = await checkSource(`<script client>
const labels = ['24h', '7d', '30d', '90d'] as const
const range = state('0')
function handleRangeChange(event: { value: string, index: number }) {
  range.set(event.value)
}
</script>
<NativeSegmentedControl
  :items="labels.map((label, i) => ({ label, value: String(i) }))"
  :value="range()"
  tint-color="#2563eb"
  class="w-full"
  test-id="range-picker"
  @change="handleRangeChange($event)"
/>`)
    expect(result.diagnostics.filter(d => d.file === page)).toEqual([])
  })

  it('catches wrong prop value types on NativeSegmentedControl', async () => {
    const { page, result } = await checkSource(`<script client>
const range = state('0')
</script>
<NativeSegmentedControl
  :items="['24h', '7d']"
  :value="range()"
  disabled="yes"
/>`)
    const diags = result.diagnostics.filter(d => d.file === page && d.blockKind === 'template')
    expect(diags.map(d => d.line)).toEqual([5, 7])
  })

  it('checks required and unknown props across other native primitives', async () => {
    const { page, result } = await checkSource(`<script client>
const refreshing = state(false)
function reload() {}
</script>
<Picker :selectedValue="'a'" :bogus="1" />
<MapPolyline strokeColor="#24724b" />
<MapPolygon strokeColor="#24724b" />
<MapMarker title="Start" />
<RefreshControl :refreshing="refreshing()" />
<RefreshControl :refreshing="refreshing()" @refresh="reload()" />`)
    const diags = result.diagnostics.filter(d => d.file === page && d.blockKind === 'template')
    // Line 5: missing items + unknown bogus on Picker
    expect(diags.filter(d => d.line === 5).map(d => d.message).join('\n')).toContain('items')
    expect(diags.filter(d => d.line === 5).map(d => d.message).join('\n')).toContain('bogus')
    // Line 6: missing geometry on MapPolyline
    expect(diags.filter(d => d.line === 6).map(d => d.message).join('\n')).toContain('geometry')
    // Line 7: missing geometry on MapPolygon
    expect(diags.filter(d => d.line === 7).map(d => d.message).join('\n')).toContain('geometry')
    // Line 8: missing geometry and id on MapMarker
    expect(diags.filter(d => d.line === 8).map(d => d.message).join('\n')).toContain('geometry')
    // Line 9: missing onRefresh on RefreshControl (no @refresh)
    expect(diags.filter(d => d.line === 9).map(d => d.message).join('\n')).toContain('onRefresh')
    // Line 10: valid RefreshControl with @refresh satisfying onRefresh
    expect(diags.filter(d => d.line === 10)).toEqual([])
  })

  it('accepts static numeric, boolean, JSON geometry, and universal fallthrough attributes', async () => {
    const { page, result } = await checkSource(`<script client>
const route = state([37, -119, 37.01, -119.01])
const active = state(true)
</script>
<Map camera-pitch="45" camera-heading="90" shows-compass shows-scale class="h-64" data-testid="map">
  <MapPolyline id="route" geometry="[37,-119,37.01,-119.01]" stroke-color="#24724b" stroke-width="5" />
  <MapPolygon id="zone" :geometry="route()" fill-color="#24724b55" />
  <MapMarker id="start" geometry="[37,-119]" bearing="90" title="Trailhead" />
</Map>
<View :class="{ 'opacity-50': !active() }" style="padding: 8px" aria-label="Container" data-role="card">
  <Text numberOfLines="2" selectable="true">Hello</Text>
  <Image src="/hero.png" alt="Hero" width="800" height="600" loading="lazy" />
</View>`)
    expect(result.diagnostics.filter(d => d.file === page)).toEqual([])
  })

  it('accepts protocol props used by native shells and interpolated static attributes', async () => {
    const { page, result } = await checkSource(`<script client>
const label = state('Overview')
const open = state(true)
const maxLines = state(2)
</script>
<View animationType="slide-right" :accessibilityState="{ expanded: open() }">
  <ScrollView :scrollPosition="{ y: 0, key: 1 }" :autoScrollBottom="true">
    <Text :text="label()" number-of-lines="{{ maxLines() }}" />
    <Text bogus-attr="{{ maxLines() }}" />
  </ScrollView>
</View>`)
    const diags = result.diagnostics.filter(d => d.file === page && d.blockKind === 'template')
    expect(diags.map(d => d.line)).toEqual([9])
    expect(diags[0]!.message).toContain('bogusAttr')
  })

  it('declares a RenderSurface primitive contract for surface, filter, opaque, and gesture/lifecycle events', async () => {
    const { componentContractChecks } = await import('../../src/component-contract-checks')
    const { NATIVE_PRIMITIVE_CONTRACTS } = await import('../../src/native-primitive-contracts')
    expect(NATIVE_PRIMITIVE_CONTRACTS.RenderSurface).toEqual({
      propsType: 'RenderSurfaceProps',
      nativeType: 'RenderSurface',
    })
    const source = `<script client>
function onReady() {}
function onPan(e: unknown) { void e }
</script>
<RenderSurface surface="settlement" filter="nearest" opaque="true" @ready="onReady()" @pan="onPan($event)" />
<RenderSurface filter="cubic" :bogus="1" />`
    const res = componentContractChecks(source, source, {
      filePath: '/virtual/screen.stx',
      componentsDir: '/virtual/empty-components',
      pluginComponentDirs: [],
      scriptCode: () => '',
    })
    expect(res.declarations).toContain('__StxNativePrimitives')
    expect(res.checks.some(c => c.statement.text.includes('RenderSurfaceProps'))).toBe(true)
    expect(res.checks.some(c => c.statement.text.includes('bogus'))).toBe(true)
    expect(res.checks.some(c => c.statement.text.includes('cubic'))).toBe(true)
  })

  it('lets a local component override shadow the native primitive contract', async () => {
    const { page, result } = await checkSource(`<script client>
const segs = ['24h', '7d']
</script>
<NativeSegmentedControl :segments="segs" />`, {
      'components/NativeSegmentedControl.stx': `<script client>
interface Props { segments: string[] }
const props = defineProps<Props>()
</script><div></div>`,
    })
    expect(result.diagnostics.filter(d => d.file === page)).toEqual([])
  })
})
