import { z } from 'zod/mini'
import './zod'

export interface WorkingHours { weekday: number; start: string; end: string }
export interface SchedulingInterval { start: string; end: string }
export const memberSchedulingSettingsSchema = z.object({
  member_id: z.string(), organization_id: z.string(),
  timezone: z.nullable(z.string().check(z.minLength(1))),
  weekly: z.nullable(z.array(z.object({ weekday: z.int(), start: z.string(), end: z.string() }))),
  time_off: z.nullable(z.array(z.object({ start: z.string(), end: z.string() }))),
  public_name: z.nullable(z.string()), public_photo_url: z.nullable(z.string()), public_bio: z.nullable(z.string()),
  public_approved: z.union([z.literal(0), z.literal(1)]),
  calendar_account_id: z.nullable(z.string()), calendar_ids: z.array(z.string()),
  updated_at: z.string(), updated_by: z.string(),
  calendar_status: z.enum(['internal', 'ready']),
}).check(z.refine(value => value.timezone === null ? value.weekly === null && value.time_off === null : value.weekly !== null && value.time_off !== null))
export type MemberSchedulingSettings = z.infer<typeof memberSchedulingSettingsSchema>
export const memberSchedulingResponseSchema = z.object({
  scheduling: z.nullable(memberSchedulingSettingsSchema),
  calendar_sync: z.optional(z.boolean()),
})
export type MemberSchedulingResponse = z.infer<typeof memberSchedulingResponseSchema>

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
export interface PublicProvider { name: string; photo_url: string | null; bio: string | null }
export function isPublicProvider(value: unknown): value is PublicProvider {
  return isObject(value) && typeof value.name === 'string' && Boolean(value.name.trim())
    && (value.photo_url === null || typeof value.photo_url === 'string') && (value.bio === null || typeof value.bio === 'string')
}
export const MEMBER_BUSY_SCOPES = ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.events.freebusy'] as const
/** Only the approved, authored profile is public identity; SQL joins it as `ms`. */
export const PUBLISHED_PROFILE_SQL = `ms.public_approved=1 AND length(trim(ms.public_name))>0`
/** Who can hold a booking of an offering of `kind` (member `m`, user `u`, member_scheduling `ms`): any member an experience, a verified account with a published profile a consultation. */
export const BOOKABLE_PERSON_SQL = (kind: string) => `(${kind} <> 'service' OR (u.emailVerified=1 AND ${PUBLISHED_PROFILE_SQL}))`
/** The same authored profile used on offerings, packed into a reservation's existing read. */
export const PUBLIC_PROVIDER_JSON_SQL = `json_object('name', ms.public_name, 'photo_url', ms.public_photo_url, 'bio', ms.public_bio)`
/** A reservation identifies its assigned account and displays its authored details when published. */
export const RESERVATION_HOST_SQL = `CASE WHEN ${PUBLISHED_PROFILE_SQL} THEN ${PUBLIC_PROVIDER_JSON_SQL}
  WHEN length(trim(u.name))>0 THEN json_object('name', u.name, 'photo_url', NULL, 'bio', NULL) END`
/** How the team names a member (`m` joined to user `u` and member_scheduling `ms`): the public name set for them, else their account. */
export const MEMBER_NAME_SQL = `COALESCE(NULLIF(ms.public_name,''), u.name, u.email)`
