import { queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { BLAWBY_PAYMENT, depositLabel, type BookingDeposit, type DepositEntry, type DepositEntryKind } from '~/shared/deposits'
import { stayPaymentMethodLabels } from '~/shared/bookings'
import { formatMinorAmount } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { formatCalendarDate, localDateAt } from '~/utils/timezone'
import type { ProductKind } from '~/shared/product-details'
import { depositReturnSql, disputeOpenSql } from '~/server/domain/payments/fee-treatment'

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

export const ENTRY_PURPOSES = `('deposit', 'deposit_withheld')`
const LEDGER_PURPOSES = `('deposit', 'deposit_withheld', 'deposit_nonrefundable')`
export const DEPOSIT_DISPUTE_KEY = 'deposit-dispute:'
export const depositDisputedSql = (organization: string, booking: string) => `EXISTS (SELECT 1 FROM offline_payments r JOIN payment_disputes d ON d.payment_id = r.payment_id
  WHERE r.organization_id = ${organization} AND r.booking_id = ${booking} AND r.purpose = 'deposit' AND r.amount_minor > 0 AND ${disputeOpenSql('d.status')})`
/** What the business holds of a booking's deposit: received less its nonrefundable part, returned and kept. `organization` and `booking` are SQL terms. */
export const depositHeldSql = (organization: string, booking: string) => `(SELECT COALESCE(SUM(CASE WHEN purpose = 'deposit' THEN amount_minor ELSE -amount_minor END), 0)
  FROM offline_payments WHERE organization_id = ${organization} AND booking_id = ${booking} AND purpose IN ${LEDGER_PURPOSES})`
/** What refunds Stripe has not finished are returning of the deposit `booking` (SQL) paid. */
export const returningSql = (organization: string, booking: string) => `(SELECT COALESCE(SUM(r.amount), 0) FROM payment_refunds r WHERE ${depositReturnSql('r')} AND r.status IN ('queued', 'creating', 'pending', 'requires_action')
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

/**
 * The nonrefundable part of what was received, kept as ledger rows of the
 * booking: each receipt carries what it brought of the part, on its own day,
 * the first received first. They are written again by every write that changes
 * the terms or what was received, so together they are always the terms' part,
 * up to what came in.
 */
export function nonrefundablePartQueries(organizationId: string, bookingId: string): BatchQuery[] {
  return [
    { query: "DELETE FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND purpose = 'deposit_nonrefundable'", params: [organizationId, bookingId] },
    { query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, payment_id, idempotency_key, created_at, created_by)
        SELECT 'deposit-nonrefundable:' || id, organization_id, booking_id, MIN(terms, through) - MIN(terms, through - amount_minor), currency, 'other', paid_on, 'deposit_nonrefundable', payment_id, 'deposit-nonrefundable:' || id, created_at, created_by
          FROM (SELECT r.*, b.deposit_nonrefundable_minor AS terms, SUM(r.amount_minor) OVER (ORDER BY r.paid_on, r.created_at, r.id) AS through
            FROM bookings b JOIN offline_payments r ON r.organization_id = b.organization_id AND r.booking_id = b.id AND r.purpose = 'deposit' AND r.amount_minor > 0
           WHERE b.organization_id = ? AND b.id = ? AND b.deposit_nonrefundable_minor > 0)
         WHERE through - amount_minor < terms`, params: [organizationId, bookingId] },
    // Each payment gives back its refundable part first. Post any income reversal on the day of the refund or lost dispute.
    { query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, payment_id, refund_id, idempotency_key, created_at, created_by)
        SELECT 'deposit-nonrefundable:' || id, organization_id, booking_id, -reversal, currency, method, paid_on, 'deposit_nonrefundable', payment_id, refund_id, 'deposit-nonrefundable:' || id, created_at, created_by
          FROM (SELECT back.*, MAX(0, through - refundable) - MAX(0, through + amount_minor - refundable) AS reversal
            FROM (SELECT r.*, SUM(-r.amount_minor) OVER (PARTITION BY r.payment_id ORDER BY r.paid_on, r.created_at, r.id) AS through,
              (SELECT SUM(CASE WHEN paid.purpose = 'deposit' THEN paid.amount_minor ELSE -paid.amount_minor END)
                 FROM offline_payments paid WHERE paid.payment_id = r.payment_id AND paid.amount_minor > 0 AND paid.purpose IN ('deposit', 'deposit_nonrefundable')) AS refundable
              FROM offline_payments r WHERE r.organization_id = ? AND r.booking_id = ? AND r.purpose = 'deposit' AND r.amount_minor < 0 AND r.payment_id IS NOT NULL) back)
         WHERE reversal > 0`, params: [organizationId, bookingId] },
  ]
}

/** The deposit a payment carried, received in the batch that records the payment; `applied` finds a row only the first time. */
export function depositPaidQueries(input: { organizationId: string; bookingId: string; paymentId: string; amountMinor: number; currency: string; paidAt: string; timezone: string }, applied: BatchQuery): BatchQuery[] {
  return [
    { query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, purpose, payment_id, idempotency_key, created_at, created_by)
        SELECT ?, ?, ?, ?, ?, '${BLAWBY_PAYMENT}', ?, 'deposit', ?, ?, ?, 'stripe' WHERE EXISTS (${applied.query})`,
    params: [crypto.randomUUID(), input.organizationId, input.bookingId, input.amountMinor, input.currency, localDateAt(new Date(input.paidAt), input.timezone), input.paymentId, `deposit-payment:${input.paymentId}`, input.paidAt, ...applied.params ?? []] },
    ...nonrefundablePartQueries(input.organizationId, input.bookingId),
  ]
}

interface DepositDebit {
  id: string; refund_id: string | null; amount: number; occurred_at: string; deposit_only: boolean; note: string | null; actor: string
}
const depositDebits = `SELECT json_group_array(json_object(
    'id', id, 'refund_id', refund_id, 'amount', amount, 'occurred_at', occurred_at, 'deposit_only', deposit_only, 'note', note, 'actor', actor
  ) ORDER BY id) AS debits FROM (
    SELECT 'deposit-returned:' || r.id AS id, r.id AS refund_id, r.amount, r.created_at AS occurred_at, ${depositReturnSql('r')} AS deposit_only, r.note, COALESCE(r.created_by,'stripe') AS actor
      FROM payment_refunds r WHERE r.payment_id = ? AND r.status = 'succeeded'
    UNION ALL
    SELECT '${DEPOSIT_DISPUTE_KEY}' || stripe_dispute_id, NULL, amount, updated_at, 0, 'Payment dispute lost', 'stripe'
      FROM payment_disputes WHERE payment_id = ? AND status = 'lost'
  )`

/**
 * Project the deposit split from the refunds and disputes Stripe has settled.
 * A deposit return uses the deposit first. Other debits use rent and charges
 * first, in order. If a debit is reversed later, what survives is split again.
 */
export async function settleDeposit(db: DbClient, input: {
  organizationId: string; stay: { id: string; timezone: string } | null; paymentId: string; currency: string
  capturedMinor: number; depositMinor: number; debit: DepositDebit; settled: boolean
}) {
  const { organizationId, stay, paymentId, currency, capturedMinor, depositMinor, debit, settled } = input
  const params = [paymentId, paymentId]
  const { debits } = (await queryFirst<{ debits: string }>(db, depositDebits, params))!
  const active = (JSON.parse(debits) as DepositDebit[]).filter(entry => entry.id !== debit.id)
  if (settled) active.push(debit)
  active.sort((left, right) => Number(right.deposit_only) - Number(left.deposit_only) || left.occurred_at.localeCompare(right.occurred_at) || left.id.localeCompare(right.id))
  // Ignore this payment’s previous projection. Other receipts, returns and amounts kept still affect what the booking holds.
  const basisSql = `SELECT json_group_array(json_array(created_at, held, nonrefundable) ORDER BY created_at) AS basis FROM (
    SELECT created_at, SUM(CASE WHEN purpose = 'deposit' THEN amount_minor ELSE -amount_minor END) AS held,
      SUM(CASE WHEN payment_id = ? AND purpose = 'deposit_nonrefundable' THEN amount_minor ELSE 0 END) AS nonrefundable
    FROM offline_payments WHERE organization_id = ? AND booking_id = ? AND purpose IN ${LEDGER_PURPOSES}
      AND NOT (payment_id IS ? AND purpose IN ('deposit', 'deposit_nonrefundable') AND amount_minor < 0) GROUP BY created_at)`
  const basisParams = [paymentId, organizationId, stay?.id, paymentId]
  const basis = stay ? (await queryFirst<{ basis: string }>(db, basisSql, basisParams))!.basis : null
  const balances: [string, number, number][] = basis ? JSON.parse(basis) : []
  let nonrefundable = balances.reduce((sum, [, , part]) => sum + part, 0)
  let depositLeft = depositMinor, earnedLeft = capturedMinor - depositMinor
  const applied: { at: string; amount: number }[] = []
  const allocations = active.flatMap(entry => {
    const earned = entry.deposit_only ? 0 : Math.min(earnedLeft, entry.amount)
    earnedLeft -= earned
    const refundable = Math.max(0, depositLeft - nonrefundable)
    const day = localDateAt(new Date(entry.occurred_at), stay?.timezone ?? 'UTC')
    const held = balances.reduce((sum, [at, funds]) => at <= entry.occurred_at ? sum + funds : sum, stay ? 0 : depositMinor)
      - applied.reduce((sum, earlier) => earlier.at <= entry.occurred_at ? sum + earlier.amount : sum, 0)
    const amount = Math.min(entry.refund_id ? depositLeft : Math.max(0, Math.min(refundable, held)), entry.amount - earned)
    if (amount > 0) applied.push({ at: entry.occurred_at, amount: Math.min(refundable, amount) })
    nonrefundable -= Math.max(0, amount - refundable)
    depositLeft -= amount
    return amount > 0 ? [{ ...entry, amount, paid_on: day }] : []
  })
  // Refuse a projection whose source changed before this batch. A Stripe
  // redelivery reads the committed state before trying the event again.
  const unchanged: BatchQuery = { query: `SELECT CASE WHEN (${depositDebits}) = ?${stay ? ` AND (${basisSql}) = ?` : ''}
    THEN 1 ELSE json_extract('{}', 'DEPOSIT_SETTLEMENT_CHANGED') END`, params: [...params, debits, ...stay ? [...basisParams, basis] : []] }
  const queries: BatchQuery[] = stay ? [
    { query: "DELETE FROM offline_payments WHERE payment_id = ? AND purpose = 'deposit' AND amount_minor < 0", params: [paymentId] },
    { query: `INSERT INTO offline_payments (id, organization_id, booking_id, amount_minor, currency, method, paid_on, note, purpose, payment_id, refund_id, idempotency_key, created_at, created_by)
        SELECT value->>'$.id', ?, ?, -(value->>'$.amount'), ?, '${BLAWBY_PAYMENT}', value->>'$.paid_on', value->>'$.note',
               'deposit', ?, value->>'$.refund_id', value->>'$.id', value->>'$.occurred_at', value->>'$.actor'
          FROM json_each(?)`, params: [organizationId, stay.id, currency, paymentId, JSON.stringify(allocations)] },
    ...nonrefundablePartQueries(organizationId, stay.id),
  ] : []
  return {
    unchanged, queries, allocations,
    returnedMinor: allocations.find(entry => entry.id === debit.id)?.amount ?? 0,
    refundedMinor: active.reduce((total, entry) => total + (entry.refund_id ? entry.amount : 0), 0),
    refundedDepositMinor: allocations.reduce((total, entry) => total + (entry.refund_id ? entry.amount : 0), 0),
  }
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
