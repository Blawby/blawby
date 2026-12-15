import { HTTPError } from 'nitro'
import { z } from 'zod'
import { bound, executeBatch, MAX_D1_BATCH_STATEMENTS, queryFirst, type BatchQuery, type DbClient, type QueryResultRow } from '~/server/db'
import { conversationAccessSql } from '~/server/domain/conversations'
import { isBookingDay } from '~/server/domain/requests'
import { channexGet, channexList, channexRequest, ChannexError, type ChannexEnv } from '~/server/integrations/channex/client'
import type { Resource } from '~/server/integrations/channex/data'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import type { ReviewCategory } from '~/shared/review-categories'
import { CHANNEX_PROPERTY_HOME } from '~/server/integrations/channex/listing-mappings'
import { providerTimestamp } from '~/server/integrations/channex/messages'
import { providerInstant } from '~/server/domain/guest-threads/presentation'
import { addLocalDays, localDateTimeToInstant, localNow } from '~/utils/timezone'
import type { MemberAccessPrincipal } from '~/server/utils/member-access'
import { assertDemoOrganizationWriteAccess } from '~/server/utils/platform-admin-users'
import { loadPublicSocialMedia } from '~/server/utils/public-social-image'
import { publicLocationIsProtected } from '~/shared/location-sharing'
import { projectPublicLocationReview, publicReviewLocationProtectedSql } from '~/server/utils/public-location-privacy'

export async function getPublicReview(db: DbClient, organizationId: string, locationSlug: string, reviewId: string) {
  const review = await queryFirst<QueryResultRow>(db, `
    SELECT r.id, r.author_name, r.rating, r.title, r.content,
           r.owner_reply, r.owner_reply_at, r.source, r.created_at, r.original_review_date, r.original_reference, r.google_review_metadata,
           r.helpful_count, bl.title AS location_title, bl.slug AS location_slug,
           s.name AS organization_name, ${publicReviewLocationProtectedSql('r')} AS is_stay_location
    FROM reviews r
    JOIN business_locations bl ON bl.id = r.location_id
    JOIN organization s ON s.id = r.organization_id
    WHERE r.id = ?
      AND r.organization_id = ?
      AND bl.slug = ?
      AND r.status = 'approved'
    LIMIT 1
  `, [reviewId, organizationId, locationSlug])
  if (!review) return null

  const socialMedia = (await loadPublicSocialMedia(db, organizationId, 'review', [reviewId])).get(reviewId)

  const { is_stay_location, ...publicReview } = review
  return {
    ...projectPublicLocationReview(publicReview, publicLocationIsProtected(is_stay_location)),
    media: socialMedia?.media ?? [],
    social_image: socialMedia?.social_image ?? null,
  }
}

export const guestReviewCategories = ['respect_house_rules', 'communication', 'cleanliness'] as const

const guestReviewSchema = z.strictObject({
  scores: z.array(z.strictObject({ category: z.enum(guestReviewCategories), rating: z.int().min(1).max(5) }))
    .length(guestReviewCategories.length)
    .refine(scores => new Set(scores.map(score => score.category)).size === guestReviewCategories.length, 'Rate each category once'),
  public_review: z.string().refine(text => Boolean(text.trim()), 'Write a public review'),
  private_review: z.string().optional(),
  is_reviewee_recommended: z.boolean(),
})
export const guestReviewInput = z.toJSONSchema(guestReviewSchema, { unrepresentable: 'any' })

const reviewRef = z.object({ id: z.string().min(1) })
const reviewDetails = z.object({ ota: z.string().min(1), is_hidden: z.boolean() })
const reviewEvent = reviewRef.extend(reviewDetails.shape).extend({
  property_id: z.string().min(1), booking_id: z.string().min(1).nullish(), expired_at: z.string().min(1).nullish(),
})
const reviewRelationships = z.object({
  booking: z.object({ data: reviewRef.nullable() }).nullish(),
  property: z.object({ data: reviewRef }),
})
const reviewError = (status: number, code: string, message: string, field = 'booking_id') =>
  new HTTPError({ status, message, data: { code, field } })

type ReviewHome = { organization_id: string; product_id: string; property_id: string }
const reviewScore = z.number().min(1).max(10)
const revealedReview = reviewDetails.extend({
  content: z.string().nullable(),
  guest_name: z.string().nullable(),
  ota_reservation_id: z.string().min(1),
  overall_score: reviewScore,
  received_at: z.string().min(1),
  reply: z.string().nullable(),
  scores: z.array(z.object({ category: z.string().min(1), score: reviewScore })),
})
const airbnbCategories = new Map<string, ReviewCategory>([
  ['clean', 'cleanliness'], ['cleanliness', 'cleanliness'], ['accuracy', 'accuracy'],
  ['checkin', 'check_in'], ['communication', 'communication'],
])

/** Channex normalizes ratings to ten points. Only its maximum counts as a five-star review. */
const airbnbStars = (score: number) => score === 10 ? 5 : Math.max(1, Math.min(4, Math.round(score / 2)))

function reviewResource(resource: Resource, propertyId: string) {
  const details = reviewDetails.safeParse(resource.attributes)
  if (!details.success) throw new ChannexError('Channex returned a review without an OTA or visibility', 502)
  if (details.data.ota.toLowerCase() !== 'airbnb') return null
  const links = reviewRelationships.safeParse(resource.relationships)
  if (!links.success || links.data.property.data.id !== propertyId) {
    throw new ChannexError('Channex returned an Airbnb review for a different or missing property', 502)
  }
  return { ...details.data, id: resource.id, booking_id: links.data.booking?.data?.id ?? null, property_id: propertyId }
}

function revealedReviewBatches(home: ReviewHome, resources: Resource[], now: Date) {
  const scope = `m.organization_id = ? AND m.product_id = ? AND m.provider = 'channex' AND m.property_id = ? AND m.enabled = 1`
  const homeParams = [home.organization_id, home.product_id, home.property_id]
  const connected: BatchQuery = { query: `EXISTS (SELECT 1 FROM product_channel_mappings m WHERE ${scope})`, params: homeParams }
  const batches = resources.flatMap(resource => {
    const identity = reviewResource(resource, home.property_id)
    if (!identity || identity.is_hidden) return []
    const parsed = revealedReview.safeParse(resource.attributes)
    if (!parsed.success) throw new ChannexError('Channex returned invalid ratings or content for a revealed Airbnb review', 502)
    const review = parsed.data
    const scores = new Map<ReviewCategory, number>()
    for (const { category, score } of review.scores) {
      const key = airbnbCategories.get(category)
      if (!key) continue
      const rating = airbnbStars(score)
      if (scores.has(key) && scores.get(key) !== rating) throw new ChannexError('Channex returned conflicting ratings for an Airbnb review category', 502)
      scores.set(key, rating)
    }
    const reviewId = `channex:${identity.id}`
    const received = providerInstant(providerTimestamp(review.received_at, 'review', 'received_at'))
    const at = now.toISOString()
    const matches = `b.organization_id = m.organization_id AND b.channel = 'airbnb'
      AND COALESCE(b.booked_product_id, b.product_id) = m.product_id`
    const stored = `EXISTS (SELECT 1 FROM reviews WHERE id = ? AND organization_id = ? AND product_id = ? AND source = 'airbnb')`
    const storedParams = [reviewId, home.organization_id, home.product_id]
    return [[
      {
        query: `INSERT INTO reviews (id, organization_id, location_id, booking_id, product_id, google_review_id,
          author_name, rating, content, original_review_date, owner_reply, status, source, created_at, updated_at)
        SELECT ?, m.organization_id, h.location_id, COALESCE(
          (SELECT b.id FROM bookings b WHERE ${matches} AND b.provider = 'channex' AND b.external_booking_id = ?),
          (SELECT b.id FROM bookings b WHERE ${matches} AND b.channel_booking_id = ?)),
          m.product_id, ?, ?, ?, ?, ?, ?, 'approved', 'airbnb', ?, ?
        FROM product_channel_mappings m
        JOIN product_stay_configs h ON h.organization_id = m.organization_id AND h.product_id = m.product_id
        WHERE ${scope}
        ON CONFLICT(id) DO UPDATE SET location_id = excluded.location_id,
          booking_id = COALESCE(excluded.booking_id, reviews.booking_id), author_name = excluded.author_name,
          rating = excluded.rating, content = excluded.content, original_review_date = excluded.original_review_date,
          owner_reply = excluded.owner_reply, updated_at = excluded.updated_at
        WHERE reviews.organization_id = excluded.organization_id AND reviews.product_id = excluded.product_id AND reviews.source = 'airbnb'`,
        params: [reviewId, identity.booking_id, review.ota_reservation_id, identity.id, review.guest_name?.trim() ?? '',
          airbnbStars(review.overall_score), review.content, received, review.reply, at, at, ...homeParams],
      },
      { query: `DELETE FROM review_category_ratings WHERE review_id = ? AND ${connected.query} AND ${stored}`,
        params: [reviewId, ...homeParams, ...storedParams] },
      { query: `INSERT INTO review_category_ratings (review_id, category, rating)
          SELECT ?, key, value FROM json_each(?) WHERE ${connected.query} AND ${stored}`,
        params: [reviewId, JSON.stringify(Object.fromEntries(scores)), ...homeParams, ...storedParams] },
    ] satisfies BatchQuery[]]
  })
  const perBatch = Math.floor((MAX_D1_BATCH_STATEMENTS - 1) / 3)
  return Array.from({ length: Math.ceil(batches.length / perBatch) }, (_, index) => [
    ...batches.slice(index * perBatch, (index + 1) * perBatch).flat(),
    publicResourceCacheInvalidationQuery(home.organization_id, 'airbnb-reviews', connected),
  ])
}

/** First sync and resync use the same paginated Channex property collection. */
export async function syncChannexReviews(db: DbClient, env: ChannexEnv, home: ReviewHome) {
  const resources = await channexList(env, '/reviews', 'review', { 'filter[property_id]': home.property_id })
  for (const writes of revealedReviewBatches(home, resources, new Date())) {
    await executeBatch(db, writes, { operation: 'Import revealed Airbnb reviews' })
  }
}

/** Hidden notifications can establish the host's review opportunity. Revealed reviews
 * use the current GET resource and the same writer as listing sync. */
export async function mirrorChannexGuestReview(db: DbClient, env: ChannexEnv, event: 'review' | 'updated_review', propertyId: unknown, payload: unknown, now: Date) {
  const ref = reviewRef.safeParse(payload)
  if (!ref.success || typeof propertyId !== 'string' || !propertyId) {
    throw reviewError(400, 'INVALID_WEBHOOK', 'The review notification needs review and property IDs', 'payload')
  }
  const home = await queryFirst<ReviewHome & { enabled: number }>(db, CHANNEX_PROPERTY_HOME, [propertyId])
  if (!home?.enabled) return { status: 'ignored_disconnected' }

  const parsed = event === 'review' ? reviewEvent.safeParse(payload) : null
  if (parsed && (!parsed.success || parsed.data.property_id !== propertyId)) {
    throw reviewError(400, 'INVALID_WEBHOOK', 'Invalid review or mismatched property', 'payload')
  }
  const notification = parsed?.data
  if (notification && notification.ota.toLowerCase() !== 'airbnb') return { status: 'ignored_other_channel' }

  let review = notification
  let writes: BatchQuery[] = []
  if (!notification?.is_hidden) {
    const resource = await channexGet(env, `/reviews/${encodeURIComponent(ref.data.id)}`, 'review')
    if (resource.id !== ref.data.id) throw new ChannexError('Channex returned the wrong review ID', 502)
    const details = reviewResource(resource, propertyId)
    if (!details) return { status: 'ignored_other_channel' }
    review = { ...details, expired_at: notification?.expired_at }
    writes = revealedReviewBatches(home, [resource], now)[0] ?? []
  }
  if (!review?.booking_id) {
    if (writes.length) await executeBatch(db, writes, { operation: 'Import revealed Airbnb review' })
    return { status: 'review_has_no_booking' }
  }

  const providerExpiry = review.expired_at ? providerInstant(providerTimestamp(review.expired_at, 'review', 'expired_at')) : null
  // An open notification delivered later cannot reopen a review Channex has closed.
  const observedAt = now.toISOString()
  const expires = review.is_hidden || (providerExpiry !== null && providerExpiry < observedAt) ? providerExpiry : observedAt
  const [result] = await executeBatch(db, [{ query: `
    UPDATE bookings SET channex_review_id = COALESCE(channex_review_id, ?),
      guest_review_expires_at = CASE WHEN channex_review_id IS NULL OR channex_review_id = ?
        THEN COALESCE(MIN(guest_review_expires_at, ?), guest_review_expires_at, ?) ELSE guest_review_expires_at END
    WHERE provider = 'channex' AND channel = 'airbnb' AND external_booking_id = ? AND organization_id = ?
      AND COALESCE(booked_product_id, product_id) = ?
    RETURNING id, channex_review_id`, params: [review.id, review.id, expires, expires, review.booking_id, home.organization_id, home.product_id] }, ...writes],
  { operation: 'Mirror Airbnb review notification' })
  const saved = result?.results[0] as { id: string; channex_review_id: string } | undefined
  if (!saved) {
    if (!review.is_hidden) return { status: 'review_has_no_synced_booking' }
    throw reviewError(409, 'CHANNEL_REVIEW_BOOKING_NOT_FOUND', 'The Airbnb review does not match a synced stay')
  }
  return saved.channex_review_id === review.id ? { status: 'mirrored', booking_id: saved.id } : { status: 'ignored_other_review_id' }
}

export interface GuestReviewRow {
  booking_id: string
  channex_review_id: string
  guest_review: string | null
  guest_review_submitted_at: string | null
  guest_review_expires_at: string | null
  guest_review_claimed_at: string | null
  external_booking_id: string
  guest_name: string | null
  home_name: string
  starts_at: string
  ends_at: string
  timezone: string
  check_out_time: string | null
  subdomain: string | null
}

export function guestReviewQuery(organization: BatchQuery, userId: string | { sql: string }, booking: string | BatchQuery | Date): BatchQuery {
  const opportunities = booking instanceof Date
  const target = opportunities ? {
    query: `b.guest_review_submitted_at IS NULL AND b.guest_review_claimed_at IS NULL
      AND (b.guest_review_expires_at > ? OR (b.guest_review_expires_at IS NULL AND b.ends_at >= ?))`,
    params: [booking.toISOString(), addLocalDays(booking.toISOString().slice(0, 10), -16)],
  } : bound(booking)
  const access = conversationAccessSql('c', { userId })
  return {
    query: `SELECT b.id AS booking_id, b.channex_review_id, b.guest_review, b.guest_review_submitted_at, b.guest_review_expires_at,
      b.guest_review_claimed_at, b.external_booking_id,
      json_extract(c.payload_json, '$.guest.name') AS guest_name, COALESCE(h.internal_name, p.name) AS home_name,
      b.starts_at, b.ends_at, b.timezone, cfg.check_out_time, o.subdomain
    FROM bookings b
    JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
    JOIN organization o ON o.id = b.organization_id
    JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id AND p.kind = 'stay'
    JOIN product_stay_configs h ON h.organization_id = b.organization_id AND h.product_id = b.product_id
    JOIN product_booking_configs cfg ON cfg.organization_id = b.organization_id AND cfg.product_id = COALESCE(b.booked_product_id, b.product_id)
    WHERE b.organization_id = ${organization.query} AND ${opportunities ? '' : 'b.id = '}${target.query}
      AND b.provider = 'channex' AND b.channel = 'airbnb' AND b.channex_review_id IS NOT NULL
      AND (b.guest_review_submitted_at IS NOT NULL OR (
        b.status = 'confirmed' AND c.blocked_at IS NULL
        AND EXISTS (SELECT 1 FROM product_channel_mappings m WHERE m.provider = 'channex' AND m.enabled = 1
          AND m.organization_id = b.organization_id AND m.product_id = COALESCE(b.booked_product_id, b.product_id))))
      AND ${access.sql}`,
    params: [...(organization.params ?? []), ...target.params, ...access.params],
  }
}

export function guestReviewState(row: GuestReviewRow | undefined, now: Date) {
  if (!row) return null
  const timeZone = row.timezone
  const checkout = isBookingDay(row.ends_at)
    ? { date: row.ends_at, time: row.check_out_time ?? '00:00' }
    : localNow(timeZone, new Date(row.ends_at))
  const checkoutAt = isBookingDay(row.ends_at) ? localDateTimeToInstant(checkout.date, checkout.time, timeZone, 'compatible') : new Date(row.ends_at)
  const expires = row.guest_review_expires_at === null
    ? localDateTimeToInstant(addLocalDays(checkout.date, 14), checkout.time, timeZone, 'compatible')
    : new Date(row.guest_review_expires_at)
  if (!Number.isFinite(expires.getTime())) throw new Error('The Airbnb stay has an invalid review expiry')
  const expired = now >= expires
  const remaining = Math.ceil((expires.getTime() - now.getTime()) / 86_400_000)
  const days_left = now >= checkoutAt && !expired ? (row.guest_review_expires_at === null ? Math.min(14, remaining) : remaining) : null
  if ((row.guest_review === null) !== (row.guest_review_submitted_at === null)) throw new Error('The submitted guest review is incomplete')
  const guest_review = row.guest_review === null ? null : guestReviewSchema.parse(JSON.parse(row.guest_review))
  return { ...row, guest_review, days_left, expired, expiresAt: expires }
}

export async function submitGuestReview(db: DbClient, principal: MemberAccessPrincipal, bookingId: string, body: unknown, platformAdmin: boolean, now: Date) {
  const query = guestReviewQuery(bound(principal.organizationId), principal.userId, bookingId)
  const state = guestReviewState(await queryFirst<GuestReviewRow>(db, query.query, query.params) ?? undefined, now)
  if (!state) throw reviewError(404, 'GUEST_REVIEW_UNAVAILABLE', 'This stay has no open Airbnb review')
  assertDemoOrganizationWriteAccess(state, platformAdmin)
  if (state.guest_review) throw reviewError(409, 'GUEST_REVIEW_SENT', 'This review has already been sent')
  if (state.expired) throw reviewError(409, 'GUEST_REVIEW_EXPIRED', 'The Airbnb guest review window has closed')
  if (state.days_left === null) throw reviewError(404, 'GUEST_REVIEW_UNAVAILABLE', 'This stay has no open Airbnb review')
  if (state.guest_review_claimed_at) throw reviewError(409, 'GUEST_REVIEW_IN_PROGRESS', 'This review already has a submission in progress')
  const parsed = guestReviewSchema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    throw reviewError(422, 'INVALID_GUEST_REVIEW', issue.message, issue.path.join('.') || 'review')
  }

  const claim = now.toISOString()
  const claimed = await queryFirst<{ id: string }>(db, `
    UPDATE bookings SET guest_review_claimed_at = ?
    WHERE id = ? AND organization_id = ? AND guest_review_claimed_at IS NULL AND guest_review_submitted_at IS NULL
      AND channex_review_id = ? AND external_booking_id = ? AND ends_at = ? AND timezone = ? AND guest_review_expires_at IS ?
      AND EXISTS (SELECT 1 FROM (${query.query}) eligible WHERE eligible.check_out_time IS ?)
    RETURNING id`, [claim, bookingId, principal.organizationId, state.channex_review_id, state.external_booking_id,
    state.ends_at, state.timezone, state.guest_review_expires_at, ...query.params ?? [], state.check_out_time])
  if (!claimed) throw reviewError(409, 'GUEST_REVIEW_STATE_CHANGED', 'This review changed or is already being submitted')

  const guest_review = parsed.data
  const claimScope = [bookingId, principal.organizationId, claim]
  const release = async (closedAt: string | null) => {
    const released = await queryFirst<{ id: string }>(db, `
      UPDATE bookings SET guest_review_claimed_at = NULL,
        channex_review_id = CASE WHEN external_booking_id = ? THEN channex_review_id END,
        guest_review_expires_at = CASE WHEN external_booking_id = ?
          THEN COALESCE(MIN(guest_review_expires_at, ?), guest_review_expires_at, ?) END
      WHERE id = ? AND organization_id = ? AND guest_review_claimed_at = ? RETURNING id`, [state.external_booking_id, state.external_booking_id, closedAt, closedAt, ...claimScope])
    if (!released) throw reviewError(409, 'GUEST_REVIEW_STATE_CHANGED', 'The submission claim could not be released')
  }
  let result
  try {
    result = await channexRequest(principal.env, `/reviews/${encodeURIComponent(state.channex_review_id)}/guest_review`, 'POST', { review: guest_review })
  } catch (error) {
    if (error instanceof ChannexError && error.data.code === 'CHANNEX_NOT_CONFIGURED') await release(null)
    if (error instanceof ChannexError && error.providerStatus >= 400 && error.providerStatus < 500) {
      const expired = error.providerStatus === 410 || ([400, 409, 422].includes(error.providerStatus) && /\b(?:review[ _-]expired|expired[ _-]review|review(?: window| period)? (?:has )?expired)\b/i.test(error.message))
      await release(expired ? claim : null)
      if (expired) throw reviewError(409, 'GUEST_REVIEW_EXPIRED', 'Airbnb says the guest review window has closed')
    }
    // Without an explicit refusal, keep the claim. The provider may already have received the review.
    throw error
  }
  if (result.success !== true) {
    if (result.success === false) await release(null)
    throw new ChannexError('Channex did not confirm that it accepted the Airbnb guest review', 502)
  }

  const stored = await queryFirst<{ id: string }>(db, `
    UPDATE bookings SET guest_review = ?, guest_review_submitted_at = ?, guest_review_claimed_at = NULL
    WHERE id = ? AND organization_id = ? AND guest_review_claimed_at = ? RETURNING id`,
  [JSON.stringify(guest_review), new Date().toISOString(), ...claimScope])
  if (!stored) throw reviewError(409, 'GUEST_REVIEW_STATE_CHANGED', 'Channex accepted the review but the submission could not be recorded')
  return { booking_id: bookingId, guest_review }
}
