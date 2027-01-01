import { platformText } from '~/shared/platform-locales'
import { STRIPE_METADATA_KEY, stripeMetadataId } from './stripe-metadata'
import type Stripe from 'stripe'
import { publishEvent } from '~/server/events'
import { cancelRefundedOrderQueries } from '~/server/domain/goods'
import { HTTPError } from 'nitro'
import { execute, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { assertRoleAllows } from '~/server/utils/member-access'
import type { CloudflareEnv } from '~/server/utils/auth'
import { publishPaymentNotification } from './notifications'
import { depositLostSql, depositPart, DEPOSIT_RETURN_KEY, depositRefundedSql, depositReturnSql, disputeLostSql, disputedSql, earnedRefundedSql, earnedSql, paidLinesSql, paymentApplicationFee, paymentFeeMode, refundableSql, refundsPaymentFee } from './fee-treatment'
import { depositHeldSql, depositReturnedQueries, returningSql } from '~/server/domain/deposits'
import { localDateAt } from '~/utils/timezone'
import { refundWindow } from '~/shared/deposits'
import { recordPaymentRefunded } from '~/server/domain/booking-analytics'
import { readStayMoney, receiptsAre, stayMoneyTaskQueries } from '~/server/domain/unpaid'
import { isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { isRecord } from '~/server/utils/type-guards'
import { paymentMoney, paymentDisplay, paymentRefundsDisplay } from '~/shared/payment-display'
import { creationRequestHash } from '~/server/utils/organization-events'

export interface ApprovedStayBooking {
  bookingId: string
  version: number
}

/** An approved stay keeps its original booking while the guest pays. */
export function approvedStayBooking(snapshot: Record<string, unknown>): ApprovedStayBooking | null {
  if (snapshot.approved_stay === undefined) return null
  const approval = snapshot.approved_stay
  if (!isRecord(approval) || typeof approval.bookingId !== 'string' || typeof approval.version !== 'number' || !Number.isSafeInteger(approval.version)) {
    throw new Error('Approved stay checkout has no valid booking and version')
  }
  return { bookingId: approval.bookingId, version: approval.version }
}

/** What a guest paid on the site for one booking, net of refunds; null when it was not paid online. */
export async function paidOnline(db: DbClient, organizationId: string, bookingId: string): Promise<PaidOnline | null> {
  const { query, params } = paidOnlineQuery({ query: '?', params: [organizationId] }, { query: '?', params: [bookingId] })
  return paidOnlineFromRows(await queryAll(db, query, params))
}

/** A booking's online money: what is still held (`amount`), what was captured and given back, and what Stripe has on its way back. */
export interface PaidOnline { amount: number; captured_amount: number; refunded_amount: number; refunding_amount: number; currency: CurrencyCode }

export function paidOnlineQuery(organization: BatchQuery, booking: BatchQuery): BatchQuery {
  return { query: `SELECT SUM(captured_amount - refunded_amount) AS amount, SUM(captured_amount) AS captured_amount, SUM(refunded_amount) AS refunded_amount,
    SUM((SELECT COALESCE(SUM(COALESCE(r.amount, payments.captured_amount - payments.refunded_amount)), 0) FROM payment_refunds r
      WHERE r.payment_id = payments.id AND r.status IN ('pending','requires_action'))) AS refunding_amount, currency FROM payments
    WHERE organization_id=${organization.query} AND subject_type='booking' AND subject_id=${booking.query} AND captured_amount>0 GROUP BY currency`,
    params: [...organization.params ?? [], ...booking.params ?? []] }
}

export function paidOnlineFromRows(rows: unknown[]): PaidOnline | null {
  if (rows.length > 1) throw new Error('Payments for one booking are in more than one currency')
  const row = rows[0] as (Omit<PaidOnline, 'currency'> & { currency: string }) | undefined
  if (!row) return null
  if (!isCurrencyCode(row.currency)) throw new Error('Paid payment has an unsupported currency')
  return { ...row, currency: row.currency }
}

export interface Payment {
  id: string
  organization_id: string
  buyer_user_id: string | null
  stripe_account_id: string
  livemode: number
  subject_type: 'booking' | 'order'
  subject_id: string | null
  location_id: string | null
  currency: string
  amount: number
  price_snapshot_json: string
  capture_balance_json: string | null
  fee_returns_json: string | null
  tax_amount: number
  captured_amount: number
  refunded_amount: number
  surcharge_amount: number
  stripe_payment_intent_id: string | null
  stripe_charge_id: string | null
  receipt_url: string | null
  idempotency_key: string | null
  checkout_expires_at: string | null
  review_json: string | null
  return_token: string | null
  return_token_hash: string | null
  return_expires_at: string | null
  claimed_at: string | null
  claimed_user_id: string | null
  created_at: string
  updated_at: string
}
/** The columns that authorize the pay page never leave the payment record. */
export type VisiblePayment = Omit<Payment, 'idempotency_key' | 'review_json' | 'return_token' | 'return_token_hash'>
function visiblePayment(payment: Payment): VisiblePayment {
  const visible: Partial<Payment> = { ...payment }
  const snapshot = JSON.parse(payment.price_snapshot_json) as Record<string, unknown>
  if ('checkout_origin' in snapshot) {
    delete snapshot.checkout_origin
    visible.price_snapshot_json = JSON.stringify(snapshot)
  }
  delete visible.idempotency_key
  delete visible.review_json
  delete visible.return_token
  delete visible.return_token_hash
  return visible as VisiblePayment
}
export type FinancialAction = 'read' | 'refund' | 'disputes' | 'payouts' | 'integration'
export interface FinancialPrincipal { organizationId: string; userId: string; role: string }
export async function authorizePayments(principal: FinancialPrincipal, action: FinancialAction): Promise<void> {
  await assertRoleAllows({ organizationId: principal.organizationId, role: principal.role, permissions: { payments: [action] } })
}
export function assertMinorAmount(amount: number, positive = true): void {
  if (!Number.isSafeInteger(amount) || amount < (positive ? 1 : 0)) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'Amount must be an integer in currency minor units' })
  }
}
export async function requirePayment(db: DbClient, organizationId: string, paymentId: string): Promise<Payment> {
  const payment = await queryFirst<Payment>(db, 'SELECT * FROM payments WHERE id = ? AND organization_id = ?', [paymentId, organizationId])
  if (!payment) throw new HTTPError({ statusCode: 404, statusMessage: 'Payment not found' })
  return payment
}
type RecordedRefund = { id: string; amount: number | null; status: string; note: string | null; created_at: string }

// The paying account when it has a name of its own: an anonymous checkout's account carries a placeholder, not a person.
const PAYER_ACCOUNT_SQL = (field: 'name' | 'email' | 'image') => `(SELECT pu.${field} FROM user pu WHERE pu.id = p.buyer_user_id AND COALESCE(pu."isAnonymous", 0) = 0 AND TRIM(COALESCE(pu.name, '')) <> '')`
// The guest the payment's reservation, order or membership carries, from the conversation its checkout or subject opened.
export const PAYMENT_GUEST_SQL = (field: 'name' | 'email') => `(SELECT json_extract(pc.payload_json, '$.guest.${field}') FROM conversations pc WHERE pc.organization_id = p.organization_id AND pc.id = COALESCE(
    (SELECT ph.conversation_id FROM payment_checkout_holds ph WHERE ph.payment_id = p.id AND ph.organization_id = p.organization_id),
    CASE p.subject_type
      WHEN 'booking' THEN (SELECT bc.id FROM conversations bc WHERE bc.organization_id = p.organization_id AND bc.booking_id = p.subject_id AND bc.kind = 'booking' ORDER BY bc.created_at, bc.id LIMIT 1)
      WHEN 'order' THEN (SELECT po.conversation_id FROM orders po WHERE po.id = p.subject_id AND po.organization_id = p.organization_id)
      WHEN 'membership' THEN (SELECT json_extract(pf.price_snapshot_json, '$.membership.conversation_id') FROM payments pf WHERE pf.organization_id = p.organization_id
        AND pf.subject_type = 'membership' AND pf.subject_id = p.subject_id AND json_type(pf.price_snapshot_json, '$.membership.conversation_id') = 'text' LIMIT 1) END))`

/** A lease whose rent has no last month, until its guest checks out: `b` is its booking. */
export const ONGOING_RENT_SQL = "(b.actual_check_out_date IS NULL AND json_type(b.rent_settings_json, '$.rent_schedule.last_due_on') IS 'null')"

/** The clock a single payment's own record is dated by: its booking's, else its place's, else its business's. Null when none of them is left. Money reports use the business's clock alone. */
export const paymentTimezoneSql = (payment: string) => `COALESCE(
  (SELECT paid.timezone FROM bookings paid WHERE ${payment}.subject_type = 'booking' AND paid.organization_id = ${payment}.organization_id AND paid.id = ${payment}.subject_id),
  (SELECT place.timezone FROM business_locations place WHERE place.organization_id = ${payment}.organization_id AND place.id = ${payment}.location_id),
  (SELECT business.timezone FROM organization business WHERE business.id = ${payment}.organization_id))`

/**
 * The person named on the payment `p`: the paying account when it has a name; otherwise the guest its reservation, order or membership carries.
 * PAYER_EMAIL_SQL and PAYER_IMAGE_SQL are always that same person's. Transactions, a payment's detail and receipts, the refund form and its approval, and the payment
 * tools all name the payer from these.
 */
export const PAYER_NAME_SQL = `COALESCE(${PAYER_ACCOUNT_SQL('name')}, ${PAYMENT_GUEST_SQL('name')}, json_extract(p.price_snapshot_json, '$.membership.member_name'))`
export const PAYER_IMAGE_SQL = PAYER_ACCOUNT_SQL('image')
export const PAYER_EMAIL_SQL = `CASE WHEN ${PAYER_ACCOUNT_SQL('name')} IS NOT NULL THEN ${PAYER_ACCOUNT_SQL('email')} ELSE ${PAYMENT_GUEST_SQL('email')} END`

/** The receipt fields shown for an authorized booking or standalone purchase, with who paid it. */
export function paymentReceiptsQuery(organizationId: string | { sql: string }, scope: { bookingId: string | { sql: string } } | { paymentId: string | { sql: string } }, buyerUserId?: string | BatchQuery) {
  const buyer = buyerUserId === undefined ? null : typeof buyerUserId === 'string' ? { query: '?', params: [buyerUserId] } : buyerUserId
  const booking = 'bookingId' in scope
  const id = booking ? scope.bookingId : scope.paymentId
  return { query: `
    SELECT p.id, p.currency, p.amount, p.captured_amount, p.refunded_amount, p.surcharge_amount, p.receipt_url, ${PAYER_NAME_SQL} AS payer_name,
           (SELECT json_group_array(json_object('id', f.id, 'amount', f.amount, 'status', f.status,
               'stripe_refund_id', f.stripe_refund_id, 'note', f.note, 'created_at', f.created_at))
            FROM (SELECT * FROM payment_refunds WHERE payment_id = p.id ORDER BY created_at, id) f) AS refunds_json
    FROM payments p WHERE p.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}
      AND ${booking ? "p.subject_type = 'booking' AND p.subject_id" : 'p.id'} = ${typeof id === 'string' ? '?' : id.sql}
      ${buyer ? `AND p.buyer_user_id = ${buyer.query}` : ''}
    ORDER BY p.created_at, p.id`, params: [
      ...(typeof organizationId === 'string' ? [organizationId] : []),
      ...(typeof id === 'string' ? [id] : []),
      ...buyer?.params ?? [],
    ] }
}

/** Stripe's refund and capture events keep these rows current (events.ts), so a receipt reads them as stored. */
export function paymentReceiptsFromRows(results: unknown[]) {
  return (results as { refunds_json: string; payer_name: string | null }[]).map(row => ({
    payment: paymentDisplay(row),
    refunds: paymentRefundsDisplay(JSON.parse(row.refunds_json) as RecordedRefund[]),
    payer_name: row.payer_name,
  }))
}

/** Full merchant detail; callers must authorize before reading or projecting it. */
export async function readPaymentDetails(db:DbClient,organizationId:string,paymentId:string){
 const scope=[organizationId,paymentId]
 const [recordedResult,refundResult,disputeResult,bookingResult]=await executeBatch(db,[
  {query:'SELECT * FROM payments WHERE organization_id=? AND id=?',params:scope},
  {query:'SELECT r.* FROM payments p JOIN payment_refunds r ON r.payment_id=p.id WHERE p.organization_id=? AND p.id=?',params:scope},
  {query:'SELECT d.* FROM payments p JOIN payment_disputes d ON d.payment_id=p.id WHERE p.organization_id=? AND p.id=?',params:scope},
  {query:`SELECT CASE p.subject_type WHEN 'order' THEN (SELECT o.conversation_id FROM orders o WHERE o.organization_id=p.organization_id AND o.id=p.subject_id)
      ELSE (SELECT c.id FROM conversations c WHERE c.booking_id=p.subject_id AND c.organization_id=p.organization_id AND c.kind='booking') END AS conversation_id
      FROM payments p WHERE p.organization_id=? AND p.id=? AND p.subject_id IS NOT NULL`,params:scope},
 ],{operation:'Read merchant payment detail'})
 const recorded=recordedResult!.results[0] as Payment|undefined
 if(!recorded)throw new HTTPError({statusCode:404,statusMessage:'Payment not found'})
 const refundRows=refundResult!.results as RecordedRefund[]
 const disputeRows=disputeResult!.results as Array<{id:string;stripe_dispute_id:string;amount:number;currency:string;reason:string;status:string;evidence_due_at:string|null;updated_at:string}>
 const booking=bookingResult!.results[0] as {conversation_id:string|null}|undefined
 return {payment:visiblePayment(recorded),refunds:refundRows,disputes:disputeRows,visit:booking?.conversation_id?{kind:recorded.subject_type,conversation_id:booking.conversation_id}:null}
}
export type PaymentsEarningsType = 'paid' | 'refunded'
export interface PaymentListInput { from: string; to: string; after?: string; limit?: number; /** Every payment of the period, as its CSV export reads them. */ all?: true; location_id?: string; earnings_type?: PaymentsEarningsType; newestFirst?: boolean }
export function preparePaymentList(organization: string | { sql: string }, input: PaymentListInput) {
  const from = new Date(input.from), to = new Date(input.to)
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from >= to) throw new HTTPError({ statusCode: 400, statusMessage: 'Valid UTC period is required', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'from' } })
  const limit = Math.min(input.limit ?? 50, 100)
  if (!Number.isInteger(limit) || limit < 1) throw new HTTPError({statusCode:400,statusMessage:'Page size must be a positive integer',data:{code:'INVALID_QUERY',field:'limit'}})
  if (input.earnings_type !== undefined && input.earnings_type !== 'paid' && input.earnings_type !== 'refunded') throw new HTTPError({ statusCode: 400, statusMessage: 'earnings_type must be paid or refunded', data: { code: 'INVALID_QUERY', field: 'earnings_type' } })
  const org = typeof organization === 'string' ? '?' : organization.sql
  const orgParams = typeof organization === 'string' ? [organization] : []
  const cursor = input.newestFirst
    ? { sql: `(? IS NULL OR (created_at,id) < (SELECT created_at,id FROM payments WHERE organization_id=${org} AND id=?))`, params: [input.after ?? null, ...orgParams, input.after ?? null] }
    : { sql: 'id > ?', params: [input.after ?? ''] }
  // One period's payments, as the list and its totals both read them: the totals cover the whole period, never only the page on screen.
  const period = { sql: `organization_id = ${org} AND created_at >= ? AND created_at < ? AND NOT (captured_amount = 0 AND (subject_type = 'order' OR subject_id IS NULL)) AND (? IS NULL OR location_id = ?) AND (? IS NULL OR (CASE WHEN ? = 'refunded' THEN refunded_amount > 0 ELSE refunded_amount < captured_amount END))`,
    params: [...orgParams, from.toISOString(), to.toISOString(), input.location_id ?? null, input.location_id ?? null, input.earnings_type ?? null, input.earnings_type ?? null] }
  const query: BatchQuery = { query: `SELECT * FROM payments WHERE ${period.sql} AND ${cursor.sql} ORDER BY ${input.newestFirst ? 'created_at DESC,id DESC' : 'id'}${input.all ? '' : ' LIMIT ?'}`,
    params: [...period.params, ...cursor.params, ...input.all ? [] : [limit + 1]] }

  return { query, read(result: D1Result, organizationId: string) {
    const rows = result.results as unknown as Payment[]
    const shown = input.all ? rows : rows.slice(0, limit)
    return { organization_id: organizationId, timezone: 'UTC', from: from.toISOString(), to: to.toISOString(), payments: shown.map(visiblePayment), next_cursor: !input.all && rows.length > limit ? rows[limit - 1]!.id : null }
  } }
}
export async function listPayments(db: DbClient, principal: FinancialPrincipal, input: PaymentListInput) {
  await authorizePayments(principal, 'read')
  const plan = preparePaymentList(principal.organizationId, input)
  const [rows] = await executeBatch(db, [plan.query])
  return plan.read(rows!, principal.organizationId)
}

export async function paymentSummary(db: DbClient, principal: FinancialPrincipal, from: string, to: string) {
  await authorizePayments(principal, 'read')
  if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) || Date.parse(from) >= Date.parse(to)) throw new HTTPError({ statusCode: 400, statusMessage: 'Valid UTC period is required' })
  from = new Date(from).toISOString(); to = new Date(to).toISOString()
  const amounts = await queryAll(db, `SELECT currency, SUM(${earnedSql('p')}) AS captured_amount, SUM(${earnedRefundedSql('p')}) AS refunded_amount,
    SUM(${paidLinesSql('p','deposit')}) AS deposit_amount, SUM(${depositRefundedSql('p')}) AS deposit_returned_amount,
    COALESCE((SELECT SUM(d.amount) FROM payment_disputes d JOIN payments p2 ON p2.id=d.payment_id WHERE p2.organization_id=p.organization_id AND d.currency=p.currency AND p2.created_at>=? AND p2.created_at<? AND d.status NOT IN ('won','warning_closed')),0) AS disputed_amount
    FROM payments p WHERE organization_id=? AND created_at>=? AND created_at<? GROUP BY currency`, [from,to,principal.organizationId,from,to])
  const usage = await queryAll(db, `SELECT unit AS currency, resource AS kind, SUM(quantity) AS amount FROM usage_events WHERE organization_id=? AND provider_occurred_at>=? AND provider_occurred_at<? GROUP BY unit,resource`, [principal.organizationId,from,to])
  return { organization_id: principal.organizationId, timezone: 'UTC', from, to, amounts, usage, usage_status: 'Stripe meters bill captured volume on the plan subscription; Stripe costs follow once Stripe itemizes them', source: 'Stripe authenticated projections', refreshed_at: new Date().toISOString() }
}

/** Only an explicit authenticated dashboard or native-app approval may approve this request. MCP receives a handoff. */
export type RefundAuthorizationAction = 'refund' | 'return_deposit' | 'reject_booking' | 'cancel_booking'
/** How long a business has to approve a refund it asked for. */
export const AUTHORIZATION_WINDOW_SECONDS = 600
export async function requestRefundAuthorization(db: DbClient, principal: FinancialPrincipal, paymentId: string, amount: number | null, action: RefundAuthorizationAction = 'refund', note?: string, locale = 'en') {
  await authorizePayments(principal, 'refund')
  if (amount !== null) assertMinorAmount(amount)
  const id = crypto.randomUUID()
  const paymentKey = [principal.organizationId, paymentId]
  // A refund and a deposit's return each take only their own part of a payment that carries both.
  const available = action === 'return_deposit' ? `(${paidLinesSql('payments', 'deposit')} - ${depositRefundedSql('payments')})` : refundableSql('payments')
  const eligible = "stripe_payment_intent_id IS NOT NULL AND stripe_payment_intent_id <> '' AND captured_amount <> 0"
  const [found] = await executeBatch(db, [
    { query: `SELECT currency, ${available} AS available, ${eligible} AS refundable FROM payments WHERE organization_id = ? AND id = ?`, params: paymentKey },
    { query: `INSERT INTO payment_authorizations (id, organization_id, user_id, payment_id, action, amount, note, expires_at)
      SELECT ?, organization_id, ?, id, ?, ?, ?, ? FROM payments WHERE organization_id = ? AND id = ? AND ${eligible} AND (? IS NULL OR ? <= ${available})`,
    params: [id, principal.userId, action, amount, note?.trim() || null, new Date(Date.now() + AUTHORIZATION_WINDOW_SECONDS * 1000).toISOString(), ...paymentKey, amount, amount] },
  ], { operation: 'Prepare a refund authorization' })
  const payment = found!.results[0] as { currency: string; available: number; refundable: number } | undefined
  if (!payment) throw new HTTPError({ statusCode: 404, statusMessage: 'Payment not found' })
  if (!payment.refundable) throw new HTTPError({ statusCode: 409, statusMessage: 'Payment has no captured provider object' })
  if (amount !== null && amount > payment.available) throw new HTTPError({ statusCode: 409, message: platformText(locale, 'cms.send_money_maximum', { amount: paymentMoney(payment.available, payment.currency, locale) }), data: { code: 'REFUND_AMOUNT_TOO_HIGH', field: 'amount' } })
  return { authorization_id: id, payment_id: paymentId, amount, currency: payment.currency, confirmation_required: true }
}
export async function approveRefundAuthorization(db: DbClient, principal: FinancialPrincipal, id: string) {
  await authorizePayments(principal, 'refund')
  const now = new Date().toISOString()
  const result = await execute(db, `UPDATE payment_authorizations SET approved_at=COALESCE(approved_at,?) WHERE id=? AND organization_id=? AND user_id=? AND action IN ('refund','return_deposit','reject_booking','cancel_booking') AND expires_at>? AND consumed_at IS NULL`, [now,id,principal.organizationId,principal.userId,now])
  if (result.meta.changes !== 1) {
    const replay=await queryFirst(db,`SELECT a.id FROM payment_authorizations a WHERE a.id=? AND a.organization_id=? AND a.user_id=? AND a.approved_at IS NOT NULL AND a.consumed_at IS NOT NULL AND EXISTS(SELECT 1 FROM payment_refunds r JOIN payments p ON p.id=r.payment_id WHERE r.payment_id=a.payment_id AND (r.idempotency_key IN ('approved:'||a.id,'${DEPOSIT_RETURN_KEY}'||a.id) OR (a.action='reject_booking' AND r.idempotency_key='rejected:'||p.subject_id) OR (a.action='cancel_booking' AND r.idempotency_key='cancelled:'||p.subject_id)))`,[id,principal.organizationId,principal.userId])
    if(!replay)throw new HTTPError({statusCode:409,statusMessage:'Financial authorization expired or unavailable'})
  }
}
/** A refund the business chose to give: Stripe gets no customer reason, and it is stored as the business's. */
export async function refundPayment(db: DbClient, stripe: Stripe, principal: FinancialPrincipal, authorizationId: string, env: CloudflareEnv) {
  await authorizePayments(principal, 'refund')
  // Expiry prevents a new financial instruction; an already-authorized durable intent still needs recovery.
  const authorization = await queryFirst<{action:RefundAuthorizationAction;payment_id:string;amount:number|null;note:string|null}>(db, `SELECT a.action,a.payment_id,a.amount,a.note FROM payment_authorizations a WHERE a.id=? AND a.organization_id=? AND a.user_id=? AND a.action IN ('refund','return_deposit') AND a.approved_at IS NOT NULL AND (a.expires_at>? OR a.consumed_at IS NOT NULL)`, [authorizationId, principal.organizationId, principal.userId, new Date().toISOString()])
  if (!authorization) throw new HTTPError({ statusCode: 403, statusMessage: 'Explicit browser financial approval is required' })
  return await executeRefund(db,stripe,await requirePayment(db,principal.organizationId,authorization.payment_id),authorization.amount,`${authorization.action==='return_deposit'?DEPOSIT_RETURN_KEY:'approved:'}${authorizationId}`,null,principal.userId,env,authorization.note)
}
/** Stripe keeps an idempotency key for at least this long; after it, a lost response can no longer be matched to its refund. */
const REFUND_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000
/**
 * The one financial boundary that moves money back: merchant approval, a
 * declined or cancelled paid visit, a guest's own cancellation and the recovery
 * of a capture nothing could be fulfilled for. `amount` null is Stripe's
 * full-remaining refund: no local balance decides what is left, Stripe does.
 * Every call is one native request under a stable idempotency key, so a lost
 * response is retried against Stripe's own record of the first attempt.
 */
export async function executeRefund(db: DbClient, stripe: Stripe, payment: Payment, amount: number | null, key: string, reason: Stripe.RefundCreateParams.Reason | null, actor: string | null, env: CloudflareEnv, note: string | null = null) {
  if (amount !== null) assertMinorAmount(amount)
  if (!payment.stripe_payment_intent_id) throw new HTTPError({ statusCode: 409, statusMessage: 'Payment has no captured provider object' })
  const existing = await queryFirst<{id:string;stripe_refund_id:string|null;amount:number|null;status:string;attempted_at:string|null;note:string|null}>(db,'SELECT id,stripe_refund_id,amount,status,attempted_at,note FROM payment_refunds WHERE payment_id=? AND idempotency_key=?',[payment.id,key])
  const snapshot = JSON.parse(payment.price_snapshot_json)
  const depositMinor = depositPart(snapshot)
  const settle = (made: string | Stripe.Refund) => reconcileRefundState(db,stripe,payment,made,env)
  if (existing?.stripe_refund_id) return await settle(existing.stripe_refund_id)
  if (existing && existing.amount !== amount) throw new HTTPError({statusCode:409,statusMessage:'Refund retry amount differs from durable intent'})
  if (existing?.attempted_at && Date.now() - Date.parse(existing.attempted_at) > REFUND_IDEMPOTENCY_WINDOW_MS) {
    throw new HTTPError({ statusCode: 409, statusMessage: 'An earlier refund request is unresolved. Check this payment in the Stripe Dashboard before sending money again.' })
  }
  const now = new Date().toISOString(), id = existing?.id ?? crypto.randomUUID()
  // Stripe refuses only what the whole charge no longer holds. What the deposit and the rest of a payment that carries both can still give is checked as the refund is written.
  const inFlight = (deposit: boolean) => `(SELECT COALESCE(SUM(f.amount),0) FROM payment_refunds f WHERE f.payment_id=payments.id AND ${deposit ? '' : 'NOT '}${depositReturnSql('f')} AND f.status IN ('queued','creating','pending','requires_action'))`
  const [organization, booking] = ['payments.organization_id', 'payments.subject_id'] as const
  const returnsDeposit = key.startsWith(DEPOSIT_RETURN_KEY)
  const left = !depositMinor ? null : returnsDeposit
    ? `MIN(${paidLinesSql('payments','deposit')} - ${depositRefundedSql('payments')} - ${inFlight(true)}, ${depositHeldSql(organization, booking)} - ${returningSql(organization, booking)})`
    : key.startsWith('approved:') ? `(${refundableSql('payments')} - ${inFlight(false)})` : null
  const holds = left ? `EXISTS (SELECT 1 FROM payments WHERE id=? AND ${left} >= ?${returnsDeposit ? ` AND NOT ${disputedSql('payments')}` : ''})` : '1'
  const held = left ? [payment.id, amount] : []
  const changed = () => new HTTPError({ statusCode: 409, message: 'What can be returned changed after this was prepared. Start the return again.', data: { code: 'REFUND_AMOUNT_TOO_HIGH', field: 'amount' } })
  // Approved in time, a return can still reach Stripe after the last day its payment can be refunded.
  if (!existing && returnsDeposit && !refundWindow(snapshot.payment_method_type ?? null, payment.created_at).open) throw changed()
  if (!existing && !(await execute(db, `INSERT INTO payment_refunds(id,payment_id,idempotency_key,amount,reason,note,status,created_by,created_at,updated_at) SELECT ?,?,?,?,?,?,'creating',?,?,? WHERE ${holds}`, [id,payment.id,key,amount,reason ?? 'business',note,actor,now,now,...held])).meta.changes) throw changed()
  if (!(await execute(db,`UPDATE payment_refunds SET status=CASE WHEN stripe_refund_id IS NULL THEN 'creating' ELSE status END,attempted_at=COALESCE(attempted_at,?),updated_at=? WHERE id=? AND (status<>'failed' OR ${holds})`,[now,now,id,...held])).meta.changes) throw changed()
  let refund:Stripe.Refund
  try {
    const message=existing?.note??note
    // Stripe's own return of the fee counts the whole charge, so a payment with a deposit in it has its share returned apart (docs.stripe.com/api/refunds/create, refund_application_fee).
    const refundApplicationFee = !depositMinor && returnsStandardFee(key, snapshot)
    const params: Stripe.RefundCreateParams = { payment_intent: payment.stripe_payment_intent_id, ...(amount === null ? {} : { amount }), ...(reason ? { reason } : {}), ...(refundApplicationFee ? { refund_application_fee: true } : {}) }
    const options = { stripeAccount: payment.stripe_account_id, idempotencyKey: `krabiclaw-refund:${payment.id}:${key}` }
    refund = await stripe.refunds.create({ ...params, metadata: { [STRIPE_METADATA_KEY.refund]: id, ...(message ? { note: message.slice(0, 500) } : {}) } }, options)
  }catch(error){
    // Stripe refused it, so no refund was made. An account refusal after an unanswered attempt says nothing of that attempt.
    const refused=error instanceof stripe.errors.StripeInvalidRequestError||((!existing?.attempted_at||existing.status==='failed')&&(error instanceof stripe.errors.StripeAuthenticationError||error instanceof stripe.errors.StripePermissionError))
    await execute(db,`UPDATE payment_refunds SET ${refused?"status='failed',":''}error=?,updated_at=? WHERE id=? AND stripe_refund_id IS NULL`,[error instanceof Error?error.message:String(error),new Date().toISOString(),id])
    throw error
  }
  if (refund.currency.toUpperCase() !== payment.currency || (amount !== null && refund.amount !== amount)) throw new Error('Stripe refund financial scope mismatch')
  return await settle(refund)
}

/** Whether a refund the business gave returns the Standard fee on it: the fee was on everything but the deposit, so a deposit goes back without any. */
const returnsStandardFee = (key: string, snapshot: Record<string, unknown>) => !key.startsWith('unfulfillable:') && !key.startsWith(DEPOSIT_RETURN_KEY) && refundsPaymentFee(snapshot) && paymentFeeMode(snapshot) === 'standard'

/**
 * The fee on what a refund took of a payment beside its deposit, by the same rounding it was charged with. Each refund counts those
 * Stripe made before it, so the shares add up however their events arrive, and is returned once, which its own record at Stripe names.
 */
async function returnFeeShare(db: DbClient, stripe: Stripe, payment: Payment, depositMinor: number, id: string, refundId: string) {
  const earned = payment.captured_amount - depositMinor
  const rest = (refund: string) => `(${refund}.amount + COALESCE((SELECT SUM(back.amount_minor) FROM offline_payments back WHERE back.organization_id=? AND back.booking_id=? AND back.refund_id=${refund}.id),0))`
  const at = [payment.organization_id, payment.subject_id]
  const { refunded, before } = (await queryFirst<{ refunded: number; before: number }>(db, `SELECT ${rest('r')} AS refunded,
    (SELECT COALESCE(SUM(${rest('o')}),0) FROM payment_refunds o WHERE o.payment_id=r.payment_id AND o.status='succeeded' AND (o.created_at<r.created_at OR o.created_at=r.created_at AND o.id<r.id)) AS before
    FROM payment_refunds r WHERE r.id=?`, [...at, ...at, id]))!
  const amount = paymentApplicationFee('standard', earned - before) - paymentApplicationFee('standard', earned - before - refunded)
  if (amount <= 0) return
  const fees = await stripe.applicationFees.list({ charge: payment.stripe_charge_id!, limit: 2 })
  const fee = fees.data[0]
  if (!fee || fees.data.length !== 1) throw new Error(`Payment ${payment.id} does not have one application fee to return`)
  if (fee.refunds.data.some(part => stripeMetadataId('refund', part.metadata ?? undefined) === refundId)) return
  await stripe.applicationFees.createRefund(fee.id, { amount, metadata: { [STRIPE_METADATA_KEY.refund]: refundId } }, { idempotencyKey: `deposit-payment-fee:${refundId}` })
}

/** Native refund state is independent of booking and fulfillment state. */
export async function reconcileRefundState(db:DbClient,stripe:Stripe,payment:Payment,source:string|Stripe.Refund,env:CloudflareEnv, requestedInStripe = false) {
 const refund=typeof source==='string'?await stripe.refunds.retrieve(source,{}, {stripeAccount:payment.stripe_account_id}):source
 const intentId=typeof refund.payment_intent==='string'?refund.payment_intent:refund.payment_intent?.id
 if((typeof source==='string'&&refund.id!==source)||refund.currency.toUpperCase()!==payment.currency||intentId!==payment.stripe_payment_intent_id)throw new Error('Native refund identity does not match payment')
 assertMinorAmount(refund.amount)
 const kind=refund.status==='pending'||refund.status==='requires_action'?'refund_pending':refund.status==='succeeded'?'refund_succeeded':refund.status==='failed'?'refund_failed':refund.status==='canceled'?'refund_canceled':null
 if(!kind)throw new Error('Native refund status is missing or unsupported')
 const matched=await queryFirst<{id:string;amount:number|null;idempotency_key:string;note:string|null;created_by:string|null}>(db,'SELECT id,amount,idempotency_key,note,created_by FROM payment_refunds WHERE payment_id=? AND (stripe_refund_id=? OR id=?)',[payment.id,refund.id,stripeMetadataId('refund', refund.metadata)??''])
 const applicationRequest = matched && !matched.idempotency_key.startsWith('provider:')
 const voluntary = refund.reason !== 'expired_uncaptured_charge' && (applicationRequest
   ? !matched.idempotency_key.startsWith('unfulfillable:')
   : requestedInStripe)
 const snapshot = JSON.parse(payment.price_snapshot_json)
 const eligible = voluntary && refundsPaymentFee(snapshot) && paymentFeeMode(snapshot) === 'separate'
 // A partial refund was approved at one amount; a full-remaining one takes whatever Stripe returned.
 if(matched&&matched.amount!==null&&matched.amount!==refund.amount)throw new Error('Native refund amount changed from authorized intent')
 const id=matched?.id??await creationRequestHash([payment.id,refund.id]),now=new Date().toISOString()
 // A refund is of the day Stripe made it, wherever it was asked for.
 const made=new Date(refund.created*1000).toISOString()
 // A stay's payment given back is owed again: its month, or the rest of the stay.
 // The deposit a payment carried goes back by its own refund; one made in Stripe takes it only after everything else the payment held.
 const depositMinor=depositPart(snapshot)
 const returnsDeposit=matched?.idempotency_key.startsWith(DEPOSIT_RETURN_KEY)??false
 // Worked out again from the committed refunds in the batch that writes it, so two refunds settling at once each count the other.
 const back="(SELECT COALESCE(-SUM(amount_minor),0) FROM offline_payments WHERE organization_id=? AND booking_id=? AND payment_id=? AND purpose='deposit' AND refund_id IS NOT NULL AND refund_id<>?)"
 const lost=depositLostSql('?')
 const backParams=[payment.organization_id,payment.subject_id,payment.id,id]
 const share:BatchQuery|null=!depositMinor||kind==='refund_pending'?null:refund.status!=='succeeded'?{query:'0',params:[]}:returnsDeposit?{query:`MAX(0,MIN(?,?-${back}-${lost}))`,params:[refund.amount,depositMinor,...backParams,payment.id]}
  :{query:`MAX(0,MIN(?,?-${back}-${lost},(SELECT COALESCE(SUM(amount),0) FROM payment_refunds WHERE payment_id=? AND id<>? AND status='succeeded')-${back}+?-?+${disputeLostSql('?')}-${lost}))`,
   params:[refund.amount,depositMinor,...backParams,payment.id,payment.id,id,...backParams,refund.amount,payment.captured_amount-depositMinor,payment.id,payment.id]}
 const deposits=share?await queryFirst<{earlier:number;share:number}>(db,`SELECT ${back} AS earlier,${share.query} AS share`,[...backParams,...share.params??[]]):null
 const stay=payment.subject_type==='booking'&&payment.subject_id?await readStayMoney(db,payment.organization_id,payment.subject_id):null
 const owedAgain=stay&&kind!=='refund_pending'?await (async()=>{
  const other=await queryFirst<{amount:number}>(db,"SELECT COALESCE(SUM(amount),0) AS amount FROM payment_refunds WHERE payment_id=? AND id<>? AND status='succeeded'",[payment.id,id])
  const refunded=(other?.amount??0)+(refund.status==='succeeded'?refund.amount:0)
  const online=(JSON.parse(stay.online_payments_json) as Array<{payment_id:string;refunded_minor:number}>).map(entry=>entry.payment_id===payment.id?{...entry,refunded_minor:refunded,deposit_refunded_minor:(deposits?.earlier??0)+(deposits?.share??0)}:entry)
  // Computed from the receipts read here; a receipt committed in between refuses the batch and Stripe's retry reads it.
  return [receiptsAre(payment.organization_id,stay.id,JSON.parse(stay.offline_payments_json)),...stayMoneyTaskQueries(payment.organization_id,{...stay,online_payments_json:JSON.stringify(online)},now)]
 })():[]
 const written=await executeBatch(db,[
  {query:`INSERT INTO payment_refunds(id,payment_id,idempotency_key,stripe_refund_id,amount,reason,status,voluntary_refund,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET stripe_refund_id=excluded.stripe_refund_id,amount=excluded.amount,status=excluded.status,voluntary_refund=MAX(payment_refunds.voluntary_refund,excluded.voluntary_refund),error=NULL,created_at=excluded.created_at,updated_at=excluded.updated_at
     WHERE excluded.status NOT IN ('pending','requires_action') OR payment_refunds.status NOT IN ('succeeded','failed','canceled')`,params:[id,payment.id,`provider:${payment.stripe_account_id}:${payment.livemode}:${refund.id}`,refund.id,refund.amount,refund.reason??'provider',refund.status,Number(eligible),made,now]},
  {query:"UPDATE payments SET refunded_amount=(SELECT COALESCE(SUM(amount),0) FROM payment_refunds WHERE payment_id=? AND status='succeeded'),updated_at=? WHERE id=?",params:[payment.id,now,payment.id]},
  // An order refunded in full is cancelled, as Shopify's is, and nothing is left to ship.
  // An order refunded in full before it ships is cancelled, as Shopify's is: its stock back, its task closed.
  ...(payment.subject_type==='order'?cancelRefundedOrderQueries(payment,now):[]),
  {query:`UPDATE payment_authorizations SET consumed_at=COALESCE(consumed_at,?) WHERE payment_id=? AND approved_at IS NOT NULL AND action IN ('refund','return_deposit') AND EXISTS(SELECT 1 FROM payment_refunds r WHERE r.id=? AND r.payment_id=payment_authorizations.payment_id AND r.idempotency_key=CASE payment_authorizations.action WHEN 'refund' THEN 'approved:' ELSE '${DEPOSIT_RETURN_KEY}' END||payment_authorizations.id AND (payment_authorizations.amount IS NULL OR r.amount=payment_authorizations.amount) AND r.created_by=payment_authorizations.user_id)`,params:[now,payment.id,id]},
  ...owedAgain,
  ...(share?depositReturnedQueries({organizationId:payment.organization_id,bookingId:payment.subject_id!,paymentId:payment.id,source:{refundId:id},share,currency:payment.currency,
    paidOn:localDateAt(new Date(refund.created*1000),stay!.timezone),actorId:matched?.created_by??'stripe',note:matched?.note??null}):[]),
 ])
 if(written[0]!.meta.changes===0){
  const recorded=await queryFirst<{status:string}>(db,'SELECT status FROM payment_refunds WHERE id=?',[id])
  return {id,stripe_refund_id:refund.id,status:recorded!.status}
 }
 await publishPaymentNotification(env,payment,{kind,nativeId:refund.id,status:refund.status!,amount:refund.amount})
 // The refund that cancelled an unshipped order also tells the buyer and the business the order is off.
 // Its notices are keyed by order and recipient, so publishing again on a retry sends nothing twice.
 if(payment.subject_type==='order'&&written[6]?.results.length)await publishEvent(env,{type:'order.cancelled',organization_id:payment.organization_id,order_id:payment.subject_id!})
 const depositReturned=share?(written.at(-1)!.results[0] as {returned:number}|undefined)?.returned??0:0
 if(refund.status==='succeeded'&&refund.amount>depositReturned){
  await recordPaymentRefunded(db,payment,{id:refund.id,amount:refund.amount-depositReturned},id)
  if(depositMinor&&applicationRequest&&returnsStandardFee(matched.idempotency_key,snapshot))await returnFeeShare(db,stripe,payment,depositMinor,id,refund.id)
 }
 return {id,stripe_refund_id:refund.id,status:refund.status}
}
