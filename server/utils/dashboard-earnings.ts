import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { HTTPError, type H3Event } from 'nitro'
import { preparePaymentTransactions, preparePaymentPerformance, prepareBookingValueReport, readStripePayouts, paymentPayoutExport, payoutFilters, paymentPayoutDetail, paymentPayouts, paymentTransactionDestination } from '~/server/domain/payments/earnings'
import { prepareDashboardLocationsResource } from '~/server/utils/dashboard-locations-resource'
import { authorizePayments, listPayments, paymentSummary, readPaymentDetails } from '~/server/domain/payments'
import { queryAll, queryFirst } from '~/server/db'
import { dashboardOrgQueryParam, readDashboardMemberResources, getDashboardContext } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, roleAllows, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { stripeConnectedAccountFromRow, stripeConnectedAccountQuery, paymentsStripe } from '~/server/utils/stripe-connect'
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

/** The Earnings and Payments reads behind `/api/dashboard/payments` and the screens that show them, by `view`. Returns a Response only for the CSV export. */
export async function readPaymentsView(event: H3Event, query: Record<string, unknown>): Promise<unknown> {
 if(query.view==='transactions' && typeof query.payment_id!=='string')return (await readDashboardTransactions(event,query))
 if(query.view==='booking_value')return (await readDashboardBookingValue(event,query))
 if(query.view==='overview')return (await readDashboardEarningsOverview(event,query))
 if(query.view==='performance' && typeof query.payment_id!=='string' && (query.after===undefined || (typeof query.after==='string' && query.after))) return (await readDashboardEarnings(event,query))
 if(query.view==='payouts'||query.view==='payout'||query.view==='payout_export'){
  if(query.after!==undefined&&(typeof query.after!=='string'||!query.after))throw new HTTPError({statusCode:400,statusMessage:'Valid page cursor is required'})
  const filters=payoutFilters(query)
  const {db,env,principal,account}=await readDashboardPayoutAccount(event)
  if(query.view==='payout_export')return new Response(await paymentPayoutExport(env,principal,account,filters),{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="payouts.csv"','cache-control':'private, no-store'}})
  if(query.view==='payout'){
   if(typeof query.payout_id!=='string'||!query.payout_id)throw new HTTPError({statusCode:400,statusMessage:'Payout is required'})
   return (await paymentPayoutDetail(db,env,principal,account,query.payout_id))
  }
  return (await paymentPayouts(env,principal,account,typeof query.after==='string'?query.after:undefined,filters))
 }
 const {db,env,organization,userId}=await getDashboardContext(event,{})
 const principal={organizationId:organization.id,userId,role:organization.role}
 const now=new Date(),from=typeof query.from==='string'?query.from:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)).toISOString(),to=typeof query.to==='string'?query.to:now.toISOString()
 await authorizePayments(principal,'read')
 if(query.after!==undefined&&(typeof query.after!=='string'||!query.after))throw new HTTPError({statusCode:400,statusMessage:'Valid page cursor is required'})
 const after=typeof query.after==='string'?query.after:undefined
 if(typeof query.payment_id==='string'){
  if(query.view==='destination')return (await paymentTransactionDestination(db,organization.id,organization.slug,query.payment_id))
  return (await readPaymentDetails(db,env,organization.id,query.payment_id))
 }

 if(query.view==='refunds' || query.view==='disputes'){
  if(query.view==='disputes') await authorizePayments(principal,'disputes')
  const table=query.view==='refunds'?'payment_refunds':'payment_disputes'
  const cursor=after?await queryFirst<{id:string;updated_at:string}>(db,`SELECT r.id,r.updated_at FROM ${table} r JOIN payments p ON p.id=r.payment_id WHERE p.organization_id=? AND r.id=?`,[organization.id,after]):null
  if(after&&!cursor)throw new HTTPError({statusCode:404,statusMessage:'Financial page cursor not found'})
  const rows=await queryAll<{id:string}>(db,`SELECT r.*,p.currency,p.subject_type,p.subject_id FROM ${table} r JOIN payments p ON p.id=r.payment_id WHERE p.organization_id=?${cursor?' AND (r.updated_at<? OR (r.updated_at=? AND r.id<?))':''} ORDER BY r.updated_at DESC,r.id DESC LIMIT 101`,[organization.id,...(cursor?[cursor.updated_at,cursor.updated_at,cursor.id]:[])])
  return ({rows:rows.slice(0,100),next_cursor:rows.length>100?rows[99]!.id:null,source:'Stripe authenticated projections',refreshed_at:new Date().toISOString()})
 }
 // The business's own currency, which is what a period with nothing earned yet is stated in.
 return ({summary:await paymentSummary(db,principal,from,to),currency:organization.default_currency,...await listPayments(db,principal,{from,to,after})})
}

/** A refund authorization an owner is asked to approve: the amount, or what Stripe still holds on the charge when it is the full remainder. */
export async function readRefundAuthorization(event: H3Event, id: unknown) {
 const {env,db,organization,userId}=await getDashboardContext(event,{})
 await authorizePayments({organizationId:organization.id,userId,role:organization.role},'refund')
 if(typeof id!=='string') throw new HTTPError({statusCode:400,statusMessage:'Authorization ID required'})
 const approval=await queryFirst<{id:string;action:string;amount:number|null;note:string|null;payment_id:string;expires_at:string;currency:string;subject_type:string;subject_id:string|null;stripe_account_id:string;stripe_charge_id:string|null;livemode:number}>(db,`SELECT a.id,a.action,a.amount,a.note,a.payment_id,a.expires_at,p.currency,p.subject_type,p.subject_id,p.stripe_account_id,p.stripe_charge_id,p.livemode FROM payment_authorizations a JOIN payments p ON p.id=a.payment_id WHERE a.id=? AND a.organization_id=? AND a.user_id=? AND a.expires_at>? AND a.consumed_at IS NULL`,[id,organization.id,userId,new Date().toISOString()])
 if(!approval) throw new HTTPError({statusCode:404,statusMessage:'Refund authorization is unavailable'})
 const {stripe_account_id,stripe_charge_id,livemode,...row}=approval
 if(row.amount!==null) return row
 // A full-remaining refund returns whatever Stripe still holds, read from the charge itself.
 if(!stripe_charge_id) throw new HTTPError({statusCode:409,statusMessage:'Payment has no captured provider object'})
 const charge=await paymentsStripe(env,Boolean(livemode)).charges.retrieve(stripe_charge_id,{},{stripeAccount:stripe_account_id})
 if(charge.currency.toUpperCase()!==row.currency) throw new Error('Stripe charge currency does not match the payment')
 return {...row,amount:charge.amount-charge.amount_refunded}
}
