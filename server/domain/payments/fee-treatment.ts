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

/** What one line of a request for money pays (#2839): rent or a balance, the deposit, or a one-time charge. A line stored before there were kinds is rent. */
export type RequestLine = { kind?: 'rent' | 'deposit' | 'fee'; amount_minor?: number }

/** The deposit inside what a payment collects. It is the guest's money, so no fee, usage or earning counts it. */
export function depositPart(snapshot: Record<string, unknown>): number {
  const covers = (snapshot.request as { covers?: RequestLine[] } | undefined)?.covers ?? []
  return covers.reduce((sum, line) => sum + (line.kind === 'deposit' ? line.amount_minor ?? 0 : 0), 0)
}

/** What the lines of one kind come to in a captured payment `p` (SQL). */
export const paidLinesSql = (p: string, kind: 'deposit' | 'fee') => `CASE WHEN ${p}.captured_amount > 0 AND json_type(${p}.price_snapshot_json, '$.request') IS NOT NULL THEN (SELECT COALESCE(SUM(json_extract(line.value, '$.amount_minor')), 0)
  FROM json_each(${p}.price_snapshot_json, '$.request.covers') line WHERE json_extract(line.value, '$.kind') = '${kind}') ELSE 0 END`
/** How much of a payment `p` (SQL) was refunded as its deposit, by the deposit ledger. */
export const depositRefundedSql = (p: string) => `CASE WHEN ${p}.refunded_amount > 0 AND json_type(${p}.price_snapshot_json, '$.request') IS NOT NULL THEN (SELECT COALESCE(-SUM(back.amount_minor), 0)
  FROM offline_payments back WHERE back.payment_id = ${p}.id AND back.purpose = 'deposit' AND back.refund_id IS NOT NULL) ELSE 0 END`
export const depositReversedSql = (payment: string) => `(SELECT COALESCE(-SUM(amount_minor), 0) FROM offline_payments WHERE payment_id = ${payment} AND purpose = 'deposit' AND amount_minor < 0)`
export const depositNonrefundableSql = (payment: string) => `(SELECT COALESCE(SUM(amount_minor), 0) FROM offline_payments WHERE payment_id = ${payment} AND purpose = 'deposit_nonrefundable')`
export const depositReturnableSql = (p: string) => `(${paidLinesSql(p, 'deposit')} - ${depositReversedSql(`${p}.id`)} - ${depositNonrefundableSql(`${p}.id`)})`
/** What a payment `p` (SQL) paid toward its stay, and what was refunded of that: a refund that is not the deposit's returns one-time charges before rent. */
export const rentPaidSql = (p: string) => `(${p}.captured_amount - ${paidLinesSql(p, 'deposit')} - ${paidLinesSql(p, 'fee')})`
export const rentRefundedSql = (p: string) => `MAX(0, ${p}.refunded_amount - ${depositRefundedSql(p)} - ${paidLinesSql(p, 'fee')})`
/** What the business earned with a payment `p` (SQL), and what of that was refunded: the deposit in it is the guest's money, and returning it is no refund of a sale. */
export const earnedSql = (p: string) => `(${p}.captured_amount - ${paidLinesSql(p, 'deposit')})`
export const earnedRefundedSql = (p: string) => `(${p}.refunded_amount - ${depositRefundedSql(p)})`
/** What a refund that is not a deposit's return can still take from a payment `p` (SQL). */
export const refundableSql = (p: string) => `(${earnedSql(p)} - ${earnedRefundedSql(p)})`

/** The refund of a deposit is named by its key, as every refund is by what asked for it. */
export const DEPOSIT_RETURN_KEY = 'deposit-return:'
export const depositReturnSql = (refund: string) => `${refund}.idempotency_key LIKE '${DEPOSIT_RETURN_KEY}%'`
/** A payment `p` (SQL) whose money the bank holds for a dispute, or took back with it, so Stripe refuses to refund it. */
const closedDisputes = ['won', 'lost', 'warning_closed', 'prevented']
export const isDisputeOpen = (status: string) => !closedDisputes.includes(status)
export const disputeOpenSql = (status: string) => `${status} NOT IN ('${closedDisputes.join("', '")}')`
export const disputedSql = (p: string) => `EXISTS (SELECT 1 FROM payment_disputes d WHERE d.payment_id = ${p}.id AND (d.status = 'lost' OR ${disputeOpenSql('d.status')}))`
