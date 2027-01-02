import { HTTPError } from 'nitro'
import { guestRequestMappingQuery, threadOperationalRecordFromRow, threadOperationalRecordQuery, validateGuestRequest } from '~/server/domain/requests'
import { buyerRequestActivityFromRows, buyerRequestActivityQuery } from '~/server/domain/payments/buyer'
import { guestCancellationRefunds, retryGuestVisitRefundQuery } from '~/server/domain/payments/visit-refund'
import { paidOnlineFromRows, paidOnlineQuery } from '~/server/domain/payments'
import { voucherBookingMoneySql, type VoucherBookingMoney } from '~/server/domain/gift-vouchers'
import { readGuestStay, readStayLink } from '~/server/domain/stays'
import { ownerPicturesFromRows } from '~/server/notifications/hero'
import { queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { buyerRequestActivityUrl } from '~/server/utils/dashboard-notification-links'
import { mediaPlacementsQuery } from '~/server/utils/media-asset-manager'
import { publicLocalizationsQuery, indexStoredPublicLocalizations, projectExactLocalizedResource, type StoredPublicLocalizationRow } from '~/server/utils/public-localization'
import { hashReservationCancelToken } from '~/server/utils/reservation-cancel-token'
import { withViewer } from '~/server/utils/member-access'
import { formatBookingPolicySummary, parseBookingPolicy, type BookingPolicy } from '~/server/utils/booking-policy-summary'
import { paidQuantity } from '~/shared/booking-payment'
import { projectPublicLocation } from '~/shared/location-sharing'
import { publicLocationPrivacySql } from '~/server/utils/public-location-privacy'
import { calculateMapUrl } from '~/utils/location-map'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { depositQuery, presentDeposit } from '~/server/domain/deposits'
import { guestDepositLines } from '~/shared/deposits'
import { paymentMoney } from '~/shared/payment-display'
import type { ProductKind } from '~/shared/product-details'

/** The booking's stored total, or the price its terms kept. A party of "6 or more" has no total at a per-guest price, so it reads the price. */
function priceDue(row: { booking_total_minor: number | null; booking_currency: string | null }, policy: BookingPolicy,
  record: { party_size: number; party_size_is_minimum: boolean }): { amount: number; currency: string; per_guest: boolean } | null {
  if (row.booking_total_minor !== null) {
    if (!row.booking_currency) throw new Error('A booking with a total has no currency')
    return { amount: row.booking_total_minor, currency: row.booking_currency, per_guest: false }
  }
  if (!policy.price) return null
  const { unit_amount: unit, currency, basis } = policy.price
  if (basis === 'per_guest' && record.party_size_is_minimum) return { amount: unit, currency, per_guest: true }
  return { amount: unit * paidQuantity(basis, record.party_size), currency, per_guest: false }
}

/** What a gift voucher paid of a booking, tax included, and what cancelling gave back to it; null when none paid. */
function voucherPayment(money: VoucherBookingMoney) {
  if (!money.paid) return null
  if (!money.currency) throw new Error('A voucher payment has no currency')
  return { amount: money.paid + money.tax, covered_amount: money.paid, returned_amount: money.refunded, currency: money.currency }
}

export async function prepareGuestBookingReceipt(tenant: BatchQuery, requestId: string, token: string, requestedLocale?: string) {
  const hash = await hashReservationCancelToken(token)
  const now = new Date().toISOString()
  const viewer = {
    query: `SELECT r.*, b.product_id AS receipt_product_id, b.location_id AS receipt_location_id,
        b.policy_json, b.total_minor AS booking_total_minor, b.currency AS booking_currency, ${voucherBookingMoneySql('b.organization_id', 'b.id')} AS voucher_money, p.kind AS product_kind, p.name AS product_name, l.title AS location_title, l.slug AS location_slug,
        l.address AS location_address, l.maps_url AS location_maps_url, l.latitude AS location_latitude, l.longitude AS location_longitude,
        ${publicLocationPrivacySql('l')}
      FROM conversations r JOIN bookings b ON b.id = r.booking_id AND b.organization_id = r.organization_id
      JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
      LEFT JOIN business_locations l ON l.id = b.location_id AND l.organization_id = b.organization_id
      WHERE r.id = ? AND r.organization_id = ${tenant.query} AND r.kind = 'booking' AND b.product_session_id IS NOT NULL
        AND json_extract(r.payload_json, '$.cancellation.token_hash') = ?
        AND json_extract(r.payload_json, '$.cancellation.expires_at') > ?`,
    params: [requestId, ...tenant.params ?? [], hash, now],
  }
  const organization = { query: '(SELECT organization_id FROM viewer)' }
  const booking = { query: '(SELECT booking_id FROM viewer)' }
  const conversation = { sql: '(SELECT id FROM viewer)' }
  const photographs = mediaPlacementsQuery({
    organizationId: { sql: organization.query },
    ownerType: { sql: "(SELECT CASE WHEN product_kind = 'table' AND receipt_location_id IS NOT NULL THEN 'business_location' ELSE 'product' END FROM viewer)" },
    owners: { sql: "SELECT CASE WHEN product_kind = 'table' AND receipt_location_id IS NOT NULL THEN receipt_location_id ELSE receipt_product_id END FROM viewer" },
    includeOrganizationFallback: true,
  })
  const queries = [
    viewer,
    ...[
      threadOperationalRecordQuery(conversation),
      guestRequestMappingQuery(conversation, { sql: organization.query }),
      photographs,
      paidOnlineQuery(organization, booking),
      retryGuestVisitRefundQuery(organization, booking, requestId),
      buyerRequestActivityQuery({ organizationId: organization, conversationId: requestId }),
      depositQuery({ booking: { sql: booking.query, params: [] }, organization: { sql: organization.query, params: [] } }),
      ...(requestedLocale ? [publicLocalizationsQuery({ sql: organization.query }, requestedLocale)] : []),
    ].map(query => withViewer(viewer, query)),
  ]
  return { queries, read }

  async function read(db: DbClient, env: Parameters<typeof buyerRequestActivityUrl>[0], organizationId: string,
    locale: string, source: boolean, [requestRows, records, mapping, media, payments, refunds, activity, deposits, translations]: D1Result[]) {
    const row = requestRows!.results[0] as Record<string, unknown> & {
      organization_id: string; product_kind: ProductKind; product_name: string; policy_json: string; booking_total_minor: number | null; booking_currency: string | null; voucher_money: string;
      location_title: string | null; location_slug: string | null; location_address: string | null; location_maps_url: string | null;
      location_latitude: number | null; location_longitude: number | null; stay_map_sharing: unknown; is_stay_location: unknown;
    } | undefined
    if (!row || row.organization_id !== organizationId) return null
    const request = await validateGuestRequest(db, row, Boolean(mapping!.results.length))
    const record = threadOperationalRecordFromRow(records!.results[0])
    if (request.kind !== 'booking' || !record || record.unit !== 'slot') return null
    if (record.location_id && (row.location_title === null || row.location_slug === null)) {
      throw new HTTPError({ statusCode: 404, statusMessage: 'Location not found' })
    }

    const localizations = source ? [] : indexStoredPublicLocalizations(translations!.results as StoredPublicLocalizationRow[])
    const product = { id: record.product_id, kind: row.product_kind, name: row.product_name }
    const translatedProduct = localizations.find(item => item.resourceType === 'product' && item.resourceId === product.id)
    const location = record.location_id ? { id: record.location_id, title: row.location_title, slug: row.location_slug } : null
    const translatedLocation = localizations.find(item => item.resourceType === 'business_location' && item.resourceId === location?.id)
    const displayedLocation = translatedLocation && location ? projectExactLocalizedResource('business_location', location, translatedLocation) : location

    const [ownerType, ownerId] = product.kind === 'table' && record.location_id
      ? ['business_location', record.location_id] as const : ['product', record.product_id] as const
    const picture = ownerPicturesFromRows(organizationId, ownerType, [ownerId], media!.results).get(ownerId)
    // The address as the business's own pages publish it.
    const place = record.location_id ? projectPublicLocation({ title: row.location_title!, address: parsePostalAddress(row.location_address),
      maps_url: row.location_maps_url, latitude: row.location_latitude, longitude: row.location_longitude }, row) : null
    const paid = paidOnlineFromRows(payments!.results)
    const policy = parseBookingPolicy(row.policy_json)
    const voucher = voucherPayment(JSON.parse(row.voucher_money) as VoucherBookingMoney)
    const due = paid === null ? priceDue(row, policy, record) : null
    const owed = due && { ...due, amount: due.amount - (voucher?.covered_amount ?? 0) }
    const refunds_now = guestCancellationRefunds(record.starts_at, record.advance_notice_minutes, policy, now)
    const deposit = presentDeposit(deposits!.results[0], locale)
    // A deposit the guest's cancellation keeps (#2179): what they paid online.
    const prepayment = policy.payment?.prepayment ?? null
    return {
      kind: 'booking' as const,
      name: request.payload.guest.name,
      email: request.payload.guest.email,
      starts_at: record.starts_at,
      timezone: record.timezone,
      guests: `${record.party_size}${record.party_size_is_minimum ? '+' : ''}`,
      status: record.status,
      can_retry_cancellation: Boolean(refunds!.results.length),
      refund_on_cancel: paid !== null && paid.amount > 0 && refunds_now,
      deposit_kept: paid !== null && paid.amount > 0 && prepayment?.refundable === false,
      advance_notice_minutes: record.advance_notice_minutes,
      locale,
      product_id: record.product_id,
      product_kind: product.kind,
      product_name: translatedProduct ? projectExactLocalizedResource('product', product, translatedProduct).name : product.name,
      location_id: record.location_id,
      location_name: displayedLocation?.title ?? null,
      location_slug: displayedLocation?.slug ?? null,
      location_address: place ? formatPostalAddress(place.address) || place.public_area?.label || null : null,
      location_maps_url: place ? calculateMapUrl({ title: place.title, address: place.address, latitude: place.latitude, longitude: place.longitude, maps_url: place.maps_url }) : null,
      // What no card payment or gift voucher has paid: what the business is owed.
      price_due: owed && owed.amount > 0 ? owed : null,
      policy_summary: formatBookingPolicySummary(policy, locale, product.kind),
      paid,
      voucher: voucher && { ...voucher, returns_on_cancel: refunds_now },
      /** Where the refundable deposit stands, in the guest's words; the business's own notes on it stay out. */
      deposit: guestDepositLines(deposit, product.kind, minor => paymentMoney(minor, deposit!.currency, locale), locale),
      image_url: picture?.imageUrl ?? null,
      manage_url: buyerRequestActivityUrl(env, buyerRequestActivityFromRows(activity!.results), requestId),
    }
  }
}

/** A stay as its guest's link cancels it: its nights, what was paid and what cancelling now returns, by the policy it was booked under. */
export async function readGuestStayReceipt(env: CloudflareEnv, organizationId: string, conversationId: string, token: string) {
  const link = await readStayLink(env, organizationId, conversationId, await hashReservationCancelToken(token))
  if (!link) return null
  const { stay, home, cancellation } = await readGuestStay(env, { userId: link.userId, verifiedEmail: null }, conversationId)
  const paid = paidOnlineQuery({ query: '?', params: [organizationId] }, { query: '?', params: [stay.id] })
  // A cancellation can stand while Stripe has not taken its refund; cancelling again sends it.
  const unsent = stay.status === 'cancelled' && stay.cancellation_reason === 'guest_cancelled' && await queryFirst(env.DB,
    `SELECT f.id FROM payment_refunds f JOIN payments p ON p.id = f.payment_id
      WHERE p.organization_id = ? AND p.subject_type = 'booking' AND p.subject_id = ? AND f.idempotency_key = 'guest-cancelled-stay:' || p.subject_id || ':' || p.id AND f.stripe_refund_id IS NULL`,
    [organizationId, stay.id])
  return {
    kind: 'stay' as const,
    product_kind: 'stay' as const,
    name: stay.guest_name,
    product_name: home.name,
    status: stay.status,
    guests: stay.adults + stay.children,
    check_in_date: stay.check_in_date,
    check_out_date: stay.check_out_date,
    check_in_time: home.check_in_time,
    check_out_time: home.check_out_time,
    paid: paidOnlineFromRows(await queryAll(env.DB, paid.query, paid.params)),
    // Whether the guest may cancel it or withdraw their request now, as their account offers it.
    action: stay.available_actions.includes('withdraw') ? 'withdraw' as const : stay.available_actions.includes('cancel') ? 'cancel' as const : null,
    quote: cancellation,
    can_retry_cancellation: Boolean(unsent),
  }
}

export type GuestStayReceipt = NonNullable<Awaited<ReturnType<typeof readGuestStayReceipt>>>

export type GuestReceiptRead = {
  requestId: string
  locale: string | undefined
  plan: Awaited<ReturnType<typeof prepareGuestBookingReceipt>>
  rows: D1Result[]
}

export type GuestBookingReceipt = NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof prepareGuestBookingReceipt>>['read']>>>
