import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { organizationEventQuery } from '~/server/utils/organization-events'
import { depositTaskQuery } from '~/server/domain/unpaid'
import { depositDisputedSql, depositHeldSql, depositQuery, depositReceivedSql, depositStatementLines, ENTRY_PURPOSES, nonrefundablePartQueries, presentDeposit, readBookingDeposit, returningSql, type DepositTarget } from '~/server/domain/deposits'
import { depositReturnableSql, depositReturnSql, disputeOpenSql, disputedSql } from '~/server/domain/payments/fee-treatment'
import { authorizedDepositReady, depositChanged, depositRequestsClosed, replaceDepositRequest, resendHostedDepositReceipt, settleDepositRequests } from '~/server/domain/payments/installments'
import { requestRefundAuthorization, type FinancialPrincipal } from '~/server/domain/payments'
import { rentBooking, rentSettings } from '~/server/domain/rent-settings'
import { findMessageByDedupeKey } from '~/server/domain/conversations'
import { operationDedupeKey, sendScheduledGuestReply } from '~/server/domain/guest-threads/operations'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import { BLAWBY_PAYMENT, DEPOSIT_ENTRY_KINDS, DEPOSIT_METHODS, refundWindow, type BookingDeposit, type DepositEntry, type DepositEntryKind, type DepositMethod } from '~/shared/deposits'
import type { CloudflareEnv } from '~/server/utils/auth'

/**
 * Every change a business makes to a deposit: its terms, what it records of it
 * by hand, and giving it back when the stay ends (#2839). Where the payment that
 * carried it can still be refunded, the refund returns it; where it cannot, the
 * business returns it itself and records that. Which one is decided from the
 * stored payment before the business confirms, so no refund is tried that
 * would be refused.
 */

function fail(statusCode: number, code: string, message: string, field: string): never {
  throw new HTTPError({ statusCode, message, data: { code, field } })
}

export interface DepositActor { organizationId: string; actorId: string }

/** The booking's own facts a deposit write checks: the business owns it, and it has a currency. */
async function depositBooking(db: DbClient, actor: DepositActor, bookingId: string) {
  const booking = await queryFirst<{ owner: 'app' | 'channel'; status: string; deposit_minor: number | null; deposit_nonrefundable_minor: number | null; currency: string | null; location_id: string | null; rent_settings_json: string | null; disputed: number }>(db,
    `SELECT b.owner, b.status, b.deposit_minor, b.deposit_nonrefundable_minor, COALESCE(b.currency, o.default_currency) AS currency, b.location_id, b.rent_settings_json,
      ${depositDisputedSql('b.organization_id', 'b.id')} AS disputed FROM bookings b JOIN organization o ON o.id = b.organization_id WHERE b.organization_id = ? AND b.id = ?`, [actor.organizationId, bookingId])
  if (!booking) fail(404, 'BOOKING_NOT_FOUND', 'That booking is not in this organization', 'booking_id')
  // A channel's guest pays its deposit through the channel, as they pay the stay.
  if (booking.owner === 'channel') fail(409, 'CHANNEL_OWNED', 'This booking’s deposit is handled by the channel it came from', 'booking_id')
  if (!booking.currency) fail(409, 'BOOKING_HAS_NO_CURRENCY', 'The business has no currency to hold a deposit in', 'booking_id')
  return booking
}

/** What stays held once `received` (SQL) was received under the nonrefundable terms `terms`: never less than was already returned and kept, or is on its way back. */
const nonrefundableReversedSql = (organization: string, booking: string) => `(SELECT COALESCE(-SUM(amount_minor),0) FROM offline_payments
  WHERE organization_id=${organization} AND booking_id=${booking} AND purpose='deposit_nonrefundable' AND amount_minor < 0)`
const coversWhatLeft = (received: string, terms: string) => `${received} - MAX(0, MIN(COALESCE(${terms}, 0), ${received}) - ${nonrefundableReversedSql('?', '?')}) >=
  (SELECT COALESCE(SUM(ABS(amount_minor)), 0) FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND
    (purpose = 'deposit_withheld' OR purpose = 'deposit' AND amount_minor < 0)) + ${returningSql('?', '?')}`

const depositStillCoversReturns = (organizationId: string, bookingId: string): BatchQuery => ({
  query: `SELECT CASE WHEN ${depositHeldSql('?', '?')} >= ${returningSql('?', '?')} THEN 1 ELSE json_extract('{}', 'DEPOSIT_IN_USE') END`,
  params: [organizationId, bookingId, organizationId, bookingId],
})

/** Set the deposit the business asks for and its nonrefundable part, or null for none. What was already recorded stays. */
export async function setBookingDeposit(db: DbClient, env: CloudflareEnv, actor: DepositActor, bookingId: string, input: { deposit_minor?: unknown; deposit_nonrefundable_minor?: unknown }): Promise<BookingDeposit | null> {
  const { deposit_minor: depositMinor } = input
  const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0
  if (depositMinor !== null && !whole(depositMinor)) fail(422, 'INVALID_AMOUNT', 'deposit_minor must be a positive whole amount in the smallest currency unit, or null', 'deposit_minor')
  const booking = await depositBooking(db, actor, bookingId)
  const before = await readBookingDeposit(db, actor.organizationId, bookingId)
  // A caller that names only the deposit leaves its nonrefundable part as it is.
  const nonrefundable = depositMinor === null ? null : input.deposit_nonrefundable_minor === undefined ? booking.deposit_nonrefundable_minor : input.deposit_nonrefundable_minor
  if (nonrefundable !== null && !whole(nonrefundable)) fail(422, 'INVALID_AMOUNT', 'deposit_nonrefundable_minor must be a positive whole amount in the smallest currency unit, or null', 'deposit_nonrefundable_minor')
  if (nonrefundable !== null && nonrefundable > (depositMinor as number)) fail(422, 'INVALID_AMOUNT', 'The nonrefundable part can be at most the deposit', 'deposit_nonrefundable_minor')
  if (depositMinor !== null && booking.status === 'cancelled') fail(409, 'BOOKING_CANCELLED', 'This booking is cancelled, so it asks for no deposit', 'booking_id')
  const now = new Date().toISOString()
  // An open request names the deposit and its nonrefundable part, so a change to either replaces it.
  const left = before ? before.returned_minor + before.withheld_minor + before.returning_minor : 0
  const received = before ? before.held_minor + before.nonrefundable_minor + before.returned_minor + before.withheld_minor : 0
  const reversed = before ? Math.min(before.deposit_nonrefundable_minor ?? 0, received) - before.nonrefundable_minor : 0
  if (received - Math.max(0, Math.min(nonrefundable ?? 0, received) - reversed) < left) fail(409, 'DEPOSIT_IN_USE', 'Part of this deposit was already returned or kept, so less of it can be nonrefundable.', 'deposit_nonrefundable_minor')
  const changes = booking.deposit_minor !== depositMinor || booking.deposit_nonrefundable_minor !== nonrefundable
  const enrollment = rentSettings(booking.rent_settings_json).autopay
  const authorizedDeposit = enrollment?.requested_covers?.find(line => line.kind === 'deposit')?.amount_minor
  if (authorizedDeposit && depositMinor !== null && depositMinor > (before?.required_minor ?? 0) && depositMinor - received > authorizedDeposit) {
    fail(409, 'DEPOSIT_REAUTHORIZATION_REQUIRED', 'Stop autopay on the payment page before raising this deposit. Then request the revised move-in costs so the tenant can approve the new amount.', 'deposit_minor')
  }
  const at = [actor.organizationId, bookingId]
  const queries: BatchQuery[] = [
    // The terms and rent settings all of this was worked out from are still the stored ones, or nothing is written.
    { query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND deposit_minor IS ? AND deposit_nonrefundable_minor IS ? AND rent_settings_json IS ?)
        THEN 1 ELSE json_extract('{}', 'DEPOSIT_TERMS_CHANGED') END`, params: [...at, booking.deposit_minor, booking.deposit_nonrefundable_minor, booking.rent_settings_json] },
    { query: `UPDATE bookings SET deposit_minor = ?, deposit_nonrefundable_minor = ?, version = version + 1, updated_at = ? WHERE organization_id = ? AND id = ?
        AND (deposit_minor IS NOT ? OR deposit_nonrefundable_minor IS NOT ?) AND (? IS NULL OR status <> 'cancelled') AND ${coversWhatLeft(depositReceivedSql('bookings.organization_id', 'bookings.id'), '?')}`,
    params: [depositMinor, nonrefundable, now, ...at, depositMinor, nonrefundable, depositMinor, nonrefundable, ...at, ...at, ...at] },
    organizationEventQuery({ organizationId: actor.organizationId, locationId: booking.location_id, actorId: actor.actorId, eventType: 'booking.deposit_set', entityType: 'booking', entityId: bookingId, metadata: { deposit_minor: depositMinor, deposit_nonrefundable_minor: nonrefundable }, onlyIfPreviousChangedOneRow: true }),
    ...nonrefundablePartQueries(actor.organizationId, bookingId),
    ...changes ? [depositStillCoversReturns(actor.organizationId, bookingId)] : [],
    depositTaskQuery(actor.organizationId, { sql: '?', params: [bookingId] }, now),
  ]
  if (changes) await authorizedDepositReady(db, env, actor.organizationId, bookingId, enrollment, 0)
  const replaced = changes && await replaceDepositRequest(db, env, { organizationId: actor.organizationId, bookingId, actorId: actor.actorId,
    receivedMinor: 0, receipt: queries, terms: { amount: depositMinor, nonrefundable } })
  if (!replaced) await executeBatch(db, [...queries, ...changes ? [depositRequestsClosed(actor.organizationId, bookingId)] : []], { operation: 'Set booking deposit' }).catch(depositChanged)
  const saved = await readBookingDeposit(db, actor.organizationId, bookingId)
  if ((saved?.required_minor ?? null) !== depositMinor || (saved?.deposit_nonrefundable_minor ?? null) !== nonrefundable) fail(409, 'DEPOSIT_CHANGED', 'The deposit changed before it could be read back. Reload the booking.', 'deposit_minor')
  // The same terms saved again finish a save Stripe could not follow.
  await settleDepositRequests(db, env, actor.organizationId, bookingId)
  // Open dashboards read again what the booking owes.
  await publishBusinessInvalidation(env, actor.organizationId)
  return saved
}

function text(value: unknown, field: string, max: number, required = false): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) fail(422, 'VALIDATION_ERROR', `${field} is required`, field)
    return null
  }
  if (typeof value !== 'string' || value.trim().length > max) fail(422, 'VALIDATION_ERROR', `${field} must be text of at most ${max} characters`, field)
  return value.trim() || (required ? fail(422, 'VALIDATION_ERROR', `${field} is required`, field) : null)
}

/**
 * Record money received, returned or kept against the deposit. Returned and
 * kept amounts can never exceed what is held: the insert checks that in the
 * same statement, so two at once cannot overdraw it.
 */
export async function recordDepositEntry(db: DbClient, env: CloudflareEnv, actor: DepositActor, bookingId: string, input: Record<string, unknown>): Promise<{ deposit: BookingDeposit; entry: DepositEntry }> {
  const kind = input.kind as DepositEntryKind
  if (!DEPOSIT_ENTRY_KINDS.includes(kind)) fail(422, 'VALIDATION_ERROR', `kind must be one of ${DEPOSIT_ENTRY_KINDS.join(', ')}`, 'kind')
  const amount = input.amount_minor
  if (!Number.isSafeInteger(amount) || (amount as number) <= 0) fail(422, 'INVALID_AMOUNT', 'amount_minor must be a positive whole amount in the smallest currency unit', 'amount_minor')
  // What was kept moved no money; it changes whose the held money is.
  const method = kind === 'withheld' ? 'other' : input.method as DepositMethod
  if (!DEPOSIT_METHODS.includes(method)) fail(422, 'VALIDATION_ERROR', `method must be one of ${DEPOSIT_METHODS.join(', ')}`, 'method')
  // A real calendar day: 2026-02-30 parses, but is not one.
  const paidOn = typeof input.paid_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.paid_on) && Number.isFinite(Date.parse(`${input.paid_on}T00:00:00Z`)) && new Date(`${input.paid_on}T00:00:00Z`).toISOString().slice(0, 10) === input.paid_on ? input.paid_on : fail(422, 'VALIDATION_ERROR', 'paid_on must be a YYYY-MM-DD date', 'paid_on')
  const reference = text(input.reference, 'reference', 200)
  // Keeping part of a deposit needs its reason, as a landlord's itemized statement does.
  const note = text(input.note, 'note', 1000, kind === 'withheld')
  const key = text(input.idempotency_key, 'idempotency_key', 200, true)!
  const booking = await depositBooking(db, actor, bookingId)
  const signed = kind === 'returned' ? -(amount as number) : amount as number
  const purpose = kind === 'withheld' ? 'deposit_withheld' : 'deposit'

  const replay = async () => {
    const existing = await queryFirst<{ id: string; booking_id: string; purpose: string; amount_minor: number; method: string; paid_on: string; reference: string | null; note: string | null }>(db,
      'SELECT id, booking_id, purpose, amount_minor, method, paid_on, reference, note FROM offline_payments WHERE organization_id = ? AND idempotency_key = ?', [actor.organizationId, key])
    if (!existing) return null
    if (existing.booking_id !== bookingId || existing.purpose !== purpose || existing.amount_minor !== signed || existing.method !== method || existing.paid_on !== paidOn || existing.reference !== reference || existing.note !== note) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency_key was already used for a different entry', 'idempotency_key')
    }
    const deposit = await readBookingDeposit(db, actor.organizationId, bookingId)
    const entry = deposit?.entries.find(candidate => candidate.id === existing.id)
    if (!deposit || !entry) fail(409, 'DEPOSIT_CHANGED', 'The entry was recorded but removed before it could be read back. Reload the booking.', 'entry_id')
    return { deposit, entry }
  }
  const earlier = await replay()
  if (earlier) {
    if (kind === 'received') {
      await resendHostedDepositReceipt(db, env, actor.organizationId, bookingId, key)
      await settleDepositRequests(db, env, actor.organizationId, bookingId)
    }
    return earlier
  }
  if (kind === 'returned' && booking.disputed) refuse('DEPOSIT_DISPUTED', 'Wait until the payment dispute is resolved before returning this deposit.')

  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const queries: BatchQuery[] = [
    {
      query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, reference, note, purpose, idempotency_key, created_at, created_by)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
               WHERE NOT EXISTS (SELECT 1 FROM offline_payments WHERE organization_id = ? AND idempotency_key = ?)
                 AND (? <> 'returned' OR NOT ${depositDisputedSql('?', '?')})
                 AND (? = 'received' OR ${depositHeldSql('?', '?')} - ${returningSql('?', '?')} >= ?)`,
      params: [id, actor.organizationId, bookingId, signed, booking.currency, method, paidOn, reference, note, purpose, key, now, actor.actorId,
        actor.organizationId, key, kind, actor.organizationId, bookingId, kind, actor.organizationId, bookingId, actor.organizationId, bookingId, amount],
    },
    organizationEventQuery({ organizationId: actor.organizationId, locationId: booking.location_id, actorId: actor.actorId, eventType: 'booking.deposit_recorded', entityType: 'booking', entityId: bookingId, metadata: { entry_id: id, kind, amount_minor: amount }, onlyIfPreviousChangedOneRow: true }),
    ...(kind === 'received' ? nonrefundablePartQueries(actor.organizationId, bookingId) : []),
    depositTaskQuery(actor.organizationId, { sql: '?', params: [bookingId] }, now),
  ]
  if (kind === 'received') await authorizedDepositReady(db, env, actor.organizationId, bookingId, rentSettings(booking.rent_settings_json).autopay, 0)
  const replaced = kind === 'received' && await replaceDepositRequest(db, env, {
    organizationId: actor.organizationId, bookingId, actorId: actor.actorId, receiptKey: key, receivedMinor: signed, receipt: queries,
  })
  if (!replaced) {
    const [inserted] = await executeBatch(db, [...queries, ...(kind === 'received' ? [depositRequestsClosed(actor.organizationId, bookingId)] : [])], { operation: 'Record deposit entry' }).catch(depositChanged)
    if ((inserted?.meta.changes ?? 0) === 0) {
      const concurrent = await replay()
      if (concurrent) return concurrent
      fail(409, 'DEPOSIT_INSUFFICIENT', `Only what is held can be ${kind === 'returned' ? 'returned' : 'kept'}`, 'amount_minor')
    }
  }
  if (kind === 'received') await settleDepositRequests(db, env, actor.organizationId, bookingId)
  const recorded = await replay()
  if (!recorded) fail(409, 'DEPOSIT_CHANGED', 'The entry was recorded but removed before it could be read back. Reload the booking.', 'entry_id')
  await publishBusinessInvalidation(env, actor.organizationId)
  return recorded
}

/** Remove an entry recorded by mistake. A receipt that is already returned or kept stays until those are removed, and what Stripe moved always stays. */
export async function deleteDepositEntry(db: DbClient, env: CloudflareEnv, actor: DepositActor, bookingId: string, entryId: string): Promise<BookingDeposit | null> {
  const booking = await depositBooking(db, actor, bookingId)
  const at = [actor.organizationId, bookingId]
  const receiptKey = entryId
  const eventKey = `booking.deposit_deleted:${actor.organizationId}:${entryId}`
  // What is still held must cover what was returned, kept or is on its way back without this entry.
  const removable = `method <> '${BLAWBY_PAYMENT}' AND (purpose <> 'deposit' OR amount_minor < 0 OR ${coversWhatLeft(`(${depositReceivedSql('?', '?')} - amount_minor)`, '(SELECT deposit_nonrefundable_minor FROM bookings WHERE organization_id = ? AND id = ?)')})`
  const covered = [...at, ...at, ...at, ...at, ...at, ...at]
  const receipt = await queryFirst<{ amount_minor: number }>(db, `SELECT amount_minor FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND id = ? AND purpose = 'deposit' AND amount_minor > 0 AND ${removable}`, [...at, entryId, ...covered])
  const queries: BatchQuery[] = [
    {
      query: `DELETE FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND id = ? AND purpose IN ${ENTRY_PURPOSES} AND ${removable}`,
      params: [...at, entryId, ...covered],
    },
    organizationEventQuery({ organizationId: actor.organizationId, locationId: booking.location_id, actorId: actor.actorId, eventType: 'booking.deposit_deleted', entityType: 'booking', entityId: bookingId,
      dedupeKey: eventKey, metadata: { entry_id: entryId }, onlyIfPreviousChangedOneRow: true }),
    ...nonrefundablePartQueries(actor.organizationId, bookingId),
    ...receipt ? [depositStillCoversReturns(actor.organizationId, bookingId)] : [],
    depositTaskQuery(actor.organizationId, { sql: '?', params: [bookingId] }, new Date().toISOString()),
  ]
  if (receipt) {
    const deposit = await readBookingDeposit(db, actor.organizationId, bookingId)
    const received = deposit!.entries.reduce((sum, entry) => sum + (entry.kind === 'received' ? entry.amount_minor : 0), 0)
    await authorizedDepositReady(db, env, actor.organizationId, bookingId, rentSettings(booking.rent_settings_json).autopay, (deposit!.required_minor ?? 0) - received + receipt.amount_minor)
  }
  const replaced = receipt && await replaceDepositRequest(db, env, {
    organizationId: actor.organizationId, bookingId, actorId: actor.actorId, receiptKey, receivedMinor: -receipt.amount_minor, receipt: queries,
  })
  const [deleted] = replaced ? [] : await executeBatch(db, [...queries, ...(receipt ? [depositRequestsClosed(actor.organizationId, bookingId)] : [])], { operation: 'Delete deposit entry' }).catch(depositChanged)
  const deposit = await readBookingDeposit(db, actor.organizationId, bookingId)
  if (!replaced && (deleted?.meta.changes ?? 0) === 0) {
    const kept = deposit?.entries.find(entry => entry.id === entryId)
    if (kept?.method === BLAWBY_PAYMENT) fail(409, 'DEPOSIT_PAID_ONLINE', 'This was paid through Blawby, so it stays on the record.', 'entry_id')
    if (kept) fail(409, 'DEPOSIT_IN_USE', 'Part of this receipt was already returned or kept. Remove those entries first.', 'entry_id')
    // An entry already removed may have left a charge Stripe could not follow.
    await settleDepositRequests(db, env, actor.organizationId, bookingId)
    fail(404, 'ENTRY_NOT_FOUND', 'That deposit entry is not on this booking', 'entry_id')
  }
  if (receipt) await settleDepositRequests(db, env, actor.organizationId, bookingId)
  await publishBusinessInvalidation(env, actor.organizationId)
  return deposit
}

/** Why what is held has to be returned outside Blawby. */
export type DepositReturnBarrier = 'recorded' | 'late' | 'method' | 'disputed'
export type DepositReturnPath = { refund: { payment_id: string; amount_minor: number; until: string | null }; barrier: null } | { refund: null; barrier: DepositReturnBarrier }

type PaidDeposit = { payment_id: string; method: string | null; created_at: string; unreturned_minor: number; disputed: number; dispute_open: number }

/** One statement: each payment that carried the booking's deposit, and how much of that no refund has taken or is taking. */
export function depositPaymentsQuery(target: DepositTarget): BatchQuery {
  return {
    query: `SELECT p.id AS payment_id, json_extract(p.price_snapshot_json, '$.payment_method_type') AS method, p.created_at,
        ${depositReturnableSql('p')}
          - (SELECT COALESCE(SUM(r.amount), 0) FROM payment_refunds r WHERE r.payment_id = p.id AND ${depositReturnSql('r')} AND r.status IN ('queued', 'creating', 'pending', 'requires_action')) AS unreturned_minor,
        ${disputedSql('p')} AS disputed,
        EXISTS (SELECT 1 FROM payment_disputes d WHERE d.payment_id = p.id AND ${disputeOpenSql('d.status')}) AS dispute_open
      FROM payments p
     WHERE p.subject_type = 'booking' AND p.subject_id = ${target.booking.sql} AND p.organization_id = ${target.organization.sql}
       AND p.id IN (SELECT payment_id FROM offline_payments WHERE organization_id = p.organization_id AND booking_id = p.subject_id AND purpose = 'deposit')
     ORDER BY p.created_at, p.id`,
    params: [...target.booking.params, ...target.organization.params],
  }
}

/** How what is held goes back: by the refund of a payment that carried it, or outside Blawby and why. */
export function depositReturnPath(rows: unknown[], deposit: BookingDeposit, now = new Date()): DepositReturnPath {
  if ((rows as PaidDeposit[]).some(payment => payment.dispute_open)) return { refund: null, barrier: 'disputed' }
  const held = deposit.held_minor - deposit.returning_minor
  const paid = (rows as PaidDeposit[]).filter(payment => payment.unreturned_minor > 0)
  for (const payment of paid) {
    const { open, until } = refundWindow(payment.method, payment.created_at, now)
    if (open && !payment.disputed) return { refund: { payment_id: payment.payment_id, amount_minor: Math.min(held, payment.unreturned_minor), until }, barrier: null }
  }
  const last = paid.at(-1)
  return { refund: null, barrier: !last ? 'recorded' : last.disputed ? 'method' : refundWindow(last.method, last.created_at, now).until ? 'late' : 'method' }
}

const refuse = (code: string, message: string) => fail(409, code, message, 'booking_id')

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
  if (path.barrier === 'disputed') refuse('DEPOSIT_DISPUTED', 'Wait until the payment dispute is resolved before returning this deposit.')
  if (!path.refund) return refuse('DEPOSIT_NOT_REFUNDABLE', 'This deposit can no longer be refunded through Blawby. Return it yourself and record it.')
  return await requestRefundAuthorization(db, principal, path.refund.payment_id, path.refund.amount_minor, 'return_deposit', note, locale)
}

/** Send the guest the itemised statement in their conversation, once nothing is left to decide. The same state of the deposit is sent once. */
export async function sendDepositStatement(db: DbClient, env: CloudflareEnv, actor: DepositActor, bookingId: string): Promise<{ statement_sent: true }> {
  const [{ deposit }, booking] = await Promise.all([readDepositReturn(db, actor.organizationId, bookingId), rentBooking(db, actor.organizationId, bookingId)])
  if (!booking) return refuse('BOOKING_NOT_A_STAY', 'A statement is sent for a stay you added yourself.')
  if (deposit.held_minor > deposit.returning_minor || !deposit.entries.some(entry => entry.kind !== 'received') && !deposit.returning_minor && !deposit.nonrefundable_minor) refuse('DEPOSIT_STILL_HELD', 'Return the deposit or record what you kept first.')
  const state = `${deposit.returning_minor}:${deposit.entries.map(entry => entry.id).join(',')}`
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))), byte => byte.toString(16).padStart(2, '0')).join('')
  const idempotencyKey = `deposit-statement:${bookingId}:${digest}`
  // Sent again by a colleague, it is the message already recorded, as it was written and from who wrote it.
  const recorded = await findMessageByDedupeKey(db, operationDedupeKey({ threadId: booking.conversation_id, idempotencyKey }))
  const { outcome } = await sendScheduledGuestReply(db, { env, organizationId: actor.organizationId, threadId: booking.conversation_id, actorUserId: recorded?.author_user_id ?? actor.actorId,
    idempotencyKey, body: recorded?.body ?? [`Your deposit for ${booking.home_name}`, ...depositStatementLines(deposit)].join('\n') })
  if (!outcome.ok) throw new HTTPError({ statusCode: 502, message: 'The statement could not be sent to the guest.', data: outcome })
  return { statement_sent: true }
}
