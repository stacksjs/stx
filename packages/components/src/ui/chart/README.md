# Chart

Declarative charts drawn as SVG: `<LineChart>`, `<AreaChart>`, `<BarChart>` and `<Sparkline>`. No dependency, no canvas.

- **Server-rendered first.** The SVG is drawn on the server, so a chart is visible before any script runs. The client script only lays it out again at the container's real width (a `ResizeObserver`) and adds the crosshair, tooltip and keyboard.
- **Or bound to client state.** Data a page loads in the browser can be bound (`:data="rows()"`); the chart is then drawn in the browser and again on every change.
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

### Data loaded in the browser

A page that fetches its data in the browser binds it. The server has no data, so it draws the empty (or loading) state with every other container hidden, and the chart draws itself again each time the state changes: the SVG, the legend, the summary and data table, and the loading and empty states. The crosshair, tooltip, keyboard and `hover` event keep working across redraws.

```stx
<script client>
const rows = state(null)
const busy = state(true)
onMount(async () => {
  rows.set(await (await fetch('/api/usage/daily')).json()) // [{ day, units }, ...]
  busy.set(false)
})
</script>

<LineChart :data="rows()" :loading="busy()" x="day" y="units" formatY="number" label="Requests per day" />
```

`data`, `series`, `yDomain`, `loading` and `label` can be bound; the other props are read on the server and handed to the browser. In the browser:

- `x`, `y` and series `key`s work as **keys** (`x="day"`), not as functions.
- `formatX` and `formatY` work as **format names** (`formatY="duration"`), not as functions.

A function accessor or formatter is only ever run on the server, so with client-bound data it is ignored and the default is used; in development a warning says so, once. Map the records to plain keys in the page instead (`rows.set(data.map(d => ({ day: d.date, units: d.count })))`).

`<Sparkline :data="trend()" />` takes bound `data` and `label` the same way.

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

Formatter and accessor functions run on the server: declare one in the page's `<script server>` and pass it by name (`:formatX="shortDay"`). An inline arrow (`:formatX="d => ..."`) is evaluated in the browser instead, where the chart does not read it. With server data, the records and accessors are listed in `serverOnlyProps`: the client receives only the prepared model, with every label already formatted. With client-bound data, see [Data loaded in the browser](#data-loaded-in-the-browser).

## Events

| Event | Payload |
|------|---------|
| `hover` | `{ index, datum, x, values: [{ series, value, label }] }` for the point under the pointer or keyboard focus, `null` when it leaves |

## Keyboard

The chart is a single tab stop. Arrow keys step point to point, Home and End jump to the ends, Escape clears. Each step is announced through a polite live region ("Nov 3, 2026: Requests 150, Errors 8").

## States

- **Empty**: an empty array renders `EmptyState` with `emptyText`. So does a bound `data` that is still `null`.
- **Loading**: `loading` renders a `Skeleton` at the chart's height. Bind it (`:loading="busy()"`) to show the skeleton while a page fetches.
- **Gaps**: a `null` or missing y breaks the line; a point with no neighbour is drawn as a dot, so a single datum still shows.

## Out of scope

Pie, donut, scatter, candlestick and map charts; canvas or WebGL rendering; native-screen rendering.
