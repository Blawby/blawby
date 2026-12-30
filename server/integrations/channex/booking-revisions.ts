import { HTTPError } from 'nitro'
import { CHANNEX_PROPERTY_HOME } from './listing-mappings'
import { queryFirst, type DbClient } from '~/server/db'
import { applyChannelBooking, type ChannelBooking } from '~/server/domain/stays'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { channexGet, channexRequest, VRBO_CHANNEL, type ChannexEnv } from './client'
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
 * throws, so Channex can redeliver and report a revision still unacknowledged:
 * Channex keeps every unacknowledged revision in its feed and redelivers the
 * webhook (docs.channex.io Bookings Collection, Webhook Collection).
 */

export type RevisionOutcome = { status: 'acknowledged'; booking_id: string; overbooked: boolean } | { status: 'ignored_disconnected' }

interface Mapping { organization_id: string; product_id: string; enabled: number; import_stage: string; airbnb_activating: number }

// Channex's ota_name, lowercased. Its booking documentation shows Booking.com as both
// "Booking.com" and "BookingCom".
const CHANNELS: Record<string, ChannelBooking['channel']> = { 'airbnb': 'airbnb', 'vrbo': 'vrbo', 'booking.com': 'booking_com', 'bookingcom': 'booking_com' }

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

/** One revision: read, land, acknowledge. Throws on anything short of the acknowledgement. */
export async function applyBookingRevision(db: DbClient, env: ChannexEnv & GuestInboxPublicationEnv & CloudflareEnv, revisionId: string, expectedPropertyId?: string): Promise<RevisionOutcome> {
  const revision = await channexGet(env, `/booking_revisions/${encodeURIComponent(revisionId)}`, 'booking_revision')
  if (revision.id !== revisionId || (expectedPropertyId && revision.attributes.property_id !== expectedPropertyId)) throw new ChannexDataError('Booking revision does not match the webhook')
  const propertyId = string(revision.attributes.property_id, 'property_id')
  const mapping = await queryFirst<Mapping>(db, `SELECT m.*, EXISTS (
    SELECT 1 FROM product_airbnb_listings l JOIN channex_connections c
      ON c.organization_id = l.organization_id AND c.channel_id = l.channel_id AND c.status = 'connected'
    WHERE l.organization_id = m.organization_id AND l.product_id = m.product_id
      AND l.enabled = 0 AND l.import_stage IN ('mapping', 'activate')
  ) AS airbnb_activating FROM (${CHANNEX_PROPERTY_HOME}) m`, [propertyId])
  const ota = String(revision.attributes.ota_name).toLowerCase()
  // Vrbo can deliver a booking as soon as the host activates in Channex, before they close the setup frame.
  if (mapping && mapping.enabled !== 1 && ['draft', 'complete'].includes(mapping.import_stage)
    && ota === 'vrbo') {
    const { ChannexConnection } = await import('./channel-connection')
    const connection = new ChannexConnection(db, env, mapping.organization_id, 'system')
    if (await connection.finishHostedProperty(mapping.product_id, VRBO_CHANNEL)) mapping.enabled = 1
  }
  if (!mapping || mapping.enabled !== 1) {
    // Channex may deliver a change or cancellation after it maps the listing, before activation enables our home.
    if (mapping?.airbnb_activating === 1 && ota === 'airbnb') {
      throw new HTTPError({ statusCode: 503, message: 'This home is still connecting to Airbnb.', data: { code: 'AIRBNB_ACTIVATING', field: 'property_id' } })
    }
    // A home nobody connected, or one disconnected, takes nothing; the revision is acknowledged.
    await channexRequest(env, `/booking_revisions/${encodeURIComponent(revisionId)}/ack`, 'POST', {})
    return { status: 'ignored_disconnected' }
  }
  const booking = revisedBooking(revision, propertyId)
  const stay = await applyChannelBooking(db, env, mapping.organization_id, mapping.product_id, booking)
  if (stay.change && stay.change.terms.overbooked && !stay.change.previous?.overbooked) {
    const { notifyChannelStay } = await import('~/server/utils/notifications')
    await notifyChannelStay(env, db, mapping.organization_id, { stayId: stay.id, revisionId, ...stay.change })
  } else if (stay.change && !booking.imported) {
    await publishEvent(env, { type: 'stay.channel_revision', organization_id: mapping.organization_id, booking_id: stay.id, revision_id: revisionId, ...stay.change })
  }
  await channexRequest(env, `/booking_revisions/${encodeURIComponent(revisionId)}/ack`, 'POST', {})
  return { status: 'acknowledged', booking_id: stay.id, overbooked: stay.overbooked }
}
