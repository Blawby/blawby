import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { HTTPError, type H3Event } from 'nitro'
import { preparePaymentTransactions, preparePaymentPerformance, prepareBookingValueReport, readStripePayouts } from '~/server/domain/payments/earnings'
import { prepareDashboardLocationsResource } from '~/server/utils/dashboard-locations-resource'
import { authorizePayments } from '~/server/domain/payments'
import { dashboardOrgQueryParam, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, roleAllows, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { stripeConnectedAccountFromRow, stripeConnectedAccountQuery } from '~/server/utils/stripe-connect'
import type { EarningsOverview } from '~/shared/earnings-display'

export async function readDashboardEarnings(event: H3Event, query: { year?: unknown; month?: unknown; comparison?: unknown }, orgSlug?: string) {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  if (query.comparison !== undefined && query.comparison !== 'previous_year') throw new HTTPError({ statusCode: 400, message: 'comparison must be previous_year', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'comparison' } })
  const comparison = query.comparison === 'previous_year'
  const now = new Date()
  const year = Number(query.year ?? now.getUTCFullYear())
  const month = typeof query.month === 'string' ? query.month : now.toISOString().slice(0, 7)
  const readsPayments = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))
  const readsPayouts = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['payouts'] }))
  const plan = preparePaymentPerformance({ sql: `CASE WHEN ${readsPayments} THEN ${BATCH_VIEWER.organization} END` }, year, month, { sql: readsPayouts }, comparison && Number(month.slice(0, 4)) > 2000)
  const { organization, userId, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
  return plan.read(rows, organization.id)
}

/** The Earnings landing page: its monthly summary and recent payouts share one D1 snapshot. */
export async function readDashboardEarningsOverview(event: H3Event, query: { year?: unknown; month?: unknown }, orgSlug?: string): Promise<EarningsOverview> {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const now = new Date(), year = Number(query.year ?? now.getUTCFullYear()), month = typeof query.month === 'string' ? query.month : now.toISOString().slice(0, 7)
  const readsPayments = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))
  const readsPayouts = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['payouts'] }))
  const scope = { sql: `CASE WHEN ${readsPayments} THEN ${BATCH_VIEWER.organization} END` }
  const plan = preparePaymentPerformance(scope, year, month, { sql: readsPayouts })
  const payout = stripeConnectedAccountQuery({ sql: `CASE WHEN ${readsPayouts} THEN ${scope.sql} END` })
  const { organization, userId, env, rows } = await readDashboardMemberResources(event, { slug }, [...plan.queries, payout])
  const principal = { organizationId: organization.id, userId, role: organization.role }
  await authorizePayments(principal, 'read')
  const performance = plan.read(rows.slice(0, plan.queries.length), organization.id)
  const canReadPayouts = await roleAllows({ ...principal, permissions: { payments: ['payouts'] } })
  return { presentation: dashboardPresentation, month, performance, payouts: canReadPayouts ? await readStripePayouts(env, organization.id, stripeConnectedAccountFromRow(rows.at(-1)?.results[0]), undefined, {}, false) : null }
}

export async function readDashboardPayoutAccount(event: H3Event) {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const allowed = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['payouts'] }))
  const query = stripeConnectedAccountQuery({ sql: `CASE WHEN ${allowed} THEN ${BATCH_VIEWER.organization} END` })
  const context = await readDashboardMemberResources(event, { slug }, [query])
  const principal = { organizationId: context.organization.id, userId: context.userId, role: context.organization.role }
  await authorizePayments(principal, 'read')
  await authorizePayments(principal, 'payouts')
  return { ...context, principal, account: stripeConnectedAccountFromRow(context.rows[0]?.results[0]) }
}

export async function readDashboardBookingValue(event: H3Event, query: { year?: unknown }, orgSlug?: string) {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const year = Number(query.year ?? new Date().getUTCFullYear())
  const allowed = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))
  const plan = prepareBookingValueReport({ sql: `CASE WHEN ${allowed} THEN ${BATCH_VIEWER.organization} END` }, year)
  const {organization,userId,rows} = await readDashboardMemberResources(event,{slug},plan.queries)
  await authorizePayments({organizationId:organization.id,userId,role:organization.role},'read')
  return plan.read(rows,organization.id,organization.vertical)
}

/** Transactions, their pictures and the visible location filter are one authorized screen read. */
export async function readDashboardTransactions(event: H3Event, query: Record<string, unknown>) {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  for (const key of ['from', 'to', 'after', 'location_id'] as const) {
    if (query[key] !== undefined && (typeof query[key] !== 'string' || !query[key].trim())) throw new HTTPError({ statusCode: 400, message: `A valid ${key} is required`, data: { code: 'INVALID_QUERY', field: key } })
  }
  if (query.earnings_type !== undefined && query.earnings_type !== 'paid' && query.earnings_type !== 'refunded') throw new HTTPError({ statusCode: 400, message: 'Choose a valid earnings type', data: { code: 'INVALID_QUERY', field: 'earnings_type' } })
  const now = new Date()
  const limit = query.limit === undefined ? undefined : typeof query.limit === 'string' && /^\d+$/.test(query.limit) ? Number(query.limit) : NaN
  const plan = preparePaymentTransactions({ sql: BATCH_VIEWER.organization }, {
    from: query.from as string | undefined ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
    to: query.to as string | undefined ?? now.toISOString(), after: query.after as string | undefined,
    limit, location_id: query.location_id as string | undefined, earnings_type: query.earnings_type as 'paid' | 'refunded' | undefined,
  })
  const locations = prepareDashboardLocationsResource({ sql: BATCH_VIEWER.organization })
  const { db, env, rows, organization, userId } = await readDashboardMemberResources(event, { slug }, [...plan.queries, ...locations.queries])
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
  await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
  return { ...plan.read(rows.slice(0, plan.queries.length), organization.id, organization.slug),
    locations: locations.read(rows.slice(plan.queries.length), organization.id).locations }
}
