import { CHANNEX_PROPERTY_HOME } from './listing-mappings'
import { execute, executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { applyChannelBooking, type ChannelBooking } from '~/server/domain/stays'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { describeErrorForTelemetry } from '~/shared/error-telemetry'
import { channexAccount, channexGet, channexList, channexRequest, VRBO_CHANNEL, type ChannexEnv } from './client'
import { ChannexDataError, integer, nullableString, object, string, type Resource } from './data'

import type { GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'
import { publishEvent } from '~/server/events'

/**
 * Channel bookings arriving through Channex. A revision is the booking as the
 * channel sent it (docs.channex.io Bookings Collection: a booking is its
 * latest revision), so the revision itself is landed as a channel stay and
 * only then acknowledged; the booking is never read by id, which Channex's
 * certification refuses. Anything that stops short of the acknowledgement
 * throws, so Channex can redeliver and report a revision still unacknowledged.
 *
 * channel_sync_log records each outcome with ids only, never guest details.
 */

export type RevisionOutcome = { status: 'acknowledged'; booking_id: string; overbooked: boolean } | { status: 'ignored_disconnected' }

interface Mapping { organization_id: string; product_id: string; enabled: number; import_stage: string }

// Channex's ota_name, lowercased. Its booking documentation shows Booking.com as both
// "Booking.com" and "BookingCom".
const CHANNELS: Record<string, ChannelBooking['channel']> = { 'airbnb': 'airbnb', 'vrbo': 'vrbo', 'booking.com': 'booking_com', 'bookingcom': 'booking_com' }

function logQuery(entry: { id?: string; organizationId: string | null; productId: string | null; revisionId: string; status: 'ignored_disconnected' | 'failed'; detail?: string } | { id: string; organizationId: string; productId: string; revisionId: string; status: 'applied'; booking: { id: string; updatedAt: string } }): BatchQuery {
  const columns = `INSERT INTO channel_sync_log (id, organization_id, product_id, provider, direction, kind, external_id, status, detail)`
  const values = [entry.id ?? crypto.randomUUID(), entry.organizationId, entry.productId, entry.revisionId, entry.status]
  if (entry.status !== 'applied') return { query: `${columns} VALUES (?, ?, ?, 'channex', 'inbound', 'booking_revision', ?, ?, ?)`, params: [...values, entry.detail ?? null] }
  // Saying whether it left the stay overbooked. A revision that lost a race to a move of its stay (the stay
  // still holds an older revision) writes nothing here and fails as CHANNEL_REVISION_CONFLICT.
  const stay = "FROM bookings WHERE provider = 'channex' AND external_booking_id = ?"
  return { query: `${columns} SELECT ?, ?, ?, 'channex', 'inbound', 'booking_revision', ?, ?, (SELECT CASE WHEN overbooked = 1 THEN 'overbooked' END ${stay})
      WHERE NOT EXISTS (SELECT 1 ${stay} AND provider_updated_at < ?)`,
  params: [...values, entry.booking.id, entry.booking.id, entry.booking.updatedAt] }
}

async function log(db: DbClient, entry: Parameters<typeof logQuery>[0], alongside: BatchQuery[] = []): Promise<void> {
  await executeBatch(db, [logQuery(entry), ...alongside], { operation: 'Record channel booking revision' })
}

function minorUnits(amount: string, currency: string, bookingId: string): number {
  if (!isCurrencyCode(currency)) throw new ChannexDataError(`booking ${bookingId} is in unsupported currency ${currency}`)
  if (!/^\d+(?:\.\d+)?$/.test(amount)) throw new ChannexDataError(`booking ${bookingId} amount must be a decimal string`)
  return Math.round(Number(amount) * 10 ** currencyFractionDigits(currency))
}

/**
 * The booking as the revision states it. Its order is the revision's time: a
 * booking keeps its creation time across modifications and cancellation, so
 * only the revision tells a later state from an earlier one, and a revision
 * older than the stay's current one changes nothing when it lands.
 */
function revisedBooking(revision: Resource, propertyId: string): ChannelBooking {
  const attributes = revision.attributes
  const bookingId = string(attributes.booking_id, 'booking_id')
  if (attributes.property_id !== propertyId) throw new ChannexDataError(`revision ${revision.id} does not belong to property ${propertyId}`)
  const status = string(attributes.status, 'booking status')
  if (status !== 'new' && status !== 'modified' && status !== 'cancelled') throw new ChannexDataError(`booking ${bookingId} has unknown status ${status}`)
  const channel = CHANNELS[string(attributes.ota_name, 'ota_name').toLowerCase()]
  if (!channel) throw new ChannexDataError(`booking ${bookingId} comes from ${String(attributes.ota_name)}, which Blawby does not take yet`)
  const customer = object(attributes.customer, 'customer')
  const occupancy = object(attributes.occupancy, 'occupancy')
  const currency = string(attributes.currency, 'currency')
  return {
    provider: 'channex', external_booking_id: bookingId, channel,
    channel_booking_id: nullableString(attributes.ota_reservation_code ?? null, 'ota_reservation_code'),
    revision_id: revision.id, provider_updated_at: string(attributes.inserted_at, 'revision inserted_at'),
    cancelled: status === 'cancelled',
    check_in_date: string(attributes.arrival_date, 'arrival_date'), check_out_date: string(attributes.departure_date, 'departure_date'),
    adults: integer(occupancy.adults, 'adults', 1), children: integer(occupancy.children, 'children'), infants: integer(occupancy.infants, 'infants'),
    guest_name: nullableString(customer.name ?? null, 'customer.name'), guest_surname: nullableString(customer.surname ?? null, 'customer.surname'),
    guest_email: nullableString(customer.mail ?? null, 'customer.mail'), guest_phone: nullableString(customer.phone ?? null, 'customer.phone'),
    total_minor: minorUnits(string(attributes.amount, 'amount'), currency, bookingId), currency,
    imported: importedRevision(revision),
  }
}

/**
 * Whether Channex loaded this revision from Airbnb's existing reservations
 * (`load_future_reservations`, which "runs in the background and does not
 * trigger guest notifications") rather than receiving it as it happened. The
 * revision's `meta.is_imported` says so; Channex's documentation does not list
 * it, and it is read as the booking revisions on staging.channex.io served it
 * on 2026-11-01: `true` on every revision a home's import loaded, absent on
 * every booking, change and cancellation made after.
 */
function importedRevision(revision: Resource): boolean {
  const meta = revision.attributes.meta
  if (meta === undefined || meta === null) return false
  const imported = object(meta, 'meta').is_imported
  if (imported !== undefined && typeof imported !== 'boolean') throw new ChannexDataError(`revision ${revision.id} has a non-boolean meta.is_imported`)
  return imported === true
}

/**
 * One revision: read, land, acknowledge. Throws on anything short of the
 * acknowledgement. `alongside` is written with the revision's log row when it
 * lands: the warning a `non_acked_booking` event raised about it. A revision
 * that fails records only its failure, and Channex redelivers the event.
 */
export async function applyBookingRevision(db: DbClient, env: ChannexEnv & GuestInboxPublicationEnv & CloudflareEnv, revisionId: string, expectedPropertyId?: string, alongside: BatchQuery[] = []): Promise<RevisionOutcome> {
  let revision: Resource
  try {
    if (env.CHANNEX_PRODUCTION_ROUTE !== undefined && !expectedPropertyId) throw new ChannexDataError('Missing webhook property ID')
    revision = await channexGet(expectedPropertyId ? channexAccount(env, expectedPropertyId) : env, `/booking_revisions/${encodeURIComponent(revisionId)}`, 'booking_revision')
    if (revision.id !== revisionId || (expectedPropertyId && revision.attributes.property_id !== expectedPropertyId)) throw new ChannexDataError('Booking revision does not match the webhook')
  } catch (error) {
    await log(db, { organizationId: null, productId: null, revisionId, status: 'failed', detail: describeErrorForTelemetry(error) })
    throw error
  }
  return landBookingRevision(db, env, revision, alongside)
}

/**
 * The revisions of one booking that Channex has not had acknowledged, oldest
 * first, from its feed: how a booking that arrived some other way (a message
 * thread naming it) is landed before anything is built on it.
 */
export async function pendingBookingRevisions(env: ChannexEnv, propertyId: string, bookingId: string): Promise<Resource[]> {
  const revisions = await channexList(channexAccount(env, propertyId), '/booking_revisions/feed', 'booking_revision', {
    'filter[property_id]': propertyId,
    'order[inserted_at]': 'asc',
  })
  if (revisions.some(row => row.attributes.property_id !== propertyId)) throw new ChannexDataError('Booking feed contains another property')
  return revisions.filter(revision => revision.attributes.booking_id === bookingId)
}

/** Land one revision Channex delivered and acknowledge it. */
export async function landBookingRevision(db: DbClient, env: ChannexEnv & GuestInboxPublicationEnv & CloudflareEnv, revision: Resource, alongside: BatchQuery[] = []): Promise<RevisionOutcome> {
  const revisionId = revision.id
  let mapping: Mapping | null = null
  try {
    const propertyId = string(revision.attributes.property_id, 'property_id')
    mapping = await queryFirst<Mapping>(db, CHANNEX_PROPERTY_HOME, [propertyId])
    // Vrbo can deliver a booking as soon as the host activates in Channex, before they close the setup frame.
    if (mapping && mapping.enabled !== 1 && ['draft', 'complete'].includes(mapping.import_stage)
      && String(revision.attributes.ota_name).toLowerCase() === 'vrbo' && env.CHANNEX_VRBO_ENABLED === 'true') {
      const { ChannexConnection } = await import('./channel-connection')
      const connection = new ChannexConnection(db, env, mapping.organization_id, 'system')
      if (await connection.finishHostedProperty(mapping.product_id, VRBO_CHANNEL)) mapping.enabled = 1
    }
    if (!mapping || mapping.enabled !== 1) {
      if (env.CHANNEX_PRODUCTION_ROUTE !== undefined) throw new ChannexDataError('Booking property is not ready during account transition')
      // D-G: a home nobody connected, or one disconnected, takes nothing; the revision is logged and acknowledged.
      await log(db, { organizationId: mapping?.organization_id ?? null, productId: mapping?.product_id ?? null, revisionId, status: 'ignored_disconnected', detail: `property ${propertyId}` }, alongside)
      await channexRequest(channexAccount(env, propertyId), `/booking_revisions/${encodeURIComponent(revisionId)}/ack`, 'POST', {})
      return { status: 'ignored_disconnected' }
    }
    const booking = revisedBooking(revision, propertyId)
    // The outcome is recorded with the stay, before the acknowledgement: once
    // Channex drops the revision from its feed it cannot be recovered from
    // there. The row reads `applied` until the acknowledgement is confirmed.
    const entry = crypto.randomUUID()
    const stay = await applyChannelBooking(db, env, mapping.organization_id, mapping.product_id, booking,
      [logQuery({ id: entry, organizationId: mapping.organization_id, productId: mapping.product_id, revisionId, status: 'applied', booking: { id: booking.external_booking_id, updatedAt: booking.provider_updated_at } }), ...alongside])
    if (stay.change && stay.change.terms.overbooked && !stay.change.previous?.overbooked) {
      const { notifyChannelStay } = await import('~/server/utils/notifications')
      await notifyChannelStay(env, db, mapping.organization_id, { stayId: stay.id, revisionId, ...stay.change })
    } else if (stay.change && !booking.imported) {
      await publishEvent(env, { type: 'stay.channel_revision', organization_id: mapping.organization_id, booking_id: stay.id, revision_id: revisionId, ...stay.change })
    }
    await channexRequest(channexAccount(env, propertyId), `/booking_revisions/${encodeURIComponent(revisionId)}/ack`, 'POST', {})
    await execute(db, "UPDATE channel_sync_log SET status = 'acknowledged' WHERE id = ?", [entry])
    return { status: 'acknowledged', booking_id: stay.id, overbooked: stay.overbooked }
  } catch (error) {
    await log(db, { organizationId: mapping?.organization_id ?? null, productId: mapping?.product_id ?? null, revisionId, status: 'failed', detail: describeErrorForTelemetry(error) })
    throw error
  }
}
