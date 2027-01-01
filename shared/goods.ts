/**
 * Physical goods, after Shopify's model: a product's options (up to three,
 * each a name and its values) multiply into variants; a tracked variant counts
 * stock per location and either stops selling at zero (`deny`) or keeps
 * selling to be made to order (`continue`); a location ships to zones of
 * countries at rates chosen by parcel weight or order subtotal.
 */
import { z } from 'zod/mini'
import './zod'

export const cartLinesSchema = z.array(z.strictObject({
  location_id: z.optional(z.string().check(z.minLength(1))),
  product_variant_id: z.string().check(z.minLength(1)),
  quantity: z.int().check(z.gte(1)).check(z.lte(99)),
})).check(z.maxLength(50)).check(z.refine(lines => new Set(lines.map(line => line.product_variant_id)).size === lines.length, 'Each cart variant must appear once'))
export type CartLine = z.infer<typeof cartLinesSchema>[number]

export const PRODUCT_OPTION_LIMITS = { options: 3, values: 100, name: 50, value: 100, variants: 100 } as const
export const INVENTORY_POLICIES = ['deny', 'continue'] as const
export type InventoryPolicy = typeof INVENTORY_POLICIES[number]
/** A variant's goods columns, in storage order (server/types/products.ts ProductVariantGoods). */
export const PRODUCT_VARIANT_GOODS_FIELDS = ['option_values', 'media_asset_id', 'weight_grams', 'length_mm', 'width_mm', 'height_mm', 'hs_code', 'country_of_origin', 'inventory_tracked', 'inventory_policy'] as const
export const DELIVERY_METHODS = ['shipping', 'pickup', 'email'] as const
export type DeliveryMethod = typeof DELIVERY_METHODS[number]
export const ORDER_STATUSES = ['pending', 'paid', 'released', 'cancelled'] as const
export type OrderStatus = typeof ORDER_STATUSES[number]

/** What a gift voucher paid toward an order, the tax in that, and what it got back. */
export interface OrderVoucher { paid: number; refunded: number; tax: number }

export interface OrderFulfillment {
  delivery_method: DeliveryMethod
  status: string
  ready_at: string | null
  fulfilled_at: string | null
}

export function pickupOrderStatus(order: OrderFulfillment) {
  if (order.delivery_method !== 'pickup') return null
  if (order.status === 'cancelled') return 'shop.order_cancelled'
  if (order.status !== 'paid') return null
  if (order.fulfilled_at) return 'shop.order_collected'
  if (order.ready_at) return 'shop.order_ready'
  return 'shop.order_paid'
}

const trimmed = (max: number) => z.string().check(z.trim()).check(z.minLength(1)).check(z.maxLength(max))

/** A swatch's colours, as Shopify's option-value swatch: one colour, or two shown half and half (a glaze pair, a two-tone shirt). */
export const swatchColorsSchema = z.array(z.string().check(z.regex(/^#[0-9a-f]{6}$/u, 'Use a colour such as #1f4e8c'))).check(z.minLength(1)).check(z.maxLength(2))

export const productOptionSchema = z.strictObject({
  name: trimmed(PRODUCT_OPTION_LIMITS.name),
  values: z.array(trimmed(PRODUCT_OPTION_LIMITS.value)).check(z.minLength(1)).check(z.maxLength(PRODUCT_OPTION_LIMITS.values)),
  /** A value's swatch, keyed by the value it shows. A value without one is shown by name. */
  swatches: z.optional(z.record(z.string(), swatchColorsSchema)),
})
export type ProductOption = z.infer<typeof productOptionSchema>

/** A product's options: distinct names, distinct values within each. */
export const productOptionsSchema = z.array(productOptionSchema).check(z.maxLength(PRODUCT_OPTION_LIMITS.options)).check(z.superRefine((options, ctx) => {
  const names = new Set<string>()
  options.forEach((option, index) => {
    const name = option.name.toLocaleLowerCase('en')
    if (names.has(name)) ctx.addIssue({ code: 'custom', path: [index, 'name'], message: `Option "${option.name}" is listed twice` })
    names.add(name)
    const values = new Set<string>()
    option.values.forEach((value, valueIndex) => {
      const key = value.toLocaleLowerCase('en')
      if (values.has(key)) ctx.addIssue({ code: 'custom', path: [index, 'values', valueIndex], message: `"${value}" is listed twice in ${option.name}` })
      values.add(key)
    })
    for (const value of Object.keys(option.swatches ?? {})) {
      if (!option.values.includes(value)) ctx.addIssue({ code: 'custom', path: [index, 'swatches', value], message: `"${value}" has a swatch but is not a value of ${option.name}` })
    }
  })
}))

export function parseProductOptions(value: string | null | undefined): ProductOption[] {
  return productOptionsSchema.parse(JSON.parse(value || '[]'))
}

export function parseOptionValues(value: string | null | undefined): string[] {
  return z.array(z.string()).check(z.maxLength(PRODUCT_OPTION_LIMITS.options)).parse(JSON.parse(value || '[]'))
}

export class TooManyVariants extends Error {}

/** Every combination of the options' values, in option order (Shopify's variant matrix). */
export function optionCombinations(options: readonly ProductOption[]): string[][] {
  // Counted before anything is built: three options of 100 values would otherwise allocate a million rows to refuse.
  const count = options.reduce((total, option) => total * option.values.length, 1)
  if (count > PRODUCT_OPTION_LIMITS.variants) throw new TooManyVariants(`These options make ${count} variants; at most ${PRODUCT_OPTION_LIMITS.variants} are allowed`)
  const combinations = options.reduce<string[][]>((rows, option) => rows.flatMap(row => option.values.map(value => [...row, value])), [[]])
  return options.length ? combinations : []
}

/** A swatch's fill: one colour, or two split down the middle. */
export function swatchBackground(colors: readonly string[]): string {
  return colors.length === 2 ? `linear-gradient(90deg, ${colors[0]} 50%, ${colors[1]} 50%)` : colors[0]!
}

/** The variant's name as Shopify titles it: its option values joined. */
export function variantTitle(optionValues: readonly string[]): string {
  return optionValues.join(' / ')
}

/** Whether each value names one of its option's values, in order. */
export function optionValuesMatch(options: readonly ProductOption[], optionValues: readonly string[]): boolean {
  return optionValues.length === options.length && options.every((option, index) => option.values.includes(optionValues[index]!))
}

export interface StockState {
  inventory_tracked: boolean
  inventory_policy: InventoryPolicy
  /** Units available across the locations that offer it; null when untracked. */
  available: number | null
}

/** How many can be bought now: unlimited when untracked or made to order. */
export function purchasableQuantity(stock: StockState): number | null {
  if (!stock.inventory_tracked || stock.inventory_policy === 'continue') return null
  return stock.available ?? 0
}

/** Of a quantity bought, the part sold past the stock on hand, which is made to order. */
export function madeToOrderQuantity(stock: StockState, quantity: number): number {
  if (!stock.inventory_tracked) return 0
  return Math.max(quantity - (stock.available ?? 0), 0)
}

export interface ShippingRateRule {
  min_weight_grams: number | null
  max_weight_grams: number | null
  min_subtotal: number | null
}

/** Shopify's rate conditions: a weight band (inclusive lower, exclusive upper) and a minimum subtotal. */
export function rateApplies(rate: ShippingRateRule, parcel: { weight_grams: number; subtotal: number }): boolean {
  return (rate.min_weight_grams === null || parcel.weight_grams >= rate.min_weight_grams)
    && (rate.max_weight_grams === null || parcel.weight_grams < rate.max_weight_grams)
    && (rate.min_subtotal === null || parcel.subtotal >= rate.min_subtotal)
}

/** Adds business days (Monday–Friday) to a local date, as shipping times are quoted. */
export function addBusinessDays(date: string, days: number): string {
  const day = new Date(`${date}T00:00:00Z`)
  let remaining = days
  while (remaining > 0) {
    day.setUTCDate(day.getUTCDate() + 1)
    const weekday = day.getUTCDay()
    if (weekday !== 0 && weekday !== 6) remaining -= 1
  }
  return day.toISOString().slice(0, 10)
}

/** An HS code as customs forms take it: 6, 8 or 10 digits, dots optional between the pairs after the first four ("6913.90", "691390.00"). */
export const HS_CODE_PATTERN = /^\d{4}\.?\d{2}(?:\.?\d{2}){0,2}$/u
export const HS_CODE_RULE = 'An HS code is 6, 8 or 10 digits, such as 6913.90'

export const countryCodeSchema = z.string().check(z.trim()).check(z.toUpperCase()).check(z.regex(/^[A-Z]{2}$/u, 'Use a two-letter country code'))

/** Stripe's shipping details, which the PaymentIntent carries and the order keeps. */
export const shippingDetailsSchema = z.strictObject({
  name: trimmed(200),
  phone: z.pipe(z.optional(z.nullable(z.string().check(z.trim()).check(z.maxLength(40)))), z.transform(value => value || null)),
  address: z.strictObject({
    line1: trimmed(200),
    line2: z.pipe(z.optional(z.nullable(z.string().check(z.trim()).check(z.maxLength(200)))), z.transform(value => value || null)),
    city: z.pipe(z.optional(z.nullable(z.string().check(z.trim()).check(z.maxLength(100)))), z.transform(value => value || null)),
    state: z.pipe(z.optional(z.nullable(z.string().check(z.trim()).check(z.maxLength(100)))), z.transform(value => value || null)),
    postal_code: z.pipe(z.optional(z.nullable(z.string().check(z.trim()).check(z.maxLength(20)))), z.transform(value => value || null)),
    country: countryCodeSchema,
  }),
})
export type ShippingDetails = z.infer<typeof shippingDetailsSchema>

/** A business location's postal address on one line, as a pickup point is shown to its buyer (Shopify's local pickup prints it). */
export function postalAddressText(address: { line1: string; line2: string | null; city: string | null; state: string | null; postal_code: string | null; country: string } | null): string | null {
  if (!address) return null
  return [address.line1, address.line2, [address.postal_code, address.city].filter(Boolean).join(' '), address.state && address.state !== address.city ? address.state : null, address.country]
    .filter(Boolean).join(', ')
}

/** A shipping address as people read it, one part per line; a state that only repeats the city is said once. */
export function shippingAddressLines(details: Pick<ShippingDetails, 'name' | 'address'>): string[] {
  const address = details.address
  return [details.name, address.line1, address.line2, [address.postal_code, address.city].filter(Boolean).join(' '),
    address.state && address.state !== address.city ? address.state : null, address.country].filter((line): line is string => Boolean(line))
}
