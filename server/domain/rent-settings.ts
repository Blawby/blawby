import { HTTPError } from 'nitro'
import { z } from 'zod'
import { execute, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { isChannelManagedStay, type StayChannel } from '~/shared/bookings'
import { rentScheduleSchema } from '~/shared/stay-installments'
import { readStayMoney, stayMoney } from '~/server/domain/unpaid'

export const rentSettingsSchema = z.object({
  rent_due_day: z.number().int().min(1).max(31).optional(),
  rent_schedule: rentScheduleSchema.optional(),
  rent_preserved_amounts: z.record(z.string(), z.number().int().positive()).optional(),
  collection_start: z.string().optional(),
  reminders_enabled_at: z.string().optional(),
  reminder_opt_out_email: z.string().optional(),
  autopay: z.object({
    session_id: z.string(),
    stripe_account_id: z.string(),
    livemode: z.boolean(),
    period_start: z.string(),
    activated_at: z.string().optional(),
    /** The money the invitation asked for now, and what was owed for what it covers when it did. */
    requested_minor: z.number().int().positive().optional(),
    requested_owed_minor: z.number().int().optional(),
    /** The key it was requested under, and what it pays toward. */
    requested_key: z.string().optional(),
    requested_covers: z.array(z.object({ period_start: z.string().nullable(), label: z.string() })).optional(),
    stopping_at: z.string().optional(),
  }).optional(),
})
export type RentSettings = z.infer<typeof rentSettingsSchema>

export function rentSettings(value: string | null): RentSettings {
  return value === null ? {} : rentSettingsSchema.parse(JSON.parse(value))
}

/** A stay as its guest is asked to pay for it: `home_name` is the home's own name, never the business's internal one. */
export interface RentBooking {
  version: number
  location_id: string | null
  user_id: string | null
  status: string
  owner: 'app' | 'channel'
  channel: StayChannel
  rent_settings_json: string | null
  conversation_id: string
  guest_email: string | null
  guest_name: string | null
  home_name: string
  organization_name: string
}

export function rentBooking(db: DbClient, organizationId: string, bookingId: string) {
  return queryFirst<RentBooking>(db, `SELECT b.version, b.location_id, b.user_id, b.status, b.owner, b.channel, b.rent_settings_json,
    c.id AS conversation_id, json_extract(c.payload_json,'$.guest.email') AS guest_email, json_extract(c.payload_json,'$.guest.name') AS guest_name,
    p.name AS home_name, o.name AS organization_name
    FROM bookings b JOIN conversations c ON c.organization_id=b.organization_id AND c.booking_id=b.id AND c.kind='booking'
    JOIN organization o ON o.id=b.organization_id JOIN products p ON p.id=b.product_id AND p.organization_id=b.organization_id
    WHERE b.organization_id=? AND b.id=? AND b.product_session_id IS NULL`, [organizationId, bookingId])
}

export async function rentState(db: DbClient, organizationId: string, bookingId: string, now = new Date()) {
  const [booking, stay] = await Promise.all([rentBooking(db, organizationId, bookingId), readStayMoney(db, organizationId, bookingId)])
  if (!booking || !stay || stay.status !== 'confirmed' || isChannelManagedStay(stay) || stay.installments_json !== null) return null
  const money = stayMoney(stay, stay, now)
  if (!money.installments) return null
  return { booking, stay, money, periods: money.installments, settings: rentSettings(booking.rent_settings_json) }
}

export async function rentReviewKey(version: number, periods: NonNullable<ReturnType<typeof stayMoney>['installments']>) {
  const bytes = new TextEncoder().encode(JSON.stringify([version, periods.map(period => [
    period.period_start, period.period_end, period.due_on, period.amount_minor, period.paid_minor, period.proposed_paid_minor,
  ])]))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
}

type RentSettingWrite = {
  organizationId: string; bookingId: string; version: number; key: keyof RentSettings;
  value: NonNullable<RentSettings[keyof RentSettings]> | null; expectedSession?: string | null
}

export const rentSettingRefused = () => new HTTPError({ statusCode: 409, message: 'The reservation changed. Reload it and try again.' })

/** Replace whole settings so a nested null, such as an open-ended term, stays part of its setting. */
export function rentSettingsWrite(patch: Partial<Record<keyof RentSettings, RentSettings[keyof RentSettings] | null>>): BatchQuery {
  const entries = Object.entries(patch)
  const set = entries.filter(([, value]) => value !== null)
  const remove = entries.filter(([, value]) => value === null)
  if (!entries.length) return { query: 'rent_settings_json', params: [] }
  const base = "coalesce(rent_settings_json,'{}')"
  const query = set.length ? `json_set(${base}, ${set.map(() => '?, json(?)').join(', ')})` : base
  return { query: remove.length ? `json_remove(${query}, ${remove.map(() => '?').join(', ')})` : query,
    params: [...set.flatMap(([key, value]) => ['$.'.concat(key), JSON.stringify(value)]), ...remove.map(([key]) => '$.'.concat(key))],
  }
}

/** One rent setting as a statement for the batch of the operation that changes it; it writes no row when the reservation changed. */
export function rentSettingQuery(input: RentSettingWrite): BatchQuery {
  const settings = rentSettingsWrite({ [input.key]: input.value })
  return { query: `UPDATE bookings SET rent_settings_json=${settings.query}
    WHERE organization_id=? AND id=? AND version=? AND status='confirmed'
    ${input.expectedSession === undefined ? '' : "AND json_extract(rent_settings_json,'$.autopay.session_id') IS ?"}`,
  params: [...settings.params!, input.organizationId, input.bookingId, input.version, ...(input.expectedSession === undefined ? [] : [input.expectedSession])] }
}

export async function writeRentSetting(db: DbClient, input: RentSettingWrite) {
  const { query, params } = rentSettingQuery(input)
  if ((await execute(db, query, params)).meta.changes !== 1) throw rentSettingRefused()
}
