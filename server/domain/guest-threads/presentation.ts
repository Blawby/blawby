import { HTTPError } from 'nitro'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { agreementLabel } from '~/shared/agreements'
import type { ProductKind } from '~/shared/product-details'
import { resolveBookingPresentation } from '~/utils/booking-presentation'
import { isRecord } from '~/server/utils/type-guards'
import { messageRole, parseMessagePayload, REVIEW_REQUESTED_EVENT, type MessageRow } from '~/server/domain/conversations'
import { platformText } from '~/shared/platform-locales'
import { guestGroup } from '~/shared/dashboard-today'
import type { TaskStatus } from '~/server/domain/tasks'
/*
  How the inbox says a time, a date range and a person, formatted once here on
  the server for every surface: the web list and conversation, the iOS tab and
  the message emails read these strings and format nothing of their own.

  Airbnb's forms, read from its hosting inbox: a list time is "2:33 PM" today,
  "Yesterday", "Mon" within six days, "Nov 2" this year and "Nov 2, 2025"
  before it; a thread's day headers say Today, Yesterday, the weekday, then the
  date; a stay's dates are "Oct 16 – 23", naming the month once when it does not
  change. A stay's dates are the home's own; when a message was sent is said in
  the reader's timezone, in the list and in the conversation alike.
*/

import { dateTimeFormat, formatCalendarDate, formatCalendarRange, formatTimestamp } from '~/utils/timezone'

// Numeric date keys remain Gregorian ASCII independently of presentation language.
const DATE_KEY_LOCALE = 'en-US'

function dateParts(timeZone: string) {
  const formatter = dateTimeFormat(DATE_KEY_LOCALE, { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return (instant: Date) => {
    const values = Object.fromEntries(formatter.formatToParts(instant).map(part => [part.type, part.value]))
    return { year: Number(values.year), key: `${values.year}-${values.month}-${values.day}` }
  }
}

/** Whole calendar days from `instant`'s date to `now`'s date, both in `timeZone`. */
function daysBefore(instantDay: string, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${instantDay}T00:00:00Z`)) / 86_400_000)
}

/** The local calendar date an instant falls on, as YYYY-MM-DD; what a run of messages is grouped under. */
export function localDateKey(instant: string, timeZone: string): string {
  return dateParts(timeZone)(new Date(instant)).key
}

/** "2:33 PM". */
export function clockTime(instant: string, timeZone: string, locale: string = 'en'): string {
  return dateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(instant))
}

function monthDay(instant: Date, timeZone: string, withYear: boolean, locale: string): string {
  return dateTimeFormat(locale, { timeZone, month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) }).format(instant)
}

/** The list row's time: "2:33 PM", "Yesterday", "Mon", "Nov 2", "Nov 2, 2025". */
export function listTime(instant: string, timeZone: string, now: Date, locale: string = 'en'): string {
  const at = new Date(instant)
  const parts = dateParts(timeZone)
  const date = parts(at)
  const today = parts(now)
  const days = daysBefore(date.key, today.key)
  if (days <= 0) return clockTime(instant, timeZone, locale)
  if (days === 1) return platformText(locale, 'cms_metadata.messages.yesterday')
  if (days < 7) return dateTimeFormat(locale, { timeZone, weekday: 'short' }).format(at)
  return monthDay(at, timeZone, date.year !== today.year, locale)
}

/** A transcript uses the same timezone and current day for every message. */
export function transcriptDays(timeZone: string, now: Date, locale: string = 'en') {
  const parts = dateParts(timeZone)
  const today = parts(now)
  const clock = dateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' })
  const weekday = dateTimeFormat(locale, { timeZone, weekday: 'long' })
  return {
    date: parts,
    time: (at: Date) => clock.format(at),
    label(at: Date, date: ReturnType<typeof parts>) {
      const days = daysBefore(date.key, today.key)
      if (days <= 0) return platformText(locale, 'cms.today')
      if (days === 1) return platformText(locale, 'cms_metadata.messages.yesterday')
      if (days < 7) return weekday.format(at)
      return monthDay(at, timeZone, date.year !== today.year, locale)
    },
  }
}

/** One calendar date: "Jul 20". */
export function calendarDate(date: string, locale: string = 'en'): string {
  return formatCalendarDate(date, locale, { month: 'short', day: 'numeric' })
}

/**
 * A job as its conversation was told of it, stored with each post of it and each notice that it left (messages.payload_json $.job): what
 * someone who no longer has the job still reads about it.
 */
export interface JobFacts {
  task_id: string; kind: 'turnover' | 'maintenance'; status: TaskStatus; product_id: string | null; home: string
  /** A repair's own title; a clean is named by the guests who check out before it. */
  title: string | null
  /** Their first name, all a title says of them. */
  guest: string | null
  party: number | null
  /** The day of the checkout, or the day a repair is due. */
  date: string | null
}

/** A job named as Today's card names it: "Clean up after Nadia's group of 2", or a repair's title. */
export function jobTitle(job: Pick<JobFacts, 'kind' | 'title' | 'guest' | 'party'>, locale: string): string {
  if (job.kind === 'maintenance') {
    if (job.title === null) throw new Error('A repair has no title')
    return job.title
  }
  if (job.party === null) throw new Error('The stay of a clean could not be read')
  const title = platformText(locale, 'cms_metadata.today.clean_up_after_group', { group: guestGroup(job.guest, job.party, locale) })
  return title.charAt(0).toUpperCase() + title.slice(1)
}

/** The notice that a job left its conversation; under the job's own title and home it does not say them again. */
export function jobNotice(job: JobFacts, titled: boolean, locale: string): string {
  return [platformText(locale, `cms.${job.status === 'open' ? 'no_longer_yours' : job.status}`), ...titled ? [] : [jobTitle(job, locale), job.home],
    job.date && formatCalendarDate(job.date, locale, { weekday: 'short', month: 'short', day: 'numeric' })].filter(Boolean).join(' · ')
}

/**
 * What a stay's row and header say about when: its dates, or, where Airbnb's
 * row would, "In 3 days" before an arrival this week and "Check out tomorrow"
 * on the last night.
 */
export function stayWhen(checkIn: string, checkOut: string, now: Date, timeZone: string, locale: string = 'en'): string {
  const today = dateParts(timeZone)(now).key
  const until = (date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  const arrival = until(checkIn)
  if (arrival >= 2 && arrival <= 6) return platformText(locale, 'cms_metadata.messages.in_count_days', { count: arrival })
  if (arrival <= 0 && until(checkOut) === 1) return platformText(locale, 'cms_metadata.messages.check_out_tomorrow')
  return formatCalendarRange(checkIn, checkOut, locale)
}

/** The first word of a name, which is what Airbnb and the inbox call a person. */
export function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0]
  if (!first) throw new Error('A person in a conversation has no name')
  return first
}

/** The letter in a person's circle. */
export function initial(name: string): string {
  const letter = [...name.trim()][0]
  if (!letter) throw new Error('A person in a conversation has no name')
  return letter.toUpperCase()
}

/**
 * Channex's message time. Channex sends a time with no zone; its messages land
 * here seconds after that time read as UTC (Derek's first message: provider
 * 01:13:26, mirrored 01:13:37Z), so a zone-free provider time is UTC. A time
 * with an offset is taken as given.
 */
export function providerInstant(value: string): string {
  const instant = /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? new Date(value) : new Date(`${value.slice(0, 23)}Z`)
  if (!Number.isFinite(instant.getTime())) throw new Error(`The provider time ${value} is not a time`)
  return instant.toISOString()
}

export function entryText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** The person named by a recorded activity, as the transcript and inbox both show it. */
export function conversationEventActor(message: Pick<MessageRow, 'event_name' | 'author_kind' | 'author_user_id'>, context: { userId: string; primaryGuestId: string | null; buyer: boolean; name: string | null; guestName: string; organizationName: string; locale: string }): string {
  const mine = message.author_user_id === context.userId
  const role = messageRole(message, context.primaryGuestId)
  const you = platformText(context.locale, 'cms.you_08b041')
  if (message.event_name?.startsWith('agreement.')) return mine ? you : context.name ? firstName(context.name) : role === 'guest' ? context.guestName : context.organizationName
  return role === 'guest' ? context.buyer ? you : context.guestName : mine ? you : !context.buyer && context.name ? firstName(context.name) : context.organizationName
}

/** The amount a payment or refund event moved, as the guest paid it: Airbnb's payment lines carry theirs. */
function paymentEventAmount(message: Pick<MessageRow, 'id' | 'payload_json'>, locale: string) {
  const payload = parseMessagePayload(message)
  if (typeof payload.amount !== 'number' || !isCurrencyCode(payload.currency)) throw new HTTPError({ statusCode: 500, message: 'A payment event has no amount', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
  return formatMinorAmount(payload.amount, payload.currency, locale)
}

export function conversationEventText(message: Pick<MessageRow, 'event_name' | 'body' | 'id' | 'payload_json'>, actor: string, guestName: string, buyer: boolean, airbnb: boolean, locale: string, productKind: ProductKind | null, vertical: string | null, orderNumber: number | null, reader?: { userId: string; booker: boolean }): string {
  const name = message.event_name ?? ''
  const action = name.split('.').at(-1)
  const reservation = name.startsWith('stay.') || airbnb
  if (name.startsWith('booking_change.') && (action === 'accepted' || action === 'declined' || action === 'withdrawn')) {
    if (action === 'accepted') return buyer
      ? airbnb ? platformText(locale, 'cms_metadata.messages.your_change_was_accepted_on_airbnb') : platformText(locale, 'cms_metadata.messages.your_change_was_accepted')
      : airbnb ? platformText(locale, 'cms_metadata.messages.guest_s_change_was_accepted_on_airbnb', { guest: guestName }) : platformText(locale, 'cms_metadata.messages.guest_s_change_was_accepted', { guest: guestName })
    if (action === 'declined') return buyer
      ? airbnb ? platformText(locale, 'cms_metadata.messages.your_change_was_declined_on_airbnb') : platformText(locale, 'cms_metadata.messages.your_change_was_declined')
      : airbnb ? platformText(locale, 'cms_metadata.messages.guest_s_change_was_declined_on_airbnb', { guest: guestName }) : platformText(locale, 'cms_metadata.messages.guest_s_change_was_declined', { guest: guestName })
    if (action === 'withdrawn') return buyer
      ? airbnb ? platformText(locale, 'cms_metadata.messages.your_change_was_withdrawn_on_airbnb') : platformText(locale, 'cms_metadata.messages.your_change_was_withdrawn')
      : airbnb ? platformText(locale, 'cms_metadata.messages.guest_s_change_was_withdrawn_on_airbnb', { guest: guestName }) : platformText(locale, 'cms_metadata.messages.guest_s_change_was_withdrawn', { guest: guestName })
  }
  const money = name.startsWith('payment.payment_') || name.startsWith('payment.refund_') ? paymentEventAmount(message, locale) : null
  if (name === 'payment.payment_captured') return `${buyer ? platformText(locale, 'cms_metadata.messages.payment_received') : platformText(locale, 'cms_metadata.messages.congratulations_business', { business: actor })} · ${money}`
  if (name === 'payment.payment_failed') return `${platformText(locale, 'cms_metadata.registry.payment_failed_17aadc')} · ${money}`
  if (name === 'payment.refund_pending') return `${platformText(locale, 'cms_metadata.messages.refund_pending')} · ${money}`
  if (name === 'payment.refund_succeeded') return `${platformText(locale, 'cms_metadata.messages.refund_processed')} · ${money}`
  if (name === 'payment.refund_failed') return `${platformText(locale, 'cms_metadata.messages.refund_failed')} · ${money}`
  if (name === 'payment.refund_canceled') return `${platformText(locale, 'cms_metadata.messages.refund_canceled')} · ${money}`
  if (name === 'payment.dispute_needs_response') return platformText(locale, 'cms_metadata.messages.a_dispute_needs_your_response')
  if (name === 'payment.dispute_won') return platformText(locale, 'cms_metadata.messages.dispute_won')
  if (name === 'payment.dispute_lost') return platformText(locale, 'cms_metadata.messages.dispute_lost')
  if (name === 'payment.dispute_closed') return platformText(locale, 'cms_metadata.messages.dispute_closed')
  if (name === 'booking_change.requested' || name === 'booking_change.moved') {
    const payload = parseMessagePayload(message)
    const after = isRecord(payload.after) ? payload.after : null
    if (!after) throw new HTTPError({ statusCode: 500, message: 'A booking change has no destination', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
    if (payload.source === 'airbnb') {
      if (typeof after.check_in_date !== 'string' || typeof after.check_out_date !== 'string' || typeof after.adults !== 'number' || typeof after.children !== 'number' || typeof after.total_minor !== 'number' || !isCurrencyCode(after.currency)) throw new HTTPError({ statusCode: 500, message: 'An Airbnb change has invalid stay terms', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
      const dates = formatCalendarRange(after.check_in_date, after.check_out_date, locale)
      const party = platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count: after.adults + after.children, value: after.adults + after.children })
      const amount = formatMinorAmount(after.total_minor, after.currency, locale)
      return platformText(locale, 'cms_metadata.messages.actor_requested_on_airbnb_to_change_the_stay_to_dates_for_party_amount', { actor, dates, party, amount })
    }
    if (typeof payload.afterStartsAt !== 'string' || typeof payload.afterTimezone !== 'string' || typeof after.party_size !== 'number' || !productKind) throw new HTTPError({ statusCode: 500, message: 'A booking change has invalid destination details', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
    const when = formatTimestamp(payload.afterStartsAt, locale, payload.afterTimezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    const party = resolveBookingPresentation(productKind, vertical, locale).formatCount(after.party_size)
    const place = typeof payload.locationTitle === 'string' ? payload.locationTitle : ''
    return name === 'booking_change.moved'
      ? place ? platformText(locale, 'cms_metadata.messages.actor_moved_the_booking_to_when_for_party_at_place', { actor, when, party, place }) : platformText(locale, 'cms_metadata.messages.actor_moved_the_booking_to_when_for_party', { actor, when, party })
      : place ? platformText(locale, 'cms_metadata.messages.actor_requested_when_for_party_at_place', { actor, when, party, place }) : platformText(locale, 'cms_metadata.messages.actor_requested_when_for_party', { actor, when, party })
  }
  if (name.startsWith('agreement.')) {
    if (!productKind) throw new HTTPError({ statusCode: 500, message: 'An agreement activity has no booked product', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
    const agreement = agreementLabel(productKind, false, locale)
    if (name === 'agreement.stored') return platformText(locale, 'cms_metadata.messages.actor_added_the_signed_agreement', { actor, agreement })
    if (name === 'agreement.signed') return platformText(locale, 'cms_metadata.messages.actor_signed_the_agreement', { actor, agreement })
    if (name === 'agreement.cancelled') return platformText(locale, 'cms_metadata.messages.actor_withdrew_the_agreement', { actor, agreement })
    if (name === 'agreement.sent') {
      const payload = parseMessagePayload(message)
      const signers = Array.isArray(payload.signers) ? payload.signers.filter((signer): signer is { key: string; name: string } => typeof signer === 'object' && signer !== null && 'role' in signer && signer.role === 'guest' && 'key' in signer && typeof signer.key === 'string' && 'name' in signer && typeof signer.name === 'string') : []
      if (!signers.length) throw new HTTPError({ statusCode: 500, message: 'An agreement request has no guest signers', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
      const asked = reader && (signers.some(signer => signer.key === `user:${reader.userId}`) || reader.booker && signers.length === 1)
      return asked ? platformText(locale, 'cms_metadata.messages.actor_asked_you_to_sign_the_agreement', { actor, agreement }) : platformText(locale, 'cms_metadata.messages.actor_asked_signers_to_sign_the_agreement', { actor, agreement, signers: new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(signers.map(signer => signer.name)) })
    }
  }
  if (name === 'order.cancelled') {
    if (orderNumber === null) throw new HTTPError({ statusCode: 500, message: 'An order activity has no order number', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
    return platformText(locale, 'cms_metadata.messages.order_cancelled', { number: orderNumber })
  }
  if (action === 'guest_cancelled') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_canceled_the_consultation', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_canceled_the_reservation', { actor: buyer ? platformText(locale, 'cms.you_08b041') : guestName }) : platformText(locale, 'cms_metadata.messages.actor_canceled_the_booking', { actor: buyer ? platformText(locale, 'cms.you_08b041') : guestName })
  if (action === 'cancel' || action === 'cancelled' || action === 'host_cancelled') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_canceled_the_consultation', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_canceled_the_reservation', { actor: actor }) : platformText(locale, 'cms_metadata.messages.actor_canceled_the_booking', { actor: actor })
  if (action === 'confirm' || action === 'confirmed') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_confirmed_the_consultation', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_confirmed_the_reservation', { actor: actor }) : platformText(locale, 'cms_metadata.messages.actor_confirmed_the_booking', { actor: actor })
  if (action === 'reject') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_declined_the_consultation', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_declined_the_reservation', { actor: actor }) : platformText(locale, 'cms_metadata.messages.actor_declined_the_booking', { actor: actor })
  if (action === 'no_show') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_marked_the_consultation_as_a_no_show', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_marked_the_reservation_as_a_no_show', { actor }) : platformText(locale, 'cms_metadata.messages.actor_marked_the_booking_as_a_no_show', { actor })
  if (name === 'stay.moved') {
    const home = parseMessagePayload(message).home_name
    if (typeof home !== 'string' || !home) throw new HTTPError({ statusCode: 500, message: 'A stay move names no home', data: { code: 'INVALID_CONVERSATION_EVENT', entry_id: message.id } })
    return platformText(locale, 'cms_metadata.messages.moved_to_home', { home })
  }
  if (name === REVIEW_REQUESTED_EVENT) return platformText(locale, 'cms_metadata.messages.review_invitation_sent')
  const firstLine = entryText(message.body)?.split('\n')[0]?.trim()
  if (firstLine) return firstLine
  throw new HTTPError({ statusCode: 500, message: `The conversation activity ${name} has nothing to say`, data: { code: 'INVALID_CONVERSATION_EVENT', field: 'event_name', entry_id: message.id } })
}
