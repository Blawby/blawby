import type Stripe from 'stripe'
import { execute, type BatchQuery, type DbClient } from '~/server/db'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { ONE_TIME_RENT_CATEGORIES, type OneTimeRentCategory } from '~/shared/lease-rent'

export type RentPaymentActivity = {
  id: string
  amount: number
  captured_amount: number
  refunded_amount: number
  created_at: string
  period_start: string | null
  covers: string | null
  one_time_category: OneTimeRentCategory | null
  note: string | null
  sent_at: number | null
  available_on: number | null
  attempt: 'processing' | 'failed' | 'action_required' | null
  payout_id: string | null
  payout_at: number | null
  arrival_at: number | null
  payout_status: Stripe.Payout['status'] | null
  /** The day a one-time request was paid outside Blawby; null for a Stripe payment. */
  paid_on: string | null
}

export function rentActivityQuery(bookingId: string): BatchQuery {
  return {
    query: `SELECT id, amount, captured_amount, refunded_amount, created_at,
      json_extract(price_snapshot_json, '$.installment.period_start') AS period_start,
      json_extract(price_snapshot_json, '$.request.covers') AS covers,
      json_extract(price_snapshot_json, '$.request.one_time_category') AS one_time_category,
      json_extract(price_snapshot_json, '$.request.note') AS note,
      COALESCE(json_extract(price_snapshot_json, '$.rent_sent_at'), json_extract(price_snapshot_json, '$.rent_attempt.sent_at')) AS sent_at,
      json_extract(price_snapshot_json, '$.rent_available_on') AS available_on,
      json_extract(price_snapshot_json, '$.rent_attempt.status') AS attempt,
      json_extract(price_snapshot_json, '$.rent_payout.id') AS payout_id,
      json_extract(price_snapshot_json, '$.rent_payout.created') AS payout_at,
      json_extract(price_snapshot_json, '$.rent_payout.arrival_date') AS arrival_at,
      json_extract(price_snapshot_json, '$.rent_payout.status') AS payout_status, NULL AS paid_on
      FROM payments WHERE organization_id=${BATCH_VIEWER.organization} AND subject_type='booking' AND subject_id=?
      AND json_extract(price_snapshot_json, '$.invoice_id') IS NOT NULL
      UNION ALL SELECT id, amount_minor, amount_minor, 0, paid_on || 'T12:00:00.000Z', NULL, NULL, purpose, note, NULL, NULL, NULL, NULL, NULL, NULL, NULL, paid_on
      FROM offline_payments WHERE organization_id=${BATCH_VIEWER.organization} AND booking_id=? AND purpose IN (SELECT value FROM json_each(?))
      ORDER BY created_at DESC, id`,
    params: [bookingId, bookingId, JSON.stringify(ONE_TIME_RENT_CATEGORIES)],
  }
}

/** Stripe reports processing on the intent and failure on the invoice. The invoice metadata identifies its pending rent record. */
export async function recordRentPaymentAttempt(db: DbClient, organizationId: string, account: string, invoice: Stripe.Invoice,
  status: RentPaymentActivity['attempt'], at: number, sentAt: number | null) {
  const paymentId = invoice.metadata?.blawby_payment_id
  if (!paymentId || invoice.metadata?.blawby_rent_link !== '1') return
  await execute(db, `UPDATE payments SET price_snapshot_json=json_set(price_snapshot_json,'$.rent_attempt',json(?))
    WHERE id=? AND organization_id=? AND stripe_account_id=? AND livemode=? AND captured_amount=0
      AND subject_type='booking' AND subject_id=? AND json_extract(price_snapshot_json,'$.invoice_id')=?
      AND (COALESCE(json_extract(price_snapshot_json,'$.rent_attempt.at'),0),
           COALESCE(json_extract(price_snapshot_json,'$.rent_attempt.count'),0),
           CASE WHEN json_extract(price_snapshot_json,'$.rent_attempt.status') IN ('failed','action_required') THEN 1 ELSE 0 END) <= (?,?,?)`,
  [JSON.stringify({ status, at, count: invoice.attempt_count, sent_at: sentAt }), paymentId, organizationId, account, Number(invoice.livemode), invoice.metadata.blawby_booking_id, invoice.id,
    at, invoice.attempt_count, Number(status !== 'processing')])
}

export async function recordRentPayout(db: DbClient, stripe: Stripe, organizationId: string, account: string, payout: Stripe.Payout) {
  if (!payout.automatic || payout.reconciliation_status !== 'completed') return
  const charges: string[] = []
  for await (const transaction of stripe.balanceTransactions.list({ payout: payout.id, limit: 100 }, { stripeAccount: account })) {
    // Bank debits can appear as payment rather than charge balance transactions.
    const source = typeof transaction.source === 'string' ? transaction.source : transaction.source?.id
    if (source && ['charge', 'payment'].includes(transaction.type)) charges.push(source)
  }
  if (!charges.length) return
  const { id, created, arrival_date, status } = payout
  await execute(db, `UPDATE payments SET price_snapshot_json=json_set(price_snapshot_json,'$.rent_payout',json(?))
    WHERE organization_id=? AND stripe_account_id=? AND livemode=? AND subject_type='booking'
      AND json_extract(price_snapshot_json,'$.invoice_id') IS NOT NULL AND captured_amount>0
      AND stripe_charge_id IN (SELECT value FROM json_each(?))
      AND COALESCE(json_extract(price_snapshot_json,'$.rent_payout.created'),0) <= ?
      AND NOT (json_extract(price_snapshot_json,'$.rent_payout.id') IS ? AND CASE json_extract(price_snapshot_json,'$.rent_payout.status')
        WHEN 'failed' THEN 3 WHEN 'canceled' THEN 3 WHEN 'paid' THEN 2 WHEN 'in_transit' THEN 1 ELSE 0 END > ?)`,
  [JSON.stringify({ id, created, arrival_date, status }), organizationId, account, Number(payout.livemode), JSON.stringify(charges), created, id,
    { pending: 0, in_transit: 1, paid: 2, canceled: 3, failed: 3 }[status]])
}
