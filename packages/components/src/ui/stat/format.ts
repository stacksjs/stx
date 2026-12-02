/**
 * Number formatting for `<StatCard>` (stacksjs/stx#2323).
 *
 * Every format answers two strings: `short`, the compact headline a card
 * shows (`12.3K`, `1.2 s`, `4.5 MB`), and `exact`, the full value for the
 * tooltip and for assistive technology (`12,345`, `1,234 ms`).
 *
 * Ratios are fractions, as `Intl.NumberFormat` takes them: a `percent` value
 * of 0.0042 is 0.42%, and a `change` of 0.125 is +12.5%.
 */

export type StatFormat = 'number' | 'percent' | 'duration' | 'bytes' | 'currency'
export type StatTrend = 'up-good' | 'down-good' | 'neutral'

export interface StatFormatOptions {
  /** BCP 47 locale. Default `en-US`. */
  locale?: string
  /** A unit appended to a `number` (`req/s`), or the ISO currency for `currency` (default `USD`). */
  unit?: string
}

export interface FormattedStat {
  short: string
  exact: string
}

const STAT_FORMATS: readonly StatFormat[] = ['number', 'percent', 'duration', 'bytes', 'currency']

export function isStatFormat(value: unknown): value is StatFormat {
  return typeof value === 'string' && (STAT_FORMATS as readonly string[]).includes(value)
}

/** A number from a prop that may have arrived as a string; NaN when it is not one. */
export function toNumber(value: unknown): number {
  if (typeof value === 'number')
    return value
  if (typeof value === 'string' && value.trim() !== '')
    return Number(value)
  return Number.NaN
}

function nf(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale, options)
  }
  catch {
    return new Intl.NumberFormat('en-US', options)
  }
}

function withUnit(text: string, unit: string): string {
  return unit ? `${text} ${unit}` : text
}

const DURATION_STEPS: Array<{ limit: number, divisor: number, unit: string }> = [
  { limit: 1000, divisor: 1, unit: 'ms' },
  { limit: 60_000, divisor: 1000, unit: 's' },
  { limit: 3_600_000, divisor: 60_000, unit: 'min' },
  { limit: 86_400_000, divisor: 3_600_000, unit: 'h' },
  { limit: Number.POSITIVE_INFINITY, divisor: 86_400_000, unit: 'd' },
]

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

/**
 * Format `value` as `format`. A value that is not a number formats as an em
 * dash, so a missing metric reads as missing rather than as "NaN" or "0".
 */
export function formatStat(value: unknown, format: StatFormat = 'number', options: StatFormatOptions = {}): FormattedStat {
  const locale = options.locale || 'en-US'
  const unit = options.unit || ''
  const n = toNumber(value)
  if (!Number.isFinite(n))
    return { short: '—', exact: '—' }

  switch (format) {
    case 'percent': {
      return {
        short: nf(locale, { style: 'percent', maximumFractionDigits: Math.abs(n) < 0.1 ? 2 : 1 }).format(n),
        exact: nf(locale, { style: 'percent', maximumFractionDigits: 4 }).format(n),
      }
    }
    case 'duration': {
      // Milliseconds in, the largest unit that keeps the number at least 1.
      const abs = Math.abs(n)
      const step = DURATION_STEPS.find(s => abs < s.limit) || DURATION_STEPS[DURATION_STEPS.length - 1]!
      const scaled = n / step.divisor
      const digits = step.unit === 'ms' ? 0 : 1
      return {
        short: `${nf(locale, { maximumFractionDigits: digits }).format(scaled)} ${step.unit}`,
        exact: `${nf(locale, { maximumFractionDigits: 3 }).format(n)} ms`,
      }
    }
    case 'bytes': {
      // Decimal (SI) units, so "KB" means 1000 bytes as it says.
      const abs = Math.abs(n)
      let index = 0
      while (index < BYTE_UNITS.length - 1 && abs >= 1000 ** (index + 1))
        index++
      const scaled = n / 1000 ** index
      return {
        short: `${nf(locale, { maximumFractionDigits: index === 0 ? 0 : 1 }).format(scaled)} ${BYTE_UNITS[index]}`,
        exact: `${nf(locale, { maximumFractionDigits: 0 }).format(n)} bytes`,
      }
    }
    case 'currency': {
      const currency = (unit || 'USD').toUpperCase()
      return {
        short: nf(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(n),
        exact: nf(locale, { style: 'currency', currency }).format(n),
      }
    }
    default: {
      return {
        short: withUnit(nf(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n), unit),
        exact: withUnit(nf(locale, { maximumFractionDigits: 6 }).format(n), unit),
      }
    }
  }
}

export type ChangeTone = 'good' | 'bad' | 'neutral'

export interface FormattedChange {
  /** `up`, `down` or `flat`. */
  direction: 'up' | 'down' | 'flat'
  /** Whether the movement is good news, by `trend`. Decides colour only. */
  tone: ChangeTone
  /** The magnitude, `12.5%`. */
  text: string
  /** The phrase for assistive technology, `up 12.5%`. */
  spoken: string
}

/** Describe a relative change (a fraction) in words that do not lean on colour. */
export function formatChange(change: unknown, trend: StatTrend = 'up-good', locale = 'en-US'): FormattedChange | null {
  const n = toNumber(change)
  if (!Number.isFinite(n))
    return null
  const direction = n > 0 ? 'up' : n < 0 ? 'down' : 'flat'
  const text = nf(locale, { style: 'percent', maximumFractionDigits: 1 }).format(Math.abs(n))
  let tone: ChangeTone = 'neutral'
  if (direction !== 'flat' && trend !== 'neutral')
    tone = (direction === 'up') === (trend === 'up-good') ? 'good' : 'bad'
  const spoken = direction === 'flat' ? `unchanged, ${text}` : `${direction} ${text}`
  return { direction, tone, text, spoken }
}
