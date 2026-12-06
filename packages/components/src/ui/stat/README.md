# Stat

Headline numbers for a dashboard: `<StatCard>` shows one value with its label, an optional change indicator and a loading skeleton; `<StatGroup>` lays cards out in a responsive grid.

## Usage

```stx
<StatGroup label="Usage this month">
  <StatCard label="Requests" :value="1284330" :change="0.125" changeLabel="vs last month" href="/usage" />
  <StatCard label="Sessions" :value="48210" :change="-0.031" changeLabel="vs last month" />
  <StatCard label="Error rate" :value="0.0042" format="percent" :change="-0.2" trend="down-good" />
  <StatCard label="p95 latency" :value="182" format="duration" :change="0.04" trend="down-good" :series="[170, 175, 168, 182]" />
</StatGroup>

<StatCard label="Spend" :value="spend" format="currency" unit="EUR" :loading="spend === null" />
```

### Numbers loaded in the browser

A dashboard that fetches its numbers in the browser binds them. The card shows `—` until the value arrives, then the value, the change, the sparkline and the spoken phrase follow the state, formatted exactly as a server-rendered card formats them.

```stx
<script client>
const used = state(null)
const lastWeek = state(null)
const daily = state(null)
onMount(async () => {
  const usage = await (await fetch('/api/usage')).json()
  used.set(usage.requests)
  lastWeek.set(usage.previousRequests)
  daily.set(usage.daily)
})
</script>

<StatCard label="Requests" :value="used()" :previous="lastWeek()" :series="daily()" :loading="used() === null" changeLabel="vs last week" />
```

`value`, `previous`, `change`, `trend`, `series`, `loading` and `label` can be bound. A card with none of them bound stays a cached, scriptless server render; a bound one is drawn by an internal `<LiveStatCard>` with a small client script.

## Props

### StatCard
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `label` | `string` | - | What the number is |
| `value` | `number` | - | The number; a missing one renders as `—` |
| `format` | `'number' \| 'percent' \| 'duration' \| 'bytes' \| 'currency'` | `'number'` | How to format `value` |
| `unit` | `string` | - | Appended to a `number` (`req/s`); the ISO currency for `currency` (default `USD`) |
| `locale` | `string` | `'en-US'` | Locale for `Intl.NumberFormat` |
| `change` | `number` | - | Relative change as a fraction: `0.125` is +12.5% |
| `previous` | `number` | - | The value to compare against, when `change` is not given: `1125` against `1000` is +12.5% |
| `changeLabel` | `string` | - | What the change compares against, e.g. `vs last week` |
| `trend` | `'up-good' \| 'down-good' \| 'neutral'` | `'up-good'` | Which direction is good news (colour only) |
| `loading` | `boolean` | `false` | Render a skeleton with the loaded card's dimensions |
| `series` | `number[]` | - | Recent values, oldest first, drawn as a `Sparkline` beside the value (coloured by the change's tone) |
| `href` | `string` | - | Make the whole card a link |
| `className` | `string` | `''` | Additional classes |

### StatGroup
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `columns` | `number` | `4` | Columns from the `lg` breakpoint (1 to 6); one column on phones, two from `sm` |
| `label` | `string` | - | Accessible name for the group |
| `className` | `string` | `''` | Additional classes |

## Formats

| `format` | Input | Shown | Exact (tooltip) |
|---|---|---|---|
| `number` | `12345` | `12.3K` | `12,345` |
| `percent` | `0.0042` (a fraction) | `0.42%` | `0.42%` |
| `duration` | `1234` (milliseconds) | `1.2 s` | `1,234 ms` |
| `bytes` | `1536` | `1.5 KB` (SI units) | `1,536 bytes` |
| `currency` | `12345.5` | `$12.3K` | `$12,345.50` |

`formatStat(value, format, { locale, unit })` and `formatChange(change, trend)` are exported for use outside the card.

## Accessibility

- The card reads as one phrase, "Requests: 12,345, up 12.5% vs last month", from a visually hidden span; the visible fragments are `aria-hidden` so nothing is read twice.
- A change is shown as an arrow and a percentage, never by colour alone. `trend` decides only whether it is coloured as good (`text-success`) or bad (`text-danger`).
- The exact value is in the value's tooltip and in the spoken phrase.
- Colours come from the role tokens, so the card follows dark mode and an app's palette. The skeleton pulses only under `prefers-reduced-motion: no-preference`.
