import { voucherSaleSql } from '~/server/domain/gift-vouchers'
import { refundsPaymentFee } from '~/server/domain/payments/fee-treatment'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { HTTPError, type H3Event } from 'nitro'
import { PAID_FOR_SQL, businessMonth, businessMonthCandidates, preparePaymentTransactions, preparePaymentPerformance, prepareBookingValueReport, paymentPayoutExport, payoutFilters, paymentPayoutDetail, paymentPayouts, paymentTransactionDestination } from '~/server/domain/payments/earnings'
import { prepareDashboardLocationsResource } from '~/server/utils/dashboard-locations-resource'
import { authorizePayments, PAYER_IMAGE_SQL, PAYER_NAME_SQL, PAYMENT_GUEST_SQL, paymentTimezoneSql, readPaymentDetails } from '~/server/domain/payments'
import { queryAll, queryFirst, type BatchQuery } from '~/server/db'
import { dashboardOrgQueryParam, readDashboardMemberResources, getDashboardContext, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { servicedStripeAccountsQuery, type ServicedStripeAccount } from '~/server/utils/stripe-connect'
import type { PaidFor, TransactionRow } from '~/shared/earnings-display'
import { transactionStateLabel } from '~/shared/earnings-display'
import { minorAmountToMajor } from '~/shared/prices'
import type { CurrencyCode } from '~/shared/currencies'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import { addLocalDays, isValidCalendarDate, localDateAt } from '~/utils/timezone'

/** A period's payments as a spreadsheet, every one of them, with the screen's columns in the reader's language. A buyer writes their own name, so text a spreadsheet would run as a formula is kept as text. */
function transactionsCsv(rows: TransactionRow[], locale: string) {
  const t = (key: string) => platformText(locale, key)
  const cell = (value: string | number) => `"${(typeof value === 'string' && /^[=+\-@\t\r]/.test(value) && !/^-\d+(?:\.\d+)?$/.test(value) ? `'${value}` : String(value)).replace(/"/g, '""')}"`
  return [[t('cms.date'), t('cms.status'), t('cms.buyer'), t('cms.item'), t('cms.paid'), t('cms.refunded'), t('cms.insights_currency'), t('cms.payment_id'), t('cms.payment_fees_deducted'), t('cms.payment_net_credited'), t('cms.settlement_currency'), t('cms.processing_fees_billed_separately'), t('cms.blawby_payment_fee_returned')],
    ...rows.map(row => [row.day, transactionStateLabel(row, locale), row.buyer_name ?? '', row.title, minorAmountToMajor(row.captured_amount, row.currency as CurrencyCode), minorAmountToMajor(row.refunded_amount, row.currency as CurrencyCode), row.currency, row.id,
      row.capture_balance ? minorAmountToMajor(row.capture_balance.deducted_fee_amount, row.capture_balance.currency) : '',
      row.capture_balance ? minorAmountToMajor(row.capture_balance.net, row.capture_balance.currency) : '',
      row.capture_balance?.currency ?? '',
      row.separately_billed_costs?.map(cost => `${minorAmountToMajor(cost.amount, cost.currency)} ${cost.currency}`).join(' / ') ?? '',
      row.fee_credits?.map(credit => `${minorAmountToMajor(credit.amount, credit.currency)} ${credit.currency}`).join(' / ') ?? ''])]
    .map(line => line.map(cell).join(',')).join('\n')
}

export async function readDashboardEarnings(event: H3Event, query: { year?: unknown; month?: unknown; comparison?: unknown }, orgSlug?: string) {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const plan = prepareDashboardEarnings(query, applicationLocale(event))
  return plan.read(await readDashboardMemberResources(event, { slug }, plan.queries))
}

/**
 * Plans for a period the business's own month decides when none is asked for. Its clock is read in the same batch as the period, so a plan is prepared
 * for each month the business can be in now (two only around a month's turn) and the read keeps the one for its month.
 */
function inBusinessMonth<P extends { queries: BatchQuery[] }, R>(now: Date, period: (month: string) => string, prepare: (period: string) => P, read: (plan: P, resources: Pick<MemberResources, 'organization' | 'userId' | 'rows'>) => Promise<R>) {
  const candidates = businessMonthCandidates(now)
  const periods = [...new Set(candidates.map(period))]
  const plans = periods.map(prepare)
  return { queries: plans.flatMap(plan => plan.queries), read(resources: Pick<MemberResources, 'organization' | 'userId' | 'rows'>) {
    const index = periods.indexOf(period(businessMonth(now, resources.organization.timezone)))
    if (index < 0) throw new HTTPError({ statusCode: 500, message: 'The business’s month was not prepared', data: { code: 'EARNINGS_PERIOD_MISSING', field: 'month' } })
    const start = plans.slice(0, index).reduce((sum, plan) => sum + plan.queries.length, 0)
    return read(plans[index]!, { ...resources, rows: resources.rows.slice(start, start + plans[index]!.queries.length) })
  } }
}

/** A year's earnings by month and one month's detail, as statements read under the viewer's membership; with no month asked for, the business's month now. */
export function prepareDashboardEarnings(query: { year?: unknown; month?: unknown; comparison?: unknown }, locale: string, now = new Date()) {
  if (query.comparison !== undefined && query.comparison !== 'previous_year') throw new HTTPError({ statusCode: 400, message: 'comparison must be previous_year', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'comparison' } })
  const comparison = query.comparison === 'previous_year'
  const readsPayments = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))
  const readsPayouts = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['payouts'] }))
  const asked = typeof query.month === 'string' ? query.month : undefined
  return inBusinessMonth(now, current => asked ?? `${query.year ?? current.slice(0, 4)}-${current.slice(5)}`,
    month => preparePaymentPerformance({ sql: `CASE WHEN ${readsPayments} THEN ${BATCH_VIEWER.organization} END` }, Number(query.year ?? month.slice(0, 4)), month, { sql: readsPayouts }, comparison && Number(month.slice(0, 4)) > 2000),
    async (plan, { organization, userId, rows }) => {
      await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
      return plan.read(rows, organization.id, locale)
    })
}

/** The Earnings landing page: the month's summary. Payouts are Stripe's, shown in its Express Dashboard; released iPhone builds (through 1.9.4) still decode the `payouts` key. */
export async function readDashboardEarningsOverview(event: H3Event, query: { year?: unknown; month?: unknown }, orgSlug?: string) {
  const performance = await readDashboardEarnings(event, { year: query.year, month: query.month }, orgSlug)
  return { presentation: dashboardPresentation, month: performance.month, performance, payouts: null }
}

export async function readDashboardPayoutAccount(event: H3Event) {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const allowed = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['payouts'] }))
  const query = servicedStripeAccountsQuery({ sql: `CASE WHEN ${allowed} THEN ${BATCH_VIEWER.organization} END` })
  const context = await readDashboardMemberResources(event, { slug }, [query])
  const principal = { organizationId: context.organization.id, userId: context.userId, role: context.organization.role }
  await authorizePayments(principal, 'read')
  await authorizePayments(principal, 'payouts')
  return { ...context, principal, accounts: context.rows[0]!.results as unknown as ServicedStripeAccount[] }
}

export async function readDashboardBookingValue(event: H3Event, query: { year?: unknown }, orgSlug?: string) {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const plan = prepareDashboardBookingValue(query, applicationLocale(event))
  return plan.read(await readDashboardMemberResources(event, { slug }, plan.queries))
}

/** A year's booking value, as statements read under the viewer's membership. */
export function prepareDashboardBookingValue(query: { year?: unknown }, locale: string, now = new Date()) {
  const allowed = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))
  return inBusinessMonth(now, current => String(query.year ?? current.slice(0, 4)),
    year => prepareBookingValueReport({ sql: `CASE WHEN ${allowed} THEN ${BATCH_VIEWER.organization} END` }, Number(year)),
    async (plan, { organization, userId, rows }) => {
      await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
      return plan.read(rows, organization.id, organization.vertical, locale)
    })
}

/** Transactions, their pictures and the visible location filter are one authorized screen read. */
export async function readDashboardTransactions(event: H3Event, query: Record<string, unknown>) {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const plan = prepareDashboardTransactions(event, query)
  return plan.read(await readDashboardMemberResources(event, { slug }, plan.queries))
}

/**
 * Transactions and the location filter as statements read under the viewer's membership, in a screen's batch or on their own. `from` and `through`
 * are the business's own days; without them the period is its last 12 months, this one included, read in its clock once the batch has read it.
 */
export function prepareDashboardTransactions(event: H3Event, query: Record<string, unknown>) {
  for (const key of ['from', 'through', 'to', 'after', 'location_id', 'q'] as const) {
    if (query[key] !== undefined && (typeof query[key] !== 'string' || !query[key].trim())) throw new HTTPError({ statusCode: 400, message: `A valid ${key} is required`, data: { code: 'INVALID_QUERY', field: key } })
  }
  if (query.earnings_type !== undefined && query.earnings_type !== 'paid' && query.earnings_type !== 'refunded') throw new HTTPError({ statusCode: 400, message: 'Choose a valid earnings type', data: { code: 'INVALID_QUERY', field: 'earnings_type' } })
  const now = new Date()
  const limit = query.limit === undefined ? undefined : typeof query.limit === 'string' && /^\d+$/.test(query.limit) ? Number(query.limit) : NaN
  // The released Android app names its days as the UTC midnights they start on, the last one past the period (`to`), and lists Blawby payments alone:
  // it was built before the list held the ones a host records, and refuses a refund with no payment on its line.
  const [start, end] = [query.from, query.to].map(at => typeof at === 'string' ? /^(\d{4}-\d{2}-\d{2})T00:00(?::00(?:\.000)?)?Z$/.exec(at)?.[1] : undefined)
  if (query.to !== undefined && !(start && end && isValidCalendarDate(start) && isValidCalendarDate(end))) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid period', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'to' } })
  const asked = start && end ? { from: start, through: addLocalDays(end, -1) } : { from: query.from as string | undefined, through: query.through as string | undefined }
  // Before the business's clock is read, its 12 months start in the month any clock is in now, eleven back, and end on the day any clock is on.
  const months = businessMonthCandidates(now)
  const plan = preparePaymentTransactions({ sql: BATCH_VIEWER.organization }, {
    from: asked.from ?? `${shiftMonth(months[0]!, -11)}-01`, through: asked.through ?? localDateAt(now, 'Etc/GMT-14'),
    ...asked.from ? {} : { from_latest: `${shiftMonth(months.at(-1)!, -11)}-01` }, ...asked.through ? {} : { through_earliest: localDateAt(now, 'Etc/GMT+12') },
    after: query.after as string | undefined, limit, location_id: query.location_id as string | undefined, earnings_type: query.earnings_type as 'paid' | 'refunded' | undefined, q: query.q as string | undefined,
    ...query.view === 'transactions_export' ? { all: true as const } : {}, blawby_only: query.to !== undefined,
  })
  const locations = prepareDashboardLocationsResource({ sql: BATCH_VIEWER.organization })
  return { queries: [...plan.queries, ...locations.queries], async read({ db, env, organization, userId, rows }: Pick<MemberResources, 'db' | 'env' | 'organization' | 'userId' | 'rows'>) {
    await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
    await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
    const timezone = organization.timezone
    const period = { from: asked.from ?? `${shiftMonth(businessMonth(now, timezone), -11)}-01`, through: asked.through ?? localDateAt(now, timezone) }
    return { ...plan.read(rows.slice(0, plan.queries.length), organization.slug, { timezone, ...period }), from: period.from, through: period.through,
      locations: locations.read(rows.slice(plan.queries.length), organization.id).locations }
  } }
}

const shiftMonth = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7)

type FinancialPage = { rows: Array<{ id: string }>; next_cursor: string | null; source: string; refreshed_at: string }

/** A page of a business's refunds or disputes, newest first, each with the buyer, what was paid for and the booking's dates; after a cursor, a statement first says the cursor is the business's. */
function financialPageQueries(table: 'payment_refunds' | 'payment_disputes', organization: string, after: string | undefined) {
  const refundDetails = table === 'payment_refunds' ? `, ${paymentTimezoneSql('p')} AS payment_timezone, CASE WHEN r.id=(
    SELECT latest.id FROM payment_refunds latest WHERE latest.payment_id=p.id ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1
  ) THEN p.fee_returns_json END AS fee_returns_json` : ''
  const page = `SELECT r.*,p.currency,p.subject_type,p.subject_id${refundDetails},json_extract(p.price_snapshot_json,'$.title') AS title,${PAYER_NAME_SQL} AS buyer_name,${PAYER_IMAGE_SQL} AS buyer_image,b.starts_at,b.ends_at,${PAID_FOR_SQL}
    FROM ${table} r JOIN payments p ON p.id=r.payment_id LEFT JOIN bookings b ON p.subject_type='booking' AND b.id=p.subject_id AND b.organization_id=p.organization_id WHERE p.organization_id=${organization}`
  if (!after) return [{ query: `${page} ORDER BY r.updated_at DESC,r.id DESC LIMIT 101`, params: [] }]
  const cursor = `(SELECT c.updated_at FROM ${table} c JOIN payments cp ON cp.id=c.payment_id WHERE cp.organization_id=${organization} AND c.id=?)`
  return [{ query: `SELECT 1 AS found FROM ${table} c JOIN payments cp ON cp.id=c.payment_id WHERE cp.organization_id=${organization} AND c.id=?`, params: [after] },
    { query: `${page} AND (r.updated_at<${cursor} OR (r.updated_at=${cursor} AND r.id<?)) ORDER BY r.updated_at DESC,r.id DESC LIMIT 101`, params: [after, after, after] }]
}

/** Refunds and disputes, a page of each, as statements read under the viewer's membership. */
export function prepareDashboardRefunds(after: { refunds?: string; disputes?: string }) {
  const scoped = (action: 'read' | 'disputes') => `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: [action] }))} THEN ${BATCH_VIEWER.organization} END`
  const parts = [financialPageQueries('payment_refunds', scoped('read'), after.refunds), financialPageQueries('payment_disputes', scoped('disputes'), after.disputes)]
  return { queries: parts.flat(), async read({ db, env, organization, userId, rows }: Pick<MemberResources, 'db' | 'env' | 'organization' | 'userId' | 'rows'>): Promise<[FinancialPage, FinancialPage]> {
    await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env }))
    const principal = { organizationId: organization.id, userId, role: organization.role }
    await authorizePayments(principal, 'read')
    await authorizePayments(principal, 'disputes')
    let at = 0
    const [refunds, disputes] = parts.map(part => {
      const own = rows.slice(at, at += part.length)
      if (part.length === 2 && !own[0]!.results.length) throw new HTTPError({ statusCode: 404, statusMessage: 'Financial page cursor not found' })
      const page = own.at(-1)!.results as Array<{ id: string }>
      return { rows: page.slice(0, 100), next_cursor: page.length > 100 ? page[99]!.id : null, source: 'Stripe authenticated projections', refreshed_at: new Date().toISOString() }
    })
    return [refunds!, disputes!]
  } }
}

/** The Earnings and Payments reads behind `/api/dashboard/payments` and the screens that show them, by `view`. Returns a Response only for the CSV export. */
export async function readPaymentsView(event: H3Event, query: Record<string, unknown>): Promise<unknown> {
 if(query.view==='transactions' && typeof query.payment_id!=='string'){
  const data = await readDashboardTransactions(event, query)
  return { ...data, payments: data.payments.map(({ guest_image_url: _guestImage, ...payment }) => payment) }
 }
 if(query.view==='transactions_export'){
  const data=await readDashboardTransactions(event,query)
  return new Response(transactionsCsv(data.payments,applicationLocale(event)),{headers:{'content-type':'text/csv; charset=utf-8','cache-control':'private, no-store'}})
 }
 if(query.view==='booking_value')return (await readDashboardBookingValue(event,query))
 if(query.view==='overview')return (await readDashboardEarningsOverview(event,query))
 if(query.view==='performance' && typeof query.payment_id!=='string' && (query.after===undefined || (typeof query.after==='string' && query.after))) return (await readDashboardEarnings(event,query))
 if(query.view==='payouts'||query.view==='payout'||query.view==='payout_export'){
  if(query.after!==undefined&&(typeof query.after!=='string'||!query.after))throw new HTTPError({statusCode:400,statusMessage:'Valid page cursor is required'})
  const filters=payoutFilters(query)
  const {db,env,principal,accounts}=await readDashboardPayoutAccount(event)
  if(query.view==='payout_export')return new Response(await paymentPayoutExport(env,principal,accounts,filters),{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="payouts.csv"','cache-control':'private, no-store'}})
  if(query.view==='payout'){
   if(typeof query.payout_id!=='string'||!query.payout_id)throw new HTTPError({statusCode:400,statusMessage:'Payout is required'})
   return (await paymentPayoutDetail(db,env,principal,accounts,query.payout_id))
  }
  return (await paymentPayouts(env,principal,accounts,typeof query.after==='string'?query.after:undefined,filters))
 }
 const {db,organization,userId}=await getDashboardContext(event,{})
 const principal={organizationId:organization.id,userId,role:organization.role}
 await authorizePayments(principal,'read')
 if(query.after!==undefined&&(typeof query.after!=='string'||!query.after))throw new HTTPError({statusCode:400,statusMessage:'Valid page cursor is required'})
 const after=typeof query.after==='string'?query.after:undefined
 if(typeof query.payment_id==='string'){
  if(query.view==='destination')return (await paymentTransactionDestination(db,organization.id,organization.slug,query.payment_id))
  return (await readPaymentDetails(db,organization.id,query.payment_id))
 }

 if(query.view==='refunds' || query.view==='disputes'){
  if(query.view==='disputes') await authorizePayments(principal,'disputes')
  const table=query.view==='refunds'?'payment_refunds':'payment_disputes'
  const cursor=after?await queryFirst<{id:string;updated_at:string}>(db,`SELECT r.id,r.updated_at FROM ${table} r JOIN payments p ON p.id=r.payment_id WHERE p.organization_id=? AND r.id=?`,[organization.id,after]):null
  if(after&&!cursor)throw new HTTPError({statusCode:404,statusMessage:'Financial page cursor not found'})
  const rows=await queryAll<{id:string}>(db,`SELECT r.*,p.currency,p.subject_type,p.subject_id FROM ${table} r JOIN payments p ON p.id=r.payment_id WHERE p.organization_id=?${cursor?' AND (r.updated_at<? OR (r.updated_at=? AND r.id<?))':''} ORDER BY r.updated_at DESC,r.id DESC LIMIT 101`,[organization.id,...(cursor?[cursor.updated_at,cursor.updated_at,cursor.id]:[])])
  return ({rows:rows.slice(0,100),next_cursor:rows.length>100?rows[99]!.id:null,source:'Stripe authenticated projections',refreshed_at:new Date().toISOString()})
 }
 throw new HTTPError({statusCode:400,statusMessage:'Choose what to read about payments',data:{code:'INVALID_QUERY',field:'view'}})
}

/** A refund authorization an owner is asked to approve, on its own request. */
export async function readRefundAuthorization(event: H3Event, id: unknown) {
 const slug = dashboardOrgQueryParam(event)
 if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
 if(typeof id!=='string') throw new HTTPError({statusCode:400,statusMessage:'Authorization ID required'})
 const plan = prepareRefundAuthorization(id)
 const { fee_returns: _feeReturns, voucher_redeemed: _voucherRedeemed, paid_for: _paidFor, guest_name: _guestName, guest_image_url: _guestImage, buyer_image: _buyerImage, ...authorization } = await plan.read(await readDashboardMemberResources(event, { slug }, plan.queries))
 return authorization
}

/**
 * A refund authorization the viewer was asked to approve, with who paid and what they paid for, as the refunds list names them. A refund's amount is
 * its own, or, for the full remainder, what Stripe still holds on the charge, read from stored rows: the captured amount less every refund that has
 * not failed or been canceled. Pending ones count, as Stripe's `amount_refunded` does, and so does one still being created: its row is written
 * before Stripe is asked, so the next approval cannot offer money already refunded. Declining or cancelling a booking refunds every payment still
 * holding money on it (visit-refund.ts), so its `payments` are those rows, read by the same selection, and its amount is their total.
 */
export function prepareRefundAuthorization(id: string) {
 const approval = { query: `SELECT a.id,a.action,a.amount,a.note,a.payment_id,a.expires_at,p.currency,p.subject_type,p.subject_id,json_extract(p.price_snapshot_json,'$.title') AS title,${PAYER_NAME_SQL} AS buyer_name,${PAYER_IMAGE_SQL} AS buyer_image,CASE WHEN b.id IS NOT NULL THEN ${PAYMENT_GUEST_SQL('name')} END AS guest_name,(SELECT u.image FROM user u WHERE u.id=b.user_id) AS guest_image_url,b.starts_at,b.ends_at,${PAID_FOR_SQL},p.created_at,json_extract(p.price_snapshot_json,'$.fee_terms_version') AS fee_terms_version,CASE WHEN a.action='refund' THEN NULL ELSE (SELECT json_group_array(json_object('id',v.id,'amount',v.captured_amount-v.refunded_amount,'created_at',v.created_at,'fee_terms_version',json_extract(v.price_snapshot_json,'$.fee_terms_version'))) FROM (SELECT id,captured_amount,refunded_amount,created_at,price_snapshot_json FROM payments WHERE organization_id=p.organization_id AND subject_type='booking' AND subject_id=p.subject_id AND captured_amount>refunded_amount ORDER BY created_at, id) v) END AS booking_payments,p.captured_amount-COALESCE((SELECT SUM(r.amount) FROM payment_refunds r WHERE r.payment_id=p.id AND r.status NOT IN ('failed','canceled')),0) AS remaining,CASE WHEN p.subject_type='order' THEN ${voucherSaleSql} END AS voucher_sale FROM payment_authorizations a JOIN payments p ON p.id=a.payment_id LEFT JOIN bookings b ON p.subject_type='booking' AND b.id=p.subject_id AND b.organization_id=p.organization_id WHERE a.id=? AND a.organization_id=${BATCH_VIEWER.organization} AND a.user_id=${BATCH_VIEWER.user} AND a.expires_at>? AND a.consumed_at IS NULL`, params: [id, new Date().toISOString()] }
 return { queries: [approval], async read({ db, env, organization, userId, rows }: Pick<MemberResources, 'db' | 'env' | 'organization' | 'userId' | 'rows'>) {
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env }))
  await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'refund')
  const found = rows[0]!.results[0] as { id: string; action: string; amount: number | null; note: string | null; payment_id: string; expires_at: string; currency: string; subject_type: string; subject_id: string | null
    title: string; buyer_name: string | null; buyer_image: string | null; guest_name: string | null; guest_image_url: string | null; starts_at: string | null; ends_at: string | null; timezone: string | null; created_at: string; booking_payments: string | null; remaining: number; fee_terms_version: string | null; voucher_sale: string | null } & PaidFor | undefined
  if (!found) throw new HTTPError({ statusCode: 404, statusMessage: 'Refund authorization is unavailable' })
  const { remaining, created_at, booking_payments, fee_terms_version, voucher_sale, booked_name, booked_from, booked_until, period_start, period_end, ...row } = found
  const amount = row.amount ?? remaining
  const payments = booking_payments === null ? [{ id: row.payment_id, amount, created_at, fee_terms_version }]
    : JSON.parse(booking_payments) as Array<{ id: string; amount: number; created_at: string; fee_terms_version: string | null }>
  // A refund past what the sale's vouchers can still spend gives back money bookings already used.
  const sale = voucher_sale ? JSON.parse(voucher_sale) as { redeemed: number; unspent: number } : null
  return { ...row, voucher_redeemed: sale && amount > sale.unspent ? sale.redeemed : 0, paid_for: { booked_name, booked_from, booked_until, timezone: row.timezone, period_start, period_end }, fee_returns: payments.some(refundsPaymentFee), amount: booking_payments === null ? amount : payments.reduce((sum, entry) => sum + entry.amount, 0),
    payments: payments.map(({ id, amount, created_at }) => ({ id, amount, created_at })) }
 } }
}
