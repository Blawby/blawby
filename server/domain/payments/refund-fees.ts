import type Stripe from 'stripe'
import { execute, executeBatch, queryAll, queryAllPages, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { getStripe } from '~/server/utils/billing'
import type { CloudflareEnv } from '~/server/utils/auth'
import { platformLivemode } from '~/server/utils/stripe-connect'
import { isCurrencyCode } from '~/shared/currencies'
import { publishPaymentNotification } from './notifications'
import { paymentFeeMode, refundsPaymentFee } from './fee-treatment'
import { readPaymentsBillingBasis } from './fx'
import type { Payment } from './index'

const PAYMENT_KEY = 'blawby_payment_id'
const REFUND_KEY = 'blawby_refund_id'

interface FeeCredit {
  amount: number
  currency: string
  stripe_id: string
}

function roundedAmount(numerator: bigint, denominator: bigint): number {
  const amount = Number((numerator * 2n + denominator) / (denominator * 2n))
  if (!Number.isSafeInteger(amount)) throw new Error('Stripe payment fee exceeds exact minor units')
  return amount
}

/** Each successful refund keeps its order on the payment, even when an earlier request was pending. */
function creditShares(refunds: Stripe.Refund[], captured: number, fee: number) {
  const shares = []
  let amountRefunded = 0
  let feeRefunded = 0
  for (const refund of refunds) {
    amountRefunded += refund.amount
    if (!Number.isSafeInteger(amountRefunded) || amountRefunded > captured) throw new Error('Stripe refunds exceed the captured payment')
    const total = roundedAmount(BigInt(fee) * BigInt(amountRefunded), BigInt(captured))
    shares.push({ refund, amount: total - feeRefunded })
    feeRefunded = total
  }
  return shares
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
  await execute(db, `UPDATE payments SET application_fee_refund_json=?
    WHERE id=? AND organization_id=? AND COALESCE(json_extract(application_fee_refund_json,'$.count'),0)<?`,
  [JSON.stringify({ count, amounts }), payment.id, payment.organization_id, count])
}

interface VolumeContract {
  customer: string
  subscription: string
  price: string
  metered_at: number
  fee_amount?: number
}

function invoiceVolumePrice(line: Stripe.InvoiceLineItem): string | null {
  const price = line.pricing?.price_details?.price
  return typeof price === 'string' ? price : price?.id ?? null
}

/** Stripe rounds the line as a whole. Once assigned, its cents stay with their original captures. */
async function allocateInvoicedVolumeFee(db: DbClient, payment: Payment, contract: VolumeContract, line: Stripe.InvoiceLineItem) {
  const quantity = line.quantity
  const fee = line.amount - (line.discount_amounts ?? []).reduce((sum, discount) => sum + discount.amount, 0)
  if (!quantity || !Number.isSafeInteger(quantity) || !Number.isSafeInteger(fee) || fee < 0 || line.currency !== 'usd') {
    throw new Error('Stripe invoice does not have a valid captured volume charge')
  }
  const scope = `organization_id=? AND resource='captured_volume'
    AND json_extract(metadata_json,'$.subscription')=? AND json_extract(metadata_json,'$.price')=?
    AND json_extract(metadata_json,'$.metered_at')>=? AND json_extract(metadata_json,'$.metered_at')<?`
  const params = [payment.organization_id, contract.subscription, contract.price, line.period.start, line.period.end]
  const captures = await queryAllPages<{ id: string; payment_id: string; volume: number; line_id: string | null; fee_amount: number | null }>(db,
    `SELECT id,payment_id,json_extract(billing_basis_json,'$.amount') AS volume,
       json_extract(metadata_json,'$.fee_line_id') AS line_id,json_extract(metadata_json,'$.fee_amount') AS fee_amount
     FROM usage_events WHERE ${scope} ORDER BY json_extract(metadata_json,'$.metered_at'),payment_id`, params)
  const original = captures.find(capture => capture.payment_id === payment.id)
  if (!original || captures.some(capture => capture.line_id !== null && capture.line_id !== line.id) ||
      captures.reduce((sum, capture) => sum + capture.volume, 0) > quantity) {
    throw new Error('Stripe invoice does not cover the recorded captured volume')
  }
  if (original.fee_amount !== null) return original.fee_amount
  const assigned = captures.filter(capture => capture.line_id === line.id)
  let volume = assigned.reduce((sum, capture) => sum + capture.volume, 0)
  const portion = (units: number) => roundedAmount(BigInt(fee) * BigInt(units), BigInt(quantity))
  const plan = captures.filter(capture => !capture.line_id).map(capture => {
    const before = portion(volume)
    volume += capture.volume
    return { id: capture.id, amount: portion(volume) - before }
  })
  const saved = await execute(db, `WITH already AS MATERIALIZED (
    SELECT count(*) AS assigned FROM usage_events WHERE ${scope} AND json_extract(metadata_json,'$.fee_line_id')=?
  )
  UPDATE usage_events SET metadata_json = json_set(metadata_json,'$.fee_line_id',?,'$.fee_amount',json_extract(item.value,'$.amount'))
  FROM json_each(?) AS item, already
  WHERE usage_events.id=json_extract(item.value,'$.id') AND already.assigned=? AND json_extract(metadata_json,'$.fee_line_id') IS NULL`,
  [...params, line.id, line.id, JSON.stringify(plan), assigned.length])
  if (saved.meta.changes !== plan.length) throw new Error('The Stripe invoice allocation changed while its fee was being recorded')
  return plan.find(entry => entry.id === original.id)!.amount
}

async function invoicedVolumeFee(db: DbClient, stripe: Stripe, payment: Payment, contract: VolumeContract): Promise<number | null> {
  for await (const invoice of stripe.invoices.list({ customer: contract.customer, subscription: contract.subscription, created: { gte: contract.metered_at }, limit: 50 })) {
    if (invoice.livemode !== Boolean(payment.livemode)) throw new Error('Stripe invoice is outside the capture mode')
    if (invoice.status === 'draft' || invoice.status === 'void') continue
    for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 })) {
      if (invoiceVolumePrice(line) === contract.price &&
          contract.metered_at >= line.period.start && contract.metered_at < line.period.end) {
        return allocateInvoicedVolumeFee(db, payment, contract, line)
      }
    }
  }
  // The platform's invoice.finalized event processes refunds when the fee is first billed.
  return null
}

async function separateFeeCredits(db: DbClient, env: CloudflareEnv, payment: Payment, refunds: Stripe.Refund[], credits: Map<string, FeeCredit>, earliest: number) {
  const original = await queryFirst<{ billing_basis_json: string; metadata_json: string | null }>(db, `SELECT billing_basis_json, metadata_json
    FROM usage_events WHERE payment_id = ? AND organization_id = ? AND resource = 'captured_volume' AND provider_occurred_at IS NOT NULL`,
  [payment.id, payment.organization_id])
  if (!original?.billing_basis_json) throw new Error('The original Stripe volume charge has not been recorded')
  const basis = readPaymentsBillingBasis(original.billing_basis_json, payment.captured_amount, payment.currency)
  if (!basis.amount) return
  const contract = JSON.parse(original.metadata_json ?? 'null') as VolumeContract | null
  if (!contract?.customer || !contract.subscription || !contract.price || !contract.metered_at) throw new Error('Captured volume has no original Stripe contract')
  const stripe = getStripe(env)
  const fee = contract.fee_amount ?? await invoicedVolumeFee(db, stripe, payment, contract)
  if (fee === null) return
  const shares = creditShares(refunds, payment.captured_amount, fee)
    .filter(({ refund, amount }) => amount > 0 && !credits.has(refund.id))
  if (!shares.length) return
  const isCredit = (receipt: Stripe.CustomerBalanceTransaction) => receipt.amount < 0
    && receipt.currency === 'usd' && receipt.customer === contract.customer
    && receipt.livemode === Boolean(payment.livemode) && receipt.type === 'adjustment'
  const prior = new Map<string, Stripe.CustomerBalanceTransaction>()
  for await (const receipt of stripe.customers.listBalanceTransactions(contract.customer, { limit: 100 })) {
    if (receipt.created < earliest) break
    const refundId = receipt.metadata?.[REFUND_KEY]
    if (refundId && receipt.metadata?.[PAYMENT_KEY] === payment.id) {
      if (!isCredit(receipt)) throw new Error('Stripe balance transaction does not match the payment fee credit')
      if (prior.has(refundId)) throw new Error('Stripe has more than one billing credit for this refund')
      prior.set(refundId, receipt)
    }
  }
  const result = new Map<string, FeeCredit>()
  let remainingFee = fee + [...prior.values()].reduce((sum, receipt) => sum + receipt.amount, 0)
  if (remainingFee < 0) throw new Error('Stripe credits exceed the billed payment fee')
  for (const { refund, amount } of shares) {
    const previous = prior.get(refund.id)
    const credited = previous ? -previous.amount : Math.min(amount, remainingFee)
    if (credited <= 0) continue
    const receipt = previous ?? await stripe.customers.createBalanceTransaction(contract.customer, {
      amount: -credited, currency: 'usd', description: 'Blawby Payments fee returned for a buyer refund',
      metadata: { [PAYMENT_KEY]: payment.id, [REFUND_KEY]: refund.id, blawby_subscription_id: contract.subscription },
    }, { idempotencyKey: `blawby-volume-credit:${contract.customer}:${refund.id}` })
    if (receipt.amount !== -credited || !isCredit(receipt)) {
      throw new Error('Stripe balance credit does not match the returned payment fee')
    }
    if (!previous) remainingFee -= credited
    result.set(refund.id, { amount: credited, currency: 'USD', stripe_id: receipt.id })
  }
  return result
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
  const recorded = await queryAll<{ stripe_refund_id: string; status: string; fee_credit_json: string | null }>(db,
    `SELECT stripe_refund_id, status, fee_credit_json FROM payment_refunds
      WHERE payment_id = ? AND fee_refund_order > 0 ORDER BY fee_refund_order`, [payment.id])
  if (!recorded.some(row => row.status === 'succeeded' && !row.fee_credit_json)) return
  const provider = new Map<string, Stripe.Refund>()
  for await (const refund of stripe.refunds.list({ charge: payment.stripe_charge_id, limit: 100 }, { stripeAccount: payment.stripe_account_id })) {
    if (refund.charge !== payment.stripe_charge_id || refund.currency.toUpperCase() !== payment.currency ||
        !Number.isSafeInteger(refund.amount) || refund.amount <= 0) throw new Error('Stripe refund does not belong to this fee basis')
    provider.set(refund.id, refund)
  }
  let earliest = Infinity
  const refunds: Stripe.Refund[] = []
  for (const row of recorded) {
    const refund = provider.get(row.stripe_refund_id)
    if (!refund) throw new Error('Stripe could not read the recorded refund')
    earliest = Math.min(earliest, refund.created)
    if (refund.status === 'succeeded') refunds.push(refund)
  }
  const credits = new Map(recorded.filter(row => row.fee_credit_json).map(row => [row.stripe_refund_id, JSON.parse(row.fee_credit_json!) as FeeCredit]))
  const corrected = await separateFeeCredits(db, env, payment, refunds, credits, earliest)
  if (!corrected) return
  const writes: BatchQuery[] = Array.from(corrected, ([refundId, credit]) => ({
    query: 'UPDATE payment_refunds SET fee_credit_json = ? WHERE payment_id = ? AND stripe_refund_id = ? AND fee_credit_json IS NULL',
    params: [JSON.stringify(credit), payment.id, refundId],
  }))
  if (writes.length) await executeBatch(db, writes, { operation: 'Record Stripe payment fee returns' })
}


/** The same Stripe invoice that bills previously refunded volume releases the corresponding fee credits. */
export async function publishFinalizedVolumeRefunds(env: CloudflareEnv, stripe: Stripe, invoice: Stripe.Invoice) {
  const parent = invoice.parent?.subscription_details?.subscription
  const subscription = typeof parent === 'string' ? parent : parent?.id
  if (!subscription || !await queryFirst(env.DB, `SELECT 1
    FROM usage_events u JOIN payment_refunds r ON r.payment_id=u.payment_id
    WHERE u.resource='captured_volume' AND json_extract(u.metadata_json,'$.subscription')=?
      AND r.status='succeeded' AND r.fee_refund_order > 0 AND r.fee_credit_json IS NULL
      AND COALESCE(json_extract(u.metadata_json,'$.fee_amount'),1)>0 LIMIT 1`, [subscription])) return
  for await (const line of stripe.invoices.listLineItems(invoice.id, { limit: 100 })) {
    const price = invoiceVolumePrice(line)
    if (!price || !line.quantity) continue
    const payments = await queryAllPages<{ id: string; organization_id: string; refund_id: string; amount: number }>(env.DB, `
      SELECT p.id,p.organization_id,r.stripe_refund_id AS refund_id,r.amount
      FROM usage_events u JOIN payments p ON p.id=u.payment_id AND p.organization_id=u.organization_id
        JOIN payment_refunds r ON r.payment_id=p.id
      WHERE u.resource='captured_volume' AND p.livemode=? AND r.status='succeeded' AND r.fee_refund_order > 0
        AND r.fee_credit_json IS NULL AND COALESCE(json_extract(u.metadata_json,'$.fee_amount'),1)>0
        AND r.fee_refund_order=(SELECT MIN(needed.fee_refund_order)
          FROM payment_refunds needed WHERE needed.payment_id=p.id AND needed.status='succeeded' AND needed.fee_credit_json IS NULL)
        AND json_extract(u.metadata_json,'$.subscription')=? AND json_extract(u.metadata_json,'$.price')=?
        AND json_extract(u.metadata_json,'$.metered_at')>=? AND json_extract(u.metadata_json,'$.metered_at')<?
      ORDER BY p.id`, [Number(invoice.livemode), subscription, price, line.period.start, line.period.end])
    for (const payment of payments) {
      await publishPaymentNotification(env, payment, { kind: 'refund_succeeded', nativeId: payment.refund_id, status: 'succeeded', amount: payment.amount })
    }
  }
}
