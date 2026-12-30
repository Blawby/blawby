import { HTTPError } from 'nitro'
import { d1JsonStringSet, executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { requireManager, stayHomeMemberScope, type StayAccess } from '~/server/domain/stays'
import { BATCH_VIEWER, membershipByIdQuery, withViewer, type MemberAccessPrincipal } from '~/server/utils/member-access'
import { planListingAccess } from '~/server/domain/conversation-participants'
import { publishAccessInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { homeCleanerRowsSql, jobAssigneeSql, rehomeTurnoversQuery } from '~/server/domain/tasks'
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
 * Homes' teams and who cleans them under the batch's viewer (BATCH_VIEWER), in the order asked, for the people who can see each home: every home for
 * those who manage stays, the homes they look after or hold a grant on for the rest. `visible` is that test for a member who doesn't manage.
 */
export function prepareHomeTeams(productIds: readonly string[]) {
  const organization = BATCH_VIEWER.organization
  const ids = d1JsonStringSet([...productIds])
  const homes = 'IN (SELECT value FROM json_each(?))'
  const queries: BatchQuery[] = [{
    query: `SELECT c.product_id, c.offer_cleans_to_all, c.offer_cleans_on_decline, host.id AS host_id, hu.name AS host_name, ${stayHomeMemberScope('c', BATCH_VIEWER.member, BATCH_VIEWER.role!)} AS visible
      FROM product_stay_configs c
      JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
      JOIN member host ON host.id = ${jobAssigneeSql('c.organization_id', 'b.assigned_member_id')} JOIN user hu ON hu.id = host.userId
      WHERE c.organization_id = ${organization} AND c.product_id ${homes}`,
    params: [ids],
  }, {
    query: `SELECT g.listing_id, g.member_id, u.name, m.role, g.access, g.access IN ('tasks', 'operations') AND ${roleMatchesSql('m.role', ['cleaner'])} AS cleaner
      FROM listing_message_members g JOIN member m ON m.id = g.member_id AND m.organizationId = g.organization_id JOIN user u ON u.id = m.userId
      WHERE g.organization_id = ${organization} AND g.listing_id ${homes} ORDER BY g.listing_id, u.name, g.member_id`,
    params: [ids],
  }, { query: homeCleanerRowsSql(organization, homes, 'g.listing_id, g.member_id'), params: [ids] }]
  return { queries, read(results: D1Result[], access: StayAccess): HomeTeam[] {
    const [homeRows, memberRows, cleanerRows] = results.map(result => result.results)
    const found = new Map((homeRows as Array<{ product_id: string; offer_cleans_to_all: number; offer_cleans_on_decline: number; host_id: string; host_name: string; visible: number }>).map(home => [home.product_id, home]))
    const members = Map.groupBy(memberRows as Array<Omit<HomeTeamMember, 'cleaner'> & { listing_id: string; cleaner: number }>, row => row.listing_id)
    const cleaners = Map.groupBy(cleanerRows as Array<{ listing_id: string; member_id: string }>, row => row.listing_id)
    return productIds.map(productId => {
      const home = found.get(productId)
      if (!home || (access.manage ? access.listingId !== undefined && access.listingId !== home.product_id : !home.visible)) fail(404, 'PRODUCT_NOT_FOUND', `${productId} is not a place to stay in this organization`)
      return {
        product_id: home.product_id, host: { member_id: home.host_id, name: home.host_name },
        members: (members.get(productId) ?? []).map(({ listing_id: _home, ...row }) => ({ ...row, cleaner: row.cleaner === 1 })),
        cleaner_ids: (cleaners.get(productId) ?? []).map(row => row.member_id),
        offer_cleans_to_all: home.offer_cleans_to_all === 1,
        offer_cleans_on_decline: home.offer_cleans_on_decline === 1,
      }
    })
  } }
}

/** One home's team, as `prepareHomeTeams` reads it. */
export function prepareHomeTeam(productId: string) {
  const plan = prepareHomeTeams([productId])
  return { queries: plan.queries, read: (results: D1Result[], access: StayAccess): HomeTeam => plan.read(results, access)[0]! }
}

/** Homes' teams, read on their own under the member `access` names. */
export async function readHomeTeams(db: DbClient, access: StayAccess, productIds: readonly string[]): Promise<HomeTeam[]> {
  const plan = prepareHomeTeams(productIds)
  const viewer = membershipByIdQuery(access.organizationId, access.actorId)
  return plan.read(await executeBatch(db, plan.queries.map(query => withViewer(viewer, query)), { operation: 'Read home teams' }), access)
}

/** A home's team and who cleans it, read on its own under the member `access` names. */
export async function readHomeTeam(db: DbClient, access: StayAccess, productId: string): Promise<HomeTeam> {
  return (await readHomeTeams(db, access, [productId]))[0]!
}

/**
 * Set the order of a home's cleaners (all of them, first first) and whether it offers its cleans
 * to all of them. The home's open cleans that have not started go to whoever cleans it now.
 * Owners and admins.
 */
export async function setHomeCleaning(db: DbClient, env: EventsEnv, access: StayAccess, productId: string, body: Record<string, unknown>): Promise<HomeTeam> {
  requireManager(access)
  const team = await readHomeTeam(db, access, productId)
  const now = new Date().toISOString()
  const results = await executeBatch(db, [...planHomeCleaning(access, productId, body, team.cleaner_ids, now), rehomeTurnoversQuery(access.organizationId, productId, now)], { operation: 'Set home cleaning' })
  await publishChangedJobs(env, access.organizationId, changedTaskIds(results))
  return readHomeTeam(db, access, productId)
}

/** A home's cleaning order and offers as writes for the caller's batch, checked against the cleaners it has once the batch's other writes land. */
function planHomeCleaning(access: StayAccess, productId: string, body: Record<string, unknown>, cleanerIds: string[], now: string): BatchQuery[] {
  const settings = ['offer_cleans_to_all', 'offer_cleans_on_decline'] as const
  const unknown = Object.keys(body).find(key => key !== 'cleaner_ids' && key !== 'offer_cleans_to_all' && key !== 'offer_cleans_on_decline')
  if (unknown) fail(422, 'INVALID_HOME_CLEANING', `${unknown} is not part of a home's cleaning`, unknown)
  for (const field of settings) {
    if (body[field] !== undefined && typeof body[field] !== 'boolean') fail(422, 'INVALID_HOME_CLEANING', `${field} must be true or false`, field)
  }
  const order = body.cleaner_ids
  if (order !== undefined) {
    if (!Array.isArray(order) || order.some(id => typeof id !== 'string') || new Set(order).size !== order.length
      || order.length !== cleanerIds.length || order.some(id => !cleanerIds.includes(id as string))) {
      fail(422, 'INVALID_HOME_CLEANING', `cleaner_ids must list each of the home's cleaners once: ${cleanerIds.join(', ') || 'it has none'}. Add a cleaner to the home's team first.`, 'cleaner_ids')
    }
  }
  return [
    ...(order !== undefined ? [{
      query: `UPDATE listing_message_members SET cleaning_order = (SELECT ordered.key FROM json_each(?) ordered WHERE ordered.value = listing_message_members.member_id)
        WHERE organization_id = ? AND listing_id = ? AND member_id IN (SELECT value FROM json_each(?))`,
      params: [JSON.stringify(order), access.organizationId, productId, d1JsonStringSet(order as string[])],
    }] : []),
    ...(settings.some(field => body[field] !== undefined) ? [{
      query: 'UPDATE product_stay_configs SET offer_cleans_to_all = COALESCE(?, offer_cleans_to_all), offer_cleans_on_decline = COALESCE(?, offer_cleans_on_decline), updated_at = ?, updated_by = ? WHERE organization_id = ? AND product_id = ?',
      params: [...settings.map(field => body[field] === undefined ? null : Number(body[field])), now, access.actorId, access.organizationId, productId],
    }] : []),
  ]
}

/**
 * A home's team written together: each listed member's access (null removes one; owners only) and its cleaning,
 * checked against the cleaners the home has once those members land. One batch: all of it or none.
 */
export async function saveHomeTeam(db: DbClient, env: EventsEnv & GuestInboxPublicationEnv, principal: MemberAccessPrincipal, access: StayAccess, productId: string,
  body: { members?: Array<{ member_id: string; access: StoredListingAccess | null }>; cleaning?: Record<string, unknown> }): Promise<HomeTeam> {
  requireManager(access)
  if (!body.members?.length && body.cleaning === undefined) fail(422, 'INVALID_HOME_TEAM', 'Send members, cleaning or both', 'members')
  if (body.members && new Set(body.members.map(member => member.member_id)).size !== body.members.length) fail(422, 'INVALID_HOME_TEAM', 'List each member once', 'members')
  const team = await readHomeTeam(db, access, productId)
  const queries: BatchQuery[] = []
  const cleaners = [...team.cleaner_ids]
  for (const member of body.members ?? []) {
    const plan = await planListingAccess(db, principal, { listingId: productId, memberId: member.member_id, access: member.access })
    queries.push(...plan.queries)
    const cleans = (member.access === 'tasks' || member.access === 'operations') && plan.role.split(',').map(role => role.trim()).includes('cleaner')
    const at = cleaners.indexOf(member.member_id)
    if (cleans && at === -1) cleaners.push(member.member_id)
    if (!cleans && at !== -1) cleaners.splice(at, 1)
  }
  const now = new Date().toISOString()
  if (body.cleaning) queries.push(...planHomeCleaning(access, productId, body.cleaning, cleaners, now))
  // Its open cleans that have not started go to whoever cleans it now (#2091).
  const results = await executeBatch(db, [...queries, rehomeTurnoversQuery(access.organizationId, productId, now)], { operation: 'Save home team' })
  await publishChangedJobs(env, access.organizationId, changedTaskIds(results))
  if (body.members?.length) await publishAccessInvalidation(env, { organizationId: access.organizationId })
  return readHomeTeam(db, access, productId)
}
