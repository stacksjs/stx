import { afterEach, describe, expect, it } from 'bun:test'
import path from 'node:path'
import { compileScreenSource } from '../../src/native/compiler/render-screen'
import { compileClassStyles } from '../../src/native/compiler/utilities-to-style'
import { prepareSharedNativeScreen } from '../../src/native/runtime/shared-screen'
import { generateSignalsRuntimeDev } from '../../src/signals'
import { installNodeConstants } from '../../test-utils/dom-runtime-shim'
import { restoreGlobalsAfterEach } from '../../test-utils/native-globals'

declare const window: any

restoreGlobalsAfterEach()

describe('native flex-basis and lean RENDER payload', () => {
  afterEach(() => {
    delete window.__stx_host
  })

  it('compiles basis-* utilities to flexBasis with no unknown classes', () => {
    const arbitrary = compileClassStyles('basis-[120px]')
    expect(arbitrary.style.flexBasis).toBe(120)
    expect(arbitrary.unknown).toEqual([])

    const auto = compileClassStyles('basis-auto')
    expect(auto.style.flexBasis).toBe('auto')
    expect(auto.unknown).toEqual([])

    const full = compileClassStyles('basis-full')
    expect(full.style.flexBasis).toBe('100%')
    expect(full.unknown).toEqual([])

    const half = compileClassStyles('basis-1/2')
    expect(half.style.flexBasis).toBe('50%')
    expect(half.unknown).toEqual([])

    const spacing = compileClassStyles('basis-8')
    expect(spacing.style.flexBasis).toBe(32)
    expect(spacing.unknown).toEqual([])
  })

  it('strips compiler-only metadata and class tables from the initial RENDER bridge payload', async () => {
    const compiled = await compileScreenSource(`<script client>
const label = state('Ready')
</script>
<View class="flex flex-row basis-[120px] bg-white dark:bg-slate-950">
  <Text class="text-base text-slate-900 dark:text-white" :text="label()" />
</View>`, path.join(import.meta.dir, 'LeanRender.stx'))
    const sent: any[] = []
    const screen = prepareSharedNativeScreen(compiled.document, compiled.manifest, {
      postMessage: raw => sent.push(JSON.parse(raw)),
      onMessage: () => {},
    })
    installNodeConstants()
    window.__stx_host = screen.host
    new Function(generateSignalsRuntimeDev())()
    new Function(compiled.setup!.code)()
    screen.mount(window.stx, window.__stx_latestSetup)
    screen.host.flush()

    const rendered = sent.find(m => m.type === 'RENDER')?.payload?.document
    expect(rendered).toBeDefined()
    expect(rendered._classTable).toBeUndefined()
    expect(rendered._classLeaf).toBeUndefined()
    expect(rendered._stylesheetTheme).toBeUndefined()
    expect(rendered._stylesheetRules).toBeUndefined()
    expect(rendered._classes).toBeUndefined()
    expect(rendered.bindings).toBeUndefined()
    expect(rendered.bindingId).toBeUndefined()
    expect(rendered.style?.flexBasis).toBe(120)
    expect(rendered.children[0]._classes).toBeUndefined()
    expect(rendered.children[0].bindingId).toBeUndefined()
    screen.unmount()
  })
})
