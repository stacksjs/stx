/**
 * What a `<StatCard>` shows, from its props (stacksjs/stx#2323).
 *
 * One function for both halves: the server draws a card from it, and a card
 * whose value is bound to client state (`:value="used()"`) draws itself again
 * from it in the browser, so the two never format a number differently.
 */
import type { FormattedChange, StatFormat, StatTrend } from './format'
import { formatChange, formatStat, isStatFormat, toNumber } from './format'

export interface StatCardView {
  label: string
  format: StatFormat
  unit: string
  locale: string
  changeLabel: string
  trend: StatTrend
  shortValue: string
  exactValue: string
  change: FormattedChange | null
  changeClasses: string
  arrow: string
  /** The one phrase a screen reader reads: "Requests: 12,345, up 12.5% vs last week". */
  phrase: string
  /** Recent values for the sparkline, or null when there are not two of them. */
  series: number[] | null
  sparkColor: string
}

const TRENDS: readonly StatTrend[] = ['up-good', 'down-good', 'neutral']
const TONE_CLASSES = { good: 'text-success', bad: 'text-danger', neutral: 'text-fg-soft' }

/**
 * The relative change: `change` when it is a number, else worked out from
 * `previous` (0.125 for 1125 against 1000). NaN when neither gives one.
 */
export function relativeChange(change: unknown, value: unknown, previous: unknown): number {
  const given = toNumber(change)
  if (Number.isFinite(given))
    return given
  const before = toNumber(previous)
  const now = toNumber(value)
  if (!Number.isFinite(before) || !Number.isFinite(now) || before === 0)
    return Number.NaN
  return (now - before) / Math.abs(before)
}

export function statCardView(props: Record<string, unknown>): StatCardView {
  const label = String(props.label || '')
  const format = isStatFormat(props.format) ? props.format : 'number'
  const unit = String(props.unit || '')
  const locale = String(props.locale || 'en-US')
  const changeLabel = String(props.changeLabel || '')
  const trend = TRENDS.includes(props.trend as StatTrend) ? props.trend as StatTrend : 'up-good'

  const formatted = formatStat(props.value, format, { locale, unit })
  const change = formatChange(relativeChange(props.change, props.value, props.previous), trend, locale)
  const changeClasses = `inline-flex items-center gap-1 text-sm font-medium ${change ? TONE_CLASSES[change.tone] : ''}`.trim()
  const arrow = change ? (change.direction === 'up' ? '▲' : change.direction === 'down' ? '▼' : '–') : ''
  const spokenChange = change ? (changeLabel ? `${change.spoken} ${changeLabel}` : change.spoken) : ''
  const phrase = [`${label || 'Value'}: ${formatted.exact}`, spokenChange].filter(Boolean).join(', ')
  const series = Array.isArray(props.series) && props.series.length > 1 ? props.series as number[] : null
  const sparkColor = change && change.tone === 'bad' ? 'var(--stx-danger, #dc2626)' : change && change.tone === 'good' ? 'var(--stx-success, #16a34a)' : 'var(--stx-accent, #2563eb)'

  return {
    label,
    format,
    unit,
    locale,
    changeLabel,
    trend,
    shortValue: formatted.short,
    exactValue: formatted.exact,
    change,
    changeClasses,
    arrow,
    phrase,
    series,
    sparkColor,
  }
}

/** The props of a card that can follow client state. */
export const STAT_LIVE_PROPS = ['value', 'previous', 'change', 'trend', 'series', 'loading', 'label'] as const

/** A bound card prop as it arrives: the value itself, or the attribute's text. */
export function parseStatProp(name: string, raw: unknown): unknown {
  if (name === 'loading')
    return raw === true || raw === '' || raw === 'true'
  if (name === 'label' || name === 'trend')
    return raw == null ? '' : String(raw)
  if (name === 'series' && typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    }
    catch {
      return null
    }
  }
  return raw
}
