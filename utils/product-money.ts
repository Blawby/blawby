import type { Price, PriceSelection } from '~/shared/prices'
import { formatMinorAmount } from '~/shared/prices'
import { formatBillingTerms, offeredPrice } from '~/shared/memberships'
import { platformText } from '~/shared/platform-locales'
import type { MenuPrice } from '~/server/types/products'

/**
 * Render one resolved offer.
 *
 * Null means the caller omits the price element entirely. There is no
 * "Price on request" stand-in: text nobody supplied is not a price.
 */
export function formatProductMoney<T extends Pick<Price, 'unit_amount' | 'currency'> & Partial<Pick<Price, 'type' | 'recurring_interval' | 'recurring_interval_count'>>>(price: T | null, locale?: string, currencyDisplay?: 'narrowSymbol'): string | null {
  if (!price) return null
  // A price of zero is an explicit free offer.
  if (price.unit_amount === 0) return platformText(locale ?? 'en', 'booking.free')
  const amount = formatMinorAmount(price.unit_amount, price.currency, locale, currencyDisplay ? 'omit_whole_fraction' : undefined)
  // A membership's price is charged again each period, and says so wherever it is shown.
  return price.type === 'recurring' ? formatBillingTerms(amount, { recurring_interval: price.recurring_interval ?? null, recurring_interval_count: price.recurring_interval_count ?? null }) : amount
}

/** Card prices use the same offer selection as the chosen variant at checkout. */
export function summarizeProductPrices<T extends MenuPrice>(variants: readonly { active: boolean; prices: readonly T[] }[], selections: readonly PriceSelection[], includeInactive = false) {
  const offers = [...new Map(selections.flatMap(selection => variants.filter(variant => includeInactive || variant.active)
    // A variant with no one-time offer may be a membership's, sold for its recurring price.
    .flatMap(variant => offeredPrice(variant.prices, selection, true) ?? [])).map(offer => [offer.id, offer])).values()]
  if (!offers.length) return { lowest: null, highest: null, count: 0 }
  if (new Set(offers.map(offer => offer.currency)).size !== 1) throw new Error('A price range requires one currency')
  offers.sort((left, right) => left.unit_amount - right.unit_amount)
  return { lowest: offers[0]!, highest: offers.at(-1)!, count: offers.length }
}

export function formatProductPriceRange(summary: ReturnType<typeof summarizeProductPrices>, locale?: string, currencyDisplay?: 'narrowSymbol'): string | null {
  if (!summary.lowest || !summary.highest) return null
  const lowest = formatProductMoney(summary.lowest, locale, currencyDisplay)!
  return summary.lowest.unit_amount === summary.highest.unit_amount ? lowest : `${lowest} – ${formatProductMoney(summary.highest, locale, currencyDisplay)}`
}
