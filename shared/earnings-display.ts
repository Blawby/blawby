import type { CurrencyCode } from './currencies'
import type { DashboardPresentation } from './dashboard-presentation'
import type { StayChannel } from './stay-channels'
import { paymentStateLabel } from './payment-display'
import { platformText } from './platform-locales'
import { STAY_PAYMENT_METHODS, stayPaymentMethodLabels } from './bookings'

/** `upcoming` and `upcoming_count` are the part of `amount` and `count` whose guests arrive after today. */
export type ChannelReservation = { channel:StayChannel; currency:string; amount:number; upcoming:number; count:number; upcoming_count:number }
export const channelReservationLabelKey = (channel: StayChannel) => channel === 'direct' ? 'cms.direct_booking_channel' : `cms.${channel}_reservations`
/** Payments, refunds and the fees taken from them by payment month, and stored channel reservation amounts by arrival month. */
export interface EarningsMonth { month:string; paid:number; refunded:number; fees:number; channels:number; upcoming:number; total:number; channel_reservations:ChannelReservation[] }

/** The step of the business's accent assigned to each source: what was paid here is solid, what a channel collects is pale, and what is still to come palest. */
const earningsTints = { paid: 100, direct: 75, vrbo: 55, booking_com: 40, airbnb: 25, upcoming: 10 } satisfies Record<'paid' | 'upcoming' | StayChannel, number>
export const earningsSourceTint = (key:string) => Object.hasOwn(earningsTints, key) ? earningsTints[key as keyof typeof earningsTints] : null
/** What the business receives of a month's payments: what was paid, less refunds and fees, as each payment's own line and page show it. */
export const paidEarnings = (row:Pick<EarningsMonth,'paid'|'refunded'|'fees'>) => row.paid-row.refunded-row.fees
/** A month's bar parts: what is received of its payments and each channel's reservations, those whose guests have arrived; `future` adds what guests arriving later bring. */
export function earningsParts(row:EarningsMonth, future = false):Array<{key:string;amount:number}> {
 return [{ key:'paid', amount:paidEarnings(row) }, ...row.channel_reservations.map(reservation => ({ key:reservation.channel, amount:reservation.amount-reservation.upcoming })), { key:'upcoming', amount:future?row.upcoming:0 }].filter(part => part.amount !== 0)
}
/**
 * The one figure a screen shows for a month: the money that has arrived, and with `future` what guests arriving later bring too. Without `future`
 * a month after `current`, the business's month now, is not reported yet (`null`).
 */
export function shownEarnings(row:EarningsMonth, current:string, future = false):number|null {
 return !future && row.month > current ? null : future ? row.total : arrivedEarnings(row)
}
/** A month's money that has arrived: its total less what guests arriving after today bring. */
export const arrivedEarnings = (row:EarningsMonth) => row.total - row.upcoming
/** What `view=performance` answers: the year by month and one month by what was sold. */
export interface EarningsPerformance {
 /** The month the detail is of: the one asked for, or the business's month now in its own clock. */
 month:string
 presentation:DashboardPresentation
 booking_value_title:string
 breakdown:Array<{key:string;label:string;display:string}>
 statistics:Array<{key:string;label:string;display:string}>
 comparison?:{year:number;currency:string;months:EarningsMonth[]}
 currency:string
 payouts_connected?:boolean|null
 /** The Stripe accounts the business used before its fee method changed, each with its own payouts. */
 previous_accounts?:Array<{stripe_account_id:string;retained_at:string}>
 channel_reservations:ChannelReservation[]
 months:EarningsMonth[]
 /** The selected month's tax included in its payments. */
 tax:number
 items:Array<{title:string;image_url:string|null;paid:number;count:number}>
}
/** `payouts` is always null: released iPhone builds (through 1.9.4) decode the key; payouts are shown in Stripe's Express Dashboard. */
export interface EarningsOverview { presentation:DashboardPresentation; month:string; performance:EarningsPerformance; payouts:null }

/** One payment a payout carried, or one line of the transactions list. */
export interface PayoutItem { gross_amount:number; fee_amount:number; buyer_name:string|null; payment_id:string; title:string; image_url:string|null; amount:number; currency:string; starts_at:string|null; ends_at:string|null; timezone:string|null; name:string|null }
export interface PayoutDetail { created:number; id:string; amount:number; currency:string; status:string; arrival_date:number; bank:{bank_name:string|null;last4:string}|null; items:PayoutItem[]; failure_code:string|null; failure_message:string|null }

/**
 * One line of the business's transactions list: a Blawby payment (`created_at`, its instant) or a payment the host recorded (`method`, how it was
 * paid, `withheld` for a deposit kept or `nonrefundable` for the part of one never owed back; no time). `day` is the business's own date for either.
 */
export interface CaptureBalance { currency: CurrencyCode; amount: number; deducted_fee_amount: number; net: number }
export interface PaymentFeeCredit { amount: number; currency: CurrencyCode }
/** What a payment is for, as a screen names it: its booking's home and days, and the month it covers of a stay paid monthly. */
export type PaidFor = { booked_name: string | null; booked_from: string | null; booked_until: string | null; timezone: string | null; period_start: string | null; period_end: string | null }
export interface TransactionRow { id:string; kind:'payment'|'offline'; day:string; created_at:string|null; method:string|null; currency:string; amount:number; captured_amount:number; refunded_amount:number; net_amount:number; capture_balance?: CaptureBalance | null; separately_billed_costs?: Array<{ currency: CurrencyCode; amount: number }>; fee_credits?: PaymentFeeCredit[]; title:string; image_url:string|null; buyer_name:string|null; guest_name:string|null; starts_at:string|null; ends_at:string|null; timezone:string|null; to:string }
/** What happened to a line's money: a Blawby payment's state, how a recorded payment was paid, or a deposit kept. */
export function transactionStateLabel(row: Pick<TransactionRow, 'kind' | 'method' | 'captured_amount' | 'refunded_amount'>, locale = 'en') {
  if (row.kind === 'payment') return paymentStateLabel(row, locale)
  if (row.method === 'withheld') return platformText(locale, 'cms.kept')
  if (row.method === 'nonrefundable') return platformText(locale, 'cms.deposit_never_owed_back')
  const method = STAY_PAYMENT_METHODS.find(value => value === row.method)
  if (!method) throw new Error(`A recorded payment has no method: ${row.method}`)
  return stayPaymentMethodLabels(locale)[method]
}

export type TransactionsScreen = { payments: TransactionRow[]; next_cursor: string | null; totals: Array<{ currency: string; paid: number; refunded: number; net: number }>; timezone: string; from: string; through: string; locations: Array<{ id: string; title: string; image_url: string | null }> }

/** Agreed booking values by the visit's local month, distinct from collections and payouts. */
export interface BookingValueReport {
 presentation:DashboardPresentation
 title:string
 bookings_label:string
 future_label:string
 empty_label:string
 note:string
 year:number
 unpriced_label:string
 unpriced_bookings:number
 reports:Array<{currency:string;months:Array<{month:string;total_minor:number;bookings:number}>;items:Array<{product_id:string;title:string;image_url:string|null;month:string;total_minor:number;bookings:number}>}>
}
