import { z } from 'zod/mini'
import './zod'

const metric = z.nullable(z.int().check(z.nonnegative()))

/**
 * The connected Instagram professional account's insights for a date range,
 * read live from Instagram. A metric Instagram did not return is null; zero is
 * a zero Instagram reported. Any other state names why there is no report.
 */
export const instagramInsightsSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('connected'),
    username: z.string(),
    period: z.object({ startDate: z.string(), endDate: z.string(), timezone: z.string() }),
    account: z.object({
      views: metric, reach: metric, accounts_engaged: metric, total_interactions: metric,
      likes: metric, comments: metric, shares: metric, saves: metric, replies: metric, profile_links_taps: metric,
    }),
    media: z.array(z.object({
      id: z.string(),
      permalink: z.nullable(z.string()),
      caption: z.nullable(z.string()),
      mediaType: z.string(),
      productType: z.nullable(z.string()),
      postedAt: z.string(),
      thumbnailUrl: z.nullable(z.string()),
      insights: z.nullable(z.object({ views: metric, reach: metric, likes: metric, comments: metric, shares: metric, saved: metric, total_interactions: metric })),
      unavailableReason: z.nullable(z.string()),
    })),
    moreMedia: z.boolean(),
  }),
  z.object({
    status: z.enum(['growth_plan_required', 'not_connected', 'account_unlinked', 'permission_missing']),
    message: z.string(),
  }),
])
export type InstagramInsights = z.infer<typeof instagramInsightsSchema>
