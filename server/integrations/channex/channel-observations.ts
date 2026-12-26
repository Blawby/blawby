import { HTTPError } from 'nitro'
import { executeBatch, presentProductSql, queryFirst, type BatchQuery } from '~/server/db'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import type { CloudflareEnv } from '~/server/utils/auth'
import { airbnbListingObservation } from './airbnb-listing'
import { CHANNEX_ADAPTERS, channexAccount, ChannexError, channelInventory, channexGet } from './client'
import { ChannexDataError, object, string, type Resource } from './data'

/**
 * What Channex reports about the channels a home is on, stored as it reported it:
 * an Airbnb connection's `is_active`, `settings.token_invalid` and mapped
 * `rate_plans` on channex_connections, each Airbnb listing's `has_availability`
 * and `synchronization_category`, and the other channels of the home's property
 * on product_channel_mappings.hosted_channels. A 404 is stored as `not_found_at`.
 * Written only by Channex's channel webhooks and by its answers to what the host does (connect, activate, list, set up Vrbo);
 * nothing re-reads them on a schedule. listing-status.ts turns these into Listed or Unlisted.
 */

type Home = { organization_id: string; product_id: string; property_id: string; rate_plan_id: string }
type Listing = { listing_id: string; channel_id: string }
type Observed = ReturnType<typeof observeChannel>
type Read = Observed | { channel_id: string; not_found: true }

const inventoryFrom = `FROM product_channel_mappings m
  JOIN products p ON p.organization_id = m.organization_id AND p.id = m.product_id AND ${presentProductSql('p')}`

export function airbnbObservationQuery(organizationId: string, listing: Pick<Listing, 'listing_id' | 'channel_id'>,
  observation: Awaited<ReturnType<typeof airbnbListingObservation>>, at: string): BatchQuery {
  return { query: `UPDATE product_airbnb_listings SET has_availability = ?, synchronization_category = ?, checked_at = ?
    WHERE organization_id = ? AND listing_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
  params: [Number(observation.has_availability), observation.synchronization_category, at, organizationId, listing.listing_id, listing.channel_id, at] }
}

function observeChannel(channel: Resource) {
  const inventory = channelInventory(channel)
  const code = string(channel.attributes.channel, 'Channel adapter')
  // Channex sends settings.token_invalid on Airbnb channels; a channel it sends no settings for has no token to report.
  const settings = channel.attributes.settings
  const tokenInvalid = settings == null ? null : object(settings, 'Channel settings').token_invalid
  if (tokenInvalid != null && typeof tokenInvalid !== 'boolean') throw new ChannexDataError('Channel token_invalid must be boolean or absent')
  return {
    channel_id: channel.id, channel: code, properties: inventory.properties, is_active: inventory.active, token_invalid: tokenInvalid ?? null,
    rate_plans: inventory.ratePlans.map(rate => ({ rate_plan_id: rate.rate_plan_id,
      ...(code === 'AirBNB' ? { listing_id: object(rate.settings, 'Airbnb mapping settings').listing_id ?? null } : {}) })),
  }
}

/** `account` names the Channex account by the resource the caller knows: the webhook's property, or the channel itself. */
async function readChannel(env: CloudflareEnv, channelId: string, account = channelId): Promise<Read> {
  try {
    const channel = await channexGet(channexAccount(env, account), `/channels/${encodeURIComponent(channelId)}`, 'channel')
    if (channel.id !== channelId) throw new ChannexDataError('Channex returned a different channel')
    return observeChannel(channel)
  } catch (error) {
    if (error instanceof ChannexError && error.providerStatus === 404) return { channel_id: channelId, not_found: true }
    throw error
  }
}

/** Merges into, or with `append` adds, one entry of a home's hosted channels, unless a later read is already stored. */
function hostedEntryQuery(home: Pick<Home, 'organization_id' | 'product_id'>, channelId: string, entry: Record<string, unknown>, at: string, append: boolean): BatchQuery {
  const list = "COALESCE(hosted_channels, '[]')"
  return {
    query: `UPDATE product_channel_mappings SET hosted_channels = (SELECT json_group_array(json(value)) FROM (
        SELECT CASE WHEN e.value ->> '$.channel_id' = ? AND COALESCE(e.value ->> '$.checked_at', '') <= ? THEN json_patch(e.value, ?) ELSE e.value END AS value
          FROM json_each(${list}) e
        ${append ? `UNION ALL SELECT ? WHERE NOT EXISTS (SELECT 1 FROM json_each(${list}) e WHERE e.value ->> '$.channel_id' = ?)` : ''}))
      WHERE organization_id = ? AND product_id = ? AND provider = 'channex'`,
    params: [channelId, at, JSON.stringify(entry), ...(append ? [JSON.stringify(entry), channelId] : []), home.organization_id, home.product_id],
  }
}

function airbnbConnectionQuery(organizationId: string, read: Observed, at: string): BatchQuery {
  return {
    query: `UPDATE channex_connections SET is_active = ?, token_invalid = ?, rate_plans = ?, checked_at = ?, not_found_at = NULL
      WHERE organization_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
    params: [Number(read.is_active), read.token_invalid === null ? null : Number(read.token_invalid), JSON.stringify(read.rate_plans), at, organizationId, read.channel_id, at],
  }
}

/** The host connected an Airbnb account: the channel as Channex answered it. */
export function connectedChannelQuery(organizationId: string, channel: Resource, at: string): BatchQuery {
  return airbnbConnectionQuery(organizationId, observeChannel(channel), at)
}

/** The host activated an imported listing: its channel as Channex answers after activation, and what Airbnb then says of the listing. */
export async function activatedListingQueries(env: CloudflareEnv, home: Home, listing: Listing, channel: Resource, at: string): Promise<BatchQuery[]> {
  const reads = [observeChannel(channel)]
  const read = await listingQueries(env, home, [listing], reads)
  if (read.errors.length) throw new AggregateError(read.errors, 'Could not read the activated Airbnb listing')
  return [...channelQueries(home, reads, at), ...read.queries]
}

/** The writes for channels as Channex reported them at `at`. A hosted channel is added only when Channex reports it on the home's property and Blawby takes its bookings. */
function channelQueries(home: Home, reads: Read[], at: string): BatchQuery[] {
  return reads.flatMap((read): BatchQuery[] => {
    if ('not_found' in read) return [
      { query: `UPDATE channex_connections SET not_found_at = ?, checked_at = ? WHERE organization_id = ? AND channel_id = ? AND (checked_at IS NULL OR checked_at <= ?)`,
        params: [at, at, home.organization_id, read.channel_id, at] },
      hostedEntryQuery(home, read.channel_id, { not_found_at: at, checked_at: at }, at, false),
    ]
    if (read.channel === 'AirBNB') return [airbnbConnectionQuery(home.organization_id, read, at)]
    // A channel Blawby takes no bookings from is not one the home is supposed to be on.
    if (!(read.channel in CHANNEX_ADAPTERS)) return []
    return [hostedEntryQuery(home, read.channel_id, { channel_id: read.channel_id, channel: read.channel, is_active: read.is_active, token_invalid: read.token_invalid,
      rate_plan_ids: read.rate_plans.map(rate => rate.rate_plan_id), checked_at: at, not_found_at: null }, at, read.properties.includes(home.property_id))]
  })
}

/** Reads, for each listing whose connection Channex reports live and mapped to it, what Airbnb says of it; a failed read writes nothing and is reported. */
async function listingQueries(env: CloudflareEnv, home: Home, listings: Listing[], reads: Read[]) {
  const live = listings.filter(listing => reads.some(read => !('not_found' in read) && read.channel_id === listing.channel_id && read.is_active
    && read.token_invalid === false && read.rate_plans.some(rate => rate.listing_id === listing.listing_id && rate.rate_plan_id === home.rate_plan_id)))
  const outcomes = await Promise.allSettled(live.map(async listing => {
    const at = new Date().toISOString()
    return airbnbObservationQuery(home.organization_id, listing, await airbnbListingObservation(env, listing.channel_id, listing.listing_id), at)
  }))
  return { queries: outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? [outcome.value] : []),
    errors: outcomes.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : []) }
}

/**
 * A hosted channel's setup finished: the property's channels as Channex now reports them (of `code` only, when the read was filtered
 * to it), and each stored channel of that scope the list leaves out read on its own, so a removed one is stored as Channex now answers.
 */
export async function hostedChannelQueries(env: CloudflareEnv, home: Home, channels: Resource[], stored: string | null, at: string, code?: string): Promise<BatchQuery[]> {
  const reads: Read[] = channels.map(observeChannel).filter(read => read.channel !== 'AirBNB')
  const absent = (JSON.parse(stored ?? '[]') as Array<{ channel_id: string; channel: string }>)
    .filter(entry => (!code || entry.channel === code) && !reads.some(read => read.channel_id === entry.channel_id))
  for (const entry of absent) reads.push(await readChannel(env, entry.channel_id, home.property_id))
  return channelQueries(home, reads, at)
}

/** The host acted on an Airbnb listing: its channel as Channex answers now. */
export function answeredChannelQueries(home: Home, channel: Resource, at: string): BatchQuery[] {
  return channelQueries(home, [observeChannel(channel)], at)
}

/**
 * A Channex channel event (activate_channel, deactivate_channel, channel_removal_warning, each documented with `channel_id`):
 * that channel, read again, is stored. What can never succeed answers 4xx, which Channex does not retry (it retries 5xx only).
 */
export async function recordChannelWebhook(env: CloudflareEnv, propertyId: unknown, payload: unknown) {
  if (typeof propertyId !== 'string' || !propertyId) throw new HTTPError({ statusCode: 400, message: 'The channel update names no property.' })
  const row = await queryFirst<Home>(env.DB, `SELECT m.organization_id, m.product_id, m.property_id, m.rate_plan_id ${inventoryFrom}
    WHERE m.provider = 'channex' AND m.property_id = ?`, [propertyId])
  if (!row) return { status: 'ignored', reason: 'unmapped_property' }
  const channelId = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>).channel_id : undefined
  if (typeof channelId !== 'string' || !channelId) throw new HTTPError({ statusCode: 400, message: 'The channel update names no channel.' })
  const at = new Date().toISOString()
  const read = await readChannel(env, channelId, propertyId).catch((error: unknown) => {
    // A channel Channex describes in a shape we cannot read fails the same way on every retry.
    if (error instanceof ChannexDataError) throw new HTTPError({ statusCode: 422, message: error.message })
    throw error
  })
  await executeBatch(env.DB, channelQueries(row, [read], at), { operation: 'Apply Channex channel event' })
  await publishBusinessInvalidation(env, row.organization_id)
  return { status: 'recorded' }
}
