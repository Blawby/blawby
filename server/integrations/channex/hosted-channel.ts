import { execute } from '~/server/db'
import { scheduleBusinessWake } from '~/server/cloudflare/guest-inbox-events'
import { HTTPError } from 'nitro'
import { executeBatch, presentProductSql, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { ChannexConnection } from './channel-connection'
import { organizationFeaturesFromRow, organizationFeaturesQuery, staysRequired } from '~/server/utils/cms-capabilities'
import { channexAccount, channexRequest, mapsActiveRate, propertyChannels, VRBO_CHANNEL, VRBO_IFRAME_CHANNEL, type ChannexEnv } from './client'
import { object, string } from './data'

export function vrboEnabled(env: { CHANNEX_VRBO_ENABLED?: string }): boolean {
  return env.CHANNEX_VRBO_ENABLED === 'true'
}

export interface HomeMapping {
  product_id: string
  property_id: string | null
  rate_plan_id: string | null
  name: string
  /** The home's own cover photo, which the host recognises it by. */
  image: string | null
}

/** The organization's homes and their Channex mappings, for a caller's batch; `organization` is SQL naming the business. */
export function prepareVrboHomes(organization: { sql: string; params?: unknown[] }) {
  const params = organization.params ?? []
  return {
    queries: [organizationFeaturesQuery(organization.params?.length ? String(organization.params[0]) : { sql: organization.sql }), { query: `SELECT p.id AS product_id, p.name, m.property_id, m.rate_plan_id,
      (SELECT COALESCE(NULLIF(ma.thumbnail_url, ''), ma.public_url) FROM media_placements mp
        JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active' AND ma.kind = 'image'
        WHERE mp.organization_id = p.organization_id AND mp.owner_type = 'product' AND mp.owner_id = p.id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'
        ORDER BY CASE mp.slot WHEN 'image' THEN 0 ELSE 1 END, mp.sort_order LIMIT 1) AS image
    FROM product_stay_configs h
    JOIN products p ON p.organization_id = h.organization_id AND p.id = h.product_id
    LEFT JOIN product_channel_mappings m ON m.organization_id = h.organization_id AND m.product_id = h.product_id
      AND m.provider = 'channex' AND m.import_stage IN ('draft', 'complete')
    WHERE h.organization_id = ${organization.sql} AND ${presentProductSql('p')} ORDER BY p.name, p.id`, params }],
    read([features, homes]: D1Result[]): HomeMapping[] {
      if (!organizationFeaturesFromRow(features!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0]).includes('stays')) {
        throw staysRequired()
      }
      return homes!.results as unknown as HomeMapping[]
    },
  }
}

/** Each home's Vrbo state, which only Channex knows: whether its property's Vrbo channel sells the home's rate. */
export async function vrboHomeStatuses(env: ChannexEnv, homes: readonly HomeMapping[]) {
  return await Promise.all(homes.map(async (home) => {
    if (home.property_id === null || home.rate_plan_id === null) {
      return { product_id: home.product_id, name: home.name, image: home.image, status: 'not_connected' as const }
    }
    const ratePlanId = home.rate_plan_id
    const links = await propertyChannels(env, home.property_id, VRBO_CHANNEL)
    const connected = links.some(channel => mapsActiveRate(channel, ratePlanId))
    const status = connected ? 'connected' as const : links.length ? 'needs_review' as const : 'not_connected' as const
    return { product_id: home.product_id, name: home.name, image: home.image, status }
  }))
}

export async function vrboHomes(db: DbClient, env: ChannexEnv, organizationId: string) {
  const plan = prepareVrboHomes({ sql: '?', params: [organizationId] })
  return await vrboHomeStatuses(env, plan.read(await executeBatch(db, plan.queries, { operation: 'Read Vrbo homes' })))
}

export async function startVrboSetup(db: DbClient, env: CloudflareEnv, organizationId: string, productId: string, actorId: string, username: string): Promise<{ url: string } | { preparing: true }> {
  const propertyId = await new ChannexConnection(db, env, organizationId, actorId).prepareHostedProperty(productId)
  if (propertyId === null) return { preparing: true }
  const account = channexAccount(env, propertyId)
  const url = account.CHANNEX_BASE_URL && URL.parse('/auth/exchange', account.CHANNEX_BASE_URL)
  if (!url || url.protocol !== 'https:') {
    throw new HTTPError({ statusCode: 502, message: 'Channex setup requires an HTTPS URL' })
  }
  const response = await channexRequest(account, '/auth/one_time_token', 'POST', {
    one_time_token: { property_id: propertyId, username },
  })
  const token = string(object(response.data, 'Channex one-time access').token, 'Channex one-time token')
  const at = new Date().toISOString()
  await execute(db, "UPDATE product_channel_mappings SET hosted_setup_at = ? WHERE organization_id = ? AND product_id = ? AND provider = 'channex' AND property_id = ?", [at, organizationId, productId, propertyId])
  await scheduleBusinessWake(env, organizationId, 'channex_ari', Date.parse(at))
  url.search = new URLSearchParams({
    oauth_session_key: token,
    app_mode: 'headless',
    redirect_to: '/channels',
    property_id: propertyId,
    channels: VRBO_IFRAME_CHANNEL,
  }).toString()
  return { url: url.href }
}
