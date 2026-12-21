import { HTTPError } from 'nitro'
import { execute, executeBatch, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { rentState, rentBooking, rentSettings, writeRentSetting } from '~/server/domain/rent-settings'
import { scheduleBusinessWake } from '~/server/cloudflare/guest-inbox-events'
import { hmacHex, timingSafeEqual } from '~/server/utils/reply-address'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { guestEmailRefusal } from '~/server/utils/email-delivery'
import { addLocalDays, formatCalendarDate, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { formatMinorAmount } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'

export const RENT_REMINDER_TITLE = 'Rent reminder'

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
  const email = state?.booking.guest_email?.toLowerCase()
  const enabledAt = state?.settings.reminders_enabled_at
  const periods = state && enabledAt && email && email !== state.settings.reminder_opt_out_email
    ? state.periods.filter(period => period.period_start >= localDateAt(new Date(enabledAt), state.stay.timezone) && period.amount_minor > period.paid_minor)
    : []
  const reminders = periods.flatMap(period => [-3, 3].map(offset => {
    const dueAt = localDateTimeToInstant(addLocalDays(period.period_start, offset), '10:00', state!.stay.timezone, 'compatible').toISOString()
    return { id: `rent-reminder:${bookingId}:${period.period_start}:${offset}`, due_at: dueAt }
  })).filter(reminder => reminder.due_at >= enabledAt!)
  // The outbox owns scheduling and delivery history. Keep sent rows and allow a
  // still-future reminder that was disabled to be restored on explicit re-enable.
  await executeBatch(db, [
    { query: `UPDATE scheduled_guest_messages SET status='cancelled', reason='Rent reminder is no longer needed', updated_at=?
      WHERE organization_id=? AND booking_id=? AND template_title=? AND status='pending'
      AND id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?))`,
    params: [now, organizationId, bookingId, RENT_REMINDER_TITLE, JSON.stringify(reminders)] },
    ...(state && reminders.length ? [{
      query: `INSERT INTO scheduled_guest_messages (id,organization_id,product_id,booking_id,template_title,template_version,body,due_at,timezone,status,created_at,updated_at)
        SELECT json_extract(value,'$.id'),?,?,?,?,1,?,json_extract(value,'$.due_at'),?,'pending',?,? FROM json_each(?)
        WHERE json_extract(value,'$.due_at') > ?
        ON CONFLICT(id) DO UPDATE SET status='pending', reason=NULL, updated_at=excluded.updated_at
        WHERE scheduled_guest_messages.status='cancelled'`,
      params: [organizationId, state.stay.product_id, bookingId, RENT_REMINDER_TITLE, RENT_REMINDER_TITLE, state.stay.timezone, now, now, JSON.stringify(reminders), now],
    }] : []),
  ], { operation: 'Plan rent reminders' })
}

export async function rentReminderMessage(db: DbClient, env: CloudflareEnv, organizationId: string, bookingId: string, id: string, now: string): Promise<string | null> {
  const state = await rentState(db, organizationId, bookingId, new Date(now))
  const email = state?.booking.guest_email?.toLowerCase()
  if (!state?.settings.reminders_enabled_at || !email || state.settings.reminder_opt_out_email === email) return null
  const [, , periodStart, offset] = id.split(':')
  const period = state.periods.find(entry => entry.period_start === periodStart)
  if (!period || period.amount_minor <= period.paid_minor) return null
  const due = formatCalendarDate(period.period_start, 'en', { month: 'long', day: 'numeric', year: 'numeric' })
  if (!isCurrencyCode(state.stay.currency)) throw new Error(`Reservation ${bookingId} has an invalid rent currency`)
  const amount = formatMinorAmount(period.amount_minor - period.paid_minor, state.stay.currency, 'en')
  const url = new URL('/unsubscribe', platformOrigin(env))
  url.search = new URLSearchParams({ rentBooking: bookingId, organization: organizationId, rentToken: await tokenFor(env, organizationId, bookingId, email) }).toString()
  const payment = state.settings.autopay?.activated_at && period.period_start >= state.settings.autopay.period_start
    ? 'If you have a scheduled payment, check its status before paying again.'
    : 'Please use the payment method agreed with your host. If you’ve already paid, reply so your host can review it.'
  return `Rent for ${state.booking.home_name}\n\n${amount} ${offset === '-3' ? 'is due on' : 'was due on'} ${due}. ${payment}\n\nTurn off rent reminders:\n${url.href}`
}
