import { HTTPError } from 'nitro'
import { executeBatch, presentProductSql, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { ChannexConnection } from './channel-connection'
import { organizationFeaturesFromRow, organizationFeaturesQuery, staysRequired } from '~/server/utils/cms-capabilities'
import { channexRequest, VRBO_CHANNEL, VRBO_IFRAME_CHANNEL } from './client'
import { object, string } from './data'
import { hostedRatePlanMappedSql, unobservedEnabledHostedChannelSql } from './listing-status'

interface VrboHome {
  product_id: string
  property_id: string | null
  rate_plan_id: string | null
  name: string
  /** The home's own cover photo, which the host recognises it by. */
  image: string | null
  status: 'connected' | 'needs_review' | 'not_connected'
}

/** The workspace's homes and their recorded Vrbo status, in the caller's D1 batch. */
export function prepareVrboHomes(organization: { sql: string; params?: unknown[] }) {
  const params = organization.params ?? []
  return {
    queries: [organizationFeaturesQuery(organization.params?.length ? String(organization.params[0]) : { sql: organization.sql }), { query: `SELECT p.id AS product_id, p.name, m.property_id, m.rate_plan_id,
      (SELECT COALESCE(NULLIF(ma.thumbnail_url, ''), ma.public_url) FROM media_placements mp
        JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active' AND ma.kind = 'image'
        WHERE mp.organization_id = p.organization_id AND mp.owner_type = 'product' AND mp.owner_id = p.id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'
        ORDER BY CASE mp.slot WHEN 'image' THEN 0 ELSE 1 END, mp.sort_order LIMIT 1) AS image,
      CASE WHEN m.property_id IS NULL OR m.rate_plan_id IS NULL THEN 'not_connected'
        WHEN ${unobservedEnabledHostedChannelSql} THEN 'needs_review'
        ELSE (SELECT CASE max(CASE WHEN h.value ->> '$.is_active' = 1 AND ${hostedRatePlanMappedSql} THEN 2 ELSE 1 END)
          WHEN 2 THEN 'connected' WHEN 1 THEN 'needs_review' ELSE 'not_connected' END
          FROM json_each(m.hosted_channels) h
          WHERE h.value ->> '$.channel' = '${VRBO_CHANNEL}' AND h.value ->> '$.not_found_at' IS NULL)
      END AS status
    FROM product_stay_configs h
    JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
    LEFT JOIN product_channel_mappings m ON m.organization_id = h.organization_id AND m.product_id = h.product_id
      AND m.provider = 'channex' AND m.import_stage IN ('draft', 'complete')
    WHERE h.organization_id = ${organization.sql} AND ${presentProductSql('p')} ORDER BY p.name, p.id`, params }],
    read([features, homes]: D1Result[]): VrboHome[] {
      if (!organizationFeaturesFromRow(features!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0]).includes('stays')) {
        throw staysRequired()
      }
      return homes!.results as unknown as VrboHome[]
    },
  }
}

export async function vrboHomes(db: DbClient, organizationId: string) {
  const plan = prepareVrboHomes({ sql: '?', params: [organizationId] })
  const homes = plan.read(await executeBatch(db, plan.queries, { operation: 'Read Vrbo homes' }))
  return homes.map(({ product_id, name, image, status }) => ({ product_id, name, image, status }))
}

export async function startVrboSetup(db: DbClient, env: CloudflareEnv, organizationId: string, productId: string, actorId: string, username: string): Promise<{ url: string } | { preparing: true }> {
  const propertyId = await new ChannexConnection(db, env, organizationId, actorId).prepareHostedProperty(productId)
  if (propertyId === null) return { preparing: true }
  const url = env.CHANNEX_BASE_URL && URL.parse('/auth/exchange', env.CHANNEX_BASE_URL)
  if (!url || url.protocol !== 'https:') {
    throw new HTTPError({ statusCode: 502, message: 'Channex setup requires an HTTPS URL' })
  }
  const response = await channexRequest(env, '/auth/one_time_token', 'POST', {
    one_time_token: { property_id: propertyId, username },
  })
  const token = string(object(response.data, 'Channex one-time access').token, 'Channex one-time token')
  url.search = new URLSearchParams({
    oauth_session_key: token,
    app_mode: 'headless',
    redirect_to: '/channels',
    property_id: propertyId,
    channels: VRBO_IFRAME_CHANNEL,
  }).toString()
  return { url: url.href }
}
