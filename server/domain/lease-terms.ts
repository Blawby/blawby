import { HTTPError } from 'nitro'
import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { agreementFromResults, agreementQueries, finalizedLeaseTenants, type AgreementTarget } from '~/server/domain/agreements'
import { createStay, getStay, requireManager, updateStay, type StayAccess } from '~/server/domain/stays'
import { bookingDay } from '~/server/domain/requests'
import { rentSettings } from '~/server/domain/rent-settings'
import type { CloudflareEnv } from '~/server/utils/auth'
import { LONG_TERM_STAY_NIGHTS } from '~/shared/stay-cancellation'
import { calendarDayOffset, isValidCalendarDate } from '~/shared/calendar-date'

export function leaseTermQuery(target: AgreementTarget): BatchQuery {
  return { query: `SELECT b.starts_at, b.ends_at, b.timezone, b.version, b.lease_end_confirmed_at, b.lease_renewal_of,
    b.deposit_minor, b.rent_settings_json, b.monthly_rate_minor,
    (SELECT n.id FROM bookings n WHERE n.organization_id=b.organization_id AND n.lease_renewal_of=b.id) AS renewal_id
    FROM bookings b WHERE b.organization_id=${target.organization.sql} AND b.id=${target.booking.sql}
      AND b.owner='app' AND b.channel='direct' AND b.status='confirmed' AND b.product_session_id IS NULL`,
  params: [...target.organization.params, ...target.booking.params] }
}

type TermRow = { starts_at: string; ends_at: string; timezone: string; version: number; lease_end_confirmed_at: string | null; lease_renewal_of: string | null;
  deposit_minor: number | null; rent_settings_json: string | null; monthly_rate_minor: number | null; renewal_id: string | null }

export function leaseTermFrom(row: unknown) {
  const term = row as TermRow | undefined
  if (!term) throw new HTTPError({ statusCode: 404, message: 'Lease not found' })
  const starts = bookingDay(term.starts_at, term.timezone)
  const ends = bookingDay(term.ends_at, term.timezone)
  if (!term.lease_end_confirmed_at && term.monthly_rate_minor === null && Date.parse(ends) - Date.parse(starts) < LONG_TERM_STAY_NIGHTS * 86_400_000) throw new HTTPError({ statusCode: 404, message: 'Lease not found' })
  const settings = rentSettings(term.rent_settings_json)
  return { ...term, starts, ends, dueDay: settings.rent_due_day ?? 1, ongoing: settings.rent_schedule?.last_due_on === null && !settings.rent_schedule.stopped_on, automaticRent: Boolean(settings.autopay?.activated_at || settings.autopay?.stopping_at) }
}

export async function readFinalizedLease(db: DbClient, organizationId: string, bookingId: string) {
  const target = { organization: { sql: '?', params: [organizationId] }, booking: { sql: '?', params: [bookingId] } }
  const [booking, ...agreement] = await executeBatch(db, [leaseTermQuery(target), ...agreementQueries(target, true)], { operation: 'Read the lease term' })
  const term = leaseTermFrom(booking?.results[0])
  if (finalizedLeaseTenants(agreementFromResults(agreement)) === null) throw new HTTPError({ statusCode: 409, message: 'Finalize the lease before ending its term.' })
  return term
}

export function checkLeaseEndDate(term: ReturnType<typeof leaseTermFrom>, value: unknown) {
  if (!isValidCalendarDate(value) || value <= term.starts) throw new HTTPError({ statusCode: 422, message: 'Choose a date after the current term started.', data: { field: 'check_out_date' } })
  return value
}

export function checkRenewalDates(endDate: string, { next_check_in_date, next_check_out_date }: Record<string, unknown>) {
  if (!isValidCalendarDate(next_check_in_date) || next_check_in_date < endDate) {
    throw new HTTPError({ statusCode: 422, message: 'Start the next term on or after the current end date.', data: { field: 'next_check_in_date' } })
  }
  if (!isValidCalendarDate(next_check_out_date) || calendarDayOffset(next_check_in_date, next_check_out_date) < LONG_TERM_STAY_NIGHTS) {
    throw new HTTPError({ statusCode: 422, message: `Choose an end date at least ${LONG_TERM_STAY_NIGHTS} nights after the new term starts.`, data: { field: 'next_check_out_date' } })
  }
  return { next_check_in_date, next_check_out_date }
}

export async function finishLease(env: CloudflareEnv, access: StayAccess, bookingId: string, input: Record<string, unknown>, locale: string) {
  requireManager(access)
  const term = await readFinalizedLease(env.DB, access.organizationId, bookingId)
  const endDate = checkLeaseEndDate(term, input.check_out_date)
  if (input.operation === 'renew' && term.renewal_id) throw new HTTPError({ statusCode: 409, message: 'A renewal already exists. Open it from the current lease.' })
  if (input.version !== term.version) throw new HTTPError({ statusCode: 409, message: 'This lease changed. Reopen it and try again.', data: { field: 'version' } })
  if (input.operation === 'end') return updateStay(env.DB, env, access, bookingId, { version: term.version, check_out_date: endDate }, locale, undefined, true)
  if (input.operation !== 'renew') throw new HTTPError({ statusCode: 422, message: 'Choose how to finish the lease.' })
  const dates = checkRenewalDates(endDate, input)
  const rate = input.monthly_rate_minor
  if (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate <= 0) throw new HTTPError({ statusCode: 422, message: 'Enter the new monthly rent.', data: { field: 'monthly_rate_minor' } })
  if (term.monthly_rate_minor !== null && rate !== term.monthly_rate_minor && input.tenant_notified !== true) throw new HTTPError({ statusCode: 422, message: 'Confirm you notified the tenant before changing the rent.', data: { field: 'tenant_notified' } })
  const stay = await getStay(env.DB, access, bookingId)
  return createStay(env.DB, env, access, { product_id: stay.product_id, idempotency_key: `lease-renewal:${bookingId}`, check_in_date: dates.next_check_in_date,
    check_out_date: dates.next_check_out_date, monthly_rate_minor: rate, adults: stay.adults, children: stay.children, infants: stay.infants,
    guest_name: stay.guest_name, guest_email: stay.guest_email, guest_phone: stay.guest_phone, answers: stay.answers },
  { renewal: { bookingId, version: term.version, endDate, depositMinor: term.deposit_minor, dueDay: term.dueDay, locale } })
}
