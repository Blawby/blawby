import { HTTPError } from 'nitro'
import { bound, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import type { OrderSnapshot } from '~/server/domain/goods'
import { tokenHash } from '~/server/domain/payments/buyer'
import type { Payment } from '~/server/domain/payments'
import type { CloudflareEnv } from '~/server/utils/auth'
import { assertBookingBatchWrite } from '~/server/utils/availability'
import { hmacHex } from '~/server/utils/reply-address'
import { isCurrencyCode, stripeMinimumCharge } from '~/shared/currencies'
import { platformText } from '~/shared/platform-locales'
import { formatMinorAmount } from '~/shared/prices'
import { formatTimestampWithZone } from '~/utils/timezone'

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
  /** When the first open payment holding some of its value lets it go; null when none does. Read by code only. */
  held_until?: string | null
  location_timezone: string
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

/** What a voucher pays once Stripe Tax has said what is added to the price: the price, then the tax with what it has left. */
export function spendOnTax(spend: VoucherSpend, tax: VoucherTax): VoucherSpend {
  const paid = { ...spend, tax_amount: Math.min(tax.tax, spend.available - spend.covered_amount) }
  return { ...paid, amount: spend.fixed ? spend.amount : voucherSpendAmount(paid) }
}

/** The booking or order an entry pays for. */
export type VoucherSubject = { booking_id: string } | { order_id: string }
const subjectColumn = (subject: VoucherSubject) => 'booking_id' in subject ? { column: 'booking_id', id: subject.booking_id } : { column: 'order_id', id: subject.order_id }

/** Whether a voucher paid the query's payment whole, leaving Stripe nothing to charge. */
export const voucherPaidSql = (payment: string) => `(${payment}.amount=0 AND EXISTS (SELECT 1 FROM gift_voucher_entries paid
  WHERE paid.organization_id=${payment}.organization_id AND paid.payment_id=${payment}.id AND paid.kind='redeemed' AND COALESCE(paid.booking_id,paid.order_id) IS NOT NULL))`

/** An order's `OrderVoucher`, or null when no voucher paid toward it. */
export const orderVoucherSql = (order: string) => `(SELECT json_object('paid', -SUM(e.amount) FILTER (WHERE e.kind = 'redeemed'), 'refunded', COALESCE(SUM(e.amount) FILTER (WHERE e.kind = 'returned'), 0),
    'tax', COALESCE(SUM(json_extract(e.tax_json, '$.tax')) FILTER (WHERE e.kind = 'redeemed'), 0))
  FROM gift_voucher_entries e WHERE e.organization_id = ${order}.organization_id AND e.order_id = ${order}.id HAVING COUNT(*) > 0)`

export function voucherUnavailable(): never {
  throw new HTTPError({ statusCode: 409, message: 'This gift voucher has no available value for this purchase.', data: { code: 'GIFT_VOUCHER_UNAVAILABLE', field: 'voucher_code' } })
}

/** Whether a voucher leaves a card less than Stripe charges in this currency. */
export function cardRemainderTooSmall(card: number, currency: string): boolean {
  if (!isCurrencyCode(currency)) throw new Error('Gift voucher has an unsupported currency')
  return card > 0 && card < stripeMinimumCharge(currency)
}

/** Refuses, before anything is written, a voucher that leaves a card less than Stripe charges. */
export function requireCardRemainder(card: number, currency: string): void {
  if (!cardRemainderTooSmall(card, currency)) return
  const money = (amount: number) => formatMinorAmount(amount, currency, 'en')
  throw new HTTPError({ statusCode: 409, message: platformText('en', 'gift_vouchers.card_minimum', { remaining: money(card), minimum: money(stripeMinimumCharge(currency as never)) }),
    data: { code: 'GIFT_VOUCHER_REMAINDER_TOO_SMALL', field: 'voucher_code' } })
}

/** A voucher an open payment holds all of says so, and when it can be used again. */
export function requireUnheldVoucher(voucher: Pick<GiftVoucher, 'balance' | 'held_until' | 'location_timezone'>): void {
  if (voucher.balance > 0 || !voucher.held_until) return
  const time = formatTimestampWithZone(voucher.held_until, 'en', voucher.location_timezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  throw new HTTPError({ statusCode: 409, message: platformText('en', 'gift_vouchers.held', { time }), data: { code: 'GIFT_VOUCHER_HELD', field: 'voucher_code' } })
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

/** A voucher's face value less what bookings and orders used and, with `includeHolds`, what open checkouts hold. */
function unspentSql(voucher: string, includeHolds: boolean, excludedPayment: string) {
  return `MAX(0, ${voucher}.amount + ${voucherChangesSql(voucher, includeHolds, excludedPayment)})`
}

function voucherChangesSql(voucher: string, includeHolds: boolean, excludedPayment = 'NULL') {
  return `COALESCE((
    SELECT SUM(e.amount) FROM gift_voucher_entries e
    WHERE e.organization_id=${voucher}.organization_id AND e.voucher_id=${voucher}.id
      AND (COALESCE(e.booking_id,e.order_id) IS NOT NULL${includeHolds ? ` OR (e.payment_id IS NOT ${excludedPayment} AND (EXISTS (
        SELECT 1 FROM payment_checkout_holds h WHERE h.organization_id=e.organization_id AND h.payment_id=e.payment_id
          AND h.status='active' AND h.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) OR EXISTS (
        SELECT 1 FROM payments held JOIN orders pending ON pending.organization_id=held.organization_id AND pending.id=held.subject_id
          WHERE held.organization_id=e.organization_id AND held.id=e.payment_id AND held.subject_type='order'
            AND pending.status='pending' AND held.checkout_expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))))` : ''})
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

/** What refunding the query's payment `p` finds: what its vouchers can still spend, and what was already used. Null when it sold no voucher. */
export const voucherSaleSql =
  `(SELECT json_object('redeemed', SUM(-${voucherChangesSql('v', false)}), 'unspent', MAX(0, SUM(${unspentSql('v', false, 'NULL')}) - ${RETURNED_SALE_SQL})) FROM gift_voucher_entries v
    WHERE v.kind='issued' AND v.payment_id=p.id HAVING COUNT(*)>0)`

/** Stripe's tax code for a gift card: tax is due on what it pays for, never on its sale. */
export const GIFT_CARD_TAX_CODE = 'txcd_10502000'

const source = `FROM gift_voucher_entries v
  JOIN order_lines l ON l.id=v.order_line_id AND l.organization_id=v.organization_id
  JOIN orders o ON o.id=l.order_id AND o.organization_id=v.organization_id
  JOIN payments p ON p.id=v.payment_id AND p.organization_id=v.organization_id AND p.subject_type='order' AND p.subject_id=o.id`

/** When the first open payment holding some of voucher `v` lets it go. */
const HELD_UNTIL_SQL = `(SELECT MIN(held_until) FROM (
  SELECT h.expires_at AS held_until FROM gift_voucher_entries e JOIN payment_checkout_holds h ON h.organization_id=e.organization_id AND h.payment_id=e.payment_id AND h.status='active'
    WHERE e.organization_id=v.organization_id AND e.voucher_id=v.id AND COALESCE(e.booking_id,e.order_id) IS NULL
  UNION ALL SELECT held.checkout_expires_at FROM gift_voucher_entries e JOIN payments held ON held.organization_id=e.organization_id AND held.id=e.payment_id AND held.subject_type='order'
    JOIN orders pending ON pending.organization_id=held.organization_id AND pending.id=held.subject_id AND pending.status='pending'
    WHERE e.organization_id=v.organization_id AND e.voucher_id=v.id AND COALESCE(e.booking_id,e.order_id) IS NULL
) WHERE held_until>strftime('%Y-%m-%dT%H:%M:%fZ','now'))`

export function giftVouchersQuery(organization: string | BatchQuery, filter?: { id: string } | { code_hash: string } | { order_id: string }): BatchQuery {
  const scope = bound(organization)
  const where = filter ? 'id' in filter ? 'AND v.id=?' : 'code_hash' in filter ? 'AND v.code_hash=?' : 'AND o.id=?' : ''
  return {
    query: `SELECT v.id, o.id AS order_id, o.number AS order_number, l.title, o.location_id, place.title AS location_title, place.slug AS location_slug, place.timezone AS location_timezone,
      v.eligible_product_id, target.slug AS eligible_product_slug, target.kind AS eligible_product_kind, target.name AS eligible_product_title,
      v.currency, v.amount, ${balanceSql(Boolean(filter && 'code_hash' in filter))} AS balance,
      -${voucherChangesSql('v', false)} AS redeemed, ${refundedSql(false, 'NULL')} AS refunded, ${OPEN_DISPUTE_SQL} AS disputed, v.created_at${filter && 'code_hash' in filter ? `, ${HELD_UNTIL_SQL} AS held_until` : ''}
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
  organization_id: string; code_hash: string
  /** The offering booked; null for an order of goods, which a class voucher does not pay for. */
  product_id: string | null
  location_id: string | null
  currency: string; due_now: number; amount_per_unit: number
}

function voucherForCode(db: DbClient, input: VoucherPurchase) {
  const read = giftVouchersQuery(input.organization_id, { code_hash: input.code_hash })
  return queryFirst<GiftVoucher>(db, read.query, read.params)
}

/** What a voucher pays toward a purchase, or null when it has nothing to spend on it. */
export async function voucherSpendFor(db: DbClient, input: VoucherPurchase): Promise<VoucherSpend | null> {
  return spendOf(await voucherForCode(db, input), input)
}

function spendOf(voucher: GiftVoucher | null | undefined, input: VoucherPurchase): VoucherSpend | null {
  if (!voucher || voucher.balance <= 0 || voucher.currency !== input.currency || voucher.location_id !== input.location_id || input.due_now <= 0) return null
  const fixed = voucher.eligible_product_id !== null
  if (fixed && voucher.eligible_product_id !== input.product_id) return null
  // A monetary voucher pays what is due now. A class voucher pays for one eligible unit, up to
  // the price paid for it, and is used up; a dearer option's difference is paid by card.
  const covered_amount = Math.min(fixed ? input.amount_per_unit : input.due_now, voucher.balance)
  return { voucher_id: voucher.id, amount: fixed ? voucher.balance : covered_amount, covered_amount, tax_amount: 0, available: voucher.balance, fixed }
}

export async function quoteVoucherSpend(db: DbClient, input: VoucherPurchase): Promise<VoucherSpend> {
  const voucher = await voucherForCode(db, input)
  const spend = spendOf(voucher, input)
  if (spend) return spend
  if (voucher) requireUnheldVoucher(voucher)
  return voucherUnavailable()
}

/** Spends a voucher on a saved booking, or holds it for an open checkout. */
export function redeemVoucherQueries(organizationId: string, spend: VoucherSpend, currency: string, now: string, reference: { booking_id: string } | { payment_id: string; tax: VoucherTax | null; card: number }): BatchQuery[] {
  const [bookingId, paymentId, tax] = 'booking_id' in reference ? [reference.booking_id, null, null] : [null, reference.payment_id, entryTax(spend, reference.tax, reference.card)]
  return [
    {
      query: `INSERT INTO gift_voucher_entries (id,organization_id,voucher_id,kind,currency,amount,covered_amount,payment_id,booking_id,tax_json,created_at)
        SELECT ?,v.organization_id,v.id,'redeemed',v.currency,-?,?,?, ?,?,?
        ${source} WHERE v.organization_id=? AND v.id=? AND v.kind='issued' AND v.currency=? AND (${balanceSql(true)})>=?`,
      params: [crypto.randomUUID(), spend.amount, spend.covered_amount, paymentId, bookingId, tax, now, organizationId, spend.voucher_id, currency, spend.amount],
    },
    { query: VOUCHER_WRITTEN_SQL },
  ]
}

const VOUCHER_WRITTEN_SQL = "SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('{}','GIFT_VOUCHER_WRITE_REFUSED') END"

/** The tax a voucher paid. A card payment beside it carries the purchase's calculation to Stripe Tax; with no card, this entry does. */
function entryTax(spend: VoucherSpend, tax: VoucherTax | null, card: number): string | null {
  if (!tax) return null
  return JSON.stringify(card === 0 ? tax : { tax: spend.tax_amount, tax_included: 0 })
}

/** What an open checkout holds of its voucher, once the buyer's address says what the tax is. */
export function reholdVoucherQueries(payment: Pick<Payment, 'organization_id' | 'id'>, spend: VoucherSpend, tax: VoucherTax, card: number): BatchQuery[] {
  return [
    { query: `UPDATE gift_voucher_entries SET amount=-?, tax_json=? WHERE organization_id=? AND payment_id=? AND kind='redeemed' AND COALESCE(booking_id,order_id) IS NULL
        AND (SELECT ${balanceSql(true, 'gift_voucher_entries.payment_id')} ${source} WHERE v.id=gift_voucher_entries.voucher_id)>=?`,
      params: [spend.amount, entryTax(spend, tax, card), payment.organization_id, payment.id, spend.amount] },
    { query: VOUCHER_WRITTEN_SQL },
  ]
}

/** A delayed Stripe confirmation must still win the same balance comparison when the booking or order is written. */
export function settleVoucherQueries(payment: Pick<Payment, 'organization_id' | 'id' | 'amount'>, subject: VoucherSubject, spend: VoucherSpend): BatchQuery[] {
  const { column, id } = subjectColumn(subject)
  return [
    assertBookingBatchWrite({ query: `EXISTS (
      SELECT 1 FROM gift_voucher_entries d JOIN gift_voucher_entries v ON v.id=d.voucher_id
      JOIN order_lines l ON l.id=v.order_line_id JOIN orders o ON o.id=l.order_id
      JOIN payments p ON p.id=v.payment_id
      WHERE d.organization_id=? AND d.payment_id=? AND d.kind='redeemed'
        AND COALESCE(d.booking_id,d.order_id) IS NULL AND d.voucher_id=? AND d.amount=-? AND d.covered_amount=?
        AND (${balanceSql(true, 'd.payment_id')}) >= -d.amount)`,
      params: [payment.organization_id, payment.id, spend.voucher_id, spend.amount, spend.covered_amount] }),
    { query: `UPDATE gift_voucher_entries SET ${column}=? WHERE organization_id=? AND payment_id=? AND kind='redeemed' AND COALESCE(booking_id,order_id) IS NULL`,
      params: [id, payment.organization_id, payment.id],
      // Stripe Tax records a card payment's calculation itself; with no card, this records it.
      ...(payment.amount === 0 ? { event: { type: 'voucher.tax' as const, organization_id: payment.organization_id, subject } } : {}) },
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
export function returnVoucherQuery(organizationId: string, subject: VoucherSubject, now: string, when: BatchQuery, coveredAmount: number | null = null): BatchQuery {
  const { column, id } = subjectColumn(subject)
  const share = (part: string) => `CAST(ROUND(COALESCE(json_extract(d.tax_json,'$.${part}'),0)*1.0*d.returned/d.covered_amount) AS INTEGER)`
  return {
    query: `INSERT INTO gift_voucher_entries (id,organization_id,voucher_id,kind,currency,amount,covered_amount,${column},tax_json,created_at)
      SELECT ?,d.organization_id,d.voucher_id,'returned',d.currency,
        CASE WHEN d.returned=d.covered_amount THEN -d.amount ELSE MIN(d.returned+${share('tax')}, -d.amount) END, d.returned,d.${column},
        CASE WHEN d.tax_json IS NOT NULL THEN json_object('tax',${share('tax')},'tax_included',${share('tax_included')}) END,?
      FROM (SELECT e.*, MIN(COALESCE(?,e.covered_amount),e.covered_amount) AS returned FROM gift_voucher_entries e
        WHERE e.organization_id=? AND e.${column}=? AND e.kind='redeemed') d
      WHERE d.returned>0 AND (${when.query})
      ON CONFLICT(${column},kind) DO NOTHING`,
    params: [crypto.randomUUID(), now, coveredAmount, organizationId, id, ...when.params ?? []],
    event: { type: 'voucher.tax', organization_id: organizationId, subject },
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
