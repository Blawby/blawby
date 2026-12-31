import { HTTPError } from 'nitro'
import { executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { isRecord } from '~/server/utils/type-guards'
import { assertRoleAllows, bookingPersonEligibleSql, upcomingPersonalBookingSql, type MemberAccessPrincipal } from '~/server/utils/member-access'
import { providerBookingOverlapSql } from '~/server/utils/provider-allocation'
import { jobBookingIdSql } from '~/server/domain/tasks'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { Payment } from '~/server/domain/payments'
import { changedTaskIds, publishChangedJobs, publishEvent } from '~/server/events'
import { revokeReviewRequestQuery } from '~/server/utils/review-requests'
import type { CurrencyCode } from '~/shared/currencies'
import { selectPrice, type Price } from '~/shared/prices'
import { platformText } from '~/shared/platform-locales'

const PAYMENT_FAILED_REASON = 'The payment failed.'
/** The reasons the platform stores when it cancels, by the sentence people read. Anything else stored is what the host wrote. */
const CANCELLATION_REASON_KEYS: Record<string, string> = {
  guest_cancelled: 'cms.cancellation_reason_guest_cancelled',
  guest_withdrew: 'cms.cancellation_reason_guest_withdrew',
  stay_request_expired: 'cms.cancellation_reason_stay_request_expired',
  host_rejected: 'cms.cancellation_reason_host_rejected',
  host_cancelled: 'cms.cancellation_reason_host_cancelled',
  [PAYMENT_FAILED_REASON]: 'cms.cancellation_reason_payment_failed',
}
/** Why a booking was cancelled, in the reader's language, or the host's own words as written. */
export function cancellationReasonText(reason: string, locale: string) {
  const key = CANCELLATION_REASON_KEYS[reason]
  return key ? platformText(locale, key) : reason
}

interface BookingScope {
  organizationId: string
  bookingId: string
}

/** The booking owns its status and version. Its unit determines what the transaction releases. */
export function bookingStatusQuery(input: BookingScope & {
  now: string
  guard: BatchQuery
  calendar?: boolean
} & ({ status: 'confirmed' | 'pending' } | { status: 'cancelled'; reason: string | null })): BatchQuery {
  const stamps = input.status === 'cancelled' ? ', cancelled_at = ?, cancellation_reason = ?' : ''
  const stampParams = input.status === 'cancelled' ? [input.now, input.reason] : []
  return {
    query: `UPDATE bookings SET status = ?, updated_at = ?, version = version + 1${stamps}
      WHERE organization_id = ? AND id = ? AND (${input.guard.query}) RETURNING id`,
    params: [input.status, input.now, ...stampParams, input.organizationId, input.bookingId, ...(input.guard.params ?? [])],
    ...(input.calendar ? { event: { type: 'calendar.changed' as const, organization_id: input.organizationId, booking_id: input.bookingId } } : {}),
  }
}

/** A failed checkout payment cancels the booking its checkout made and releases its inventory. */
export async function cancelFailedCheckoutBooking(db: DbClient, env: CloudflareEnv, payment: Pick<Payment, 'id' | 'organization_id' | 'subject_type' | 'subject_id' | 'stripe_payment_intent_id'>, intentId: string): Promise<void> {
  if (payment.subject_type !== 'booking' || !payment.subject_id || payment.stripe_payment_intent_id !== intentId) return
  const organizationId = payment.organization_id
  const bookingId = payment.subject_id
  const failedCheckout = {
    query: `owner = 'app' AND channel = 'direct' AND EXISTS (
      SELECT 1 FROM payments p
      JOIN payment_checkout_holds h ON h.payment_id = p.id AND h.organization_id = p.organization_id
      WHERE p.id = ? AND p.organization_id = bookings.organization_id AND p.subject_type = 'booking'
        AND p.subject_id = bookings.id AND p.stripe_payment_intent_id = ? AND p.captured_amount = 0
        AND h.status = 'converted' AND h.converted_booking_id = bookings.id)`,
    params: [payment.id, intentId],
  }
  const target = await queryFirst<{ status: string; cancellation_reason: string | null; product_session_id: string | null; conversation_id: string | null }>(db, `
    SELECT status, cancellation_reason, product_session_id,
      (SELECT c.id FROM conversations c WHERE c.organization_id = bookings.organization_id AND c.booking_id = bookings.id AND c.kind = 'booking') AS conversation_id
    FROM bookings WHERE organization_id = ? AND id = ? AND ${failedCheckout.query}`,
  [organizationId, bookingId, ...failedCheckout.params])
  const reason = PAYMENT_FAILED_REASON
  if (!target || (target.status !== 'confirmed' && (target.status !== 'cancelled' || target.cancellation_reason !== reason))) return
  if (!target.conversation_id) throw new Error(`Booking ${bookingId} has no conversation`)
  const now = new Date().toISOString()
  const revokeReview = revokeReviewRequestQuery({
    query: `organization_id = ? AND booking_id = ? AND EXISTS (SELECT 1 FROM bookings b
      WHERE b.organization_id = review_requests.organization_id AND b.id = review_requests.booking_id
        AND b.status = 'cancelled' AND b.cancellation_reason = ?)`,
    params: [organizationId, bookingId, reason],
  }, now)
  if (!target.product_session_id) {
    const { cancelFailedCheckoutStay } = await import('~/server/domain/stays')
    return cancelFailedCheckoutStay(db, env, { organizationId, bookingId, reason, now, guard: failedCheckout, revokeReview })
  }
  if (target.status === 'confirmed') {
    const { conversationTaskQueries } = await import('~/server/domain/guest-threads/repository')
    const [write] = await executeBatch(db, [
      bookingStatusQuery({ organizationId, bookingId, status: 'cancelled', reason, now,
        guard: { query: `status = 'confirmed' AND product_session_id = ? AND ${failedCheckout.query}`,
          params: [target.product_session_id, ...failedCheckout.params] } }),
      revokeReview,
      ...conversationTaskQueries(target.conversation_id, now),
      (await import('~/server/domain/unpaid')).closedBookingPaymentTasksQuery(organizationId, bookingId, now),
    ], { operation: 'Cancel booking after failed payment' })
    if (write?.results.length !== 1) throw new Error(`Booking ${bookingId} changed before payment failure cancellation`)
  }
  const { planSourceMessages } = await import('~/server/domain/scheduled-guest-messages')
  await planSourceMessages(db, organizationId, bookingId)
  await publishEvent(env, { type: 'calendar.changed', organization_id: organizationId, booking_id: bookingId })
}

/** What updateTimedBooking changes on a consultation, class or table booking; any other field is a stay's. */
export const TIMED_BOOKING_FIELDS: readonly string[] = ['version', 'private_notes', 'assigned_member_id']

/**
 * The team's private note and, on an upcoming consultation or experience, the person it is with, saved only while the booking still
 * matches the version the team read. Giving a booking to someone else is a booking manager's, to a current member who can hold it.
 */
export async function updateTimedBooking(db: DbClient, env: CloudflareEnv, scope: BookingScope & { principal: Pick<MemberAccessPrincipal, 'organizationId' | 'role'> }, body: unknown) {
  if (!isRecord(body)) throw new HTTPError({ statusCode: 400, message: 'The booking version and a change are required' })
  if (body.private_notes != null && typeof body.private_notes !== 'string') throw new HTTPError({ statusCode: 400, message: 'private_notes must be text or null' })
  const note = typeof body.private_notes === 'string' ? body.private_notes.trim() || null : body.private_notes
  if (note && note.length > 2000) throw new HTTPError({ statusCode: 400, message: 'Note must be at most 2000 characters' })
  if (body.assigned_member_id !== undefined && (typeof body.assigned_member_id !== 'string' || !body.assigned_member_id.trim())) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a current member of this workspace', data: { code: 'INVALID_RESPONSIBILITY', field: 'assigned_member_id' } })
  }
  const person = body.assigned_member_id as string | undefined
  if (note === undefined && person === undefined) throw new HTTPError({ statusCode: 400, message: 'private_notes or assigned_member_id is required' })
  if (typeof body.version !== 'number' || !Number.isSafeInteger(body.version) || body.version < 1) throw new HTTPError({ statusCode: 400, message: 'Booking version is required' })
  const holder = bookingPersonEligibleSql('bookings', '?')
  const conflict = `EXISTS (SELECT 1 FROM product_sessions s JOIN product_booking_configs c
    ON c.organization_id = s.organization_id AND c.product_id = s.product_id AND c.scheduling_mode = 'provider'
    WHERE s.organization_id = bookings.organization_id AND s.id = bookings.product_session_id
      AND ${providerBookingOverlapSql('s', 'bookings.id', '?')})`
  let bookedBefore: string | null = null
  if (person !== undefined) {
    await assertRoleAllows({ ...scope.principal, permissions: { operations: ['update'] } })
    const target = await queryFirst<{ upcoming: number; holder: number; conflict: number; assigned_member_id: string | null }>(db, `SELECT ${upcomingPersonalBookingSql('bookings')} AS upcoming, ${holder} AS holder, ${conflict} AS conflict, assigned_member_id
      FROM bookings WHERE organization_id = ? AND id = ?`, [person, person, scope.organizationId, scope.bookingId])
    if (!target) throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
    if (!target.upcoming) throw new HTTPError({ statusCode: 409, message: 'Only an upcoming consultation or experience can be given to someone else', data: { code: 'BOOKING_NOT_REASSIGNABLE', field: 'assigned_member_id' } })
    if (!target.holder) throw new HTTPError({ statusCode: 422, message: 'Choose a current member of this workspace. An attorney needs a verified account and an approved public profile.', data: { code: 'INVALID_RESPONSIBILITY', field: 'assigned_member_id' } })
    if (target.conflict && target.assigned_member_id !== person) throw new HTTPError({ statusCode: 409, message: 'This person already has an overlapping booking', data: { code: 'BOOKING_PERSON_BUSY', field: 'assigned_member_id' } })
    bookedBefore = target.assigned_member_id
  }
  const now = new Date().toISOString()
  const writes = await executeBatch(db, [{ query: `
    UPDATE bookings SET private_notes = CASE WHEN ? THEN ? ELSE private_notes END, assigned_member_id = COALESCE(?, assigned_member_id), version = version + 1, updated_at = ?
    WHERE organization_id = ? AND id = ? AND version = ?${person === undefined ? '' : ` AND ${upcomingPersonalBookingSql('bookings')} AND ${holder} AND (assigned_member_id IS ? OR NOT ${conflict})`}
    RETURNING id AS booking_id, private_notes, assigned_member_id, version`,
  params: [note === undefined ? 0 : 1, note ?? null, person ?? null, now, scope.organizationId, scope.bookingId, body.version, ...person === undefined ? [] : [person, person, person]] },
  // Its open work held by the person it was with goes with it; work a manager handed to someone else stays with them.
  ...person === undefined ? [] : [{ query: `UPDATE tasks SET assigned_member_id = ?, version = version + 1, updated_at = ?
    WHERE changes() = 1 AND organization_id = ? AND status = 'open' AND ${jobBookingIdSql('tasks')} = ? AND assigned_member_id IS ? AND assigned_member_id IS NOT ?
    RETURNING id AS changed_task_id`, params: [person, now, scope.organizationId, scope.bookingId, bookedBefore, person] }]],
  { operation: 'Update a timed booking' })
  const saved = writes[0]!.results[0] as { booking_id: string; private_notes: string | null; assigned_member_id: string | null; version: number } | undefined
  if (!saved) throw new HTTPError({ statusCode: 409, message: 'This booking changed since you opened it. Reload and try again.' })
  if (person !== undefined) {
    // The calendar event and the moved work follow the booking to its new person.
    await publishEvent(env, { type: 'calendar.changed', organization_id: scope.organizationId, booking_id: scope.bookingId })
    await publishChangedJobs(env, scope.organizationId, changedTaskIds(writes))
  }
  return saved
}

export function timedBookingPricesQuery(organization: BatchQuery, variants: BatchQuery): BatchQuery {
  return { query: `SELECT * FROM prices WHERE organization_id=${organization.query}
    AND product_variant_id IN (${variants.query}) AND stay_date IS NULL AND weekend=0`,
  params: [...organization.params ?? [], ...variants.params ?? []] }
}

export function timedBookingPriceFrom(prices: Price[], input: { variantId: string; locationId: string | null; currency: CurrencyCode; now: string }): Price | null {
  return selectPrice(prices.filter(price => price.product_variant_id === input.variantId).map(price => ({ ...price, active: Boolean(price.active) })), {
    currency: input.currency, location_id: input.locationId, at: input.now, billing: { type: 'one_time' },
  })
}

export async function readTimedBookingPrice(db: DbClient, input: {
  organizationId: string; variantId: string; locationId: string | null; currency: CurrencyCode; now: string
}): Promise<Price | null> {
  const { query, params } = timedBookingPricesQuery({ query: '?', params: [input.organizationId] }, { query: 'SELECT ?', params: [input.variantId] })
  return timedBookingPriceFrom(await queryAll<Price>(db, query, params), input)
}
