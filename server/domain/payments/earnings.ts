import { earnedRefundedSql, earnedSql, readFeeReturns, refundableSql } from './fee-treatment'
import { bookingDay } from '~/server/domain/requests'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { channelReservationLabelKey, paidEarnings, type EarningsPerformance, type PaidFor, type PayoutDetail, type PayoutItem, type BookingValueReport, type TransactionRow } from '~/shared/earnings-display'
import type Stripe from 'stripe'
import { HTTPError } from 'nitro'
import { executeBatch, MERGED_SET, mergeStatements, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { ownerPicturesFromRows } from '~/server/notifications/hero'
import { mediaPlacementsJsonSql, mediaPlacementsQuery, productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { findOnStripeAccounts, paymentsStripe, type ServicedStripeAccount } from '~/server/utils/stripe-connect'
import { currencyFractionDigits, type CurrencyCode } from '~/shared/currencies'
import { paymentMoney, paymentTransactionPath } from '~/shared/payment-display'
import { hasPayments } from '~/shared/offers'
import { platformText } from '~/shared/platform-locales'
import type { ProductKind } from '~/shared/product-details'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { channelReservationAmountQuery, channelReservationAmounts, staySegmentShares, staySegmentsFrom, staySegmentsSql } from '~/server/domain/stays'
import { addLocalDays, isValidCalendarDate, localDateAt } from '~/utils/timezone'
import type { CloudflareEnv } from '~/server/utils/auth'
import { searchFieldsMatchSql } from '~/server/domain/search'
import { mediaStillUrl, OWNER_PICTURE_SLOT, resolveOwnerPicture } from '~/shared/media-placement-contract'
import { authorizePayments, ONGOING_RENT_SQL, PAYER_IMAGE_SQL, PAYER_NAME_SQL, PAYMENT_GUEST_SQL, type FinancialPrincipal, type Payment, type VisiblePayment } from './index'

/**
 * The Earnings screens as Airbnb draws them: a payment leads with the picture
 * of what was sold, a month has a total, and a payout lists what it carried.
 * Everything here is read from the payments the business already holds and
 * from Stripe; nothing is stored.
 */

interface PaymentPicture {
  title: string; image_url: string | null; name: string | null; starts_at: string | null; ends_at: string | null; timezone: string | null
  booking_id: string | null; buyer_name: string | null
  /** Who the booking is for; none for a payment that is not a booking's. */
  guest_name: string | null; guest_image_url: string | null; buyer_image: string | null
}

type PaymentSubject = Omit<PaymentPicture, 'title' | 'image_url'> & { id: string; product_id: string | null }
const paymentProductSql = "COALESCE(b.product_id, json_extract(p.price_snapshot_json, '$.product_id'), json_extract(p.price_snapshot_json, '$.membership.product_id'))"
const paymentBookingJoin = "LEFT JOIN bookings b ON p.subject_type = 'booking' AND b.id = p.subject_id AND b.organization_id = p.organization_id"

/**
 * What payment `p` is for, as a screen names it: the home the guest is at now (or the place of a table), the days of booking `b` to the day the guest
 * left, with no last day while its rent has none, and for a month of a stay paid monthly, the month that payment covers.
 */
const paidPeriodSql = (key: string) => `COALESCE(json_extract(p.price_snapshot_json, '$.installment.${key}'), json_extract(p.price_snapshot_json, '$.installments[0].${key}')) AS ${key}`
const BOOKED_NAME_SQL = `(SELECT CASE booked.kind WHEN 'table' THEN (SELECT l.title FROM business_locations l WHERE l.organization_id = b.organization_id AND l.id = b.location_id) ELSE booked.name END
  FROM products booked WHERE booked.organization_id = b.organization_id AND booked.id = b.product_id) AS booked_name`
// The booked product's own name, which a booking always has: what a recorded payment is called when its booking names no place.
const BOOKED_PRODUCT_SQL = '(SELECT product.name FROM products product WHERE product.organization_id = b.organization_id AND product.id = b.product_id) AS title'
/** What was taken from payment `p` in fees, less what of them came back. A fee settled in another currency, or billed apart from the payment, is no part of its amount. */
const PAYMENT_FEES_SQL = `(COALESCE(CASE WHEN json_extract(p.capture_balance_json, '$.currency') = p.currency THEN json_extract(p.capture_balance_json, '$.deducted_fee_amount') END, 0)
  - COALESCE((SELECT SUM(json_extract(credit.value, '$.amount')) FROM json_each(p.fee_returns_json, '$.amounts') credit WHERE json_extract(credit.value, '$.currency') = p.currency), 0))`
/** What the business receives of payment `p`, less only the refunds Stripe has confirmed and a deposit it holds for the guest: the one figure its line in Transactions, its own page and the month it is in all show. */
const PAYMENT_NET_SQL = `(${refundableSql('p')} - ${PAYMENT_FEES_SQL})`
export const PAID_FOR_SQL = `${BOOKED_NAME_SQL},
  b.starts_at AS booked_from, CASE WHEN b.product_session_id IS NULL AND NOT ${ONGOING_RENT_SQL} THEN COALESCE(b.actual_check_out_date, b.ends_at) END AS booked_until, b.timezone,
  ${paidPeriodSql('period_start')}, ${paidPeriodSql('period_end')}`

function paymentSnapshot(payment: Pick<Payment, 'id' | 'price_snapshot_json'>) {
  const snapshot: unknown = JSON.parse(payment.price_snapshot_json)
  if (!snapshot || typeof snapshot !== 'object' || !('title' in snapshot) || typeof snapshot.title !== 'string' || !snapshot.title.trim()) throw new Error(`Payment ${payment.id} has no immutable title`)
  return snapshot as { title: string; stay?: unknown }
}

/** The one picture a payment's line draws of what it paid for: the slot an owner's picture comes from, and only what names its file. A home's other photos are not read. */
function paymentPictureQuery(organizationId: string | { sql: string }, ownerType: 'product' | 'business_location', owners: { sql: string; params: unknown[] }): BatchQuery {
  const placed = mediaPlacementsQuery({ organizationId, ownerType, owners, slot: OWNER_PICTURE_SLOT[ownerType]! })
  return { query: `SELECT owner_id, slot, kind, public_url, thumbnail_url FROM (${placed.query})`, params: placed.params }
}
function paymentPictureUrls(ownerType: 'product' | 'business_location', rows: D1Result) {
  const placed = rows.results as Array<{ owner_id: string; slot: string; kind: string; public_url: string | null; thumbnail_url: string | null }>
  for (const { owner_id, public_url } of placed) if (!public_url) throw new Error(`The picture of ${ownerType} ${owner_id} has no public URL`)
  return new Map([...Map.groupBy(placed, row => row.owner_id)].map(([id, own]) => [id, mediaStillUrl(resolveOwnerPicture(ownerType, own, []))]))
}

/** The payment's immutable title, its subject's picture and dates, and who paid when the list presents them. */
function preparePaymentPictures(organizationId: string | { sql: string }, selection: { from?: string; sql: string; params: unknown[] }, includeBuyer: boolean) {
  const from = `${selection.from ?? 'payments p'} ${paymentBookingJoin}`
  const subjects: BatchQuery = {
    query: `
    SELECT p.id, b.id AS booking_id, ${paymentProductSql} AS product_id, pr.name, b.starts_at, b.ends_at, b.timezone,
      ${includeBuyer ? PAYER_NAME_SQL : 'NULL'} AS buyer_name, ${includeBuyer ? `CASE WHEN b.id IS NOT NULL THEN ${PAYMENT_GUEST_SQL('name')} END` : 'NULL'} AS guest_name,
      ${includeBuyer ? '(SELECT u.image FROM user u WHERE u.id=b.user_id)' : 'NULL'} AS guest_image_url, ${includeBuyer ? PAYER_IMAGE_SQL : 'NULL'} AS buyer_image
      FROM ${from}
      LEFT JOIN products pr ON pr.id = ${paymentProductSql} AND pr.organization_id = p.organization_id
     WHERE ${selection.sql}`, params: selection.params
  }
  const media = (ownerType: 'product' | 'business_location', sql: string) => paymentPictureQuery(organizationId, ownerType, { sql, params: selection.params })
  const products = media('product', `SELECT ${paymentProductSql} FROM ${from} WHERE ${selection.sql}`)
  const locations = media('business_location', `SELECT p.location_id FROM ${from} WHERE ${selection.sql} AND b.id IS NULL AND json_type(p.price_snapshot_json, '$.stay') IS NOT NULL`)
  return {
    queries: [subjects, products, locations], read(payments: readonly Pick<Payment, 'id' | 'location_id' | 'price_snapshot_json'>[], [subjectRows, productMedia, locationMedia]: D1Result[]) {
      const subjects = subjectRows!.results as PaymentSubject[]
      const byId = new Map(subjects.map(row => [row.id, row]))
      const entries = payments.map(payment => {
        const snapshot = paymentSnapshot(payment)
        const subject = byId.get(payment.id)
        if (!subject) throw new Error(`Payment ${payment.id} is missing from its business`)
        return { id: payment.id, title: snapshot.title, subject, locationId: !subject.booking_id && 'stay' in snapshot ? payment.location_id : null }
      })
      const products = paymentPictureUrls('product', productMedia!)
      const locations = paymentPictureUrls('business_location', locationMedia!)
      return new Map(entries.map(({ id, title, subject, locationId }) => {
        const { product_id, booking_id, buyer_name, guest_name, guest_image_url, buyer_image, name, starts_at, ends_at, timezone } = subject
        const image = product_id ? products.get(product_id) : locationId ? locations.get(locationId) : null
        return [id, { title, image_url: image ?? null, booking_id, buyer_name, guest_name, guest_image_url, buyer_image, name, starts_at, ends_at, timezone }]
      }))
    }
  }
}

async function paymentPictures(db: DbClient, organizationId: string, payments: readonly Pick<Payment, 'id' | 'location_id' | 'price_snapshot_json'>[], includeBuyer = false) {
  if (!payments.length) return new Map<string, PaymentPicture>()
  const plan = preparePaymentPictures(organizationId, { sql: 'p.organization_id = ? AND p.id IN (SELECT value FROM json_each(?))', params: [organizationId, JSON.stringify(payments.map(payment => payment.id))] }, includeBuyer)
  return plan.read(payments, await executeBatch(db, plan.queries, { operation: 'read payment pictures' }))
}

export function preparePaymentPerformance(
  organization: string | { sql: string }, year: number, month: string, payoutAccess: boolean | { sql: string }, comparison = false,
) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new HTTPError({ statusCode: 400, statusMessage: 'Valid year is required', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'year' } })
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !month.startsWith(`${year}-`)) throw new HTTPError({ statusCode: 400, statusMessage: 'Valid month within the requested year is required', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'month' } })
  if (comparison && year <= 2000) throw new HTTPError({ statusCode: 400, message: 'Comparison requires a year after 2000', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'year' } })
  const org = typeof organization === 'string' ? '?' : organization.sql
  const orgParams = typeof organization === 'string' ? [organization] : []
  const payoutGuard = typeof payoutAccess === 'boolean' ? payoutAccess ? '1' : '0' : payoutAccess.sql
  const [monthYear, monthNumber] = month.split('-').map(Number)
  // The month in the business's reporting clock: SQL reads a day wider either side and `read` keeps the payments made in it there.
  const period = `FROM payments p ${paymentBookingJoin}
    WHERE p.organization_id = ${org} AND p.created_at >= ? AND p.created_at < ? AND p.captured_amount > 0`
  const periodParams = [...orgParams, new Date(Date.UTC(monthYear!, monthNumber! - 1, 0)).toISOString(), new Date(Date.UTC(monthYear!, monthNumber!, 2)).toISOString()]
  // What the host recorded in the month, by the day it was paid, as the month's paid amount counts it (`paymentMonthsQuery`).
  const recorded = `FROM offline_payments op JOIN bookings b ON b.organization_id = op.organization_id AND b.id = op.booking_id
    WHERE op.organization_id = ${org} AND op.purpose IN ('payment', 'deposit_withheld', 'deposit_nonrefundable') AND op.paid_on >= ? AND op.paid_on < ?`
  const recordedParams = [...orgParams, `${month}-01`, new Date(Date.UTC(monthYear!, monthNumber!, 1)).toISOString().slice(0, 10)]
  const imagesFor = (ownerType: 'product' | 'business_location', selection: string, params = periodParams) =>
    mediaPlacementsQuery({ organizationId: organization, ownerType, includeOrganizationFallback: false, owners: { sql: selection, params } })
  const queries = [...earningsYearQueries(organization, year),
  {
    query: `SELECT p.id, p.location_id, p.price_snapshot_json, ${refundableSql('p')} AS kept, ${PAYMENT_NET_SQL} AS net, p.tax_amount, p.created_at, p.currency,
        b.id AS booking_id, ${paymentProductSql} AS product_id, ${BOOKED_NAME_SQL} ${period} ORDER BY p.created_at DESC, p.id DESC`, params: periodParams
  },
  {
    query: `SELECT o.default_currency, o.vertical, o.timezone, CASE WHEN ${payoutGuard} THEN EXISTS (
      SELECT 1 FROM stripe_connected_accounts s WHERE s.organization_id = o.id AND s.status = 'ready'
    ) END AS payouts_connected, EXISTS (SELECT 1 FROM stripe_connected_accounts s WHERE s.organization_id = o.id) AS payouts_account,
      CASE WHEN ${payoutGuard} THEN (SELECT json_group_array(json_object('stripe_account_id', stripe_account_id, 'retained_at', retained_at)) FROM (
        SELECT stripe_account_id, retained_at FROM payment_servicing_tenants WHERE organization_id = o.id ORDER BY retained_at DESC)) END AS previous_accounts
      FROM organization o WHERE o.id = ${org}`, params: orgParams
  },
  imagesFor('product', `SELECT ${paymentProductSql} ${period} AND ${paymentProductSql} IS NOT NULL UNION SELECT b.product_id ${recorded}`, [...periodParams, ...recordedParams]),
  imagesFor('business_location', `SELECT p.location_id ${period} AND b.id IS NULL AND json_type(p.price_snapshot_json, '$.stay') IS NOT NULL`),
  {
    query: `SELECT b.id AS booking_id, b.product_id, ${BOOKED_PRODUCT_SQL}, ${BOOKED_NAME_SQL}, op.period_start, op.payment_id, op.amount_minor AS paid ${recorded} ORDER BY op.created_at, op.amount_minor < 0, op.id`, params: recordedParams
  },
  ...(comparison ? earningsYearQueries(organization, year - 1) : []),
  ]
  return { queries, read }

  function read([yearPayments, yearChannels, monthResult, organizationResult, productMedia, locationMedia, recordedResult, comparisonPayments, comparisonChannels]: D1Result[], organizationId: string, locale = 'en'): EarningsPerformance {
    const account = organizationResult!.results[0] as { default_currency: string; vertical: string; timezone: string; payouts_connected: number | null; payouts_account: number; previous_accounts: string | null } | undefined
    if (!account) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
    const previousAccounts = JSON.parse(account.previous_accounts ?? '[]') as NonNullable<EarningsPerformance['previous_accounts']>
    const { currencies, months: earned } = earningsYear([yearPayments!, yearChannels!], year, account.timezone)
    const recordedMonths = recordedResult!.results as Array<{ booking_id: string; product_id: string; title: string; booked_name: string | null; period_start: string | null; payment_id: string | null; paid: number }>
    const allocations = Map.groupBy(recordedMonths, row => row.payment_id)
    // What a payment kept of a deposit is part of what it earned. Another pane reads the same rows, so they are never changed.
    const payments = (monthResult!.results as Array<Pick<Payment, 'id' | 'location_id' | 'price_snapshot_json' | 'created_at' | 'currency'>
      & { kept: number; net: number; tax_amount: number; booking_id: string | null; product_id: string | null } & Pick<PaidFor, 'booked_name'>>).flatMap(payment => {
      if (!bookingDay(payment.created_at, account.timezone).startsWith(month)) return []
      const allocated = (allocations.get(payment.id) ?? []).reduce((sum, row) => sum + row.paid, 0)
      allocations.delete(payment.id)
      return [{ ...payment, kept: payment.kept + allocated, net: payment.net + allocated }]
    })
    const productIds = [...payments, ...recordedMonths].flatMap(({ product_id }) => product_id ? [product_id] : [])
    const locationIds = payments.flatMap(payment => payment.location_id ? [payment.location_id] : [])
    const products = ownerPicturesFromRows(organizationId, 'product', productIds, productMedia!.results, false)
    const locations = ownerPicturesFromRows(organizationId, 'business_location', locationIds, locationMedia!.results, false)
    const byTitle = new Map<string, { title: string; image_url: string | null; paid: number; count: number }>()
    // What the month received, payment by payment. One given back whole is not counted or averaged, but a fee it cost is still its offering's.
    const kept = payments.filter(payment => payment.kept > 0)
    for (const payment of payments.filter(payment => payment.net !== 0)) {
      const counts = payment.kept > 0 ? 1 : 0
      const snapshot = paymentSnapshot(payment)
      // An order earns for each product it sold, not under its "X and 1 more" title: what it kept is shared across its lines by their amounts.
      const order = (snapshot as { order?: { lines: Array<{ title: string; amount: number }> } }).order
      if (order?.lines.length) {
        const { net } = payment
        const total = order.lines.reduce((sum, line) => sum + line.amount, 0)
        // Each line's share is what the running total rounds up to past the lines before it, so none is below zero and they sum to what was kept.
        let through = 0, given = 0
        order.lines.forEach((line, index) => {
          through += line.amount
          const share = (index === order.lines.length - 1 ? net : total ? Math.round(net * through / total) : 0) - given
          given += share
          const entry = byTitle.get(line.title) ?? { title: line.title, image_url: null, paid: 0, count: 0 }
          entry.paid += share
          entry.count += counts
          byTitle.set(line.title, entry)
        })
        continue
      }
      const picture = payment.product_id ? products.get(payment.product_id)
        : !payment.booking_id && 'stay' in snapshot && payment.location_id ? locations.get(payment.location_id) : null
      // Every payment for a home earns for that home, under its name now, whichever month of rent it was.
      const title = payment.booked_name ?? snapshot.title
      const entry = byTitle.get(title) ?? { title, image_url: picture?.imageUrl ?? null, paid: 0, count: 0 }
      entry.paid += payment.net
      entry.count += counts
      byTitle.set(title, entry)
    }
    let count = kept.length
    let counted = kept.reduce((sum, payment) => sum + payment.net, 0)
    for (const booking of Map.groupBy(recordedMonths.filter(row => allocations.has(row.payment_id)), row => row.booking_id).values()) {
      const { product_id, booked_name, title: productTitle } = booking[0]!
      const title = booked_name ?? productTitle
      const entry = byTitle.get(title) ?? { title, image_url: products.get(product_id)?.imageUrl ?? null, paid: 0, count: 0 }
      entry.paid += booking.reduce((sum, row) => sum + row.paid, 0)
      byTitle.set(title, entry)
      // A recorded refund is its own row and names no receipt, so it gives back the latest received before it: for the month of rent it names, or for the booking
      // when it names none. More than that was received before this month, so this month's receipts stand.
      let receipts: Array<{ period: string | null; left: number }> = []
      for (const row of booking) {
        if (row.paid > 0) { receipts.push({ period: row.period_start, left: row.paid }); continue }
        const returned = receipts.filter(receipt => row.period_start === null || receipt.period === row.period_start)
        let back = -row.paid
        if (back > returned.reduce((sum, receipt) => sum + receipt.left, 0)) continue
        for (const receipt of returned.reverse()) { const taken = Math.min(back, receipt.left); receipt.left -= taken; back -= taken }
        receipts = receipts.filter(receipt => receipt.left > 0)
      }
      entry.count += receipts.length
      count += receipts.length
      counted += receipts.reduce((sum, receipt) => sum + receipt.left, 0)
    }
    const items = [...byTitle.values()].filter(item => item.paid !== 0).sort((a, b) => b.paid - a.paid)
    const currency = currencies[0] ?? account.default_currency
    const selected = earned.find(row => row.month === month)!
    const months = earned
    const previous = comparisonPayments && comparisonChannels ? earningsYear([comparisonPayments, comparisonChannels], year - 1, account.timezone) : null
    const compared = previous ? { year: year - 1, currency: previous.currencies[0] ?? currency, months: previous.months } : null
    return { presentation: dashboardPresentation, month, booking_value_title: bookingValueTitle(account.vertical, locale), ...(compared ? { comparison: compared } : {}), currency, payouts_connected: account.payouts_connected == null || !hasPayments(normalizeVertical(account.vertical) as OrganizationVertical, account.payouts_account === 1) ? null : account.payouts_connected === 1,
      ...(previousAccounts.length ? { previous_accounts: previousAccounts } : {}), months,
      tax: payments.reduce((sum, payment) => sum + payment.tax_amount, 0), items, channel_reservations: selected.channel_reservations,
      breakdown: [
        { key: 'captured_amount', label: platformText(locale, 'cms.payments_received'), display: paymentMoney(selected.paid, currency, locale) },
        { key: 'refunded_amount', label: platformText(locale, 'cms.refunds'), display: paymentMoney(-selected.refunded, currency, locale) },
        { key: 'fee_amount', label: platformText(locale, 'cms.service_fee'), display: paymentMoney(-selected.fees, currency, locale) },
        // What has arrived, as every screen without the future earnings choice shows the month: stays whose guests arrive later are not in it yet.
        ...selected.channel_reservations.filter(row => row.amount > row.upcoming).map(row => ({ key: `channel_${row.channel}`, label: platformText(locale, channelReservationLabelKey(row.channel)), display: paymentMoney(row.amount - row.upcoming, row.currency, locale) })),
        { key: 'net', label: `${platformText(locale, 'cms.total')} (${currency})`, display: paymentMoney(selected.total - selected.upcoming, currency, locale) },
      ],
      statistics: [
        { key: 'payments', label: platformText(locale, 'cms.payments'), display: new Intl.NumberFormat(locale).format(count) },
        { key: 'average_payment', label: platformText(locale, 'cms.average_payment'), display: count ? paymentMoney(Math.round(counted / count), currency, locale) : '—' },
      ],
    }
  }
}

/** Stripe owns date/status filtering and pagination; the app sends UTC calendar days. */
export function payoutFilters(query: Record<string, unknown>): Stripe.PayoutListParams {
  const status = query.status
  if (status !== undefined && (typeof status !== 'string' || !['upcoming', 'pending', 'paid', 'failed', 'canceled'].includes(status))) throw new HTTPError({ statusCode: 400, message: 'Invalid payout status', data: { code: 'INVALID_PAYOUT_FILTER', field: 'status' } })
  const boundary = (name: string) => {
    const value = query[name]
    if (value === undefined) return undefined
    if (typeof value !== 'string' || !isValidCalendarDate(value)) throw new HTTPError({ statusCode: 400, message: `${name} must be YYYY-MM-DD`, data: { code: 'INVALID_PAYOUT_FILTER', field: name } })
    return value
  }
  const from = boundary('arrival_from'), to = boundary('arrival_to')
  if (from && to && from > to) throw new HTTPError({ statusCode: 400, message: 'Start date must not follow end date', data: { code: 'INVALID_PAYOUT_FILTER', field: 'arrival_to' } })
  return {
    ...(status ? { status: status as string } : {}), ...(from || to ? {
      arrival_date: {
        ...(from ? { gte: Date.parse(`${from}T00:00:00Z`) / 1000 } : {}), ...(to ? { lt: Date.parse(`${addLocalDays(to, 1)}T00:00:00Z`) / 1000 } : {}),
      }
    } : {})
  }
}

function payoutSelection(filters: Stripe.PayoutListParams) {
  const { status, ...rest } = filters
  return {
    query: { ...rest, ...(status && status !== 'upcoming' ? { status } : {}) },
    matches: (payout: Stripe.Payout) => status !== 'upcoming' || payout.status === 'pending' || payout.status === 'in_transit',
  }
}

/** The SDK owns pagination; the CSV includes every payout matching the chosen filters, from each account the business has payments on. */
export async function paymentPayoutExport(env: CloudflareEnv, principal: FinancialPrincipal, accounts: ServicedStripeAccount[], filters: Stripe.PayoutListParams) {
  await authorizePayments(principal, 'payouts')
  if (!accounts.length) throw new HTTPError({ statusCode: 409, message: 'Set up payments before exporting payouts', data: { code: 'STRIPE_ACCOUNT_REQUIRED', field: 'stripe_account_id' } })
  const line = (cells: string[]) => cells.map(cell => {
    const escaped = /^[=+@\-\t\r]/.test(cell) ? `'${cell}` : cell
    return `"${escaped.replaceAll('"', '""')}"`
  }).join(',') + '\r\n'
  const selection = payoutSelection(filters)
  const payouts: Stripe.Payout[] = []
  for (const account of accounts) {
    for await (const payout of paymentsStripe(env, Boolean(account.livemode)).payouts.list({ ...selection.query, limit: 100 }, { stripeAccount: account.stripe_account_id })) {
      if (payout.livemode !== Boolean(account.livemode)) throw new Error('Stripe payout mode does not match connected account')
      if (selection.matches(payout)) payouts.push(payout)
    }
  }
  return [line(['Created date', 'Arrival date', 'Amount', 'Currency', 'Status', 'Payout ID']), ...payouts.sort((a, b) => b.created - a.created).map((payout) => {
    const currency = payout.currency.toUpperCase(), digits = currencyFractionDigits(currency)
    return line([new Date(payout.created * 1000).toISOString().slice(0, 10), new Date(payout.arrival_date * 1000).toISOString().slice(0, 10),
      (payout.amount / 10 ** digits).toFixed(digits), currency, payout.status, payout.id])
  })].join('')
}

const PAYOUT_PAGE = 50

/** The balance and payouts of every account the business has payments on, newest payout first. With more than one account the cursor names the last payout read of each, since Stripe pages an account by its own payouts. */
export async function paymentPayouts(env: CloudflareEnv, principal: FinancialPrincipal, accounts: ServicedStripeAccount[], after?: string, filters: Stripe.PayoutListParams = {}) {
  await authorizePayments(principal, 'payouts')
  const organizationId = principal.organizationId
  if (!accounts.length) return { organization_id: organizationId, configured: false, balance: null, payouts: [], next_cursor: null, source: 'Payment setup has not started', refreshed_at: null }
  const cursors = new Map(!after ? [] : accounts.length === 1 ? [[accounts[0]!.stripe_account_id, after]] : after.split(',').map((entry): [string, string] => {
    const [account, payout] = entry.split(':')
    if (!payout || !accounts.some(row => row.stripe_account_id === account)) throw new HTTPError({ statusCode: 400, statusMessage: 'Payout page not found; read the payouts again', data: { code: 'PAYOUT_CURSOR_NOT_FOUND', field: 'after' } })
    return [account!, payout]
  }))
  const selection = payoutSelection(filters)
  const read = await Promise.all(accounts.map(async ({ stripe_account_id: stripeAccount, livemode }) => {
    const stripe = paymentsStripe(env, Boolean(livemode)), startingAfter = cursors.get(stripeAccount)
    const [balance, payouts] = await Promise.all([stripe.balance.retrieve({}, { stripeAccount }), stripe.payouts.list({ ...selection.query, limit: PAYOUT_PAGE, ...(startingAfter ? { starting_after: startingAfter } : {}) }, { stripeAccount })])
    if (balance.livemode !== Boolean(livemode) || payouts.data.some(row => row.livemode !== Boolean(livemode))) throw new Error('Stripe payout mode does not match connected account')
    return { balance, payouts, stripeAccount }
  }))
  const merged = read.flatMap(({ payouts, stripeAccount }) => payouts.data.map(payout => ({ payout, stripeAccount }))).sort((a, b) => b.payout.created - a.payout.created)
  const page = merged.slice(0, PAYOUT_PAGE)
  for (const { payout, stripeAccount } of page) cursors.set(stripeAccount, payout.id)
  const more = merged.length > page.length || read.some(({ payouts }) => payouts.has_more)
  const total = (kind: 'available' | 'pending') => {
    const amounts = new Map<string, number>()
    for (const { currency, amount } of read.flatMap(({ balance }) => balance[kind])) amounts.set(currency, (amounts.get(currency) ?? 0) + amount)
    return [...amounts].map(([currency, amount]) => ({ currency, amount }))
  }
  return { organization_id: organizationId, configured: true, balance: { available: total('available'), pending: total('pending') }, payouts: page.map(({ payout }) => payout).filter(selection.matches),
    next_cursor: !more ? null : accounts.length === 1 ? cursors.get(accounts[0]!.stripe_account_id)! : [...cursors].map(entry => entry.join(':')).join(','), source: 'Stripe', refreshed_at: new Date().toISOString() }
}

/**
 * The payments a payout carried, matched through Stripe's balance transactions
 * to the charges this business recorded. Stripe attributes transactions only to
 * the payouts it schedules itself; a payout someone created by hand carries none.
 */
async function payoutItems(db: DbClient, stripe: Stripe, options: { stripeAccount: string }, organizationId: string, payout: Stripe.Payout): Promise<PayoutItem[]> {
  if (!payout.automatic) return []
  const transactions = await stripe.balanceTransactions.list({ payout: payout.id, type: 'charge', limit: 100 }, options).autoPagingToArray({ limit: 10000 })
  const chargeIds = transactions.map(row => {
    const id = typeof row.source === 'string' ? row.source : row.source?.id
    if (!id) throw new HTTPError({ statusCode: 502, statusMessage: 'This payout is missing the original payment', data: { code: 'PAYOUT_TRANSACTION_SOURCE_MISSING', field: `transactions.${row.id}.source` } })
    return id
  })
  if (!chargeIds.length) return []
  const selection = { sql: 'p.organization_id = ? AND p.stripe_charge_id IN (SELECT value FROM json_each(?))', params: [organizationId, JSON.stringify(chargeIds)] }
  const plan = preparePaymentPictures(organizationId, selection, true)
  const [paymentRows, ...picturesRows] = await executeBatch(db, [{ query: `SELECT p.* FROM payments p WHERE ${selection.sql}`, params: selection.params }, ...plan.queries], { operation: 'read payout payments and pictures' })
  const payments = paymentRows!.results as unknown as Payment[]
  const pictures = plan.read(payments, picturesRows)
  return payments.map((payment) => {
    const picture = pictures.get(payment.id)!
    const transaction = transactions.find(row => (typeof row.source === 'string' ? row.source : row.source?.id) === payment.stripe_charge_id)
    if (!transaction) throw new HTTPError({ statusCode: 502, statusMessage: 'This payout is missing its balance transaction', data: { code: 'PAYOUT_TRANSACTION_MISSING', field: `items.${payment.id}.amount` } })
    return { gross_amount: transaction.amount, fee_amount: transaction.fee, payment_id: payment.id, title: picture.title, image_url: picture.image_url, amount: transaction.net, currency: transaction.currency.toUpperCase(), starts_at: picture.starts_at, ends_at: picture.ends_at, timezone: picture.timezone, name: picture.name, buyer_name: picture.buyer_name }
  })
}

/** One payout as Airbnb's sheet shows it: amount, sent date, the bank it went to, and what it carried. */
export async function paymentPayoutDetail(db: DbClient, env: CloudflareEnv, principal: FinancialPrincipal, accounts: ServicedStripeAccount[], payoutId: string): Promise<PayoutDetail> {
  await authorizePayments(principal, 'payouts')
  if (!accounts.length) throw new HTTPError({ statusCode: 404, statusMessage: 'Payment setup has not started' })
  const held = await findOnStripeAccounts(env, accounts, (stripe, options) => stripe.payouts.retrieve(payoutId, {}, options))
  if (!held) throw new HTTPError({ statusCode: 404, statusMessage: 'Payout not found', data: { code: 'PAYOUT_NOT_FOUND', field: 'payout_id' } })
  const { found: payout, stripe, options } = held
  const destination = typeof payout.destination === 'string' ? payout.destination : payout.destination?.id
  if (!destination) throw new HTTPError({ statusCode: 502, statusMessage: 'This payout has no destination', data: { code: 'PAYOUT_DESTINATION_MISSING', field: 'payout.destination' } })

  const [external, items] = await Promise.all([
    stripe.accounts.retrieveExternalAccount(options.stripeAccount, destination),
    payoutItems(db, stripe, options, principal.organizationId, payout),
  ])
  const bank = external.object === 'bank_account' ? { bank_name: external.bank_name ?? null, last4: external.last4 } : null
  return {
    id: payout.id,
    amount: payout.amount,
    currency: payout.currency.toUpperCase(),
    status: payout.status,
    arrival_date: payout.arrival_date,
    created: payout.created,
    bank,
    items,
    failure_code: payout.failure_code ?? null,
    failure_message: payout.failure_message ?? null,
  }
}


/** Links from payout and refund detail only need the record the transaction paid. */
export async function paymentTransactionDestination(db: DbClient, organizationId: string, organizationSlug: string, paymentId: string) {
  const plan = paymentDestinationQuery(organizationId, paymentId)
  return paymentDestinationFrom(await queryFirst(db, plan.query, plan.params), organizationSlug, paymentId)
}

/** The booking a payment paid for, if it paid for one, with who it is for, the picture of what they booked and when, its confirmation code, the nights its checkout priced, and the fees taken from the payment; `organization` is the business's id, or SQL naming it for a caller's batch. */
export function paymentDestinationQuery(organization: string | { sql: string }, paymentId: string): BatchQuery {
  const pictures = mediaPlacementsJsonSql({ organizationId: { sql: 'p.organization_id' }, ownerType: 'product',
    owners: { placementIds: `SELECT ${productCoverPlacementIdSql('b.organization_id', 'b.product_id')} AS id`, driveFromIds: true } })
  return { query: `SELECT b.id AS booking_id, b.product_id, b.party_size + COALESCE(b.infants, 0) AS party_size, ${pictures.query} AS pictures, ${PAYMENT_GUEST_SQL('name')} AS guest_name, (SELECT u.image FROM user u WHERE u.id=b.user_id) AS guest_image_url, ${PAID_FOR_SQL}, b.channel_booking_id, json_extract(p.price_snapshot_json, '$.stay.nightly') AS nightly_json,
      (SELECT k.kind FROM products k WHERE k.organization_id = b.organization_id AND k.id = b.product_id) AS booked_kind, p.capture_balance_json, p.fee_returns_json, ${PAYMENT_NET_SQL} AS net_amount, ${refundableSql('p')} AS refundable_minor, json_extract(p.price_snapshot_json, '$.request.covers') AS covers_json,
      (SELECT json_group_object(refund_id, -amount_minor) FROM offline_payments WHERE payment_id = p.id AND purpose = 'deposit' AND refund_id IS NOT NULL) AS deposit_refunds_json,
      (SELECT json_group_array(json_object('currency', currency, 'amount', amount)) FROM (SELECT c.currency, SUM(c.amount) AS amount FROM payment_cost_snapshots c WHERE c.payment_id = p.id AND c.billing_basis_json IS NOT NULL GROUP BY c.currency)) AS billed_costs_json
      FROM payments p ${paymentBookingJoin} WHERE p.organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND p.id = ?`,
    params: [...pictures.params ?? [], ...(typeof organization === 'string' ? [organization] : []), paymentId] }
}

/** Where a payment's record is: the booking it paid for, or the purchase itself. */
export function paymentDestinationFrom(row: unknown, organizationSlug: string, paymentId: string) {
  if (!row) throw new HTTPError({ statusCode: 404, statusMessage: 'Payment not found' })
  return { to: paymentTransactionPath(organizationSlug, paymentId, (row as PaymentDestinationRow).booking_id) }
}
export type PaymentDestinationRow = PaidFor & { party_size: number | null; booking_id: string | null; product_id: string | null; pictures: string; guest_name: string | null; guest_image_url: string | null; channel_booking_id: string | null; nightly_json: string | null; booked_kind: ProductKind | null; capture_balance_json: string | null; fee_returns_json: string | null; billed_costs_json: string; net_amount: number
  /** What a refund can still take of it, the deposit in it left out. */
  refundable_minor: number
  /** The lines of the request it paid, and what each refund returned of its deposit. */
  covers_json: string | null; deposit_refunds_json: string }

/** The month's transactions as Airbnb's list reads them: the picture, the buyer, and the record each opens. */
export async function paymentTransactions(db: DbClient, principal: FinancialPrincipal, organizationSlug: string, page: { payments: VisiblePayment[]; next_cursor: string | null }) {
  const pictures = await paymentPictures(db, principal.organizationId, page.payments, true)
  return paymentTransactionsFrom(organizationSlug, page, pictures)
}

/** The quarter hour an instant falls in: every UTC offset is a whole number of quarter hours, so it names one local day and month in any clock. */
const quarterHourSql = (column: string) => `strftime('%Y-%m-%dT%H:', ${column}) || printf('%02d', CAST(strftime('%M', ${column}) AS INTEGER) / 15 * 15) || ':00.000Z'`

const HOUR = 3_600_000
const shiftInstant = (day: string, hours: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + hours * HOUR).toISOString()
type TransactionEntry = { source: 'payment' | 'offline'; id: string; sort_at: string; day: string | null; currency: string; paid: number; captured_amount: number; refunded_amount: number; method: string | null
  location_id: string | null; price_snapshot_json: string | null; capture_balance_json: string | null; fee_returns_json: string | null; net: number }

/**
 * The money of the business's days `from` through `through`, newest first, a page at a time, and the whole period's totals: Blawby payments and the
 * payments a host recorded (by the day they were paid, with no time), as the Performance month counts them (`paymentMonthsQuery`).
 *
 * The statements are prepared before the business's clock is read. A local day starts between 14 hours before (UTC+14) and 12 hours after (UTC-12)
 * the same date's UTC midnight, so only a payment within those hours of either end of the period can fall outside it: the two edge bands. Every
 * other payment is inside it in any clock and is paged and summed in SQL. A recorded payment carries its own day and sorts at its UTC noon.
 * The newer band is read whole on the first page and kept by the business's clock; the pages after it are full until the older band ends the period.
 * A period that depends on the clock (the last 12 months) names the days it can start on (`from` to `from_latest`) and end on (`through_earliest`
 * to `through`); the bands cover them all and `read` takes the one the clock decides.
 * `blawby_only` leaves out the payments a host recorded. `q` keeps the lines of a guest whose name holds it, or of the booking with that confirmation code.
 */
export function preparePaymentTransactions(organization: string | { sql: string }, input: { from: string; from_latest?: string; through: string; through_earliest?: string; after?: string; limit?: number; all?: true; location_id?: string; earnings_type?: 'paid' | 'refunded'; q?: string; blawby_only?: boolean }) {
  const fromLatest = input.from_latest ?? input.from, throughEarliest = input.through_earliest ?? input.through
  if (![input.from, fromLatest, input.through, throughEarliest].every(isValidCalendarDate) || input.from > fromLatest || throughEarliest > input.through || fromLatest > throughEarliest) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid period', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'from' } })
  const limit = Math.min(input.limit ?? 50, 100)
  if (!Number.isInteger(limit) || limit < 1) throw new HTTPError({ statusCode: 400, statusMessage: 'Page size must be a positive integer', data: { code: 'INVALID_QUERY', field: 'limit' } })
  const after = input.after === undefined ? null : /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~(.+)$/.exec(input.after)
  if (input.after !== undefined && !after) throw new HTTPError({ statusCode: 400, statusMessage: 'Transaction cursor not found', data: { code: 'PAYMENT_CURSOR_NOT_FOUND', field: 'after' } })
  const org = typeof organization === 'string' ? '?' : organization.sql
  const orgParams = typeof organization === 'string' ? [organization] : []
  // The edges: the first day starts in [olderStart, olderEnd), the day after the last starts in [newerStart, newerEnd).
  const olderStart = shiftInstant(input.from, -14), olderEnd = shiftInstant(fromLatest, 12)
  const newerStart = shiftInstant(addLocalDays(throughEarliest, 1), -14), newerEnd = shiftInstant(addLocalDays(input.through, 1), 12)
  const location = input.location_id ?? null, type = input.earnings_type ?? null
  const search = (fields: string[]) => {
    const match = searchFieldsMatchSql(input.q ?? '', fields)
    return { sql: match ? ` AND ${match.sql}` : '', params: match?.params ?? [] }
  }
  // Both names a payment is known by: the guest's its line, its page and its booking show, and the payer's its page adds when they differ. The code is the one those show too.
  const code = (booking: string) => `(SELECT COALESCE(cb.channel_booking_id, substr(cb.id, 1, 8)) FROM bookings cb WHERE cb.id = ${booking})`
  const card = search([PAYER_NAME_SQL, PAYMENT_GUEST_SQL('name'), `CASE WHEN p.subject_type = 'booking' THEN ${code('p.subject_id')} END`])
  const receipts = search(["(SELECT json_extract(c.payload_json, '$.guest.name') FROM conversations c WHERE c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking')", code('b.id')])
  // A payment that charged nothing is not a transaction when it is an order's or never became a booking or order; a booking's is listed in any state.
  const entries: BatchQuery = { query: `SELECT 'payment' AS source, id, created_at AS sort_at, NULL AS day, currency, ${earnedSql('p')} AS paid, ${earnedRefundedSql('p')} AS refunded, captured_amount, refunded_amount, NULL AS method, location_id, price_snapshot_json, capture_balance_json, fee_returns_json, ${PAYMENT_NET_SQL} AS net
      FROM payments p WHERE organization_id = ${org} AND created_at >= ? AND created_at < ? AND NOT (captured_amount = 0 AND (subject_type = 'order' OR subject_id IS NULL))
        AND (? IS NULL OR location_id = ?) AND (? IS NULL OR (CASE WHEN ? = 'refunded' THEN ${earnedRefundedSql('p')} > 0 ELSE ${refundableSql('p')} > 0 END))${card.sql}${input.blawby_only ? '' : `
    UNION ALL
    SELECT 'offline', op.id, op.paid_on || 'T12:00:00.000Z', op.paid_on, op.currency, MAX(op.amount_minor, 0), MAX(-op.amount_minor, 0), MAX(op.amount_minor, 0), MAX(-op.amount_minor, 0), CASE op.purpose WHEN 'deposit_withheld' THEN 'withheld' WHEN 'deposit_nonrefundable' THEN 'nonrefundable' ELSE op.method END, b.location_id, NULL, NULL, NULL, op.amount_minor
      FROM offline_payments op JOIN bookings b ON b.organization_id = op.organization_id AND b.id = op.booking_id
      WHERE op.organization_id = ${org} AND op.purpose IN ('payment', 'deposit_withheld', 'deposit_nonrefundable') AND op.paid_on >= ? AND op.paid_on <= ?
        AND (? IS NULL OR b.location_id = ?) AND (? IS NULL OR (CASE WHEN ? = 'refunded' THEN op.amount_minor < 0 ELSE op.amount_minor > 0 END))${receipts.sql}`}`,
  params: [...orgParams, olderStart, newerEnd, location, location, type, type, ...card.params, ...input.blawby_only ? [] : [...orgParams, input.from, input.through, location, location, type, type, ...receipts.params]] }
  const order = 'ORDER BY sort_at DESC, id DESC'
  // The newer band, whole, on the first page; the rest a page at a time below it (and below the cursor), with one more to say whether a page follows.
  const newer: BatchQuery | null = after || input.all ? null : { query: `SELECT * FROM (${entries.query}) WHERE sort_at >= ? ${order}`, params: [...entries.params!, newerStart] }
  const rest: BatchQuery = input.all
    ? { query: `SELECT * FROM (${entries.query}) ${order}`, params: entries.params }
    : { query: `SELECT * FROM (${entries.query}) WHERE sort_at < ? AND (? IS NULL OR (sort_at, id) < (?, ?)) ${order} LIMIT ?`,
      params: [...entries.params!, newerStart, after?.[1] ?? null, after?.[1] ?? null, after?.[2] ?? null, limit + 1] }
  const shown = [...newer ? [newer] : [], rest]
  const ids = (source: 'payment' | 'offline') => ({ sql: shown.map(query => `SELECT id FROM (${query.query}) WHERE source = '${source}'`).join(' UNION ALL '), params: shown.flatMap(query => query.params ?? []) })
  const cards = ids('payment'), recorded = ids('offline')
  // A page's entries are chosen once for everything drawn of them, and each read starts from them; an export's have no bound, so they are not put in one row.
  const chosen = (table: string) => `${MERGED_SET} shown CROSS JOIN ${table}.id = shown.id`
  const pictures = preparePaymentPictures(organization, input.all ? { sql: `p.id IN (${cards.sql})`, params: cards.params } : { from: chosen('payments p ON p'), sql: '1', params: [] }, true)
  const offline = prepareOfflinePictures(organization, input.all ? { sql: `op.id IN (${recorded.sql})`, params: recorded.params } : { from: chosen('offline_payments op ON op'), sql: '1', params: [] })
  const drawn = [...pictures.queries, ...offline.queries]
  const merged = input.all ? null : mergeStatements({ query: shown.map(query => `SELECT id FROM (${query.query})`).join(' UNION ALL '), params: shown.flatMap(query => query.params ?? []) }, drawn)
  // Totals: the payments inside the period in any clock summed in SQL, those in the edge bands by quarter hour for the read to place.
  const totals: BatchQuery = { query: `SELECT currency, at, SUM(paid) AS paid, SUM(refunded) AS refunded, SUM(net) AS net FROM (SELECT currency, paid, refunded, net,
      CASE WHEN source = 'payment' AND (sort_at < ? OR sort_at >= ?) THEN ${quarterHourSql('sort_at')} END AS at FROM (${entries.query})) GROUP BY 1, 2`,
  params: [olderEnd, newerStart, ...entries.params!] }
  // What was billed apart from a payment is a column of the export; a listed payment says it on its own screen.
  const costs = !input.all ? null : { query: `SELECT payment_id,currency,SUM(amount) AS amount FROM payment_cost_snapshots
    WHERE payment_id IN (${cards.sql}) AND billing_basis_json IS NOT NULL GROUP BY payment_id,currency`, params: cards.params }
  const queries = [...shown, ...merged ? [merged.query] : drawn, ...costs ? [costs] : [], totals]
  return { queries, read(rows: D1Result[], organizationSlug: string, days: { timezone: string; from: string; through: string }) {
    const { timezone } = days
    if (days.from < input.from || days.from > fromLatest || days.through < throughEarliest || days.through > input.through) throw new Error('The days read are not a period the statements cover')
    const dayOf = (entry: Pick<TransactionEntry, 'day' | 'sort_at'>) => entry.day ?? localDateAt(new Date(entry.sort_at), timezone)
    const within = (entry: Pick<TransactionEntry, 'day' | 'sort_at'>) => { const day = dayOf(entry); return day >= days.from && day <= days.through }
    const [newerRows, restRows] = newer ? [rows[0]!.results as TransactionEntry[], rows[1]!.results as TransactionEntry[]] : [[], rows[0]!.results as TransactionEntry[]]
    const page = input.all ? restRows : restRows.slice(0, limit)
    const following = input.all ? undefined : restRows[limit]
    const listed = [...newerRows, ...page].filter(within)
    const last = page.at(-1)
    const next_cursor = following && last && within(following) ? `${last.sort_at}~${last.id}` : null
    const drawnRows = merged ? merged.read(rows[shown.length]!) : rows.slice(shown.length, shown.length + drawn.length)
    const cardEntries = listed.filter(entry => entry.source === 'payment') as Array<TransactionEntry & { price_snapshot_json: string }>
    const cardPictures = pictures.read(cardEntries.map(entry => ({ id: entry.id, location_id: entry.location_id, price_snapshot_json: entry.price_snapshot_json })), drawnRows.slice(0, pictures.queries.length))
    const offlinePictures = offline.read(listed.filter(entry => entry.source === 'offline').map(entry => entry.id), drawnRows.slice(pictures.queries.length))
    // What the period's rows add up to per currency: paid, refunded, and what the business receives of it.
    const sums = new Map<string, { paid: number; refunded: number; net: number }>()
    for (const row of rows.at(-1)!.results as Array<{ currency: string; at: string | null; paid: number; refunded: number; net: number }>) {
      if (row.at !== null && !within({ day: null, sort_at: row.at })) continue
      const sum = sums.get(row.currency) ?? { paid: 0, refunded: 0, net: 0 }
      sums.set(row.currency, { paid: sum.paid + Number(row.paid), refunded: sum.refunded + Number(row.refunded), net: sum.net + Number(row.net) })
    }
    const costRows = (costs ? rows.at(-2)!.results : []) as Array<{ payment_id: string; currency: CurrencyCode; amount: number }>
    const billedCosts = Map.groupBy(costRows, row => row.payment_id)
    return {
      next_cursor, timezone,
      totals: [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([currency, sum]) => ({ currency, ...sum })),
      payments: listed.map((entry): TransactionRow & { guest_image_url: string | null } => {
        const picture = entry.source === 'payment' ? cardPictures.get(entry.id) : offlinePictures.get(entry.id)
        if (!picture) throw new Error(`Transaction ${entry.id} is missing from its business`)
        return { id: entry.id, kind: entry.source, day: dayOf(entry), created_at: entry.source === 'payment' ? entry.sort_at : null, method: entry.method,
          currency: entry.currency, amount: entry.paid, captured_amount: entry.captured_amount, refunded_amount: entry.refunded_amount, net_amount: entry.net,
          capture_balance: entry.capture_balance_json ? JSON.parse(entry.capture_balance_json) : null,
          separately_billed_costs: billedCosts.get(entry.id)?.map(({ currency, amount }) => ({ currency, amount })),
          fee_credits: readFeeReturns(entry.fee_returns_json),
          title: picture.title, image_url: picture.image_url, buyer_name: picture.buyer_name, guest_name: picture.guest_name ?? picture.buyer_name, guest_image_url: picture.guest_name ? picture.guest_image_url : picture.buyer_image, starts_at: picture.starts_at, ends_at: picture.ends_at, timezone: picture.timezone,
          to: paymentTransactionPath(organizationSlug, entry.id, picture.booking_id) }
      }),
    }
  } }
}

/** What a recorded payment paid for: its booking's offering, picture, dates and guest. */
function prepareOfflinePictures(organization: string | { sql: string }, selection: { from?: string; sql: string; params: unknown[] }) {
  const org = typeof organization === 'string' ? '?' : organization.sql
  const orgParams = typeof organization === 'string' ? [organization] : []
  const selected = `FROM ${selection.from ?? 'offline_payments op'} JOIN bookings b ON b.organization_id = op.organization_id AND b.id = op.booking_id
    WHERE op.organization_id = ${org} AND ${selection.sql}`
  const subjects: BatchQuery = { query: `SELECT op.id, b.id AS booking_id, b.product_id, ${BOOKED_PRODUCT_SQL}, b.starts_at, b.ends_at, b.timezone, ${BOOKED_NAME_SQL},
      (SELECT json_extract(c.payload_json, '$.guest.name') FROM conversations c WHERE c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking') AS buyer_name, (SELECT u.image FROM user u WHERE u.id=b.user_id) AS guest_image_url
      ${selected}`, params: [...orgParams, ...selection.params] }
  const media = paymentPictureQuery(organization, 'product', { sql: `SELECT b.product_id ${selected}`, params: [...orgParams, ...selection.params] })
  return { queries: [subjects, media], read(ids: string[], [subjectRows, productMedia]: D1Result[]) {
    const rows = subjectRows!.results as Array<{ id: string; booking_id: string; product_id: string; title: string; booked_name: string | null; starts_at: string; ends_at: string; timezone: string; buyer_name: string | null; guest_image_url: string | null }>
    const products = paymentPictureUrls('product', productMedia!)
    const byId = new Map(rows.map(row => [row.id, row]))
    return new Map(ids.map(id => {
      const row = byId.get(id)
      if (!row) throw new Error(`Recorded payment ${id} is missing from its business`)
      const title = row.booked_name ?? row.title
      return [id, { title, image_url: products.get(row.product_id) ?? null, booking_id: row.booking_id, buyer_name: row.buyer_name, guest_name: row.buyer_name, guest_image_url: row.guest_image_url, buyer_image: row.guest_image_url, name: title,
        starts_at: row.starts_at, ends_at: row.ends_at, timezone: row.timezone } satisfies PaymentPicture]
    }))
  } }
}

function paymentTransactionsFrom(organizationSlug: string, page: { payments: VisiblePayment[]; next_cursor: string | null }, pictures: Map<string, PaymentPicture>) {
  return {
    next_cursor: page.next_cursor,
    payments: page.payments.map((payment) => {
      const picture = pictures.get(payment.id)!
      return {
        id: payment.id, created_at: payment.created_at, currency: payment.currency, amount: payment.amount, captured_amount: payment.captured_amount, refunded_amount: payment.refunded_amount,
        ...(payment.fee_returns_json ? { fee_credits: readFeeReturns(payment.fee_returns_json) } : {}),
        title: picture.title, image_url: picture.image_url, buyer_name: picture.buyer_name,
        starts_at: picture.starts_at, ends_at: picture.ends_at, timezone: picture.timezone,
        to: paymentTransactionPath(organizationSlug, payment.id, picture.booking_id),
      }
    }),
  }
}

/** A Blawby payment's quarter hour, or a recorded offline payment's day: every UTC offset is a whole number of quarter hours, so either names its local month. */
type ReceivedRow = { currency: string; paid: number; refunded: number; fees: number } & ({ at: string; day: null } | { at: null; day: string })

export function paymentMonths(result: D1Result, periodYear: number, timezone: string) {
  const rows = (result.results as ReceivedRow[]).map(row => ({ ...row, month: (row.day ?? localDateAt(new Date(row.at!), timezone)).slice(0, 7) })).filter(row => row.month.startsWith(`${periodYear}-`))
  const currencies = [...new Set(rows.map(row => row.currency))]
  if (currencies.length > 1) throw new HTTPError({ statusCode: 409, statusMessage: 'Earnings in more than one currency cannot be charted together', data: { code: 'MULTIPLE_EARNINGS_CURRENCIES', field: 'currency' } })
  const months = Array.from({ length: 12 }, (_, index) => {
    const key = `${periodYear}-${String(index + 1).padStart(2, '0')}`
    const entries = rows.filter(entry => entry.month === key)
    return { month: key, paid: entries.reduce((sum, entry) => sum + entry.paid, 0), refunded: entries.reduce((sum, entry) => sum + entry.refunded, 0), fees: entries.reduce((sum, entry) => sum + entry.fees, 0) }
  })
  return { currencies, months }
}

/**
 * Money received by the quarter hour it came in (a Blawby payment) or the day it was paid (a host's recorded payment for a stay, a refund of one as a
 * negative amount, or a deposit kept or never owed back), which `paymentMonths` files into the business's months. A deposit held is the guest's, not earnings. SQL reads
 * a day wider either side of the year, on the payment's own time so its tenant index serves it.
 */
export function paymentMonthsQuery(organization: string | { sql: string }, year: number): BatchQuery {
  const org = typeof organization === 'string' ? '?' : organization.sql
  const orgParams = typeof organization === 'string' ? [organization] : []
  return { query: `SELECT at, day, currency, SUM(paid) AS paid, SUM(refunded) AS refunded, SUM(fees) AS fees FROM (
      SELECT ${quarterHourSql('p.created_at')} AS at, NULL AS day, p.currency, ${earnedSql('p')} AS paid, ${earnedRefundedSql('p')} AS refunded, ${PAYMENT_FEES_SQL} AS fees
        FROM payments p WHERE p.organization_id = ${org} AND p.created_at >= ? AND p.created_at < ?
      UNION ALL
      SELECT NULL, paid_on, currency, MAX(amount_minor, 0), MAX(-amount_minor, 0), 0
        FROM offline_payments WHERE organization_id = ${org} AND purpose IN ('payment', 'deposit_withheld', 'deposit_nonrefundable') AND paid_on >= ? AND paid_on < ?
    ) GROUP BY 1, 2, 3`,
  params: [...orgParams, `${year - 1}-12-31T00:00:00.000Z`, `${year + 1}-01-02T00:00:00.000Z`, ...orgParams, `${year}-01-01`, `${year + 1}-01-01`] }
}

/** The business's month now, in its reporting clock. */
export const businessMonth = (now: Date, timezone: string) => localDateAt(now, timezone).slice(0, 7)

/** Every month the business's clock can be in now (offsets run from UTC-12 to UTC+14), for a batch prepared before that clock is read. */
export const businessMonthCandidates = (now: Date) => [...new Set([-12, 14].map(hours => new Date(now.getTime() + hours * 3_600_000).toISOString().slice(0, 7)))]

export function earningsYearQueries(organization: string | { sql: string }, year: number): BatchQuery[] {
  return [paymentMonthsQuery(organization, year), channelReservationAmountQuery(organization, `${year}-01-01`, `${year + 1}-01-01`)]
}

export function earningsYear([payments, channels]: [D1Result, D1Result], year: number, timezone: string) {
  const paid = paymentMonths(payments, year, timezone)
  const byMonth = channelReservationAmounts(channels, year)
  const currencies = [...new Set([...paid.currencies, ...Array.from(byMonth.values()).flatMap(rows => rows.map(row => row.currency))])]
  if (currencies.length > 1) throw new HTTPError({ statusCode: 409, statusMessage: 'Earnings in more than one currency cannot be charted together', data: { code: 'MULTIPLE_EARNINGS_CURRENCIES', field: 'currency' } })
  return { currencies, months: paid.months.map(row => {
    const reservations = byMonth.get(row.month) ?? []
    const channelTotal = reservations.reduce((sum, reservation) => sum + reservation.amount, 0)
    return { ...row, channels: channelTotal, upcoming: reservations.reduce((sum, reservation) => sum + reservation.upcoming, 0), channel_reservations: reservations, total: paidEarnings(row) + channelTotal }
  }) }
}

const bookingValueTitle = (vertical: string | null, locale: string) => platformText(locale, vertical === 'service' ? 'cms.confirmed_consultation_value'
  : vertical === 'restaurant' ? 'cms.confirmed_reservation_value' : 'cms.confirmed_booking_value')

/** Confirmed booking value uses the canonical booking total and local visit date; no payout is inferred. */
export function prepareBookingValueReport(organization: string | { sql: string }, year: number) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new HTTPError({ statusCode: 400, message: 'Valid year is required', data: { code: 'INVALID_EARNINGS_PERIOD', field: 'year' } })
  const org = typeof organization === 'string' ? '?' : organization.sql
  const params = [...(typeof organization === 'string' ? [organization] : []), `${year-1}-12-31`, `${year+1}-01-02`]
  const selection = `FROM bookings b WHERE b.organization_id = ${org} AND b.status = 'confirmed' AND b.starts_at >= ? AND b.starts_at < ?`
  const queries: BatchQuery[] = [{ query: `SELECT b.product_id, b.starts_at, b.timezone, b.total_minor, b.currency, (SELECT p.name FROM products p WHERE p.id = b.product_id AND p.organization_id = b.organization_id) AS title,
      CASE WHEN b.product_session_id IS NULL THEN ${staySegmentsSql('b')} END AS segments_json ${selection}`, params },
    // The homes a moved stay was at before its current one have their pictures too.
    mediaPlacementsQuery({ organizationId: organization, ownerType: 'product', includeOrganizationFallback: false, owners: { sql: `SELECT DISTINCT b.product_id ${selection}
      UNION SELECT moved_night.product_id FROM stay_nights moved_night WHERE moved_night.booking_id IN (SELECT b.id ${selection})`, params: [...params, ...params] } })]
  return { queries, read(results: D1Result[], organizationId: string, vertical: string | null, locale: string): BookingValueReport {
    const read = (results[0]!.results as Array<{product_id:string;starts_at:string;timezone:string;total_minor:number|null;currency:string|null;title:string;segments_json:string|null}>).map(row => ({ ...row, month: bookingDay(row.starts_at,row.timezone).slice(0,7) })).filter(row=>row.month.startsWith(`${year}-`))
    // A stay moved partway through is booked value at each home it was at, by the nights slept there; every other booking at its own offering.
    const rows = read.flatMap(row => {
      const segments = staySegmentsFrom(row.segments_json)
      return segments && row.total_minor !== null ? staySegmentShares(row.total_minor, segments).map((share, index) => ({ ...row, product_id: share.product_id, title: share.name, total_minor: share.amount, part: index })) : [{ ...row, part: 0 }]
    })
    const pictures = ownerPicturesFromRows(organizationId,'product',[...new Set(rows.map(row=>row.product_id))],results[1]!.results,false)
    const currencies = [...new Set(rows.flatMap(row=>row.currency?[row.currency]:[]))].sort()
    const reports = currencies.map(currency=>{
      const priced = rows.filter(row=>row.currency===currency)
      const months = Array.from({length:12},(_,index)=>{
        const month = `${year}-${String(index+1).padStart(2,'0')}`, selected = priced.filter(row=>row.month===month)
        return {month,total_minor:selected.reduce((sum,row)=>sum+row.total_minor!,0),bookings:selected.filter(row=>row.part===0).length}
      })
      const grouped = new Map<string,BookingValueReport['reports'][number]['items'][number]>()
      for(const row of priced){
        if(!row.title)throw new Error(`Booking offering ${row.product_id} has no title`)
        const key=`${row.month}:${row.product_id}`, item=grouped.get(key)??{product_id:row.product_id,title:row.title,image_url:pictures.get(row.product_id)?.imageUrl??null,month:row.month,total_minor:0,bookings:0}
        item.total_minor+=row.total_minor!;item.bookings+=1;grouped.set(key,item)
      }
      return {currency,months,items:[...grouped.values()].sort((a,b)=>b.total_minor-a.total_minor)}
    })
    return {
      presentation: dashboardPresentation, title: bookingValueTitle(vertical, locale),
      bookings_label: platformText(locale, vertical === 'service' ? 'cms.consultations' : vertical === 'restaurant' ? 'cms.reservations' : 'cms.bookings'),
      empty_label: platformText(locale, 'cms.no_confirmed_values_in_value_1', { value_1: year }),
      future_label: platformText(locale, 'cms.upcoming'),
      note: platformText(locale, vertical === 'service' ? 'cms.consultation_fees_by_date' : 'cms.confirmed_values_by_date'),
      year, unpriced_label: platformText(locale, 'cms.no_recorded_value'), unpriced_bookings: rows.filter(row => row.total_minor === null).length, reports,
    }
  } }
}
