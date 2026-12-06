/**
 * `<StatCard>` and `<StatGroup>` (stacksjs/stx#2323): every format renders
 * the expected string, a change is told in text and an arrow (colour only
 * follows `trend`), loading keeps the card's dimensions, and the card reads
 * as one phrase.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { relativeChange } from '../src/ui/stat/card'
import { formatChange, formatStat } from '../src/ui/stat/format'
import { boot, closeBrowser, layout, page, renderApp, settle } from '../../stx/test/router/spa-harness'

const UI = path.join(import.meta.dir, '..', 'src', 'ui')
const read = (file: string) => readFileSync(path.join(UI, file), 'utf-8')

describe('formatStat', () => {
  it.each([
    ['number', 12345, undefined, '12.3K', '12,345'],
    ['number', 987, 'req/s', '987 req/s', '987 req/s'],
    ['number', 2_500_000, undefined, '2.5M', '2,500,000'],
    ['percent', 0.0042, undefined, '0.42%', '0.42%'],
    ['percent', 0.375, undefined, '37.5%', '37.5%'],
    ['duration', 850, undefined, '850 ms', '850 ms'],
    ['duration', 1234, undefined, '1.2 s', '1,234 ms'],
    ['duration', 210_000, undefined, '3.5 min', '210,000 ms'],
    ['duration', 7_560_000, undefined, '2.1 h', '7,560,000 ms'],
    ['bytes', 512, undefined, '512 B', '512 bytes'],
    ['bytes', 1536, undefined, '1.5 KB', '1,536 bytes'],
    ['bytes', 4_500_000_000, undefined, '4.5 GB', '4,500,000,000 bytes'],
    ['currency', 12345.5, undefined, '$12.3K', '$12,345.50'],
    ['currency', 99, 'eur', '€99', '€99.00'],
  ] as const)('%s %p (%p) is %p, exactly %p', (format, value, unit, short, exact) => {
    expect(formatStat(value, format, { unit })).toEqual({ short, exact })
  })

  it('takes a number that arrived as a string', () => {
    expect(formatStat('12345', 'number').short).toBe('12.3K')
  })

  it('renders a missing value as missing, not as NaN or 0', () => {
    expect(formatStat(undefined, 'number')).toEqual({ short: '—', exact: '—' })
    expect(formatStat('n/a', 'bytes')).toEqual({ short: '—', exact: '—' })
  })
})

describe('formatChange', () => {
  it('says the direction in words and picks the tone by trend', () => {
    expect(formatChange(0.125, 'up-good')).toEqual({ direction: 'up', tone: 'good', text: '12.5%', spoken: 'up 12.5%' })
    expect(formatChange(-0.03, 'up-good')).toEqual({ direction: 'down', tone: 'bad', text: '3%', spoken: 'down 3%' })
    expect(formatChange(-0.03, 'down-good')!.tone).toBe('good')
    expect(formatChange(0.2, 'down-good')!.tone).toBe('bad')
    expect(formatChange(0.2, 'neutral')!.tone).toBe('neutral')
    expect(formatChange(0, 'up-good')).toEqual({ direction: 'flat', tone: 'neutral', text: '0%', spoken: 'unchanged, 0%' })
    expect(formatChange(undefined)).toBeNull()
  })
})

const FILES = {
  'layouts/app.stx': layout(''),
  'components/StatCard.stx': read('stat/StatCard.stx'),
  'components/LiveStatCard.stx': read('stat/LiveStatCard.stx'),
  'components/StatGroup.stx': read('stat/StatGroup.stx'),
  'components/card.ts': read('stat/card.ts'),
  'components/format.ts': read('stat/format.ts'),
  'components/Skeleton.stx': read('skeleton/Skeleton.stx'),
  'components/Sparkline.stx': read('chart/Sparkline.stx'),
  'components/core.ts': read('chart/core.ts'),
  'chart/core.ts': read('chart/core.ts'),
  'stat/format.ts': read('stat/format.ts'),
}

async function render(body: string): Promise<string> {
  const app = await renderApp({
    ...FILES,
    'pages/index.stx': page('app', `<div id="host">${body}</div>`),
  }, { '/': 'pages/index.stx' })
  try {
    const html = app.documents.get('/')!
    const start = html.indexOf('<div id="host">')
    return html.slice(start, html.indexOf('</main>', start) >= 0 ? html.indexOf('</main>', start) : undefined)
  }
  finally {
    await app.dispose()
  }
}

describe('<StatCard>', () => {
  it('shows the compact value with the exact one in its tooltip, and reads as one phrase', async () => {
    const html = await render(`<StatCard label="Requests" :value="12345" :change="0.125" changeLabel="vs last week" />`)
    expect(html).toMatch(/title="12,345"[^>]*>12\.3K</)
    expect(html).toContain('<span class="sr-only">Requests: 12,345, up 12.5% vs last week</span>')
    // The visible fragments are not read a second time.
    expect(html).toMatch(/<span class="mt-1 flex h-9[^"]*" aria-hidden="true">\s*<span[^>]*data-stx-stat-value/)
  }, 20_000)

  it('tells a change with an arrow and text, coloured by trend', async () => {
    const html = await render(`
      <StatCard label="Errors" :value="0.012" format="percent" :change="-0.2" trend="down-good" />
      <StatCard label="Latency" :value="1234" format="duration" :change="0.1" trend="down-good" />`)
    expect(html).toMatch(/data-stx-stat-change="down" data-tone="good"><span class="text-xs">▼<\/span>20%/)
    expect(html).toMatch(/data-stx-stat-change="up" data-tone="bad"><span class="text-xs">▲<\/span>10%/)
    expect(html).toMatch(/text-success[^"]*" data-stx-stat-change="down"/)
    expect(html).toMatch(/text-danger[^"]*" data-stx-stat-change="up"/)
    expect(html).toContain('Errors: 1.2%, down 20%')
  }, 20_000)

  it('loads as a skeleton with the loaded card\'s line heights', async () => {
    const html = await render(`<StatCard label="Sessions" loading />`)
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('Loading Sessions')
    // Same three rows at the same heights as the loaded card: h-5, h-9, h-5.
    expect(html).toMatch(/flex h-5 items-center"[\s\S]*mt-1 flex h-9 items-center"[\s\S]*mt-1 flex h-5 items-center"/)
    expect(html).toContain('bg-surface-sunken')
    expect(html).not.toContain('data-stx-stat-value')
  }, 20_000)

  it('draws series as a sparkline in the value row, coloured by the change', async () => {
    const html = await render(`<StatCard label="Latency" :value="182" format="duration" :series="[210, 190, 200, 182]" :change="-0.1" trend="down-good" />`)
    expect(html).toMatch(/data-stx-stat-value>182 ms<\/span>\s*<span class="block w-24 shrink-0" role="img"[^>]*data-stx-sparkline><svg/)
    expect(html).toContain('stroke:var(--stx-success, #16a34a)')
  }, 20_000)

  it('is a link when given href', async () => {
    const html = await render(`<StatCard label="Keys" :value="3" href="/keys" />`)
    expect(html).toMatch(/<a href="\/keys"[^>]*data-stx-stat-card/)
  }, 20_000)
})

describe('relativeChange', () => {
  it('takes change when it is a number, else works it out from previous', () => {
    expect(relativeChange(0.2, 10, 5)).toBe(0.2)
    expect(relativeChange(undefined, 1125, 1000)).toBe(0.125)
    expect(relativeChange(null, 80, -100)).toBe(1.8)
    expect(relativeChange(undefined, 5, 0)).toBeNaN()
    expect(relativeChange(undefined, null, 100)).toBeNaN()
  })
})

describe('<StatGroup>', () => {
  it('lays cards out in a responsive grid', async () => {
    const html = await render(`<StatGroup :columns="3" label="Usage"><StatCard label="A" :value="1" /></StatGroup>`)
    expect(html).toMatch(/class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"[^>]*data-stx-stat-group[^>]*role="group" aria-label="Usage"/)
  }, 20_000)
})

/*
 * Bound to client state: a dashboard that fetches its numbers in the browser,
 * `<StatCard label="Requests" :value="used()" :change="delta()" />`. A static
 * card stays scriptless and cached; a bound one is drawn by <LiveStatCard>
 * from the same view, so it formats exactly as the static card does.
 */
describe('<StatCard> bound to client state', () => {
  afterEach(() => {
    closeBrowser()
  })

  const SCRIPT = `<script client>
const used = state(null)
const before = state(null)
const delta = state(null)
const busy = state(false)
const recent = state(null)
window.set = (name, value) => ({ used, before, delta, busy, recent })[name].set(value)
</script>`

  async function mount(body: string) {
    const app = await renderApp({ ...FILES, 'pages/index.stx': page('app', `${SCRIPT}<div id="host">${body}</div>`) }, { '/': 'pages/index.stx' })
    const html = app.documents.get('/')!
    const browser = await boot(app, '/')
    await settle()
    const win = browser.window as any
    const doc = win.document
    const q = (selector: string) => doc.querySelector(selector)
    return {
      app,
      html,
      browser,
      q,
      shown: (selector: string) => !q(selector).hasAttribute('hidden'),
      text: (selector: string) => q(selector).textContent.trim(),
      set: async (name: string, value: unknown) => {
        win.set(name, value)
        await settle()
      },
    }
  }

  it('keeps a static card scriptless', async () => {
    const html = await render(`<StatCard label="Requests" :value="12345" />`)
    expect(html).not.toContain('data-stx-scope')
    expect(html).not.toContain('data-stx-stat-live')
  }, 20_000)

  it('shows the value and change as they arrive, formatted as the server formats them', async () => {
    const m = await mount(`<StatCard label="Requests" :value="used()" :change="delta()" changeLabel="vs last week" />`)
    try {
      expect(m.html).toContain('data-stx-stat-value>—</span>')
      expect(m.html).toContain('data-stx-stat-change-box hidden')
      expect(m.text('[data-stx-stat-value]')).toBe('—')

      await m.set('used', 12345)
      await m.set('delta', 0.125)
      expect(m.browser.errors).toEqual([])
      expect(m.text('[data-stx-stat-value]')).toBe('12.3K')
      expect(m.q('[data-stx-stat-value]').getAttribute('title')).toBe('12,345')
      expect(m.text('[data-stx-stat-phrase]')).toBe('Requests: 12,345, up 12.5% vs last week')
      expect(m.shown('[data-stx-stat-change-box]')).toBe(true)
      const change = m.q('[data-stx-stat-change]')
      expect(change.getAttribute('data-stx-stat-change')).toBe('up')
      expect(change.getAttribute('data-tone')).toBe('good')
      expect(change.className).toContain('text-success')
      expect(change.textContent).toBe('▲12.5%')

      await m.set('delta', -0.03)
      expect(m.q('[data-stx-stat-change]').className).toContain('text-danger')
      expect(m.text('[data-stx-stat-phrase]')).toBe('Requests: 12,345, down 3% vs last week')

      await m.set('delta', null)
      expect(m.shown('[data-stx-stat-change-box]')).toBe(false)
      expect(m.text('[data-stx-stat-phrase]')).toBe('Requests: 12,345')
    }
    finally {
      await m.app.dispose()
    }
  }, 20_000)

  it('works out the change from a bound previous value, in the card\'s format', async () => {
    const m = await mount(`<StatCard label="p95 latency" format="duration" trend="down-good" :value="used()" :previous="before()" />`)
    try {
      await m.set('before', 1000)
      await m.set('used', 1125)
      expect(m.text('[data-stx-stat-value]')).toBe('1.1 s')
      expect(m.q('[data-stx-stat-value]').getAttribute('title')).toBe('1,125 ms')
      expect(m.q('[data-stx-stat-change]').getAttribute('data-tone')).toBe('bad')
      expect(m.text('[data-stx-stat-phrase]')).toBe('p95 latency: 1,125 ms, up 12.5%')
    }
    finally {
      await m.app.dispose()
    }
  }, 20_000)

  it('follows bound loading and series', async () => {
    const m = await mount(`<StatCard label="Sessions" :value="used()" :loading="busy()" :series="recent()" :change="delta()" trend="down-good" />`)
    try {
      expect(m.shown('[data-stx-stat-loaded]')).toBe(true)
      await m.set('busy', true)
      expect(m.shown('[data-stx-stat-loading]')).toBe(true)
      expect(m.shown('[data-stx-stat-loaded]')).toBe(false)
      expect(m.text('[data-stx-stat-loading-label]')).toBe('Loading Sessions')

      await m.set('used', 182)
      await m.set('delta', -0.1)
      await m.set('recent', [210, 190, 200, 182])
      await m.set('busy', false)
      expect(m.shown('[data-stx-stat-loaded]')).toBe(true)
      expect(m.shown('[data-stx-stat-spark]')).toBe(true)
      const spark = m.q('[data-stx-stat-spark] [data-stx-sparkline]')
      expect(spark.querySelector('svg')).not.toBeNull()
      expect(spark.innerHTML).toContain('stroke:var(--stx-success, #16a34a)')
      expect(spark.getAttribute('aria-label')).toBe('Trend: from 210 to 182, low 182, high 210')

      await m.set('recent', [])
      expect(m.shown('[data-stx-stat-spark]')).toBe(false)
    }
    finally {
      await m.app.dispose()
    }
  }, 20_000)

  it('stays a link when given href', async () => {
    const m = await mount(`<StatCard label="Keys" :value="used()" href="/keys" />`)
    try {
      expect(m.html).toMatch(/<a href="\/keys"[^>]*data-stx-stat-card/)
      await m.set('used', 3)
      expect(m.text('a[data-stx-stat-card] [data-stx-stat-value]')).toBe('3')
    }
    finally {
      await m.app.dispose()
    }
  }, 20_000)
})
