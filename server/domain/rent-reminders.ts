import { bookingDay, hasLeaseLength } from '~/server/domain/requests'
import { bookingEditorPath } from '~/shared/messages-contract'
import type { MessageLink } from '~/shared/messages-contract'
import { HTTPError } from 'nitro'
import { executeBatch, queryAll, type BatchQuery, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { rentSettingQuery, rentSettingRefused, rentState, rentBooking, rentSettings, writeRentSetting, type RentSettings } from '~/server/domain/rent-settings'
import { scheduleBusinessWake } from '~/server/cloudflare/guest-inbox-events'
import { hmacHex, timingSafeEqual } from '~/server/utils/reply-address'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { guestEmailRefusal } from '~/server/utils/email-delivery'
import { addLocalDays, formatCalendarDate, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { formatMinorAmount } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { refreshRentAutopay, rentReminderPayment, stopRentAutopay, voidStayRentInvoices } from '~/server/domain/payments/installments'

import { contractualRentPeriods, nextRentMonth, rentProjectionEnd } from '~/shared/stay-installments'
import { receiptsAre, receiptsChanged, stayMoneyTaskQueries } from '~/server/domain/unpaid'
import { assertBookingBatchWrite, bookingBatchWriteRefused } from '~/server/utils/availability'

const TITLE = 'Rent reminder'
export const rentReminderPrefix = (bookingId: string) => `rent-reminder:${bookingId}:`

export async function configureRentReminders(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, enabled: boolean) {
  const state = await rentState(db, organizationId, bookingId)
  if (!state) throw new HTTPError({ statusCode: 404, message: 'This reservation has no monthly rent to remind the tenant about.' })
  if (enabled && (!state.booking.guest_email || guestEmailRefusal(env, state.booking.guest_email))) {
    throw new HTTPError({ statusCode: 422, message: 'Add the tenant’s email address before enabling rent reminders.' })
  }
  const now = new Date().toISOString()
  await writeRentSetting(db, { organizationId, bookingId, version: state.booking.version,
    key: 'reminders_enabled_at', value: enabled ? state.settings.reminders_enabled_at ?? now : null })
  await planRentReminders(db, organizationId, bookingId, now)
  await scheduleBusinessWake(env, organizationId, 'outbox', Date.parse(now))
  return { reminders_enabled: enabled }
}

async function tokenFor(env: CloudflareEnv, organizationId: string, bookingId: string, email: string) {
  if (!env.EMAIL_REPLY_SECRET) throw new Error('EMAIL_REPLY_SECRET is required for rent reminder preferences')
  return hmacHex(env.EMAIL_REPLY_SECRET, JSON.stringify(['rent-reminders', organizationId, bookingId, email.toLowerCase()]), 16)
}

export async function unsubscribeRentReminders(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, token: string) {
  const booking = await rentBooking(db, organizationId, bookingId)
  const email = booking?.guest_email?.toLowerCase()
  if (!booking || !email || !timingSafeEqual(await tokenFor(env, organizationId, bookingId, email), token)) {
    throw new HTTPError({ statusCode: 404, message: 'This rent reminder link is no longer valid.' })
  }
  if (booking.status === 'confirmed' && rentSettings(booking.rent_settings_json).reminder_opt_out_email !== email) {
    await writeRentSetting(db, { organizationId, bookingId, version: booking.version, key: 'reminder_opt_out_email', value: email })
    await planRentReminders(db, organizationId, bookingId)
  }
  return { opted_out: true }
}

export async function planRentReminders(db: DbClient, organizationId: string, bookingId: string, now = new Date().toISOString()) {
  const state = await rentState(db, organizationId, bookingId, new Date(now))
  await executeBatch(db, rentReminderQueries(organizationId, bookingId, state && { ...state, guest_email: state.booking.guest_email }, now), { operation: 'Plan rent reminders' })
}

/** A booking's reminders as statements, for the batch of the operation that creates its rent. */
export function rentReminderQueries(organizationId: string, bookingId: string, state: {
  stay: { product_id: string; timezone: string }; guest_email: string | null; settings: RentSettings
  periods: readonly { period_start: string; due_on: string; amount_minor: number; paid_minor: number }[]
} | null, now: string): BatchQuery[] {
  const email = state?.guest_email?.toLowerCase()
  const enabledAt = state?.settings.reminders_enabled_at
  const periods = state && enabledAt && email && email !== state.settings.reminder_opt_out_email
    ? state.periods.filter(period => period.due_on >= localDateAt(new Date(enabledAt), state.stay.timezone) && period.amount_minor > period.paid_minor)
    : []
  const reminders = periods.flatMap(period => [-3, 3].map(offset => {
    const dueAt = localDateTimeToInstant(addLocalDays(period.due_on, offset), '10:00', state!.stay.timezone, 'compatible').toISOString()
    return { id: `${rentReminderPrefix(bookingId)}${period.period_start}:${offset}`, due_at: dueAt }
  })).filter(reminder => reminder.due_at >= enabledAt!)
  // The outbox owns scheduling and delivery history. Keep sent rows and allow a
  // still-future reminder that was disabled to be restored on explicit re-enable.
  return [
    { query: `UPDATE scheduled_guest_messages SET status='cancelled', error_code='rent_reminder_not_needed', reason=NULL, updated_at=?
      WHERE organization_id=? AND booking_id=? AND substr(id,1,length(?))=? AND status='pending'
      AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE json_extract(value,'$.id')=scheduled_guest_messages.id
        AND (json_extract(value,'$.due_at')=scheduled_guest_messages.due_at OR json_extract(value,'$.due_at')>?))`,
    params: [now, organizationId, bookingId, rentReminderPrefix(bookingId), rentReminderPrefix(bookingId), JSON.stringify(reminders), now] },
    ...(state && reminders.length ? [{
      query: `INSERT INTO scheduled_guest_messages (id,organization_id,product_id,booking_id,template_title,template_version,body,due_at,timezone,status,created_at,updated_at)
        SELECT json_extract(value,'$.id'),?,?,?,?,1,?,json_extract(value,'$.due_at'),?,'pending',?,? FROM json_each(?)
        WHERE json_extract(value,'$.due_at') > ?
        ON CONFLICT(id) DO UPDATE SET status='pending', error_code=NULL, reason=NULL, updated_at=excluded.updated_at, due_at=excluded.due_at, timezone=excluded.timezone
        WHERE scheduled_guest_messages.status IN ('cancelled','pending')`,
      params: [organizationId, state.stay.product_id, bookingId, TITLE, TITLE, state.stay.timezone, now, now, JSON.stringify(reminders), now],
    }] : []),
  ]
}

export async function rentReminderMessage(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, id: string, now: string): Promise<{ body: string; links: MessageLink[] } | null> {
  const state = await rentState(db, organizationId, bookingId, new Date(now))
  const email = state?.booking.guest_email?.toLowerCase()
  if (!state?.settings.reminders_enabled_at || !email || state.settings.reminder_opt_out_email === email) return null
  const [periodStart] = id.slice(rentReminderPrefix(bookingId).length).split(':')
  const period = state.periods.find(entry => entry.period_start === periodStart)
  if (!period || period.amount_minor <= period.paid_minor) return null
  const due = formatCalendarDate(period.due_on, 'en', { month: 'long', day: 'numeric', year: 'numeric' })
  if (!isCurrencyCode(state.stay.currency)) throw new Error(`Reservation ${bookingId} has an invalid rent currency`)
  const stripePeriod = (state.settings.collection_start && period.period_start >= state.settings.collection_start)
    || (state.settings.autopay?.activated_at && period.period_start >= state.settings.autopay.period_start)
  // Money requested for this month is the way to pay it, whether or not Stripe collects the month itself.
  const stripe = await rentReminderPayment(db, env, { organizationId, bookingId, periodStart: period.period_start, expectedMinor: period.amount_minor - period.paid_minor, currency: state.stay.currency, collected: Boolean(stripePeriod) })
  if (!stripe) return null
  const amount = formatMinorAmount(stripe.amount_minor, state.stay.currency, 'en')
  const url = new URL('/unsubscribe', platformOrigin(env))
  url.search = new URLSearchParams({ rentBooking: bookingId, organization: organizationId, rentToken: await tokenFor(env, organizationId, bookingId, email) }).toString()
  const optOut = { label: 'Turn off rent reminders', url: url.href }
  const links: MessageLink[] = [optOut]
  const tense = period.due_on < localDateAt(new Date(now), state.stay.timezone) ? 'was due on' : 'is due on'
  let payment = `${amount} ${tense} ${due}. Please use the payment method agreed with your host. If you’ve already paid, reply so your host can review it.`
  if (stripe.scheduled_at) {
    const date = localDateAt(new Date(stripe.scheduled_at * 1000), state.stay.timezone)
    payment = `Stripe has scheduled an automatic payment of ${amount} for ${formatCalendarDate(date, 'en', { month: 'long', day: 'numeric', year: 'numeric' })}. No payment is needed now.`
  } else if (stripe.pay_url) {
    // The month is part of money already requested: that request's page is the one way to pay it.
    const pay = { label: stripe.requested_minor ? `Pay the ${formatMinorAmount(stripe.requested_minor, state.stay.currency, 'en')} requested` : `Pay ${amount}`, url: stripe.pay_url }
    links.unshift(pay)
    payment = `${amount} ${tense} ${due}.\n\n${pay.label}:\n${pay.url}`
  }
  return { body: `Rent for ${state.booking.home_name}\n\n${payment}\n\n${optOut.label}:\n${optOut.url}`, links }
}


/** What a booking's online payments come to is still what was read. */
const onlinePaidIs = (organizationId: string, bookingId: string, payments: readonly { captured_minor: number; refunded_minor: number }[]) => ({
  query: `?=(SELECT COALESCE(SUM(captured_amount-refunded_amount),0) FROM payments WHERE organization_id=? AND subject_type='booking' AND subject_id=?)`,
  params: [payments.reduce((sum, payment) => sum + payment.captured_minor - payment.refunded_minor, 0), organizationId, bookingId],
})

/**
 * Prepare the new rent month even when the host collects rent outside Blawby. Each lease is its own work: one that
 * fails is returned with its reason, and the others are still planned.
 */
export async function maintainOngoingRent(db: DbClient, env: CloudflareEnv, organizationId: string, now: string): Promise<{ next: string | null; failures: Error[] }> {
  const bookings = await queryAll<{ id: string; timezone: string }>(db, `SELECT id,timezone FROM bookings
    WHERE organization_id=? AND status='confirmed' AND owner='app' AND channel='direct' AND product_session_id IS NULL
      AND json_type(rent_settings_json,'$.rent_schedule.last_due_on')='null'
      AND json_extract(rent_settings_json,'$.rent_schedule.stopped_on') IS NULL`, [organizationId])
  const { next: reminder, failures } = await maintainLeaseEndReminders(db, env, organizationId, now)
  let next = reminder
  for (const { id, timezone } of bookings) {
    const wake = localDateTimeToInstant(nextRentMonth(localDateAt(new Date(now), timezone)), '00:00', timezone, 'compatible').toISOString()
    if (next === null || wake < next) next = wake
    try {
      await maintainRent(id)
    } catch (cause) {
      failures.push(new Error(`Rent of ${id} could not be planned`, { cause }))
    }
  }
  return { next, failures }

  async function maintainRent(id: string) {
    const state = await rentState(db, organizationId, id, new Date(now))
    if (!state || state.settings.rent_schedule?.last_due_on !== null || state.settings.rent_schedule.stopped_on) return
    const online = onlinePaidIs(organizationId, id, state.money.online_payments)
    await executeBatch(db, [
      receiptsAre(organizationId, id, state.money.payments),
      ...stayMoneyTaskQueries(organizationId, state.stay, now, {
        query: `EXISTS (SELECT 1 FROM bookings WHERE organization_id=? AND id=? AND status='confirmed' AND version=? AND rent_settings_json IS ?)
          AND ${online.query}`,
        params: [organizationId, id, state.booking.version, state.booking.rent_settings_json, ...online.params],
      }),
    ], { operation: 'Plan month-to-month rent tasks' })
    if (state.settings.autopay?.activated_at) await refreshRentAutopay(db, env, organizationId, id, null)
    if (state.settings.reminders_enabled_at) await planRentReminders(db, organizationId, id, now)
  }
}

export async function endOngoingRent(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string) {
  const state = await rentState(db, organizationId, bookingId)
  const schedule = state?.settings.rent_schedule
  if (!state || schedule?.last_due_on !== null) throw new HTTPError({ statusCode: 404, message: 'This reservation has no month-to-month rent schedule.' })
  const now = new Date().toISOString()
  const stoppedOn = schedule.stopped_on ?? localDateAt(new Date(now), state.stay.timezone)
  if (state.settings.autopay) await stopRentAutopay(db, env, organizationId, bookingId)
  const { rent_due_day: dueDay } = state.settings
  const { monthly_rate_minor: rate } = state.stay
  if (!dueDay || !rate) throw new Error('The month-to-month schedule is missing its due day or monthly rent')
  const periods = contractualRentPeriods({ ...state.stay, monthly_rate_minor: rate }, dueDay, { ...schedule, stopped_on: undefined },
    rentProjectionEnd(stoppedOn < schedule.first_due_on ? schedule.first_due_on : stoppedOn))
  if (!periods) throw new Error('The month-to-month schedule does not match its reservation')
  for (const period of periods) {
    if (period.due_on > stoppedOn) await voidStayRentInvoices(db, env, organizationId, bookingId, period.period_start)
  }
  // Read once the invoices are void: the schedule stops and the months it no longer has close in one batch.
  const current = await rentState(db, organizationId, bookingId, new Date(now))
  if (!current) throw rentSettingRefused()
  const ended = { ...schedule, stopped_on: stoppedOn }
  const online = onlinePaidIs(organizationId, bookingId, current.money.online_payments)
  try {
    await executeBatch(db, [
      receiptsAre(organizationId, bookingId, current.money.payments),
      rentSettingQuery({ organizationId, bookingId, version: state.booking.version, key: 'rent_schedule', value: ended, expectedSession: null }),
      assertBookingBatchWrite({ query: `changes() = 1 AND ${online.query}`, params: online.params }),
      ...stayMoneyTaskQueries(organizationId, { ...current.stay, rent_schedule_json: JSON.stringify(ended) }, now),
    ], { operation: 'End month-to-month rent' })
  } catch (error) {
    if (bookingBatchWriteRefused(error) || receiptsChanged(error)) throw rentSettingRefused()
    throw error
  }
  await planRentReminders(db, organizationId, bookingId, now)
  return { stopped_on: stoppedOn }
}

interface LeaseReminder {
  id: string; location_id: string | null; starts_at: string; ends_at: string; monthly_rate_minor: number | null; timezone: string; name: string; slug: string; home: string
}

/** A finalized fixed lease that still needs a decision from its host. */
const leaseReminderSelect = `SELECT b.id,b.location_id,b.starts_at,b.ends_at,b.monthly_rate_minor,b.timezone,o.name,o.slug,p.name AS home
  FROM bookings b JOIN products p ON p.id=b.product_id AND p.organization_id=b.organization_id
  JOIN organization o ON o.id=b.organization_id
  JOIN conversations c ON c.organization_id=b.organization_id AND c.booking_id=b.id AND c.kind='booking'
  JOIN messages m ON m.id=(SELECT request.id FROM messages request WHERE request.conversation_id=c.id
    AND (request.event_name IN ('agreement.sent','agreement.stored') OR request.event_name='agreement.signed' AND json_extract(request.payload_json,'$.request_id') IS NULL) ORDER BY request.sequence DESC LIMIT 1)
  WHERE b.organization_id=? AND b.product_session_id IS NULL AND b.status='confirmed' AND b.owner='app' AND b.channel='direct'
    AND b.lease_end_confirmed_at IS NULL AND COALESCE(json_type(b.rent_settings_json,'$.rent_schedule.last_due_on'),'missing') <> 'null'
    AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.conversation_id=c.id AND x.event_name='agreement.cancelled' AND json_extract(x.payload_json,'$.request_id')=m.id)
    AND (m.event_name='agreement.stored' OR EXISTS (SELECT 1 FROM messages x JOIN media_placements a ON a.organization_id=b.organization_id
      AND a.owner_type='message' AND a.owner_id=x.id AND a.slot='agreement' AND a.status='active' WHERE x.conversation_id=c.id
      AND x.event_name='agreement.signed' AND (x.id=m.id OR json_extract(x.payload_json,'$.request_id')=m.id)))
    AND NOT EXISTS (SELECT 1 FROM activity_entries a WHERE a.organization_id=b.organization_id AND a.dedupe_key='alert:lease-end:' || b.id || ':' || b.ends_at)`

function leaseReminderDue(lease: LeaseReminder) {
  const end = bookingDay(lease.ends_at, lease.timezone)
  return localDateTimeToInstant(addLocalDays(end, -14), '10:00', lease.timezone, 'compatible').toISOString()
}

export async function planLeaseEndReminder(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string) {
  const [lease] = await queryAll<LeaseReminder>(db, `${leaseReminderSelect} AND b.id=?`, [organizationId, bookingId])
  if (lease && hasLeaseLength(lease) && bookingDay(lease.ends_at, lease.timezone) >= localDateAt(new Date(), lease.timezone)) {
    await scheduleBusinessWake(env, organizationId, 'rent', Math.max(Date.now(), Date.parse(leaseReminderDue(lease))))
  }
}

async function maintainLeaseEndReminders(db: DbClient, env: CloudflareEnv, organizationId: string, now: string) {
  const leases = await queryAll<LeaseReminder>(db, `${leaseReminderSelect} AND substr(b.ends_at,1,10)>=date(?, '-2 days')`, [organizationId, now])
  let next: string | null = null
  const failures: Error[] = []
  for (const lease of leases) {
    if (!hasLeaseLength(lease)) continue
    const end = bookingDay(lease.ends_at, lease.timezone)
    if (end < localDateAt(new Date(now), lease.timezone)) continue
    const due = leaseReminderDue(lease)
    if (due > now) {
      if (next === null || due < next) next = due
      continue
    }
    try {
      await notifyLeaseEnd(lease, end)
    } catch (cause) {
      failures.push(new Error(`The lease-end reminder of ${lease.id} could not be sent`, { cause }))
    }
  }
  return { next, failures }

  async function notifyLeaseEnd(lease: LeaseReminder, end: string) {
    const { notifyOwner } = await import('~/server/utils/notifications')
    const path = `${bookingEditorPath(lease.slug, lease.id)}/lease-end`
    const heading = `Your lease ends ${formatCalendarDate(end, 'en', { dateStyle: 'long' })}`
    await notifyOwner(env, db, { organizationId, organizationName: lease.name, locationId: lease.location_id,
      template: 'lease_end', title: heading, payload: { booking_id: lease.id, end_date: end, home: lease.home },
      idempotencyKey: `lease-end:${lease.id}:${lease.ends_at}`, entity: { type: 'stay', id: lease.id }, surfaceDeliveryFailures: true,
      message: { title: heading, subject: `${heading} · ${lease.home}`, preheader: lease.home, hero: null, facts: [],
        category: 'reservations_bookings', emailPurpose: 'transactional', emailReason: `You receive booking notifications for ${lease.name}.`,
        primaryAction: { label: 'Renew lease', url: new URL(`${path}/renew`, platformOrigin(env)).href },
        secondaryAction: { label: 'End lease', url: new URL(`${path}/end`, platformOrigin(env)).href } },
    })
  }
}
