import { HTTPError } from 'nitro'
import { executeBatch, presentProductSql, queryAll, queryFirst, type BatchQuery } from '~/server/db'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'
import { organizationEventQuery } from '~/server/utils/organization-events'
import { addLocalDays, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { airbnbListingObservation } from './airbnb-listing'
import { channexAccount, ChannexError, channelInventory, channexGet, propertyChannels } from './client'
import { ChannexDataError, object, string, type Resource } from './data'

import type { CHANNEL_WEBHOOK_EVENTS } from './webhooks'
type ChannelEvent = typeof CHANNEL_WEBHOOK_EVENTS[number]

type Listing = { listing_id: string; channel_id: string; checked_at: string | null }
interface Inventory {
  organization_id: string
  product_id: string
  property_id: string
  rate_plan_id: string
  timezone: string
  hosted_channel_ids: string | null
  hosted_setup_at: string | null
  airbnb: string
  hosted: string
}

const inventoryColumns = `m.organization_id, m.product_id, m.property_id, m.rate_plan_id, m.hosted_channel_ids, m.hosted_setup_at, place.timezone,
  (SELECT json_group_array(json_object('listing_id', l.listing_id, 'channel_id', l.channel_id, 'checked_at', l.checked_at))
    FROM product_airbnb_listings l WHERE l.organization_id = m.organization_id AND l.product_id = m.product_id AND l.enabled = 1) AS airbnb,
  (SELECT json_group_array(json_object('channel_id', c.channel_id, 'checked_at', c.checked_at))
    FROM json_each(m.hosted_channel_ids) i JOIN channex_connections c ON c.organization_id = m.organization_id AND c.channel_id = i.value) AS hosted`
/** A Channex mapping whose booking channels the daily check observes: connected or ever set up, until its channels are all gone. */
export const observedMappingSql = (m: string) => `${m}.provider = 'channex' AND ${m}.property_id IS NOT NULL AND ${m}.rate_plan_id IS NOT NULL
  AND (${m}.hosted_channel_ids IS NULL OR ${m}.enabled = 1 OR ${m}.hosted_setup_at IS NOT NULL OR json_array_length(${m}.hosted_channel_ids) > 0)`
const inventoryFrom = `FROM product_channel_mappings m
  JOIN products p ON p.organization_id = m.organization_id AND p.id = m.product_id AND ${presentProductSql('p')}
  JOIN product_stay_configs h ON h.organization_id = m.organization_id AND h.product_id = m.product_id
  JOIN business_locations place ON place.organization_id = h.organization_id AND place.id = h.location_id`

export function airbnbObservationQuery(organizationId: string, listing: Pick<Listing, 'listing_id' | 'channel_id'>,
  observation: Awaited<ReturnType<typeof airbnbListingObservation>> | null, at: string): BatchQuery {
  return { query: `UPDATE product_airbnb_listings SET has_availability = ?, synchronization_category = ?, checked_at = ?
    WHERE organization_id = ? AND listing_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
  params: [observation === null ? null : Number(observation.has_availability), observation?.synchronization_category ?? null, at,
    organizationId, listing.listing_id, listing.channel_id, at] }
}

function observeChannel(channel: Resource) {
  const inventory = channelInventory(channel)
  const code = string(channel.attributes.channel, 'Channel adapter')
  const tokenInvalid = object(channel.attributes.settings, 'Channel settings').token_invalid
  if (tokenInvalid != null && typeof tokenInvalid !== 'boolean') throw new ChannexDataError('Channel token_invalid must be boolean or absent')
  return {
    id: channel.id, code, is_active: inventory.active, token_invalid: tokenInvalid == null ? null : Number(tokenInvalid),
    rate_plans: inventory.ratePlans.map(rate => ({ rate_plan_id: rate.rate_plan_id,
      ...(code === 'AirBNB' ? { listing_id: object(rate.settings, 'Airbnb mapping settings').listing_id ?? null } : {}) })),
  }
}

function connectionQuery(organizationId: string, channel: ReturnType<typeof observeChannel>, at: string): BatchQuery {
  const values = [Number(channel.is_active), channel.token_invalid, JSON.stringify(channel.rate_plans), at]
  if (channel.code === 'AirBNB') return { query: `UPDATE channex_connections SET is_active = ?, token_invalid = ?, rate_plans = ?, checked_at = ?
    WHERE organization_id = ? AND channel_id = ? AND channel = 'AirBNB' AND (checked_at IS NULL OR checked_at <= ?)`, params: [...values, organizationId, channel.id, at] }
  return {
    query: `INSERT INTO channex_connections (id, organization_id, channel_id, channel, status, connected_at, is_active, token_invalid, rate_plans, checked_at)
      VALUES (?, ?, ?, ?, 'connected', ?, ?, ?, ?, ?)
      ON CONFLICT(channel_id) WHERE channel_id IS NOT NULL DO UPDATE SET
      is_active = excluded.is_active, token_invalid = excluded.token_invalid, rate_plans = excluded.rate_plans, checked_at = excluded.checked_at
      WHERE channex_connections.organization_id = excluded.organization_id AND channex_connections.channel = excluded.channel
      AND (channex_connections.checked_at IS NULL OR channex_connections.checked_at <= excluded.checked_at)`,
    params: [crypto.randomUUID(), organizationId, channel.id, channel.code, at, ...values],
  }
}

/** Once the host connects a property, losing its rate mapping must leave the channel visible. */
export function hostedObservationQueries(home: Pick<Inventory, 'organization_id' | 'product_id' | 'property_id' | 'rate_plan_id'>, channels: Resource[], at: string): BatchQuery[] {
  const hosted = channels.map(observeChannel).filter(channel => channel.code !== 'AirBNB')
  return [...hosted.map(channel => connectionQuery(home.organization_id, channel, at)), {
    query: `UPDATE product_channel_mappings SET hosted_channel_ids = (
      SELECT json_group_array(id) FROM (SELECT value AS id FROM json_each(hosted_channel_ids) UNION
        SELECT c.channel_id FROM channex_connections c WHERE c.organization_id = product_channel_mappings.organization_id
          AND c.channel_id IN (SELECT value FROM json_each(?)))
      ) WHERE organization_id = ? AND product_id = ? AND provider = 'channex' AND property_id = ?`,
    params: [JSON.stringify(hosted.filter(channel => channel.rate_plans.some(rate => rate.rate_plan_id === home.rate_plan_id)).map(channel => channel.id)), home.organization_id, home.product_id, home.property_id],
  }]
}

async function refreshProperty(env: CloudflareEnv, home: Inventory, at: string, event?: { kind: ChannelEvent; channelId: string | null; listingId: string | null; error: string | null; at: string }) {
  const listings = JSON.parse(home.airbnb) as Listing[]
  const hosted = JSON.parse(home.hosted) as Array<{ channel_id: string }>
  const negative = event && (event.kind === 'disconnect_channel' || event.kind === 'deactivate_channel') ? event.channelId : null
  const channels = (await propertyChannels(env, home.property_id)).filter(channel => channel.id !== negative)
  const byId = new Map(channels.map(channel => [channel.id, observeChannel(channel)]))
  const missing = [...new Set([...listings, ...hosted].map(row => row.channel_id))].filter(id => !byId.has(id))
  const queries = hostedObservationQueries(home, channels, at)
  for (const id of missing) {
    if (id === negative) continue
    try {
      const channel = await channexGet(channexAccount(env, id), `/channels/${encodeURIComponent(id)}`, 'channel')
      if (channel.id !== id) throw new ChannexDataError('Channex returned a different connection')
      const observed = observeChannel(channel)
      byId.set(id, observed)
      if (observed.code !== 'AirBNB') queries.push(connectionQuery(home.organization_id, observed, at))
    } catch (error) {
      if (!(error instanceof ChannexError) || error.providerStatus !== 404) throw error
      queries.push({ query: `UPDATE channex_connections SET is_active = 0, rate_plans = '[]', checked_at = ?
        WHERE organization_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`, params: [at, home.organization_id, id, at] })
    }
  }
  queries.push(...[...byId.values()].filter(channel => channel.code === 'AirBNB').map(channel => connectionQuery(home.organization_id, channel, at)))

  if (event && negative) {
    // The event is a negative observation, including when the provider's channel no longer exists.
    queries.push({ query: `UPDATE channex_connections SET is_active = 0, checked_at = ?
      WHERE organization_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
    params: [event.at, home.organization_id, negative, event.at] })
  }
  if (event?.channelId && event.error) queries.push({ query: `UPDATE channex_connections SET last_sync_error = ?, last_sync_error_at = ?
    WHERE organization_id = ? AND channel_id = ? AND (last_sync_error_at IS NULL OR last_sync_error_at <= ?)`,
  params: [event.error, event.at, home.organization_id, event.channelId, event.at] })

  const outcomes = await Promise.allSettled(listings.map(async listing => {
    const account = byId.get(listing.channel_id)
    if (event?.kind === 'disconnect_listing' && event.listingId === listing.listing_id) {
      return airbnbObservationQuery(home.organization_id, listing, { has_availability: false, synchronization_category: null }, event.at)
    }
    if (listing.channel_id === negative) return airbnbObservationQuery(home.organization_id, listing, null, event!.at)
    if (!account?.is_active || account.token_invalid !== 0 ||
      !account.rate_plans.some(rate => rate.listing_id === listing.listing_id && rate.rate_plan_id === home.rate_plan_id)) {
      return airbnbObservationQuery(home.organization_id, listing, null, at)
    }
    return airbnbObservationQuery(home.organization_id, listing, await airbnbListingObservation(env, listing.channel_id, listing.listing_id), at)
  }))
  const errors: unknown[] = []
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') queries.push(outcome.value)
    else {
      // An unread listing has no observation: its dot is red and the next wake reads it again.
      queries.push({ query: `UPDATE product_airbnb_listings SET has_availability = NULL, synchronization_category = NULL, checked_at = NULL
        WHERE organization_id = ? AND listing_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
      params: [home.organization_id, listings[index]!.listing_id, listings[index]!.channel_id, at] })
      errors.push(outcome.reason)
    }
  })
  return { queries, errors }
}

export async function observeDailyChannels(env: CloudflareEnv, organizationId: string, now: number, failures: unknown[]) {
  const rows = await queryAll<Inventory>(env.DB, `SELECT ${inventoryColumns} ${inventoryFrom}
    WHERE m.organization_id = ? AND ${observedMappingSql('m')}`, [organizationId])
  const at = new Date(now).toISOString()
  let next = Infinity
  for (const row of rows) {
    const today = localDateAt(new Date(now), row.timezone)
    next = Math.min(next, localDateTimeToInstant(addLocalDays(today, 1), '00:00', row.timezone, 'compatible').getTime())
    const checks = [...JSON.parse(row.airbnb), ...JSON.parse(row.hosted)] as Array<{ checked_at: string | null }>
    // A mapping with nothing discovered yet is read again: an empty set is not a completed check.
    if (row.hosted_channel_ids !== null && checks.length && checks.every(check => check.checked_at && localDateAt(new Date(check.checked_at), row.timezone) >= today)) continue
    try {
      const observation = await refreshProperty(env, row, at)
      await executeBatch(env.DB, observation.queries, { operation: 'Record channel observations' })
      failures.push(...observation.errors)
      await publishBusinessInvalidation(env, organizationId)
    } catch (error) {
      failures.push(error)
    }
  }
  return next
}

export async function recordChannelWebhook(env: CloudflareEnv, kind: ChannelEvent, propertyId: unknown, payload: unknown, timestamp: unknown, now: Date) {
  if (typeof propertyId !== 'string' || !propertyId || typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) {
    throw new HTTPError({ statusCode: 400, message: 'The channel update is missing its property or time.' })
  }
  const row = await queryFirst<Inventory>(env.DB, `SELECT ${inventoryColumns} ${inventoryFrom}
    WHERE m.provider = 'channex' AND m.property_id = ?`, [propertyId])
  if (!row) return { status: 'ignored', reason: 'unmapped_property' }
  const fields = object(payload, 'Channel event')
  const channelId = typeof fields.channel_id === 'string' ? fields.channel_id : null
  const listingId = typeof fields.listing_id === 'string' ? fields.listing_id : null
  const errorType = typeof fields.error_type === 'string' && /^[a-z_]+$/i.test(fields.error_type) ? fields.error_type : null
  const eventAt = new Date(Math.min(now.getTime(), Date.parse(timestamp))).toISOString()
  const error = ['sync_error', 'rate_error', 'booking_unmapped_room', 'booking_unmapped_rate'].includes(kind) ? errorType ?? kind : null
  const observation = await refreshProperty(env, row, now.toISOString(), { kind, channelId, listingId, error, at: eventAt })
  const audit = organizationEventQuery({
    organizationId: row.organization_id, eventType: 'stay.channel_observed', entityType: 'product', entityId: row.product_id,
    metadata: { event: kind, channel_id: channelId, listing_id: listingId, timestamp: eventAt, error_type: errorType },
    dedupeKey: JSON.stringify(['channex', propertyId, kind, new Date(Date.parse(timestamp)).toISOString(), channelId, listingId, [fields.channel_event_id, fields.booking_revision_id].find(id => typeof id === 'string') ?? null]),
  })
  await executeBatch(env.DB, [...observation.queries, { ...audit, query: audit.query + ' ON CONFLICT(dedupe_key) DO NOTHING' }], { operation: 'Apply Channex channel event' })
  await publishBusinessInvalidation(env, row.organization_id)
  if (observation.errors.length) throw new AggregateError(observation.errors, 'Could not observe every Airbnb listing')
  return { status: 'recorded' }
}
