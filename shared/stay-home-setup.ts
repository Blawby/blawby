import { stayWeekendPrice, STAY_WEEKEND_ADJUSTMENT_MIN, STAY_WEEKEND_ADJUSTMENT_MAX } from './bookings'
import { majorAmountToMinor } from './prices'
import type { CurrencyCode } from './currencies'
import { uniqueMediaAssets } from './media-placement-contract'
import { z } from 'zod/mini'
import './zod'

export { STAY_WEEKEND_ADJUSTMENT_MIN, STAY_WEEKEND_ADJUSTMENT_MAX } from './bookings'

/** The entered price and adjustment are converted once to the stored nightly rates. */
export function staySetupNightlyRates(base: string, currency: CurrencyCode, adjustment = 0) {
  const basePrice = majorAmountToMinor(base.trim().replace(',', '.'), currency)
  if (basePrice < 1) throw new RangeError('Enter a positive base price')
  if (!Number.isInteger(adjustment) || adjustment < STAY_WEEKEND_ADJUSTMENT_MIN || adjustment > STAY_WEEKEND_ADJUSTMENT_MAX) {
    throw new RangeError(`Enter a weekend adjustment from ${STAY_WEEKEND_ADJUSTMENT_MIN}% to ${STAY_WEEKEND_ADJUSTMENT_MAX}%`)
  }
  const weekendPrice = stayWeekendPrice(basePrice, adjustment || undefined, currency)!
  if (!Number.isSafeInteger(weekendPrice) || weekendPrice < 1) throw new RangeError('Enter an adjustment that gives a valid weekend price')
  return { basePrice, weekendPrice }
}

export const STAY_SETUP_TITLE_LIMIT = 50
/** Airbnb's host flow asks for five photos before its next step, and a home is published with no fewer. */
export const STAY_SETUP_MIN_PHOTOS = 5

/** A home's photos as guests see them: its cover and gallery, each once, without videos. */
export function stayListingPhotos<T extends { asset_id: string; kind: string }>(home: { image: T | null; gallery: readonly T[] }): T[] {
  return uniqueMediaAssets([...(home.image ? [home.image] : []), ...home.gallery]).filter(photo => photo.kind === 'image')
}
export const STAY_SETUP_DESCRIPTION_LIMIT = 500

const choice = z.object({ value: z.string(), label: z.string(), icon: z.string() })
const field = z.object({ key: z.string(), label: z.string(), required: z.boolean() })
const count = z.object({ key: z.string(), label: z.string(), min: z.number(), max: z.number(), step: z.number() })
const actionStep = z.object({ title: z.string(), action: z.string(), detail: z.optional(z.string()) })
const ids = ['address-search', 'address', 'property', 'access', 'pin', 'visibility', 'rooms', 'amenities', 'photos', 'title', 'highlights', 'description', 'booking', 'pricing', 'discounts', 'disclosures'] as const
const draftAnswers = z.record(z.string(), z.union([z.string(), z.number()]))
export const stayHomeDraftInput = z.object({
  step: z.enum(ids),
  answers: draftAnswers,
  amenities: z.array(z.string()),
  photo_ids: z.array(z.string().check(z.trim()).check(z.minLength(1))),
  idempotency_key: z.string().check(z.trim()).check(z.minLength(1)).check(z.maxLength(200)),
})
export type StayHomeDraftInput = z.infer<typeof stayHomeDraftInput>

const step = z.discriminatedUnion('id', [
  z.extend(actionStep, { id: z.literal('highlights'), choices: z.array(choice), max_selections: z.int().check(z.positive()) }),
  z.extend(actionStep, { id: z.literal('booking'), counts: z.array(count), choices: z.array(z.extend(choice, { detail: z.string() })) }),
  z.extend(actionStep, { id: z.literal('address-search'), search_placeholder: z.string(), manual_label: z.string() }),
  z.extend(actionStep, { id: z.literal('pricing'), fields: z.array(z.extend(field, { detail: z.optional(z.string()) })), currency: z.string(), currency_symbol: z.string(), counts: z.array(count) }),
  z.extend(actionStep, { id: z.literal('discounts'), choices: z.array(z.extend(choice, { detail: z.string(), suggested_percent: z.int() })), counts: z.array(count) }),
  z.extend(actionStep, { id: z.literal('disclosures'), fields: z.array(z.extend(field, { detail_key: z.string() })), max_length: z.int().check(z.positive()) }),
  z.object({ id: z.literal('address'), title: z.string(), action: z.string(), fields: z.array(field) }),
  z.object({ id: z.literal('property'), title: z.string(), action: z.string(),
    choices: z.array(choice) }),
  z.object({ id: z.literal('access'), title: z.string(), action: z.string(), choices: z.array(z.extend(choice, { detail: z.string() })) }),
  z.object({ id: z.literal('pin'), title: z.string(), action: z.string() }),
  z.object({ id: z.literal('visibility'), title: z.string(), action: z.string() }),
  z.object({ id: z.literal('amenities'), title: z.string(), action: z.string(), groups: z.array(z.object({ label: z.string(), choices: z.array(z.extend(choice, { symbol: z.string() })) })) }),
  z.extend(actionStep, { id: z.literal('photos'), min_photos: z.int().check(z.positive()), max_photos: z.int().check(z.positive()) }),
  z.extend(actionStep, { id: z.literal('rooms'), counts: z.array(count) }),
  z.extend(actionStep, { id: z.enum(['title', 'description']), name_label: z.string(), max_length: z.int().check(z.positive()) }),
])

export const stayHomeSetupResponse = z.union([
  z.object({ steps: z.array(step).check(z.minLength(1)), defaults: draftAnswers, exit_label: z.string(), back_label: z.string(), draft: z.nullable(z.extend(z.omit(stayHomeDraftInput, { photo_ids: true }), {
    photos: z.array(z.object({ asset_id: z.string(), public_url: z.string() })), revision: z.string(), finishing: z.optional(z.literal(true)),
  })) }),
  z.object({ next: z.enum(ids), suggested_description: z.optional(z.string()) }),
  z.object({ home: z.object({ product_id: z.string(), live: z.literal(false) }), to: z.string() }),
  z.object({ to: z.string() }),
])

export type StayHomeSetupResponse = z.infer<typeof stayHomeSetupResponse>
