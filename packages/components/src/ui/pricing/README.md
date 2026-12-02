# Pricing

Plans side by side, from data: `<PricingTable>` renders a card per plan and, on wide screens, a feature matrix; `<PricingPlan>` is one card. Render them straight from your billing config so the pricing page cannot drift from what you charge.

## Usage

```stx
<script server>
import saas from '~/config/saas'

const plans = saas.plans.map(plan => ({
  id: plan.productName.toLowerCase(),
  name: plan.productName,
  description: plan.description,
  prices: {
    month: plan.pricing.find(p => p.interval === 'month')?.price / 100,
    year: plan.pricing.find(p => p.interval === 'year')?.price / 100,
  },
  features: plan.features, // { requests: 100000, sso: true, support: 'Email' }
  highlighted: plan.productName === 'Pro',
}))

const features = [
  { section: 'Usage', items: [{ key: 'requests', label: 'Requests per month', unit: 'requests' }, { key: 'keys', label: 'API keys' }] },
  { section: 'Security and support', items: [{ key: 'sso', label: 'Single sign-on' }, { key: 'support', label: 'Support' }] },
]
</script>

<PricingTable :plans="plans" :features="features" :currentPlan="team.plan" @select="startCheckout" @interval-change="track">
  <p slot="footnotes">Prices exclude VAT. Yearly plans are billed once a year.</p>
</PricingTable>
```

## Plans

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Matched against `currentPlan`; defaults to the name as a slug |
| `name` | `string` | Required |
| `description` | `string` | One line under the name |
| `prices` | `{ month?, year? }` | In major units. `0` renders "Free"; `null` or absent renders "Custom" |
| `currency` | `string` | ISO code, default `USD` |
| `features` | `Record<string, boolean \| number \| string>` | `true` included, `false` excluded, a number or string is the value shown (`100,000 requests`) |
| `highlights` | `string[]` | Lines on the card; default the included features |
| `highlighted` | `boolean` | Ring the card and show `badge` ("Most popular") |
| `cta` | `string \| { label, href }` | The call to action; a link when it has `href` |

## Props

### PricingTable
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `plans` | `Plan[]` | - | The plans |
| `features` | `{ section, items: { key, label, unit }[] }[]` | every key the plans use | The matrix rows, grouped by section |
| `interval` | `'month' \| 'year'` | `'month'` | Interval shown first |
| `currentPlan` | `string` | - | Marks that plan and disables its call to action ("Current plan") |
| `locale` | `string` | `'en-US'` | Locale for prices and numbers (`Intl`) |
| `toggle` | `boolean` | `true` | Show the monthly/yearly SegmentedControl, labelled with the best yearly saving |
| `matrix` | `boolean` | `true` | Show the feature matrix on wide screens |
| `label` | `string` | `'Plans'` | Accessible name of the section |

Slots: the default slot replaces the generated cards (use `<PricingPlan>` children to give a plan its own call to action), and `footnotes`.

Events: `select` (plan, interval) when a call to action is chosen; `interval-change` (interval).

### PricingPlan
`plan`, `features`, `interval` (pins the card to one interval; inside a table the toggle decides), `currentPlan`, `locale`, `className`. A `cta` slot replaces the call to action.

## Layout and accessibility

- Cards stack on narrow screens and sit in up to four columns on wide ones; the matrix appears from the `lg` breakpoint, under the cards.
- Both intervals' prices are in the server's HTML, and the root's `data-interval` decides which is shown, so the page is complete without script.
- The matrix is a real table: plan names are column headers, features are row headers, sections are `colgroup` headers, and included or excluded cells say so in words for a screen reader.
- Colours come from the role tokens (`panel`, `accent`, `success`, `line`), so dark mode and an app's palette follow.
