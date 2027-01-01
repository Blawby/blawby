import { HTTPError } from 'nitro'
import { queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { findBookableSession } from '~/server/utils/availability'
import { PUBLISHED_PROFILE_SQL, type PublicProvider } from '~/shared/member-scheduling'

/** The published profile of a host member, when it has one. */
export function publishedHostProfilesQuery(organizationId: string | { sql: string }, member: BatchQuery): BatchQuery {
  return {
    query: `SELECT ms.public_name AS name, ms.public_photo_url AS photo_url, ms.public_bio AS bio
      FROM member_scheduling ms WHERE ms.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql} AND ${PUBLISHED_PROFILE_SQL}
        AND ms.member_id IN (${member.query})`,
    params: [...(typeof organizationId === 'string' ? [organizationId] : []), ...member.params ?? []],
  }
}

function publishedHostProfiles(db: DbClient, organizationId: string, memberId: string): Promise<PublicProvider[]> {
  const { query, params } = publishedHostProfilesQuery(organizationId, { query: 'SELECT ?', params: [memberId] })
  return queryAll<PublicProvider>(db, query, params)
}

/** The published profile of the member an offering's booking configuration names. */
export function publicProductHostsQuery(organizationId: string, productId: string): BatchQuery {
  return publishedHostProfilesQuery(organizationId, { query: 'SELECT assigned_member_id FROM product_booking_configs WHERE product_id=? AND organization_id=?', params: [productId, organizationId] })
}

/**
 * Who hosts an offering, as guests see them: the experience or consultation's
 * host, or the stay's "looked after by" — its booking configuration's member.
 */
export async function publicProductHosts(db: DbClient, organizationId: string, productId: string, sessionId?: unknown): Promise<PublicProvider[]> {
  if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId.trim())) throw new HTTPError({ statusCode: 400, message: 'Session ID must be a nonempty string' })
  // A saved session identifies the offering even after its time or availability changes.
  if (sessionId !== undefined && !await queryFirst(db, 'SELECT 1 FROM product_sessions WHERE organization_id=? AND product_id=? AND id=?', [organizationId, productId, sessionId])
    && !await findBookableSession(db, { organizationId, productId, sessionId })) throw new HTTPError({ statusCode: 404, message: 'Session not found for this offering' })
  const { query, params } = publicProductHostsQuery(organizationId, productId)
  return queryAll<PublicProvider>(db, query, params)
}

/** A guest-facing offering is published only with a host whose profile guests can see. */
export async function hasPublishedHost(db: DbClient, organizationId: string, host: { assigned_member_id: string | null } | null): Promise<boolean> {
  return Boolean(host?.assigned_member_id && (await publishedHostProfiles(db, organizationId, host.assigned_member_id)).length)
}

export async function assertPublishedHost(db: DbClient, organizationId: string, host: { assigned_member_id: string | null } | null): Promise<void> {
  if (!await hasPublishedHost(db, organizationId, host)) throw new HTTPError({ statusCode: 409, statusMessage: 'Choose a host with a published profile before publishing. Guests see who hosts it.', data: { code: 'HOST_REQUIRED', field: 'host' } })
}
