import { platformText } from '~/shared/platform-locales'
import { MEMBER_NAME_SQL, RESERVATION_HOST_SQL, type PublicProvider } from '~/shared/member-scheduling'
import { bookingAssignedMemberSql } from '~/server/utils/provider-allocation'
import type { CloudflareEnv } from '~/server/utils/auth'
import { bookingDay, timedBookingActions } from '~/server/domain/requests'
import { CURRENT_GUEST_SQL, GUEST_NOTE_EVENT } from '~/server/domain/conversations'
import { HTTPError } from 'nitro'
import { bound, executeBatch, mergeStatements, MERGED_SET, queryFirst, withCte, type BatchQuery, type DbClient } from '~/server/db'
import { agreementQueries, bookingAgreementFromRows } from '~/server/domain/agreements'
import { formatBookingPolicySummary, parseBookingPolicy, type FormattedBookingPolicySummary } from '~/server/utils/booking-policy-summary'
import { outsideNotice } from '~/shared/availability-settings'
import type { ProductKind } from '~/shared/product-details'
import { ownerPicturesFromRows } from '~/server/notifications/hero'
import { groupMediaPlacements, mediaPlacementsQuery, type StoredMediaPlacementItem } from '~/server/utils/media-asset-manager'
import { mediaStillUrl, resolveOwnerPicture, uniqueMediaAssets } from '~/shared/media-placement-contract'
import { addLocalDays, isValidCalendarDate, localDateAt, localDateTimeToInstant, localPartsAt } from '~/utils/timezone'
import { bookableSessions, slotCalendars, slotReadQueries } from '~/server/utils/availability'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { calculateMapUrl, coordinatesFailure } from '~/utils/location-map'
import { pendingBookingChangeFrom, pendingBookingChangeQuery } from '~/server/domain/guest-threads/booking-changes'
import { isBookingComplete, type BookingStatus, type StayChannel } from '~/shared/bookings'
import { PAYER_EMAIL_SQL, PAYER_IMAGE_SQL, PAYER_NAME_SQL, paymentReceiptsFromRows, paymentReceiptsQuery, paymentTimezoneSql } from '~/server/domain/payments'
import { formAnswerSnapshotsSchema, type FormAnswerSnapshot } from '~/shared/form-questions'
import { canRetryGuestVisitRefund, guestCancellationRefunds } from '~/server/domain/payments/visit-refund'
import { historicalNoShowAtSql } from '~/server/utils/review-requests'
import { purchaseStateLabel, type PaymentDisplay, type PaymentRefundDisplay } from '~/shared/payment-display'
import { sessionBalance, stayMoneyColumns } from '~/server/domain/unpaid'
import { orderVoucherSql } from '~/server/domain/gift-vouchers'
import type { OrderFulfillment, OrderVoucher } from '~/shared/goods'

export type DashboardBookingType = 'booking'
/** What the record screen can show: a visit, or a payment whose visit is gone. */
export type DashboardRecordType = DashboardBookingType | 'payment'

interface BookingChangeTerms {
  when_label: string
  location_title: string
  party_size: number
  assigned_member_name: string | null
}

interface BookingRow {
  /** A session paid by a deposit (#2179): its whole price and the money paid toward it, read as a stay's is. */
  total_minor: number | null
  total_currency: string | null
  /** 1 where the booked variant's stored price is zero. */
  free_of_charge: number | null
  owner: 'app' | 'channel'
  channel: StayChannel
  offline_payments_json: string | null
  voucher_money_json: string | null
  online_payments_json: string | null
  installments_json: string | null
  assigned_member_id: string | null
  assigned_member_name: string | null
  host_json: string | null
  booking_id: string
  version: number
  organization_id: string
  organization_name: string
  vertical: string
  location_id: string | null
  location_slug: string | null
  location_title: string | null
  location_address: string | null
  location_latitude: number | null
  location_longitude: number | null
  location_maps_url: string | null
  contact_phone: string | null
  guest_name: string
  guest_email: string
  guest_phone: string | null
  guest_image_url: string | null
  party_size: number
  /** The occurrence itself, in its own zone: one instant, not a date and a time. */
  starts_at: string
  ends_at: string
  timezone: string
  status: string
  notes: string | null
  product_id: string
  name: string
  product_session_id: string
  conversation_id: string
  answers_json: string
  cancellation_used_at: string | null
  created_at: string
  updated_at: string
  policy_json: string
  product_kind: ProductKind
  private_notes: string | null
  no_show_at: string | null
}


export interface DashboardBookingDetails {
  payment_id: string | null
  assigned_member_id: string | null
  assigned_member_name: string | null
  host: PublicProvider | null
  /** A future provider occurrence the caller may reassign through Better Auth. */
  updated_at: string
  booking_id: string | null
  version: number | null
  unit: 'slot' | null
  available_actions: string[]
  type: DashboardRecordType
  /** What was booked: a table reads as a reservation. Null for a purchase. */
  product_kind: ProductKind | null
  organization_id: string
  organization_name: string
  vertical: string
  location_id: string | null
  location_slug: string | null
  location_title: string
  location_address: string | null
  location_pin: { latitude: number; longitude: number } | null
  location_maps_url: string | null
  name: string
  resource_photo_urls: string[]
  /** Null for a purchase made without an account. */
  guest_name: string | null
  guest_email: string | null
  guest_phone: string | null
  guest_image_url: string | null
  /** Null for a purchase, which has no party. */
  party_size: number | null
  /** The visit's local day, or the day a purchase was made. */
  booking_date: string
  /** Null for a purchase. */
  booking_time: string | null
  /** Null for a purchase. */
  booking_end_time: string | null
  /** The local day the visit ends, or null for a purchase. */
  booking_end_date: string | null
  starts_at: string | null
  ends_at: string | null
  timezone: string
  status: string
  /** Derived, never stored: confirmed and its end has passed. */
  complete: boolean
  notes: string | null
  product_id: string | null
  /**
   * The session a booking holds seats in. A change to a booking names the
   * session it moves to, so the screen has to know which one it is on now.
   * Null for a purchase.
   */
  product_session_id: string | null
  conversation_id: string | null
  created_at: string
  policy: FormattedBookingPolicySummary | null
  /** The team's private note on the booking (bookings.private_notes), never shown to the guest; null when there is none or the reader is the guest. */
  private_notes: string | null
  no_show_at: string | null
  /** The guest's answers to the business's own questions, in the wording they answered. A request made before questions has none. */
  answers: FormAnswerSnapshot[]
  /** A change the business proposed that the guest has not answered; Airbnb's "Change requested". */
  pending_change: { message_id: string; before: BookingChangeTerms; after: BookingChangeTerms } | null
  /** Where the booking may be: read for the API and the Change form, never for the reservation's own screen, which draws none of them. */
  locations?: Array<{ id: string; title: string; image_url: string | null }>
  payments: Array<{payment:PaymentDisplay;refunds:PaymentRefundDisplay[];payer_name:string|null}> | null
  /** The guest's own self-service cancellation is still open. */
  guest_can_cancel: boolean
  /** An interrupted deposit refund can resume the already-recorded guest cancellation. */
  guest_can_retry_cancellation: boolean
  guest_cancel_refunds: boolean
  /** A session paid by a deposit (#2179): its whole price, what was paid and what is left to pay at the session, for a reader of payments; null for any other booking. */
  balance: ReturnType<typeof sessionBalance> | null
  /** The business's phone for this booking, as the guest reaches it. */
  contact_phone: string | null
  /** The membership (Stripe subscription) a purchase paid; absent on every other record. */
  membership_id?: string
  /** The order's fulfilment facts, when this purchase paid for an order. */
  order?: OrderFulfillment & { gift_voucher: OrderVoucher | null }
  /** When staff recorded the guest did not come. */
  /** Where the visit's review invitation stands, for the team; null before one is sent. */
  review_invitation: { state: 'sent' | 'submitted' | 'revoked' | 'expired'; at: string } | null
  /** The booking's agreement as the viewer reads it; absent where this read carries none. */
  agreement?: import('~/shared/agreements').BookingAgreement | null
  /** Who the business may ask to sign, for a viewer who manages the booking. */
  agreement_signers?: { key: string; name: string; role: 'guest' | 'host' }[]
  /** The listing has the business's own agreement template to fill from this booking. */
  agreement_template?: boolean
  /** What was booked has a stored price of zero, whoever reads it; absent on a record that is no timed booking. */
  free_of_charge?: boolean
  /** The booking's refundable deposit; absent where this read carries none. */
  deposit?: import('~/shared/deposits').BookingDeposit | null
}

/** Whose booking: the business that hosts it, or the account that currently owns it. */
type BookingScope = { organizationId: string; buyerUserId?: undefined } | { buyerUserId: string | BatchQuery; organizationId?: undefined }

function bookingRowQuery(
  scope: BookingScope | { organizationId: { sql: string }; buyerUserId?: undefined },
  type: DashboardBookingType,
  bookingId: string | BatchQuery,
  lookup: 'booking' | 'conversation' = 'conversation',
  changeOnly = false,
) {
  const target = bound(bookingId)
  // When, for how many and against what all live on the booking the thread
  // refers to, not on the thread. The thread carries the conversation and the
  // guest.
  return { query: `SELECT record.id AS booking_id, record.version, r.organization_id, s.vertical, record.policy_json, record.product_kind,
    record.location_id, l.title AS location_title, json_extract(r.payload_json, '$.guest.name') AS guest_name, record.party_size, record.starts_at,
    record.ends_at, record.timezone, record.status, record.product_id, record.name, record.product_session_id${changeOnly ? '' : `,
    s.name AS organization_name, record.assigned_member_id, l.slug AS location_slug, l.address AS location_address,
    l.latitude AS location_latitude, l.longitude AS location_longitude, l.maps_url AS location_maps_url,
    CASE WHEN record.location_id IS NULL THEN s.contact_phone WHEN l.status = 'active' THEN l.phone END AS contact_phone,
    ${scope.buyerUserId ? 'NULL' : MEMBER_NAME_SQL} AS assigned_member_name,
    ${RESERVATION_HOST_SQL} AS host_json,
    json_extract(r.payload_json, '$.guest.email') AS guest_email, json_extract(r.payload_json, '$.guest.phone') AS guest_phone,
    (SELECT u.image FROM user u WHERE u.id = r.user_id) AS guest_image_url,
    (SELECT m.body FROM messages m WHERE m.conversation_id = r.id AND m.event_name = '${GUEST_NOTE_EVENT}' ORDER BY m.sequence LIMIT 1) AS notes,
    r.id AS conversation_id, record.answers AS answers_json, json_extract(r.payload_json, '$.cancellation.used_at') AS cancellation_used_at, record.created_at, record.updated_at, ${historicalNoShowAtSql('r')} AS no_show_at, record.private_notes,
    record.total_minor, record.currency AS total_currency,
    (SELECT pr.unit_amount = 0 FROM prices pr WHERE pr.organization_id = record.organization_id AND pr.product_variant_id = record.product_variant_id AND pr.active = 1
      AND pr.type = 'one_time' AND (pr.location_id IS NULL OR pr.location_id = record.location_id) ORDER BY pr.location_id IS NULL LIMIT 1) AS free_of_charge, record.owner, record.channel, ${stayMoneyColumns('record', 'record.total_minor IS NOT NULL')}`}
    FROM conversations r
    JOIN organization s ON s.id = r.organization_id
    JOIN (
      SELECT b.id, b.version, b.organization_id, b.status, b.party_size, b.starts_at, b.ends_at, b.timezone, b.location_id, b.product_id, b.product_variant_id, p.name, b.product_session_id, ${bookingAssignedMemberSql('b', 'cfg.assigned_member_id', 'p.kind')} AS assigned_member_id, b.created_at, b.updated_at, b.policy_json, p.kind AS product_kind, b.answers, b.private_notes, b.total_minor, b.currency, b.owner, b.channel, b.rent_settings_json
        FROM bookings b JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
        LEFT JOIN product_booking_configs cfg ON cfg.product_id = b.product_id AND cfg.organization_id = b.organization_id
    ) record ON record.id = r.booking_id AND record.organization_id = r.organization_id
    LEFT JOIN business_locations l ON l.id = record.location_id AND l.organization_id = record.organization_id
    ${changeOnly ? '' : `LEFT JOIN member_scheduling ms ON ms.organization_id = record.organization_id AND ms.member_id = record.assigned_member_id
    LEFT JOIN member host_member ON host_member.organizationId = record.organization_id AND host_member.id = record.assigned_member_id
    LEFT JOIN user u ON u.id = host_member.userId`}
    WHERE ${lookup === 'booking' ? 'record.id' : 'r.id'} = ${target.query} AND record.product_session_id IS NOT NULL AND r.kind = ? AND ${scope.buyerUserId ? `r.user_id = ${bound(scope.buyerUserId).query} AND ${CURRENT_GUEST_SQL('r')}` : `r.organization_id = ${typeof scope.organizationId === 'object' ? scope.organizationId.sql : '?'}`}`, params: [...target.params, type, ...(typeof scope.organizationId === 'object' ? [] : scope.buyerUserId ? bound(scope.buyerUserId).params : [scope.organizationId])] }
}

async function loadBookingRow(db: DbClient, ...input: Parameters<typeof bookingRowQuery>) {
  const { query, params } = bookingRowQuery(...input)
  return queryFirst<BookingRow>(db, query, params)
}

function localDateOf(row: Pick<BookingRow, 'starts_at' | 'timezone'>): string {
  const parts = localPartsAt(new Date(row.starts_at), row.timezone)
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

function localTimeOf(row: Pick<BookingRow, 'starts_at' | 'timezone'>): string {
  const parts = localPartsAt(new Date(row.starts_at), row.timezone)
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
}

/** The latest proposal on the thread while nothing has answered, withdrawn or outdated it: what it would change, from the detail's batch. */
function pendingBookingChange(rows: D1Result, locale: string): DashboardBookingDetails['pending_change'] {
  const proposal = pendingBookingChangeFrom(rows, locale)
  if (!proposal) return null
  const terms = ({ when_label, party_size, assigned_member_name }: Omit<BookingChangeTerms, 'location_title'>, location_title: string): BookingChangeTerms => ({
    when_label, party_size, assigned_member_name, location_title,
  })
  return {
    message_id: proposal.message_id,
    before: terms(proposal.before, proposal.original_location_title),
    after: terms(proposal.after, proposal.location_title),
  }
}

type BookingDetailReader = { locale?: string } & ({ env: CloudflareEnv; canReadPayments: boolean; buyerUserId?: undefined }
  | { buyerUserId: string; verifiedEmail: string | null; env: CloudflareEnv; canReadPayments?: undefined })

/** The columns of the one row a booking's facts are read beside. */
export const BOOKED_COLUMNS = ['booking_id', 'organization_id', 'conversation_id', 'product_kind', 'product_id', 'location_id']

/** Statements about one booking as one: `booked` selects it once, as BOOKED_COLUMNS, and each statement is a column beside its row. */
export const mergeBookingFacts = (booked: BatchQuery, facts: BatchQuery[]) =>
  mergeStatements(null, facts, [{ query: `booked AS MATERIALIZED (${booked.query})`, params: booked.params }], ['booked'])

/** The timed booking's own row, then its facts; `photos` are `bookedResourcePhotosQuery`'s, which a stay reads too. */
export function prepareStaffBookingDetails(now: string, withPlaces: boolean) {
  return { queries: [staffBookingRowQuery('booked.organization_id', 'booked.booking_id'), ...bookingDetailFacts(true, { now, withPlaces })], read }

  function read(db: DbClient, env: CloudflareEnv, [primary, ...facts]: D1Result[], photos: D1Result, canReadPayments: boolean, locale = 'en') {
    const row = primary!.results[0] as BookingRow | undefined
    if (!row) throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
    return composeBookingDetails(db, row, 'booking', { env, canReadPayments, locale }, [photos, ...facts])
  }
}

const staffBookingRowQuery = (organization: string, booking: string, changeOnly = false) =>
  bookingRowQuery({ organizationId: { sql: organization } }, 'booking', { query: booking }, 'booking', changeOnly)

function staffTimedActions(row: Pick<BookingRow, 'status' | 'ends_at'>, now: string) {
  return ['edit', ...timedBookingActions(row, now).map(action => action === 'change' ? 'move' : action)]
}

/** The standalone Change form needs the timed booking and display facts. */
export function prepareStaffBookingChangeDetails() {
  return {
    queries: [staffBookingRowQuery('booked.organization_id', 'booked.booking_id', true), bookedResourcePhotosQuery(), ...bookingPlacesQueries()],
    read([primary, ...display]: D1Result[], locale: string) {
      const row = primary!.results[0] as (BookingDisplayRow & Pick<BookingRow,
        'booking_id' | 'version' | 'product_session_id' | 'ends_at' | 'party_size' | 'vertical' | 'name' | 'guest_name' | 'status' | 'policy_json'>) | undefined
      if (!row) throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
      const { booking_id, version, product_id, product_kind, product_session_id, ends_at, location_id, timezone, party_size, vertical, name, guest_name } = row
      return {
        booking_id, version, product_id, product_kind, product_session_id, ends_at, location_id, timezone, party_size, vertical, name, guest_name,
        unit: 'slot' as const, type: 'booking' as const, available_actions: staffTimedActions(row, new Date().toISOString()),
        ...bookingDisplayFrom(row, display, locale, parseBookingPolicy(row.policy_json)),
      }
    },
  }
}

export type BookingChangeFacts = ReturnType<ReturnType<typeof prepareStaffBookingChangeDetails>['read']>

/**
 * The account's own timed booking by its conversation, in the batch that reads the request: its row, then its
 * display facts and agreement as one merged statement beside that row.
 * Ownership is the request's current buyer, and the payments are the ones this account made.
 */
export function prepareBuyerBookingDetails(conversationId: string, account: string | BatchQuery, locale = 'en') {
  const row = bookingRowQuery({ buyerUserId: account }, 'booking', conversationId, 'conversation')
  const facts = bookingDetailFacts(false, { buyerUserId: account, withPlaces: true })
  const merged = mergeBookingFacts({ query: `SELECT ${BOOKED_COLUMNS.join(', ')} FROM (${row.query})`, params: row.params }, [bookedResourcePhotosQuery(), ...facts, ...bookedAgreementQueries()])
  return {
    queries: [row, merged.query],
    read(db: DbClient, env: CloudflareEnv, [primary, set]: D1Result[], viewer: { userId: string; verifiedEmail: string | null }) {
      const found = primary!.results[0] as BookingRow | undefined
      if (!found) throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
      const parts = merged.read(set!)
      return composeBookingDetails(db, found, 'booking', { env, buyerUserId: viewer.userId, verifiedEmail: viewer.verifiedEmail, locale }, parts.slice(0, facts.length + 1), parts.slice(facts.length + 1))
    },
  }
}

/**
 * The same record as the account that booked it reads it: ownership is the
 * request's current buyer, the team's private notes and scheduling stay with
 * the team, and the payments are the ones this account made.
 */
// A reservation shows its offering's photos, or the location's photos for a table.
function resourcePhotoUrls(kind: ProductKind, photos: StoredMediaPlacementItem[]): string[] {
  const gallery = photos.filter(photo => photo.slot === 'gallery')
  if (kind !== 'table') return uniqueMediaAssets([...photos.filter(photo => photo.slot === 'image'), ...gallery])
    .map(mediaStillUrl).filter((url): url is string => url !== null)
  return [...new Set([resolveOwnerPicture('business_location', photos, []), ...gallery]
    .map(mediaStillUrl).filter((url): url is string => url !== null))]
}

export async function loadBuyerBookingDetails(
  db: DbClient,
  env: CloudflareEnv,
  viewer: { userId: string; verifiedEmail: string | null },
  type: DashboardRecordType,
  bookingId: string,
  lookup: 'booking' | 'conversation' = 'conversation',
  locale = 'en',
): Promise<DashboardBookingDetails> {
  const userId = viewer.userId
  if (type === 'payment') return composePurchaseDetails(db, env, { buyerUserId: userId }, bookingId)
  const row = await loadBookingRow(db, { buyerUserId: userId }, type, bookingId, lookup)
  if (!row) throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
  return composeBookingDetails(db, row, type, { env, buyerUserId: userId, verifiedEmail: viewer.verifiedEmail, locale })
}

export const bookedAgreementQueries = () => agreementQueries({ booking: { sql: 'booked.booking_id', params: [] }, organization: { sql: 'booked.organization_id', params: [] } }, true)

/** The places the booking is or may move to, and their pictures. */
function bookingPlacesQueries() {
  // A table may move to the business's tables at any of its locations.
  const places = `SELECT DISTINCT l.id, l.title
    FROM business_locations l
    WHERE l.organization_id = booked.organization_id AND (l.id = booked.location_id
       OR (booked.product_kind = 'table' AND l.status='active' AND EXISTS (
         SELECT 1 FROM product_locations pl
         JOIN products p ON p.id = pl.product_id AND p.organization_id = pl.organization_id AND p.kind = 'table'
         JOIN product_booking_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id
         WHERE pl.organization_id = l.organization_id AND pl.location_id = l.id
           AND pl.active=1 AND pl.published=1 AND p.active=1 AND c.duration_minutes>0
           AND EXISTS (SELECT 1 FROM product_publications pub
             WHERE pub.organization_id=p.organization_id AND pub.product_id=p.id AND pub.published=1)
       )))`
  return [
    { query: `${places} ORDER BY l.title` },
    mediaPlacementsQuery({ organizationId: { sql: 'booked.organization_id' }, ownerType: 'business_location', includeOrganizationFallback: true,
      owners: { sql: `SELECT id FROM (${places})` } }),
  ]
}

function bookingDetailFacts(staff: boolean, { buyerUserId, now = new Date().toISOString(), withPlaces }: { buyerUserId?: string | BatchQuery; now?: string; withPlaces: boolean }): BatchQuery[] {
  return [
    pendingBookingChangeQuery('booked.conversation_id', now),
    { query: `SELECT first_sent_at, submitted_at, revoked_at, expires_at FROM review_requests WHERE organization_id = booked.organization_id AND booking_id = booked.booking_id AND ? = 1 ORDER BY created_at DESC LIMIT 1`,
      params: [Number(staff)] },
    paymentReceiptsQuery({ sql: 'booked.organization_id' }, { bookingId: { sql: 'booked.booking_id' } }, buyerUserId),
    ...withPlaces ? bookingPlacesQueries() : [],
  ]
}

/** The booked resource's photos: a table's location, otherwise its product. */
export function bookedResourcePhotosQuery() {
  return mediaPlacementsQuery({ organizationId: { sql: 'booked.organization_id' },
    ownerType: { sql: "CASE WHEN booked.product_kind = 'table' THEN 'business_location' ELSE 'product' END" },
    owners: { sql: "SELECT CASE WHEN booked.product_kind = 'table' THEN booked.location_id ELSE booked.product_id END" } })
}

type BookingDisplayRow = Pick<BookingRow, 'organization_id' | 'location_id' | 'location_title' | 'product_id' | 'product_kind' | 'starts_at' | 'timezone'>

function bookingDisplayFrom(row: BookingDisplayRow, [photos, places, placeMedia]: Array<D1Result | undefined>, locale: string, policy: ReturnType<typeof parseBookingPolicy>) {
  if (row.location_id !== null && !row.location_title) throw new HTTPError({ statusCode: 500, message: 'The booking location is missing its title' })
  const resourceId = row.product_kind === 'table' ? row.location_id : row.product_id
  const locations = places?.results as { id: string; title: string }[] | undefined
  const locationPictures = locations && ownerPicturesFromRows(row.organization_id, 'business_location', locations.map(location => location.id), placeMedia!.results)
  return {
    location_title: row.location_id === null ? platformText(locale, 'cms.online') : row.location_title!,
    resource_photo_urls: resourcePhotoUrls(row.product_kind, resourceId ? groupMediaPlacements(photos!.results).get(resourceId) ?? [] : []),
    ...locations && { locations: locations.map(location => ({ ...location, image_url: locationPictures!.get(location.id)?.imageUrl ?? null })) },
    booking_date: localDateOf(row),
    policy: formatBookingPolicySummary(policy, locale, row.product_kind),
  }
}

async function composeBookingDetails(
  db: DbClient,
  row: BookingRow,
  type: DashboardBookingType,
  reader: BookingDetailReader,
  facts?: Awaited<ReturnType<typeof executeBatch>>,
  agreementFacts?: Awaited<ReturnType<typeof executeBatch>>,
): Promise<DashboardBookingDetails> {
  const { location_latitude: latitude, location_longitude: longitude, location_maps_url, location_address, location_title,
    policy_json: _policy, answers_json, cancellation_used_at: _cancellation, private_notes, host_json, total_minor: totalMinor, total_currency: _currency, free_of_charge: freeOfCharge, owner: _owner, channel: _channel, offline_payments_json: _offline, online_payments_json: _online, installments_json: _installments, voucher_money_json: _voucherMoney, ...booking } = row
  const address = parsePostalAddress(location_address)
  const pinFailure = coordinatesFailure({ latitude, longitude })
  if (pinFailure) throw new HTTPError({ statusCode: 500, message: pinFailure.error, data: { code: 'INVALID_STORED_LOCATION', field: pinFailure.field } })

  // The guest's own read carries the booking's agreement in the same round trip; the team's read carries it in its own batch.
  const agreement = !facts && reader.buyerUserId ? bookedAgreementQueries() : []
  const own = facts ? null : mergeBookingFacts({ query: `SELECT ${BOOKED_COLUMNS.map(column => `? AS ${column}`).join(', ')}`,
    params: [row.booking_id, row.organization_id, row.conversation_id, row.product_kind, row.product_id, row.location_id] },
  [bookedResourcePhotosQuery(), ...bookingDetailFacts(false, { buyerUserId: reader.buyerUserId, withPlaces: true }), ...agreement])
  const read = facts ?? own!.read((await executeBatch(db, [own!.query], { operation: 'Read reservation locations, media and display facts' }))[0]!)
  const [photos, proposal, review, receipt, places, placeMedia] = read
  const agreementRows = agreementFacts ?? (agreement.length ? read.slice(-agreement.length) : null)
  const policy = parseBookingPolicy(row.policy_json)
  const policyLocale = reader.locale ?? 'en'
  const display = bookingDisplayFrom(row, [photos, places, placeMedia], policyLocale, policy)
  const now = new Date().toISOString()
  const complete = isBookingComplete({ status: row.status as BookingStatus, ends_at: row.ends_at }, now)
  const payments = reader.buyerUserId || reader.canReadPayments ? await paymentReceiptsFromRows(receipt!.results) : null
  const pendingChange = pendingBookingChange(proposal!, policyLocale)
  const guestCanRetryCancellation = Boolean(reader.buyerUserId && row.status === 'cancelled' && row.cancellation_used_at
    && await canRetryGuestVisitRefund(db, { organizationId: row.organization_id, bookingId: row.booking_id, requestId: row.conversation_id, buyerUserId: reader.buyerUserId }))
  const guestCanCancel = ['pending', 'confirmed'].includes(row.status) && row.ends_at > now && !complete && !row.cancellation_used_at && (policy.advance_notice_minutes === null || outsideNotice(row.starts_at, policy.advance_notice_minutes, Date.parse(now)))
  return {
    ...booking,
    unit: 'slot',
    available_actions: reader.buyerUserId ? [
      ...(timedBookingActions(row, now).includes('change') ? ['request_change'] : []),
      ...(guestCanRetryCancellation ? ['retry_cancel'] : guestCanCancel ? ['cancel'] : []),
    ] : staffTimedActions(row, now),
    payment_id: null,
    host: host_json === null ? null : JSON.parse(host_json) as PublicProvider,
    type,
    ...display,
    free_of_charge: freeOfCharge === 1,
    location_address: formatPostalAddress(address) || null,
    location_pin: latitude === null || longitude === null ? null : { latitude, longitude },
    location_maps_url: calculateMapUrl({ title: location_title ?? '', address, latitude, longitude, maps_url: location_maps_url }),
    // The picture is the buyer's own account picture when they booked signed in; an emailed guest has none.
    // The screen shows a local date and time; the record holds one instant and
    // the zone it belongs to, so these are read off it rather than stored
    // alongside it and kept in step.
    booking_time: localTimeOf(row),
    booking_end_time: localTimeOf({ starts_at: row.ends_at, timezone: row.timezone }),
    booking_end_date: localDateOf({ starts_at: row.ends_at, timezone: row.timezone }),
    complete,
    private_notes: reader.buyerUserId ? null : private_notes,
    answers: formAnswerSnapshotsSchema.parse(JSON.parse(answers_json)),
    pending_change: pendingChange,
    payments,
    // The same rule the public cancel route applies, read here so the screen
    // does not offer a cancellation the write would refuse.
    guest_can_cancel: guestCanCancel,
    guest_can_retry_cancellation: guestCanRetryCancellation,
    guest_cancel_refunds: guestCancellationRefunds(row.starts_at, policy.advance_notice_minutes, policy, now),
    // The team reads the balance with payment access; the guest reads their own amounts, never the team's receipts.
    balance: totalMinor === null || (!reader.buyerUserId && !reader.canReadPayments) ? null
      : depositBalance({ ...row, total_minor: totalMinor }, Boolean(reader.buyerUserId)),
    review_invitation: reviewInvitationState(review!.results[0] as ReviewInvitationRow | undefined, now),
    ...(agreementRows && reader.buyerUserId ? await bookingAgreementFromRows(reader.env, agreementRows, { userId: reader.buyerUserId, verifiedEmail: reader.verifiedEmail, canManage: false, guest: true }, null, policyLocale) : {}),
  }
}

/** A session paid by a deposit (#2179), read as a stay's money is; the guest reads the amounts, never the team's receipts. */
function depositBalance(row: BookingRow & { total_minor: number }, guest: boolean): ReturnType<typeof sessionBalance> {
  if (row.total_currency === null || row.offline_payments_json === null || row.online_payments_json === null) throw new Error(`Booking ${row.booking_id} has a total without its currency or payments`)
  const balance = sessionBalance({ ...row, monthly_rate_minor: null, currency: row.total_currency, offline_payments_json: row.offline_payments_json, online_payments_json: row.online_payments_json,
    check_in_date: bookingDay(row.starts_at, row.timezone), check_out_date: bookingDay(row.ends_at, row.timezone) })
  return guest ? { ...balance, gift_voucher: null, payments: [] } : balance
}

/** The latest invitation minted for the visit, as the team reads it. */
type ReviewInvitationRow = { first_sent_at: string | null; submitted_at: string | null; revoked_at: string | null; expires_at: string }

function reviewInvitationState(request: ReviewInvitationRow | undefined, now: string): DashboardBookingDetails['review_invitation'] {
  if (!request?.first_sent_at) return null
  if (request.submitted_at) return { state: 'submitted', at: request.submitted_at }
  if (request.revoked_at) return { state: 'revoked', at: request.revoked_at }
  if (request.expires_at <= now) return { state: 'expired', at: request.expires_at }
  return { state: 'sent', at: request.first_sent_at }
}

/** Native move options read the update access row, the timed booking and its candidate slots together. */
export function prepareStaffBookingChangeSessions(source: BatchQuery, bookingId: string, input: { from: unknown; to: unknown; locationId: unknown }, access: BatchQuery) {
  const fromDay = isValidCalendarDate(input.from) ? input.from : null
  const end = input.to ?? (fromDay && addLocalDays(fromDay, 7))
  const toDay = isValidCalendarDate(end) ? end : null
  const { locationId } = input
  const invalidLocation = locationId !== undefined && (typeof locationId !== 'string' || !locationId)
  // With no from date the booking's local day can be one day either side of its UTC day.
  // Include those days plus the midnight padding for the requested location, then use its exact window below.
  const bound = (day: string | null, padding: number, daysFromBooking: number): BatchQuery => day
    ? { query: '?', params: [`${addLocalDays(day, padding)}T00:00:00.000Z`] }
    : { query: `(SELECT strftime('%Y-%m-%dT00:00:00.000Z', starts_at, ?) FROM move_booking)`, params: [`${daysFromBooking} days`] }
  const invalidDates = (input.from != null && !fromDay) || (end != null && !toDay) || (fromDay && toDay && toDay <= fromDay)
  const plan = bookingChangeSlotRead({ query: invalidLocation || invalidDates ? 'NULL' : '(SELECT organization_id FROM move_booking)', params: [] }, bookingId,
    { from: bound(fromDay, -1, -2), to: bound(toDay, 1, 9) },
    [access, { query: 'SELECT product_id, product_kind, location_id, location_title, product_session_id, party_size, starts_at, timezone FROM move_booking' }])
  return {
    query: withCte('move_booking', withCte('selected_booking', source, staffBookingRowQuery('(SELECT organization_id FROM selected_booking)', '(SELECT booking_id FROM selected_booking)', true)), plan.query, true),
    read(result: D1Result) {
      const { parts: [access, booked], slots } = plan.read(result)
      return { access: access!, options }

      function options() {
        if (invalidLocation) throw new HTTPError({ statusCode: 400, message: 'location_id must name a location' })
        const row = booked!.results[0] as Pick<BookingRow, 'product_id' | 'product_kind' | 'location_id' | 'location_title' | 'product_session_id' | 'party_size' | 'starts_at' | 'timezone'> | undefined
        if (!row) throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
        if (locationId !== undefined && locationId !== row.location_id && row.product_kind !== 'table') throw new HTTPError({ statusCode: 409, message: 'Only a table booking can move to another location' })
        const from = input.from ?? localDateOf(row)
        const to = input.to ?? (isValidCalendarDate(from) ? addLocalDays(from, 7) : null)
        if (!isValidCalendarDate(from) || !isValidCalendarDate(to) || to <= from) {
          throw new HTTPError({ statusCode: 422, message: 'Choose calendar dates with to after from' })
        }
        return bookingChangeSessionsFrom(slots, row, { from, to, locationId })
      }
    },
  }
}

/**
 * The times a timed booking can move to, read beside it as one statement: its own offering's slots, and for a table the business's tables'
 * slots at every place. The products are selected once and each slot part reads that set. `span` bounds the read in SQL across places.
 * `bookingChangeSessionsFrom` computes the displayed window in each place's timezone. `parts` ride in the same statement and read back first.
 */
export function bookingChangeSlotRead(organization: BatchQuery, bookingId: string, span: { from: BatchQuery; to: BatchQuery }, parts: BatchQuery[] = []) {
  const scope = { query: `SELECT ${organization.query} AS organization_id, ${span.from.query} AS from_instant, ${span.to.query} AS to_instant`,
    params: [...organization.params ?? [], ...span.from.params ?? [], ...span.to.params ?? []] }
  const org = 'change_scope.organization_id'
  const booked = `SELECT product_id FROM bookings WHERE organization_id=${org} AND id=?`
  const products = {
    context: 'change_scope',
    query: `SELECT product_id AS id FROM bookings WHERE organization_id=${org} AND id=? UNION SELECT p.id FROM products p
      JOIN product_locations pl ON pl.organization_id=p.organization_id AND pl.product_id=p.id
      JOIN product_booking_configs c ON c.organization_id=p.organization_id AND c.product_id=p.id
      WHERE p.organization_id=${org} AND p.kind='table' AND p.active=1 AND pl.active=1
        AND (SELECT kind FROM products WHERE organization_id=${org} AND id=(${booked}))='table'`,
    params: [bookingId, bookingId],
  }
  const slots = slotReadQueries({ organization: { query: 'merged_set.organization_id', params: [] }, products: { query: `SELECT id FROM ${MERGED_SET}`, params: [] },
    fromInstant: { query: 'merged_set.from_instant', params: [] }, toInstant: { query: 'merged_set.to_instant', params: [] },
    scope: 'bookable', replacingBookingId: bookingId, now: new Date().toISOString() })
  const bounds = { query: 'SELECT merged_set.from_instant, merged_set.to_instant' }
  const merged = mergeStatements(products, [bounds, ...parts, ...slots])
  return {
    query: withCte('change_scope', scope, merged.query, true),
    read(result: D1Result): { parts: D1Result[]; slots: BookingChangeSlots } {
      const [read, ...rest] = merged.read(result)
      const span = read!.results[0] as { from_instant: string; to_instant: string }
      return { parts: rest.slice(0, parts.length), slots: { fromInstant: span.from_instant, toInstant: span.to_instant, results: rest.slice(parts.length) } }
    },
  }
}

/** A booking-change slot read's rows, with the instants its sessions were selected between. */
export interface BookingChangeSlots { fromInstant: string; toInstant: string; results: Array<{ results: unknown[] }> }

/**
 * The sessions a booking can move to from `bookingChangeSlotRead`'s rows: at its own place, or for a table at the place named, the business's
 * table there. The booking's current session is among them when it is in the window, with the booking's own party counted as open.
 */
export function bookingChangeSessionsFrom({ results, ...read }: BookingChangeSlots, row: { product_id: string; location_id: string | null; timezone: string; location_title: string | null; product_session_id: string | null; party_size: number | null },
  input: { from: string; to: string; locationId?: string }, now = new Date().toISOString()) {
  const elsewhere = input.locationId !== undefined && input.locationId !== row.location_id
  const [configs, placements, places] = results.map(result => result.results) as [Array<{ product_id: string; product_kind: string }>, Array<{ product_id: string; location_id: string; active: number }>, Array<{ id: string; title: string; timezone: string }>]
  const place = elsewhere ? places!.find(entry => entry.id === input.locationId) : undefined
  const table = elsewhere ? placements!.filter(entry => entry.location_id === input.locationId && entry.active === 1 && configs!.some(config => config.product_id === entry.product_id && config.product_kind === 'table'))
    .map(entry => entry.product_id).sort()[0] : undefined
  const target = !elsewhere ? { product_id: row.product_id, timezone: row.timezone, location_title: row.location_title } : table && place ? { product_id: table, timezone: place.timezone, location_title: place.title } : null
  if (!target) throw new HTTPError({ statusCode: 404, message: 'That location takes no table bookings' })
  // Only a time after now can be offered, so a booking in the past reads from today.
  const from = [input.from, localDateAt(new Date(now), target.timezone)].sort()[1]!
  if (from >= input.to) return []
  const fromInstant = localDateTimeToInstant(from, '00:00', target.timezone, 'compatible').toISOString()
  const toInstant = localDateTimeToInstant(input.to, '00:00', target.timezone, 'compatible').toISOString()
  const window = { locationId: elsewhere ? input.locationId! : row.location_id,
    fromInstant: fromInstant > read.fromInstant ? fromInstant : read.fromInstant,
    toInstant: toInstant < read.toInstant ? toInstant : read.toInstant, scope: 'bookable' as const, now }
  const calendar = slotCalendars(window, results, productId => productId === target.product_id).get(target.product_id)
  if (!calendar) throw new HTTPError({ statusCode: 404, statusMessage: 'This product does not take bookings' })
  return bookableSessions(calendar.schedule, calendar.places().sessions, now).filter(session => session.starts_at >= fromInstant && session.starts_at < toInstant).map(session => ({ ...session, product_session_id: session.id, location_title: target.location_title,
    remaining: session.id === row.product_session_id && session.remaining !== null && row.party_size !== null ? session.remaining + row.party_size : session.remaining }))
}

export function isDashboardBookingType(value: string | undefined): value is DashboardBookingType {
  return value === 'booking'
}

export function isDashboardRecordType(value: string | undefined): value is DashboardRecordType {
  return isDashboardBookingType(value) || value === 'payment'
}

/**
 * A purchase on the same screen as a visit: a payment whose visit no longer
 * exists, read by the business that took it or the account that paid.
 * It has no party, time or policy, and nothing left to decide — what remains
 * is what was bought, when, from whom, and the money; an order also keeps the
 * conversation the business sends and answers it in.
 */
async function composePurchaseDetails(db: DbClient, env: CloudflareEnv, scope: BookingScope, paymentId: string): Promise<DashboardBookingDetails> {
  const plan = preparePurchaseDetails(env, scope, paymentId)
  return await plan.read(await executeBatch(db, plan.queries, { operation: 'Read purchase, receipts and media' }))
}

type PurchaseScope = { organizationId: string | { sql: string }; buyerUserId?: undefined } | { buyerUserId: string | BatchQuery; organizationId?: undefined }
type PurchaseRow = {
  organization_id: string; location_id: string | null; created_at: string; updated_at: string; price_snapshot_json: string;
  organization_name: string; vertical: string; contact_phone: string | null; buyer_name: string | null; timezone: string;
  buyer_email: string | null; buyer_image: string | null; location_slug: string | null; location_title: string | null;
  conversation_id: string | null; subject_type: string; subject_id: string | null; order_status: string | null;
  delivery_method: OrderFulfillment['delivery_method'] | null; ready_at: string | null; fulfilled_at: string | null; order_voucher: string | null
}

export function preparePurchaseDetails(env: CloudflareEnv, scope: PurchaseScope, paymentId: string) {
  const buyer = scope.buyerUserId
  const reader = buyer === undefined ? typeof scope.organizationId === 'string' ? { query: '?', params: [scope.organizationId] } : { query: scope.organizationId!.sql, params: [] }
    : typeof buyer === 'string' ? { query: '?', params: [buyer] } : buyer
  // Only a purchase held by this buyer or explicitly scoped merchant can supply media and receipts.
  const selected: BatchQuery = { query: `
    SELECT p.id AS payment_id, p.organization_id, p.location_id, p.created_at, p.updated_at, p.price_snapshot_json, s.name AS organization_name, s.vertical, p.subject_type, p.subject_id,
           o.status AS order_status, o.delivery_method, o.ready_at, o.fulfilled_at, ${orderVoucherSql('o')} AS order_voucher,
           CASE WHEN p.location_id IS NULL THEN s.contact_phone WHEN l.status = 'active' THEN l.phone END AS contact_phone,
           ${PAYER_NAME_SQL} AS buyer_name, ${PAYER_EMAIL_SQL} AS buyer_email,
           ${PAYER_IMAGE_SQL} AS buyer_image, l.slug AS location_slug, l.title AS location_title, c.id AS conversation_id,
           ${paymentTimezoneSql('p')} AS timezone
    FROM payments p
    JOIN organization s ON s.id = p.organization_id
    LEFT JOIN business_locations l ON l.id = p.location_id AND l.organization_id = p.organization_id
    LEFT JOIN orders o ON p.subject_type = 'order' AND o.id = p.subject_id AND o.organization_id = p.organization_id
    LEFT JOIN conversations c ON c.organization_id = p.organization_id AND c.id = COALESCE(o.conversation_id, CASE WHEN p.subject_type = 'membership' THEN (
      SELECT json_extract(f.price_snapshot_json, '$.membership.conversation_id') FROM payments f WHERE f.organization_id = p.organization_id AND f.subject_type = 'membership' AND f.subject_id = p.subject_id
        AND json_type(f.price_snapshot_json, '$.membership.conversation_id') = 'text' LIMIT 1) END)
    WHERE p.id = ? AND ${buyer === undefined ? 'p.organization_id' : 'p.buyer_user_id'} = ${reader.query}`,
    params: [paymentId, ...reader.params ?? []],
  }
  const organizationId = { sql: '(SELECT organization_id FROM selected_purchase)' }
  const related = [
    paymentReceiptsQuery(organizationId, { paymentId: { sql: '(SELECT payment_id FROM selected_purchase)' } }),
    mediaPlacementsQuery({ organizationId, ownerType: 'business_location',
      owners: { sql: 'SELECT location_id FROM selected_purchase WHERE location_id IS NOT NULL' }, includeOrganizationFallback: false }),
  ]
  return {
    queries: [selected, ...related.map(({ query, params = [] }) => ({
      query: `WITH selected_purchase AS (${selected.query}) ${query}`, params: [...selected.params ?? [], ...params],
    }))],
    async read([record, receipts, media]: D1Result[]): Promise<DashboardBookingDetails> {
      const payment = record!.results[0] as PurchaseRow | undefined
      if (!payment) throw new HTTPError({ statusCode: 404, message: 'Purchase not found' })
      const [receipt] = paymentReceiptsFromRows(receipts!.results)
      if (!receipt) throw new HTTPError({ statusCode: 404, message: 'Purchase not found' })
      const snapshot: unknown = JSON.parse(payment.price_snapshot_json)
      const resourceImageUrl = payment.location_id
        ? ownerPicturesFromRows(payment.organization_id, 'business_location', [payment.location_id], media!.results, false).get(payment.location_id)?.imageUrl
        : null
      const voucher = payment.order_voucher === null ? null : JSON.parse(payment.order_voucher) as OrderVoucher
      if (!snapshot || typeof snapshot !== 'object' || !('title' in snapshot) || typeof snapshot.title !== 'string' || !snapshot.title.trim()) throw new Error('Purchase has no immutable title')
      return {
        assigned_member_id: null, assigned_member_name: null, host: null,
        // A purchase asks no questions.
        answers: [],
        payment_id: paymentId,
        booking_id: null,
        version: null,
        unit: null,
        available_actions: [],
        type: 'payment',
        organization_id: payment.organization_id,
        organization_name: payment.organization_name,
        vertical: payment.vertical,
        location_id: payment.location_id,
        location_slug: payment.location_slug,
        location_title: payment.location_id === null ? 'Online' : payment.location_title ?? 'Online',
        location_address: null,
        location_pin: null,
        location_maps_url: null,
        product_kind: null,
        resource_photo_urls: resourceImageUrl ? [resourceImageUrl] : [],
        name: snapshot.title,
        guest_name: payment.buyer_name,
        guest_email: payment.buyer_email,
        guest_phone: null,
        guest_image_url: payment.buyer_image,
        party_size: null,
        booking_date: localDateOf({ starts_at: payment.created_at, timezone: payment.timezone }),
        booking_time: null,
        booking_end_time: null,
        booking_end_date: null,
        starts_at: null,
        ends_at: null,
        timezone: payment.timezone,
        status: purchaseStateLabel(receipt.payment, voucher),
        complete: true,
        notes: null,
        product_id: null,
        product_session_id: null,
        conversation_id: buyer === undefined ? payment.conversation_id : null,
        created_at: payment.created_at,
        updated_at: payment.updated_at,
        policy: null,
        private_notes: null,
        no_show_at: null,
        pending_change: null,
        locations: [],
        payments: [receipt],
        guest_can_cancel: false,
        guest_can_retry_cancellation: false,
        guest_cancel_refunds: false,
        balance: null,
        review_invitation: null,
        contact_phone: payment.contact_phone,
        ...(payment.order_status && payment.delivery_method ? { order: { status: payment.order_status, delivery_method: payment.delivery_method, ready_at: payment.ready_at, fulfilled_at: payment.fulfilled_at, gift_voucher: voucher } } : {}),
        ...(payment.subject_type === 'membership' && payment.subject_id ? { membership_id: payment.subject_id } : {}),
      }
    },
  }
}
