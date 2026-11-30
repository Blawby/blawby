import { z } from 'zod'
import { dashboardPresentationSchema } from './dashboard-presentation'
import { insightsIndexSchema } from './insights'

const earningsMonthSchema = z.object({ month: z.string(), paid: z.number().int(), refunded: z.number().int(), channels: z.number().int(), total: z.number().int(),
  channel_reservations: z.array(z.object({ channel: z.string(), currency: z.string(), amount: z.number().int(), count: z.number().int() })) })

const navigationRow = z.object({ id: z.string(), label: z.string(), icon: z.string(), native: z.string(), to: z.string().optional(), external_url: z.string().url().optional(), subtitle: z.string().optional(), detail: z.string().optional(), action: z.object({}).optional() })

export const dashboardMenuSchema = z.object({
  title: z.string(),
  navigation: z.array(navigationRow),
  permissions: z.object({ payments: z.boolean(), billing: z.boolean(), team: z.boolean(), invite: z.boolean() }),
  primary_action: navigationRow.nullable(),
  promo: z.object({ id: z.string(), headline: z.string(), summary: z.string(), illustration: z.string(), to: z.string() }).nullable(),
  presentation: dashboardPresentationSchema,
  cards: z.array(z.object({ id: z.string(), title: z.string(), value: z.string(), detail: z.string(), symbol: z.string(), photos: z.array(z.string()),
    // `bars` is each month's total, read by released iOS builds; `months` carries each month's parts for the stacked bar.
    bars: z.array(z.number()), months: z.array(earningsMonthSchema) })),
  insights: insightsIndexSchema.nullable(),
})
export type DashboardMenu = z.infer<typeof dashboardMenuSchema>
