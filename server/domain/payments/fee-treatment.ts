import type Stripe from 'stripe'
import { isCurrencyCode } from '~/shared/currencies'
import type { CaptureBalance, PaymentFeeCredit } from '~/shared/earnings-display'
import { isPaymentsFeeMode, PAYMENTS_FEE_RATE, PAYMENTS_FEE_REFUND_TERMS_VERSION, type PaymentsFeeMode } from '~/shared/billing-model'

/** Purchases before fee selection used the existing Separate billing contract. */
export function paymentFeeMode(snapshot: Record<string, unknown>): PaymentsFeeMode {
  if (snapshot.fee_mode === undefined) return 'separate'
  if (!isPaymentsFeeMode(snapshot.fee_mode)) throw new Error('Invalid payment fee mode')
  return snapshot.fee_mode
}

export function refundsPaymentFee(snapshot: Record<string, unknown>): boolean {
  return snapshot.fee_terms_version === PAYMENTS_FEE_REFUND_TERMS_VERSION
}

/** Round each Standard charge half up in its presentment currency's minor unit. */
export function paymentApplicationFee(mode: PaymentsFeeMode, capturedMinor: number): number {
  if (!Number.isSafeInteger(capturedMinor) || capturedMinor < 0) throw new Error('Invalid application fee basis')
  const basisPoints = BigInt(Math.round(PAYMENTS_FEE_RATE * 10_000))
  return mode === 'standard' ? Number((BigInt(capturedMinor) * basisPoints + 5000n) / 10000n) : 0
}

/** Stripe posts the balance transaction asynchronously. A pending amount remains unknown. */
export function captureBalanceJson(charge: Stripe.Charge): string | null {
  const balance = charge.balance_transaction
  if (!balance || typeof balance === 'string') return null
  const currency = balance.currency.toUpperCase()
  if (!isCurrencyCode(currency) || balance.net !== balance.amount - balance.fee) throw new Error('Stripe charge balance does not reconcile')
  return JSON.stringify({
    currency, amount: balance.amount, deducted_fee_amount: balance.fee, net: balance.net,
  } satisfies CaptureBalance)
}

export function readFeeReturns(value: string | null | undefined): PaymentFeeCredit[] | undefined {
  return value ? (JSON.parse(value) as { amounts: PaymentFeeCredit[] }).amounts : undefined
}
