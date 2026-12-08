import type { PricingInterval, PricingLabels, PricingPlanInput, PricingSectionInput } from './pricing'

export { default as PricingPlan } from './PricingPlan.stx'
export { default as PricingTable } from './PricingTable.stx'
export {
  defaultPricingLabels,
  type FeatureCell,
  fillLabel,
  formatFeature,
  formatPrice,
  type PreparedPlan,
  preparePlans,
  type PricedInterval,
  type PricingCta,
  type PricingFeatureInput,
  type PricingInterval,
  type PricingLabels,
  pricingLabels,
  type PricingPlanInput,
  type PricingSectionInput,
  yearlySaving,
} from './pricing'

export interface PricingTableProps {
  plans: PricingPlanInput[]
  /** The feature matrix, grouped by section. Default: every feature key the plans mention. */
  features?: PricingSectionInput[]
  /** The interval shown first. Default `month`. */
  interval?: PricingInterval
  /** The id (or name slug) of the plan the customer is on: marked, and its call to action disabled. */
  currentPlan?: string
  /** Locale for prices and numbers. Default `en-US`. */
  locale?: string
  /** Accessible name of the section. Default `Plans`. */
  label?: string
  /** The components' own words, for a page in another language. Default English; see `defaultPricingLabels`. */
  labels?: Partial<PricingLabels>
  /** Show the monthly/yearly toggle. Default true. */
  toggle?: boolean
  /** Show the feature matrix on wide screens. Default true. */
  matrix?: boolean
  className?: string
  onSelect?: (plan: PricingPlanInput, interval: PricingInterval) => void
  onIntervalChange?: (interval: PricingInterval) => void
}

export interface PricingPlanProps {
  plan: PricingPlanInput
  features?: PricingSectionInput[]
  /** Pin the card to one interval; inside a PricingTable the table's toggle decides. */
  interval?: PricingInterval
  currentPlan?: string
  locale?: string
  /** The card's own words, for a page in another language. Default English. */
  labels?: Partial<PricingLabels>
  className?: string
}
