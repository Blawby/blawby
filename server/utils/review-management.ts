import { HTTPError } from 'nitro'
import { z } from 'zod'
import { bound, queryFirst, type BatchQuery, type DbClient, type QueryResultRow } from '~/server/db'
import { conversationMemberSql } from '~/server/domain/conversations'
import { bookingEndsInstant } from '~/server/domain/requests'
import { channexRequest, ChannexError } from '~/server/integrations/channex/client'
import { CHANNEX_PROPERTY_HOME } from '~/server/integrations/channex/listing-mappings'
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

export const guestReviewTags = {
  cleanliness: [
    'positive_neat_and_tidy', 'positive_kept_in_good_condition', 'positive_took_care_of_garbage',
    'negative_ignored_checkout_directions', 'negative_garbage', 'negative_messy_kitchen', 'negative_damage', 'negative_ruined_bed_linens',
  ],
  communication: [
    'positive_helpful_messages', 'positive_respectful', 'positive_always_responded',
    'negative_unhelpful_messages', 'negative_disrespectful', 'negative_unreachable', 'negative_slow_responses',
  ],
  respect_house_rules: [
    'negative_arrived_early', 'negative_stayed_past_checkout', 'negative_unapproved_guests', 'negative_unapproved_pet',
    'negative_did_not_respect_quiet_hours', 'negative_unapproved_filming', 'negative_unapproved_event', 'negative_smoking',
  ],
} as const
export const guestReviewCategories = ['respect_house_rules', 'communication', 'cleanliness'] as const
export const guestReviewTag = (suffix: string) => `host_review_guest_${suffix}`
const tagCodes = Object.values(guestReviewTags).flat().map(guestReviewTag)
const tagSchema = z.array(z.enum(tagCodes)).refine(tags => tags.length === new Set(tags).size, 'Tags must be distinct')
const guestReviewSchema = z.strictObject({
  scores: z.array(z.strictObject({ category: z.enum(guestReviewCategories), rating: z.int().min(1).max(5) }))
    .length(guestReviewCategories.length)
    .refine(scores => new Set(scores.map(score => score.category)).size === guestReviewCategories.length, 'Rate each category once'),
  public_review: z.string().refine(text => Boolean(text.trim()), 'Write a public review'),
  private_review: z.string().optional(),
  is_reviewee_recommended: z.boolean(),
  tags: tagSchema.optional(),
})
export const guestReviewInput = z.toJSONSchema(guestReviewSchema, { unrepresentable: 'any' })
const channexReviewSchema = z.object({
  is_hidden: z.boolean(),
  external_booking_id: z.string(),
  property_id: z.string(),
  guest_review: guestReviewSchema.optional(),
})

const webhookReviewSchema = z.object({
  id: z.string().min(1), ota: z.string().min(1), is_hidden: z.boolean(),
  property_id: z.string().min(1), booking_id: z.string().min(1),
})
const reviewError = (status: number, code: string, message: string, field: string) =>
  new HTTPError({ status, message, data: { code, field } })

/** A Channex review is the provider's target. A hidden record can arrive before any guest scores are available. */
export async function mirrorChannexGuestReview(db: DbClient, propertyId: unknown, payload: unknown) {
  if (payload && typeof payload === 'object' && 'ota' in payload && typeof payload.ota === 'string' && payload.ota !== 'AirBNB') {
    return { status: 'ignored_other_channel' }
  }
  const parsed = webhookReviewSchema.safeParse(payload)
  if (!parsed.success || propertyId !== parsed.data.property_id) {
    throw reviewError(400, 'INVALID_WEBHOOK', 'Invalid Airbnb review or mismatched property', 'payload')
  }
  const review = parsed.data
  const home = await queryFirst<{ organization_id: string; product_id: string; enabled: number }>(db, CHANNEX_PROPERTY_HOME, [review.property_id])
  if (!home?.enabled) return { status: 'ignored_disconnected' }
  const saved = await queryFirst<{ id: string }>(db, `
    INSERT INTO reviews (id, organization_id, booking_id, source, status, original_reference, channex_review)
    SELECT ?, b.organization_id, b.id, 'channex', 'channel', ?, ?
    FROM bookings b
    WHERE b.provider = 'channex' AND b.channel = 'airbnb' AND b.external_booking_id = ? AND b.organization_id = ?
      AND COALESCE(b.booked_product_id, b.product_id) = ?
    ON CONFLICT (id) DO UPDATE SET
      channex_review = CASE WHEN json_extract(reviews.channex_review, '$.is_hidden') = 0 THEN reviews.channex_review
        ELSE json_set(reviews.channex_review, '$.is_hidden', excluded.channex_review -> '$.is_hidden') END
    WHERE reviews.organization_id = excluded.organization_id AND reviews.booking_id = excluded.booking_id
      AND reviews.source = 'channex' AND reviews.original_reference = excluded.original_reference
    RETURNING id`, [`channex:${review.id}`, review.id, JSON.stringify({
    is_hidden: review.is_hidden, external_booking_id: review.booking_id, property_id: review.property_id,
  }), review.booking_id, home.organization_id, home.product_id])
  if (!saved) throw reviewError(409, 'CHANNEL_REVIEW_BOOKING_NOT_FOUND', 'The Airbnb review does not match a synced stay', 'booking_id')
  return { status: 'mirrored', review_id: saved.id }
}

export interface GuestReviewRow {
  id: string
  original_reference: string
  channex_review: string
  booking_id: string
  guest_name: string | null
  home_name: string
  starts_at: string
  ends_at: string
  timezone: string
  subdomain: string | null
}

export function guestReviewQuery(organization: BatchQuery, viewer: BatchQuery, booking?: string | BatchQuery): BatchQuery {
  const target = booking === undefined ? null : bound(booking)
  // The same membership, assignment and listing reply grants as guest messaging.
  return {
    query: `SELECT r.id, r.original_reference, r.channex_review, b.id AS booking_id,
      json_extract(c.payload_json, '$.guest.name') AS guest_name, COALESCE(h.internal_name, p.name) AS home_name,
      b.starts_at, b.ends_at, b.timezone, o.subdomain
    FROM reviews r
    JOIN bookings b ON b.organization_id = r.organization_id AND b.id = r.booking_id
    JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
    JOIN organization o ON o.id = b.organization_id
    JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id AND p.kind = 'stay'
    JOIN product_stay_configs h ON h.organization_id = b.organization_id AND h.product_id = b.product_id
    WHERE r.organization_id = ${organization.query} AND r.source = 'channex' ${target ? `AND r.booking_id = ${target.query}` : ''}
      AND b.provider = 'channex' AND b.channel = 'airbnb'
      AND b.external_booking_id = json_extract(r.channex_review, '$.external_booking_id')
      AND (json_type(r.channex_review, '$.guest_review') = 'object' OR (
        b.status = 'confirmed' AND c.blocked_at IS NULL
        AND EXISTS (SELECT 1 FROM product_channel_mappings m WHERE m.provider = 'channex' AND m.enabled = 1
          AND m.organization_id = b.organization_id AND m.product_id = COALESCE(b.booked_product_id, b.product_id)
          AND m.property_id = json_extract(r.channex_review, '$.property_id'))))
      AND ${conversationMemberSql('c', viewer.query)}`,
    params: [...(organization.params ?? []), ...(target?.params ?? []), ...(viewer.params ?? [])],
  }
}

export function guestReviewState(row: GuestReviewRow | undefined, now: Date) {
  if (!row) return null
  const review = channexReviewSchema.parse(JSON.parse(row.channex_review))
  const checkout = Date.parse(bookingEndsInstant(row.ends_at))
  if (!Number.isFinite(checkout)) throw new Error('The Airbnb stay has an invalid checkout time')
  const daysLeft = 14 - (now.getTime() - checkout) / 86_400_000
  const days_left = daysLeft > 0 && daysLeft <= 14 ? Math.ceil(daysLeft) : null
  if (review.guest_review) return { ...row, guest_review: review.guest_review, days_left }
  return review.is_hidden && days_left !== null ? { ...row, guest_review: null, days_left } : null
}

export async function submitGuestReview(db: DbClient, principal: MemberAccessPrincipal, bookingId: string, body: unknown, platformAdmin: boolean, now: Date) {
  const query = guestReviewQuery(bound(principal.organizationId), bound(principal.userId), bookingId)
  const state = guestReviewState(await queryFirst<GuestReviewRow>(db, query.query, query.params) ?? undefined, now)
  if (!state) throw reviewError(404, 'GUEST_REVIEW_UNAVAILABLE', 'This stay has no open Airbnb review', 'booking_id')
  assertDemoOrganizationWriteAccess(state, platformAdmin)
  if (state.guest_review) throw reviewError(409, 'GUEST_REVIEW_SENT', 'This review has already been sent', 'booking_id')
  const parsed = guestReviewSchema.safeParse(body)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    throw reviewError(422, 'INVALID_GUEST_REVIEW', issue.message, issue.path.join('.') || 'review')
  }
  const guest_review = parsed.data
  const result = await channexRequest(principal.env, `/reviews/${encodeURIComponent(state.original_reference)}/guest_review`, 'POST', { review: guest_review })
  if (result.success !== true) throw new ChannexError('Channex did not confirm that it accepted the Airbnb guest review', 502)
  const stored = await queryFirst<{ id: string }>(db, `
    UPDATE reviews SET channex_review = json_set(channex_review, '$.guest_review', json(?)), updated_at = ?
    WHERE id = ? AND organization_id = ? AND booking_id = ? AND source = 'channex'
      AND json_type(channex_review, '$.guest_review') IS NULL
    RETURNING id`, [JSON.stringify(guest_review), new Date().toISOString(), state.id, principal.organizationId, bookingId])
  if (!stored) throw reviewError(409, 'GUEST_REVIEW_STATE_CHANGED', 'The review changed while Channex was accepting it', 'booking_id')
  return { booking_id: bookingId, guest_review }
}
