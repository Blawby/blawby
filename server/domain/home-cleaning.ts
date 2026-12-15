import { HTTPError } from 'nitro'
import { d1JsonStringSet, executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { requireManager, stayHomeMemberScope, type StayAccess } from '~/server/domain/stays'
import { BATCH_VIEWER, membershipByIdQuery, withViewer } from '~/server/utils/member-access'
import { homeCleanersSql, jobAssigneeSql, rehomeTurnoversQuery } from '~/server/domain/tasks'
import { changedTaskIds, publishChangedJobs, type EventsEnv } from '~/server/events'
import { roleMatchesSql, type StoredListingAccess } from '~/utils/organization-access'

/*
  Who cleans a home (#2091 sections 7b and 8). The home's team
  (listing_message_members) already says who works on it; its cleaners are the
  members with the cleaner role and task access, first first. A new clean goes
  to the first, or, when the home offers its cleans to all its cleaners, is held
  by its host until one accepts. With no cleaner it goes to the host
  (product_booking_configs.assigned_member_id), who is the person guests see.
*/

export interface HomeTeamMember {
  member_id: string
  name: string
  role: string
  access: StoredListingAccess
  /** Is one of the home's cleaners: the cleaner role with task access. */
  cleaner: boolean
}

export interface HomeTeam {
  product_id: string
  /** Who guests see and who holds a clean nobody else can take. */
  host: { member_id: string; name: string }
  members: HomeTeamMember[]
  /** The home's cleaners, first first. */
  cleaner_ids: string[]
  /** Each clean is offered to all the cleaners and the first to accept takes it. */
  offer_cleans_to_all: boolean
  /** Offer a declined clean to the other cleaners instead of assigning one backup. */
  offer_cleans_on_decline: boolean
}

function fail(statusCode: number, code: string, message: string, field?: string): never {
  throw new HTTPError({ statusCode, message, data: { code, ...(field ? { field } : {}) } })
}

/**
 * A home's team and who cleans it under the batch's viewer (BATCH_VIEWER), for the people who can see the home: every home for those who manage
 * stays, the homes they look after or hold a grant on for the rest. `visible` is that test for a member who doesn't manage.
 */
export function prepareHomeTeam(productId: string) {
  const organization = BATCH_VIEWER.organization
  const queries: BatchQuery[] = [{
    query: `SELECT c.product_id, c.offer_cleans_to_all, c.offer_cleans_on_decline, host.id AS host_id, hu.name AS host_name, ${stayHomeMemberScope('c', BATCH_VIEWER.member, BATCH_VIEWER.role!)} AS visible
      FROM product_stay_configs c
      JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
      JOIN member host ON host.id = ${jobAssigneeSql('c.organization_id', 'b.assigned_member_id')} JOIN user hu ON hu.id = host.userId
      WHERE c.organization_id = ${organization} AND c.product_id = ?`,
    params: [productId],
  }, {
    query: `SELECT g.member_id, u.name, m.role, g.access, g.access IN ('tasks', 'operations') AND ${roleMatchesSql('m.role', ['cleaner'])} AS cleaner
      FROM listing_message_members g JOIN member m ON m.id = g.member_id AND m.organizationId = g.organization_id JOIN user u ON u.id = m.userId
      WHERE g.organization_id = ${organization} AND g.listing_id = ? ORDER BY u.name, g.member_id`,
    params: [productId],
  }, { query: homeCleanersSql(organization, '?'), params: [productId] }]
  return { queries, read(results: D1Result[], access: StayAccess): HomeTeam {
    const [homeRows, memberRows, cleanerRows] = results.map(result => result.results)
    const home = homeRows![0] as { product_id: string; offer_cleans_to_all: number; offer_cleans_on_decline: number; host_id: string; host_name: string; visible: number } | undefined
    if (!home || (access.manage ? access.listingId !== undefined && access.listingId !== home.product_id : !home.visible)) fail(404, 'PRODUCT_NOT_FOUND', 'That place to stay is not in this organization')
    return {
      product_id: home.product_id, host: { member_id: home.host_id, name: home.host_name },
      members: (memberRows as Array<Omit<HomeTeamMember, 'cleaner'> & { cleaner: number }>).map(row => ({ ...row, cleaner: row.cleaner === 1 })),
      cleaner_ids: (cleanerRows as Array<{ member_id: string }>).map(row => row.member_id),
      offer_cleans_to_all: home.offer_cleans_to_all === 1,
      offer_cleans_on_decline: home.offer_cleans_on_decline === 1,
    }
  } }
}

/** A home's team and who cleans it, read on its own under the member `access` names. */
export async function readHomeTeam(db: DbClient, access: StayAccess, productId: string): Promise<HomeTeam> {
  const plan = prepareHomeTeam(productId)
  const viewer = membershipByIdQuery(access.organizationId, access.actorId)
  return plan.read(await executeBatch(db, plan.queries.map(query => withViewer(viewer, query)), { operation: 'Read home team' }), access)
}

/**
 * Set the order of a home's cleaners (all of them, first first) and whether it offers its cleans
 * to all of them. The home's open cleans that have not started go to whoever cleans it now.
 * Owners and admins.
 */
export async function setHomeCleaning(db: DbClient, env: EventsEnv, access: StayAccess, productId: string, body: Record<string, unknown>): Promise<HomeTeam> {
  requireManager(access)
  const settings = ['offer_cleans_to_all', 'offer_cleans_on_decline'] as const
  const unknown = Object.keys(body).find(key => key !== 'cleaner_ids' && key !== 'offer_cleans_to_all' && key !== 'offer_cleans_on_decline')
  if (unknown) fail(422, 'INVALID_HOME_CLEANING', `${unknown} is not part of a home's cleaning`, unknown)
  for (const field of settings) {
    if (body[field] !== undefined && typeof body[field] !== 'boolean') fail(422, 'INVALID_HOME_CLEANING', `${field} must be true or false`, field)
  }
  const team = await readHomeTeam(db, access, productId)
  const order = body.cleaner_ids
  if (order !== undefined) {
    if (!Array.isArray(order) || order.some(id => typeof id !== 'string') || new Set(order).size !== order.length
      || order.length !== team.cleaner_ids.length || order.some(id => !team.cleaner_ids.includes(id as string))) {
      fail(422, 'INVALID_HOME_CLEANING', `cleaner_ids must list each of the home's cleaners once: ${team.cleaner_ids.join(', ') || 'it has none'}. Add a cleaner to the home's team first.`, 'cleaner_ids')
    }
  }
  const now = new Date().toISOString()
  const results = await executeBatch(db, [
    ...(order !== undefined ? [{
      query: `UPDATE listing_message_members SET cleaning_order = (SELECT ordered.key FROM json_each(?) ordered WHERE ordered.value = listing_message_members.member_id)
        WHERE organization_id = ? AND listing_id = ? AND member_id IN (SELECT value FROM json_each(?))`,
      params: [JSON.stringify(order), access.organizationId, productId, d1JsonStringSet(order as string[])],
    }] : []),
    ...(settings.some(field => body[field] !== undefined) ? [{
      query: 'UPDATE product_stay_configs SET offer_cleans_to_all = COALESCE(?, offer_cleans_to_all), offer_cleans_on_decline = COALESCE(?, offer_cleans_on_decline), updated_at = ?, updated_by = ? WHERE organization_id = ? AND product_id = ?',
      params: [...settings.map(field => body[field] === undefined ? null : Number(body[field])), now, access.actorId, access.organizationId, productId],
    }] : []),
    rehomeTurnoversQuery(access.organizationId, productId, now),
  ], { operation: 'Set home cleaning' })
  await publishChangedJobs(env, access.organizationId, changedTaskIds(results))
  return readHomeTeam(db, access, productId)
}
