import type { McpToolDefinition } from './shared'
import { pageInfoObject, paginationInputSchema, reviewObject, organizationTool } from './shared'
import type { McpExecutorContext } from './execution'
import { listOrganizationReviews } from '~/server/utils/organization-reviews'
import { guestReviewInput, guestReviewOutput, submitGuestReview } from '~/server/utils/review-management'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { paginateMcpCollection } from '~/server/utils/mcp-pagination'
import { NOT_HANDLED, requiredString } from './execution'

const reviewSummary = (review: Record<string, unknown>) => Object.fromEntries(Object.keys(reviewObject.properties).filter(key => Object.hasOwn(review, key)).map(key => [key, review[key]]))

export const REVIEWS_TOOLS: McpToolDefinition[] = [
  organizationTool({
    name: 'submit_guest_review',
    description: 'Send your review of a guest to Airbnb after checkout, only when the host asks to submit it.',
    domain: 'reviews',
    minimumRole: 'member',
    inputSchema: { booking_id: { type: 'string' }, guest_review: guestReviewInput },
    required: ['booking_id', 'guest_review'],
    outputSchema: { type: 'object', properties: { booking_id: { type: 'string' }, guest_review: guestReviewOutput }, required: ['booking_id', 'guest_review'] },
  }),
  organizationTool({
    name: 'list_reviews',
    description: 'List reviews and replies: one location’s (location_id), or without it the reviews that belong to no location.',
    domain: 'reviews',
    minimumRole: 'admin',
    inputSchema: { location_id: { type: 'string' }, ...paginationInputSchema },
    outputSchema: { type: 'object', properties: { reviews: { type: 'array', items: reviewObject }, page_info: pageInfoObject }, required: ['reviews', 'page_info'] },
  }),
]

export async function handleReviewsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  switch (toolName) {
    case 'submit_guest_review': {
      const { db, env, membership, isPlatformAdmin } = organization
      const principal = memberAccessPrincipal(membership, { env, event: ctx.event })
      return submitGuestReview(db, principal, requiredString(args, 'booking_id'), args.guest_review, isPlatformAdmin, new Date())
    }
    case 'list_reviews': {
      const locationId = args.location_id === undefined ? null : requiredString(args, 'location_id')
      const reviews = await listOrganizationReviews(organization.db, organization.organizationId, { locationId })
      const page = paginateMcpCollection(reviews, args, { resource: `reviews:${organization.organizationId}:${locationId ?? ''}` })
      return { reviews: page.items.map(reviewSummary), page_info: page.page_info }
    }
    default:
      return NOT_HANDLED
  }
}
