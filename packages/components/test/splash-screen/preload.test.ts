import { describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { compileNativeScreen, mountNativeScreen } from '../../../stx/src/native/testing'
import { processDirectives } from '../../../stx/src/process'
import { buildSplashPreloadPlan, runSplashPreload, type SplashPreloadProgress } from '../../src/ui/splash-screen/preload'

const ROOT = resolve(import.meta.dir, '../..')

describe('splash-screen preload orchestrator', () => {
  it('warms routes, native tabs, secondary windows, Settings window, appearance, and custom tasks', async () => {
    const calls: string[] = []
    const progressLog: SplashPreloadProgress[] = []

    const handle = runSplashPreload({
      routes: ['/inbox', { url: '/reports', mode: 'document', label: 'Reports' }, '/inbox'],
      tabs: [
        'today',
        { id: 'calendar', url: '/calendar', prepare: () => { calls.push('tab-prepare:calendar') } },
      ],
      windows: [
        { name: 'inspector', route: 'Inspector', url: '/inspector', width: 640, height: 480 },
      ],
      settingsWindow: {
        url: '/settings',
        pane: 'appearance',
        prepare: () => { calls.push('settings-prepare') },
      },
      appearance: {
        warm: () => { calls.push('appearance:warm') },
      },
      tasks: [
        { id: 'projects', label: 'Loading projects', run: () => { calls.push('task:projects') } },
      ],
      onProgress: snap => progressLog.push(snap),
    }, {
      origin: 'http://localhost:3000',
      router: {
        prefetch: (url) => { calls.push(`router:prefetch:${url}`) },
        warmRoute: (url) => { calls.push(`router:warmRoute:${url}`) },
      },
      craft: {
        navigation: {
          preloadTab: (id) => { calls.push(`craft:preloadTab:${id}`) },
        },
        desktop: {
          preloadWindow: (opts) => { calls.push(`craft:preloadWindow:${opts.name}:${opts.route}:${(opts.params as any)?.pane || ''}`) },
        },
        window: {
          preload: (opts) => { calls.push(`craft:window.preload:${opts.name}:${opts.url}`) },
        },
      },
    })

    const final = await handle.promise
    expect(final.done).toBe(true)
    expect(final.timedOut).toBe(false)
    // Duplicate '/inbox' route was deduplicated: 1 appearance + 2 routes + 2 tabs + 2 windows + 1 task = 8.
    expect(final.total).toBe(8)
    expect(final.completed).toBe(8)
    expect(final.fraction).toBe(1)
    expect(final.results.every(r => r.status === 'ok')).toBe(true)

    expect(calls).toContain('appearance:warm')
    expect(calls).toContain('router:prefetch:/inbox')
    expect(calls).toContain('router:warmRoute:/reports')
    expect(calls).toContain('craft:preloadTab:today')
    expect(calls).toContain('craft:preloadTab:calendar')
    expect(calls).toContain('router:prefetch:/calendar')
    expect(calls).toContain('tab-prepare:calendar')
    expect(calls).toContain('craft:preloadWindow:inspector:Inspector:')
    expect(calls).toContain('craft:preloadWindow:settings:Settings:appearance')
    expect(calls).toContain('router:warmRoute:/settings?pane=appearance')
    expect(calls).toContain('craft:window.preload:settings:http://localhost:3000/settings?pane=appearance')
    expect(calls).toContain('settings-prepare')
    expect(calls).toContain('task:projects')
    expect(progressLog[progressLog.length - 1]?.fraction).toBe(1)
  })

  it('enforces bounded concurrency and isolates per-item failures', async () => {
    let active = 0
    let maxActive = 0

    const makeTask = (id: string, shouldFail = false) => ({
      id,
      run: async () => {
        active++
        maxActive = Math.max(maxActive, active)
        await Bun.sleep(15)
        active--
        if (shouldFail)
          throw new Error(`boom:${id}`)
      },
    })

    const result = await runSplashPreload({
      concurrency: 2,
      tasks: [
        makeTask('t1'),
        makeTask('t2', true),
        makeTask('t3'),
        makeTask('t4'),
        makeTask('t5'),
      ],
    }, { router: null, craft: null }).promise

    expect(maxActive).toBeLessThanOrEqual(2)
    expect(result.done).toBe(true)
    expect(result.completed).toBe(5)
    const failed = result.results.find(r => r.id === 'task:t2')
    expect(failed?.status).toBe('error')
    expect(failed?.error).toContain('boom:t2')
    expect(result.results.filter(r => r.status === 'ok')).toHaveLength(4)
  })

  it('honors timeoutMs cap and aborts remaining work when continueAfterDismiss is false', async () => {
    let aborted = false
    const handle = runSplashPreload({
      timeoutMs: 40,
      continueAfterDismiss: false,
      tasks: [
        {
          id: 'slow',
          run: signal => new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              aborted = true
              resolve()
            })
          }),
        },
      ],
    }, { router: null, craft: null })

    const snap = await handle.promise
    expect(snap.timedOut).toBe(true)
    expect(aborted).toBe(true)
  })

  it('falls back to fetch for routes when stxRouter is absent and resolves DOM tab links', async () => {
    const fetched: string[] = []
    const result = await runSplashPreload({
      routes: ['/dashboard'],
      tabs: ['settings'],
    }, {
      origin: 'http://localhost:4000',
      router: null,
      craft: null,
      tabHrefs: () => ['/home', '/settings'],
      fetch: async (input) => {
        fetched.push(input)
        return new Response('ok')
      },
    }).promise

    expect(result.done).toBe(true)
    expect(fetched).toEqual([
      'http://localhost:4000/dashboard',
      'http://localhost:4000/settings',
    ])
  })

  it('merges flat props and structured preload plans in buildSplashPreloadPlan', () => {
    expect(buildSplashPreloadPlan({})).toBeNull()
    const plan = buildSplashPreloadPlan({
      preload: () => Promise.resolve(),
      routes: ['/inbox'],
      tabs: ['home'],
      settingsWindow: true,
      timeoutMs: 1200,
    })
    expect(plan).not.toBeNull()
    expect(plan!.routes).toEqual(['/inbox'])
    expect(plan!.tabs).toEqual(['home'])
    expect(plan!.settingsWindow).toBe(true)
    expect(plan!.tasks).toHaveLength(1)
    expect(plan!.timeoutMs).toBe(1200)
  })
})

describe('<SplashScreen> preload integration', () => {
  it('renders determinate progress markup in web SSR when preload props are passed', async () => {
    const html = await processDirectives(
      `<!doctype html><html><head><meta charset="utf-8"></head><body>
        <SplashScreen
          title="BugHQ"
          subtitle="Warming workspace..."
          tone="indigo"
          :preloadSettings="true"
          :preloadTimeout="1800"
        />
      </body></html>`,
      {},
      resolve(ROOT, 'splash-preload-web.stx'),
      { componentsDir: resolve(ROOT, 'src/ui'), root: ROOT, cache: false, debug: false } as any,
      new Set(),
    )

    expect(html).toContain('data-splash-screen')
    expect(html).toContain('stx-splash-track')
    expect(html).toContain('preloadSettings')
  })

  it('runs preload plan on Craft native mount, emits preload-complete, and holds auto-dismiss until settled', async () => {
    const source = `<script client>
let releaseTask = null
const readyEvents = []
const preloadEvents = []
const preloadPlan = {
  tasks: [
    {
      id: 'warm-store',
      label: 'Warming store',
      run: () => new Promise((resolve) => { releaseTask = resolve }),
    },
  ],
}
window.splashProbe = {
  readyEvents,
  preloadEvents,
  release: () => { if (releaseTask) releaseTask() },
}
</script>
<div data-native="View" class="flex-1">
  <SplashScreen
    title="BugHQ"
    symbol="ant.fill"
    tone="indigo"
    testID="bughq-splash"
    :duration="360"
    :preload="preloadPlan"
    :preloadTimeout="4000"
    :once="false"
    @preload-complete="preloadEvents.push($event)"
    @ready="readyEvents.push($event)"
  />
</div>`

    const { code, diagnostics } = await compileNativeScreen(source, { minify: false })
    const errors = (diagnostics ?? []).filter((d: { message: string, level?: string }) => d.level === 'error')
    expect(errors).toEqual([])

    const host = mountNativeScreen(code, 'Screen', { platform: 'macos' })
    try {
      await host.settle()
      expect(host.byTestID('bughq-splash')).toBeDefined()

      // Wait past the 360ms timeline: splash stays visible while preload task is pending.
      await Bun.sleep(450)
      await host.settle()
      expect(host.byTestID('bughq-splash')).toBeDefined()
      expect(host.context.splashProbe.readyEvents).toHaveLength(0)

      // Release preload task: splash emits preload-complete and finishes cleanly.
      host.context.splashProbe.release()
      await Bun.sleep(40)
      await host.settle()
      expect(host.byTestID('bughq-splash')).toBeUndefined()
      expect(host.context.splashProbe.preloadEvents).toHaveLength(1)
      expect(host.context.splashProbe.preloadEvents[0].done).toBe(true)
      expect(host.context.splashProbe.readyEvents).toHaveLength(1)
      expect(host.context.splashProbe.readyEvents[0].reason).toBe('complete')
      expect(host.mutationErrors).toEqual([])
    }
    finally {
      host.unmount()
    }
  }, 30_000)
})
