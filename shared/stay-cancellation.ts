import { stayCancellationPolicies, stayLongTermCancellationPolicies, stayNonRefundableTerms, type StayCancellationPolicy, type StayLongTermCancellationPolicy } from './stay-listing.ts'
import { localDateTimeToInstant } from '../utils/timezone.ts'

/**
 * What a guest's cancellation returns, by the policy the stay was booked under,
 * as Airbnb's Help Center states each policy (airbnb.com/help/article/475).
 * This calculation uses the frozen nightly prices. The payment layer applies
 * its result to what the guest paid.
 */

/** Stays of this many nights or more take the home's long-term policy. */
export const LONG_TERM_STAY_NIGHTS = 28

/**
 * The policy a stay was booked under: one of the home's two, chosen by the stay's length, or the
 * non-refundable rate a guest chose instead for a stay under 28 nights where the home offers it.
 */
export type StayBookedPolicy = StayCancellationPolicy | `long_term_${StayLongTermCancellationPolicy}` | 'non_refundable'
export const STAY_NIGHT_CANCELLATION_POLICIES = ['flexible', 'moderate', 'limited', 'firm', 'non_refundable'] as const
export type StayNightCancellationPolicy = (typeof STAY_NIGHT_CANCELLATION_POLICIES)[number]

export const STAY_BOOKED_POLICIES = ['flexible', 'moderate', 'limited', 'firm', 'strict', 'long_term_firm', 'long_term_strict', 'non_refundable'] as const satisfies readonly StayBookedPolicy[]

/** Airbnb's non-refundable option discounts the base price (Help Center article 2600). */
const nonRefundablePriceTenths = 9n
export const NON_REFUNDABLE_PRICE_FACTOR = Number(nonRefundablePriceTenths) / 10

/** A night's price on the non-refundable rate, in whole minor units. */
export const nonRefundableNightPrice = (price: number) => Number((BigInt(price) * nonRefundablePriceTenths + 5n) / 10n)

/**
 * The terms of the policy a stay was booked under, in Airbnb's words: a guest reads them addressed to them ("Get a full refund if you cancel…"),
 * the host about their guests. The long-term terms address no one, so both read them alike.
 */
export function bookedPolicyTerms(policy: StayBookedPolicy, audience: 'guest' | 'host', locale: string = 'en'): { label: string; summary: string; terms: readonly string[]; detail?: string } {
  if (policy === 'non_refundable') {
    const rate = stayNonRefundableTerms(locale)
    return audience === 'guest' ? { label: rate.label, summary: rate.guest.summary, terms: [rate.guest.summary] } : rate
  }
  if (policy.startsWith('long_term_')) return stayLongTermCancellationPolicies(locale)[policy.slice('long_term_'.length) as StayLongTermCancellationPolicy]
  const { label, terms, summary, detail, guest } = stayCancellationPolicies(locale)[policy as StayCancellationPolicy]
  return { label, terms, ...audience === 'guest' ? guest : { summary, detail } }
}

/** The rates a guest can choose for a stay this long: the home's policy, and its non-refundable rate where it offers one. */
export function bookedPolicyFor(nights: number, home: { cancellation_policy: StayCancellationPolicy | null; long_term_cancellation_policy: StayLongTermCancellationPolicy | null }, checkInPolicy?: StayNightCancellationPolicy | null): StayBookedPolicy | null {
  if (nights >= LONG_TERM_STAY_NIGHTS) return home.long_term_cancellation_policy === null ? null : `long_term_${home.long_term_cancellation_policy}`
  return checkInPolicy ?? home.cancellation_policy
}

/** Airbnb Help Center articles 2600 and 3045 give each standard policy its own booking cutoff. */
const nonRefundableLeadDays = { flexible: 1, moderate: 5, limited: 7, firm: 7, strict: 7 } satisfies Record<StayCancellationPolicy, number>

export function nonRefundableOffered(nights: number, enabled: boolean, policy: StayBookedPolicy, arrivalLeadDays: number) {
  if (!enabled || nights >= LONG_TERM_STAY_NIGHTS || arrivalLeadDays + nights > 60) return false
  if (policy === 'non_refundable' || policy === 'long_term_firm' || policy === 'long_term_strict') return false
  return arrivalLeadDays >= nonRefundableLeadDays[policy]
}

/** What a guest reads before cancelling: what comes back to them, and how much of it goes to their gift voucher. */
export function stayRefundSentence(quote: { refund_minor: number; paid_minor: number; voucher_return_minor?: number }, policy: StayBookedPolicy, locale: string,
  money: (minor: number) => string, t: (key: string, values: Record<string, string>) => string): string {
  const returned = quote.refund_minor + (quote.voucher_return_minor ?? 0)
  const { label } = bookedPolicyTerms(policy, 'guest', locale)
  const sentence = returned === quote.paid_minor ? t('cms.cancel_refund_full', { amount: money(quote.paid_minor) })
    : returned > 0 ? t('cms.cancel_refund_partial', { policy: label, refund: money(returned), paid: money(quote.paid_minor) })
      : t('cms.cancel_refund_none', { policy: label, paid: money(quote.paid_minor) })
  return quote.voucher_return_minor ? `${sentence} ${t('gift_vouchers.returns_on_cancel', { amount: money(quote.voucher_return_minor) })}` : sentence
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

export interface StayCancellationInput {
  policy: StayBookedPolicy
  /** Each night the guest paid for, in order. */
  nightly: ReadonlyArray<{ date: string; price_minor: number }>
  /** When the booking was created, for the existing long-term policy. */
  booked_at: string
  /** When the reservation was confirmed, for the standard short-stay window. */
  confirmed_at: string
  /** When the guest cancels. */
  now: string
  timezone: string
  /** The home's check-in time: a night is spent once its check-in time has passed where the home is. */
  check_in_time: string
}

/** The minor amount a guest's own cancellation refunds; 0 when the policy returns nothing. */
export function stayCancellationRefund(input: StayCancellationInput): number {
  const nightStarts = input.nightly.map(night => localDateTimeToInstant(night.date, input.check_in_time, input.timezone, 'compatible').getTime())
  const now = Date.parse(input.now)
  const booked = Date.parse(input.booked_at)
  const confirmed = Date.parse(input.confirmed_at)
  const checkIn = nightStarts[0]!
  const before = now < checkIn
  const untilCheckIn = checkIn - now
  const prices = input.nightly.map(night => night.price_minor)
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const total = sum(prices)
  const spent = nightStarts.filter(start => start <= now).length
  const half = (amount: number) => Math.round(amount / 2)

  if (input.policy === 'long_term_firm' || input.policy === 'long_term_strict') {
    const free = input.policy === 'long_term_firm'
      ? before && untilCheckIn >= 30 * DAY
      : now - booked <= 48 * HOUR && checkIn - booked >= 28 * DAY
    // After that, the nights spent and the next 30 are not refunded.
    return free ? total : sum(prices.slice(spent + 30))
  }

  // Article 475 applies the same grace period to the non-refundable rate.
  if (now >= confirmed && now - confirmed <= DAY && checkIn - confirmed >= 7 * DAY) return total
  switch (input.policy) {
    case 'non_refundable':
      return 0
    case 'flexible':
      // The guest pays the nights spent and one more night.
      return before && untilCheckIn >= DAY ? total : sum(prices.slice(spent + 1))
    case 'moderate':
      // The guest pays the nights spent, one more night and half of the rest.
      return before && untilCheckIn >= 5 * DAY ? total : half(sum(prices.slice(spent + 1)))
    case 'limited':
      return !before ? 0 : untilCheckIn >= 14 * DAY ? total : untilCheckIn >= 7 * DAY ? half(total) : 0
    case 'firm':
      return !before ? 0 : untilCheckIn >= 30 * DAY ? total : untilCheckIn >= 7 * DAY ? half(total) : 0
    case 'strict':
      return before && untilCheckIn >= 7 * DAY ? half(total) : 0
  }
}
