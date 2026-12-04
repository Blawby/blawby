import { z } from 'zod'
import { dashboardLayoutNodeSchema, layoutScreenSchema } from './dashboard-layout'
import { notificationControlSchema } from './device-notifications'
import { dashboardButtonSchema, dashboardPresentationSchema } from './dashboard-presentation'

export const notificationOfferSchema = z.object({
  title: z.string(), detail: z.string(), image_url: z.string(),
  enable_label: z.string(), dismiss_label: z.string(),
  image_size: z.number().int().positive(), max_width: z.number().int().positive(),
  notification_control: notificationControlSchema,
  push: z.object({
    endpoint: z.literal('/api/dashboard/devices'),
    web: z.object({ public_key: z.string().min(1), service_worker: z.string(), scope: z.string() }).nullable(),
    ios: z.boolean(),
    android: z.boolean(),
  }),
  button: dashboardButtonSchema,
  presentation: dashboardPresentationSchema,
})
export type NotificationOffer = z.infer<typeof notificationOfferSchema>

export const agendaScreenSchema = layoutScreenSchema.extend({
  sheet: z.object({
    id: z.literal('notification-offer'),
    role: z.literal('dialog'),
    accessibility_label: z.string(),
    close_label: z.string(),
    compact_below: z.number().int().positive(),
    max_width: z.number().int().positive(),
    corner_radius: z.number().nonnegative(),
    dismiss_action: z.object({ kind: z.literal('dismiss_notification_offer') }),
    content: dashboardLayoutNodeSchema,
  }).optional(),
})
export type AgendaScreen = z.infer<typeof agendaScreenSchema>

export const todayScreenResponseSchema = z.object({
  screen: agendaScreenSchema,
  notification_offer: notificationOfferSchema.nullable(),
})
export type TodayScreenResponse = z.infer<typeof todayScreenResponseSchema>
export const TODAY_REFRESH_INTERVAL_SECONDS = 60
