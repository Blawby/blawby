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

/**
 * What Channex reports about the channels a home is on, stored as it reported it:
 * an Airbnb connection's `is_active`, `settings.token_invalid` and mapped
 * `rate_plans` on channex_connections, each Airbnb listing's `has_availability`
 * and `synchronization_category`, and the other channels of the home's property
 * on product_channel_mappings.hosted_channels. A 404 is stored as `not_found_at`.
 * listing-status.ts turns these into Listed or Unlisted.
 */

type ChannelEvent = typeof CHANNEL_WEBHOOK_EVENTS[number]
type Home = { organization_id: string; product_id: string; property_id: string; rate_plan_id: string }
interface Inventory extends Home {
  timezone: string
  hosted_channels: string | null
  airbnb: string
}
type Listing = { listing_id: string; channel_id: string; checked_at: string | null; connection_checked_at: string | null; live: number }
type Observed = ReturnType<typeof observeChannel>
type Read = Observed | { channel_id: string; not_found: true }

const inventoryColumns = `m.organization_id, m.product_id, m.property_id, m.rate_plan_id, m.hosted_channels, place.timezone,
  (SELECT json_group_array(json_object('listing_id', l.listing_id, 'channel_id', l.channel_id, 'checked_at', l.checked_at, 'connection_checked_at', c.checked_at,
      'live', c.is_active = 1 AND c.token_invalid = 0 AND c.not_found_at IS NULL AND EXISTS (SELECT 1 FROM json_each(c.rate_plans) r
        WHERE r.value ->> '$.rate_plan_id' = m.rate_plan_id AND r.value ->> '$.listing_id' = l.listing_id)))
    FROM product_airbnb_listings l LEFT JOIN channex_connections c ON c.organization_id = l.organization_id AND c.channel_id = l.channel_id
    WHERE l.organization_id = m.organization_id AND l.product_id = m.product_id AND l.enabled = 1) AS airbnb`
const inventoryFrom = `FROM product_channel_mappings m
  JOIN products p ON p.organization_id = m.organization_id AND p.id = m.product_id AND ${presentProductSql('p')}
  JOIN product_stay_configs h ON h.organization_id = m.organization_id AND h.product_id = m.product_id
  JOIN business_locations place ON place.organization_id = h.organization_id AND place.id = h.location_id`

/** A Channex mapping the daily check reads: not yet read once, syncing, or carrying channels Channex reported. */
export const observedMappingSql = (m: string) => `${m}.provider = 'channex' AND ${m}.property_id IS NOT NULL AND ${m}.rate_plan_id IS NOT NULL
  AND (${m}.hosted_channels IS NULL OR ${m}.enabled = 1 OR json_array_length(${m}.hosted_channels) > 0)`

export function airbnbObservationQuery(organizationId: string, listing: Pick<Listing, 'listing_id' | 'channel_id'>,
  observation: Awaited<ReturnType<typeof airbnbListingObservation>>, at: string): BatchQuery {
  return { query: `UPDATE product_airbnb_listings SET has_availability = ?, synchronization_category = ?, checked_at = ?
    WHERE organization_id = ? AND listing_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
  params: [Number(observation.has_availability), observation.synchronization_category, at, organizationId, listing.listing_id, listing.channel_id, at] }
}

function observeChannel(channel: Resource) {
  const inventory = channelInventory(channel)
  const code = string(channel.attributes.channel, 'Channel adapter')
  const tokenInvalid = object(channel.attributes.settings, 'Channel settings').token_invalid
  if (tokenInvalid != null && typeof tokenInvalid !== 'boolean') throw new ChannexDataError('Channel token_invalid must be boolean or absent')
  return {
    channel_id: channel.id, channel: code, properties: inventory.properties, is_active: inventory.active, token_invalid: tokenInvalid ?? null,
    rate_plans: inventory.ratePlans.map(rate => ({ rate_plan_id: rate.rate_plan_id,
      ...(code === 'AirBNB' ? { listing_id: object(rate.settings, 'Airbnb mapping settings').listing_id ?? null } : {}) })),
  }
}

async function readChannel(env: CloudflareEnv, channelId: string): Promise<Read> {
  try {
    const channel = await channexGet(channexAccount(env, channelId), `/channels/${encodeURIComponent(channelId)}`, 'channel')
    if (channel.id !== channelId) throw new ChannexDataError('Channex returned a different channel')
    return observeChannel(channel)
  } catch (error) {
    if (error instanceof ChannexError && error.providerStatus === 404) return { channel_id: channelId, not_found: true }
    throw error
  }
}

/** Merges into, or with `append` adds, one entry of a home's hosted channels; with `at`, unless a later read is already stored. */
function hostedEntryQuery(home: Pick<Home, 'organization_id' | 'product_id'>, channelId: string, entry: Record<string, unknown>, at: string | null, append: boolean): BatchQuery {
  const list = "COALESCE(hosted_channels, '[]')"
  return {
    query: `UPDATE product_channel_mappings SET hosted_channels = (SELECT json_group_array(json(value)) FROM (
        SELECT CASE WHEN e.value ->> '$.channel_id' = ? AND (? IS NULL OR COALESCE(e.value ->> '$.checked_at', '') <= ?) THEN json_patch(e.value, ?) ELSE e.value END AS value
          FROM json_each(${list}) e
        ${append ? `UNION ALL SELECT ? WHERE NOT EXISTS (SELECT 1 FROM json_each(${list}) e WHERE e.value ->> '$.channel_id' = ?)` : ''}))
      WHERE organization_id = ? AND product_id = ? AND provider = 'channex'`,
    params: [channelId, at, at, JSON.stringify(entry), ...(append ? [JSON.stringify(entry), channelId] : []), home.organization_id, home.product_id],
  }
}

/** The writes for channels as Channex reported them at `at`. A hosted channel is added only when Channex reports it on the home's property. */
function channelQueries(home: Home, reads: Read[], at: string): BatchQuery[] {
  return reads.flatMap((read): BatchQuery[] => {
    if ('not_found' in read) return [
      { query: `UPDATE channex_connections SET not_found_at = ?, checked_at = ? WHERE organization_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
        params: [at, at, home.organization_id, read.channel_id, at] },
      hostedEntryQuery(home, read.channel_id, { not_found_at: at, checked_at: at }, at, false),
    ]
    if (read.channel === 'AirBNB') return [{
      query: `UPDATE channex_connections SET is_active = ?, token_invalid = ?, rate_plans = ?, checked_at = ?, not_found_at = NULL
        WHERE organization_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
      params: [Number(read.is_active), read.token_invalid === null ? null : Number(read.token_invalid), JSON.stringify(read.rate_plans), at, home.organization_id, read.channel_id, at],
    }]
    return [hostedEntryQuery(home, read.channel_id, { channel_id: read.channel_id, channel: read.channel, is_active: read.is_active, token_invalid: read.token_invalid,
      rate_plan_ids: read.rate_plans.map(rate => rate.rate_plan_id), checked_at: at, not_found_at: null }, at, read.properties.includes(home.property_id))]
  })
}

/** The home's property as Channex lists its channels, with any stored channel the list leaves out read on its own. */
async function readProperty(env: CloudflareEnv, home: Home, stored: string[]): Promise<Read[]> {
  const reads: Read[] = (await propertyChannels(env, home.property_id)).map(observeChannel)
  for (const id of new Set(stored)) if (!reads.some(read => read.channel_id === id)) reads.push(await readChannel(env, id))
  return reads
}

function storedChannels(home: Inventory) {
  const listings = JSON.parse(home.airbnb) as Listing[]
  const hosted = (JSON.parse(home.hosted_channels ?? '[]') as Array<{ channel_id: string; checked_at: string | null }>)
  return { listings, hosted }
}

/** Reads, for each listing whose connection Channex reports live and mapped to it, what Airbnb says of it; a failed read writes nothing and is reported. */
async function listingQueries(env: CloudflareEnv, home: Home, listings: Array<Pick<Listing, 'listing_id' | 'channel_id'>>, reads: Read[]) {
  const live = listings.filter(listing => reads.some(read => !('not_found' in read) && read.channel_id === listing.channel_id && read.is_active
    && read.token_invalid === false && read.rate_plans.some(rate => rate.listing_id === listing.listing_id && rate.rate_plan_id === home.rate_plan_id)))
  const outcomes = await Promise.allSettled(live.map(async listing => {
    const at = new Date().toISOString()
    return airbnbObservationQuery(home.organization_id, listing, await airbnbListingObservation(env, listing.channel_id, listing.listing_id), at)
  }))
  return { queries: outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? [outcome.value] : []),
    errors: outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []) }
}

/** Once a home-local day, every channel the home is on: what no webhook reports (an invalid token, Airbnb's own availability) is read here. */
export async function observeDailyChannels(env: CloudflareEnv, organizationId: string, now: number, failures: unknown[]) {
  const rows = await queryAll<Inventory>(env.DB, `SELECT ${inventoryColumns} ${inventoryFrom}
    WHERE m.organization_id = ? AND ${observedMappingSql('m')}`, [organizationId])
  let next = Infinity
  for (const row of rows) {
    const today = localDateAt(new Date(now), row.timezone)
    next = Math.min(next, localDateTimeToInstant(addLocalDays(today, 1), '00:00', row.timezone, 'compatible').getTime())
    const { listings, hosted } = storedChannels(row)
    const checkedToday = (at: string | null) => Boolean(at && localDateAt(new Date(at), row.timezone) >= today)
    // A listing on a live connection counts as read when Airbnb was read for it; on any other connection, when that connection was read.
    if (row.hosted_channels !== null && hosted.every(entry => checkedToday(entry.checked_at))
      && listings.every(listing => checkedToday(listing.live ? listing.checked_at : listing.connection_checked_at))) continue
    try {
      const at = new Date().toISOString()
      const reads = await readProperty(env, row, [...listings.map(listing => listing.channel_id), ...hosted.map(entry => entry.channel_id)])
      const read = await listingQueries(env, row, listings, reads)
      await executeBatch(env.DB, [{ query: "UPDATE product_channel_mappings SET hosted_channels = COALESCE(hosted_channels, '[]') WHERE organization_id = ? AND product_id = ? AND provider = 'channex'",
        params: [row.organization_id, row.product_id] }, ...channelQueries(row, reads, at), ...read.queries], { operation: 'Record channel observations' })
      failures.push(...read.errors)
      await publishBusinessInvalidation(env, organizationId)
    } catch (error) {
      failures.push(error)
    }
  }
  return next
}

/** A hosted channel's setup finished: the property's channels as Channex now reports them. */
export function hostedChannelQueries(home: Home, channels: Resource[], at: string): BatchQuery[] {
  return channelQueries(home, channels.map(observeChannel).filter(read => read.channel !== 'AirBNB'), at)
}

const SYNC_ERRORS: ReadonlyArray<ChannelEvent> = ['sync_error', 'sync_warning', 'rate_error']
// Channex documents no payload for these, so when one names no channel the property's channels are read (docs.channex.io webhook-collection).
const CHANNEL_CHANGES: ReadonlyArray<ChannelEvent> = ['new_channel', 'updated_channel', 'activate_channel', 'deactivate_channel', 'disconnect_channel', 'disconnect_listing', 'channel_removal_warning']

/**
 * A Channex channel event: the event's own channel (and, for disconnect_listing, its listing) is read and stored with
 * the event's receipt in one batch. Sync errors store the provider's `error_type`; booking and property events store the receipt alone.
 */
export async function recordChannelWebhook(env: CloudflareEnv, kind: ChannelEvent, propertyId: unknown, payload: unknown, timestamp: unknown) {
  if (typeof propertyId !== 'string' || !propertyId || typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) {
    throw new HTTPError({ statusCode: 400, message: 'The channel update is missing its property or time.' })
  }
  const row = await queryFirst<Inventory>(env.DB, `SELECT ${inventoryColumns} ${inventoryFrom}
    WHERE m.provider = 'channex' AND m.property_id = ?`, [propertyId])
  if (!row) return { status: 'ignored', reason: 'unmapped_property' }
  const fields = object(payload, 'Channel event')
  const channelId = typeof fields.channel_id === 'string' ? fields.channel_id : null
  const listingId = typeof fields.listing_id === 'string' ? fields.listing_id : null
  const errorType = typeof fields.error_type === 'string' ? fields.error_type : null
  const eventAt = new Date(Date.parse(timestamp)).toISOString()
  const queries: BatchQuery[] = []
  let errors: unknown[] = []
  if (SYNC_ERRORS.includes(kind) && channelId) {
    const error = errorType ?? kind
    queries.push({ query: `UPDATE channex_connections SET last_sync_error = ?, last_sync_error_at = ? WHERE organization_id = ? AND channel_id = ? AND (last_sync_error_at IS NULL OR last_sync_error_at <= ?)`,
      params: [error, eventAt, row.organization_id, channelId, eventAt] },
    hostedEntryQuery(row, channelId, { last_sync_error: error, last_sync_error_at: eventAt }, null, false))
  }
  if (CHANNEL_CHANGES.includes(kind)) {
    const at = new Date().toISOString()
    const { listings, hosted } = storedChannels(row)
    const reads = channelId ? [await readChannel(env, channelId)] : await readProperty(env, row, [...listings.map(listing => listing.channel_id), ...hosted.map(entry => entry.channel_id)])
    queries.push(...channelQueries(row, reads, at))
    if (kind === 'disconnect_listing' && listingId) {
      const read = await listingQueries(env, row, listings.filter(listing => listing.listing_id === listingId), reads)
      queries.push(...read.queries)
      errors = read.errors
    }
  }
  const audit = organizationEventQuery({
    organizationId: row.organization_id, eventType: 'stay.channel_observed', entityType: 'product', entityId: row.product_id,
    metadata: { event: kind, channel_id: channelId, listing_id: listingId, timestamp, error_type: errorType },
    dedupeKey: JSON.stringify(['channex', propertyId, kind, eventAt, channelId, listingId, [fields.channel_event_id, fields.live_feed_event_id, fields.booking_revision_id].find(id => typeof id === 'string') ?? null]),
  })
  await executeBatch(env.DB, [...queries, { ...audit, query: audit.query + ' ON CONFLICT(dedupe_key) DO NOTHING' }], { operation: 'Apply Channex channel event' })
  await publishBusinessInvalidation(env, row.organization_id)
  if (errors.length) throw new AggregateError(errors, 'Could not read the disconnected Airbnb listing')
  return { status: 'recorded' }
}
