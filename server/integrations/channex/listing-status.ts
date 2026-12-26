import type { StayChannel } from '~/shared/stay-channels'
import { CHANNEX_ADAPTERS } from './client'

/**
 * The published, active, located home `p` with stay settings `c` of a business whose website is live, as one predicate a write can repeat:
 * where a guest can book it on the website.
 */
export const PUBLIC_STAY_SQL = `p.kind = 'stay' AND p.active = 1
  AND EXISTS (SELECT 1 FROM organization site WHERE site.id = p.organization_id AND site.status = 'active')
  AND EXISTS (SELECT 1 FROM product_publications pub WHERE pub.organization_id = p.organization_id AND pub.product_id = p.id AND pub.published = 1)
  AND EXISTS (SELECT 1 FROM product_locations pl JOIN business_locations l ON l.organization_id = pl.organization_id AND l.id = pl.location_id AND l.status = 'active'
    WHERE pl.organization_id = c.organization_id AND pl.product_id = c.product_id AND pl.location_id = c.location_id AND pl.active = 1 AND pl.published = 1)`

type Status = 'listed' | 'unlisted' | 'in_progress'
type Channel = { channel: StayChannel | 'website'; status: Status }

export interface ListingStatus {
  status: 'listed' | 'unlisted'
  tone: 'success' | 'error' | 'warning'
  channels: Channel[]
}

interface ChannelRow {
  channel: string
  channel_checked_at: string | null
  is_active: number | null
  token_invalid: number | null
  not_found: number
  mapped: number
  installing: number
  checked_at: string | null
  has_availability: number | null
  synchronization_category: string | null
}

/**
 * The stored observations of every channel the home is on, for listingStatus: each Airbnb listing with its connection,
 * and each other channel Channex reported on the home's property. A channel Channex never reported has no row.
 */
export function homeListingChannelsSql(organization: string, product: string) {
  const hostedMapped = "EXISTS (SELECT 1 FROM json_each(h.value -> '$.rate_plan_ids') r WHERE r.value = m.rate_plan_id)"
  return `(SELECT json_object(
    'channels', json((SELECT json_group_array(json_object('channel', t.channel, 'is_active', t.is_active, 'token_invalid', t.token_invalid,
      'channel_checked_at', t.channel_checked_at, 'not_found', t.not_found, 'mapped', t.mapped, 'installing', t.installing, 'checked_at', t.checked_at,
      'has_availability', t.has_availability, 'synchronization_category', t.synchronization_category))
      FROM (
        SELECT 'AirBNB' AS channel, c.is_active, c.token_invalid, c.checked_at AS channel_checked_at, c.not_found_at IS NOT NULL AS not_found,
          EXISTS (SELECT 1 FROM json_each(c.rate_plans) r WHERE r.value ->> '$.rate_plan_id' = m.rate_plan_id AND r.value ->> '$.listing_id' = a.listing_id) AS mapped,
          EXISTS (SELECT 1 FROM airbnb_sync_jobs j WHERE j.organization_id = a.organization_id AND j.listing_id = a.listing_id
            AND j.action = 'sync' AND j.state = 'pending' AND (a.import_stage <> 'complete' OR a.enabled = 0)) AS installing,
          a.checked_at, a.has_availability, a.synchronization_category, a.listing_id AS sort
        FROM product_airbnb_listings a LEFT JOIN channex_connections c ON c.organization_id = a.organization_id AND c.channel_id = a.channel_id
        WHERE a.organization_id = m.organization_id AND a.product_id = m.product_id
          AND (a.import_stage <> 'draft' OR EXISTS (SELECT 1 FROM airbnb_sync_jobs j WHERE j.organization_id = a.organization_id
            AND j.listing_id = a.listing_id AND j.action = 'sync' AND j.state = 'pending'))
        UNION ALL
        SELECT h.value ->> '$.channel', h.value ->> '$.is_active', h.value ->> '$.token_invalid', h.value ->> '$.checked_at', h.value ->> '$.not_found_at' IS NOT NULL,
          ${hostedMapped}, 0, NULL, NULL, NULL, h.value ->> '$.channel_id'
        FROM json_each(m.hosted_channels) h
        ORDER BY channel, sort
      ) t)),
    'unknown', m.enabled = 1 AND m.hosted_channels IS NULL
      AND NOT EXISTS (SELECT 1 FROM product_airbnb_listings a WHERE a.organization_id = m.organization_id AND a.product_id = m.product_id AND a.enabled = 1)
    ) FROM product_channel_mappings m WHERE m.organization_id = ${organization} AND m.product_id = ${product} AND m.provider = 'channex')`
}

/**
 * `website` is whether a guest can book the offering on the website (a home's is PUBLIC_STAY_SQL); `observations` is a home's homeListingChannelsSql, and null for an offering sold nowhere else.
 * A pure read of what is stored: nothing here depends on the time of day.
 */
export function listingStatus(website: boolean, observations: string | null): ListingStatus {
  const stored = observations === null ? { channels: [], unknown: 0 } : JSON.parse(observations) as { channels: ChannelRow[]; unknown: number }
  const groups = Map.groupBy(stored.channels, row => row.channel)
  const channels: Channel[] = [{ channel: 'website', status: website ? 'listed' : 'unlisted' }]
  for (const [code, rows] of groups) {
    const channel = CHANNEX_ADAPTERS[code as keyof typeof CHANNEX_ADAPTERS]
    if (!channel) throw new Error(`Stored channel ${code} is not one Blawby takes bookings from`)
    const states = rows.map((row): Status => {
      if (row.not_found) return 'unlisted'
      if (row.installing) return 'in_progress'
      if (row.is_active !== 1 || row.token_invalid === 1 || !row.mapped) return 'unlisted'
      // Airbnb is green only on its own word: a valid token, the listing available and every part synced.
      if (channel === 'airbnb' && (row.token_invalid !== 0 || row.has_availability !== 1 || row.synchronization_category !== 'sync_all')) return 'unlisted'
      return 'listed'
    })
    channels.push({ channel, status: states.includes('unlisted') ? 'unlisted' : states.includes('in_progress') ? 'in_progress' : 'listed' })
  }
  // An enabled mapping with nothing Channex has reported since is synced to a channel no stored row names: Listed would be a guess.
  const tone = stored.unknown || channels.some(row => row.status === 'unlisted') ? 'error'
    : channels.some(row => row.status === 'in_progress') ? 'warning' : 'success'
  return { status: tone === 'success' ? 'listed' : 'unlisted', tone, channels }
}
