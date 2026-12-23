import type { McpToolDefinition } from './shared'
import { pageInfoObject, paginationInputSchema, reviewObject, organizationTool } from './shared'
import type { McpExecutorContext } from './execution'
import { listOrganizationReviews } from '~/server/utils/organization-reviews'
import { paginateMcpCollection } from '~/server/utils/mcp-pagination'
import { NOT_HANDLED, requiredString } from './execution'

const reviewSummary = (review: Record<string, unknown>) => Object.fromEntries(Object.keys(reviewObject.properties).filter(key => Object.hasOwn(review, key)).map(key => [key, review[key]]))

export const REVIEWS_TOOLS: McpToolDefinition[] = [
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
