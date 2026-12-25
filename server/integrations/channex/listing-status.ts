import { localDateAt } from '~/utils/timezone'

type Status = 'listed' | 'unlisted' | 'in_progress'
type Channel = { channel: string; status: Status }

export interface HomeListingStatus {
  status: 'listed' | 'unlisted'
  tone: 'success' | 'error' | 'warning'
  channels: Channel[]
}

interface ChannelRow {
  channel: string
  channel_checked_at: string | null
  is_active: number | null
  token_invalid: number | null
  mapped: number
  installing: number
  checked_at?: string | null
  has_availability?: number | null
  synchronization_category?: string | null
}

export function homeListingChannelsSql(organization: string, product: string) {
  return `(SELECT json_object(
    'channels', json((SELECT json_group_array(json_object(
      'channel', target.channel, 'is_active', connection.is_active, 'token_invalid', connection.token_invalid,
      'channel_checked_at', connection.checked_at, 'installing', target.installing, 'checked_at', target.checked_at,
      'has_availability', target.has_availability, 'synchronization_category', target.synchronization_category,
      'mapped', EXISTS (SELECT 1 FROM json_each(connection.rate_plans) rate
        WHERE rate.value ->> '$.rate_plan_id' = m.rate_plan_id
        AND (target.listing_id IS NULL OR rate.value ->> '$.listing_id' = target.listing_id))))
      FROM (
        SELECT a.channel_id, 'AirBNB' AS channel, a.listing_id, a.checked_at, a.has_availability, a.synchronization_category,
          EXISTS (SELECT 1 FROM airbnb_sync_jobs j WHERE j.organization_id = a.organization_id AND j.listing_id = a.listing_id
            AND j.action = 'sync' AND j.state = 'pending' AND (a.import_stage <> 'complete' OR a.enabled = 0)) AS installing
        FROM product_airbnb_listings a WHERE a.organization_id = m.organization_id AND a.product_id = m.product_id
          AND (a.import_stage <> 'draft' OR EXISTS (SELECT 1 FROM airbnb_sync_jobs j WHERE j.organization_id = a.organization_id
            AND j.listing_id = a.listing_id AND j.action = 'sync' AND j.state = 'pending'))
        UNION ALL
        SELECT hosted.value, c.channel, NULL, m.hosted_setup_at, NULL, NULL, m.hosted_setup_at IS NOT NULL AND
          NOT EXISTS (SELECT 1 FROM json_each(c.rate_plans) rate WHERE rate.value ->> '$.rate_plan_id' = m.rate_plan_id)
        FROM json_each(m.hosted_channel_ids) hosted
        JOIN channex_connections c ON c.channel_id = hosted.value AND c.organization_id = m.organization_id AND c.channel <> 'AirBNB'
        UNION ALL
        SELECT NULL, 'VRBO', NULL, m.hosted_setup_at, NULL, NULL, 1
        WHERE m.hosted_setup_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM json_each(m.hosted_channel_ids) hosted
          JOIN channex_connections c ON c.channel_id = hosted.value AND c.organization_id = m.organization_id WHERE c.channel = 'VRBO')
        ORDER BY channel, channel_id, listing_id
      ) target LEFT JOIN channex_connections connection ON connection.organization_id = m.organization_id AND connection.channel_id = target.channel_id)),
    'unknown', m.enabled = 1 AND NOT EXISTS (SELECT 1 FROM json_each(m.hosted_channel_ids))
      AND NOT EXISTS (SELECT 1 FROM product_airbnb_listings a WHERE a.organization_id = m.organization_id AND a.product_id = m.product_id AND a.enabled = 1)
    ) FROM product_channel_mappings m WHERE m.organization_id = ${organization} AND m.product_id = ${product} AND m.provider = 'channex')`
}

export function homeListingStatus(published: boolean, observations: string | null, timezone: string, now = new Date()): HomeListingStatus {
  const stored = observations === null ? { channels: [], unknown: 0 } : JSON.parse(observations) as { channels: ChannelRow[]; unknown: number }
  const today = localDateAt(now, timezone)
  const recent = (at: string | null | undefined) => Boolean(at && localDateAt(new Date(at), timezone) >= today)
  const groups = Map.groupBy(stored.channels, row => row.channel)
  const channels: Channel[] = [{ channel: 'website', status: published ? 'listed' : 'unlisted' }]
  for (const [channel, rows] of groups) {
    const states = rows.map((row): Status => {
      if (row.installing && (channel === 'AirBNB' || recent(row.checked_at))) return 'in_progress'
      if (row.is_active !== 1 || row.token_invalid === 1 || !row.mapped || !recent(row.channel_checked_at)) return 'unlisted'
      if (channel === 'AirBNB' && (row.token_invalid !== 0 || row.has_availability !== 1 ||
        row.synchronization_category !== 'sync_all' || !recent(row.checked_at))) return 'unlisted'
      return 'listed'
    })
    channels.push({ channel, status: states.includes('unlisted') ? 'unlisted' : states.includes('in_progress') ? 'in_progress' : 'listed' })
  }
  const tone = stored.unknown || channels.some(row => row.status === 'unlisted') ? 'error'
    : channels.some(row => row.status === 'in_progress') ? 'warning' : 'success'
  return { status: tone === 'success' ? 'listed' : 'unlisted', tone, channels }
}
