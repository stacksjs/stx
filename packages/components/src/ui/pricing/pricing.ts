/**
 * Plan data for `<PricingTable>` and `<PricingPlan>` (stacksjs/stx#2322):
 * normalising plans written the way a billing config writes them, and the
 * Intl formatting of prices, savings and feature values.
 */

export type PricingInterval = 'month' | 'year'

export interface PricingCta {
  label?: string
  href?: string
}

export interface PricingPlanInput {
  id?: string
  name: string
  description?: string
  /** Price per interval in major units: `{ month: 29, year: 290 }`. `0` is free; `null` or absent is "Custom". */
  prices?: Partial<Record<PricingInterval, number | null>>
  currency?: string
  /** Feature values by key: `true` included, `false` excluded, a number or string is the value shown. */
  features?: Record<string, boolean | number | string | null | undefined>
  /** Short lines for the card; defaults to the included features. */
  highlights?: string[]
  highlighted?: boolean
  /** A badge on a highlighted plan. Default "Most popular". */
  badge?: string
  cta?: PricingCta | string
}

export interface PricingFeatureInput {
  key: string
  label: string
  /** Appended to a number value: `requests`. */
  unit?: string
}

export interface PricingSectionInput {
  section?: string
  items: PricingFeatureInput[]
}

export interface PricedInterval {
  interval: PricingInterval
  /** `$29`, `Free` or `Custom`. */
  amount: string
  /** `/month`, `/year`, or empty for free and custom. */
  per: string
  /** For a yearly price: the monthly equivalent, `$24/month billed yearly`. */
  note: string
  spoken: string
}

export interface FeatureCell {
  kind: 'included' | 'excluded' | 'value'
  text: string
  spoken: string
}

export interface PreparedPlan {
  id: string
  name: string
  description: string
  highlighted: boolean
  badge: string
  current: boolean
  prices: PricedInterval[]
  /** Yearly saving against twelve months, `Save 17%`, or empty. */
  saving: string
  highlights: string[]
  ctaLabel: string
  ctaHref: string
  cells: FeatureCell[][]
}

const INTERVALS: PricingInterval[] = ['month', 'year']

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'plan'
}

function money(amount: number, currency: string, locale: string): string {
  const whole = Number.isInteger(amount)
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(amount)
  }
  catch {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: whole ? 0 : 2 }).format(amount)
  }
}

/** The yearly saving as a fraction of twelve monthly payments, or 0. */
export function yearlySaving(prices: PricingPlanInput['prices']): number {
  const month = prices?.month
  const year = prices?.year
  if (typeof month !== 'number' || typeof year !== 'number' || month <= 0 || year <= 0)
    return 0
  const saving = 1 - year / (month * 12)
  return saving > 0.005 ? saving : 0
}

export function formatPrice(plan: PricingPlanInput, interval: PricingInterval, locale = 'en-US'): PricedInterval {
  const currency = (plan.currency || 'USD').toUpperCase()
  const value = plan.prices?.[interval]
  if (value === null || value === undefined || !Number.isFinite(Number(value)))
    return { interval, amount: 'Custom', per: '', note: '', spoken: `${plan.name}: custom pricing` }
  const n = Number(value)
  if (n === 0)
    return { interval, amount: 'Free', per: '', note: '', spoken: `${plan.name}: free` }
  const amount = money(n, currency, locale)
  const note = interval === 'year' ? `${money(Math.round((n / 12) * 100) / 100, currency, locale)}/month billed yearly` : ''
  return { interval, amount, per: `/${interval}`, note, spoken: `${plan.name}: ${amount} per ${interval}` }
}

export function formatFeature(value: unknown, feature: PricingFeatureInput, locale = 'en-US'): FeatureCell {
  if (value === true)
    return { kind: 'included', text: '', spoken: 'Included' }
  if (value === false || value === null || value === undefined || value === '')
    return { kind: 'excluded', text: '', spoken: 'Not included' }
  const text = typeof value === 'number'
    ? `${new Intl.NumberFormat(locale).format(value)}${feature.unit ? ` ${feature.unit}` : ''}`
    : String(value)
  return { kind: 'value', text, spoken: text }
}

/** Sections as given, or one unnamed section of every feature key the plans mention. */
export function normaliseSections(sections: unknown, plans: PricingPlanInput[]): Array<{ section: string, items: PricingFeatureInput[] }> {
  if (Array.isArray(sections) && sections.length) {
    return sections
      .filter((s): s is PricingSectionInput => !!s && Array.isArray((s as PricingSectionInput).items))
      .map(s => ({ section: s.section || '', items: s.items.filter(i => i && typeof i.key === 'string').map(i => ({ ...i, label: i.label || i.key })) }))
  }
  const keys: string[] = []
  for (const plan of plans) {
    for (const key of Object.keys(plan.features || {})) {
      if (!keys.includes(key))
        keys.push(key)
    }
  }
  return keys.length ? [{ section: '', items: keys.map(key => ({ key, label: key })) }] : []
}

export function preparePlans(plansInput: unknown, sectionsInput: unknown, options: { currentPlan?: string, locale?: string } = {}): { plans: PreparedPlan[], sections: Array<{ section: string, items: PricingFeatureInput[] }>, maxSaving: number } {
  const locale = options.locale || 'en-US'
  const list = (Array.isArray(plansInput) ? plansInput : []).filter((p): p is PricingPlanInput => !!p && typeof p === 'object' && typeof (p as PricingPlanInput).name === 'string')
  const sections = normaliseSections(sectionsInput, list)
  const features = sections.flatMap(s => s.items)
  let maxSaving = 0
  const plans = list.map((plan) => {
    const id = plan.id || slug(plan.name)
    const current = !!options.currentPlan && options.currentPlan === id
    const saving = yearlySaving(plan.prices)
    maxSaving = Math.max(maxSaving, saving)
    const cta = typeof plan.cta === 'string' ? { label: plan.cta } : (plan.cta || {})
    const highlights = Array.isArray(plan.highlights) && plan.highlights.length
      ? plan.highlights.map(String)
      : features
          .map(f => ({ f, cell: formatFeature(plan.features?.[f.key], f, locale) }))
          .filter(({ cell }) => cell.kind !== 'excluded')
          .map(({ f, cell }) => cell.kind === 'value' ? `${f.label}: ${cell.text}` : f.label)
    return {
      id,
      name: plan.name,
      description: plan.description || '',
      highlighted: plan.highlighted === true,
      badge: plan.highlighted ? (plan.badge || 'Most popular') : '',
      current,
      prices: INTERVALS.map(interval => formatPrice(plan, interval, locale)),
      saving: saving ? `Save ${Math.round(saving * 100)}%` : '',
      highlights,
      ctaLabel: current ? 'Current plan' : (cta.label || (plan.prices?.month === null ? 'Contact sales' : 'Get started')),
      ctaHref: current ? '' : (cta.href || ''),
      cells: sections.map(s => s.items.map(f => formatFeature(plan.features?.[f.key], f, locale))),
    }
  })
  return { plans, sections, maxSaving }
}
