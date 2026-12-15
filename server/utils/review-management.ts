import { HTTPError } from 'nitro'
import { z } from 'zod'
import { bound, executeBatch, MAX_D1_BATCH_STATEMENTS, queryFirst, type BatchQuery, type DbClient, type QueryResultRow } from '~/server/db'
import { conversationAccessSql } from '~/server/domain/conversations'
import { channexGet, channexList, channexRequest, ChannexError, type ChannexEnv } from '~/server/integrations/channex/client'
import type { Resource } from '~/server/integrations/channex/data'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import type { ReviewCategory } from '~/shared/review-categories'
import { CHANNEX_PROPERTY_HOME } from '~/server/integrations/channex/listing-mappings'
import { providerTimestamp } from '~/server/integrations/channex/messages'
import { providerInstant } from '~/server/domain/guest-threads/presentation'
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
const reviewDetails = z.object({
  ota: z.string().min(1),
  is_hidden: z.boolean().nullish(),
  is_submitted: z.boolean(),
  submission_expires_at: z.string().min(1).nullish(),
  ota_reservation_id: z.string().min(1),
  meta: z.object({ listing_id: z.string().min(1).nullish() }).nullish(),
  overall_score: z.number().min(0).max(10),
  scores: z.array(z.object({ category: z.string().min(1), score: z.number().min(0).max(10) })),
})
const reviewRelationships = z.object({
  booking: z.object({ data: reviewRef.nullable() }).nullish(),
  property: z.object({ data: reviewRef }),
})
const reviewError = (status: number, code: string, message: string, field = 'booking_id') =>
  new HTTPError({ status, message, data: { code, field } })

type ReviewHome = { organization_id: string; product_id: string; property_id: string }
const revealedReview = z.object({
  content: z.string().nullable(),
  guest_name: z.string().nullable(),
  received_at: z.string().min(1),
  reply: z.string().nullable(),
})
const airbnbCategories = new Map<string, ReviewCategory>([
  ['clean', 'cleanliness'], ['cleanliness', 'cleanliness'], ['accuracy', 'accuracy'],
  ['checkin', 'check_in'], ['communication', 'communication'],
])

function airbnbStars(score: number) {
  if (score < 2) throw new ChannexError('Channex returned a revealed Airbnb rating below one star', 502)
  return score / 2
}

function reviewResource(resource: Resource, propertyId: string) {
  const ota = z.object({ ota: z.string().min(1) }).safeParse(resource.attributes)
  if (ota.success && ota.data.ota.toLowerCase() !== 'airbnb') return null
  const details = reviewDetails.safeParse(resource.attributes)
  if (!details.success) throw new ChannexError('Channex returned invalid Airbnb review state', 502)
  const links = reviewRelationships.safeParse(resource.relationships)
  if (!links.success || links.data.property.data.id !== propertyId) {
    throw new ChannexError('Channex returned an Airbnb review for a different or missing property', 502)
  }
  return { ...details.data, id: resource.id, booking_id: links.data.booking?.data?.id ?? null }
}

function reviewWrites(home: ReviewHome, resource: Resource, now: Date) {
  const scope = `m.organization_id = ? AND m.product_id = ? AND m.provider = 'channex' AND m.property_id = ? AND m.enabled = 1`
  const homeParams = [home.organization_id, home.product_id, home.property_id]
  const identity = reviewResource(resource, home.property_id)
  if (!identity) return []
  const listing = identity.meta?.listing_id ?? null
  const listingScope = `NOT EXISTS (SELECT 1 FROM product_airbnb_listings l WHERE l.listing_id = ?
    AND (l.organization_id <> m.organization_id OR l.product_id <> m.product_id))`
  const connected: BatchQuery = {
    query: `EXISTS (SELECT 1 FROM product_channel_mappings m WHERE ${scope} AND ${listingScope})`,
    params: [...homeParams, listing],
  }
  const stayScope = `b.organization_id = m.organization_id AND b.channel = 'airbnb' AND b.provider = 'channex'
    AND COALESCE(b.booked_product_id, b.product_id) = m.product_id`
  const stay = `COALESCE(
    (SELECT b.id FROM bookings b WHERE ${stayScope} AND b.external_booking_id = ?),
    (SELECT b.id FROM bookings b WHERE ${stayScope} AND b.channel_booking_id = ?))`
  const stayParams = [identity.booking_id, identity.ota_reservation_id]
  const expires = identity.submission_expires_at
    ? providerInstant(providerTimestamp(identity.submission_expires_at, 'review', 'submission_expires_at')) : null
  const at = now.toISOString()
  const writes: BatchQuery[] = [{
    query: `UPDATE bookings SET channex_review_id = ?, guest_review_submitted_at = COALESCE(guest_review_submitted_at, ?),
      guest_review_expires_at = CASE
        WHEN guest_review_expires_at <= ? AND ? > ? THEN guest_review_expires_at ELSE ? END
      WHERE id = (SELECT ${stay} FROM product_channel_mappings m WHERE ${scope} AND ${listingScope})
        AND (channex_review_id IS NULL OR channex_review_id = ?)
        AND (channex_review_id IS NOT ? OR guest_review_submitted_at IS NOT COALESCE(guest_review_submitted_at, ?)
          OR guest_review_expires_at IS NOT ?)`,
    params: [identity.id, identity.is_submitted ? at : null, at, expires, at, expires, ...stayParams, ...homeParams, listing,
      identity.id, identity.id, identity.is_submitted ? at : null, expires],
  }]
  if (identity.is_hidden === true || identity.overall_score === 0 || !identity.scores.length) return writes
  const parsed = revealedReview.safeParse(resource.attributes)
  if (!parsed.success) throw new ChannexError('Channex returned invalid ratings or content for a revealed Airbnb review', 502)
  const review = parsed.data
  const scores = new Map<ReviewCategory, number>()
  for (const { category, score } of identity.scores) {
    const key = airbnbCategories.get(category)
    if (!key) continue
    const rating = airbnbStars(score)
    if (scores.has(key) && scores.get(key) !== rating) throw new ChannexError('Channex returned conflicting ratings for an Airbnb review category', 502)
    scores.set(key, rating)
  }
  const reviewId = `channex:${identity.id}`
  const received = providerInstant(providerTimestamp(review.received_at, 'review', 'received_at'))
  const stored = `EXISTS (SELECT 1 FROM reviews WHERE id = ? AND organization_id = ? AND product_id = ? AND source = 'airbnb')`
  const storedParams = [reviewId, home.organization_id, home.product_id]
  return [...writes,
    {
      query: `INSERT INTO reviews (id, organization_id, location_id, booking_id, product_id, google_review_id,
        author_name, rating, content, original_review_date, owner_reply, status, source, created_at, updated_at)
      SELECT ?, m.organization_id, h.location_id, ${stay},
        m.product_id, ?, ?, ?, ?, ?, ?, 'approved', 'airbnb', ?, ?
      FROM product_channel_mappings m
      JOIN product_stay_configs h ON h.organization_id = m.organization_id AND h.product_id = m.product_id
      WHERE ${scope} AND ${listingScope}
      ON CONFLICT(id) DO UPDATE SET location_id = excluded.location_id,
        booking_id = COALESCE(excluded.booking_id, reviews.booking_id), author_name = excluded.author_name,
        rating = excluded.rating, content = excluded.content, original_review_date = excluded.original_review_date,
        owner_reply = excluded.owner_reply, updated_at = excluded.updated_at
      WHERE reviews.organization_id = excluded.organization_id AND reviews.product_id = excluded.product_id AND reviews.source = 'airbnb'`,
      params: [reviewId, ...stayParams, identity.id, review.guest_name?.trim() ?? '',
        airbnbStars(identity.overall_score), review.content, received, review.reply, at, at, ...homeParams, listing],
    },
    { query: `DELETE FROM review_category_ratings WHERE review_id = ? AND ${connected.query} AND ${stored}`,
      params: [reviewId, ...connected.params!, ...storedParams] },
    { query: `INSERT INTO review_category_ratings (review_id, category, rating)
        SELECT ?, key, value FROM json_each(?) WHERE ${connected.query} AND ${stored}`,
      params: [reviewId, JSON.stringify(Object.fromEntries(scores)), ...connected.params!, ...storedParams] },
  ] satisfies BatchQuery[]
}

/** First sync and resync use the same paginated Channex property collection. */
export async function syncChannexReviews(db: DbClient, env: ChannexEnv, home: ReviewHome) {
  const resources = await channexList(env, '/reviews', 'review', { 'filter[property_id]': home.property_id })
  const now = new Date()
  const perBatch = Math.floor((MAX_D1_BATCH_STATEMENTS - 1) / 4)
  for (let index = 0; index < resources.length; index += perBatch) {
    const groups = resources.slice(index, index + perBatch).map(resource => reviewWrites(home, resource, now))
    const writes = groups.flat()
    if (groups.some(group => group.length > 1)) {
      writes.push(publicResourceCacheInvalidationQuery(home.organization_id, 'airbnb-reviews'))
    }
    if (writes.length) await executeBatch(db, writes, { operation: 'Import Airbnb reviews' })
  }
}

/** Review notifications use the current GET resource for provider submission state. */
export async function mirrorChannexGuestReview(db: DbClient, env: ChannexEnv, _event: 'review' | 'updated_review', propertyId: unknown, payload: unknown, now: Date) {
  const ref = reviewRef.safeParse(payload)
  if (!ref.success || typeof propertyId !== 'string' || !propertyId) {
    throw reviewError(400, 'INVALID_WEBHOOK', 'The review notification needs review and property IDs', 'payload')
  }
  const home = await queryFirst<ReviewHome & { enabled: number }>(db, CHANNEX_PROPERTY_HOME, [propertyId])
  if (!home?.enabled) return { status: 'ignored_disconnected' }
  const resource = await channexGet(env, `/reviews/${encodeURIComponent(ref.data.id)}`, 'review')
  if (resource.id !== ref.data.id) throw new ChannexError('Channex returned the wrong review ID', 502)
  const writes = reviewWrites(home, resource, now)
  if (!writes.length) return { status: 'ignored_other_channel' }
  if (writes.length > 1) writes.push(publicResourceCacheInvalidationQuery(home.organization_id, 'airbnb-reviews'))
  await executeBatch(db, writes, { operation: 'Mirror Airbnb review notification' })
  return { status: 'mirrored' }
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
  subdomain: string | null
}

export function guestReviewQuery(organization: BatchQuery, userId: string | { sql: string }, booking: string | BatchQuery | Date): BatchQuery {
  const opportunities = booking instanceof Date
  const target = opportunities ? {
    query: `b.guest_review_submitted_at IS NULL AND b.guest_review_claimed_at IS NULL
      AND b.guest_review_expires_at > ?`,
    params: [booking.toISOString()],
  } : bound(booking)
  const access = conversationAccessSql('c', { userId })
  return {
    query: `SELECT b.id AS booking_id, b.channex_review_id, b.guest_review, b.guest_review_submitted_at, b.guest_review_expires_at,
      b.guest_review_claimed_at, b.external_booking_id,
      json_extract(c.payload_json, '$.guest.name') AS guest_name, COALESCE(h.internal_name, p.name) AS home_name,
      b.starts_at, b.ends_at, b.timezone, o.subdomain
    FROM bookings b
    JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
    JOIN organization o ON o.id = b.organization_id
    JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id AND p.kind = 'stay'
    JOIN product_stay_configs h ON h.organization_id = b.organization_id AND h.product_id = b.product_id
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
  const expires = row.guest_review_expires_at === null ? null : new Date(row.guest_review_expires_at)
  if (expires && !Number.isFinite(expires.getTime())) throw new Error('The Airbnb stay has an invalid review submission deadline')
  const expired = expires !== null && now >= expires
  const days_left = expires && !expired && !row.guest_review_submitted_at
    ? Math.ceil((expires.getTime() - now.getTime()) / 86_400_000) : null
  const guest_review = row.guest_review === null ? null : guestReviewSchema.parse(JSON.parse(row.guest_review))
  return { ...row, guest_review, days_left, expired, expiresAt: expires }
}

export async function submitGuestReview(db: DbClient, principal: MemberAccessPrincipal, bookingId: string, body: unknown, platformAdmin: boolean, now: Date) {
  const query = guestReviewQuery(bound(principal.organizationId), principal.userId, bookingId)
  const state = guestReviewState(await queryFirst<GuestReviewRow>(db, query.query, query.params) ?? undefined, now)
  if (!state) throw reviewError(404, 'GUEST_REVIEW_UNAVAILABLE', 'This stay has no open Airbnb review')
  assertDemoOrganizationWriteAccess(state, platformAdmin)
  if (state.guest_review_submitted_at) throw reviewError(409, 'GUEST_REVIEW_SENT', 'This review has already been sent')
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
      AND channex_review_id = ? AND external_booking_id = ? AND guest_review_expires_at IS ?
      AND EXISTS (${query.query})
    RETURNING id`, [claim, bookingId, principal.organizationId, state.channex_review_id, state.external_booking_id,
    state.guest_review_expires_at, ...query.params ?? []])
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
    UPDATE bookings SET guest_review = ?, guest_review_submitted_at = COALESCE(guest_review_submitted_at, ?), guest_review_claimed_at = NULL
    WHERE id = ? AND organization_id = ? AND guest_review_claimed_at = ? RETURNING id`,
  [JSON.stringify(guest_review), new Date().toISOString(), ...claimScope])
  if (!stored) throw reviewError(409, 'GUEST_REVIEW_STATE_CHANGED', 'Channex accepted the review but the submission could not be recorded')
  return { booking_id: bookingId, guest_review }
}
