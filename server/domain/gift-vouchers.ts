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
  /** How much of its value a refund of the sale took back. */
  refunded: number
  /** 1 while the buyer's dispute of the sale is open: nothing can be spent until it closes. */
  disputed: number
  created_at: string
}

export interface VoucherSpend {
  voucher_id: string
  amount: number
  /** What it pays of the price. */
  covered_amount: number
  /** What it pays of the tax added to the price. */
  tax_amount: number
  /** What it could spend when it was quoted. */
  available: number
  fixed: boolean
}

/** Stripe Tax's calculation for a price a voucher covered whole: the tax added to it, and the tax inside it. */
export interface VoucherTax { stripe_account_id: string; livemode: boolean; calculation_id: string; tax: number; tax_included: number }

export const voucherSpendAmount = (spend: Pick<VoucherSpend, 'covered_amount' | 'tax_amount'>) => spend.covered_amount + spend.tax_amount

/** What a card pays of an amount due beside a voucher, before tax Stripe has still to calculate. */
export const voucherCardAmount = (due: number, voucher: VoucherSpend | null, tax: VoucherTax | null) =>
  due + (tax?.tax ?? 0) - (voucher ? voucherSpendAmount(voucher) : 0)

/** Leaves `short` more for the card, off the tax the voucher pays first. */
export function leaveForCard(spend: VoucherSpend, short: number): VoucherSpend {
  const tax = Math.min(spend.tax_amount, short)
  const left = { ...spend, tax_amount: spend.tax_amount - tax, covered_amount: spend.covered_amount - (short - tax) }
  return { ...left, amount: spend.fixed ? spend.amount : voucherSpendAmount(left) }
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

/** A voucher's face value less what bookings used and, with `includeHolds`, what open checkouts hold. */
function unspentSql(voucher: string, includeHolds: boolean, excludedPayment: string) {
  return `MAX(0, ${voucher}.amount + ${voucherChangesSql(voucher, includeHolds, excludedPayment)})`
}

function voucherChangesSql(voucher: string, includeHolds: boolean, excludedPayment = 'NULL') {
  return `COALESCE((
    SELECT SUM(e.amount) FROM gift_voucher_entries e
    WHERE e.organization_id=${voucher}.organization_id AND e.voucher_id=${voucher}.id
      AND (e.booking_id IS NOT NULL${includeHolds ? ` OR (e.payment_id IS NOT ${excludedPayment} AND EXISTS (
        SELECT 1 FROM payment_checkout_holds h WHERE h.organization_id=e.organization_id AND h.payment_id=e.payment_id
          AND h.status='active' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))` : ''})
  ), 0)`
}

/** Stripe's dispute states that no longer hold the sale's money. */
const OPEN_DISPUTE_SQL = "EXISTS (SELECT 1 FROM payment_disputes d WHERE d.payment_id=p.id AND d.status NOT IN ('won','lost','warning_closed','prevented'))"

/** The sale's money given back or being given back: every refund Stripe has not failed or canceled, and every dispute lost. */
const RETURNED_SALE_SQL = `(COALESCE((SELECT SUM(COALESCE(r.amount, p.captured_amount)) FROM payment_refunds r WHERE r.payment_id=p.id AND r.status NOT IN ('failed','canceled')), 0)
  + COALESCE((SELECT SUM(d.amount) FROM payment_disputes d WHERE d.payment_id=p.id AND d.status='lost'), 0))`

/**
 * What a refund of the sale took from voucher `v`. Money given back reduces the
 * order's unspent vouchers one for one, from its last voucher to its first, so
 * the order's vouchers can never spend more than the sale kept. Derived from
 * the stored refunds and disputes, so a refund that fails gives the value back.
 */
function refundedSql(includeHolds: boolean, excludedPayment: string) {
  return `MIN(${unspentSql('v', includeHolds, excludedPayment)}, MAX(0, ${RETURNED_SALE_SQL} - COALESCE((
    SELECT SUM(${unspentSql('later', includeHolds, excludedPayment)}) FROM gift_voucher_entries later
    WHERE later.kind='issued' AND later.order_line_id=v.order_line_id AND later.unit>v.unit), 0)))`
}

/** The same calculation checks a quote and the predicate in the spending batch. */
function balanceSql(includeHolds: boolean, excludedPayment = 'NULL') {
  return `CASE WHEN ${OPEN_DISPUTE_SQL} THEN 0 ELSE ${unspentSql('v', includeHolds, excludedPayment)} - ${refundedSql(includeHolds, excludedPayment)} END`
}

/** What refunding the query's payment `p` finds: what its vouchers can still spend, and what bookings already used. Null when it sold no voucher. */
export const voucherSaleSql =
  `(SELECT json_object('redeemed', SUM(-${voucherChangesSql('v', false)}), 'unspent', MAX(0, SUM(${unspentSql('v', false, 'NULL')}) - ${RETURNED_SALE_SQL})) FROM gift_voucher_entries v
    WHERE v.kind='issued' AND v.payment_id=p.id HAVING COUNT(*)>0)`

/** Stripe's tax code for a gift card: tax is due on what it pays for, never on its sale. */
export const GIFT_CARD_TAX_CODE = 'txcd_10502000'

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
      -${voucherChangesSql('v', false)} AS redeemed, ${refundedSql(false, 'NULL')} AS refunded, ${OPEN_DISPUTE_SQL} AS disputed, v.created_at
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

interface VoucherPurchase {
  organization_id: string; code_hash: string; product_id: string; location_id: string | null
  currency: string; due_now: number; amount_per_unit: number
}

/** What a voucher pays toward a booking, or null when it has nothing to spend on it. */
export async function voucherSpendFor(db: DbClient, input: VoucherPurchase): Promise<VoucherSpend | null> {
  const read = giftVouchersQuery(input.organization_id, { code_hash: input.code_hash })
  const voucher = await queryFirst<GiftVoucher>(db, read.query, read.params)
  if (!voucher || voucher.balance <= 0 || voucher.currency !== input.currency || voucher.location_id !== input.location_id || input.due_now <= 0) return null
  const fixed = voucher.eligible_product_id !== null
  if (fixed && voucher.eligible_product_id !== input.product_id) return null
  // A monetary voucher pays what is due now. A class voucher pays for one eligible unit, up to
  // the price paid for it, and is used up; a dearer option's difference is paid by card.
  const covered_amount = Math.min(fixed ? input.amount_per_unit : input.due_now, voucher.balance)
  return { voucher_id: voucher.id, amount: fixed ? voucher.balance : covered_amount, covered_amount, tax_amount: 0, available: voucher.balance, fixed }
}

export async function quoteVoucherSpend(db: DbClient, input: VoucherPurchase): Promise<VoucherSpend> {
  return await voucherSpendFor(db, input) ?? voucherUnavailable()
}

export function redeemVoucherQueries(organizationId: string, spend: VoucherSpend, currency: string, now: string, reference: { booking_id: string; tax?: VoucherTax | null } | { payment_id: string }): BatchQuery[] {
  const bookingId = 'booking_id' in reference ? reference.booking_id : null
  const paymentId = 'payment_id' in reference ? reference.payment_id : null
  // A card payment beside the voucher carries the purchase's calculation; without one this entry does.
  const calculation = 'booking_id' in reference ? reference.tax : null
  const tax = calculation ?? (spend.tax_amount ? { tax: spend.tax_amount, tax_included: 0 } : null)
  return [
    {
      query: `INSERT INTO gift_voucher_entries (id,organization_id,voucher_id,kind,currency,amount,covered_amount,payment_id,booking_id,tax_json,created_at)
        SELECT ?,v.organization_id,v.id,'redeemed',v.currency,-?,?,?, ?,?,?
        ${source} WHERE v.organization_id=? AND v.id=? AND v.kind='issued' AND v.currency=? AND (${balanceSql(true)})>=?`,
      params: [crypto.randomUUID(), spend.amount, spend.covered_amount, paymentId, bookingId, tax && JSON.stringify(tax), now, organizationId, spend.voucher_id, currency, spend.amount],
      ...(calculation && bookingId ? { event: { type: 'voucher.tax' as const, organization_id: organizationId, booking_id: bookingId } } : {}),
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
    'refunded', COALESCE(SUM(covered_amount) FILTER (WHERE kind='returned'),0), 'currency', MAX(currency),
    'tax', COALESCE(SUM(json_extract(tax_json,'$.tax')*CASE kind WHEN 'redeemed' THEN 1 ELSE -1 END),0),
    'tax_included', COALESCE(SUM(json_extract(tax_json,'$.tax_included')*CASE kind WHEN 'redeemed' THEN 1 ELSE -1 END),0))
    FROM gift_voucher_entries WHERE organization_id=${organization} AND booking_id=${booking})`
}
/** Whether a voucher still funds the booking: what it covered, less what cancelling returned. */
export function voucherFundedSql(organization: string, booking: string) {
  return `(SELECT COALESCE(SUM(CASE kind WHEN 'redeemed' THEN covered_amount ELSE -covered_amount END),0)>0
    FROM gift_voucher_entries WHERE organization_id=${organization} AND booking_id=${booking})`
}
/** `paid` and `refunded` are of the price; `tax` is what the voucher still pays on top of it and `tax_included` the tax inside it. */
export type VoucherBookingMoney = { paid: number; refunded: number; currency: string | null; tax: number; tax_included: number }

/** Gives back what a voucher paid of the price, all of it or `coveredAmount`, with the same share of the tax it paid. */
export function returnVoucherQuery(organizationId: string, bookingId: string, now: string, when: BatchQuery, coveredAmount: number | null = null): BatchQuery {
  const share = (part: string) => `CAST(ROUND(COALESCE(json_extract(d.tax_json,'$.${part}'),0)*1.0*d.returned/d.covered_amount) AS INTEGER)`
  return {
    query: `INSERT INTO gift_voucher_entries (id,organization_id,voucher_id,kind,currency,amount,covered_amount,booking_id,tax_json,created_at)
      SELECT ?,d.organization_id,d.voucher_id,'returned',d.currency,
        CASE WHEN d.returned=d.covered_amount THEN -d.amount ELSE MIN(d.returned+${share('tax')}, -d.amount) END, d.returned,d.booking_id,
        CASE WHEN d.tax_json IS NOT NULL THEN json_object('tax',${share('tax')},'tax_included',${share('tax_included')}) END,?
      FROM (SELECT e.*, MIN(COALESCE(?,e.covered_amount),e.covered_amount) AS returned FROM gift_voucher_entries e
        WHERE e.organization_id=? AND e.booking_id=? AND e.kind='redeemed') d
      WHERE d.returned>0 AND (${when.query})
      ON CONFLICT(booking_id,kind) DO NOTHING`,
    params: [crypto.randomUUID(), now, coveredAmount, organizationId, bookingId, ...when.params ?? []],
    event: { type: 'voucher.tax', organization_id: organizationId, booking_id: bookingId },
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
