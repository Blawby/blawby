import type { McpToolDefinition } from './shared'
import { pageInfoObject, paginationInputSchema, reviewObject, organizationTool } from './shared'
import type { McpExecutorContext } from './execution'
import { listOrganizationReviews } from '~/server/utils/organization-reviews'
import { guestReviewInput, submitGuestReview } from '~/server/utils/review-management'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { paginateMcpCollection } from '~/server/utils/mcp-pagination'
import { NOT_HANDLED, requiredString } from './execution'

const reviewSummary = (review: Record<string, unknown>) => Object.fromEntries(Object.keys(reviewObject.properties).filter(key => Object.hasOwn(review, key)).map(key => [key, review[key]]))

export const REVIEWS_TOOLS: McpToolDefinition[] = [
  organizationTool({
    name: 'submit_guest_review',
    description: 'Send your review of the guest to Airbnb for an eligible checked-out Airbnb stay within its review window. Only send when the host asks to submit the final ratings and text. Use the booking_id of the stay.',
    domain: 'reviews',
    minimumRole: 'member',
    inputSchema: { booking_id: { type: 'string' }, guest_review: guestReviewInput },
    required: ['booking_id', 'guest_review'],
    outputSchema: { type: 'object', properties: { booking_id: { type: 'string' }, guest_review: guestReviewInput }, required: ['booking_id', 'guest_review'] },
  }),
  organizationTool({
    name: 'list_organization_reviews',
    description: "Read site-wide reviews that have no location, including existing replies, provenance and verification status. This tool makes no changes.",
    domain: 'reviews',
    minimumRole: 'admin',
    inputSchema: { ...paginationInputSchema },
    outputSchema: { type: 'object', properties: { reviews: { type: 'array', items: reviewObject }, page_info: pageInfoObject }, required: ['reviews', 'page_info'] },
  }),
  organizationTool({
      name: 'list_location_reviews',
      description: "Read reviews and existing replies for the selected location. Includes review provenance and verification status. Replies to imported Google reviews are managed in Google; this tool makes no changes.",
      domain: 'reviews',
      minimumRole: 'admin',
      inputSchema: { location_id: { type: 'string' }, ...paginationInputSchema },
      required: ['location_id'],
      outputSchema: {
        type: 'object',
        properties: { reviews: { type: 'array', items: reviewObject }, page_info: pageInfoObject },
        required: ['reviews', 'page_info'],
      },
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
    case "list_organization_reviews":
      {
        const reviews = await listOrganizationReviews(organization.db, organization.organizationId, { locationId: null });
        const page = paginateMcpCollection(reviews, args, { resource: `organization-reviews:${organization.organizationId}` });
        return { reviews: page.items.map(reviewSummary), page_info: page.page_info };
      }
    case "list_location_reviews":
      {
        const locationId = requiredString(args, "location_id");
        const reviews = await listOrganizationReviews(organization.db, organization.organizationId, { locationId });
        const page = paginateMcpCollection(reviews, args, { resource: `location-reviews:${organization.organizationId}:${locationId}` });
        return { reviews: page.items.map(reviewSummary), page_info: page.page_info };
      }
    default:
      return NOT_HANDLED
  }
}
