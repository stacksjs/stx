# Charts

`@stacksjs/components` ships four chart components drawn as SVG with no dependency: `<LineChart>`, `<AreaChart>`, `<BarChart>` and `<Sparkline>`.

```stx
<script server>
const latency = await Monitor.latency(monitor.id) // [{ checked_at, ms }, ...]
</script>

<AreaChart :data="latency" x="checked_at" y="ms" formatY="duration" label="Response time" :height="200" />
```

## How they render

The chart is drawn on the server: the SVG is in the HTML, so it is visible before any script runs and costs nothing to hydrate when nobody touches it. The records and accessor functions stay on the server (`serverOnlyProps`); the browser receives a prepared model in which every label is already a string. The client script then:

1. lays the SVG out again at its container's real width, through a `ResizeObserver`, thinning x labels that would overlap;
2. draws a crosshair, point markers and a tooltip under the pointer;
3. makes the chart one tab stop whose arrow keys step through the points, announcing each.

Both halves call the same layout code (`layoutChart` in `ui/chart/core.ts`), so the point the pointer finds is the point that was drawn.

## Theming

Series colours default to the role tokens `accent`, `info`, `success`, `warning`, `danger` and `secondary`; the grid uses `line` and the labels `fg-soft`. Re-pointing those variables re-themes every chart, in light and dark mode alike. Pass `colors` or a per-series `color` to choose your own.

## Accessibility

Every chart has an accessible name (`label`), a one-sentence summary ("Requests: from 120 to 200, low 96, high 240") and a visually hidden table of the data. A sparkline is an image named by the same summary.

## Reference

Props, events and examples are in the [chart README](https://github.com/stacksjs/stx/tree/main/packages/components/src/ui/chart/README.md). `<StatCard :series>` uses `<Sparkline>` for its trend line.
