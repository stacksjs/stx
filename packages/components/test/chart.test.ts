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
