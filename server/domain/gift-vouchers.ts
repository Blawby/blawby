import { HTTPError } from 'nitro'
import { bound, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import type { OrderSnapshot } from '~/server/domain/goods'
import { tokenHash } from '~/server/domain/payments/buyer'
import type { Payment } from '~/server/domain/payments'
import type { CloudflareEnv } from '~/server/utils/auth'
import { assertBookingBatchWrite } from '~/server/utils/availability'
import { hmacHex } from '~/server/utils/reply-address'

export interface GiftVoucher {
  id: string
  order_id: string
  order_number: number
  title: string
  location_id: string
  location_title: string
  eligible_product_id: string | null
  eligible_product_slug: string | null
  eligible_product_kind: 'experience' | 'stay' | 'table' | 'service' | null
  location_slug: string
  eligible_product_title: string | null
  currency: string
  amount: number
  balance: number
  redeemed: number
  refunded: number
  created_at: string
}

export interface VoucherSpend {
  voucher_id: string
  amount: number
  covered_amount: number
  fixed: boolean
}

export function voucherUnavailable(): never {
  throw new HTTPError({ statusCode: 409, message: 'This gift voucher has no available value for this booking.', data: { code: 'GIFT_VOUCHER_UNAVAILABLE', field: 'voucher_code' } })
}

export function voucherWriteRefused(error: unknown): boolean {
  return error instanceof Error && error.message.includes('GIFT_VOUCHER_WRITE_REFUSED')
}

export async function voucherCodeHash(code: unknown): Promise<string | null> {
  if (code === undefined || code === null || code === '') return null
  if (typeof code !== 'string' || !/^[0-9a-f]{40}$/i.test(code.trim())) voucherUnavailable()
  return tokenHash(code.trim().toLowerCase())
}

export function giftVoucherCode(env: Pick<CloudflareEnv, 'EMAIL_REPLY_SECRET'>, voucherId: string) {
  if (!env.EMAIL_REPLY_SECRET) throw new Error('Gift voucher signing secret is required')
  return hmacHex(env.EMAIL_REPLY_SECRET, `gift-voucher:v1:${voucherId}`, 20)
}

/** The same calculation checks a quote and the predicate in the spending batch. */
function voucherChangesSql(includeHolds: boolean, excludedPayment = 'NULL') {
  return `COALESCE((
    SELECT SUM(e.amount) FROM gift_voucher_entries e
    WHERE e.organization_id=v.organization_id AND e.voucher_id=v.id
      AND (e.booking_id IS NOT NULL${includeHolds ? ` OR (e.payment_id IS NOT ${excludedPayment} AND EXISTS (
        SELECT 1 FROM payment_checkout_holds h WHERE h.organization_id=e.organization_id AND h.payment_id=e.payment_id
          AND h.status='active' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))` : ''})
  ), 0)`
}

function balanceSql(includeHolds: boolean, excludedPayment = 'NULL') {
  return `CASE WHEN p.refunded_amount >= p.captured_amount THEN 0 ELSE v.amount + ${voucherChangesSql(includeHolds, excludedPayment)} END`
}

const source = `FROM gift_voucher_entries v
  JOIN order_lines l ON l.id=v.order_line_id AND l.organization_id=v.organization_id
  JOIN orders o ON o.id=l.order_id AND o.organization_id=v.organization_id
  JOIN payments p ON p.id=v.payment_id AND p.organization_id=v.organization_id AND p.subject_type='order' AND p.subject_id=o.id`

export function giftVouchersQuery(organization: string | BatchQuery, filter?: { id: string } | { code_hash: string } | { order_id: string }): BatchQuery {
  const scope = bound(organization)
  const where = filter ? 'id' in filter ? 'AND v.id=?' : 'code_hash' in filter ? 'AND v.code_hash=?' : 'AND o.id=?' : ''
  return {
    query: `SELECT v.id, o.id AS order_id, o.number AS order_number, l.title, o.location_id, place.title AS location_title, place.slug AS location_slug,
      v.eligible_product_id, target.slug AS eligible_product_slug, target.kind AS eligible_product_kind, target.name AS eligible_product_title,
      v.currency, v.amount, ${balanceSql(Boolean(filter && 'code_hash' in filter))} AS balance,
      -${voucherChangesSql(false)} AS redeemed, (p.refunded_amount>=p.captured_amount) AS refunded, v.created_at
      ${source}
      JOIN business_locations place ON place.organization_id=o.organization_id AND place.id=o.location_id
      LEFT JOIN products target ON target.organization_id=v.organization_id AND target.id=v.eligible_product_id
      WHERE v.organization_id=${scope.query} AND v.kind='issued' ${where}
      ORDER BY v.created_at DESC, v.id`,
    params: [...scope.params, ...Object.values(filter ?? {})],
  }
}

export async function listGiftVouchers(db: DbClient, organizationId: string, id?: string) {
  const read = giftVouchersQuery(organizationId, id === undefined ? undefined : { id })
  return queryAll<GiftVoucher>(db, read.query, read.params)
}

export async function readGiftVoucher(db: DbClient, organizationId: string, hash: string) {
  const read = giftVouchersQuery(organizationId, { code_hash: hash })
  const voucher = await queryFirst<GiftVoucher>(db, read.query, read.params)
  if (!voucher) voucherUnavailable()
  return voucher
}

export async function quoteVoucherSpend(db: DbClient, input: {
  organization_id: string; code_hash: string; product_id: string; location_id: string | null
  currency: string; due_now: number; amount_per_unit: number
}): Promise<VoucherSpend> {
  const voucher = await readGiftVoucher(db, input.organization_id, input.code_hash)
  if (voucher.balance <= 0 || voucher.currency !== input.currency || voucher.location_id !== input.location_id || input.due_now <= 0) voucherUnavailable()
  const fixed = voucher.eligible_product_id !== null
  if (fixed && voucher.eligible_product_id !== input.product_id) voucherUnavailable()
  const covered_amount = fixed ? input.amount_per_unit : Math.min(input.due_now, voucher.balance)
  // A voucher can only pay money that is collected by this checkout. A fixed
  // entitlement covers the price of one eligible booking unit, including any
  // increase since it was bought.
  return { voucher_id: voucher.id, amount: fixed ? voucher.amount : covered_amount, covered_amount, fixed }
}

export function redeemVoucherQueries(organizationId: string, spend: VoucherSpend, currency: string, now: string, reference: { booking_id: string } | { payment_id: string }): BatchQuery[] {
  const bookingId = 'booking_id' in reference ? reference.booking_id : null
  const paymentId = 'payment_id' in reference ? reference.payment_id : null
  return [
    {
      query: `INSERT INTO gift_voucher_entries (id,organization_id,voucher_id,kind,currency,amount,covered_amount,payment_id,booking_id,created_at)
        SELECT ?,v.organization_id,v.id,'redeemed',v.currency,-?,?,?, ?,?
        ${source} WHERE v.organization_id=? AND v.id=? AND v.kind='issued' AND v.currency=? AND (${balanceSql(true)})>=?`,
      params: [crypto.randomUUID(), spend.amount, spend.covered_amount, paymentId, bookingId, now, organizationId, spend.voucher_id, currency, spend.amount],
    },
    { query: "SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('{}','GIFT_VOUCHER_WRITE_REFUSED') END" },
  ]
}

/** A delayed Stripe confirmation must still win the same balance comparison when the booking is written. */
export function settleVoucherQueries(payment: Pick<Payment, 'organization_id' | 'id'>, bookingId: string, spend: VoucherSpend): BatchQuery[] {
  return [
    assertBookingBatchWrite({ query: `EXISTS (
      SELECT 1 FROM gift_voucher_entries d JOIN gift_voucher_entries v ON v.id=d.voucher_id
      JOIN order_lines l ON l.id=v.order_line_id JOIN orders o ON o.id=l.order_id
      JOIN payments p ON p.id=v.payment_id
      WHERE d.organization_id=? AND d.payment_id=? AND d.kind='redeemed'
        AND d.booking_id IS NULL AND d.voucher_id=? AND d.amount=-? AND d.covered_amount=?
        AND (${balanceSql(true, 'd.payment_id')}) >= -d.amount)`,
      params: [payment.organization_id, payment.id, spend.voucher_id, spend.amount, spend.covered_amount] }),
    { query: `UPDATE gift_voucher_entries SET booking_id=? WHERE organization_id=? AND payment_id=? AND kind='redeemed' AND booking_id IS NULL`,
      params: [bookingId, payment.organization_id, payment.id] },
    assertBookingBatchWrite({ query: 'changes()=1', params: [] }),
  ]
}

export function voucherBookingMoneySql(organization: string, booking: string) {
  return `(SELECT json_object('paid', COALESCE(SUM(covered_amount) FILTER (WHERE kind='redeemed'),0),
    'refunded', COALESCE(SUM(covered_amount) FILTER (WHERE kind='returned'),0), 'currency', MAX(currency))
    FROM gift_voucher_entries WHERE organization_id=${organization} AND booking_id=${booking})`
}
export type VoucherBookingMoney = { paid: number; refunded: number; currency: string | null }

export function returnVoucherQuery(organizationId: string, bookingId: string, now: string, when: BatchQuery, coveredAmount: number | null = null): BatchQuery {
  return {
    query: `INSERT INTO gift_voucher_entries (id,organization_id,voucher_id,kind,currency,amount,covered_amount,booking_id,created_at)
      SELECT ?,d.organization_id,d.voucher_id,'returned',d.currency,
        CASE WHEN ? IS NULL THEN -d.amount ELSE MIN(?, d.covered_amount) END, MIN(COALESCE(?,d.covered_amount),d.covered_amount),d.booking_id,?
      FROM gift_voucher_entries d WHERE d.organization_id=? AND d.booking_id=? AND d.kind='redeemed'
        AND (${when.query}) AND COALESCE(?,d.covered_amount)>0
      ON CONFLICT(booking_id,kind) DO NOTHING`,
    params: [crypto.randomUUID(), coveredAmount, coveredAmount, coveredAmount, now, organizationId, bookingId, ...when.params ?? [], coveredAmount],
  }
}

export async function issueGiftVouchers(env: CloudflareEnv, payment: Payment, order: OrderSnapshot, now: string): Promise<BatchQuery> {
  const selection = order.lines[0]
  if (order.lines.length !== 1 || !selection || !order.voucher_recipient) throw new Error('Gift voucher order has no frozen purchase terms')
  const units = await Promise.all(Array.from({ length: selection.quantity }, async (_, index) => {
    const id = crypto.randomUUID()
    return { id, unit: index + 1, code_hash: await tokenHash(await giftVoucherCode(env, id)) }
  }))
  return {
    query: `INSERT INTO gift_voucher_entries (id,organization_id,kind,currency,amount,order_line_id,unit,code_hash,eligible_product_id,payment_id,created_at)
      SELECT json_extract(u.value,'$.id'), o.organization_id,'issued',o.currency,l.unit_amount,l.id,
        json_extract(u.value,'$.unit'),json_extract(u.value,'$.code_hash'),?,p.id,?
      FROM orders o JOIN order_lines l ON l.organization_id=o.organization_id AND l.order_id=o.id
      JOIN payments p ON p.organization_id=o.organization_id AND p.subject_type='order' AND p.subject_id=o.id
      CROSS JOIN json_each(?) u
      WHERE o.organization_id=? AND o.id=? AND o.status='paid' AND o.delivery_method='email' AND p.id=?
        AND p.captured_amount>p.refunded_amount
      ON CONFLICT(order_line_id,unit) DO NOTHING`,
    params: [order.voucher_recipient.eligible_product_id, now, JSON.stringify(units), payment.organization_id, order.id, payment.id],
  }
}
