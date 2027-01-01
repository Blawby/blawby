import { paymentMoney } from '~/shared/payment-display'
import { isLegalPractice } from '~/utils/site-routing'
import { formatTimestamp, formatTimestampWithZone } from '~/utils/timezone'

/**
 * An appointment's day and time as its guest reads them on every booking page.
 * At a place it is the place's clock. Online (`guestTimezone` given) it is the
 * guest's own first, then the business's where the two differ.
 */
export function appointmentTime(input: { startsAt: string; endsAt?: string; timezone: string; guestTimezone: string | null; locale: string; businessName: string }): { date: string; time: string } {
  const { startsAt, endsAt, timezone, locale } = input
  const day = (zone: string) => formatTimestamp(startsAt, locale, zone, { dateStyle: 'full' })
  const clock = (zone: string) => {
    const hour = { hour: 'numeric', minute: '2-digit' } as const
    return endsAt ? `${formatTimestamp(startsAt, locale, zone, hour)} – ${formatTimestampWithZone(endsAt, locale, zone, hour)}` : formatTimestampWithZone(startsAt, locale, zone, hour)
  }
  const zone = input.guestTimezone ?? timezone
  const date = day(zone)
  let time = clock(zone)
  const theirs = clock(timezone)
  if (theirs !== time) time += `\n${input.businessName}: ${day(timezone) === date ? theirs : `${day(timezone)}, ${theirs}`}`
  return { date, time }
}

/** What a booking's payments say: what a gift voucher and a card paid, what was paid, what was refunded and what Stripe has on its way back. */
export function bookingMoneyRows(paid: { captured_amount: number; refunded_amount: number; refunding_amount: number; currency: string } | null | undefined,
  voucher: { amount: number; returned_amount: number; currency: string } | null | undefined, t: (key: string) => string, locale: string): Array<{ label: string; value: string }> {
  const row = (key: string, amount: number, currency: string) => ({ label: t(key), value: paymentMoney(amount, currency, locale) })
  return [
    ...(voucher ? [row('gift_vouchers.paid_by_voucher', voucher.amount, voucher.currency)] : []),
    ...(voucher?.returned_amount ? [row('gift_vouchers.returned', voucher.returned_amount, voucher.currency)] : []),
    ...(paid ? [
      row('payment.paid', paid.captured_amount, paid.currency),
      ...(paid.refunded_amount > 0 ? [row('cms.refunded', paid.refunded_amount, paid.currency)] : []),
      ...(paid.refunding_amount > 0 ? [row('cms.refund_on_its_way', paid.refunding_amount, paid.currency)] : []),
    ] : []),
  ]
}

/** The words a booking's cancellation is described in: a table's or a stay's reservation, a law practice's consultation, otherwise a booking. */
export function cancelCopyPrefix(productKind: string | null | undefined, vertical: string | null | undefined): 'reservation_cancel' | 'consultation_cancel' | 'experience_cancel' {
  if (productKind === 'table' || productKind === 'stay') return 'reservation_cancel'
  return isLegalPractice(vertical) ? 'consultation_cancel' : 'experience_cancel'
}
