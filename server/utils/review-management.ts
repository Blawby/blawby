import { publishBusinessInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { HTTPError } from 'nitro'
import { z } from 'zod'
import { bound, execute, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient, type QueryResultRow } from '~/server/db'
import { conversationAccessSql } from '~/server/domain/conversations'
import { channexAccount, channexRequest, ChannexError, type ChannexEnv } from '~/server/integrations/channex/client'
import { resource } from '~/server/integrations/channex/data'
import { SHOW_AIRBNB_REVIEWS_PATH } from '~/server/utils/organization-reviews'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import type { ReviewCategory } from '~/shared/review-categories'
import { CHANNEX_PROPERTY_HOME } from '~/server/integrations/channex/listing-mappings'
import { providerTimestamp } from '~/server/integrations/channex/messages'
import { providerInstant } from '~/server/domain/guest-threads/presentation'
import { bookingOperationsScope, type MemberAccessPrincipal } from '~/server/utils/member-access'
import { platformText } from '~/shared/platform-locales'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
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
  updated_at: z.string().min(1),
  overall_score: z.number(),
  scores: z.array(z.object({ category: z.string().min(1), score: z.number() })),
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
  ['checkin', 'check_in'], ['communication', 'communication'], ['location', 'location'], ['value', 'value'],
])

function airbnbStars(score: number, field: string) {
  if (![2, 4, 6, 8, 10].includes(score)) throw new Error(`Airbnb sent an invalid score for ${field}. Expected a whole-star score from 2 to 10.`)
  return score / 2
}

function providerReviewTime(value: string, field: string) {
  return providerInstant(providerTimestamp(value, 'review', field))
}

function reviewResource(value: unknown, propertyId: string) {
  const item = resource(value, 'review')
  const ota = z.object({ ota: z.string().min(1) }).parse(item.attributes).ota
  if (ota.toLowerCase() !== 'airbnb') return null
  const review = reviewDetails.parse(item.attributes)
  const links = reviewRelationships.parse(item.relationships)
  if (links.property.data.id !== propertyId) throw new Error('Airbnb returned a review for a different property.')
  const version = providerTimestamp(review.updated_at, 'review', 'updated_at')
  const expiry = review.submission_expires_at ? providerReviewTime(review.submission_expires_at, 'submission_expires_at') : null
  const identity = { ...review, id: item.id, version, expiry, bookingId: links.booking?.data?.id ?? null }
  if (review.is_hidden === true || review.overall_score === 0) return { ...identity, rated: null, invalidRating: null }
  try {
    const rating = airbnbStars(review.overall_score, 'overall rating')
    if (!review.scores.length) throw new Error('Airbnb returned a revealed review without category scores.')
    const scores: Partial<Record<ReviewCategory, number>> = {}
    for (const score of review.scores) {
      const category = airbnbCategories.get(score.category)
      if (!category) throw new Error(`Airbnb sent an unknown review category: ${score.category}.`)
      if (score.score === 0) continue
      const stars = airbnbStars(score.score, score.category)
      if (scores[category] !== undefined && scores[category] !== stars) throw new Error('Airbnb returned conflicting scores for one review category.')
      scores[category] = stars
    }
    const fields = revealedReview.parse(item.attributes)
    return { ...identity, invalidRating: null, rated: {
      name: fields.guest_name?.trim(), content: fields.content, reply: fields.reply, rating, scores,
      received: providerReviewTime(fields.received_at, 'received_at'),
    } }
  } catch (invalidRating) {
    return { ...identity, rated: null, invalidRating }
  }
}

type ProviderReview = NonNullable<ReturnType<typeof reviewResource>>
const reviewScope = `m.organization_id = ? AND m.product_id = ? AND m.property_id = ? AND m.provider = 'channex' AND m.enabled = 1`
const reviewHomeParams = (home: ReviewHome) => [home.organization_id, home.product_id, home.property_id]

interface ReviewMatch {
  booking_id: string | null
  booking_review_id: string | null
  booking_version: string | null
  claim: string | null
  submitted: string | null
  guest_name: string | null
  saved_id: string | null
  saved_version: string | null
  saved_booking: string | null
  location_id: string | null
}

function reviewMatch(home: ReviewHome, review: ProviderReview): BatchQuery {
  const match = `b.organization_id = m.organization_id AND b.channel = 'airbnb' AND b.provider = 'channex'
    AND COALESCE(b.booked_product_id, b.product_id) = m.product_id`
  return {
    query: `SELECT b.id AS booking_id, b.channex_review_id AS booking_review_id,
        b.channex_review_updated_at AS booking_version, b.guest_review_claimed_at AS claim,
        b.guest_review_submitted_at AS submitted, json_extract(c.payload_json, '$.guest.name') AS guest_name,
        r.id AS saved_id, r.channex_updated_at AS saved_version, r.booking_id AS saved_booking, h.location_id
      FROM product_channel_mappings m JOIN product_stay_configs h ON h.organization_id = m.organization_id AND h.product_id = m.product_id
      LEFT JOIN bookings b ON b.id = COALESCE(
        (SELECT b.id FROM bookings b WHERE ${match} AND b.external_booking_id = ?),
        (SELECT b.id FROM bookings b WHERE ${match} AND b.channel_booking_id = ?))
      LEFT JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
      LEFT JOIN reviews r ON r.id = ? AND r.organization_id = m.organization_id AND r.product_id = m.product_id AND r.source = 'airbnb'
      WHERE ${reviewScope} AND NOT EXISTS (SELECT 1 FROM product_airbnb_listings l WHERE l.listing_id = ?
        AND (l.organization_id <> m.organization_id OR l.product_id <> m.product_id))
        AND NOT EXISTS (SELECT 1 FROM reviews c WHERE c.id = ? AND (c.organization_id IS NOT m.organization_id
          OR c.product_id IS NOT m.product_id OR c.source <> 'airbnb'))`,
    params: [review.bookingId, review.ota_reservation_id, `channex:${review.id}`, ...reviewHomeParams(home), review.meta?.listing_id ?? null, `channex:${review.id}`],
  }
}

type ReviewSyncResult = { imported: number; updated: number; could_not_import: number; reasons: string[]; failed_reviews?: Record<string, string> }
export type { ReviewSyncResult }
const emptyReviewSync = (): ReviewSyncResult => ({ imported: 0, updated: 0, could_not_import: 0, reasons: [] })
function reportReviewFailure(result: ReviewSyncResult, error: unknown) {
  result.could_not_import++
  const reason = error instanceof z.ZodError ? 'Airbnb returned incomplete or invalid review fields.' : error instanceof Error ? error.message : String(error)
  if (!result.reasons.includes(reason)) result.reasons.push(reason)
}

async function importReviewPage(db: DbClient, home: ReviewHome, values: unknown[], readStarted: string, result: ReviewSyncResult, failed?: Map<string, string>, full = false) {
  const report = (error: unknown, revision?: { id: string; version: string }) => {
    if (revision) failed?.set(revision.id, revision.version)
    reportReviewFailure(result, error)
  }
  let unchanged = true
  const reviews = values.flatMap(value => {
    const identity = z.object({ id: z.string().min(1), attributes: z.object({ updated_at: z.string().min(1) }) }).safeParse(value)
    const revision = identity.success ? { id: identity.data.id, version: identity.data.attributes.updated_at } : undefined
    if (!full && revision && failed?.get(revision.id) === revision.version) return []
    try {
      const parsed = reviewResource(value, home.property_id)
      if (revision) failed?.delete(revision.id)
      return parsed ? [parsed] : []
    } catch (error) {
      unchanged = false
      report(error, revision)
      return []
    }
  })
  if (!reviews.length) return unchanged
  const matches = await executeBatch(db, reviews.map(review => reviewMatch(home, review)), { operation: 'Match Airbnb reviews' })
  const at = readStarted
  const writes: BatchQuery[] = []
  const counts: Array<{ index: number; key: 'imported' | 'updated' }> = []
  let anonymous: string | undefined
  for (const [index, review] of reviews.entries()) {
    const match = matches[index]?.results[0] as ReviewMatch | undefined
    if (!match) {
      unchanged = false
      report('The Airbnb review does not match this home.', review)
      continue
    }
    const eligibleBooking = match.booking_id && (!match.booking_review_id || match.booking_review_id === review.id)
    const reconcileClaim = Boolean(match.claim && match.claim < readStarted)
    if (eligibleBooking && (match.booking_version !== review.version || reconcileClaim || (review.is_submitted && !match.submitted))) {
      unchanged = false
      writes.push({
        query: `UPDATE bookings AS b SET channex_review_id = ?, channex_review_updated_at = ?,
          guest_review_submitted_at = COALESCE(guest_review_submitted_at,
            CASE WHEN guest_review_claimed_at IS NULL OR guest_review_claimed_at < ? THEN ? END),
          guest_review_expires_at = CASE
            WHEN guest_review_expires_at <= ? AND ? > ? THEN guest_review_expires_at ELSE ? END,
          guest_review_claimed_at = CASE WHEN guest_review_claimed_at < ? THEN NULL ELSE guest_review_claimed_at END
          WHERE b.id = ? AND b.organization_id = ? AND b.channel = 'airbnb' AND b.provider = 'channex'
            AND COALESCE(b.booked_product_id, b.product_id) = ?
            AND (channex_review_id IS NULL OR channex_review_id = ?)
            AND (channex_review_updated_at IS NULL OR channex_review_updated_at <= ?)`,
        params: [review.id, review.version, readStarted, review.is_submitted ? at : null, at, review.expiry, at, review.expiry,
          readStarted, match.booking_id, home.organization_id, home.product_id, review.id, review.version],
      })
    } else if (!review.rated && !eligibleBooking) {
      // There is no stored stay to compare on a later sync. Keep looking for older reviews.
      unchanged = false
    }
    if (review.invalidRating) {
      unchanged = false
      report(review.invalidRating, review)
    }
    if (!review.rated) continue
    if (match.saved_version && match.saved_version > review.version) continue
    if (match.saved_version === review.version && (!match.booking_id || match.saved_booking === match.booking_id)) continue
    unchanged = false
    const rated = review.rated
    const guest = rated.name || match.guest_name?.trim().split(/\s+/)[0]
    if (!guest && !anonymous) anonymous = platformText(await getSourceLocale(db, home.organization_id), 'cms.airbnb_review_guest')
    const id = `channex:${review.id}`
    const savedParams = [id, home.organization_id, home.product_id, review.version]
    const saved = `SELECT 1 FROM reviews WHERE id = ? AND organization_id = ? AND product_id = ? AND source = 'airbnb' AND channex_updated_at = ?`
    counts.push({ index: writes.length, key: match.saved_id ? 'updated' : 'imported' })
    writes.push(match.saved_id ? {
      query: `UPDATE reviews SET location_id = ?, booking_id = COALESCE(?, booking_id), author_name = ?, rating = ?, content = ?,
        original_review_date = ?, owner_reply = ?, channex_updated_at = ?, updated_at = ?
        WHERE id = ? AND organization_id = ? AND product_id = ? AND source = 'airbnb' AND channex_updated_at IS ?
        AND EXISTS (SELECT 1 FROM product_channel_mappings m WHERE ${reviewScope})`,
      params: [match.location_id, match.booking_id, guest || anonymous, rated.rating, rated.content, rated.received, rated.reply, review.version,
        at, id, home.organization_id, home.product_id, match.saved_version, ...reviewHomeParams(home)],
    } : {
      query: `INSERT INTO reviews (id, organization_id, location_id, booking_id, product_id, google_review_id, channex_updated_at,
        author_name, rating, content, original_review_date, owner_reply, status, source, created_at, updated_at)
      SELECT ?, m.organization_id, h.location_id, ?, m.product_id, ?, ?, ?, ?, ?, ?, ?,
        CASE WHEN json_extract(o.settings_json, '${SHOW_AIRBNB_REVIEWS_PATH}') = 1 THEN 'approved' ELSE 'pending' END, 'airbnb', ?, ?
      FROM product_channel_mappings m JOIN product_stay_configs h ON h.organization_id = m.organization_id AND h.product_id = m.product_id
      JOIN organization o ON o.id = m.organization_id
      WHERE ${reviewScope}
      ON CONFLICT(id) DO NOTHING`,
      params: [id, match.booking_id, review.id, review.version, guest || anonymous, rated.rating, rated.content, rated.received,
        rated.reply, at, at, ...reviewHomeParams(home)],
    }, {
      query: `DELETE FROM review_category_ratings WHERE review_id = ? AND EXISTS (${saved})`,
      params: [id, ...savedParams],
    }, {
      query: `INSERT INTO review_category_ratings (review_id, category, rating) SELECT ?, key, value FROM json_each(?) WHERE EXISTS (${saved})`,
      params: [id, JSON.stringify(rated.scores), ...savedParams],
    })
  }
  if (counts.length) writes.push(publicResourceCacheInvalidationQuery(home.organization_id, 'airbnb-reviews', {
    query: `EXISTS (SELECT 1 FROM reviews WHERE organization_id = ? AND product_id = ? AND status = 'approved' AND source = 'airbnb' AND updated_at = ?)`,
    params: [home.organization_id, home.product_id, at],
  }))
  if (writes.length) {
    const written = await executeBatch(db, writes, { operation: 'Import Airbnb reviews' })
    for (const { index, key } of counts) result[key] += written[index]?.meta.changes ?? 0
  }
  return unchanged
}

export async function syncChannexReviews(db: DbClient, env: ChannexEnv, home: ReviewHome, full = false): Promise<ReviewSyncResult> {
  const result = emptyReviewSync()
  let jobId: string | undefined
  const failed = new Map<string, string>()
  try {
    const previous = await queryFirst<{ id: string; review_sync: string | null }>(db, `SELECT id, review_sync FROM airbnb_sync_jobs
      WHERE organization_id = ? AND product_id = ? ORDER BY updated_at DESC LIMIT 1`, [home.organization_id, home.product_id])
    jobId = previous?.id
    if (previous?.review_sync) {
      const checkpoint = z.object({ failed_reviews: z.record(z.string(), z.string()).optional() }).parse(JSON.parse(previous.review_sync))
      for (const [id, version] of Object.entries(checkpoint.failed_reviews ?? {})) failed.set(id, version)
    }
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({ 'filter[property_id]': home.property_id, 'order[received_at]': 'desc',
        'pagination[page]': String(page), 'pagination[limit]': '100' })
      const started = new Date().toISOString()
      const body = await channexRequest(channexAccount(env, home.property_id), `/reviews?${query}`)
      const { data, meta } = z.object({ data: z.array(z.unknown()), meta: z.object({ total: z.int().nonnegative() }) }).parse(body)
      if (!data.length && (page - 1) * 100 < meta.total) throw new Error('Airbnb returned an empty page before the end of the review list.')
      if (await importReviewPage(db, home, data, started, result, failed, full) && !full) break
      if (page * 100 >= meta.total) break
    }
    const claims = await queryAll<{ channex_review_id: string }>(db, `SELECT b.channex_review_id FROM bookings b
      WHERE b.organization_id = ? AND COALESCE(b.booked_product_id, b.product_id) = ?
        AND b.provider = 'channex' AND b.channel = 'airbnb' AND b.guest_review_claimed_at IS NOT NULL AND b.channex_review_id IS NOT NULL`,
    [home.organization_id, home.product_id])
    for (const claim of claims) {
      await importReviewById(db, env, home, claim.channex_review_id, result)
    }
  } catch (error) {
    reportReviewFailure(result, error)
  }
  if (failed.size) result.failed_reviews = Object.fromEntries(failed)
  if (full && jobId) {
    try {
      await execute(db, 'UPDATE airbnb_sync_jobs SET review_sync = ? WHERE id = ? AND organization_id = ?',
        [JSON.stringify(result), jobId, home.organization_id])
    } catch (error) {
      reportReviewFailure(result, error)
    }
  }
  return result
}

async function importReviewById(db: DbClient, env: ChannexEnv, home: ReviewHome, id: string, result: ReviewSyncResult, started = new Date().toISOString()) {
  const response = await channexRequest(channexAccount(env, home.property_id), `/reviews/${encodeURIComponent(id)}`)
  const identity = reviewRef.safeParse(response.data)
  if (!identity.success || identity.data.id !== id) {
    reportReviewFailure(result, 'Airbnb returned the wrong review ID.')
    return
  }
  await importReviewPage(db, home, [response.data], started, result)
}

export async function mirrorChannexGuestReview(db: DbClient, env: ChannexEnv & GuestInboxPublicationEnv, propertyId: unknown, payload: unknown, now: Date) {
  const ref = reviewRef.safeParse(payload)
  if (!ref.success || typeof propertyId !== 'string' || !propertyId) {
    throw reviewError(400, 'INVALID_WEBHOOK', 'The review notification needs review and property IDs', 'payload')
  }
  const home = await queryFirst<ReviewHome & { enabled: number }>(db, CHANNEX_PROPERTY_HOME, [propertyId])
  if (!home?.enabled) {
    if (env.CHANNEX_PRODUCTION_ROUTE !== undefined) throw reviewError(503, 'CHANNEL_PROPERTY_NOT_READY', 'The review property is awaiting account transfer', 'property_id')
    return { status: 'ignored_disconnected' }
  }
  const result = emptyReviewSync()
  try {
    await importReviewById(db, env, home, ref.data.id, result, now.toISOString())
  } catch (error) {
    if (!(error instanceof ChannexError) || error.providerStatus !== 404) throw error
    throw reviewError(503, 'REVIEW_NOT_IMPORTED', 'Airbnb could not find the review.', 'payload.id')
  }
  if (result.could_not_import) throw reviewError(422, 'REVIEW_NOT_IMPORTED', result.reasons.join(' '), 'payload.id')
  await publishBusinessInvalidation(env, home.organization_id)
  return { status: 'mirrored', review_sync: result }
}

export interface GuestReviewRow {
  property_id: string | null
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
    query: `SELECT b.id AS booking_id, m.property_id, b.channex_review_id, b.guest_review, b.guest_review_submitted_at, b.guest_review_expires_at,
      b.guest_review_claimed_at, b.external_booking_id,
      json_extract(c.payload_json, '$.guest.name') AS guest_name, COALESCE(h.internal_name, p.name) AS home_name,
      b.starts_at, b.ends_at, b.timezone, o.subdomain
    FROM bookings b
    JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
    JOIN organization o ON o.id = b.organization_id
    JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id AND p.kind = 'stay'
    JOIN product_stay_configs h ON h.organization_id = b.organization_id AND h.product_id = b.product_id
    LEFT JOIN product_channel_mappings m ON m.provider = 'channex' AND m.enabled = 1
      AND m.organization_id = b.organization_id AND m.product_id = COALESCE(b.booked_product_id, b.product_id)
    WHERE b.organization_id = ${organization.query} AND ${opportunities ? '' : 'b.id = '}${target.query}
      AND b.provider = 'channex' AND b.channel = 'airbnb' AND b.channex_review_id IS NOT NULL
      AND (b.guest_review_submitted_at IS NOT NULL OR (
        b.status = 'confirmed' AND c.blocked_at IS NULL
        AND m.property_id IS NOT NULL))
      AND EXISTS (SELECT 1 FROM member reviewer WHERE reviewer.organizationId = b.organization_id
        AND reviewer.userId = ${typeof userId === 'string' ? '?' : userId.sql}
        AND ${roleMatchesSql('reviewer.role', rolesAllowing({ operations: ['update'] }))})
      AND ${access.sql}`,
    params: [...(organization.params ?? []), ...target.params, ...(typeof userId === 'string' ? [userId] : []), ...access.params],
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
  if (await bookingOperationsScope(principal) !== 'manage') throw reviewError(403, 'FORBIDDEN', 'Only booking managers can send an Airbnb guest review')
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

  if (!state.property_id) throw reviewError(409, 'GUEST_REVIEW_UNAVAILABLE', 'The review property is disconnected')
  const account = channexAccount(principal.env, state.property_id)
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
    await queryFirst<{ id: string }>(db, `
      UPDATE bookings SET guest_review_claimed_at = NULL,
        channex_review_id = CASE WHEN external_booking_id = ? THEN channex_review_id END,
        guest_review_expires_at = CASE WHEN external_booking_id = ?
          THEN COALESCE(MIN(guest_review_expires_at, ?), guest_review_expires_at, ?) END
      WHERE id = ? AND organization_id = ? AND guest_review_claimed_at = ? RETURNING id`, [state.external_booking_id, state.external_booking_id, closedAt, closedAt, ...claimScope])
    // Another viewer's pane showed the claim as in progress.
    await publishBusinessInvalidation(principal.env, principal.organizationId)
  }
  const reviewPath = `/reviews/${encodeURIComponent(state.channex_review_id)}`
  const reconcile = async (error: unknown) => {
    let submitted: boolean
    try {
      const response = await channexRequest(account, reviewPath)
      const review = resource(response.data, 'review')
      if (review.id !== state.channex_review_id) throw new Error('Airbnb returned the wrong review ID.')
      submitted = z.boolean().parse(review.attributes.is_submitted)
    } catch (readError) {
      throw new HTTPError({ status: 502, message: 'Airbnb has not confirmed the review yet',
        data: { code: 'GUEST_REVIEW_IN_PROGRESS', field: 'booking_id' }, cause: new AggregateError([error, readError]) })
    }
    if (!submitted) {
      await release(null)
      throw new HTTPError({ status: 502, message: 'Airbnb did not submit the review', data: { code: 'GUEST_REVIEW_NOT_SUBMITTED', field: 'booking_id' }, cause: error })
    }
  }
  let result
  try {
    result = await channexRequest(account, `${reviewPath}/guest_review`, 'POST', { review: guest_review })
  } catch (error) {
    if (error instanceof ChannexError && error.data.code === 'CHANNEX_NOT_CONFIGURED') {
      await release(null)
      throw error
    }
    if (error instanceof ChannexError && error.providerStatus >= 400 && error.providerStatus < 500 && error.providerStatus !== 408) {
      const expired = error.providerStatus === 410 || ([400, 409, 422].includes(error.providerStatus) && /\b(?:review[ _-]expired|expired[ _-]review|review(?: window| period)? (?:has )?expired)\b/i.test(error.message))
      await release(expired ? claim : null)
      if (expired) throw reviewError(409, 'GUEST_REVIEW_EXPIRED', 'Airbnb says the guest review window has closed')
      throw error
    }
    await reconcile(error)
  }
  if (result && result.success !== true) {
    if (result.success === false) {
      await release(null)
      throw new ChannexError('Channex did not accept the Airbnb guest review', 502)
    }
    await reconcile(new Error('Airbnb returned no submission outcome.'))
  }

  const stored = await queryFirst<{ id: string }>(db, `
    UPDATE bookings SET guest_review = ?, guest_review_submitted_at = COALESCE(guest_review_submitted_at, ?),
      guest_review_claimed_at = NULL
    WHERE id = ? AND organization_id = ? AND channex_review_id = ? AND external_booking_id = ?
      AND (guest_review_claimed_at = ? OR (guest_review_claimed_at IS NULL AND guest_review IS NULL)) RETURNING id`,
  [JSON.stringify(guest_review), new Date().toISOString(), bookingId, principal.organizationId, state.channex_review_id, state.external_booking_id, claim])
  if (!stored) throw reviewError(409, 'GUEST_REVIEW_STATE_CHANGED', 'Channex accepted the review but the submission could not be recorded')
  await publishBusinessInvalidation(principal.env, principal.organizationId)
  return { booking_id: bookingId, guest_review }
}
