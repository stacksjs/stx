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

/**
 * Every word the pricing components write themselves, so a page in another
 * language passes its own. `{name}` placeholders are filled in: `{plan}` the
 * plan's name, `{amount}` a formatted price, `{percent}` a whole percentage.
 */
export interface PricingLabels {
  monthly: string
  yearly: string
  yearlySaving: string
  billingPeriod: string
  featuresCaption: string
  included: string
  notIncluded: string
  currentPlan: string
  /** After a plan's name in the feature matrix, read by screen readers only. */
  currentPlanSuffix: string
  free: string
  custom: string
  perMonth: string
  perYear: string
  yearlyNote: string
  spokenPerMonth: string
  spokenPerYear: string
  spokenFree: string
  spokenCustom: string
  mostPopular: string
  save: string
  contactSales: string
  getStarted: string
}

export const defaultPricingLabels: PricingLabels = {
  monthly: 'Monthly',
  yearly: 'Yearly',
  yearlySaving: 'Yearly (save up to {percent}%)',
  billingPeriod: 'Billing period',
  featuresCaption: 'Features by plan',
  included: 'Included',
  notIncluded: 'Not included',
  currentPlan: 'Current plan',
  currentPlanSuffix: ' (current plan)',
  free: 'Free',
  custom: 'Custom',
  perMonth: '/month',
  perYear: '/year',
  yearlyNote: '{amount}/month billed yearly',
  spokenPerMonth: '{plan}: {amount} per month',
  spokenPerYear: '{plan}: {amount} per year',
  spokenFree: '{plan}: free',
  spokenCustom: '{plan}: custom pricing',
  mostPopular: 'Most popular',
  save: 'Save {percent}%',
  contactSales: 'Contact sales',
  getStarted: 'Get started',
}

/** The defaults with any string `given` replaces; anything else in `given` is ignored. */
export function pricingLabels(given?: unknown): PricingLabels {
  const labels = { ...defaultPricingLabels }
  if (given && typeof given === 'object') {
    for (const key of Object.keys(labels) as Array<keyof PricingLabels>) {
      const value = (given as Record<string, unknown>)[key]
      if (typeof value === 'string' && value !== '')
        labels[key] = value
    }
  }
  return labels
}

/** `template` with each `{name}` replaced by `values[name]`. */
export function fillLabel(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => name in values ? String(values[name]) : whole)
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

export function formatPrice(plan: PricingPlanInput, interval: PricingInterval, locale = 'en-US', labels: PricingLabels = defaultPricingLabels): PricedInterval {
  const currency = (plan.currency || 'USD').toUpperCase()
  const value = plan.prices?.[interval]
  if (value === null || value === undefined || !Number.isFinite(Number(value)))
    return { interval, amount: labels.custom, per: '', note: '', spoken: fillLabel(labels.spokenCustom, { plan: plan.name }) }
  const n = Number(value)
  if (n === 0)
    return { interval, amount: labels.free, per: '', note: '', spoken: fillLabel(labels.spokenFree, { plan: plan.name }) }
  const amount = money(n, currency, locale)
  const note = interval === 'year' ? fillLabel(labels.yearlyNote, { amount: money(Math.round((n / 12) * 100) / 100, currency, locale) }) : ''
  const per = interval === 'year' ? labels.perYear : labels.perMonth
  const spoken = fillLabel(interval === 'year' ? labels.spokenPerYear : labels.spokenPerMonth, { plan: plan.name, amount })
  return { interval, amount, per, note, spoken }
}

export function formatFeature(value: unknown, feature: PricingFeatureInput, locale = 'en-US', labels: PricingLabels = defaultPricingLabels): FeatureCell {
  if (value === true)
    return { kind: 'included', text: '', spoken: labels.included }
  if (value === false || value === null || value === undefined || value === '')
    return { kind: 'excluded', text: '', spoken: labels.notIncluded }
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

export function preparePlans(plansInput: unknown, sectionsInput: unknown, options: { currentPlan?: string, locale?: string, labels?: Partial<PricingLabels> } = {}): { plans: PreparedPlan[], sections: Array<{ section: string, items: PricingFeatureInput[] }>, maxSaving: number } {
  const locale = options.locale || 'en-US'
  const labels = pricingLabels(options.labels)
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
      .map(f => ({ f, cell: formatFeature(plan.features?.[f.key], f, locale, labels) }))
      .filter(({ cell }) => cell.kind !== 'excluded')
      .map(({ f, cell }) => cell.kind === 'value' ? `${f.label}: ${cell.text}` : f.label)
    return {
      id,
      name: plan.name,
      description: plan.description || '',
      highlighted: plan.highlighted === true,
      badge: plan.highlighted ? (plan.badge || labels.mostPopular) : '',
      current,
      prices: INTERVALS.map(interval => formatPrice(plan, interval, locale, labels)),
      saving: saving ? fillLabel(labels.save, { percent: Math.round(saving * 100) }) : '',
      highlights,
      ctaLabel: current ? labels.currentPlan : (cta.label || (plan.prices?.month === null ? labels.contactSales : labels.getStarted)),
      ctaHref: current ? '' : (cta.href || ''),
      cells: sections.map(s => s.items.map(f => formatFeature(plan.features?.[f.key], f, locale, labels))),
    }
  })
  return { plans, sections, maxSaving }
}
