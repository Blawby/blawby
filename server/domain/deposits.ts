import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { organizationEventQuery } from '~/server/utils/organization-events'
import { BLAWBY_PAYMENT, DEPOSIT_ENTRY_KINDS, DEPOSIT_METHODS, depositLabel, type BookingDeposit, type DepositEntry, type DepositEntryKind, type DepositMethod } from '~/shared/deposits'
import type { ProductKind } from '~/shared/product-details'
import { depositTaskQuery } from '~/server/domain/unpaid'
import { depositReturnSql } from '~/server/domain/payments/fee-treatment'
import { closeDepositRequests, refreshRentAutopay } from '~/server/domain/payments/installments'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'

/**
 * A booking's refundable deposit (#1908): the amount the business asks for
 * (`bookings.deposit_minor`) and what it recorded receiving, returning and
 * keeping (`offline_payments` with purpose `deposit` / `deposit_withheld`),
 * whether Stripe moved the money (#2839) or the business recorded it. What is
 * held is a liability, so revenue reads the part the business kept and the
 * nonrefundable part, which is the business's from the day it is received.
 */

/** The booking a deposit read is for: its ID and organization as SQL values, as the agreement read takes them. */
export interface DepositTarget {
  booking: { sql: string; params: unknown[] }
  organization: { sql: string; params: unknown[] }
}

const ENTRY_PURPOSES = `('deposit', 'deposit_withheld')`
const LEDGER_PURPOSES = `('deposit', 'deposit_withheld', 'deposit_nonrefundable')`
/** What the business holds of a booking's deposit: received less its nonrefundable part, returned and kept. `organization` and `booking` are SQL terms. */
const depositHeldSql = (organization: string, booking: string) => `(SELECT COALESCE(SUM(CASE WHEN purpose = 'deposit' THEN amount_minor ELSE -amount_minor END), 0)
  FROM offline_payments WHERE organization_id = ${organization} AND booking_id = ${booking} AND purpose IN ${LEDGER_PURPOSES})`
const HELD_SQL = depositHeldSql('?', '?')
/** What refunds Stripe has not finished are returning of the deposit `booking` (SQL) paid. */
const returningSql = (organization: string, booking: string) => `(SELECT COALESCE(SUM(r.amount), 0) FROM payment_refunds r WHERE ${depositReturnSql('r')} AND r.status IN ('queued', 'creating', 'pending', 'requires_action')
  AND r.payment_id IN (SELECT payment_id FROM offline_payments WHERE organization_id = ${organization} AND booking_id = ${booking} AND purpose = 'deposit'))`
/** Everything received toward a booking's deposit, whatever was later returned or kept: what is compared with what was asked for. */
export const depositReceivedSql = (organization: string, booking: string) => `(SELECT COALESCE(SUM(amount_minor), 0)
  FROM offline_payments WHERE organization_id = ${organization} AND booking_id = ${booking} AND purpose = 'deposit' AND amount_minor > 0)`

/** One statement: the booking's deposit terms and every entry, for a booking read's own batch. */
export function depositQuery(target: DepositTarget): BatchQuery {
  return {
    query: `SELECT b.deposit_minor, b.deposit_nonrefundable_minor, b.status, COALESCE(b.currency, o.default_currency) AS currency, p.kind,
        (SELECT json_group_array(json_object('id', o.id, 'purpose', o.purpose, 'amount_minor', o.amount_minor, 'method', o.method,
          'paid_on', o.paid_on, 'reference', o.reference, 'note', o.note, 'payment_id', o.payment_id))
          FROM (SELECT * FROM offline_payments WHERE organization_id = b.organization_id AND booking_id = b.id AND purpose IN ${ENTRY_PURPOSES}
                ORDER BY paid_on, created_at) o) AS entries_json,
        (SELECT COALESCE(SUM(amount_minor), 0) FROM offline_payments WHERE organization_id = b.organization_id AND booking_id = b.id AND purpose = 'deposit_nonrefundable') AS nonrefundable_minor,
        ${returningSql('b.organization_id', 'b.id')} AS returning_minor
      FROM bookings b JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
      JOIN organization o ON o.id = b.organization_id
     WHERE b.id = ${target.booking.sql} AND b.organization_id = ${target.organization.sql}`,
    params: [...target.booking.params, ...target.organization.params],
  }
}

type DepositRow = { deposit_minor: number | null; deposit_nonrefundable_minor: number | null; nonrefundable_minor: number; returning_minor: number; status: string; currency: string | null; kind: ProductKind; entries_json: string }
type StoredEntry = Omit<DepositEntry, 'kind'> & { purpose: 'deposit' | 'deposit_withheld' }

/**
 * The deposit as every reader presents it, in the booking's currency or, for a
 * booking paid later with no total yet, the business's own. Null only when the
 * business has no currency at all; required_minor is null while it asks for none,
 * and once the booking is cancelled.
 */
export function presentDeposit(row: unknown, locale = 'en'): BookingDeposit | null {
  if (!row) return null
  const { deposit_minor: asked, deposit_nonrefundable_minor, nonrefundable_minor, returning_minor, status, currency, kind, entries_json: entriesJson } = row as DepositRow
  const cancelled = status === 'cancelled'
  const stored = JSON.parse(entriesJson) as StoredEntry[]
  if (!currency) {
    if (asked !== null || stored.length) throw new Error('A booking with a deposit has no currency')
    return null
  }
  const entries: DepositEntry[] = stored.map(({ purpose, amount_minor: amount, ...entry }) => ({
    ...entry, kind: purpose === 'deposit_withheld' ? 'withheld' : amount > 0 ? 'received' : 'returned', amount_minor: Math.abs(amount),
  }))
  const total = (which: DepositEntryKind) => entries.filter(entry => entry.kind === which).reduce((sum, entry) => sum + entry.amount_minor, 0)
  const returned = total('returned'), withheld = total('withheld')
  return { label: depositLabel(kind, locale), currency, required_minor: cancelled ? null : asked, deposit_nonrefundable_minor: cancelled ? null : deposit_nonrefundable_minor, cancelled,
    held_minor: total('received') - nonrefundable_minor - returned - withheld, nonrefundable_minor, returning_minor, returned_minor: returned, withheld_minor: withheld, entries }
}

export async function readBookingDeposit(db: DbClient, organizationId: string, bookingId: string): Promise<BookingDeposit | null> {
  const { query, params } = depositQuery({ booking: { sql: '?', params: [bookingId] }, organization: { sql: '?', params: [organizationId] } })
  return presentDeposit(await queryFirst(db, query, params))
}

function fail(statusCode: number, code: string, message: string, field: string): never {
  throw new HTTPError({ statusCode, message, data: { code, field } })
}

export interface DepositActor { organizationId: string; actorId: string }

/** The booking's own facts a deposit write checks: the business owns it, and it has a currency. */
async function depositBooking(db: DbClient, actor: DepositActor, bookingId: string) {
  const booking = await queryFirst<{ owner: 'app' | 'channel'; status: string; currency: string | null; location_id: string | null }>(db,
    'SELECT b.owner, b.status, COALESCE(b.currency, o.default_currency) AS currency, b.location_id FROM bookings b JOIN organization o ON o.id = b.organization_id WHERE b.organization_id = ? AND b.id = ?', [actor.organizationId, bookingId])
  if (!booking) fail(404, 'BOOKING_NOT_FOUND', 'That booking is not in this organization', 'booking_id')
  // A channel's guest pays its deposit through the channel, as they pay the stay.
  if (booking.owner === 'channel') fail(409, 'CHANNEL_OWNED', 'This booking’s deposit is handled by the channel it came from', 'booking_id')
  if (!booking.currency) fail(409, 'BOOKING_HAS_NO_CURRENCY', 'The business has no currency to hold a deposit in', 'booking_id')
  return booking
}

/**
 * The nonrefundable part of what was received, kept as one ledger row of the
 * booking: it is written again by every write that changes the terms or what
 * was received, so it is always the terms' part, up to what came in.
 */
export function nonrefundablePartQueries(organizationId: string, bookingId: string): BatchQuery[] {
  const id = `deposit-nonrefundable:${bookingId}`
  return [
    { query: 'DELETE FROM offline_payments WHERE organization_id = ? AND id = ?', params: [organizationId, id] },
    { query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, idempotency_key, created_at, created_by)
        SELECT ?, b.organization_id, b.id, MIN(b.deposit_nonrefundable_minor, SUM(r.amount_minor)), MIN(r.currency), 'other', MIN(r.paid_on), 'deposit_nonrefundable', ?, MIN(r.created_at), MIN(r.created_by)
          FROM bookings b JOIN offline_payments r ON r.organization_id = b.organization_id AND r.booking_id = b.id AND r.purpose = 'deposit' AND r.amount_minor > 0
         WHERE b.organization_id = ? AND b.id = ? AND b.deposit_nonrefundable_minor > 0 GROUP BY b.id`, params: [id, id, organizationId, bookingId] },
  ]
}

/** The deposit a payment carried, received in the batch that records the payment; `applied` finds a row only the first time. */
export function depositPaidQueries(input: { organizationId: string; bookingId: string; paymentId: string; amountMinor: number; currency: string; paidOn: string }, applied: BatchQuery): BatchQuery[] {
  return [
    { query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, payment_id, idempotency_key, created_by)
        SELECT ?, ?, ?, ?, ?, '${BLAWBY_PAYMENT}', ?, 'deposit', ?, ?, 'stripe' WHERE EXISTS (${applied.query})`,
    params: [crypto.randomUUID(), input.organizationId, input.bookingId, input.amountMinor, input.currency, input.paidOn, input.paymentId, `deposit-payment:${input.paymentId}`, ...applied.params ?? []] },
    ...nonrefundablePartQueries(input.organizationId, input.bookingId),
  ]
}

/** What a refund returned of the deposit its payment carried, as Stripe now states the refund: nothing until it succeeds, and again nothing if it then fails. */
export function depositReturnedQueries(input: { organizationId: string; bookingId: string; paymentId: string; refundId: string; amountMinor: number; currency: string; paidOn: string; actorId: string; note: string | null }): BatchQuery[] {
  const key = `deposit-returned:${input.refundId}`
  return [
    { query: 'DELETE FROM offline_payments WHERE organization_id = ? AND idempotency_key = ?', params: [input.organizationId, key] },
    ...(input.amountMinor ? [{ query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, note, purpose, payment_id, refund_id, idempotency_key, created_by)
        VALUES (?, ?, ?, ?, ?, '${BLAWBY_PAYMENT}', ?, ?, 'deposit', ?, ?, ?, ?)`,
    params: [`deposit-returned:${input.refundId}`, input.organizationId, input.bookingId, -input.amountMinor, input.currency, input.paidOn, input.note, input.paymentId, input.refundId, key, input.actorId] }] : []),
  ]
}

/** What stays held once `received` (SQL) was received under the nonrefundable terms `terms`: never less than was already returned and kept. */
const coversWhatLeft = (received: string, terms: string) => `${received} - MIN(COALESCE(${terms}, 0), ${received}) >= (SELECT COALESCE(SUM(ABS(amount_minor)), 0) FROM offline_payments
  WHERE organization_id = ? AND booking_id = ? AND (purpose = 'deposit_withheld' OR purpose = 'deposit' AND amount_minor < 0))`

/** Set the deposit the business asks for and its nonrefundable part, or null for none. What was already recorded stays. */
export async function setBookingDeposit(db: DbClient, env: CloudflareEnv, actor: DepositActor, bookingId: string, input: { deposit_minor?: unknown; deposit_nonrefundable_minor?: unknown }): Promise<BookingDeposit | null> {
  const { deposit_minor: depositMinor } = input
  const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0
  if (depositMinor !== null && !whole(depositMinor)) fail(422, 'INVALID_AMOUNT', 'deposit_minor must be a positive whole amount in the smallest currency unit, or null', 'deposit_minor')
  const before = await readBookingDeposit(db, actor.organizationId, bookingId)
  // A caller that names only the deposit leaves its nonrefundable part as it is.
  const nonrefundable = depositMinor === null ? null : input.deposit_nonrefundable_minor === undefined ? before?.deposit_nonrefundable_minor ?? null : input.deposit_nonrefundable_minor
  if (nonrefundable !== null && !whole(nonrefundable)) fail(422, 'INVALID_AMOUNT', 'deposit_nonrefundable_minor must be a positive whole amount in the smallest currency unit, or null', 'deposit_nonrefundable_minor')
  if (nonrefundable !== null && nonrefundable > (depositMinor as number)) fail(422, 'INVALID_AMOUNT', 'The nonrefundable part can be at most the deposit', 'deposit_nonrefundable_minor')
  const booking = await depositBooking(db, actor, bookingId)
  if (depositMinor !== null && booking.status === 'cancelled') fail(409, 'BOOKING_CANCELLED', 'This booking is cancelled, so it asks for no deposit', 'booking_id')
  const now = new Date().toISOString()
  const closed = before?.required_minor !== depositMinor && await closeDepositRequests(db, env, actor.organizationId, bookingId)
  await executeBatch(db, [
    { query: `UPDATE bookings SET deposit_minor = ?, deposit_nonrefundable_minor = ?, version = version + 1, updated_at = ? WHERE organization_id = ? AND id = ?
        AND (deposit_minor IS NOT ? OR deposit_nonrefundable_minor IS NOT ?) AND (? IS NULL OR status <> 'cancelled') AND ${coversWhatLeft(depositReceivedSql('bookings.organization_id', 'bookings.id'), '?')}`,
    params: [depositMinor, nonrefundable, now, actor.organizationId, bookingId, depositMinor, nonrefundable, depositMinor, nonrefundable, actor.organizationId, bookingId] },
    organizationEventQuery({ organizationId: actor.organizationId, locationId: booking.location_id, actorId: actor.actorId, eventType: 'booking.deposit_set', entityType: 'booking', entityId: bookingId, metadata: { deposit_minor: depositMinor, deposit_nonrefundable_minor: nonrefundable }, onlyIfPreviousChangedOneRow: true }),
    ...nonrefundablePartQueries(actor.organizationId, bookingId),
    depositTaskQuery(actor.organizationId, { sql: '?', params: [bookingId] }, now),
  ], { operation: 'Set booking deposit' })
  const saved = await readBookingDeposit(db, actor.organizationId, bookingId)
  if ((saved?.deposit_nonrefundable_minor ?? null) !== nonrefundable && saved?.required_minor === before?.required_minor) fail(409, 'DEPOSIT_IN_USE', 'Part of this deposit was already returned or kept, so less of it can be nonrefundable.', 'deposit_nonrefundable_minor')
  if ((saved?.required_minor ?? null) !== depositMinor) fail(409, 'DEPOSIT_CHANGED', 'The deposit changed before it could be read back. Reload the booking.', 'deposit_minor')
  if (closed) await refreshRentAutopay(db, env, actor.organizationId, bookingId, null)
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
    if (kind === 'received') await refreshRentAutopay(db, env, actor.organizationId, bookingId, null)
    return earlier
  }
  // What was received another way is not collected again.
  const closed = kind === 'received' && await closeDepositRequests(db, env, actor.organizationId, bookingId)

  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const [inserted] = await executeBatch(db, [
    {
      query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, reference, note, purpose, idempotency_key, created_at, created_by)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
               WHERE NOT EXISTS (SELECT 1 FROM offline_payments WHERE organization_id = ? AND idempotency_key = ?)
                 AND (? = 'received' OR ${HELD_SQL} - ${returningSql('?', '?')} >= ?)`,
      params: [id, actor.organizationId, bookingId, signed, booking.currency, method, paidOn, reference, note, purpose, key, now, actor.actorId,
        actor.organizationId, key, kind, actor.organizationId, bookingId, actor.organizationId, bookingId, amount],
    },
    organizationEventQuery({ organizationId: actor.organizationId, locationId: booking.location_id, actorId: actor.actorId, eventType: 'booking.deposit_recorded', entityType: 'booking', entityId: bookingId, metadata: { entry_id: id, kind, amount_minor: amount }, onlyIfPreviousChangedOneRow: true }),
    ...(kind === 'received' ? nonrefundablePartQueries(actor.organizationId, bookingId) : []),
    depositTaskQuery(actor.organizationId, { sql: '?', params: [bookingId] }, now),
  ], { operation: 'Record deposit entry' })
  if ((inserted?.meta.changes ?? 0) === 0) {
    const concurrent = await replay()
    if (concurrent) return concurrent
    fail(409, 'DEPOSIT_INSUFFICIENT', `Only what is held can be ${kind === 'returned' ? 'returned' : 'kept'}`, 'amount_minor')
  }
  const recorded = await replay()
  if (!recorded) fail(409, 'DEPOSIT_CHANGED', 'The entry was recorded but removed before it could be read back. Reload the booking.', 'entry_id')
  if (closed) await refreshRentAutopay(db, env, actor.organizationId, bookingId, null)
  await publishBusinessInvalidation(env, actor.organizationId)
  return recorded
}

/** Remove an entry recorded by mistake. A receipt that is already returned or kept stays until those are removed, and what Stripe moved always stays. */
export async function deleteDepositEntry(db: DbClient, env: CloudflareEnv, actor: DepositActor, bookingId: string, entryId: string): Promise<BookingDeposit | null> {
  const booking = await depositBooking(db, actor, bookingId)
  const at = [actor.organizationId, bookingId]
  const receipt = await queryFirst(db, "SELECT 1 FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND id = ? AND purpose = 'deposit' AND amount_minor > 0", [...at, entryId])
  const closed = receipt && await closeDepositRequests(db, env, actor.organizationId, bookingId)
  const [deleted] = await executeBatch(db, [
    {
      query: `DELETE FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND id = ? AND purpose IN ${ENTRY_PURPOSES} AND method <> '${BLAWBY_PAYMENT}'
                AND (purpose <> 'deposit' OR amount_minor < 0 OR ${coversWhatLeft(`(${depositReceivedSql('?', '?')} - amount_minor)`, '(SELECT deposit_nonrefundable_minor FROM bookings WHERE organization_id = ? AND id = ?)')})`,
      params: [...at, entryId, ...at, ...at, ...at, ...at],
    },
    organizationEventQuery({ organizationId: actor.organizationId, locationId: booking.location_id, actorId: actor.actorId, eventType: 'booking.deposit_deleted', entityType: 'booking', entityId: bookingId, metadata: { entry_id: entryId }, onlyIfPreviousChangedOneRow: true }),
    ...nonrefundablePartQueries(actor.organizationId, bookingId),
    depositTaskQuery(actor.organizationId, { sql: '?', params: [bookingId] }, new Date().toISOString()),
  ], { operation: 'Delete deposit entry' })
  const deposit = await readBookingDeposit(db, actor.organizationId, bookingId)
  if ((deleted?.meta.changes ?? 0) === 0) {
    const kept = deposit?.entries.find(entry => entry.id === entryId)
    if (kept?.method === BLAWBY_PAYMENT) fail(409, 'DEPOSIT_PAID_ONLINE', 'This was paid through Blawby, so it stays on the record.', 'entry_id')
    if (kept) fail(409, 'DEPOSIT_IN_USE', 'Part of this receipt was already returned or kept. Remove those entries first.', 'entry_id')
    fail(404, 'ENTRY_NOT_FOUND', 'That deposit entry is not on this booking', 'entry_id')
  }
  if (closed) await refreshRentAutopay(db, env, actor.organizationId, bookingId, null)
  await publishBusinessInvalidation(env, actor.organizationId)
  return deposit
}
