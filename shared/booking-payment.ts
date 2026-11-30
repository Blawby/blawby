/**
 * What a booking of a session costs and what its guest pays when booking
 * (#2179). The price is charged per guest or once per booking; an offering
 * may take only a deposit toward it online, itself per guest or per booking,
 * with the rest paid to the business at the session, as FareHarbor and Resy
 * collect a balance on arrival. Every reader and writer of these amounts
 * computes them here from the terms the booking froze.
 */

export const PAYMENT_BASES = ['per_guest', 'per_booking'] as const
export type PaymentBasis = typeof PAYMENT_BASES[number]

/** The deposit an offering takes online toward its price, as frozen with a booking. */
export interface BookingPrepayment {
  unit_amount: number
  basis: PaymentBasis
  /** False keeps the deposit when the guest cancels; the business cancelling or declining still returns it. */
  refundable: boolean
}

/** How many units of an amount a party pays for. */
export function paidQuantity(basis: PaymentBasis, partySize: number): number {
  return basis === 'per_booking' ? 1 : partySize
}

/**
 * The booking's price for this party and what is paid online when booking:
 * the whole price, or the deposit when it is less. A deposit as large as the
 * price is the price, paid in full.
 */
export function bookingCharge(payment: { unit_amount: number; basis: PaymentBasis; prepayment: BookingPrepayment | null }, partySize: number): { total_minor: number; due_now_minor: number } {
  const total = payment.unit_amount * paidQuantity(payment.basis, partySize)
  const deposit = payment.prepayment ? payment.prepayment.unit_amount * paidQuantity(payment.prepayment.basis, partySize) : total
  return { total_minor: total, due_now_minor: Math.min(deposit, total) }
}

/** A stored deposit setting read back; anything else is a corrupt row. */
export function isBookingPrepayment(value: unknown): value is BookingPrepayment {
  if (!value || typeof value !== 'object') return false
  const prepayment = value as Record<string, unknown>
  return Number.isSafeInteger(prepayment.unit_amount) && (prepayment.unit_amount as number) > 0
    && (PAYMENT_BASES as readonly unknown[]).includes(prepayment.basis) && typeof prepayment.refundable === 'boolean'
}
