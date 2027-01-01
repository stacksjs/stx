import type { Accessor, ChartCurve, ChartSeriesInput, ChartXType, Formatter } from './core'

export { default as AreaChart } from './AreaChart.stx'
export { default as BarChart } from './BarChart.stx'
export { default as LineChart } from './LineChart.stx'
export { default as LiveSparkline } from './LiveSparkline.stx'
export { default as Sparkline } from './Sparkline.stx'
export {
  buildChartModel,
  type ChartInput,
  type ChartModel,
  type ChartSeries,
  type ChartTick,
  type ChartType,
  renderChartSvg,
} from './core'
export type { HoverDetail } from './interaction'
export type { Accessor, ChartCurve, ChartSeriesInput, ChartXType, Formatter }

/**
 * `data`, `series`, `yDomain`, `loading` and `label` can be bound to client
 * state (`:data="rows()"`); the chart is then drawn in the browser, where
 * accessors work as keys and formatters as format names, not as functions.
 */
export interface ChartProps {
  /** The records, or a plain array of numbers. */
  data: unknown[]
  /** Key or function for x. Default `x`; the index for a number array. A function is server-only. */
  x?: Accessor
  /** Key or function for y; an array of keys draws a series per key. Default `y`. A function is server-only. */
  y?: Accessor | Accessor[]
  /** Series as keys or `{ key, label, color }`. Overrides `y`. */
  series?: Array<Accessor | ChartSeriesInput>
  /** Pixel height. Default 240. */
  height?: number
  /** Inferred: `band` for bars and string x, `time` for dates, else `linear`. */
  xType?: ChartXType
  /** `[min, max]`; a `null` end is taken from the data. */
  yDomain?: [number | null, number | null]
  /** Default `monotone` (`linear` for bars). */
  curve?: ChartCurve
  /** Series colours; defaults to the accent, info, success, warning, danger and secondary roles. */
  colors?: string[]
  /** Tick and tooltip labels: a function (server-only), or a stat format (`number`, `percent`, `duration`, `bytes`, `currency`). */
  formatX?: Formatter
  formatY?: Formatter
  /** The accessible name. */
  label?: string
  /** Header of the x column in the text alternative. */
  xLabel?: string
  locale?: string
  /** Zone for time labels. Default `UTC`. */
  timeZone?: string
  /** Approximate ticks per axis. Default 5. */
  ticks?: number
  loading?: boolean
  emptyText?: string
  id?: string
  className?: string
  /** The active datum as the pointer or keyboard moves; `null` when it leaves. */
  onHover?: (detail: import('./interaction').HoverDetail | null) => void
}

export interface SparklineProps {
  data: unknown[]
  x?: Accessor
  y?: Accessor
  label?: string
  /** Pixel height. Default 32. */
  height?: number
  /** Fill under the line. */
  area?: boolean
  curve?: ChartCurve
  colors?: string[]
  formatY?: Formatter
  className?: string
}
