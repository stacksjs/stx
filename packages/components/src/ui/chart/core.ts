/**
 * The chart engine behind `<LineChart>`, `<AreaChart>`, `<BarChart>` and
 * `<Sparkline>` (stacksjs/stx#2318).
 *
 * Hand-built SVG with no dependency, in two halves:
 *
 *  - `buildChartModel` runs on the server. It reads the records, applies the
 *    accessors and the formatters (which may be functions, so they can only
 *    run there), works out the domains and ticks, and answers a JSON-safe
 *    model: every label already a string.
 *  - `renderChartSvg(model, width)` and `layoutChart` lay that model out at a
 *    width. The server calls them for the first paint, so a chart is visible
 *    before any script runs; the client calls them again when the container
 *    resizes, and uses the same layout to find the point under the pointer.
 *
 * Every string that reaches the SVG goes through `escapeXml`.
 */
import { formatStat, isStatFormat } from '../stat/format'

export type ChartType = 'line' | 'area' | 'bar' | 'sparkline'
export type ChartXType = 'time' | 'linear' | 'band'
export type ChartCurve = 'linear' | 'monotone' | 'step'
export type Accessor = string | ((datum: any, index: number) => unknown)
export type Formatter = string | ((value: any, index?: number) => string)

export interface ChartSeriesInput {
  key: Accessor
  label?: string
  color?: string
}

export interface ChartInput {
  type?: ChartType
  data?: unknown
  /** Key or function for the x value. Default `x`, or the index for a plain number array. */
  x?: Accessor
  /** Key or function for the y value; an array of keys draws one series each. Default `y`. */
  y?: Accessor | Accessor[]
  /** Series, each a key or `{ key, label, color }`. Overrides `y`. */
  series?: Array<Accessor | ChartSeriesInput>
  xType?: ChartXType
  /** `[min, max]`; a `null` end is worked out from the data. */
  yDomain?: [number | null | undefined, number | null | undefined]
  curve?: ChartCurve
  colors?: string[]
  /** A function, or a stat format name for y (`number`, `percent`, `duration`, `bytes`, `currency`). */
  formatX?: Formatter
  formatY?: Formatter
  height?: number
  label?: string
  locale?: string
  /** IANA zone for time labels. Default `UTC`, so the server and the browser agree. */
  timeZone?: string
  /** Approximate number of ticks on each axis. Default 5. */
  ticks?: number
  /** Draw axes and grid. Default true, false for a sparkline. */
  axes?: boolean
  /** Fill under the line. Always for an area chart; optional for a sparkline. */
  fill?: boolean
}

export interface ChartSeries {
  key: string
  label: string
  color: string
  values: Array<number | null>
  labels: string[]
}

export interface ChartTick {
  value: number
  label: string
}

export interface ChartModel {
  type: ChartType
  curve: ChartCurve
  xType: ChartXType
  height: number
  axes: boolean
  fill: boolean
  label: string
  /** Numeric x per datum: epoch ms, a number, or the band index. */
  xs: number[]
  xLabels: string[]
  xDomain: [number, number]
  yDomain: [number, number]
  xTicks: ChartTick[]
  yTicks: ChartTick[]
  series: ChartSeries[]
  /** The records, for the `hover` event. */
  data: unknown[]
}

/** Role tokens, so a chart follows dark mode and an app's palette. */
export const DEFAULT_COLORS = [
  'var(--stx-accent, #2563eb)',
  'var(--stx-info, #0891b2)',
  'var(--stx-success, #16a34a)',
  'var(--stx-warning, #d97706)',
  'var(--stx-danger, #dc2626)',
  'var(--stx-secondary, #7c3aed)',
]

const CHART_TYPES: readonly ChartType[] = ['line', 'area', 'bar', 'sparkline']
const X_TYPES: readonly ChartXType[] = ['time', 'linear', 'band']
const CURVES: readonly ChartCurve[] = ['linear', 'monotone', 'step']
const TICK_TOLERANCE = 0.000000001

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** A colour for a `style` attribute: a CSS value, never a way out of the attribute. */
function safeColor(value: string): string {
  return /^[\w#%(),.\s-]+$/.test(value) ? value : DEFAULT_COLORS[0]!
}

function read(datum: unknown, accessor: Accessor | undefined, index: number, fallback: unknown): unknown {
  if (typeof accessor === 'function')
    return accessor(datum, index)
  if (typeof accessor === 'string' && datum !== null && typeof datum === 'object')
    return (datum as Record<string, unknown>)[accessor]
  return fallback
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '')
    return null
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : null
}

function toTime(value: unknown): number | null {
  if (value instanceof Date)
    return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value) {
    const t = Date.parse(value)
    return Number.isFinite(t) ? t : null
  }
  return null
}

function accessorName(accessor: Accessor, index: number): string {
  return typeof accessor === 'string' ? accessor : `series${index + 1}`
}

/** Round step for `span / count`: 1, 2, 2.5 or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count)
  const power = 10 ** Math.floor(Math.log10(raw))
  const fraction = raw / power
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10
  return nice * power
}

/** Extend a domain to round ends and list the ticks inside it. */
export function niceLinear(min: number, max: number, count = 5): { domain: [number, number], ticks: number[] } {
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1
    min -= pad
    max += pad
  }
  const step = niceStep(max - min, count)
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  // Rounded to the step's precision, so 0.1 + 0.2 does not label as 0.30000000000000004.
  const digits = Math.max(0, -Math.floor(Math.log10(step)) + 2)
  for (let v = lo; v <= hi + step / 2; v += step)
    ticks.push(Number(v.toFixed(digits)))
  return { domain: [lo, hi], ticks }
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const TIME_STEPS = [SECOND, 5 * SECOND, 15 * SECOND, 30 * SECOND, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY]

/** Ticks on round instants: aligned multiples up to a week, then calendar months and years (UTC). */
export function timeTicks(min: number, max: number, count = 5): { ticks: number[], step: number } {
  const span = Math.max(1, max - min)
  const target = span / Math.max(1, count)
  const step = TIME_STEPS.find(s => s >= target)
  if (step) {
    const ticks: number[] = []
    for (let t = Math.ceil(min / step) * step; t <= max; t += step)
      ticks.push(t)
    return { ticks, step }
  }
  // Months: 1, 3 or 6 of them; beyond that, years.
  const months = [1, 3, 6].find(m => m * 30 * DAY >= target)
  const ticks: number[] = []
  const start = new Date(min)
  if (months) {
    let y = start.getUTCFullYear()
    let m = Math.ceil(start.getUTCMonth() / months) * months
    for (;; ) {
      const t = Date.UTC(y, m, 1)
      if (t > max)
        break
      if (t >= min)
        ticks.push(t)
      m += months
      if (m >= 12) {
        y += Math.floor(m / 12)
        m %= 12
      }
    }
    return { ticks, step: months * 30 * DAY }
  }
  const years = Math.max(1, Math.round(niceStep(span / (365 * DAY), count)))
  for (let y = Math.ceil(start.getUTCFullYear() / years) * years; Date.UTC(y, 0, 1) <= max; y += years) {
    const t = Date.UTC(y, 0, 1)
    if (t >= min)
      ticks.push(t)
  }
  return { ticks, step: years * 365 * DAY }
}

function dateFormatter(locale: string, timeZone: string, options: Intl.DateTimeFormatOptions): (t: number) => string {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat(locale, { timeZone, ...options })
  }
  catch {
    format = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options })
  }
  return t => format.format(new Date(t))
}

function tickTimeOptions(step: number): Intl.DateTimeFormatOptions {
  if (step < MINUTE)
    return { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }
  if (step < DAY)
    return { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
  if (step < 28 * DAY)
    return { month: 'short', day: 'numeric' }
  if (step < 365 * DAY)
    return { month: 'short', year: 'numeric' }
  return { year: 'numeric' }
}

function makeFormatter(formatter: Formatter | undefined, locale: string, fallback: (value: number, index?: number) => string): (value: any, index?: number) => string {
  if (typeof formatter === 'function') {
    return (value, index) => {
      try {
        return String(formatter(value, index) ?? '')
      }
      catch {
        return fallback(value, index)
      }
    }
  }
  if (isStatFormat(formatter))
    return value => formatStat(value, formatter, { locale }).short
  return fallback
}

/** Build the JSON-safe model of a chart from its props. Never throws on bad data; it draws less. */
export function buildChartModel(input: ChartInput): ChartModel {
  const type = CHART_TYPES.includes(input.type as ChartType) ? input.type as ChartType : 'line'
  const rawData = Array.isArray(input.data) ? input.data : []
  const plain = rawData.length > 0 && rawData.every(d => typeof d === 'number' || d === null)
  const locale = input.locale || 'en-US'
  const timeZone = input.timeZone || 'UTC'
  const tickCount = Math.max(2, Math.round(Number(input.ticks) || 5))
  const height = Math.max(16, Number(input.height) || (type === 'sparkline' ? 32 : 240))
  const axes = input.axes ?? type !== 'sparkline'
  const curve = CURVES.includes(input.curve as ChartCurve) ? input.curve as ChartCurve : (type === 'bar' ? 'linear' : 'monotone')
  const colors = (Array.isArray(input.colors) && input.colors.length ? input.colors : DEFAULT_COLORS).map(c => safeColor(String(c)))

  // Series: explicit, else one per y key, else `y`.
  let seriesSource: Array<Accessor | ChartSeriesInput> = [input.y as Accessor ?? 'y']
  if (Array.isArray(input.series) && input.series.length)
    seriesSource = input.series
  else if (Array.isArray(input.y))
    seriesSource = input.y
  const seriesInputs: ChartSeriesInput[] = seriesSource.map(s => (s !== null && typeof s === 'object' && 'key' in s) ? s : { key: s as Accessor })

  // x values, and which kind of axis they make.
  const xRaw = rawData.map((d, i) => plain ? i : read(d, input.x ?? 'x', i, i))
  let xType: ChartXType = X_TYPES.includes(input.xType as ChartXType) ? input.xType as ChartXType : 'linear'
  if (!input.xType) {
    if (type === 'bar')
      xType = 'band'
    else if (xRaw.some(v => v instanceof Date || (typeof v === 'string' && Number.isNaN(Number(v)) && Number.isFinite(Date.parse(v)))))
      xType = 'time'
    else if (xRaw.some(v => typeof v === 'string' && v !== '' && Number.isNaN(Number(v))))
      xType = 'band'
  }
  let xs = xRaw.map((v, i) => xType === 'band' ? i : xType === 'time' ? toTime(v) : toNumberOrNull(v))
  // A datum with no usable x cannot be placed; it is dropped, with its records.
  const keep = xs.map(v => v !== null)
  const data = rawData.filter((_, i) => keep[i])
  const xRawKept = xRaw.filter((_, i) => keep[i])
  xs = xs.filter((_, i) => keep[i])
  const xNums = xs as number[]

  const series: ChartSeries[] = seriesInputs.map((s, si) => {
    const values = data.map((d, i) => toNumberOrNull(plain ? d : read(d, s.key, i, undefined)))
    return {
      key: accessorName(s.key, si),
      label: s.label || (typeof s.key === 'string' ? s.key : `Series ${si + 1}`),
      color: s.color ? safeColor(String(s.color)) : colors[si % colors.length]!,
      values,
      labels: [],
    }
  })

  // y domain: the data, with zero in it for bars and areas, then nice ends.
  const all = series.flatMap(s => s.values).filter((v): v is number => v !== null)
  let yMin = all.length ? Math.min(...all) : 0
  let yMax = all.length ? Math.max(...all) : 1
  if (type === 'bar' || type === 'area') {
    yMin = Math.min(0, yMin)
    yMax = Math.max(0, yMax)
  }
  const fixedMin = toNumberOrNull(input.yDomain?.[0])
  const fixedMax = toNumberOrNull(input.yDomain?.[1])
  if (fixedMin !== null)
    yMin = fixedMin
  if (fixedMax !== null)
    yMax = fixedMax
  const niceY = niceLinear(yMin, yMax, tickCount)
  const yDomain: [number, number] = [fixedMin ?? niceY.domain[0], fixedMax ?? niceY.domain[1]]
  // A tick on a fixed end survives float rounding. Written out, not as an
  // exponent literal: the formatter split `1e-9` into `1e - 9`, which does not parse.
  const yTicksRaw = niceY.ticks.filter(t => t >= yDomain[0] - TICK_TOLERANCE && t <= yDomain[1] + TICK_TOLERANCE)

  const formatY = makeFormatter(input.formatY, locale, v => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v))
  const yTicks = (type === 'sparkline' ? [] : yTicksRaw).map(v => ({ value: v, label: formatY(v) }))
  for (const s of series)
    s.labels = s.values.map(v => v === null ? '—' : formatY(v))

  // x domain and ticks.
  let xDomain: [number, number]
  let xTicks: ChartTick[] = []
  let xLabels: string[]
  if (xType === 'band') {
    xDomain = [0, Math.max(1, xNums.length)]
    // Bars over days are common; a date reads as one rather than as an ISO string.
    const dayLabel = dateFormatter(locale, timeZone, { month: 'short', day: 'numeric' })
    const formatX = makeFormatter(input.formatX, locale, (_v, i) => {
      const raw = xRawKept[i ?? 0]
      const isDate = raw instanceof Date || (typeof raw === 'string' && Number.isNaN(Number(raw)) && Number.isFinite(Date.parse(raw)))
      return isDate ? dayLabel(toTime(raw)!) : String(raw ?? '')
    })
    xLabels = xRawKept.map((v, i) => formatX(v, i))
    const every = Math.max(1, Math.ceil(xNums.length / Math.max(tickCount, 8)))
    xTicks = xNums.filter((_, i) => i % every === 0).map(i => ({ value: i, label: xLabels[i]! }))
  }
  else {
    const lo = xNums.length ? Math.min(...xNums) : 0
    const hi = xNums.length ? Math.max(...xNums) : 1
    if (xType === 'time') {
      xDomain = lo === hi ? [lo - HOUR, hi + HOUR] : [lo, hi]
      const { ticks, step } = timeTicks(xDomain[0], xDomain[1], tickCount)
      const tickFormat = makeFormatter(input.formatX, locale, dateFormatter(locale, timeZone, tickTimeOptions(step)))
      const datumFormat = makeFormatter(input.formatX, locale, dateFormatter(locale, timeZone, step < DAY
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
        : { year: 'numeric', month: 'short', day: 'numeric' }))
      xTicks = ticks.map(t => ({ value: t, label: tickFormat(new Date(t)) }))
      xLabels = xNums.map((t, i) => datumFormat(new Date(t), i))
    }
    else {
      const nice = niceLinear(lo, hi, tickCount)
      xDomain = lo === hi ? nice.domain : [lo, hi]
      const formatX = makeFormatter(input.formatX, locale, v => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v))
      xTicks = nice.ticks.filter(t => t >= xDomain[0] && t <= xDomain[1]).map(t => ({ value: t, label: formatX(t) }))
      xLabels = xNums.map((v, i) => formatX(v, i))
    }
  }
  if (!axes)
    xTicks = []

  return {
    type,
    curve,
    xType,
    height,
    axes,
    fill: type === 'area' || (type !== 'bar' && input.fill === true),
    label: input.label || '',
    xs: xNums,
    xLabels,
    xDomain,
    yDomain,
    xTicks,
    yTicks,
    series,
    data: data.map(d => toJsonSafe(d)),
  }
}

function toJsonSafe(value: unknown): unknown {
  if (value instanceof Date)
    return value.toISOString()
  if (value === null || typeof value !== 'object')
    return typeof value === 'function' ? undefined : value
  try {
    return JSON.parse(JSON.stringify(value))
  }
  catch {
    return undefined
  }
}

export interface ChartLayout {
  width: number
  height: number
  left: number
  top: number
  plotWidth: number
  plotHeight: number
  /** Pixel x of datum `i` (the band centre for bars). */
  x: (i: number) => number
  /** Pixel x of an x value on a continuous axis, or a band index. */
  xValue: (value: number) => number
  y: (value: number) => number
  bandWidth: number
}

/** Where everything goes at `width`. Shared by the server render and the client's hit testing. */
export function layoutChart(model: ChartModel, width: number): ChartLayout {
  const w = Math.max(40, Math.round(width))
  const h = model.height
  const longest = model.yTicks.reduce((n, t) => Math.max(n, t.label.length), 0)
  const left = model.axes ? Math.min(96, 10 + longest * 7) : 2
  const top = model.axes ? 8 : 2
  const right = model.axes ? 12 : 2
  const bottom = model.axes ? 26 : 2
  const plotWidth = Math.max(1, w - left - right)
  const plotHeight = Math.max(1, h - top - bottom)
  const [x0, x1] = model.xDomain
  const [y0, y1] = model.yDomain
  const n = Math.max(1, model.xs.length)
  const bandWidth = model.xType === 'band' ? plotWidth / n : 0
  const xValue = model.xType === 'band'
    ? (v: number) => left + (v + 0.5) * bandWidth
    : (v: number) => left + (x1 === x0 ? plotWidth / 2 : ((v - x0) / (x1 - x0)) * plotWidth)
  const y = (v: number) => {
    const clamped = Math.min(Math.max(v, Math.min(y0, y1)), Math.max(y0, y1))
    return top + plotHeight - (y1 === y0 ? 0.5 : (clamped - y0) / (y1 - y0)) * plotHeight
  }
  return {
    width: w,
    height: h,
    left,
    top,
    plotWidth,
    plotHeight,
    x: i => xValue(model.xs[i] ?? i),
    xValue,
    y,
    bandWidth,
  }
}

const r = (n: number): string => String(Math.round(n * 100) / 100)

type Point = [number, number]

/** Runs of consecutive points, split where a value is missing. */
function segments(values: Array<number | null>, layout: ChartLayout): Point[][] {
  const runs: Point[][] = []
  let run: Point[] = []
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length)
        runs.push(run)
      run = []
      return
    }
    run.push([layout.x(i), layout.y(v)])
  })
  if (run.length)
    runs.push(run)
  return runs
}

/** Monotone cubic interpolation in x (Fritsch-Carlson), so a curve never overshoots a point. */
function monotonePath(points: Point[]): string {
  const n = points.length
  if (n < 3)
    return linearPath(points)
  const dx: number[] = []
  const slope: number[] = []
  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1]![0] - points[i]![0]
    slope[i] = dx[i] === 0 ? 0 : (points[i + 1]![1] - points[i]![1]) / dx[i]!
  }
  const tangent: number[] = [slope[0]!]
  for (let i = 1; i < n - 1; i++) {
    const a = slope[i - 1]!
    const b = slope[i]!
    if (a * b <= 0) {
      tangent[i] = 0
    }
    else {
      const w1 = 2 * dx[i]! + dx[i - 1]!
      const w2 = dx[i]! + 2 * dx[i - 1]!
      tangent[i] = (w1 + w2) / (w1 / a + w2 / b)
    }
  }
  tangent[n - 1] = slope[n - 2]!
  let d = `M${r(points[0]![0])},${r(points[0]![1])}`
  for (let i = 0; i < n - 1; i++) {
    const [xa, ya] = points[i]!
    const [xb, yb] = points[i + 1]!
    const h = dx[i]! / 3
    d += `C${r(xa + h)},${r(ya + h * tangent[i]!)},${r(xb - h)},${r(yb - h * tangent[i + 1]!)},${r(xb)},${r(yb)}`
  }
  return d
}

function linearPath(points: Point[]): string {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${r(x)},${r(y)}`).join('')
}

function stepPath(points: Point[]): string {
  let d = ''
  points.forEach(([x, y], i) => {
    if (i === 0) {
      d = `M${r(x)},${r(y)}`
      return
    }
    const mid = (points[i - 1]![0] + x) / 2
    d += `H${r(mid)}V${r(y)}H${r(x)}`
  })
  return d
}

export function curvePath(points: Point[], curve: ChartCurve): string {
  if (curve === 'step')
    return stepPath(points)
  if (curve === 'monotone')
    return monotonePath(points)
  return linearPath(points)
}

/** The whole chart as an SVG string at `width`, with the interaction layer drawn hidden. */
export function renderChartSvg(model: ChartModel, width: number): string {
  const L = layoutChart(model, width)
  const parts: string[] = []
  const baseline = L.y(Math.max(model.yDomain[0], Math.min(0, model.yDomain[1])))

  if (model.axes) {
    parts.push('<g data-chart-grid aria-hidden="true">')
    for (const t of model.yTicks) {
      const y = r(L.y(t.value))
      parts.push(`<line x1="${r(L.left)}" x2="${r(L.left + L.plotWidth)}" y1="${y}" y2="${y}" style="stroke:var(--stx-line, #e5e5e5)" stroke-width="1" />`)
      parts.push(`<text x="${r(L.left - 8)}" y="${y}" dy="0.32em" text-anchor="end" font-size="11" style="fill:var(--stx-fg-soft, #737373)">${escapeXml(t.label)}</text>`)
    }
    // At a narrow width the x labels would overlap; keep each one only if it
    // clears the last one drawn.
    let lastRight = Number.NEGATIVE_INFINITY
    for (const t of model.xTicks) {
      const half = (t.label.length * 6.5) / 2
      const px = L.xValue(t.value)
      if (px - half < lastRight + 8)
        continue
      lastRight = px + half
      const x = r(px)
      parts.push(`<text data-chart-x-tick x="${x}" y="${r(L.top + L.plotHeight + 18)}" text-anchor="middle" font-size="11" style="fill:var(--stx-fg-soft, #737373)">${escapeXml(t.label)}</text>`)
    }
    parts.push(`<line x1="${r(L.left)}" x2="${r(L.left + L.plotWidth)}" y1="${r(baseline)}" y2="${r(baseline)}" style="stroke:var(--stx-line-strong, #d4d4d4)" stroke-width="1" />`)
    parts.push('</g>')
  }

  model.series.forEach((s, si) => {
    const style = `stroke:${s.color};fill:${s.color}`
    parts.push(`<g data-chart-series="${si}" style="${style}">`)
    if (model.type === 'bar') {
      const groups = model.series.length
      const inner = L.bandWidth * 0.72
      const barW = Math.max(1, inner / groups)
      s.values.forEach((v, i) => {
        if (v === null)
          return
        const x = L.x(i) - inner / 2 + si * barW
        const y = L.y(v)
        const top = Math.min(y, baseline)
        const height = Math.max(v === 0 ? 0 : 1, Math.abs(baseline - y))
        parts.push(`<rect x="${r(x)}" y="${r(top)}" width="${r(Math.max(1, barW - 1))}" height="${r(height)}" rx="2" stroke="none" />`)
      })
    }
    else {
      for (const run of segments(s.values, L)) {
        if (model.fill && run.length > 1) {
          const line = curvePath(run, model.curve)
          const area = `${line}L${r(run[run.length - 1]![0])},${r(baseline)}L${r(run[0]![0])},${r(baseline)}Z`
          parts.push(`<path d="${area}" fill-opacity="0.16" stroke="none" />`)
        }
        if (run.length > 1)
          parts.push(`<path d="${curvePath(run, model.curve)}" fill="none" stroke-width="${model.type === 'sparkline' ? 1.5 : 2}" stroke-linejoin="round" stroke-linecap="round"${model.type === 'sparkline' ? ' vector-effect="non-scaling-stroke"' : ''} />`)
        else
          // A point with no neighbour (a single datum, or one between gaps) is a dot, or it would not show at all.
          parts.push(`<circle cx="${r(run[0]![0])}" cy="${r(run[0]![1])}" r="3" stroke="none" />`)
      }
    }
    parts.push('</g>')
  })

  // The crosshair and point markers the client moves; hidden until a datum is active.
  if (model.type !== 'sparkline') {
    parts.push(`<g data-chart-focus visibility="hidden" aria-hidden="true"><line data-chart-crosshair x1="0" x2="0" y1="${r(L.top)}" y2="${r(L.top + L.plotHeight)}" style="stroke:var(--stx-fg-soft, #737373)" stroke-width="1" stroke-dasharray="3 3" />`)
    model.series.forEach((s, si) => {
      parts.push(`<circle data-chart-marker="${si}" cx="0" cy="0" r="4" stroke-width="2" style="fill:var(--stx-panel, #fff);stroke:${s.color}" />`)
    })
    parts.push('</g>')
  }

  // A sparkline has no text, so it stretches to its box at a fixed height.
  if (model.type === 'sparkline')
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${L.width} ${L.height}" preserveAspectRatio="none" aria-hidden="true" focusable="false" style="display:block;width:100%;height:${L.height}px;overflow:visible">${parts.join('')}</svg>`
  // Scales uniformly with its container until the client lays it out again at
  // the container's real width, so text is never stretched before a script runs.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${L.width} ${L.height}" aria-hidden="true" focusable="false" data-chart-width="${L.width}" style="display:block;width:100%;height:auto;overflow:visible">${parts.join('')}</svg>`
}

/** Index of the datum nearest a pixel x. */
export function nearestIndex(model: ChartModel, layout: ChartLayout, px: number): number {
  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < model.xs.length; i++) {
    const d = Math.abs(layout.x(i) - px)
    if (d < bestDistance) {
      best = i
      bestDistance = d
    }
  }
  return best
}

/** What a datum says in words: "Mar 3, 2026: Requests 1,234, Errors 12". */
export function describeDatum(model: ChartModel, index: number): string {
  const values = model.series.map(s => `${s.label} ${s.labels[index] ?? '—'}`).join(', ')
  return `${model.xLabels[index] ?? ''}: ${values}`
}

/** A one-sentence summary for a sparkline or a chart's description. */
export function summarize(model: ChartModel): string {
  if (!model.xs.length)
    return 'No data'
  return model.series.map((s) => {
    const present = s.values.map((v, i) => [v, i] as const).filter(([v]) => v !== null) as Array<readonly [number, number]>
    if (!present.length)
      return `${s.label}: no values`
    const first = present[0]!
    const last = present[present.length - 1]!
    const low = present.reduce((a, b) => (b[0] < a[0] ? b : a))
    const high = present.reduce((a, b) => (b[0] > a[0] ? b : a))
    if (present.length === 1)
      return `${s.label}: ${s.labels[first[1]]}`
    return `${s.label}: from ${s.labels[first[1]]} to ${s.labels[last[1]]}, low ${s.labels[low[1]]}, high ${s.labels[high[1]]}`
  }).join('. ')
}

/** JSON for a `<script>`: no `</script>` or `<!--` can close or confuse the element. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export interface ChartText {
  summary: string
  /** Header row and body rows of the text alternative. */
  tableHead: string[]
  tableRows: string[][]
  legend: Array<{ label: string, color: string }>
}

export interface PreparedChart extends ChartText {
  model: ChartModel
  empty: boolean
  svg: string
  modelJson: string
}

/** The props a chart is drawn from, read the way every chart component reads them. */
export function chartInput(type: ChartType, props: Record<string, any>): ChartInput {
  const num = (v: unknown): number | undefined => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN
    return Number.isFinite(n) ? n : undefined
  }
  const yDomain = Array.isArray(props.yDomain) ? props.yDomain as [number | null, number | null] : undefined
  return {
    type,
    data: props.data,
    x: props.x,
    y: props.y,
    series: props.series,
    xType: props.xType,
    yDomain,
    curve: props.curve,
    colors: props.colors,
    formatX: props.formatX,
    formatY: props.formatY,
    height: num(props.height),
    label: props.label,
    locale: props.locale,
    timeZone: props.timeZone,
    ticks: num(props.ticks),
    fill: props.area === true || props.area === '' || props.area === 'true',
  }
}

/** The words of a chart: its summary, its data table and its legend. */
export function chartText(model: ChartModel, xLabel?: string): ChartText {
  return {
    summary: summarize(model),
    tableHead: [xLabel || (model.xType === 'time' ? 'Time' : 'X'), ...model.series.map(s => s.label)],
    tableRows: model.xs.map((_, i) => [model.xLabels[i] ?? '', ...model.series.map(s => s.labels[i] ?? '—')]),
    legend: model.series.length > 1 ? model.series.map(s => ({ label: s.label, color: s.color })) : [],
  }
}

/**
 * Everything a chart component's template needs, from its props. Each of the
 * four components calls this with its type, so they differ only in markup.
 */
export function prepareChart(type: ChartType, props: Record<string, any>, width = 640): PreparedChart {
  const model = buildChartModel(chartInput(type, props))
  const empty = model.xs.length === 0
  return {
    model,
    empty,
    svg: empty ? '' : renderChartSvg(model, width),
    modelJson: scriptJson(model),
    ...chartText(model, props.xLabel),
  }
}

/*
 * Client-bound charts.
 *
 * A chart whose `data` (or `series`, `yDomain`, `loading`, `label`) is bound
 * to client state, `<LineChart :data="rows()" x="day" y="units" />`, has no
 * data on the server: it arrives in the browser and changes there. The server
 * draws what it can (usually the empty state) with the containers the client
 * fills, and hands the client a spec: the props it needs to build the model
 * again, each one JSON. A string accessor or a stat format name travels; a
 * function cannot, so it stays on the server and the client uses the default.
 */

/** The props of a chart that can follow client state. */
export const CHART_LIVE_PROPS = ['data', 'series', 'loading', 'yDomain', 'label'] as const

/** Props whose change means building the model again, not only relabelling it. */
const MODEL_PROPS = ['data', 'series', 'yDomain']

/** The props a chart rebuilds from on the client, besides the bound ones. */
const SPEC_PROPS = ['x', 'y', 'series', 'xType', 'yDomain', 'curve', 'colors', 'formatX', 'formatY', 'height', 'label', 'locale', 'timeZone', 'ticks', 'area', 'xLabel', 'emptyText']

export interface ChartClientSpec {
  type: ChartType
  /** Which of `CHART_LIVE_PROPS` the caller bound to client state. */
  bound: string[]
  /** The other props, JSON-safe; functions left out. */
  props: Record<string, unknown>
  /** `loading` as the server read it, when it is not bound. */
  loading: boolean
}

/** The live props among a component's `$bound`. */
export function liveChartProps(bound: readonly string[] | undefined): string[] {
  return (CHART_LIVE_PROPS as readonly string[]).filter(name => Array.isArray(bound) && bound.includes(name))
}

function hasFunction(value: unknown): boolean {
  if (typeof value === 'function')
    return true
  if (Array.isArray(value))
    return value.some(item => hasFunction(item))
  if (value !== null && typeof value === 'object')
    return typeof (value as { key?: unknown }).key === 'function'
  return false
}

/* On globalThis: a dev server loads this module again with each change, and once means once. */
const warningStore = globalThis as { __stxChartWarnings?: Set<string> }
const warned = warningStore.__stxChartWarnings ??= new Set<string>()

function isDevelopment(): boolean {
  const env = typeof process !== 'undefined' ? process.env : undefined
  return !env || env.NODE_ENV !== 'production'
}

/**
 * Say once, in development, that a function accessor or formatter cannot
 * follow client-bound data: the browser rebuilds the chart without it.
 */
export function warnServerOnlyFunctions(component: string, props: Record<string, unknown>, bound: readonly string[]): string[] {
  if (!bound.some(name => MODEL_PROPS.includes(name)))
    return []
  const offending = ['x', 'y', 'series', 'formatX', 'formatY'].filter(name => !bound.includes(name) && hasFunction(props[name]))
  if (!offending.length || !isDevelopment())
    return offending
  const key = `${component}\0${offending.join(',')}`
  if (!warned.has(key)) {
    warned.add(key)
    console.warn(`[stx:${component}] ${offending.map(name => `\`${name}\``).join(', ')} ${offending.length > 1 ? 'are functions' : 'is a function'}, which only runs on the server, but the chart's data is bound to client state and is drawn in the browser, where the default is used instead. Pass a key (x="day") or a format name (formatY="duration").`)
  }
  return offending
}

/** The spec a client-bound chart rebuilds itself from, as JSON for its script. */
export function chartClientSpec(type: ChartType, props: Record<string, unknown>, bound: readonly string[], loading = false): string {
  const live = liveChartProps(bound)
  const carried: Record<string, unknown> = {}
  const keys = live.some(name => MODEL_PROPS.includes(name)) && !live.includes('data') ? [...SPEC_PROPS, 'data'] : SPEC_PROPS
  for (const name of keys) {
    const value = props[name]
    if (value === undefined || live.includes(name) || hasFunction(value))
      continue
    carried[name] = name === 'data' && Array.isArray(value) ? value.map(d => toJsonSafe(d)) : toJsonSafe(value)
  }
  const spec: ChartClientSpec = { type, bound: live, props: carried, loading }
  return scriptJson(spec)
}

/** Whether a change to `bound` props means building the model again. */
export function rebuildsModel(bound: readonly string[]): boolean {
  return bound.some(name => MODEL_PROPS.includes(name))
}

/**
 * What `<LiveSparkline>` draws a bound sparkline from: its props as the
 * server read them, JSON-safe, with the bound ones left for the browser.
 */
export function sparklineClientSpec(props: Record<string, unknown>, bound: readonly string[]): Record<string, unknown> {
  const live = ['data', 'label'].filter(name => bound.includes(name))
  if (live.includes('data'))
    warnServerOnlyFunctions('Sparkline', props, live)
  const spec: Record<string, unknown> = { bound: live }
  for (const name of ['data', 'x', 'y', 'label', 'height', 'width', 'area', 'curve', 'colors', 'formatY', 'className']) {
    const value = props[name]
    if (value === undefined || live.includes(name) || hasFunction(value))
      continue
    spec[name] = name === 'data' && Array.isArray(value) ? value.map(d => toJsonSafe(d)) : toJsonSafe(value)
  }
  return spec
}

/** A sparkline drawn from a spec and its bound data, as `<Sparkline>` draws one on the server. */
export function prepareSparkline(props: Record<string, unknown>): { empty: boolean, svg: string, height: number, label: string, description: string } {
  const chart = prepareChart('sparkline', { ...props, height: Number(props.height) || 32, area: props.area === true }, Number(props.width) || 120)
  const label = (props.label == null ? '' : String(props.label)) || 'Trend'
  return {
    empty: chart.empty,
    svg: chart.empty ? '' : chart.svg,
    height: chart.model.height,
    label,
    description: `${label}: ${chart.summary.replace(/^[^:]*:\s*/, '')}`,
  }
}
