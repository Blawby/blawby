import type { DashboardPresentation } from './dashboard-presentation'

export type ChannelReservation = { channel:string; currency:string; amount:number; count:number }
/** A month’s earnings: payments received (through Blawby or recorded offline) and refunded that month, Airbnb, Booking.com and Vrbo reservations arriving that month, and their total. */
export interface EarningsMonth { month:string; paid:number; refunded:number; channels:number; total:number; channel_reservations:ChannelReservation[] }

/** Where a month's money came from, in the order its bar stacks them and its rows list them; each is a step of the business's accent. */
export const earningsSources = [
 { key:'paid', label:'Payments received', tint:100 },
 { key:'airbnb', label:'Airbnb reservations', tint:55 },
 { key:'booking_com', label:'Booking.com reservations', tint:35 },
 { key:'vrbo', label:'Vrbo reservations', tint:20 },
] as const
export const earningsSourceTint = (key:string) => earningsSources.find(source => source.key === key)?.tint ?? null
/** A month's bar parts: payments kept (received less refunded) and each channel's reservations. */
export function earningsParts(row:EarningsMonth):Array<{key:string;amount:number}> {
 return [{ key:'paid', amount:row.paid-row.refunded }, ...row.channel_reservations.map(reservation => ({ key:reservation.channel, amount:reservation.amount }))].filter(part => part.amount !== 0)
}
/** What `view=performance` answers: the year by month and one month by what was sold. */
export interface EarningsPerformance {
 presentation:DashboardPresentation
 booking_value_title:string
 breakdown:Array<{key:string;label:string;display:string}>
 statistics:Array<{key:string;label:string;display:string}>
 comparison?:{year:number;currency:string;months:EarningsMonth[]}
 currency:string
 payouts_connected?:boolean|null
 channel_reservations:ChannelReservation[]
 months:EarningsMonth[]
 items:Array<{title:string;image_url:string|null;paid:number;count:number}>
}
export interface EarningsOverview { presentation:DashboardPresentation; month:string; performance:EarningsPerformance; payouts:Omit<PayoutsView,'balance'>|null }

/** One payment a payout carried, or one line of the transactions list. */
export interface PayoutItem { gross_amount:number; fee_amount:number; buyer_name:string|null; payment_id:string; title:string; image_url:string|null; amount:number; currency:string; starts_at:string|null; ends_at:string|null; timezone:string|null; name:string|null }
export interface PayoutDetail { created:number; id:string; amount:number; currency:string; status:string; arrival_date:number; bank:{bank_name:string|null;last4:string}|null; items:PayoutItem[]; failure_code:string|null; failure_message:string|null }
/** Stripe's payout list rows, as the Earnings and Paid screens read them. */
export interface PayoutRow { created:number; id:string; amount:number; currency:string; status:string; arrival_date:number }
export interface PayoutsView { configured:boolean; balance?:{available:Array<{amount:number;currency:string}>;pending:Array<{amount:number;currency:string}>}|null; payouts:PayoutRow[]; next_cursor:string|null }

/** One line of the business's transactions list. */
export interface TransactionRow { id:string; created_at:string; currency:string; amount:number; captured_amount:number; refunded_amount:number; title:string; image_url:string|null; buyer_name:string|null; starts_at:string|null; ends_at:string|null; timezone:string|null; to:string }
export type TransactionsScreen = { payments: TransactionRow[]; next_cursor: string | null; locations: Array<{ id: string; title: string; image_url: string | null }> }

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
