import { z } from 'zod/mini'
import './zod'
import { dashboardButtonSchema, dashboardPresentationSchema } from './dashboard-presentation-contract'

const deviceNotificationActionSchema = z.enum([
  'enable', 'disable', 'retry_check', 'retry_enable', 'retry_disable', 'open_system_settings',
])
export type DeviceNotificationAction = z.infer<typeof deviceNotificationActionSchema>

const deviceNotificationStateSchema = z.enum([
  'checking', 'enabling', 'disabling', 'off', 'on', 'permission_denied', 'requires_home_screen', 'unsupported',
  'unavailable', 'check_failed', 'enable_failed', 'disable_failed',
])
export type DeviceNotificationState = z.infer<typeof deviceNotificationStateSchema>

const stateSchema = z.object({
  detail: z.string(),
  show_in_offer: z.optional(z.literal(true)), show_offer_detail: z.optional(z.literal(true)),
  actions: z.array(z.object({ kind: deviceNotificationActionSchema, label: z.string() })),
})
export const deviceNotificationStatesSchema = z.record(deviceNotificationStateSchema, stateSchema)
export const notificationControlSchema = z.object({
  title: z.string(),
  presentation: dashboardPresentationSchema,
  button: dashboardButtonSchema,
  max_width: z.number().check(z.positive()),
  states: deviceNotificationStatesSchema,
})
export type NotificationControl = z.infer<typeof notificationControlSchema>
