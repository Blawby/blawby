import type Stripe from 'stripe'
import { execute, queryAll, queryAllPages, queryFirst, type DbClient } from '~/server/db'
import { getStripe } from '~/server/utils/billing'
import type { CloudflareEnv } from '~/server/utils/auth'
import { platformLivemode } from '~/server/utils/stripe-connect'
import { isCurrencyCode } from '~/shared/currencies'
import { publishEvent } from '~/server/events'
import { depositPart, paymentFeeMode, refundsPaymentFee } from './fee-treatment'
import { readPaymentsBillingBasis } from './fx'
import type { Payment } from './index'

const PAYMENT_KEY = 'blawby_payment_id'
function roundedAmount(numerator: bigint, denominator: bigint): number {
  const amount = Number((numerator * 2n + denominator) / (denominator * 2n))
  if (!Number.isSafeInteger(amount)) throw new Error('Stripe payment fee exceeds exact minor units')
  return amount
}

/** Net Stripe fee returns use settlement currency and include Stripe's refund failure offsets. */
export async function recordApplicationFeeReturns(db: DbClient, stripe: Stripe, fee: Stripe.ApplicationFee) {
  const account = typeof fee.account === 'string' ? fee.account : fee.account.id
  const charge = typeof fee.charge === 'string' ? fee.charge : fee.charge.id
  const payment = await queryFirst<Payment>(db, `
    SELECT * FROM payments WHERE stripe_account_id=? AND livemode=? AND stripe_charge_id=?`,
    [account, Number(fee.livemode), charge])
  if (!payment) return
  const snapshot = JSON.parse(payment.price_snapshot_json)
  if (!refundsPaymentFee(snapshot) || paymentFeeMode(snapshot) !== 'standard') return
  const returned = new Map<string, number>()
  let count = 0
  const record = (amount: number, code: string) => {
    const currency = code.toUpperCase()
    if (!isCurrencyCode(currency) || !Number.isSafeInteger(amount)) throw new Error('Stripe application fee return has an invalid amount')
    returned.set(currency, (returned.get(currency) ?? 0) + amount)
    count++
  }
  for await (const receipt of stripe.applicationFees.listRefunds(fee.id, { limit: 100 })) {
    if (receipt.amount < 0 || receipt.fee !== fee.id) throw new Error('Stripe application fee refund does not match this payment')
    record(receipt.amount, receipt.currency)
  }
  if (!count) return
  const application = typeof fee.application === 'string' ? fee.application : fee.application.id
  for await (const refund of stripe.refunds.list({ charge, limit: 100, expand: ['data.failure_balance_transaction'] }, { stripeAccount: account })) {
    if (refund.status !== 'failed' && refund.status !== 'canceled') continue
    const failure = refund.failure_balance_transaction
    if (!failure) continue
    if (typeof failure === 'string' || failure.source !== refund.id) throw new Error('Stripe refund failure does not identify its balance transaction')
    const reversed = new Map<string, number>()
    for (const detail of failure.fee_details) {
      if (detail.type !== 'application_fee' || detail.application !== application) continue
      record(-detail.amount, detail.currency)
      reversed.set(detail.currency, (reversed.get(detail.currency) ?? 0) + detail.amount)
    }
    // A replacement refund can return the fee Stripe collected on a canceled refund.
    if (!reversed.size) continue
    for await (const adjustment of stripe.balanceTransactions.list({ source: refund.id, type: 'adjustment', limit: 100 }, { stripeAccount: account })) {
      const remaining = reversed.get(adjustment.currency) ?? 0
      if (adjustment.source !== refund.id || adjustment.reporting_category !== 'fee' || adjustment.net <= 0 || !remaining) continue
      const returnedAgain = Math.min(adjustment.net, remaining)
      record(returnedAgain, adjustment.currency)
      reversed.set(adjustment.currency, remaining - returnedAgain)
    }
  }
  const amounts = Array.from(returned, ([currency, amount]) => ({ currency, amount })).filter(receipt => receipt.amount !== 0)
  await execute(db, `UPDATE payments SET fee_returns_json=?
    WHERE id=? AND organization_id=? AND COALESCE(json_extract(fee_returns_json,'$.count'),0)<?`,
  [JSON.stringify({ count, amounts }), payment.id, payment.organization_id, count])
}

interface VolumeContract {
  customer: string
  subscription: string
  price: string
  metered_at: number
}

function invoiceVolumePrice(line: Stripe.InvoiceLineItem): string | null {
  const price = line.pricing?.price_details?.price
  return typeof price === 'string' ? price : price?.id ?? null
}

/** Adjacent usage receipts share the actual Stripe line's rounded cents. */
async function invoicedPaymentShare(db: DbClient, payment: Payment, contract: VolumeContract, line: Stripe.InvoiceLineItem) {
  const quantity = line.quantity
  const fee = line.amount - (line.discount_amounts ?? []).reduce((sum, discount) => sum + discount.amount, 0)
  if (!quantity || !Number.isSafeInteger(quantity) || !Number.isSafeInteger(fee) || fee < 0 || line.currency !== 'usd') {
    throw new Error('Stripe invoice does not have a valid captured volume charge')
  }
  // Captured volume is written by the single payment event consumer. A receipt recovered
  // after invoicing belongs after earlier stored receipts, even if Stripe accepted it first.
  const capture = await queryFirst<{ before: number; through: number; total: number }>(db, `
    WITH period AS MATERIALIZED (
      SELECT payment_id, id, created_at, json_extract(billing_basis_json,'$.amount') AS volume
      FROM usage_events
      WHERE organization_id=? AND resource='captured_volume'
        AND json_extract(metadata_json,'$.subscription')=? AND json_extract(metadata_json,'$.price')=?
        AND json_extract(metadata_json,'$.metered_at')>=? AND json_extract(metadata_json,'$.metered_at')<?
    )
    SELECT COALESCE(SUM(CASE WHEN (p.created_at,p.id)<(c.created_at,c.id) THEN p.volume END),0) AS before,
      SUM(CASE WHEN (p.created_at,p.id)<=(c.created_at,c.id) THEN p.volume END) AS through,
      SUM(p.volume) AS total
    FROM period c CROSS JOIN period p WHERE c.payment_id=? GROUP BY c.id`,
  [payment.organization_id, contract.subscription, contract.price, line.period.start, line.period.end, payment.id])
  if (!capture || capture.through <= capture.before || capture.total > quantity) {
    throw new Error('Stripe invoice does not cover the recorded captured volume')
  }
  const portion = (units: number) => roundedAmount(BigInt(fee) * BigInt(units), BigInt(quantity))
  return portion(capture.through) - portion(capture.before)
}

async function invoicedVolumeFee(db: DbClient, stripe: Stripe, payment: Payment, contract: VolumeContract): Promise<number | null> {
  for await (const invoice of stripe.invoices.list({ customer: contract.customer, subscription: contract.subscription, created: { gte: contract.metered_at }, limit: 50 })) {
    if (invoice.livemode !== Boolean(payment.livemode)) throw new Error('Stripe invoice is outside the capture mode')
    if (invoice.status === 'draft' || invoice.status === 'void') continue
    for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 })) {
      if (invoiceVolumePrice(line) === contract.price &&
          contract.metered_at >= line.period.start && contract.metered_at < line.period.end) {
        return invoicedPaymentShare(db, payment, contract, line)
      }
    }
  }
  // The platform's invoice.finalized event processes refunds when the fee is first billed.
  return null
}

async function separateFeeCredit(db: DbClient, env: CloudflareEnv, payment: Payment, earned: number, refunded: number, earliest: number) {
  const original = await queryFirst<{ billing_basis_json: string; metadata_json: string | null }>(db, `SELECT billing_basis_json, metadata_json
    FROM usage_events WHERE payment_id = ? AND organization_id = ? AND resource = 'captured_volume' AND provider_occurred_at IS NOT NULL`,
  [payment.id, payment.organization_id])
  if (!original?.billing_basis_json) throw new Error('The original Stripe volume charge has not been recorded')
  if (!readPaymentsBillingBasis(original.billing_basis_json, earned, payment.currency).amount) return
  const contract = JSON.parse(original.metadata_json ?? 'null') as VolumeContract | null
  if (!contract?.customer || !contract.subscription || !contract.price || !contract.metered_at) throw new Error('Captured volume has no original Stripe contract')
  const stripe = getStripe(env)
  const fee = await invoicedVolumeFee(db, stripe, payment, contract)
  if (!fee) return
  const target = roundedAmount(BigInt(fee) * BigInt(refunded), BigInt(earned))
  const isCredit = (receipt: Stripe.CustomerBalanceTransaction) => receipt.amount < 0
    && receipt.currency === 'usd' && receipt.customer === contract.customer
    && receipt.livemode === Boolean(payment.livemode) && receipt.type === 'adjustment'
  let credited = 0
  for await (const receipt of stripe.customers.listBalanceTransactions(contract.customer, { limit: 100 })) {
    if (receipt.created < earliest) break
    if (receipt.metadata?.[PAYMENT_KEY] !== payment.id) continue
    if (!isCredit(receipt)) throw new Error('Stripe balance transaction does not match the payment fee credit')
    credited -= receipt.amount
  }
  if (credited > fee) throw new Error('Stripe credits exceed the billed payment fee')
  if (target > credited) {
    const amount = credited - target
    const receipt = await stripe.customers.createBalanceTransaction(contract.customer, {
      amount, currency: 'usd', description: 'Blawby Payments fee returned for a buyer refund',
      metadata: { [PAYMENT_KEY]: payment.id },
    }, { idempotencyKey: `blawby-volume-credit:${contract.customer}:${payment.id}:${credited}` })
    if (receipt.amount !== amount || !isCredit(receipt)) throw new Error('Stripe balance credit does not match the returned payment fee')
    credited -= receipt.amount
  }
  if (credited) {
    const projection = JSON.stringify({ amounts: [{ amount: credited, currency: 'USD' }] })
    await execute(db, 'UPDATE payments SET fee_returns_json=? WHERE id=? AND organization_id=? AND fee_returns_json IS NOT ?',
      [projection, payment.id, payment.organization_id, projection])
  }
}

/** Reconcile Stripe's settled refunds against the original fee, independently of disputes. */
export async function reconcilePaymentFeeCredits(db: DbClient, stripe: Stripe, env: CloudflareEnv, payment: Payment) {
  const snapshot = JSON.parse(payment.price_snapshot_json) as Record<string, unknown>
  if (!refundsPaymentFee(snapshot)) return
  const standard = paymentFeeMode(snapshot) === 'standard'
  if (!payment.captured_amount || !payment.stripe_charge_id) return
  if (standard) {
    const fees = await stripe.applicationFees.list({ charge: payment.stripe_charge_id, limit: 2 })
    if (fees.data.length > 1) throw new Error('Stripe returned more than one application fee for this charge')
    if (fees.data[0]) await recordApplicationFeeReturns(db, stripe, fees.data[0])
    return
  }
  if (Boolean(payment.livemode) !== platformLivemode(env)) return
  const eligible = await queryAll<{ stripe_refund_id: string; status: string }>(db,
    'SELECT stripe_refund_id, status FROM payment_refunds WHERE payment_id=? AND voluntary_refund=1', [payment.id])
  if (!eligible.length) return
  const ids = new Set(eligible.map(row => row.stripe_refund_id))
  const settled = new Set(eligible.flatMap(row => row.status === 'succeeded' ? [row.stripe_refund_id] : []))
  let earliest = Infinity
  let refunded = 0
  const succeeded: string[] = []
  for await (const refund of stripe.refunds.list({ charge: payment.stripe_charge_id, limit: 100 }, { stripeAccount: payment.stripe_account_id })) {
    if (!ids.delete(refund.id)) continue
    if (refund.charge !== payment.stripe_charge_id || refund.currency.toUpperCase() !== payment.currency ||
        !Number.isSafeInteger(refund.amount) || refund.amount <= 0) throw new Error('Stripe refund does not belong to this fee basis')
    earliest = Math.min(earliest, refund.created)
    // How much of a refund was deposit is saved with its success, whose own notice then counts it here.
    if (refund.status === 'succeeded' && settled.has(refund.id)) {
      refunded += refund.amount
      succeeded.push(refund.id)
    }
  }
  const earned = payment.captured_amount - depositPart(snapshot)
  // A deposit is returned without a fee, as it was paid without one.
  if (earned < payment.captured_amount) refunded -= (await queryFirst<{ deposit: number }>(db, `SELECT COALESCE(-SUM(back.amount_minor),0) AS deposit
    FROM offline_payments back JOIN payment_refunds refund ON refund.id=back.refund_id AND refund.payment_id=back.payment_id
    WHERE back.payment_id=? AND back.purpose='deposit' AND refund.stripe_refund_id IN (SELECT value FROM json_each(?))`, [payment.id, JSON.stringify(succeeded)]))!.deposit
  if (ids.size || refunded > earned) throw new Error('Stripe refunds do not match the captured payment')
  if (refunded) await separateFeeCredit(db, env, payment, earned, refunded, earliest)
}

/** The same Stripe invoice that bills previously refunded volume releases the corresponding fee credits. */
export async function publishFinalizedVolumeRefunds(env: CloudflareEnv, stripe: Stripe, invoice: Stripe.Invoice) {
  const parent = invoice.parent?.subscription_details?.subscription
  const subscription = typeof parent === 'string' ? parent : parent?.id
  if (!subscription || !await queryFirst(env.DB, `SELECT 1
    FROM usage_events u JOIN payment_refunds r ON r.payment_id=u.payment_id
    WHERE u.resource='captured_volume' AND json_extract(u.metadata_json,'$.subscription')=?
      AND r.status='succeeded' AND r.voluntary_refund=1 LIMIT 1`, [subscription])) return
  for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 })) {
    const price = invoiceVolumePrice(line)
    if (!price || !line.quantity) continue
    const payments = await queryAllPages<{ id: string; organization_id: string }>(env.DB, `
      SELECT DISTINCT p.id,p.organization_id
      FROM usage_events u JOIN payments p ON p.id=u.payment_id AND p.organization_id=u.organization_id
        JOIN payment_refunds r ON r.payment_id=p.id
      WHERE u.resource='captured_volume' AND p.livemode=? AND r.status='succeeded' AND r.voluntary_refund=1
        AND json_extract(u.metadata_json,'$.subscription')=? AND json_extract(u.metadata_json,'$.price')=?
        AND json_extract(u.metadata_json,'$.metered_at')>=? AND json_extract(u.metadata_json,'$.metered_at')<?
      ORDER BY p.id`, [Number(invoice.livemode), subscription, price, line.period.start, line.period.end])
    for (const payment of payments) {
      await publishEvent(env, { type: 'payment.financial', organization_id: payment.organization_id, payment_id: payment.id })
    }
  }
}
