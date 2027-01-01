import { HTTPError } from 'nitro'
import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { depositQuery, presentDeposit, type DepositTarget } from '~/server/domain/deposits'
import { depositRefundedSql, depositReturnSql, paidLinesSql } from '~/server/domain/payments/fee-treatment'
import { requestRefundAuthorization, type FinancialPrincipal } from '~/server/domain/payments'
import { rentBooking } from '~/server/domain/rent-settings'
import { sendScheduledGuestReply } from '~/server/domain/guest-threads/operations'
import { refundWindow, type BookingDeposit } from '~/shared/deposits'
import { stayPaymentMethodLabels } from '~/shared/bookings'
import { formatMinorAmount } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { formatCalendarDate } from '~/utils/timezone'
import type { CloudflareEnv } from '~/server/utils/auth'

/**
 * Giving a deposit back when the stay ends (#2839). Where the payment that
 * carried it can still be refunded, the refund returns it; where it cannot, the
 * business returns it itself and records that. Which one is decided from the
 * stored payment before the business confirms, so no refund is tried that
 * would be refused.
 */

/** Why what is held has to be returned outside Blawby. */
export type DepositReturnBarrier = 'recorded' | 'late' | 'method' | 'disputed'
export type DepositReturnPath = { refund: { payment_id: string; amount_minor: number; until: string | null }; barrier: null } | { refund: null; barrier: DepositReturnBarrier }

type PaidDeposit = { payment_id: string; method: string | null; created_at: string; unreturned_minor: number; disputed: number }

/** One statement: each payment that carried the booking's deposit, and how much of that no refund has taken or is taking. */
export function depositPaymentsQuery(target: DepositTarget): BatchQuery {
  return {
    query: `SELECT p.id AS payment_id, json_extract(p.price_snapshot_json, '$.payment_method_type') AS method, p.created_at,
        ${paidLinesSql('p', 'deposit')} - ${depositRefundedSql('p')}
          - (SELECT COALESCE(SUM(r.amount), 0) FROM payment_refunds r WHERE r.payment_id = p.id AND ${depositReturnSql('r')} AND r.status IN ('queued', 'creating', 'pending', 'requires_action')) AS unreturned_minor,
        EXISTS (SELECT 1 FROM payment_disputes d WHERE d.payment_id = p.id AND d.status NOT IN ('won', 'warning_closed')) AS disputed
      FROM payments p
     WHERE p.subject_type = 'booking' AND p.subject_id = ${target.booking.sql} AND p.organization_id = ${target.organization.sql}
       AND p.id IN (SELECT payment_id FROM offline_payments WHERE organization_id = p.organization_id AND booking_id = p.subject_id AND purpose = 'deposit')
     ORDER BY p.created_at, p.id`,
    params: [...target.booking.params, ...target.organization.params],
  }
}

/** How what is held goes back: by the refund of a payment that carried it, or outside Blawby and why. */
export function depositReturnPath(rows: unknown[], deposit: BookingDeposit, now = new Date()): DepositReturnPath {
  const held = deposit.held_minor - deposit.returning_minor
  const paid = (rows as PaidDeposit[]).filter(payment => payment.unreturned_minor > 0)
  for (const payment of paid) {
    const { open, until } = refundWindow(payment.method, payment.created_at, now)
    if (open && !payment.disputed) return { refund: { payment_id: payment.payment_id, amount_minor: Math.min(held, payment.unreturned_minor), until }, barrier: null }
  }
  const last = paid.at(-1)
  return { refund: null, barrier: !last ? 'recorded' : last.disputed ? 'disputed' : refundWindow(last.method, last.created_at, now).until ? 'late' : 'method' }
}

const refuse = (code: string, message: string): never => { throw new HTTPError({ statusCode: 409, message, data: { code, field: 'booking_id' } }) }

async function readDepositReturn(db: DbClient, organizationId: string, bookingId: string) {
  const target = { booking: { sql: '?', params: [bookingId] }, organization: { sql: '?', params: [organizationId] } }
  const [terms, payments] = await executeBatch(db, [depositQuery(target), depositPaymentsQuery(target)], { operation: 'Read a deposit to return' })
  const deposit = presentDeposit(terms!.results[0])
  if (!deposit) throw new HTTPError({ statusCode: 404, message: 'That booking is not in this organization', data: { code: 'BOOKING_NOT_FOUND', field: 'booking_id' } })
  return { deposit, path: depositReturnPath(payments!.results, deposit) }
}

/** Ask for the refund that returns everything still held, less what was kept. The business approves it in its browser or app, as it does every refund. */
export async function requestDepositReturn(db: DbClient, principal: FinancialPrincipal, bookingId: string, note: string | undefined, locale = 'en') {
  const { deposit, path } = await readDepositReturn(db, principal.organizationId, bookingId)
  if (deposit.returning_minor > 0) refuse('DEPOSIT_RETURNING', 'This deposit is already on its way back.')
  if (deposit.held_minor <= 0) refuse('DEPOSIT_NOT_HELD', 'Nothing is held of this deposit.')
  if (!path.refund) return refuse('DEPOSIT_NOT_REFUNDABLE', 'This deposit can no longer be refunded through Blawby. Return it yourself and record it.')
  return await requestRefundAuthorization(db, principal, path.refund.payment_id, path.refund.amount_minor, 'return_deposit', note, locale)
}

/** What became of the deposit, line by line, as its guest is told it. */
export function depositStatementLines(deposit: BookingDeposit): string[] {
  const { currency } = deposit
  if (!isCurrencyCode(currency)) throw new Error(`Unsupported deposit currency ${currency}`)
  const money = (minor: number) => formatMinorAmount(minor, currency, 'en')
  const methods = stayPaymentMethodLabels('en')
  const received = deposit.entries.filter(entry => entry.kind === 'received').reduce((sum, entry) => sum + entry.amount_minor, 0)
  return [`${deposit.label}: ${money(received)}`,
    ...(deposit.nonrefundable_minor ? [`Nonrefundable: ${money(deposit.nonrefundable_minor)}`] : []),
    ...deposit.entries.flatMap(entry => entry.kind === 'withheld' ? [`Kept: ${money(entry.amount_minor)}, ${entry.note}`]
      : entry.kind === 'returned' ? [`Returned: ${[money(entry.amount_minor), entry.method === 'blawby_payment' ? 'refunded to your payment method' : entry.method === 'other' ? null : methods[entry.method].toLowerCase(), formatCalendarDate(entry.paid_on, 'en'), entry.reference].filter(Boolean).join(', ')}`] : []),
    ...(deposit.returning_minor ? [`On its way back to your payment method: ${money(deposit.returning_minor)}`] : [])]
}

/** Send the guest the itemised statement in their conversation, once nothing is left to decide. The same state of the deposit is sent once. */
export async function sendDepositStatement(db: DbClient, env: CloudflareEnv, actor: { organizationId: string; actorId: string }, bookingId: string): Promise<{ statement_sent: true }> {
  const [{ deposit }, booking] = await Promise.all([readDepositReturn(db, actor.organizationId, bookingId), rentBooking(db, actor.organizationId, bookingId)])
  if (!booking) return refuse('BOOKING_NOT_A_STAY', 'A statement is sent for a stay you added yourself.')
  if (deposit.held_minor > deposit.returning_minor || !deposit.entries.some(entry => entry.kind !== 'received') && !deposit.returning_minor) refuse('DEPOSIT_STILL_HELD', 'Return the deposit or record what you kept first.')
  const state = `${deposit.returning_minor}:${deposit.entries.map(entry => entry.id).join(',')}`
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))), byte => byte.toString(16).padStart(2, '0')).join('')
  const { outcome } = await sendScheduledGuestReply(db, { env, organizationId: actor.organizationId, threadId: booking.conversation_id, actorUserId: actor.actorId,
    idempotencyKey: `deposit-statement:${bookingId}:${digest}`, body: [`Your deposit for ${booking.home_name}`, ...depositStatementLines(deposit)].join('\n') })
  if (!outcome.ok) throw new HTTPError({ statusCode: 502, message: 'The statement could not be sent to the guest.', data: outcome })
  return { statement_sent: true }
}
