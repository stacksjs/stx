import { expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { getServeModuleBundle, servedClientAssetContent } from '../../stx/src/caching'
import { finalizeCspDocument, hashedCspHeader } from '../../stx/src/csp-hashes'
import { getCssServeAsset } from '../../stx/src/dev-server/serve-css-assets'
import { generateCss } from '../../stx/src/dev-server/ts-css'
import { deferredDocumentHeader, deferredFragmentHeader } from '../../stx/src/fragment-protocol'
import { processDirectives } from '../../stx/src/process'
import { createRequestFragmentStore } from '../../stx/src/request-fragment-store'
import { authorizeServeScripts, prepareServePageAssets } from '../../stx/src/serve-page-assets'
import { prepareRequestFragments } from '../../stx/src/static-fragments'
import { openBrowserPage } from './support/browser-page'

const ROOT = resolve(import.meta.dir, '..')
const COMPONENTS_DIR = resolve(ROOT, 'src/ui')
const FRAGMENT_LOADER = resolve(import.meta.dir, '../../stx/src/static-fragment-client.ts')

function servedAsset(pathname: string): Response | undefined {
  const script = /^\/_stx\/(runtime|router|modules)\.([0-9a-f]{16})\.js$/.exec(pathname)
  if (script) {
    const source = script[1] === 'modules'
      ? getServeModuleBundle(script[2]!)
      : servedClientAssetContent(script[1] as 'runtime' | 'router', script[2]!)
    return source === undefined
      ? new Response(null, { status: 404 })
      : new Response(source, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
  }
  const stylesheet = /^\/_stx\/css\.([0-9a-f]{16})\.css$/.exec(pathname)
  if (stylesheet) {
    const css = getCssServeAsset(stylesheet[1]!)
    return css === undefined
      ? new Response(null, { status: 404 })
      : new Response(css, { headers: { 'Content-Type': 'text/css; charset=utf-8' } })
  }
}

it('preserves Calendar date, range bounds, and Spanish labels across first open and reopen in a deferred request fragment under hash CSP (#2302)', async () => {
  const csp = {
    enabled: true,
    precompile: true,
    useHashes: true,
    addMetaTag: true,
    directives: {
      'default-src': ['\'self\''],
      'script-src': ['\'none\''],
      'style-src': ['\'self\'', '\'unsafe-inline\''],
    },
  }
  // 2028-11-30T15:30:00Z is November 30, 2028 across browser offsets from UTC-12
  // through UTC+8 (America/Los_Angeles, UTC, Asia/Manila) while already rolled
  // over to December 1, 2028 (04:30) in Pacific/Auckland (UTC+13), and distinct
  // from the wall-clock month/year so a null fallback cannot match by accident.
  const source = `<!doctype html><html><head><meta charset="utf-8"><title>Composer</title></head><body>
    <script client>
      import { loadStaticFragment } from ${JSON.stringify(FRAGMENT_LOADER)}
      const scheduled = state('2028-11-30T15:30:00Z')
      const minimum = state('2028-11-30T15:30:00Z')
      const zone = state('Pacific/Auckland')
      window.__errors = []
      window.__violations = []
      window.addEventListener('error', event => window.__errors.push(String(event.message)))
      window.addEventListener('unhandledrejection', event => window.__errors.push('rejection: ' + String(event.reason)))
      window.addEventListener('securitypolicyviolation', event => window.__violations.push(event.violatedDirective))
      async function mountSchedule() {
        await loadStaticFragment(document.getElementById('schedule-host'))
      }
      window.scheduleFixture = { scheduled, minimum, zone, mountSchedule }
    </script>
    <main>
      <button id="mount-schedule" type="button" @click="mountSchedule()">Load schedule</button>
      <section id="schedule-host" data-stx-defer-fragment="schedule">
        <DateTimePicker locale="es" :timeZone="zone" :value="scheduled" :minDate="minimum" />
      </section>
    </main>
  </body></html>`

  const rendered = await processDirectives(
    source,
    {},
    resolve(ROOT, 'composer-schedule.stx'),
    {
      componentsDir: COMPONENTS_DIR,
      root: ROOT,
      cache: false,
      debug: false,
      minifyClient: true,
      serveDeferredFragments: true,
      csp,
    } as any,
    new Set(),
  )
  const css = await generateCss(rendered, ROOT)
  const styled = rendered.replace('</head>', `<style>${css}</style></head>`)
  const deferred = prepareServePageAssets(styled, csp)
  const authorized = authorizeServeScripts(deferred)
  const finalized = finalizeCspDocument(authorized, csp)
  const policy = hashedCspHeader(finalized, csp)

  const store = createRequestFragmentStore('XSRF-TOKEN')
  const canonical = new URL('http://stx.local/')
  const initialResponse = await prepareRequestFragments(
    new Request(canonical),
    canonical,
    new Response(finalized, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    store,
  )
  const initialHtml = await initialResponse.text()
  expect(initialHtml).toContain('data-stx-fragment="request:schedule"')
  const documentId = initialHtml.match(/data-stx-fragment-document="([^"]+)"/)?.[1]
  expect(documentId).toBeTruthy()

  const fragmentProbe = store.respond(
    new Request(canonical, {
      headers: {
        [deferredFragmentHeader]: 'schedule',
        [deferredDocumentHeader]: documentId!,
      },
    }),
    canonical,
  )
  expect(fragmentProbe?.status).toBe(200)
  const fragmentPayload = await fragmentProbe!.clone().json() as { html: string }
  expect(fragmentPayload.html).toContain('type="application/stx-pending"')

  const page = await openBrowserPage({
    name: 'date-time-picker-request-fragment-csp',
    body: '',
    ready: 'window.stx && window.scheduleFixture && document.querySelector("#schedule-host[data-stx-fragment]")',
    route(request) {
      const url = new URL(request.url)
      if (request.headers.has(deferredFragmentHeader))
        return store.respond(request, url) ?? new Response(null, { status: 404 })
      if (url.pathname === '/') {
        return prepareRequestFragments(
          request,
          url,
          new Response(finalized, {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Security-Policy': policy,
            },
          }),
          store,
        )
      }
      return servedAsset(url.pathname) ?? new Response(null, { status: 404 })
    },
  })

  const readPanelSnapshot = () => page.json<{
    clock: string | null
    selected: string | null
    selectedDisabled: boolean | null
    header: string | null
    today: string | null
    priorMonthDaysDisabled: boolean[]
    decemberSecondDisabled: boolean | null
  }>(`
    const panel = document.querySelector('[data-date-time-panel]')
    const selected = panel?.querySelector('button[aria-selected="true"]')
    const todayBtn = panel?.querySelector('[data-calendar-today]')
    const dayButtons = Array.from(panel?.querySelectorAll('button[aria-selected]') ?? [])
    const firstCurrentIdx = dayButtons.findIndex(btn => btn.className.includes('text-fg') && !btn.className.includes('text-fg-subtle'))
    const priorMonthDays = firstCurrentIdx > 0 ? dayButtons.slice(0, firstCurrentIdx) : []
    const secondDay = dayButtons.find(btn => btn.textContent.trim() === '2' && !btn.className.includes('text-fg-subtle'))
    const headerEl = Array.from(panel?.querySelectorAll('div') ?? []).find(el => /\\b202[0-9]\\b/.test(el.textContent.trim()) && el.children.length === 0)
    return {
      clock: panel?.querySelector('[data-date-time-clock]')?.value ?? null,
      selected: selected?.textContent?.trim() ?? null,
      selectedDisabled: selected ? selected.disabled : null,
      header: headerEl?.textContent?.trim().toLowerCase() ?? null,
      today: todayBtn?.textContent?.trim() ?? null,
      priorMonthDaysDisabled: priorMonthDays.map(btn => btn.disabled),
      decemberSecondDisabled: secondDay ? secondDay.disabled : null,
    }
  `)

  try {
    expect(await page.json('return new Date("2028-11-30T15:30:00Z").getMonth()')).toBe(10)
    await page.run('document.getElementById("mount-schedule").click()')
    expect(await page.until('document.querySelector("[data-date-time-trigger]") && !document.getElementById("schedule-host").hasAttribute("data-stx-fragment")')).toBe(true)

    // First open: workspace civil date is Dec 1, 2028 despite Nov 30 in the browser.
    await page.run('document.querySelector("[data-date-time-trigger]").click()')
    expect(await page.until('document.querySelector("[data-date-time-panel] button[aria-selected=true]")')).toBe(true)
    const firstOpen = await readPanelSnapshot()
    expect(firstOpen.clock).toBe('04:30')
    expect(firstOpen.header).toContain('diciembre')
    expect(firstOpen.header).toContain('2028')
    expect(firstOpen.selected).toBe('1')
    expect(firstOpen.selectedDisabled).toBe(false)
    expect(firstOpen.priorMonthDaysDisabled.length).toBeGreaterThan(0)
    expect(firstOpen.priorMonthDaysDisabled.every(Boolean)).toBe(true)
    expect(firstOpen.decemberSecondDisabled).toBe(false)
    expect(firstOpen.today).toBe('Hoy')

    // Close and reopen with unchanged state.
    await page.run('document.querySelector("[data-date-time-cancel]").click()')
    expect(await page.until('!document.querySelector("[data-date-time-panel]")')).toBe(true)

    await page.run('document.querySelector("[data-date-time-trigger]").click()')
    expect(await page.until('document.querySelector("[data-date-time-panel] button[aria-selected=true]")')).toBe(true)
    const reopened = await readPanelSnapshot()
    expect(reopened).toEqual(firstOpen)

    // Close, advance caller state across the next rollover (Dec 31 in browser -> Jan 2 in workspace, min Jan 2), and reopen.
    await page.run('document.querySelector("[data-date-time-cancel]").click()')
    expect(await page.until('!document.querySelector("[data-date-time-panel]")')).toBe(true)
    await page.run(`
      scheduleFixture.scheduled.set('2029-01-01T15:30:00Z')
      scheduleFixture.minimum.set('2029-01-01T15:30:00Z')
    `)
    await page.run('document.querySelector("[data-date-time-trigger]").click()')
    expect(await page.until('document.querySelector("[data-date-time-panel] button[aria-selected=true]")')).toBe(true)
    const rolledReopen = await readPanelSnapshot()
    expect(rolledReopen.clock).toBe('04:30')
    expect(rolledReopen.header).toContain('enero')
    expect(rolledReopen.header).toContain('2029')
    expect(rolledReopen.selected).toBe('2')
    expect(rolledReopen.selectedDisabled).toBe(false)
    expect(rolledReopen.today).toBe('Hoy')
    const janFirstDisabled = await page.json<boolean>(`
      const dayButtons = Array.from(document.querySelectorAll('[data-date-time-panel] button[aria-selected]'))
      const janFirst = dayButtons.find(btn => btn.textContent.trim() === '1' && !btn.className.includes('text-fg-subtle'))
      return Boolean(janFirst?.disabled)
    `)
    expect(janFirstDisabled).toBe(true)

    expect(await page.json('return [window.__errors, window.__violations.filter(directive => directive.startsWith("script-src"))]')).toEqual([[], []])
  }
  finally {
    page.close()
    store.clear()
  }
}, 60_000)
