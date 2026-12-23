import { z } from 'zod/mini'
import './zod'
import { dashboardLayoutNodeSchema, layoutScreenSchema } from './dashboard-layout'
import { deviceNotificationStatesSchema } from './device-notifications'

export const agendaScreenSchema = z.extend(z.required(layoutScreenSchema, { refresh_interval_seconds: true }), {
  sheet: z.optional(z.object({
    id: z.literal('notification-offer'),
    role: z.literal('dialog'),
    accessibility_label: z.string(),
    close_label: z.string(),
    compact_below: z.int().check(z.positive()),
    max_width: z.int().check(z.positive()),
    corner_radius: z.number().check(z.nonnegative()),
    dismiss_action: z.object({ kind: z.literal('dismiss_notification_offer') }),
    platforms: z.object({ web: z.boolean(), ios: z.boolean(), android: z.boolean() }),
    states: deviceNotificationStatesSchema,
    content: dashboardLayoutNodeSchema,
  })),
})
export type AgendaScreen = z.infer<typeof agendaScreenSchema>
export type NotificationSheet = NonNullable<AgendaScreen['sheet']>

export const todayScreenResponseSchema = z.object({
  screen: agendaScreenSchema, has_today_work: z.optional(z.boolean()),
})
export type TodayScreenResponse = z.infer<typeof todayScreenResponseSchema>
export const TODAY_REFRESH_INTERVAL_SECONDS = 60
