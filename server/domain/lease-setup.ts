import { HTTPError } from 'nitro'
import { z } from 'zod'
import { type BatchQuery, type DbClient, executeBatch, queryFirst } from '~/server/db'
import { bookingDay } from '~/server/domain/requests'
import { isMonthToMonth, leaseOutSql, leaseSetupSchema, rentSettings } from '~/server/domain/rent-settings'
import { requireManager, updateStay, type StayAccess } from '~/server/domain/stays'
import { addLocalDays, isValidCalendarDate } from '~/shared/calendar-date'
import { isLeaseStay } from '~/shared/agreements'
import { contractualRentPeriods, monthlyRatePeriods, rentProjectionEnd, type RentSchedule } from '~/shared/stay-installments'

const day = z.string().refine(isValidCalendarDate)
const terms = z.object({ term: z.enum(['fixed', 'monthly']), check_in_date: day, check_out_date: day.optional(), one_year: z.boolean().optional() })
const tenants = z.object({ guest_name: z.string().trim().min(1).max(120), guest_email: z.email().trim().toLowerCase(), additional_tenants: leaseSetupSchema.shape.additional_tenants.unwrap() })
const host = z.object({ co_owner: leaseSetupSchema.shape.co_owner.unwrap() })
const rent = z.object({ monthly_rate_minor: z.number().int().positive().max(99_999_999), rent_due_day: z.number().int().min(1).max(31), first_period: z.enum(['prorate', 'full']) })
const fees = z.object({ move_in_fees: leaseSetupSchema.shape.move_in_fees.unwrap() })

export const LEASE_SETUP_STEPS = ['term', 'tenants', 'host', 'rent', 'deposit', 'move-in'] as const

type LeaseRow = { version: number; starts_at: string; ends_at: string; timezone: string; guest_name: string | null; guest_email: string | null;
  monthly_rate_minor: number | null; currency: string; deposit_minor: number | null; rent_settings_json: string | null; has_template: number; lease_out: number; has_receipts: number }

export function leaseSetupQuery(organization: string, bookingId: string, params: unknown[] = []): BatchQuery {
  return { query: `SELECT b.version, b.starts_at, b.ends_at, b.timezone, b.monthly_rate_minor, b.currency, b.deposit_minor, b.rent_settings_json,
      json_extract(c.payload_json, '$.guest.name') AS guest_name, json_extract(c.payload_json, '$.guest.email') AS guest_email,
      EXISTS (SELECT 1 FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id AND ma.status = 'active'
        WHERE mp.organization_id = b.organization_id AND mp.owner_type = 'product' AND mp.owner_id = b.product_id AND mp.slot = 'agreement_template' AND mp.status = 'active') AS has_template,
      ${leaseOutSql('c.id')} AS lease_out,
      (EXISTS (SELECT 1 FROM payments paid WHERE paid.organization_id = b.organization_id AND paid.subject_type = 'booking' AND paid.subject_id = b.id)
        OR EXISTS (SELECT 1 FROM offline_payments receipt WHERE receipt.organization_id = b.organization_id AND receipt.booking_id = b.id AND receipt.purpose = 'payment')) AS has_receipts
    FROM bookings b JOIN product_stay_configs s ON s.product_id = b.product_id
    JOIN conversations c ON c.organization_id = b.organization_id AND c.booking_id = b.id AND c.kind = 'booking'
    WHERE b.organization_id = ${organization} AND b.id = ? AND b.status = 'confirmed' AND b.owner = 'app' AND b.channel = 'direct'`, params: [...params, bookingId] }
}

export function leaseSetupFrom(row: unknown) {
  if (!row) throw new HTTPError({ statusCode: 404, message: 'This stay is unavailable for lease setup.' })
  const { starts_at, ends_at, timezone, rent_settings_json, has_template, lease_out, has_receipts, ...facts } = row as LeaseRow
  const check_in_date = bookingDay(starts_at, timezone)
  const check_out_date = bookingDay(ends_at, timezone)
  if (!isLeaseStay({ check_in_date, check_out_date })) throw new HTTPError({ statusCode: 422, message: 'Choose a stay of at least 28 nights.' })
  const settings = rentSettings(rent_settings_json)
  const out = lease_out === 1
  // Rent that is out in a lease, was paid toward, is collected automatically or follows its own contractual dates is changed from Payment.
  const rent_locked = out || has_receipts === 1 || settings.autopay !== undefined || Boolean(settings.rent_schedule && !settings.rent_schedule.first_period)
  return { ...facts, check_in_date, check_out_date, timezone, has_template: has_template === 1, out, rent_locked, month_to_month: isMonthToMonth(settings),
    lease_setup: settings.lease_setup ?? {}, rent_due_day: settings.rent_due_day, rent_schedule: settings.rent_schedule }
}

/** Shared summary math for the wizard and the move-in request. */
export function leaseMoveIn(facts: ReturnType<typeof leaseSetupFrom>) {
  const rate = facts.monthly_rate_minor
  const schedule = facts.rent_schedule
  const fees = facts.lease_setup.move_in_fees ?? []
  const stay = { check_in_date: facts.check_in_date, check_out_date: facts.check_out_date, monthly_rate_minor: rate ?? 0 }
  const rent_minor = rate && schedule && facts.rent_due_day && (schedule.first_period || facts.rent_locked)
    ? contractualRentPeriods(stay, facts.rent_due_day, schedule, rentProjectionEnd(schedule.first_due_on))?.[0]?.amount_minor ?? null
    : rate && facts.rent_locked ? monthlyRatePeriods(stay)[0]?.amount_minor ?? null : null
  const deposit_minor = facts.deposit_minor ?? 0
  return { rent_minor, deposit_minor, fees, total_minor: rent_minor === null ? null : rent_minor + deposit_minor + fees.reduce((sum, fee) => sum + fee.amount_minor, 0) }
}

export function leaseSetupCompletion(facts: ReturnType<typeof leaseSetupFrom>) {
  const setup = facts.lease_setup
  return {
    term: setup.term !== undefined || facts.out,
    tenants: Boolean(facts.guest_name && facts.guest_email && setup.additional_tenants !== undefined),
    host: setup.co_owner !== undefined,
    rent: facts.rent_locked || Boolean(facts.monthly_rate_minor && facts.rent_due_day && facts.rent_schedule?.first_period),
    deposit: setup.deposit_confirmed === true || facts.out,
    move_in: setup.move_in_fees !== undefined && (facts.rent_locked || leaseMoveIn(facts).total_minor !== null),
    document: setup.document?.source === 'uploaded' || (setup.document?.source === 'template' && facts.has_template),
  }
}

export async function readLeaseSetup(db: DbClient, organizationId: string, bookingId: string) {
  const query = leaseSetupQuery('?', bookingId, [organizationId])
  return leaseSetupFrom(await queryFirst(db, query.query, query.params ?? []))
}

function leaseInput<T extends z.ZodType>(schema: T, value: unknown, message: string): z.output<T> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new HTTPError({ statusCode: 422, message, data: { code: 'VALIDATION_ERROR', field: parsed.error.issues[0]?.path[0] } })
  return parsed.data
}

function yearAfter(date: string) {
  const month = `${Number(date.slice(0, 4)) + 1}${date.slice(4, 7)}`
  const sameDay = month + date.slice(7)
  return isValidCalendarDate(sameDay) ? sameDay : `${month}-28`
}

function leaseSchedule(start: string, end: string, term: 'fixed' | 'monthly', first_period: 'prorate' | 'full'): RentSchedule {
  return { first_due_on: start, last_due_on: term === 'fixed' ? addLocalDays(end, -1) : null, first_period }
}

const leaseLocked = (message: string) => new HTTPError({ statusCode: 409, message, data: { code: 'LEASE_LOCKED' } })
const LEASE_OUT = 'This lease is out for signature or signed. Cancel the signing request before changing it.'
const RENT_SET = 'Rent on this stay is already set up. Change it from Payment.'

/** The stay owns all contact, date and rent writes. Its version also guards the lease-only answers. */
export async function saveLeaseSetup(db: DbClient, env: Parameters<typeof updateStay>[1], access: StayAccess, bookingId: string, body: Record<string, unknown>, locale = 'en') {
  requireManager(access)
  const [booking, operator] = await executeBatch(db, [leaseSetupQuery('?', bookingId, [access.organizationId]), {
    query: 'SELECT lower(email) AS email FROM user WHERE id = ?', params: [access.actorId],
  }], { operation: 'Read the lease and host for setup' })
  const facts = leaseSetupFrom(booking?.results[0])
  const actor = operator?.results[0] as { email: string } | undefined
  if (!actor) throw new Error('The lease host has no Better Auth account')
  const setup = { ...facts.lease_setup }
  const patch: Record<string, unknown> & { version: unknown } = { version: body.version }
  let schedule: RentSchedule | undefined
  switch (body.step) {
    case 'term': {
      const answer = leaseInput(terms, body, 'Enter the lease dates.')
      const start = answer.check_in_date
      const end = answer.term === 'monthly' ? (facts.check_out_date >= addLocalDays(start, 28) ? facts.check_out_date : addLocalDays(start, 28))
        : answer.one_year ? yearAfter(start) : answer.check_out_date
      if (!end || !isLeaseStay({ check_in_date: start, check_out_date: end })) throw new HTTPError({ statusCode: 422, message: 'Choose an end date at least 28 nights after the start date.', data: { field: 'check_out_date' } })
      const datesChanged = start !== facts.check_in_date || end !== facts.check_out_date
      const termChanged = (setup.term !== undefined && answer.term !== setup.term)
        || (facts.rent_schedule !== undefined && (answer.term === 'monthly') !== (facts.rent_schedule.last_due_on === null))
      // A value already set is kept as it is: only a change is written, and a lease that is out takes none.
      if (facts.out && (datesChanged || termChanged)) throw leaseLocked(LEASE_OUT)
      if (facts.rent_locked && termChanged) throw leaseLocked(RENT_SET)
      if (datesChanged) Object.assign(patch, { check_in_date: start, check_out_date: end })
      setup.term = answer.term
      if (!facts.rent_locked && facts.rent_schedule?.first_period && (datesChanged || termChanged)) schedule = leaseSchedule(start, end, answer.term, facts.rent_schedule.first_period)
      break
    }
    case 'tenants': {
      const { guest_name, guest_email, additional_tenants } = leaseInput(tenants, body, 'Enter each tenant’s name and email address.')
      const emails = [actor.email, guest_email, ...additional_tenants.map(person => person.email), ...(setup.co_owner ? [setup.co_owner.email] : [])]
      if (new Set(emails).size !== emails.length) throw new HTTPError({ statusCode: 422, message: 'Enter a different email address for each signer.' })
      Object.assign(patch, { guest_name, guest_email })
      setup.additional_tenants = additional_tenants
      break
    }
    case 'host': {
      const { co_owner } = leaseInput(host, body.has_co_owner === false ? { co_owner: null } : body, 'Enter the co-owner’s name and email address.')
      if (co_owner && [actor.email, facts.guest_email?.toLowerCase(), ...setup.additional_tenants?.map(person => person.email) ?? []].includes(co_owner.email)) {
        throw new HTTPError({ statusCode: 422, message: 'Enter a different email address for each signer.' })
      }
      setup.co_owner = co_owner
      break
    }
    case 'rent': {
      const { monthly_rate_minor, rent_due_day, first_period } = leaseInput(rent, body, 'Enter a monthly rent amount and due day.')
      const unchanged = monthly_rate_minor === facts.monthly_rate_minor && rent_due_day === facts.rent_due_day
      if (facts.rent_locked) {
        if (!unchanged) throw leaseLocked(facts.out ? LEASE_OUT : RENT_SET)
        return { booking_id: bookingId, version: facts.version }
      }
      if (!setup.term) throw new HTTPError({ statusCode: 422, message: 'Complete the lease term first.' })
      if (unchanged && first_period === facts.rent_schedule?.first_period) return { booking_id: bookingId, version: facts.version }
      Object.assign(patch, { monthly_rate_minor, rent_due_day })
      schedule = leaseSchedule(facts.check_in_date, facts.check_out_date, setup.term, first_period)
      break
    }
    case 'move-in':
      setup.move_in_fees = leaseInput(fees, body, 'Enter a description and amount for each fee.').move_in_fees
      break
    default: throw new HTTPError({ statusCode: 422, message: 'Choose a lease setup step.' })
  }
  const saved = await updateStay(db, env, access, bookingId, patch, locale, undefined, { setup, schedule })
  return { booking_id: saved.id, version: saved.version }
}
