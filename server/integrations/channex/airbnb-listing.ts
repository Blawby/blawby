import { HTTPError } from 'nitro'
import { stayWeekendAdjustment, MAX_STAY_NIGHTS, STAY_CALENDAR_DAYS, STAY_STANDARD_FEE_TYPES, parseStayCalendarRules, type StayCalendarRules } from '~/shared/bookings'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import tzLookup from '@photostructure/tz-lookup'
import { isValidTimezone, addLocalDays } from '~/utils/timezone'
import { DETAIL_FIELDS, type DetailField } from '~/shared/airbnb-import'
import { AIRBNB_CANCELLATION_CATEGORIES, AIRBNB_LONG_TERM_CANCELLATION_IDS, type StayCancellationPolicy, type StayLongTermCancellationPolicy } from '~/shared/stay-listing'
import { channexAccount, channexRequest, type ChannexEnv } from './client'
import { ChannexDataError, integer, nullableString, object, received, string, type JsonRecord } from './data'

/**
 * What an Airbnb listing says about itself, read through Channex: its details,
 * its content (photos, texts, amenities, rooms) and its next 500 nights. Airbnb's listing (checked live on 2026-10-22) has
 * no time zone, email or phone: the time zone comes from the listing's
 * coordinates and the contact details from the organization, since Channex
 * requires a contact email and phone on a property before it connects to
 * Airbnb. A field still unknown after that is reported as missing for the
 * host to supply; nothing is filled in for them.
 */

/**
 * Airbnb's `property_type_category` (as Channex's `listing_details` returns it;
 * "house" and "townhouse" read live on 2026-10-25) to Channex's `property_type`,
 * whose vacation-rental values Channex documents as apartment, boat, chalet,
 * country_house, farm_stay, holiday_home, homestay and villa (Properties API).
 * Airbnb's apartments group is an apartment; its stand-alone or terraced house
 * is a holiday home. Aliases translate the two provider vocabularies; Channex validates other codes.
 */
const AIRBNB_PROPERTY_TYPES: Readonly<Record<string, string>> = {
  apartment: 'apartment', condominium: 'apartment', serviced_apartment: 'apartment', loft: 'apartment',
  house: 'holiday_home', townhouse: 'holiday_home', vacation_home: 'holiday_home', villa: 'villa', chalet: 'chalet',
  cabin: 'chalet', guest_suite: 'apartment', boutique_hotel: 'hotel', aparthotel: 'apart_hotel',
}

export interface ListingDetails {
  id: string
  title: string
  currency: string
  max_guests: number
  default_occupancy: number
  /** The base nightly rate as Airbnb states it, a decimal string. */
  nightly_rate: string
  /** Airbnb's actual listing default, independent of dated calendar exceptions. */
  minimum_nights: number
  calendar_rules: StayCalendarRules | null
  fields: Partial<Record<DetailField | 'propertyType', string>>
  missing_fields: DetailField[]
  /**
   * Airbnb's check-in window and checkout (`booking_settings.check_in_time_start`,
   * `check_in_time_end`, `check_out_time`) as local HH:MM. A start or checkout
   * Airbnb has not set is null and remains unset; a flexible or unset
   * end is null.
   */
  check_in_time: string | null
  check_in_end_time: string | null
  check_out_time: string | null
  /** Airbnb's `has_availability`: false for a listing unlisted on Airbnb, which guests cannot find or book there. */
  listed: boolean
  /**
   * Airbnb's policies (`booking_settings.cancellation_policy_settings`) as ours,
   * for stays under 28 nights and for longer ones; null where Airbnb sent none.
   */
  cancellation_policy: StayCancellationPolicy | null
  long_term_cancellation_policy: StayLongTermCancellationPolicy | null
}

/** The organization's guest contact details, which every imported home carries. */
export interface OrganizationContact {
  email: string | null
  phone: string | null
}

export interface ListingNight {
  date: string
  availability: 0 | 1
  rate: string
  minStay: number
  maxStay: number
  closedToArrival: boolean
  closedToDeparture: boolean
  /**
   * The night is closed in the imported calendar. Airbnb also reports a night unavailable while a listing
   * rule such as its booking window excludes it (availability_type 'rule', read live 2026-11-18); Airbnb
   * lifts that itself as the window moves, so it is not a block.
   */
  blocked: boolean
  manualBlock: boolean
  /** Closed because the listing's own reservation holds it (availability_type 'reservation', read live 2026-11-24); 'busy' is any other block. */
  reservation: boolean
}

function fail(statusCode: number, code: string, message: string): never {
  throw new HTTPError({ statusCode, message, data: { code } })
}

function provided<T>(read: () => T): T {
  try {
    return read()
  } catch (error) {
    if (error instanceof ChannexDataError) fail(502, 'INVALID_PROVIDER_RESPONSE', `Airbnb returned an invalid listing: ${error.message}`)
    throw error
  }
}

function amount(value: unknown, label: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new ChannexDataError(`${label} is missing or invalid (got ${received(value)}). Review the listing on Airbnb.`)
  return String(value)
}

/**
 * Airbnb states check-in hours as strings, "16", from "8" to "27" where 24 and
 * later are the small hours of the next day, or "FLEXIBLE" / "NOT_SELECTED";
 * checkout as an integer hour, 0 to 23. Channex documents both
 * (Channels.AirbnbListingBookingSettings). A word is null; anything else is
 * not a shape Airbnb sends.
 */
function hourTime(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === 'FLEXIBLE' || value === 'NOT_SELECTED') return null
  const hour = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,2}$/.test(value) ? Number(value) : Number.NaN
  if (!Number.isInteger(hour) || hour < 0 || hour > 27) throw new ChannexDataError(`${label} must be an hour or FLEXIBLE (got ${received(value)})`)
  return `${String(hour % 24).padStart(2, '0')}:00`
}

/** A known provider policy uses its matching local terms; absent or untranslated terms stay unknown. */
function airbnbPolicy<T extends string>(codes: Readonly<Partial<Record<T, string>>>, value: unknown): T | null {
  return (Object.keys(codes) as T[]).find(key => codes[key] === value) ?? null
}

/** The IANA zone at the listing's coordinates. Airbnb sends none of its own. */
function coordinateTimezone(lat: unknown, lng: unknown): string | null {
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const zone = tzLookup(lat, lng)
  return isValidTimezone(zone) ? zone : null
}

/** Channex's `listing_details` action: the listing record as Airbnb reports it, or a ChannexDataError. */
async function readListingRecord(env: ChannexEnv, channelId: string, listingId: string): Promise<JsonRecord> {
  const raw = await channexRequest(channexAccount(env, channelId), `/channels/${encodeURIComponent(channelId)}/action/listing_details?${new URLSearchParams({ listing_id: listingId })}`)
  const record = object(object(raw.data, 'Listing details').listing, 'Airbnb listing')
  if (record.id !== listingId) throw new ChannexDataError('Airbnb returned a different listing')
  return record
}

/** The listing fields Airbnb keeps from the host's own edits while connected software manages them (`locked_attributes`, e.g. `listing.wifi_network`). */
export async function lockedListingAttributes(env: ChannexEnv, channelId: string, listingId: string): Promise<string[]> {
  const locked = (await readListingRecord(env, channelId, listingId)).locked_attributes ?? []
  if (!Array.isArray(locked) || locked.some(attribute => typeof attribute !== 'string')) throw new ChannexDataError('Airbnb returned locked attributes that are not a list of names')
  return locked as string[]
}

async function listingRecord(env: ChannexEnv, channelId: string, listingId: string): Promise<JsonRecord> {
  try {
    return await readListingRecord(env, channelId, listingId)
  } catch (error) {
    return provided(() => { throw error })
  }
}

/**
 * The listing's current booking settings, including fields which
 * Channex refuses a booking-settings update without (422s seen on staging
 * 2026-10-30): who may book instantly, and the guest controls beside the pets,
 * smoking and events rules (children, infants, pet capacity). Every update
 * keeps the existing instant-book category. Airbnb also clears the guest expectations it shows
 * (water nearby, stairs...) from any update that leaves them out, so they are
 * restated as the listing has them.
 */
export async function keptBookingSettings(env: ChannexEnv, channelId: string, listingId: string): Promise<{ current: JsonRecord; instantBooking: string; guestControls: JsonRecord; expectations: unknown[] }> {
  const listing = await readListingRecord(env, channelId, listingId)
  const booking = object(listing.booking_settings, 'Booking settings')
  const expectations = booking.listing_expectations_for_guests ?? []
  if (!Array.isArray(expectations)) throw new ChannexDataError('Airbnb listing_expectations_for_guests must be a list')
  return {
    current: booking,
    instantBooking: string(booking.instant_booking_allowed_category, 'Instant booking allowed category'),
    guestControls: object(booking.guest_controls, 'Guest controls'),
    expectations,
  }
}

function isListed(listing: JsonRecord): boolean {
  if (typeof listing.has_availability !== 'boolean') throw new ChannexDataError(`Airbnb listing has_availability must be a boolean, got ${received(listing.has_availability)}`)
  return listing.has_availability
}

export async function airbnbListingObservation(env: ChannexEnv, channelId: string, listingId: string) {
  const listing = await readListingRecord(env, channelId, listingId)
  return {
    has_availability: isListed(listing),
    synchronization_category: nullableString(listing.synchronization_category, 'Airbnb synchronization category'),
  }
}

function minimum_nights(listing: JsonRecord): number {
  const availability = object(listing.availability_rules, 'Listing availability rules')
  const value = integer(availability.default_min_nights, 'availability_rules.default_min_nights', 1)
  if (value > MAX_STAY_NIGHTS) throw new ChannexDataError(`availability_rules.default_min_nights must be at most ${MAX_STAY_NIGHTS}`)
  return value
}

/** Airbnb states money as a decimal number; the canonical catalog stores minor units. */
export function minorUnits(decimal: string, currency: string): number {
  if (!isCurrencyCode(currency)) throw new ChannexDataError(`Unsupported currency ${currency}`)
  const minor = Math.round(Number(decimal) * 10 ** currencyFractionDigits(currency))
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new ChannexDataError(`Airbnb rate ${decimal} ${currency} is not a positive amount in that currency`)
  return minor
}

/** A home's fee is a flat amount of the listing's currency charged once for the booking. */
export const AIRBNB_FEE_BASIS = { amount_type: 'flat', charge_period: 'PER_BOOKING', charge_type: 'PER_GROUP', offline: false } as const
/** Airbnb charges the fee on exactly the home's basis: the import keeps only such a fee, and a push leaves one alone, so reading a fee never sends it back. */
export function isAirbnbFeeBasis(fee: JsonRecord): boolean {
  return Object.entries(AIRBNB_FEE_BASIS).every(([key, basis]) => fee[key] === basis)
}

/** Airbnb's fees the home keeps: each charged once per stay, a whole amount of the listing's currency. */
function standard_fees(pricing: JsonRecord): Record<string, number> {
  const listed = pricing.standard_fees ?? []
  if (!Array.isArray(listed)) throw new ChannexDataError(`Listing standard fees must be a list, got ${received(listed)}`)
  return Object.fromEntries(listed.map(entry => object(entry, 'Listing standard fee')).flatMap((fee) => {
    if (typeof fee.fee_type !== 'string' || !Object.hasOwn(STAY_STANDARD_FEE_TYPES, fee.fee_type) || fee.amount === null || fee.amount === undefined) return []
    // A fee Airbnb charges another way, as per night or per pet, is not one the home's per-stay amount can stand for.
    if (!isAirbnbFeeBasis(fee)) return []
    if (typeof fee.amount !== 'number' || !Number.isInteger(fee.amount) || fee.amount < 0) throw new ChannexDataError(`Airbnb ${fee.fee_type} must be a whole amount of the listing currency, got ${received(fee.amount)}`)
    return [[fee.fee_type, fee.amount] as const]
  // In one order whatever order Airbnb lists them in, so the fees read the same on every import.
  }).sort(([a], [b]) => a.localeCompare(b)))
}

function calendar_rules(listing: JsonRecord, currency: string): StayCalendarRules | null {
  const availability = object(listing.availability_rules, 'Listing availability rules')
  const pricing = object(listing.pricing_settings, 'Listing pricing settings')
  const rules: Record<string, unknown> = {}
  if (availability.day_of_week_min_nights !== undefined) rules.day_of_week_min_nights = availability.day_of_week_min_nights
  if (pricing.weekend_price !== undefined && pricing.weekend_price !== null && pricing.weekend_price !== 0) {
    rules.weekend_adjustment_percent = stayWeekendAdjustment(minorUnits(amount(pricing.default_daily_price, 'Base price'), currency),
      minorUnits(amount(pricing.weekend_price, 'Weekend price'), currency))
  }
  // Airbnb's discount rules are the home's pricing rules. listing_details gives a discount as a negative percent; a rule
  // that raises the price or changes it by an amount is not one. A home's discount is a whole percent, so Airbnb's is rounded.
  const pricingRules = pricing.default_pricing_rules ?? []
  if (!Array.isArray(pricingRules)) throw new ChannexDataError(`Listing pricing rules must be a list, got ${received(pricingRules)}`)
  const discounts = pricingRules.map(entry => object(entry, 'Listing pricing rule')).flatMap((rule) => {
    const percent = rule.price_change_type === 'PERCENT' && typeof rule.price_change === 'number' ? Math.round(-rule.price_change) : 0
    return percent >= 1 && percent <= 99 ? [{ rule_type: rule.rule_type, threshold_one: rule.threshold_one, price_change: percent }] : []
  })
  if (discounts.length) rules.pricing_rules = discounts
  for (const field of ['booking_lead_time', 'max_days_notice', 'turnover_days', 'allow_rtb_below_booking_lead_time', 'allow_rtb_above_max_nights', 'allow_rtb_beyond_max_days_notice'] as const) if (availability[field] !== undefined && availability[field] !== null) rules[field] = availability[field]
  for (const field of ['guests_included', 'price_per_extra_person'] as const) if (pricing[field] !== undefined && pricing[field] !== null) rules[field] = pricing[field]
  const fees = standard_fees(pricing)
  if (Object.keys(fees).length) rules.standard_fees = fees
  try { return parseStayCalendarRules(Object.keys(rules).length ? rules : null) } catch (error) {
    throw new ChannexDataError(`Airbnb calendar rules are invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function listingDetails(env: ChannexEnv, channelId: string, listingId: string, contact: OrganizationContact): Promise<ListingDetails> {
  const listing = await listingRecord(env, channelId, listingId)
  return provided(() => {
    const pricing = object(listing.pricing_settings, 'Listing pricing')
    const fields: Partial<Record<DetailField | 'propertyType', string>> = {}
    const sources: ReadonlyArray<readonly [DetailField, string]> = [
      ['country', 'country_code'], ['state', 'state'], ['city', 'city'], ['address', 'street'], ['zipCode', 'zipcode'],
    ]
    for (const [key, source] of sources) {
      const value = listing[source]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string' || !value.trim()) throw new ChannexDataError(`Airbnb listing field ${source} must be a non-empty string`)
      fields[key] = value
    }
    const timezone = coordinateTimezone(listing.lat, listing.lng)
    if (timezone) fields.timezone = timezone
    if (contact.email) fields.email = contact.email
    if (contact.phone) fields.phone = contact.phone
    const booking = listing.booking_settings === undefined || listing.booking_settings === null ? {} : object(listing.booking_settings, 'Booking settings')
    if (listing.property_type_category !== undefined && listing.property_type_category !== null) {
      const category = string(listing.property_type_category, 'Airbnb property type')
      fields.propertyType = AIRBNB_PROPERTY_TYPES[category] ?? category
    }
    const cancellation = booking.cancellation_policy_settings === undefined || booking.cancellation_policy_settings === null ? {} : object(booking.cancellation_policy_settings, 'Cancellation policy settings')
    return {
      id: listingId, title: string(listing.name, 'Listing name'), currency: string(pricing.listing_currency, 'Currency'),
      max_guests: integer(listing.person_capacity, 'Guest capacity', 1), default_occupancy: integer(pricing.guests_included, 'Included guests', 1),
      nightly_rate: amount(pricing.default_daily_price, 'Base price'), minimum_nights: minimum_nights(listing), calendar_rules: calendar_rules(listing, string(pricing.listing_currency, 'Currency')), fields,
      missing_fields: DETAIL_FIELDS.filter(key => fields[key] === undefined),
      check_in_time: hourTime(booking.check_in_time_start, 'booking_settings.check_in_time_start'),
      check_in_end_time: hourTime(booking.check_in_time_end, 'booking_settings.check_in_time_end'),
      check_out_time: hourTime(booking.check_out_time, 'booking_settings.check_out_time'),
      listed: isListed(listing),
      cancellation_policy: airbnbPolicy<StayCancellationPolicy>(AIRBNB_CANCELLATION_CATEGORIES, cancellation.cancellation_policy_category),
      long_term_cancellation_policy: airbnbPolicy<StayLongTermCancellationPolicy>(AIRBNB_LONG_TERM_CANCELLATION_IDS, cancellation.lts_cancellation_policy_id),
    }
  })
}

/** The listing texts Airbnb's editor holds, by Airbnb's field name. `name` and `locale` are not content. */
export const DESCRIPTION_FIELDS = ['summary', 'description', 'space', 'access', 'interaction', 'neighborhood_overview', 'transit', 'notes', 'house_rules'] as const
export type DescriptionField = typeof DESCRIPTION_FIELDS[number]

export interface ListingImage {
  /** Airbnb's image id, unique across listings (`<listing id>_<photo id>`). */
  id: string
  caption: string | null
  sortOrder: number
  /**
   * The photo at 2560 px wide: `extra_medium_url` (450×300) with its query
   * replaced by `im_w=2560`. Airbnb's image server answers that width and 404s
   * at 3840 (observed 2026-10-23, not documented); Channex names no larger URL.
   */
  url: string
}

/** The width imported photos are fetched at. */
export const PHOTO_WIDTH = 2560

export interface ListingRoom {
  type: string
  isPrivate: boolean
  beds: Array<{ type: string; quantity: number }>
}

/** A listing's content as Airbnb reports it: nothing is filled in; a text Airbnb has no value for is null. */
export interface ListingContent {
  currency: string
  nightly_rate: string
  minimum_nights: number
  calendar_rules: StayCalendarRules | null
  images: ListingImage[]
  descriptions: Record<DescriptionField, string | null>
  /** `booking_settings.guest_controls`: whether the host allows pets, events and smoking; null where Airbnb has no answer. */
  guestControls: { pets: boolean | null; events: boolean | null; smoking: boolean | null }
  /** Top-level `quiet_hours` as local HH:MM: null when Airbnb leaves it out, false when the list is empty. */
  quietHours: { start: string; end: string } | false | null
  /** The check-in window and checkout, as `listingDetails` reads them. */
  check_in_time: string | null
  check_in_end_time: string | null
  check_out_time: string | null
  /** Airbnb's amenity constants reported present (`is_present`), plus its `listing_views`, in Airbnb's spelling. */
  amenities: string[]
  bedrooms: number | null
  beds: number | null
  bathrooms: number | null
  rooms: ListingRoom[]
  houseManual: string | null
  directions: string | null
  wifiNetwork: string | null
  wifiPassword: string | null
  checkInOption: { category: string; instruction: string | null } | null
  /**
   * `booking_settings.cancellation_policy_settings.non_refundable_price_factor`
   * (https://docs.channex.io/api-v.1-documentation/airbnb-api.md, Airbnb.CancellationPolicySettings):
   * the factor the price is multiplied by for the non-refundable rate, between 0 and 1; null when the listing offers none.
   */
  nonRefundablePriceFactor: number | null | undefined
}

/** A text Airbnb may leave out or leave blank: null for both; anything else must be a string. */
function text(record: JsonRecord, key: string, label: string): string | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new ChannexDataError(`${label} must be text`)
  return value.trim() ? value : null
}

function flag(record: JsonRecord, key: string, label: string): boolean | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'boolean') throw new ChannexDataError(`${label} must be true, false or null (got ${received(value)})`)
  return value
}

function count(record: JsonRecord, key: string, label: string, step: 1 | 0.5): number | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isInteger(value / step)) throw new ChannexDataError(`${label} must be a count in steps of ${step}`)
  return value
}

/**
 * The listing's content. Channex documents `images` (or null), `rooms`,
 * `descriptions` (or null) and `booking_settings` (its check-in hours and
 * `guest_controls`) and leaves the items open; `amenities`, `bedrooms`,
 * `beds`, `bathrooms`, `house_manual`, `directions`, the wifi fields,
 * `quiet_hours` and `check_in_option` are undocumented fields Airbnb returns
 * (checked live on listings 2465888 and 39313043, 2026-10-22/23), so each is
 * null when absent and an error when present in another shape. `quiet_hours`
 * is on the listing itself, not in `guest_controls`.
 */
export async function listingContent(env: ChannexEnv, channelId: string, listingId: string): Promise<ListingContent> {
  const listing = await listingRecord(env, channelId, listingId)
  return provided(() => {
    const rawImages = listing.images === null || listing.images === undefined ? [] : listing.images
    if (!Array.isArray(rawImages)) throw new ChannexDataError('images must be a list or null')
    const images = rawImages.map((value, index): ListingImage => {
      const image = object(value, `images[${index}]`)
      const source = string(image.extra_medium_url, `images[${index}].extra_medium_url`)
      if (!URL.canParse(source) || new URL(source).protocol !== 'https:') throw new ChannexDataError(`images[${index}].extra_medium_url must be an https URL`)
      const url = new URL(source)
      url.search = `?im_w=${PHOTO_WIDTH}`
      return { id: string(image.id, `images[${index}].id`), caption: text(image, 'caption', `images[${index}].caption`), sortOrder: integer(image.sort_order, `images[${index}].sort_order`), url: url.toString() }
    }).sort((a, b) => a.sortOrder - b.sortOrder)
    if (new Set(images.map(image => image.id)).size !== images.length) throw new ChannexDataError('images must have distinct ids')
    const texts = listing.descriptions === null || listing.descriptions === undefined ? {} : object(listing.descriptions, 'descriptions')
    const descriptions = Object.fromEntries(DESCRIPTION_FIELDS.map(key => [key, text(texts, key, `descriptions.${key}`)])) as Record<DescriptionField, string | null>
    const amenities: string[] = []
    if (listing.amenities !== null && listing.amenities !== undefined) {
      for (const [key, value] of Object.entries(object(listing.amenities, 'amenities'))) {
        const amenity = object(value, `amenities.${key}`)
        if (typeof amenity.is_present !== 'boolean') throw new ChannexDataError(`amenities.${key}.is_present must be true or false`)
        if (amenity.is_present) amenities.push(key)
      }
    }
    if (listing.listing_views !== null && listing.listing_views !== undefined) {
      if (!Array.isArray(listing.listing_views)) throw new ChannexDataError('listing_views must be a list')
      amenities.push(...listing.listing_views.map((value, index) => string(value, `listing_views[${index}]`)))
    }
    if (!Array.isArray(listing.rooms)) throw new ChannexDataError('rooms must be a list')
    const rooms = listing.rooms.map((value, index): ListingRoom => {
      const room = object(value, `rooms[${index}]`)
      if (typeof room.is_private !== 'boolean') throw new ChannexDataError(`rooms[${index}].is_private must be true or false`)
      if (!Array.isArray(room.beds)) throw new ChannexDataError(`rooms[${index}].beds must be a list`)
      return {
        type: string(room.room_type, `rooms[${index}].room_type`), isPrivate: room.is_private,
        beds: room.beds.map((entry, bed) => {
          const record = object(entry, `rooms[${index}].beds[${bed}]`)
          return { type: string(record.type, `rooms[${index}].beds[${bed}].type`), quantity: integer(record.quantity, `rooms[${index}].beds[${bed}].quantity`, 1) }
        }),
      }
    })
    const booking = listing.booking_settings === undefined || listing.booking_settings === null ? {} : object(listing.booking_settings, 'booking_settings')
    const controls = booking.guest_controls === undefined || booking.guest_controls === null ? {} : object(booking.guest_controls, 'booking_settings.guest_controls')
    let quietHours: ListingContent['quietHours'] = null
    if (listing.quiet_hours !== undefined && listing.quiet_hours !== null) {
      if (!Array.isArray(listing.quiet_hours) || listing.quiet_hours.length > 1) throw new ChannexDataError(`quiet_hours must be a list of at most one window (got ${received(listing.quiet_hours)})`)
      const window = listing.quiet_hours[0] === undefined ? null : object(listing.quiet_hours[0], 'quiet_hours[0]')
      if (window) {
        const start = hourTime(string(window.start_time, 'quiet_hours[0].start_time'), 'quiet_hours[0].start_time')
        const end = hourTime(string(window.end_time, 'quiet_hours[0].end_time'), 'quiet_hours[0].end_time')
        if (!start || !end) throw new ChannexDataError('quiet_hours[0] must name a start and an end hour')
        quietHours = { start, end }
      } else quietHours = false
    }
    let checkInOption: ListingContent['checkInOption'] = null
    if (listing.check_in_option !== null && listing.check_in_option !== undefined) {
      const option = object(listing.check_in_option, 'check_in_option')
      checkInOption = { category: string(option.category, 'check_in_option.category'), instruction: text(option, 'instruction', 'check_in_option.instruction') }
    }
    return {
      images, descriptions, amenities: [...new Set(amenities)], rooms, checkInOption, quietHours, minimum_nights: minimum_nights(listing),
      currency: string(object(listing.pricing_settings, 'Listing pricing settings').listing_currency, 'Currency'),
      nightly_rate: amount(object(listing.pricing_settings, 'Listing pricing settings').default_daily_price, 'Base price'),
      calendar_rules: calendar_rules(listing, string(object(listing.pricing_settings, 'Listing pricing settings').listing_currency, 'Currency')),
      guestControls: {
        pets: flag(controls, 'allows_pets_as_host', 'guest_controls.allows_pets_as_host'), events: flag(controls, 'allows_events_as_host', 'guest_controls.allows_events_as_host'),
        smoking: flag(controls, 'allows_smoking_as_host', 'guest_controls.allows_smoking_as_host'),
      },
      check_in_time: hourTime(booking.check_in_time_start, 'booking_settings.check_in_time_start'),
      check_in_end_time: hourTime(booking.check_in_time_end, 'booking_settings.check_in_time_end'),
      check_out_time: hourTime(booking.check_out_time, 'booking_settings.check_out_time'),
      bedrooms: count(listing, 'bedrooms', 'bedrooms', 1), beds: count(listing, 'beds', 'beds', 1), bathrooms: count(listing, 'bathrooms', 'bathrooms', 0.5),
      houseManual: text(listing, 'house_manual', 'house_manual'), directions: text(listing, 'directions', 'directions'),
      wifiNetwork: text(listing, 'wifi_network', 'wifi_network'), wifiPassword: text(listing, 'wifi_password', 'wifi_password'),
      nonRefundablePriceFactor: priceFactor(booking.cancellation_policy_settings),
    }
  })
}

function priceFactor(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return undefined
  const factor = object(value, 'Cancellation policy settings').non_refundable_price_factor
  if (factor === undefined || factor === null) return factor
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0 || factor > 1) throw new ChannexDataError(`cancellation_policy_settings.non_refundable_price_factor must be between 0 and 1 or null (got ${received(factor)})`)
  return factor
}

function localToday(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

/** Airbnb resolves date-range rules into each day's arrival minimum. Import all next 500 nights or none. */
export async function listingCalendar(env: ChannexEnv, channelId: string, listingId: string, timezone: string): Promise<ListingNight[]> {
  const from = localToday(timezone)
  const to = addLocalDays(from, STAY_CALENDAR_DAYS - 1)
  const raw = await channexRequest(channexAccount(env, channelId), `/channels/${encodeURIComponent(channelId)}/action/get_listing_calendar?${new URLSearchParams({ listing_id: listingId, date_from: from, date_to: to })}`)
  return provided(() => {
    const calendar = object(object(raw.data, 'Calendar response').calendar, 'Listing calendar')
    if (calendar.listing_id !== listingId || calendar.start_date !== from || calendar.end_date !== to || !Array.isArray(calendar.days) || calendar.days.length !== STAY_CALENDAR_DAYS) {
      throw new ChannexDataError('Airbnb did not return the complete calendar. Import stopped before changing availability.')
    }
    const days = calendar.days.map(value => object(value, 'Calendar day'))
    return Array.from({ length: STAY_CALENDAR_DAYS }, (_, offset) => {
      const date = addLocalDays(from, offset)
      const matching = days.filter(day => day.date === date)
      if (matching.length !== 1) throw new ChannexDataError('Airbnb returned missing or duplicate calendar dates')
      const day = matching[0]!
      // A bad day names its date and the value Airbnb sent, so the host and the
      // worker log both show which night stopped the import.
      try {
        // Airbnb's calendar (checked live on 2026-10-22) carries availability only as
        // this string; the available_count Channex's schema lists is never sent.
        if (day.availability !== 'available' && day.availability !== 'unavailable') {
          throw new ChannexDataError(`This listing's calendar cannot be imported without review (availability ${received(day.availability)})`)
        }
        if (typeof day.closed_to_arrival !== 'boolean' || typeof day.closed_to_departure !== 'boolean') {
          throw new ChannexDataError(`Closed-to-arrival and closed-to-departure must be booleans (got ${received(day.closed_to_arrival)} and ${received(day.closed_to_departure)})`)
        }
        return {
          date, availability: day.availability === 'available' ? 1 : 0, rate: amount(day.daily_price, 'Nightly price'),
          minStay: integer(day.min_nights, 'Minimum nights', 1), maxStay: integer(day.max_nights, 'Maximum nights'),
          closedToArrival: day.closed_to_arrival, closedToDeparture: day.closed_to_departure,
          manualBlock: day.availability === 'unavailable' && day.availability_type === 'busy'
            && (day.availability_sub_type === 'host_busy' || day.availability_sub_type === 'external_calendar'),
          blocked: day.availability === 'unavailable' && day.availability_type !== 'rule',
          reservation: day.availability === 'unavailable' && day.availability_type === 'reservation',
        }
      } catch (error) {
        if (error instanceof ChannexDataError) throw new ChannexDataError(`${error.message} (night ${date})`)
        throw error
      }
    })
  })
}
