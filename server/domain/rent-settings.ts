import { HTTPError } from 'nitro'
import { z } from 'zod'
import { execute, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { isChannelManagedStay, type StayChannel } from '~/shared/bookings'
import { LONG_TERM_STAY_NIGHTS } from '~/shared/stay-cancellation'
import { rentScheduleSchema } from '~/shared/stay-installments'
import { readStayMoney, stayMoney } from '~/server/domain/unpaid'

const leasePerson = z.object({ name: z.string().trim().min(1).max(120), email: z.email().trim().toLowerCase() })
export const leaseSetupSchema = z.object({
  term: z.enum(['fixed', 'monthly']).optional(),
  additional_tenants: z.array(leasePerson).max(9).optional(),
  co_owner: leasePerson.nullable().optional(),
  deposit_confirmed: z.literal(true).optional(),
  move_in_fees: z.array(z.object({ note: z.string().trim().min(1).max(45), amount_minor: z.number().int().positive().max(99_999_999) })).max(10).optional(),
  document: z.discriminatedUnion('source', [
    z.object({ source: z.literal('template'), intent: z.literal('send') }),
    z.object({ source: z.literal('uploaded'), intent: z.enum(['send', 'store']), r2_key: z.string(), file_name: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  ]).optional(),
})
export type LeaseSetup = z.infer<typeof leaseSetupSchema>

export const rentSettingsSchema = z.object({
  lease_setup: leaseSetupSchema.optional(),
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

/** A lease that renews by the month has no end date: its stay's checkout only holds nights on the calendar. */
export const isMonthToMonth = (settings: RentSettings) => settings.lease_setup?.term === 'monthly' || settings.rent_schedule?.last_due_on === null

/** Whether a conversation's lease is out for signature or signed: a document sent or stored and not withdrawn, or the listing's own signed. */
export const leaseOutSql = (conversation: string) => `EXISTS (SELECT 1 FROM messages sent WHERE sent.conversation_id = ${conversation}
  AND ((sent.event_name IN ('agreement.sent', 'agreement.stored') AND NOT EXISTS (SELECT 1 FROM messages withdrawn WHERE withdrawn.conversation_id = sent.conversation_id
    AND withdrawn.event_name = 'agreement.cancelled' AND json_extract(withdrawn.payload_json, '$.request_id') = sent.id))
    OR (sent.event_name = 'agreement.signed' AND json_extract(sent.payload_json, '$.request_id') IS NULL)))`

/**
 * The statement a write to a lease's stated terms puts first in its batch: on a stay of lease length whose lease is out or signed, it fails the
 * whole batch, so no send or signature can land between the check and the write. `changes` narrows it to a write that would change something.
 */
export function leaseTermsGuard(organizationId: string, bookingId: string, changes: { sql: string; params: unknown[] } = { sql: '1', params: [] }): BatchQuery {
  return {
    query: `SELECT json_extract('{}', CASE WHEN EXISTS (SELECT 1 FROM bookings JOIN conversations c ON c.organization_id = bookings.organization_id AND c.booking_id = bookings.id AND c.kind = 'booking'
      WHERE bookings.organization_id = ? AND bookings.id = ? AND julianday(date(bookings.ends_at)) - julianday(date(bookings.starts_at)) >= ${LONG_TERM_STAY_NIGHTS}
        AND (${changes.sql}) AND ${leaseOutSql('c.id')}) THEN 'LEASE_TERMS_LOCKED' ELSE '$' END)`,
    params: [organizationId, bookingId, ...changes.params],
  }
}

export const LEASE_TERMS_LOCKED_MESSAGE = 'This lease is out for signature or signed, so its term, rent, deposit and fees can’t be changed.'
export const leaseTermsLocked = () => new HTTPError({ statusCode: 409, message: LEASE_TERMS_LOCKED_MESSAGE, data: { code: 'LEASE_LOCKED' } })
/** For a guarded batch's `.catch`: the guard's failure as what the host reads; anything else as it was. */
export function refuseLockedLease(error: unknown): never {
  if (error instanceof Error && error.message.includes('LEASE_TERMS_LOCKED')) throw leaseTermsLocked()
  throw error
}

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
