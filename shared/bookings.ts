import { currencyFractionDigits, type CurrencyCode } from './currencies.ts'
import type { StayChannel } from './stay-channels.ts'
import { platformText } from './platform-locales.ts'

export { STAY_CHANNELS, STAY_CHANNEL_LABELS, type StayChannel } from './stay-channels.ts'

/** Session Bookings support instant confirmation or staff review. */

export const PRODUCT_SESSION_STATUSES = ['scheduled', 'cancelled'] as const
export type ProductSessionStatus = typeof PRODUCT_SESSION_STATUSES[number]

export const BOOKING_STATUSES = ['pending', 'confirmed', 'cancelled'] as const
export type BookingStatus = typeof BOOKING_STATUSES[number]

/** Channex's Airbnb availability-settings schema caps stay lengths at 1125 nights.
 * A published home may have no stay inside its current inventory window.
 * @see https://docs.channex.io/api-v.1-documentation/airbnb-api.md
 */
export const MAX_STAY_NIGHTS = 1125
/** How far ahead a guest can book, measured on the offering's local calendar. */
export const BOOKING_HORIZON_DAYS = 500
export const AVAILABILITY_PAGE_DAYS = 31
/** The dated inventory also shared with the Channex import/push. */
export const STAY_CALENDAR_DAYS = BOOKING_HORIZON_DAYS

/**
 * A home's discounts are Airbnb's own pricing rules (Channex `pricing_settings.default_pricing_rules`): a percent off
 * for a stay of at least so many nights, an arrival within so many days, or a booking made at least so many days
 * ahead. They price direct bookings and are sent to the home's Airbnb listing. Only the largest eligible one applies.
 */
export const STAY_PRICING_RULE_TYPES = {
  STAYED_AT_LEAST_X_DAYS: { message: 'cms.discount_length_of_stay', detail: 'cms.discount_length_of_stay_detail', eligible: (nights: number, _leadDays: number, threshold: number) => nights >= threshold, max: MAX_STAY_NIGHTS, step: 1 },
  BOOKED_WITHIN_AT_MOST_X_DAYS: { message: 'cms.discount_last_minute', detail: 'cms.discount_last_minute_detail', eligible: (_nights: number, leadDays: number, threshold: number) => leadDays <= threshold, max: 28, step: 1 },
  BOOKED_BEYOND_AT_LEAST_X_DAYS: { message: 'cms.discount_early_bird', detail: 'cms.discount_early_bird_detail', eligible: (_nights: number, leadDays: number, threshold: number) => leadDays >= threshold, max: 1080, step: 30 },
} as const
export type StayPricingRuleType = keyof typeof STAY_PRICING_RULE_TYPES
export interface StayPricingRule {
  rule_type: StayPricingRuleType
  /** Nights for a length of stay; days for a lead time. */
  threshold_one: number
  /** Percent off, 1 to 99. */
  price_change: number
}
/** The largest percent off any of a home's pricing rules gives this stay. */
export function stayPricingDiscount(rules: readonly StayPricingRule[] | undefined, nights: number, leadDays: number): number {
  return Math.max(0, ...(rules ?? []).map(rule => STAY_PRICING_RULE_TYPES[rule.rule_type].eligible(nights, leadDays, rule.threshold_one) ? rule.price_change : 0))
}

/** Airbnb's own advance notice, availability window and turnover options (Channex `availability_settings`). */
export const STAY_BOOKING_LEAD_TIMES = [...Array.from({ length: 25 }, (_, hour) => hour), 48, 72, 168] as const
export const STAY_AVAILABILITY_WINDOW_24_MONTHS = 730
export const AIRBNB_AVAILABILITY_WINDOWS = [-1, 0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 365] as const
export const STAY_AVAILABILITY_WINDOWS = [...AIRBNB_AVAILABILITY_WINDOWS, STAY_AVAILABILITY_WINDOW_24_MONTHS] as const
export const STAY_TURNOVER_DAYS = [0, 1, 2] as const

/**
 * The fees Airbnb adds to a booking from the listing's own settings (Channex `pricing_settings.standard_fees`), each a
 * flat amount per stay: its cleaning and pet fees, and the additional fees its Fees screen lists.
 * @see https://docs.channex.io/api-v.1-documentation/airbnb-api.md (Airbnb.StandardFeeType)
 */
export const STAY_STANDARD_FEE_TYPES = {
  PASS_THROUGH_CLEANING_FEE: 'Cleaning fee',
  PASS_THROUGH_SHORT_TERM_CLEANING_FEE: 'Cleaning fee for stays of one or two nights',
  PASS_THROUGH_PET_FEE: 'Pet fee',
  PASS_THROUGH_MANAGEMENT_FEE: 'Management fee',
  PASS_THROUGH_COMMUNITY_FEE: 'Community fee',
  PASS_THROUGH_LINEN_FEE: 'Linen fee',
  PASS_THROUGH_RESORT_FEE: 'Resort fee',
} as const
export type StayStandardFeeType = keyof typeof STAY_STANDARD_FEE_TYPES
/** Airbnb takes an extra-guest price of 0 (none) or 5 to 300, in whole units of the listing's currency. */
export const STAY_EXTRA_PERSON_PRICE = { min: 5, max: 300 } as const
/** Recurring restrictions use the home’s local weekday, from Sunday (0) to Saturday (6). */
export const STAY_RESTRICTED_WEEKDAY_FIELDS = ['restricted_checkin_weekdays', 'restricted_checkout_weekdays'] as const
export type StayRestrictedWeekdays = Record<typeof STAY_RESTRICTED_WEEKDAY_FIELDS[number], number[]>

export const STAY_ENDPOINT_RULES = {
  closed_to_arrival: 'restricted_checkin_weekdays',
  closed_to_departure: 'restricted_checkout_weekdays',
} as const

/** Stay dates are already expressed on the home's calendar. */
export function stayWeekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

export function isStayWeekdayList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
    && new Set(value).size === value.length
}

export function readStayRestrictedWeekdays(row: Readonly<Partial<Record<keyof StayRestrictedWeekdays, unknown>>>): StayRestrictedWeekdays {
  const read = (key: typeof STAY_RESTRICTED_WEEKDAY_FIELDS[number]) => {
    const value: unknown = JSON.parse(String(row[key]))
    if (!isStayWeekdayList(value)) throw new Error(`Invalid stored ${key}`)
    return value
  }
  return { restricted_checkin_weekdays: read('restricted_checkin_weekdays'), restricted_checkout_weekdays: read('restricted_checkout_weekdays') }
}

/** The home's settings that are its Airbnb listing's own, sent whole on every sync. */
export const STAY_REQUEST_EXCEPTION_FIELDS = ['allow_rtb_below_booking_lead_time', 'allow_rtb_above_max_nights', 'allow_rtb_beyond_max_days_notice'] as const
export const STAY_LISTING_SETTING_FIELDS = ['pricing_rules', 'booking_lead_time', 'max_days_notice', 'turnover_days', 'default_max_nights', ...STAY_REQUEST_EXCEPTION_FIELDS, 'guests_included', 'price_per_extra_person', 'standard_fees'] as const

/** A home fills the free nights between two bookings: a gap of up to `max` nights takes a stay of any length. */
export const STAY_GAP_NIGHTS = { label: 'Gap nights', detail: 'Free nights between two bookings, up to this many, can be booked for less than the minimum stay', max: 60 } as const

/** Arrivals within `last_minute_days` of today take `last_minute_min_nights`, when it is shorter than the night's minimum. */
export const STAY_LAST_MINUTE = { label: 'Last-minute minimum', days_label: 'Last-minute window (days)', detail: 'Arrivals within this many days of today can book this shorter minimum stay', max_days: 60 } as const

/** Optional listing rules actually supplied by its host or imported channel. */
export interface StayCalendarRules {
  /** Monday first. Airbnb's -1 explicitly leaves that weekday to the listing default. */
  day_of_week_min_nights?: number[]
  /** Airbnb's actual Friday/Saturday nightly amount, in the home's currency minor units. */
  weekend_adjustment_percent?: number
  pricing_rules?: StayPricingRule[]
  /** Airbnb's advance notice in hours: 0 to 24 for the same day or one day, 48, 72 or 168. */
  booking_lead_time?: number
  /** How far ahead guests can book, in days; -1 is all future dates. */
  max_days_notice?: number
  /** Nights kept free before and after each stay. */
  turnover_days?: number
  /** The default maximum; a maximum set on the arrival date takes precedence. */
  default_max_nights?: number
  /** Allow requests for an arrival sooner than the advance notice. Sent to Airbnb through its listing settings. */
  allow_rtb_below_booking_lead_time?: boolean
  allow_rtb_above_max_nights?: boolean
  allow_rtb_beyond_max_days_notice?: boolean
  /** Guests the nightly price covers on Airbnb; each guest beyond pays `price_per_extra_person` a night. */
  guests_included?: number
  /** Whole units of the listing's currency, as Airbnb takes it; 0 charges nothing. */
  price_per_extra_person?: number
  /** Airbnb's fees per booking, in whole units of the listing's currency; 0 charges nothing. */
  standard_fees?: Partial<Record<StayStandardFeeType, number>>
  /** The longest run of free nights between two bookings that takes a stay shorter than the minimum. */
  gap_nights?: number
  /** Arrivals from today through this many days ahead take `last_minute_min_nights`. Set together with it. */
  last_minute_days?: number
  last_minute_min_nights?: number
}

export class StayCalendarRuleError extends TypeError {
  readonly field: string
  private readonly messageKey?: string

  constructor(message: string, field: string, messageKey?: string) {
    super(message)
    this.field = field
    this.messageKey = messageKey
  }

  readerMessage(locale: string) {
    return this.messageKey ? platformText(locale, this.messageKey) : this.message
  }
}

/** Validate the one persisted listing-policy representation at every write/read boundary. */
export function parseStayCalendarRules(value: unknown, retainedWeekend?: number): StayCalendarRules | null {
  if (value === null) return null
  const invalid = (message: string, field = 'calendar_rules'): never => { throw new StayCalendarRuleError(field === 'calendar_rules' ? `calendar_rules ${message}` : message, field) }
  if (typeof value !== 'object' || Array.isArray(value)) invalid('must be an object or null')
  const rules = value as Record<string, unknown>
  const extra = Object.keys(rules).find(key => !['day_of_week_min_nights', 'weekend_adjustment_percent', ...STAY_LISTING_SETTING_FIELDS, 'gap_nights', 'last_minute_days', 'last_minute_min_nights'].includes(key as never))
  if (extra) invalid(`contains an unknown field: ${extra}`)
  const minimum = (night: unknown): night is number => typeof night === 'number' && Number.isInteger(night) && night >= 1 && night <= MAX_STAY_NIGHTS
  const result: StayCalendarRules = {}
  if (rules.day_of_week_min_nights !== undefined) {
    const weekdays = rules.day_of_week_min_nights
    // A cleared check-in day arrives as null and keeps the default minimum, the same as -1.
    if (!Array.isArray(weekdays) || weekdays.length !== 7 || weekdays.some(night => night !== -1 && night !== null && !minimum(night))) invalid(`day_of_week_min_nights must have seven Monday-first values, each -1, null or 1 to ${MAX_STAY_NIGHTS}`)
    result.day_of_week_min_nights = (weekdays as (number | null)[]).map(night => night ?? -1)
  }
  // A cleared field arrives as null and means no rule, the same as leaving it out.
  if (rules.weekend_adjustment_percent !== undefined && rules.weekend_adjustment_percent !== null) {
    const adjustment = rules.weekend_adjustment_percent
    if (typeof adjustment !== 'number' || !Number.isSafeInteger(Math.round(adjustment * 100)) || Math.round(adjustment * 100) / 100 !== adjustment ||
      (adjustment !== retainedWeekend && (adjustment < STAY_WEEKEND_ADJUSTMENT_MIN || adjustment > STAY_WEEKEND_ADJUSTMENT_MAX))) {
      invalid(`weekend_adjustment_percent must have at most two decimal places and be between ${STAY_WEEKEND_ADJUSTMENT_MIN} and ${STAY_WEEKEND_ADJUSTMENT_MAX}`)
    }
    result.weekend_adjustment_percent = adjustment as number
  }
  if (rules.pricing_rules !== undefined && rules.pricing_rules !== null) {
    const refuse = (message: string, key: string): never => {
      throw new StayCalendarRuleError(message, 'calendar_rules.pricing_rules', `cms.stay_price_${key}`)
    }
    const list = rules.pricing_rules
    if (!Array.isArray(list) || list.length > 20) refuse('pricing_rules must be a list of at most 20 rules', 'rule_limit')
    const seen = new Set<string>()
    result.pricing_rules = (list as unknown[]).map((entry) => {
      const rule = entry as Record<string, unknown>
      const type = typeof rule?.rule_type === 'string' && Object.hasOwn(STAY_PRICING_RULE_TYPES, rule.rule_type) ? STAY_PRICING_RULE_TYPES[rule.rule_type as StayPricingRuleType] : undefined
      if (!type) return refuse('Invalid pricing rule type', 'rule_type')
      const threshold = rule.threshold_one, percent = rule.price_change
      if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 0 || threshold > type.max || threshold % type.step !== 0) refuse('Invalid pricing rule threshold', 'rule_window')
      if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 1 || percent > 99) refuse('Invalid pricing rule percentage', 'rule_percent')
      const key = `${String(rule.rule_type)}:${String(threshold)}`
      if (seen.has(key)) refuse('Duplicate pricing rule threshold', 'rule_duplicate')
      seen.add(key)
      return { rule_type: rule.rule_type as StayPricingRuleType, threshold_one: threshold as number, price_change: percent as number }
    })
    if (!result.pricing_rules.length) delete result.pricing_rules
  }
  // Stored rules include imported values between the editor's preset choices.
  const duration = (field: 'booking_lead_time' | 'max_days_notice' | 'turnover_days', min: number) => {
    const value = rules[field]
    if (value === undefined || value === null) return
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) invalid(`${field} must be a whole number of at least ${min}`)
    result[field] = value as number
  }
  duration('booking_lead_time', 0)
  duration('max_days_notice', -1)
  duration('turnover_days', 0)
  const whole = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
  if (rules.default_max_nights !== undefined && rules.default_max_nights !== null) {
    if (!minimum(rules.default_max_nights)) invalid(`default_max_nights must be a whole number from 1 to ${MAX_STAY_NIGHTS}`)
    result.default_max_nights = rules.default_max_nights as number
  }
  for (const field of STAY_REQUEST_EXCEPTION_FIELDS) {
    const value = rules[field]
    if (value === undefined || value === null) continue
    if (typeof value !== 'boolean') invalid(`${field} must be true or false`, `calendar_rules.${field}`)
    result[field] = value as boolean
  }
  if (rules.guests_included !== undefined && rules.guests_included !== null) {
    if (!whole(rules.guests_included, 1, 99)) invalid('Guests included must be a whole number from 1 to 99', 'calendar_rules.guests_included')
    result.guests_included = rules.guests_included as number
  }
  if (rules.price_per_extra_person !== undefined && rules.price_per_extra_person !== null) {
    const price = rules.price_per_extra_person
    if (price !== 0 && !whole(price, STAY_EXTRA_PERSON_PRICE.min, STAY_EXTRA_PERSON_PRICE.max)) invalid(`Airbnb requires the extra-guest price to be 0 or a whole amount from ${STAY_EXTRA_PERSON_PRICE.min} to ${STAY_EXTRA_PERSON_PRICE.max}.`, 'calendar_rules.price_per_extra_person')
    result.price_per_extra_person = price as number
  }
  if (rules.standard_fees !== undefined && rules.standard_fees !== null) {
    const fees = rules.standard_fees
    if (typeof fees !== 'object' || Array.isArray(fees)) invalid('standard_fees must be an object')
    const entries = Object.entries(fees as Record<string, unknown>).filter(([, amount]) => amount !== null && amount !== undefined)
    for (const [type, amount] of entries) {
      if (!Object.hasOwn(STAY_STANDARD_FEE_TYPES, type)) invalid(`standard_fees has an unknown fee: ${type}`)
      if (!whole(amount, 0, 100_000)) invalid(`${STAY_STANDARD_FEE_TYPES[type as StayStandardFeeType]} must be a whole number from 0 to 100000`, `calendar_rules.standard_fees.${type}`)
    }
    if (entries.length) result.standard_fees = Object.fromEntries(entries) as StayCalendarRules['standard_fees']
  }
  if (rules.gap_nights !== undefined && rules.gap_nights !== null) {
    if (typeof rules.gap_nights !== 'number' || !Number.isInteger(rules.gap_nights) || rules.gap_nights < 1 || rules.gap_nights > STAY_GAP_NIGHTS.max) invalid(`gap_nights must be a whole number from 1 to ${STAY_GAP_NIGHTS.max}`)
    result.gap_nights = rules.gap_nights as number
  }
  const days = rules.last_minute_days ?? null, lastMinimum = rules.last_minute_min_nights ?? null
  if ((days === null) !== (lastMinimum === null)) invalid('last_minute_days and last_minute_min_nights are set together')
  if (days !== null) {
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > STAY_LAST_MINUTE.max_days) invalid(`last_minute_days must be a whole number from 0 to ${STAY_LAST_MINUTE.max_days}`)
    if (!minimum(lastMinimum)) invalid(`last_minute_min_nights must be a whole number from 1 to ${MAX_STAY_NIGHTS}`)
    result.last_minute_days = days as number
    result.last_minute_min_nights = lastMinimum as number
  }
  return Object.keys(result).length ? result : null
}

const withoutListingSettings = (rules: StayCalendarRules | null | undefined): StayCalendarRules => Object.fromEntries(Object.entries(rules ?? {}).filter(([field]) => !(STAY_LISTING_SETTING_FIELDS as readonly string[]).includes(field)))

/** The rules the channel's nightly calendar defaults carry; the listing's own settings go in its Airbnb settings. */
export function stayChannelCalendarRules(rules: StayCalendarRules | null | undefined): StayCalendarRules | null {
  const { gap_nights: _gap, last_minute_days: _days, last_minute_min_nights: _lastMinimum, ...channelRules } = withoutListingSettings(rules)
  return Object.keys(channelRules).length ? channelRules : null
}

/** The rules the home's Airbnb listing takes as its own settings: discounts, advance notice, availability window, preparation time, longest stay, fees and guests. */
export function stayListingRules(rules: StayCalendarRules | null | undefined): Pick<StayCalendarRules, typeof STAY_LISTING_SETTING_FIELDS[number]> {
  return Object.fromEntries(STAY_LISTING_SETTING_FIELDS.flatMap(field => rules?.[field] === undefined ? [] : [[field, rules[field]]]))
}

/** The rules that decide the nights a channel is sent. */
export function stayPushedCalendarRules(rules: StayCalendarRules | null | undefined): StayCalendarRules | null {
  const pushed = withoutListingSettings(rules)
  return Object.keys(pushed).length ? pushed : null
}

/** Dated overrides inherit the actual listing rules, then its canonical defaults. */
export function resolveStayNightPolicy(home: { min_nights: number; base_price_minor: number | null; currency: CurrencyCode; calendar_rules: StayCalendarRules | null }, date: string, override?: { min_stay_arrival?: number | null; price_minor?: number | null }): { min_stay_arrival: number; price_minor: number | null } {
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
  const rules = home.calendar_rules
  const weekdayMinimum = rules?.day_of_week_min_nights?.[weekday]
  return {
    min_stay_arrival: override?.min_stay_arrival ?? (weekdayMinimum !== undefined && weekdayMinimum > 0 ? weekdayMinimum : home.min_nights),
    price_minor: override?.price_minor ?? ((weekday === 4 || weekday === 5) && rules?.weekend_adjustment_percent !== undefined ? stayWeekendPrice(home.base_price_minor, rules.weekend_adjustment_percent, home.currency) : home.base_price_minor),
  }
}
/** The percent a nights write may move each selected night's price by, either way. */
export const NIGHT_PRICE_CHANGE_PERCENT = 50
export const STAY_WEEKEND_ADJUSTMENT_MIN = -50
export const STAY_WEEKEND_ADJUSTMENT_MAX = 50

/** A weekend amount follows the base price. */
export function stayWeekendPrice(base: number | null, adjustment: number | undefined, currency: CurrencyCode): number | null {
  if (base === null || adjustment === undefined) return base
  const unit = 10n ** BigInt(currencyFractionDigits(currency))
  const numerator = BigInt(base) * (10_000n + BigInt(Math.round(adjustment * 100)))
  const denominator = 10_000n * unit
  return Number(((numerator + denominator / 2n) / denominator) * unit)
}

/** Convert an existing amount to the nearest hundredth of a percent, with ties away from zero. */
export function stayWeekendAdjustment(base: number, weekend: number): number {
  if (!Number.isSafeInteger(base) || base <= 0 || !Number.isSafeInteger(weekend) || weekend < 0) throw new RangeError('Weekend adjustment requires a positive base price and a valid weekend price')
  const difference = (BigInt(weekend) - BigInt(base)) * 10_000n
  const magnitude = difference < 0n ? -difference : difference
  const percent = Number((magnitude * 2n + BigInt(base)) / (2n * BigInt(base)))
  if (!Number.isSafeInteger(percent)) throw new RangeError('The weekend adjustment is too large')
  return (difference < 0n && percent !== 0 ? -percent : percent) / 100
}

/**
 * Released Swift home documents display the former amount in their pricing editor. A save answers with the amount it `submitted` when that is the
 * amount the stored percent was made from: the app compares the two and calls the save failed when they differ by the percent's rounding.
 */
export function dashboardStayHome<T extends { calendar_rules: StayCalendarRules | null; base_price_minor: number | null; currency: CurrencyCode }>(home: T, submitted?: unknown) {
  const adjustment = home.calendar_rules?.weekend_adjustment_percent
  if (adjustment === undefined) return home
  const kept = typeof submitted === 'number' && home.base_price_minor && stayWeekendAdjustment(home.base_price_minor, submitted) === adjustment
  return {
    ...home, calendar_rules: { ...home.calendar_rules, weekend_price_minor: kept ? submitted : stayWeekendPrice(home.base_price_minor, adjustment, home.currency) },
  }
}

/** A night's price moved by a whole percent, rounded to its minor unit: the nights write and its read-back agree on this. */
export function changeNightPrice(priceMinor: number, percent: number): number {
  // Exact integers, half up: floating point loses minor units on large amounts.
  const scaled = BigInt(priceMinor) * BigInt(100 + percent)
  return Number(scaled / 100n + (scaled % 100n >= 50n ? 1n : 0n))
}
/** A migrated OTA reservation stays managed on its channel before its provider revision arrives. */
export function isChannelManagedStay(stay: { owner: 'app' | 'channel'; channel: StayChannel }): boolean {
  return stay.owner === 'channel' || stay.channel !== 'direct'
}

/**
 * The guest's first name, as a member looking after the home reads it. A
 * channel sends the surname apart, but a site checkout and a host can save the
 * whole name in guest_name, so its first word is the first name.
 */
export function stayGuestFirstName(name: string | null): string | null {
  return name?.trim().split(/\s+/)[0] || null
}
/** The rest of the name after its first word; null for a guest known by one name. */
export function stayGuestLastName(name: string | null): string | null {
  return name?.trim().split(/\s+/).slice(1).join(' ') || null
}
export const STAY_PAYMENT_METHODS = ['cash', 'bank_transfer', 'card_external', 'other'] as const
export type StayPaymentMethod = typeof STAY_PAYMENT_METHODS[number]
export function stayPaymentMethodLabels(locale = 'en'): Record<StayPaymentMethod, string> {
  return { cash: platformText(locale, 'cms.cash'), bank_transfer: platformText(locale, 'cms.bank_transfer'), card_external: platformText(locale, 'cms.card_outside_blawby'), other: platformText(locale, 'cms.other') }
}

/** The same rule as SQL, for use inside a capacity-claim predicate. */
export const CAPACITY_CONSUMING_SQL = `b.status IN ('pending', 'confirmed')`

/**
 * Done is a fact about the clock, not a stored state: a booking that was not
 * cancelled and whose end has passed is complete. `ends_at`, never `starts_at`
 * — a dinner booked 19:00–21:00 is not over at 19:01.
 */
export function isBookingComplete(booking: { status: BookingStatus; ends_at: string }, at: string): boolean {
  return booking.status === 'confirmed' && booking.ends_at < at
}

/**
 * The stable identity of a generated occurrence.
 *
 * Deliberately built from the rule and the INTENDED local start, never the
 * actual `starts_at`. Rescheduling a session changes its instant but not this
 * key, so the calendar keeps the original occurrence attached to the saved row.
 */
export function occurrenceKey(ruleId: string, localDate: string, localStartTime: string): string {
  return `${ruleId}:${localDate}T${localStartTime}`
}
