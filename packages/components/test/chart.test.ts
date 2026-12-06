/**
 * The chart components (stacksjs/stx#2318).
 *
 * Server first: the SVG for a fixture series is pinned by snapshot, and a
 * series with gaps, a single point and an empty array each render. Then the
 * client: the pointer and the keyboard report the nearest datum through the
 * `hover` event.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { buildChartModel, curvePath, niceLinear, renderChartSvg, summarize, timeTicks } from '../src/ui/chart/core'
import { boot, closeBrowser, layout, page, renderApp, settle } from '../../stx/test/router/spa-harness'

const UI = path.join(import.meta.dir, '..', 'src', 'ui')
const read = (file: string) => readFileSync(path.join(UI, file), 'utf-8')

const DAY = 86_400_000
const START = Date.UTC(2026, 10, 1)
const USAGE = [120, 180, 150, 210, 96, 240, 200].map((requests, i) => ({ day: new Date(START + i * DAY).toISOString(), requests, errors: Math.round(requests / 20) }))

const SLOW = 20_000

describe('chart core', () => {
  it('picks round y ticks that cover the data', () => {
    expect(niceLinear(96, 240, 5)).toEqual({ domain: [50, 250], ticks: [50, 100, 150, 200, 250] })
    expect(niceLinear(0, 0.3, 3).ticks).toEqual([0, 0.1, 0.2, 0.3])
  })

  it('puts time ticks on round instants', () => {
    const { ticks } = timeTicks(START, START + 6 * DAY, 5)
    expect(ticks.every(t => t % DAY === 0)).toBe(true)
    expect(ticks[0]).toBe(START)
    const months = timeTicks(Date.UTC(2026, 0, 15), Date.UTC(2026, 11, 15), 4).ticks
    expect(months.map(t => new Date(t).getUTCDate())).toEqual(months.map(() => 1))
  })

  it('draws a monotone curve that passes through every point', () => {
    const d = curvePath([[0, 10], [10, 0], [20, 5], [30, 5]], 'monotone')
    expect(d.startsWith('M0,10C')).toBe(true)
    for (const end of ['10,0', '20,5', '30,5'])
      expect(d).toContain(end)
  })

  it('infers a time axis from ISO dates and formats labels in UTC', () => {
    const model = buildChartModel({ type: 'line', data: USAGE, x: 'day', y: 'requests', label: 'Requests' })
    expect(model.xType).toBe('time')
    expect(model.xLabels[0]).toBe('Nov 1, 2026')
    expect(model.xTicks[0]!.label).toBe('Nov 1')
    expect(summarize(model)).toBe('requests: from 120 to 200, low 96, high 240')
  })

  it('uses a stat format or a function for y labels', () => {
    const ms = buildChartModel({ type: 'line', data: [{ x: 1, y: 1500 }, { x: 2, y: 800 }], formatY: 'duration' })
    expect(ms.series[0]!.labels).toEqual(['1.5 s', '800 ms'])
    const fn = buildChartModel({ type: 'line', data: [{ x: 1, y: 3 }], formatY: (v: number) => `${v} req` })
    expect(fn.series[0]!.labels).toEqual(['3 req'])
  })

  it('escapes every label that reaches the SVG', () => {
    const model = buildChartModel({ type: 'bar', data: [{ x: '<script>alert(1)</script>', y: 1 }] })
    const svg = renderChartSvg(model, 400)
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('&lt;script&gt;')
  })

  it('refuses a colour that would leave its style attribute', () => {
    const model = buildChartModel({ type: 'line', data: [1, 2], colors: ['red;"><script>'] })
    expect(model.series[0]!.color).toBe('var(--stx-accent, #2563eb)')
  })
})

describe('server-rendered SVG for a fixture series', () => {
  it.each(['line', 'area', 'bar'] as const)('%s chart', (type) => {
    const model = buildChartModel({ type, data: USAGE, x: 'day', y: ['requests', 'errors'], label: 'Usage' })
    expect(renderChartSvg(model, 640)).toMatchSnapshot()
  })

  it('sparkline', () => {
    const model = buildChartModel({ type: 'sparkline', data: [3, 5, 4, 8, 6, 9], fill: true })
    expect(renderChartSvg(model, 120)).toMatchSnapshot()
  })

  it('breaks the line at a gap and dots a point with no neighbour', () => {
    const data = [{ x: 0, y: 1 }, { x: 1, y: 2 }, { x: 2, y: null }, { x: 3, y: 4 }, { x: 4, y: null }, { x: 5, y: 2 }, { x: 6, y: 3 }]
    const svg = renderChartSvg(buildChartModel({ type: 'line', data }), 640)
    expect(svg.match(/<path d="M/g)).toHaveLength(2)
    expect(svg.match(/<circle cx="[\d.]+" cy="[\d.]+" r="3"/g)).toHaveLength(1)
  })

  it('renders a single point and an empty array without errors', () => {
    const one = buildChartModel({ type: 'line', data: [{ x: '2026-11-01T00:00:00Z', y: 5 }] })
    expect(renderChartSvg(one, 640)).toMatch(/<circle cx="[\d.]+" cy="[\d.]+" r="3"/)
    const none = buildChartModel({ type: 'area', data: [] })
    expect(none.xs).toEqual([])
    expect(() => renderChartSvg(none, 640)).not.toThrow()
  })
})

const FILES = {
  'layouts/app.stx': layout(''),
  'components/LineChart.stx': read('chart/LineChart.stx'),
  'components/AreaChart.stx': read('chart/AreaChart.stx'),
  'components/BarChart.stx': read('chart/BarChart.stx'),
  'components/Sparkline.stx': read('chart/Sparkline.stx'),
  'components/core.ts': read('chart/core.ts'),
  'components/interaction.ts': read('chart/interaction.ts'),
  'components/live.ts': read('chart/live.ts'),
  'components/LiveSparkline.stx': read('chart/LiveSparkline.stx'),
  'stat/format.ts': read('stat/format.ts'),
  'components/Skeleton.stx': read('skeleton/Skeleton.stx'),
  'components/EmptyState.stx': read('empty-state/EmptyState.stx'),
}

const FIXTURE = `<script server>
const usage = ${JSON.stringify(USAGE)}
</script>`

async function renderPage(body: string) {
  return renderApp({ ...FILES, 'pages/index.stx': page('app', `${FIXTURE}<div id="host">${body}</div>`) }, { '/': 'pages/index.stx' })
}

afterEach(() => {
  closeBrowser()
})

describe('chart components', () => {
  it('render the SVG, a name and a text alternative on the server', async () => {
    const app = await renderPage(`<AreaChart :data="usage" x="day" y="requests" label="Requests per day" formatY="number" />`)
    try {
      const html = app.documents.get('/')!
      expect(html).toMatch(/<figure[^>]*data-stx-chart="area"[^>]*role="group" aria-label="Requests per day"/)
      expect(html).toContain('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 240"')
      expect(html).toContain('<caption>Requests per day</caption>')
      expect(html).toContain('<td>Nov 4, 2026</td><td>210</td>')
      expect(html).toContain('requests: from 120 to 200, low 96, high 240. Use the arrow keys')
      // The records stay on the server; the client gets the prepared model.
      expect(html).not.toMatch(/data-stx-props="[^"]*requests/)
    }
    finally {
      await app.dispose()
    }
  }, SLOW)

  it('render the empty and loading states', async () => {
    const app = await renderPage(`<LineChart :data="[]" label="Latency" emptyText="No requests yet" /><BarChart :data="usage" loading label="Spend" />`)
    try {
      const html = app.documents.get('/')!
      expect(html).toContain('No requests yet')
      expect(html).toContain('Loading Spend')
      expect(html).toContain('bg-surface-sunken')
    }
    finally {
      await app.dispose()
    }
  }, SLOW)

  it('render a sparkline as a named image', async () => {
    const app = await renderPage(`<Sparkline :data="[120, 180, 96, 240]" label="Requests" area />`)
    try {
      const html = app.documents.get('/')!
      expect(html).toContain('role="img" aria-label="Requests: from 120 to 240, low 96, high 240"')
      expect(html).toContain('fill-opacity="0.16"')
    }
    finally {
      await app.dispose()
    }
  }, SLOW)

  it('report the nearest datum through hover, from the pointer and the keyboard', async () => {
    const app = await renderPage(`<script client>
window.hovers = []
function onHover(detail) { window.hovers.push(detail) }
</script>
<LineChart :data="usage" x="day" :y="['requests', 'errors']" label="Usage" @hover="onHover" />`)
    try {
      const browser = await boot(app, '/')
      await settle()
      const win = browser.window as any
      const doc = win.document
      expect(browser.errors).toEqual([])
      const figure = doc.querySelector('[data-stx-chart]')
      const svg = figure.querySelector('svg')
      const width = Number(svg.getAttribute('data-chart-width'))
      svg.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: 240, right: width, bottom: 240 })

      figure.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await settle()
      expect(win.hovers.at(-1)).toMatchObject({ index: 0, x: 'Nov 1, 2026', datum: { requests: 120 } })
      expect(win.hovers.at(-1).values).toEqual([
        { series: 'requests', value: 120, label: '120' },
        { series: 'errors', value: 6, label: '6' },
      ])
      expect(doc.querySelector('[data-stx-chart-live]').textContent).toBe('Nov 1, 2026: requests 120, errors 6')
      expect(doc.querySelector('[data-stx-chart-tooltip]').hidden).toBe(false)

      figure.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      await settle()
      expect(win.hovers.at(-1).index).toBe(6)

      // The pointer, near the fourth point: nearest wins.
      const surface = figure.querySelector('[data-stx-chart-surface]')
      const fourth = svg.querySelector('[data-chart-crosshair]')
      expect(fourth).not.toBeNull()
      surface.dispatchEvent(new win.MouseEvent('pointermove', { clientX: width / 2 + 3, bubbles: true }))
      await settle()
      expect(win.hovers.at(-1).index).toBe(3)

      figure.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await settle()
      expect(win.hovers.at(-1)).toBeNull()
    }
    finally {
      await app.dispose()
    }
  }, SLOW)
})

/*
 * Bound to client state: `<LineChart :data="rows()" ...>` on a page that
 * loads its rows in the browser. The server has no data, so it draws the
 * empty state with every other container hidden; the client draws the chart
 * each time the rows change.
 */
const LIVE_SCRIPT = `<script client>
const rows = state(null)
const busy = state(false)
const name = state('Requests per day')
const lines = state([{ key: 'requests', label: 'Requests' }])
window.hovers = []
window.setRows = next => rows.set(next)
window.setBusy = next => busy.set(next)
window.setName = next => name.set(next)
window.setLines = next => lines.set(next)
function onHover(detail) { window.hovers.push(detail) }
</script>`

async function mountLive(body: string) {
  const app = await renderApp({ ...FILES, 'pages/index.stx': page('app', `${FIXTURE}${LIVE_SCRIPT}<div id="host">${body}</div>`) }, { '/': 'pages/index.stx' })
  const html = app.documents.get('/')!
  const browser = await boot(app, '/')
  await settle()
  const win = browser.window as any
  const doc = win.document
  const figure = () => doc.querySelector('[data-stx-chart]')
  const part = (name: string) => figure().querySelector(`[data-stx-chart-${name}]`)
  return {
    app,
    html,
    browser,
    win,
    doc,
    figure,
    part,
    shown: (name: string) => !part(name).hasAttribute('hidden'),
    rows: () => Array.from<any>(part('table').querySelectorAll('tbody tr')).map(tr => Array.from<any>(tr.querySelectorAll('td')).map(td => td.textContent)),
    head: () => Array.from<any>(part('table').querySelectorAll('thead th')).map(th => th.textContent),
    set: async (fn: string, value: unknown) => {
      win[fn](value)
      await settle()
    },
  }
}

describe('chart components bound to client state', () => {
  it('render the containers the client fills, hidden, when the server has no data', async () => {
    const m = await mountLive(`<LineChart :data="rows()" x="day" y="requests" label="Requests per day" />`)
    try {
      expect(m.html).toContain('data-stx-chart-body hidden')
      expect(m.html).toContain('data-stx-chart-loading hidden')
      expect(m.html).toMatch(/<div data-stx-chart-empty >/)
      expect(m.html).toContain('No data to show yet')
      expect(m.html).toContain('data-stx-chart-surface')
      expect(m.html).toContain('data-stx-chart-table')
      expect(m.html).toMatch(/id="chart-[^"]+-summary" class="sr-only" data-stx-chart-summary/)
      // Not interactive while there is nothing to step through.
      expect(m.html).not.toMatch(/<figure[^>]*tabindex/)
      expect(m.browser.errors).toEqual([])
    }
    finally {
      await m.app.dispose()
    }
  }, SLOW)

  it('redraw the SVG, summary, table and states on every change', async () => {
    const m = await mountLive(`<LineChart :data="rows()" x="day" y="requests" formatY="number" label="Requests per day" />`)
    try {
      expect(m.shown('empty')).toBe(true)
      expect(m.shown('body')).toBe(false)

      await m.set('setRows', USAGE)
      expect(m.browser.errors).toEqual([])
      expect(m.shown('empty')).toBe(false)
      expect(m.shown('body')).toBe(true)
      expect(m.part('surface').querySelector('svg')).not.toBeNull()
      expect(m.part('surface').querySelectorAll('path').length).toBeGreaterThan(0)
      expect(m.rows()).toHaveLength(7)
      expect(m.rows()[3]).toEqual(['Nov 4, 2026', '210'])
      expect(m.head()).toEqual(['Time', 'requests'])
      expect(m.part('summary').textContent).toBe('requests: from 120 to 200, low 96, high 240. Use the arrow keys to step through the points.')
      expect(m.figure().getAttribute('role')).toBe('group')
      expect(m.figure().getAttribute('tabindex')).toBe('0')
      expect(m.figure().getAttribute('aria-label')).toBe('Requests per day')
      expect(m.figure().getAttribute('aria-describedby')).toBe(m.part('summary').id)

      await m.set('setRows', USAGE.slice(0, 3))
      expect(m.rows()).toHaveLength(3)
      expect(m.part('summary').textContent).toContain('from 120 to 150')

      await m.set('setRows', [])
      expect(m.shown('empty')).toBe(true)
      expect(m.shown('body')).toBe(false)
      expect(m.figure().hasAttribute('tabindex')).toBe(false)
      expect(m.figure().hasAttribute('role')).toBe(false)
    }
    finally {
      await m.app.dispose()
    }
  }, SLOW)

  it('keep the crosshair, tooltip, keyboard and hover across redraws, without stacking listeners', async () => {
    const m = await mountLive(`<BarChart :data="rows()" x="day" y="requests" label="Requests" @hover="onHover" />`)
    try {
      for (const rows of [USAGE.slice(0, 2), USAGE.slice(0, 5), USAGE]) await m.set('setRows', rows)
      const figure = m.figure()
      figure.dispatchEvent(new m.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      await settle()
      // One listener, so one event: the earlier drawings' were disposed.
      expect(m.win.hovers).toHaveLength(1)
      expect(m.win.hovers[0]).toMatchObject({ index: 0, datum: { requests: 120 } })
      expect(m.part('live').textContent).toBe('Nov 1: requests 120')
      expect(m.part('tooltip').hidden).toBe(false)
      expect(m.part('surface').querySelector('[data-chart-focus]').getAttribute('visibility')).toBe('visible')

      figure.dispatchEvent(new m.win.KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      await settle()
      expect(m.win.hovers.at(-1).index).toBe(6)

      // A redraw clears the active point and the tooltip.
      await m.set('setRows', USAGE.slice(0, 4))
      expect(m.part('tooltip').hidden).toBe(true)
      figure.dispatchEvent(new m.win.KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      await settle()
      expect(m.win.hovers.at(-1).index).toBe(3)
    }
    finally {
      await m.app.dispose()
    }
  }, SLOW)

  it('follow bound loading, label and series', async () => {
    const m = await mountLive(`<AreaChart :data="rows()" :loading="busy()" :label="name()" :series="lines()" x="day" formatY="duration" />`)
    try {
      await m.set('setBusy', true)
      expect(m.shown('loading')).toBe(true)
      expect(m.shown('empty')).toBe(false)
      expect(m.part('loading-label').textContent).toBe('Loading Requests per day')

      await m.set('setRows', USAGE)
      expect(m.shown('body')).toBe(false)
      await m.set('setBusy', false)
      expect(m.shown('loading')).toBe(false)
      expect(m.shown('body')).toBe(true)
      // A format name works in the browser as it does on the server.
      expect(m.rows()[0]).toEqual(['Nov 1, 2026', '120 ms'])
      expect(m.shown('legend')).toBe(false)

      await m.set('setLines', [{ key: 'requests', label: 'Requests' }, { key: 'errors', label: 'Errors', color: 'var(--stx-danger)' }])
      expect(m.shown('legend')).toBe(true)
      expect(Array.from<any>(m.part('legend').querySelectorAll('li')).map(li => li.textContent)).toEqual(['Requests', 'Errors'])
      expect(m.head()).toEqual(['Time', 'Requests', 'Errors'])
      expect(m.part('surface').querySelectorAll('[data-chart-series]')).toHaveLength(2)

      await m.set('setName', 'Traffic')
      expect(m.figure().getAttribute('aria-label')).toBe('Traffic')
      expect(m.part('table').querySelector('caption').textContent).toBe('Traffic')
    }
    finally {
      await m.app.dispose()
    }
  }, SLOW)

  it('draw a bound loading state over server data, keeping the server drawing', async () => {
    const m = await mountLive(`<LineChart :data="usage" :loading="busy()" x="day" y="requests" label="Usage" />`)
    try {
      // The server had the data: the body is drawn, the loading state hidden.
      expect(m.html).toContain('<td>Nov 4, 2026</td><td>210</td>')
      expect(m.shown('body')).toBe(true)
      await m.set('setBusy', true)
      expect(m.shown('body')).toBe(false)
      expect(m.shown('loading')).toBe(true)
      await m.set('setBusy', false)
      expect(m.shown('body')).toBe(true)
      expect(m.rows()).toHaveLength(7)
    }
    finally {
      await m.app.dispose()
    }
  }, SLOW)

  it('warn once that a function accessor stays on the server when the data is bound', async () => {
    const warnings: string[] = []
    const original = console.warn
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
    try {
      for (let i = 0; i < 2; i++) {
        const app = await renderPage(`<script server>
const perRequest = v => v + ' req'
</script><script client>
const rows = state([])
</script><LineChart :data="rows()" x="day" :formatY="perRequest" label="Requests" />`)
        await app.dispose()
      }
      const mine = warnings.filter(w => w.includes('[stx:LineChart]'))
      expect(mine).toHaveLength(1)
      expect(mine[0]).toContain('`formatY` is a function')
    }
    finally {
      console.warn = original
    }
  }, SLOW)

  it('draw a sparkline from bound data, and keep a static one scriptless', async () => {
    const m = await mountLive(`<Sparkline :data="rows()" x="day" y="requests" label="Requests" area /><Sparkline :data="[1, 2, 3]" label="Static" />`)
    try {
      const live = () => m.doc.querySelector('[data-stx-sparkline][id]')
      expect(live().getAttribute('aria-label')).toBe('Requests: no data')
      expect(live().getAttribute('data-empty')).toBe('true')
      await m.set('setRows', USAGE)
      expect(m.browser.errors).toEqual([])
      expect(live().getAttribute('aria-label')).toBe('Requests: from 120 to 200, low 96, high 240')
      expect(live().hasAttribute('data-empty')).toBe(false)
      expect(live().querySelector('svg path[fill-opacity="0.16"]')).not.toBeNull()
      // The static one is exactly what it was: no scope, no script.
      expect(m.html).toMatch(/<span class="block" role="img" aria-label="Static: from 1 to 3, low 1, high 3" data-stx-sparkline><svg/)
    }
    finally {
      await m.app.dispose()
    }
  }, SLOW)
})
