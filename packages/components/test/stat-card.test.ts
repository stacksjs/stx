/**
 * `<StatCard>` and `<StatGroup>` (stacksjs/stx#2323): every format renders
 * the expected string, a change is told in text and an arrow (colour only
 * follows `trend`), loading keeps the card's dimensions, and the card reads
 * as one phrase.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'bun:test'
import { formatChange, formatStat } from '../src/ui/stat/format'
import { layout, page, renderApp } from '../../stx/test/router/spa-harness'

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

async function render(body: string): Promise<string> {
  const app = await renderApp({
    'layouts/app.stx': layout(''),
    'components/StatCard.stx': read('stat/StatCard.stx'),
    'components/StatGroup.stx': read('stat/StatGroup.stx'),
    'components/format.ts': read('stat/format.ts'),
    'components/Skeleton.stx': read('skeleton/Skeleton.stx'),
    'components/Sparkline.stx': read('chart/Sparkline.stx'),
    'components/core.ts': read('chart/core.ts'),
    'stat/format.ts': read('stat/format.ts'),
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

describe('<StatGroup>', () => {
  it('lays cards out in a responsive grid', async () => {
    const html = await render(`<StatGroup :columns="3" label="Usage"><StatCard label="A" :value="1" /></StatGroup>`)
    expect(html).toMatch(/class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"[^>]*data-stx-stat-group[^>]*role="group" aria-label="Usage"/)
  }, 20_000)
})
