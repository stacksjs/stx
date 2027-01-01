import type { StatFormat, StatTrend } from './format'

export { default as LiveStatCard } from './LiveStatCard.stx'
export { default as StatCard } from './StatCard.stx'
export { default as StatGroup } from './StatGroup.stx'
export { formatChange, formatStat, type FormattedChange, type FormattedStat, type StatFormat, type StatFormatOptions, type StatTrend } from './format'

export interface StatCardProps {
  label: string
  /** The number. A value that is not one renders as an em dash. */
  value: number | string | null
  /** Default `number`. `percent` takes a fraction (0.0042 is 0.42%); `duration` takes milliseconds; `bytes` uses SI units. */
  format?: StatFormat
  /** Appended to a `number` (`req/s`); the ISO currency for `currency` (default `USD`). */
  unit?: string
  /** BCP 47 locale for formatting. Default `en-US`. */
  locale?: string
  /** Relative change as a fraction: 0.125 is +12.5%. */
  change?: number
  /** The value to compare against when `change` is not given: 1125 against 1000 is +12.5%. */
  previous?: number
  /** What the change is measured against, e.g. `vs last week`. */
  changeLabel?: string
  /** Which direction is good news; decides colour only. Default `up-good`. */
  trend?: StatTrend
  /** Render a skeleton with the loaded card's dimensions. */
  loading?: boolean
  /** Recent values, oldest first, drawn as a sparkline beside the value. */
  series?: number[]
  /** Make the whole card a link. */
  href?: string
  className?: string
}

export interface StatGroupProps {
  /** Columns from the `lg` breakpoint, 1 to 6. Default 4. */
  columns?: number
  /** An accessible name for the group. */
  label?: string
  className?: string
}
