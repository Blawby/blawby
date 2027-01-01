import { HTTPError } from 'nitro'
import { z } from 'zod'
import { execute, executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { isChannelManagedStay, type StayChannel } from '~/shared/bookings'
import { rentScheduleSchema } from '~/shared/stay-installments'
import { stayMoney, stayMoneyFactsFrom, stayMoneyQuery } from '~/server/domain/unpaid'

/** One line of a request for money (#2839): rent or a balance, the deposit, or a one-time charge with the host's note. A line stored before there were kinds is rent, and names no amount. */
const requestedCoverSchema = z.object({
  kind: z.enum(['rent', 'deposit', 'fee']).default('rent'), period_start: z.string().nullable(), label: z.string(),
  note: z.string().nullable().default(null), amount_minor: z.number().int().positive().optional(),
})
export type RequestedCover = z.infer<typeof requestedCoverSchema>

export const rentSettingsSchema = z.object({
  rent_due_day: z.number().int().min(1).max(31).optional(),
  rent_schedule: rentScheduleSchema.optional(),
  collection_start: z.string().optional(),
  reminders_enabled_at: z.string().optional(),
  reminder_opt_out_email: z.string().optional(),
  autopay: z.object({
    session_id: z.string(),
    stripe_account_id: z.string(),
    livemode: z.boolean(),
    period_start: z.string(),
    activated_at: z.string().optional(),
    /** Why the payment method the tenant saved is not charged yet, as the host reads it. */
    failure: z.string().optional(),
    /** The money the invitation asked for with it. */
    requested_minor: z.number().int().positive().optional(),
    /** The key it was requested under, and what it pays toward. */
    requested_key: z.string().optional(),
    requested_covers: z.array(requestedCoverSchema).optional(),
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

export function rentBookingQuery(organization: BatchQuery, bookingId: string): BatchQuery {
  return { query: `SELECT b.version, b.location_id, b.user_id, b.status, b.owner, b.channel, b.rent_settings_json,
    c.id AS conversation_id, json_extract(c.payload_json,'$.guest.email') AS guest_email, json_extract(c.payload_json,'$.guest.name') AS guest_name,
    p.name AS home_name, o.name AS organization_name
    FROM bookings b JOIN conversations c ON c.organization_id=b.organization_id AND c.booking_id=b.id AND c.kind='booking'
    JOIN organization o ON o.id=b.organization_id JOIN products p ON p.id=b.product_id AND p.organization_id=b.organization_id
    WHERE b.organization_id=${organization.query} AND b.id=? AND b.product_session_id IS NULL`, params: [...organization.params ?? [], bookingId] }
}

export function rentBooking(db: DbClient, organizationId: string, bookingId: string) {
  const { query, params } = rentBookingQuery({ query: '?', params: [organizationId] }, bookingId)
  return queryFirst<RentBooking>(db, query, params)
}

export async function rentState(db: DbClient, organizationId: string, bookingId: string, now = new Date()) {
  const organization = { query: '?', params: [organizationId] }
  const [bookings, stays] = await executeBatch(db, [rentBookingQuery(organization, bookingId), stayMoneyQuery(organization, bookingId)], { operation: 'Read rent and stay money' })
  return rentStateFrom(bookings!.results[0], stays!.results[0], now)
}

export function rentStateFrom(bookingRow: unknown, stayRow: unknown, now = new Date()) {
  const booking = bookingRow as RentBooking | undefined
  const stay = stayMoneyFactsFrom(stayRow)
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

/** One rent setting as a statement for the batch of the operation that changes it; it writes no row when the reservation changed. */
export function rentSettingQuery(input: RentSettingWrite): BatchQuery {
  const key = '$.' + input.key
  return { query: `UPDATE bookings SET rent_settings_json=CASE WHEN ? IS NULL
    THEN json_remove(coalesce(rent_settings_json,'{}'), ?) ELSE json_set(coalesce(rent_settings_json,'{}'), ?, json(?)) END
    WHERE organization_id=? AND id=? AND version=? AND status='confirmed'
    ${input.expectedSession === undefined ? '' : "AND json_extract(rent_settings_json,'$.autopay.session_id') IS ?"}`,
  params: [input.value === null ? null : JSON.stringify(input.value), key, key, JSON.stringify(input.value),
    input.organizationId, input.bookingId, input.version, ...(input.expectedSession === undefined ? [] : [input.expectedSession])] }
}

export async function writeRentSetting(db: DbClient, input: RentSettingWrite) {
  const { query, params } = rentSettingQuery(input)
  if ((await execute(db, query, params)).meta.changes !== 1) throw rentSettingRefused()
}
