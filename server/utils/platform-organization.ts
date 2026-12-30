import { queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { PLATFORM_THEME_IDS } from '~/utils/site-routing'

export interface PlatformTenantIdentity {
  id: string
}

/**
 * Blawby's own tenant is the one organization running the platform site.
 * Request handlers already have it as `event.context.organizationId` once the
 * platform host has resolved; this lookup is for work that runs outside a
 * request for that host (search corpus, llms.txt, analytics roll-ups).
 */
export async function getPlatformOrganization(db: DbClient): Promise<PlatformTenantIdentity> {
  const { query, params } = platformOrganizationQuery()
  const tenant = await queryFirst<PlatformTenantIdentity>(db, query, params)
  if (!tenant) throw new Error('No active organization runs the platform site')
  return tenant
}

export function platformOrganizationQuery(): BatchQuery {
  return {
    query: `SELECT id FROM organization WHERE theme_id IN (${PLATFORM_THEME_IDS.map(() => '?').join(', ')}) AND status = 'active' LIMIT 1`,
    params: [...PLATFORM_THEME_IDS],
  }
}
