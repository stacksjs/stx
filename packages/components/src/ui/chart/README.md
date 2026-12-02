# Chart

Declarative charts drawn as SVG: `<LineChart>`, `<AreaChart>`, `<BarChart>` and `<Sparkline>`. No dependency, no canvas.

- **Server-rendered first.** The SVG is drawn on the server, so a chart is visible before any script runs. The client script only lays it out again at the container's real width (a `ResizeObserver`) and adds the crosshair, tooltip and keyboard.
- **Themed by role tokens.** Series default to the accent, info, success, warning, danger and secondary roles; grid and labels use `line` and `fg-soft`. Dark mode and an app's palette follow without configuration.
- **Accessible.** Each chart has a name (`label`), a one-sentence summary, a visually hidden data table, and keyboard stepping that announces each point.

## Usage

```stx
<script server>
const latency = await Monitor.latency(monitor.id) // [{ checked_at, ms }, ...]
</script>

<AreaChart :data="latency" x="checked_at" y="ms" formatY="duration" label="Response time" :height="200" />
```

That is the StatusHQ monitor latency chart: one tag instead of a page of scale and path math.

### Several series

```stx
<LineChart
  :data="usage"
  x="day"
  :series="[{ key: 'requests', label: 'Requests' }, { key: 'errors', label: 'Errors', color: 'var(--stx-danger)' }]"
  label="Requests and errors per day"
  @hover="showDetail"
/>
```

### Bars

```stx
<BarChart :data="spendByMonth" x="month" y="total" formatY="currency" label="Spend per month" />
```

`x` values that are strings make a band axis; ISO dates are labelled as days.

### Sparkline

```stx
<Sparkline :data="[120, 180, 150, 210, 96, 240]" label="Requests this week" area />
```

A plain array of numbers is plotted against its index. `<StatCard :series="...">` draws one beside its value.

## Props

Shared by `LineChart`, `AreaChart` and `BarChart`:

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `data` | `object[] \| number[]` | - | The records, or numbers plotted by index |
| `x` | `string \| (d, i) => any` | `'x'` | Key or accessor for x |
| `y` | `string \| function \| string[]` | `'y'` | Key or accessor for y; an array of keys draws one series per key |
| `series` | `Array<string \| { key, label, color }>` | - | Series with labels and colours; overrides `y` |
| `height` | `number` | `240` | Pixel height |
| `xType` | `'time' \| 'linear' \| 'band'` | inferred | `band` for bars and string x, `time` for dates, else `linear` |
| `yDomain` | `[min, max]` | from data | A `null` end is taken from the data; bars and areas include zero |
| `curve` | `'monotone' \| 'linear' \| 'step'` | `'monotone'` | Line interpolation (`monotone` never overshoots a point) |
| `colors` | `string[]` | role tokens | Series colours |
| `formatX` | `(value, index) => string` | dates by span, numbers by locale | Tick and tooltip labels for x |
| `formatY` | `function \| 'number' \| 'percent' \| 'duration' \| 'bytes' \| 'currency'` | locale number | Tick and tooltip labels for y; a string uses the StatCard formats |
| `label` | `string` | `'Chart'` | Accessible name, and the caption of the data table |
| `xLabel` | `string` | `'Time'` / `'X'` | Header of the x column in the data table |
| `locale` | `string` | `'en-US'` | Number and date locale |
| `timeZone` | `string` | `'UTC'` | Zone for time labels, so the server and browser agree |
| `ticks` | `number` | `5` | Approximate ticks per axis |
| `loading` | `boolean` | `false` | Show a skeleton at the chart's height |
| `emptyText` | `string` | `'No data to show yet'` | Shown through `EmptyState` for an empty array |
| `id`, `className` | `string` | - | |

`Sparkline` takes `data`, `x`, `y`, `label`, `height` (32), `area`, `curve`, `colors`, `formatY` and `className`.

Formatter and accessor functions run on the server, so pass them as bound props (`:formatX="d => ..."`). The records and accessors are listed in `serverOnlyProps`: the client receives only the prepared model, with every label already formatted.

## Events

| Event | Payload |
|------|---------|
| `hover` | `{ index, datum, x, values: [{ series, value, label }] }` for the point under the pointer or keyboard focus, `null` when it leaves |

## Keyboard

The chart is a single tab stop. Arrow keys step point to point, Home and End jump to the ends, Escape clears. Each step is announced through a polite live region ("Nov 3, 2026: Requests 150, Errors 8").

## States

- **Empty**: an empty array renders `EmptyState` with `emptyText`.
- **Loading**: `loading` renders a `Skeleton` at the chart's height.
- **Gaps**: a `null` or missing y breaks the line; a point with no neighbour is drawn as a dot, so a single datum still shows.

## Out of scope

Pie, donut, scatter, candlestick and map charts; canvas or WebGL rendering; native-screen rendering.
