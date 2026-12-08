import type { StayPricingRule } from '~/shared/bookings'

/** The three discounts this editor sets, each one of the home's pricing rules; rules it does not show are kept. */
export const EDITOR_DISCOUNTS = {
  last_minute_percent: { label: 'Last-minute discount', detail: 'For bookings made 14 days or less before arrival', rule_type: 'BOOKED_WITHIN_AT_MOST_X_DAYS', threshold_one: 14 },
  weekly_percent: { label: 'Weekly discount', detail: 'For stays of 7 nights or more', rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7 },
  monthly_percent: { label: 'Monthly discount', detail: 'For stays of 28 nights or more', rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 28 },
} as const
export type EditorDiscounts = Partial<Record<keyof typeof EDITOR_DISCOUNTS, number>>

const shown = (rule: StayPricingRule) => (Object.keys(EDITOR_DISCOUNTS) as Array<keyof typeof EDITOR_DISCOUNTS>)
  .find(key => EDITOR_DISCOUNTS[key].rule_type === rule.rule_type && EDITOR_DISCOUNTS[key].threshold_one === rule.threshold_one)

export function editorDiscounts(rules: readonly StayPricingRule[] | undefined): EditorDiscounts {
  return Object.fromEntries((rules ?? []).flatMap((rule) => { const key = shown(rule); return key ? [[key, rule.price_change]] : [] }))
}

export function editorPricingRules(discounts: EditorDiscounts, previous: readonly StayPricingRule[] | undefined): StayPricingRule[] {
  return [
    ...(previous ?? []).filter(rule => !shown(rule)),
    ...(Object.keys(EDITOR_DISCOUNTS) as Array<keyof typeof EDITOR_DISCOUNTS>).flatMap(key => discounts[key]
      ? [{ rule_type: EDITOR_DISCOUNTS[key].rule_type, threshold_one: EDITOR_DISCOUNTS[key].threshold_one, price_change: discounts[key] }] : []),
  ]
}
