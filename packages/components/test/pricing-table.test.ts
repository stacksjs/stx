/**
 * `<PricingTable>` and `<PricingPlan>` (stacksjs/stx#2322): three plans from
 * a billing-config-shaped fixture render as cards and a feature matrix on the
 * server, the interval toggle switches prices and fires `interval-change`,
 * the current plan is marked, and the matrix has real headers.
 */
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { defaultPricingLabels, fillLabel, formatFeature, formatPrice, preparePlans, pricingLabels, yearlySaving } from '../src/ui/pricing/pricing'
import { boot, closeBrowser, layout, page, renderApp, settle } from '../../stx/test/router/spa-harness'

const UI = path.join(import.meta.dir, '..', 'src', 'ui')
const SLOW = 30_000

const PLANS = [
  { id: 'free', name: 'Free', description: 'For trying things out', prices: { month: 0, year: 0 }, features: { requests: 10000, keys: 1, sso: false, support: 'Community' } },
  { id: 'pro', name: 'Pro', description: 'For production apps', prices: { month: 29, year: 290 }, highlighted: true, cta: { label: 'Start Pro', href: '/checkout/pro' }, features: { requests: 1000000, keys: 10, sso: false, support: 'Email' } },
  { id: 'enterprise', name: 'Enterprise', prices: { month: null, year: null }, cta: 'Talk to us', features: { requests: 'Unlimited', keys: 'Unlimited', sso: true, support: 'Dedicated' } },
]
const FEATURES = [
  { section: 'Usage', items: [{ key: 'requests', label: 'Requests per month', unit: 'requests' }, { key: 'keys', label: 'API keys' }] },
  { section: 'Security and support', items: [{ key: 'sso', label: 'Single sign-on' }, { key: 'support', label: 'Support' }] },
]

describe('pricing helpers', () => {
  it('formats prices through Intl, with free and custom plans', () => {
    expect(formatPrice(PLANS[1]!, 'month')).toMatchObject({ amount: '$29', per: '/month', note: '' })
    expect(formatPrice(PLANS[1]!, 'year')).toMatchObject({ amount: '$290', per: '/year', note: '$24.17/month billed yearly' })
    expect(formatPrice(PLANS[0]!, 'month').amount).toBe('Free')
    expect(formatPrice(PLANS[2]!, 'month').amount).toBe('Custom')
    expect(formatPrice({ name: 'X', currency: 'eur', prices: { month: 9 } }, 'month', 'de-DE').amount).toBe('9\u00A0€')
  })

  it('works out the yearly saving', () => {
    expect(Math.round(yearlySaving(PLANS[1]!.prices) * 100)).toBe(17)
    expect(yearlySaving(PLANS[0]!.prices)).toBe(0)
    expect(yearlySaving({ month: 10, year: 120 })).toBe(0)
  })

  it('formats feature cells as included, excluded or a value', () => {
    expect(formatFeature(true, { key: 'a', label: 'A' })).toEqual({ kind: 'included', text: '', spoken: 'Included' })
    expect(formatFeature(false, { key: 'a', label: 'A' }).kind).toBe('excluded')
    expect(formatFeature(100000, { key: 'r', label: 'R', unit: 'requests' }).text).toBe('100,000 requests')
  })

  it('marks the current plan and relabels its call to action', () => {
    const { plans } = preparePlans(PLANS, FEATURES, { currentPlan: 'pro' })
    expect(plans[1]).toMatchObject({ current: true, ctaLabel: 'Current plan', ctaHref: '' })
    expect(plans[0]).toMatchObject({ current: false, ctaLabel: 'Get started' })
    expect(plans[2]).toMatchObject({ ctaLabel: 'Talk to us' })
  })

  it('writes its own words from the labels it is given', () => {
    expect(pricingLabels()).toEqual(defaultPricingLabels)
    expect(pricingLabels({ free: 'Kostenlos', custom: '', unknown: 'x', save: 3 })).toEqual({ ...defaultPricingLabels, free: 'Kostenlos' })
    expect(fillLabel('{plan}: {amount} pro Monat, {missing}', { plan: 'Pro', amount: '29 $' })).toBe('Pro: 29 $ pro Monat, {missing}')

    const labels = pricingLabels(GERMAN)
    expect(formatPrice(PLANS[1]!, 'year', 'de-DE', labels)).toEqual({ interval: 'year', amount: '290\u00A0$', per: '/Jahr', note: '24,17\u00A0$/Monat bei jährlicher Zahlung', spoken: 'Pro: 290\u00A0$ pro Jahr' })
    expect(formatPrice(PLANS[0]!, 'month', 'de-DE', labels)).toMatchObject({ amount: 'Kostenlos', spoken: 'Free: kostenlos' })
    expect(formatPrice(PLANS[2]!, 'month', 'de-DE', labels)).toMatchObject({ amount: 'Individuell', spoken: 'Enterprise: individueller Preis' })
    expect(formatFeature(true, FEATURES[0]!.items[0]!, 'de-DE', labels).spoken).toBe('Enthalten')
    expect(formatFeature(false, FEATURES[0]!.items[0]!, 'de-DE', labels).spoken).toBe('Nicht enthalten')

    const { plans } = preparePlans(PLANS, FEATURES, { currentPlan: 'free', locale: 'de-DE', labels: GERMAN })
    expect(plans[0]).toMatchObject({ ctaLabel: 'Aktueller Tarif' })
    expect(plans[1]).toMatchObject({ badge: 'Am beliebtesten', saving: 'Spare 17 %', ctaLabel: 'Start Pro' })
    expect(plans[2]!.cells[1]![0]!.spoken).toBe('Enthalten')
    expect(preparePlans([{ name: 'Team', prices: { month: 9 } }], [], { labels: GERMAN }).plans[0]!.ctaLabel).toBe('Loslegen')
  })
})

const GERMAN = {
  monthly: 'Monatlich',
  yearly: 'Jährlich',
  yearlySaving: 'Jährlich (bis zu {percent} % sparen)',
  billingPeriod: 'Abrechnungszeitraum',
  featuresCaption: 'Funktionen je Tarif',
  included: 'Enthalten',
  notIncluded: 'Nicht enthalten',
  currentPlan: 'Aktueller Tarif',
  currentPlanSuffix: ' (aktueller Tarif)',
  free: 'Kostenlos',
  custom: 'Individuell',
  perMonth: '/Monat',
  perYear: '/Jahr',
  yearlyNote: '{amount}/Monat bei jährlicher Zahlung',
  spokenPerMonth: '{plan}: {amount} pro Monat',
  spokenPerYear: '{plan}: {amount} pro Jahr',
  spokenFree: '{plan}: kostenlos',
  spokenCustom: '{plan}: individueller Preis',
  mostPopular: 'Am beliebtesten',
  save: 'Spare {percent} %',
  contactSales: 'Vertrieb kontaktieren',
  getStarted: 'Loslegen',
}

// Rendered from the library's own directory: SegmentedControl's stylesheet is
// a relative `src`, which a copy elsewhere cannot resolve.
const FILES = { 'layouts/app.stx': layout('') }

async function app(attrs = '', inner = '') {
  return renderApp({
    ...FILES,
    'pages/index.stx': page('app', `<script server>
const plans = ${JSON.stringify(PLANS)}
const features = ${JSON.stringify(FEATURES)}
</script>
<script client>
window.events = []
function onSelect(plan, interval) { window.events.push(['select', plan.id, interval]) }
function onInterval(interval) { window.events.push(['interval-change', interval]) }
</script>
<div id="host"><PricingTable :plans="plans" :features="features" ${attrs} @select="onSelect" @interval-change="onInterval">${inner}</PricingTable></div>`),
  }, { '/': 'pages/index.stx' }, { componentsDir: UI })
}

/*
 * The cards and the matrix: this component's own markup, not the toggle's.
 * Classes are left out. The snapshot pins structure, text, headers and state
 * attributes; a styling change (3c3e7cf66f1 moved a ring offset and a muted
 * colour) is not a change in what the table says, and failed the release.
 */
function host(html: string): string {
  const start = html.indexOf('<div class="grid grid-cols-1 gap-6')
  return html.slice(start, html.indexOf('</section>', start) + '</section>'.length)
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/stx_[a-z_]+_\d+_[a-z0-9]+/g, 'UID')
    .replace(/pricing-[a-z0-9_]+-UID/g, 'pricing-ID')
    .replace(/ class="[^"]*"/g, '')
}

afterEach(() => {
  closeBrowser()
})

describe('PricingTable', () => {
  it('renders in the words it is given, cards and matrix alike', async () => {
    const a = await app(`currentPlan="free" locale="de-DE" :labels='${JSON.stringify(GERMAN)}'`)
    try {
      const html = a.documents.get('/')!
      for (const words of ['Jährlich (bis zu 17 % sparen)', 'Monatlich', 'Abrechnungszeitraum', 'Funktionen je Tarif', '24,17\u00A0$/Monat bei jährlicher Zahlung', '/Jahr', 'Am beliebtesten', 'Spare 17 %', 'Aktueller Tarif', 'Individuell', 'Enthalten', 'Nicht enthalten'])
        expect(html).toContain(words)
      for (const words of ['Yearly', 'Monthly', 'Billing period', 'Features by plan', 'billed yearly', 'Most popular', 'Current plan', 'Not included'])
        expect(html).not.toContain(words)
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('renders the cards and the matrix on the server', async () => {
    const a = await app('currentPlan="free"')
    try {
      const html = a.documents.get('/')!
      expect(host(html)).toMatchSnapshot()
      expect(html).toContain('data-interval="month"')
      for (const name of ['Free', 'Pro', 'Enterprise'])
        expect(html).toMatch(new RegExp(`<h3[^>]*>${name}`))
      // The toggle's options, for the SegmentedControl that draws them in the browser.
      expect(html).toContain('Yearly (save up to 17%)')
      expect(html).toContain('$24.17/month billed yearly')
      expect(html).toContain('1,000,000 requests')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('gives the plan names the heading level the page outline needs', async () => {
    const a = await app('headingLevel="2"')
    try {
      const html = a.documents.get('/')!
      for (const name of ['Free', 'Pro', 'Enterprise'])
        expect(html).toMatch(new RegExp(`<h2[^>]*>${name}`))
      expect(html).not.toMatch(/<h3[^>]*>(?:Free|Pro|Enterprise)/)
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('gives the matrix column, row and group headers', async () => {
    const a = await app()
    try {
      const html = a.documents.get('/')!
      expect(html).toContain('<caption class="sr-only">Features by plan</caption>')
      expect(html.match(/<th scope="col"/g)).toHaveLength(3)
      expect(html.match(/<th scope="row"/g)).toHaveLength(4)
      expect(html).toMatch(/<th scope="colgroup" colspan="4"[^>]*>Usage<\/th>/)
      expect(html).toContain('<span class="sr-only">Included</span>')
      expect(html).toContain('<span class="sr-only">Not included</span>')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('marks the current plan and disables its call to action', async () => {
    const a = await app('currentPlan="pro"')
    try {
      const html = a.documents.get('/')!
      expect(html).toMatch(/data-stx-pricing-plan="pro"[^>]*data-current="true"/)
      expect(html).toMatch(/<button[^>]*data-pricing-cta="pro"[^>]*disabled aria-disabled="true"[^>]*>Current plan<\/button>/)
      expect(html).not.toContain('href="/checkout/pro"')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('switches the interval and fires interval-change, and select carries the plan and interval', async () => {
    const a = await app()
    try {
      const browser = await boot(a, '/')
      await settle()
      const win = browser.window as any
      const doc = win.document
      expect(browser.errors).toEqual([])
      const section = doc.querySelector('[data-stx-pricing]')
      const yearly = Array.from<any>(doc.querySelectorAll('button[aria-pressed]')).find(b => b.textContent.includes('Yearly'))
      expect(yearly).toBeTruthy()
      yearly.click()
      await settle()
      expect(section.getAttribute('data-interval')).toBe('year')
      expect(win.events).toEqual([['interval-change', 'year']])

      doc.querySelector('[data-pricing-cta="free"]').click()
      await settle()
      expect(win.events.at(-1)).toEqual(['select', 'free', 'year'])
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('takes custom cards and footnotes through slots', async () => {
    const a = await app('', `<PricingPlan :plan="plans[1]"><a slot="cta" href="/talk" data-custom-cta>Book a demo</a></PricingPlan><p slot="footnotes">Prices exclude VAT.</p>`)
    try {
      const html = a.documents.get('/')!
      expect(html).toContain('data-custom-cta>Book a demo</a>')
      expect(html).not.toContain('data-stx-pricing-cards')
      expect(html).toContain('Prices exclude VAT.')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)
})
