import { describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { compileNativeScreen, mountNativeScreen } from '../../../stx/src/native/testing'
import { processDirectives } from '../../../stx/src/process'

const ROOT = resolve(import.meta.dir, '../..')

async function renderWeb(template: string, name = 'splash-web.stx'): Promise<string> {
  return processDirectives(
    `<!doctype html><html><head><meta charset="utf-8"></head><body>${template}</body></html>`,
    {},
    resolve(ROOT, name),
    { componentsDir: resolve(ROOT, 'src/ui'), root: ROOT, cache: false, debug: false } as any,
    new Set(),
  )
}

describe('<SplashScreen> web SSR rendering', () => {
  it('renders title, version pill, subtitle, caption, icon, tone, and progress bar', async () => {
    const html = await renderWeb(`
      <SplashScreen
        id="guardian-splash"
        title="Guardian"
        subtitle="Starting local protection engine..."
        version="0.2.0"
        caption="Files stay on this Mac."
        icon="i-f7-shield-lefthalf-fill"
        tone="green"
        storageKey="guardian"
      />
    `)

    expect(html).toContain('data-splash-screen')
    expect(html).toContain('data-tone="green"')
    expect(html).toContain('Guardian')
    expect(html).toContain('v0.2.0')
    expect(html).toContain('Starting local protection engine...')
    expect(html).toContain('Files stay on this Mac.')
    expect(html).toContain('i-f7-shield-lefthalf-fill')
    expect(html).toContain('stx-splash-bar')
    expect(html).toContain('prefers-reduced-motion: reduce')
  })

  it('supports custom #icon slot and disabling progress bar', async () => {
    const html = await renderWeb(`
      <SplashScreen title="SystemCleaner" tone="blue" :progress="false">
        <template #icon><span class="custom-brand-mark">SC</span></template>
      </SplashScreen>
    `, 'splash-slot.stx')

    expect(html).toContain('custom-brand-mark')
    expect(html).not.toContain('class="stx-splash-track"')
  })
})

describe.each([false, true])('<SplashScreen> native compilation and mounting (minify=%s)', (minify) => {
  it('renders on Craft native, emits dismiss on tap, and honors reactive suppressed prop', async () => {
    const source = `<script client>
const suppressed = state(false)
const events = []
window.splashProbe = { suppressed, events }
</script>
<div data-native="View" class="flex-1">
  <SplashScreen
    title="Mail OS"
    subtitle="Fast, native mail for macOS"
    version="0.3.26"
    symbol="envelope.fill"
    tone="blue"
    testID="mail-splash"
    :suppressed="suppressed()"
    :once="false"
    @dismiss="events.push($event)"
  />
</div>`

    const { code, diagnostics } = await compileNativeScreen(source, { minify })
    const errors = (diagnostics ?? []).filter((d: { message: string, level?: string }) => d.level === 'error')
    expect(errors).toEqual([])

    const host = mountNativeScreen(code, 'Screen', { platform: 'macos' })
    try {
      await host.settle()
      const overlay = host.byTestID('mail-splash')
      expect(overlay).toBeDefined()
      expect(host.byTestID('mail-splash-mark')).toBeDefined()
      expect(host.byTestID('mail-splash-wordmark')).toBeDefined()
      expect(host.texts()).toContain('Mail OS')
      expect(host.texts()).toContain('v0.3.26')
      expect(host.texts()).toContain('Fast, native mail for macOS')

      // Tapping dismisses immediately and emits { reason: 'interaction' }.
      host.press(overlay!)
      await host.settle()
      expect(host.byTestID('mail-splash')).toBeUndefined()
      expect(Array.from(host.context.splashProbe.events)).toEqual([{ reason: 'interaction' }])
      expect(host.mutationErrors).toEqual([])
    }
    finally {
      host.unmount()
    }
  }, 30_000)

  it('skips immediately when suppressed on mount', async () => {
    const source = `<script client>
const readyEvents = []
window.splashProbe = { readyEvents }
</script>
<div data-native="View" class="flex-1">
  <SplashScreen
    title="Attic"
    symbol="archivebox.fill"
    tone="orange"
    testID="attic-splash"
    :suppressed="true"
    :once="false"
    @ready="readyEvents.push($event)"
  />
</div>`

    const { code } = await compileNativeScreen(source, { minify })
    const host = mountNativeScreen(code, 'Screen', { platform: 'macos' })
    try {
      await host.settle()
      expect(host.byTestID('attic-splash')).toBeUndefined()
      expect(Array.from(host.context.splashProbe.readyEvents)).toEqual([{ reason: 'suppressed' }])
      expect(host.mutationErrors).toEqual([])
    }
    finally {
      host.unmount()
    }
  }, 30_000)
})
