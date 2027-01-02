import { PUBLISHED_PROFILE_SQL } from '~/shared/member-scheduling'
import { PERSONAL_BOOKING_KINDS } from '~/shared/product-kinds'

export const BOOKED_PERSON_KINDS_SQL = PERSONAL_BOOKING_KINDS.map(kind => `'${kind}'`).join(', ')

export function keepsBookedMember(kind: string): boolean {
  return PERSONAL_BOOKING_KINDS.some(bookable => kind === bookable)
}

/** Consultations and experiences keep their booked person; tables and homes use the offering's operational responsibility. */
export function bookingAssignedMemberSql(booking: string, offeringMember?: string, kind?: string) {
  const productKind = kind ?? `(SELECT p.kind FROM products p WHERE p.organization_id = ${booking}.organization_id AND p.id = ${booking}.product_id)`
  const responsibleMember = offeringMember ?? `(SELECT c.assigned_member_id FROM product_booking_configs c WHERE c.organization_id = ${booking}.organization_id AND c.product_id = ${booking}.product_id)`
  return `(CASE WHEN ${productKind} IN (${BOOKED_PERSON_KINDS_SQL}) THEN ${booking}.assigned_member_id ELSE ${responsibleMember} END)`
}

/** A task may point to the booking itself or to a scheduled message for that booking. */
export const taskBookingIdSql = (alias: string) => `CASE ${alias}.subject_type
  WHEN 'booking' THEN ${alias}.subject_id
  WHEN 'scheduled_guest_message' THEN (SELECT message.booking_id FROM scheduled_guest_messages message
    WHERE message.organization_id = ${alias}.organization_id AND message.id = ${alias}.subject_id)
END`

/** The member whose working hours a provider-mode offering's session is; NULL when the business schedules it. */
export function providerMemberSql(s: string, moving?: string): string {
  const member = moving ? bookingAssignedMemberSql(moving, 'c.assigned_member_id') : 'c.assigned_member_id'
  return `(SELECT ${member} FROM product_booking_configs c WHERE c.organization_id=${s}.organization_id AND c.product_id=${s}.product_id AND c.scheduling_mode='provider')`
}

/**
 * Each use of `providerUnavailableSql` binds one parameter: the JSON
 * `memberAvailabilityJson` returned for the span the sessions lie in. Bind it
 * with `providerAvailabilityParams` where the predicate falls in the statement.
 */
export const PROVIDER_AVAILABILITY_PARAMS_PER_USE = 1
export function providerAvailabilityParams(availabilityJson: string, uses = 1): string[] {
  return Array.from({ length: uses * PROVIDER_AVAILABILITY_PARAMS_PER_USE }, () => availabilityJson)
}

/**
 * One occupancy per distinct Session. Group attendees share capacity.
 * A provider is available for a session when their hours cover it, no time off
 * overlaps it, and, when they check a Google calendar, nothing there is busy
 * across it. Hours come from the bound availability JSON, where a provider
 * absent from it has no windows and is unavailable; busy times are the stored
 * rows Google pushed, read in the same statement.
 */
export function providerUnavailableSql(s: string, replacingBooking = 'NULL', member = providerMemberSql(s)): string {
  return `((EXISTS (SELECT 1 FROM products consultation WHERE consultation.id=${s}.product_id AND consultation.organization_id=${s}.organization_id AND consultation.kind='service') AND (
    NOT EXISTS (SELECT 1 FROM product_booking_configs legal WHERE legal.product_id=${s}.product_id AND legal.organization_id=${s}.organization_id AND legal.scheduling_mode='provider')
    OR ${member} IS NULL
    OR NOT EXISTS (SELECT 1 FROM member_scheduling ms WHERE ms.member_id=${member} AND ms.organization_id=${s}.organization_id AND ${PUBLISHED_PROFILE_SQL})
  )) OR (EXISTS(SELECT 1 FROM product_booking_configs c WHERE c.organization_id=${s}.organization_id AND c.product_id=${s}.product_id AND c.scheduling_mode='provider') AND ${member} IS NULL) OR ${providerConflictSql(s, replacingBooking, member)})`
}

function providerConflictSql(s: string, replacingBooking: string, member: string, availability = '?'): string {
  return `(${member} IS NOT NULL AND (NOT ${memberHoursCoverSql(s, member, availability)} OR ${memberAwaySql(s, member, replacingBooking)}))`
}

/** The member's working hours, from the bound `memberAvailabilityJson`, cover the session. */
function memberHoursCoverSql(s: string, member: string, availability: string): string {
  const entry = "'$.\"' || ms.member_id || '\"'"
  return `EXISTS (SELECT 1 FROM member_scheduling ms, json_each(${availability}, ${entry} || '.windows') w
    WHERE ms.member_id=${member} AND ms.organization_id=${s}.organization_id AND ms.timezone IS NOT NULL
      AND json_extract(w.value,'$.start')<=${s}.starts_at AND json_extract(w.value,'$.end')>=${s}.ends_at)`
}

/** The member is away across the session: their time off, a busy time from their Google calendar, or another session they hold. */
function memberAwaySql(s: string, member: string, replacingBooking = 'NULL'): string {
  return `(EXISTS (SELECT 1 FROM member_scheduling ms, json_each(ms.time_off_json) t WHERE ms.member_id=${member} AND ms.organization_id=${s}.organization_id
      AND json_extract(t.value,'$.start')<${s}.ends_at AND json_extract(t.value,'$.end')>${s}.starts_at)
    OR EXISTS (SELECT 1 FROM member_busy_times busy WHERE busy.member_id=${member} AND busy.starts_at<${s}.ends_at AND busy.ends_at>${s}.starts_at)
    OR EXISTS (SELECT 1 FROM bookings occupied
      LEFT JOIN product_booking_configs busy_config ON busy_config.product_id=occupied.product_id AND busy_config.organization_id=occupied.organization_id AND busy_config.scheduling_mode='provider'
      WHERE occupied.organization_id=${s}.organization_id AND ${bookingAssignedMemberSql('occupied', 'busy_config.assigned_member_id')}=${member} AND occupied.status IN ('pending','confirmed')
      AND occupied.id IS NOT ${replacingBooking} AND occupied.product_session_id<>${s}.id AND occupied.starts_at<${s}.ends_at AND occupied.ends_at>${s}.starts_at))`
}

/**
 * Whether `member` cannot take the existing booking `booking`, by the check a new booking for them goes through: a provider-scheduled
 * offering's session needs their working hours (from `availability`, as `memberAvailabilityJson` builds it); every session needs them free
 * of time off, Google busy times and their other sessions. `handovers` (columns of `bookingHandoversSql`) are the bookings moving with this
 * one, which must not overlap each other for the same person.
 */
export const bookingTakerConflictSql = (booking: string, member: string, availability: string, handovers?: string) => `EXISTS (
  SELECT 1 FROM product_sessions taken
  LEFT JOIN product_booking_configs provider ON provider.organization_id = taken.organization_id AND provider.product_id = taken.product_id AND provider.scheduling_mode = 'provider'
  WHERE taken.organization_id = ${booking}.organization_id AND taken.id = ${booking}.product_session_id
    AND ((provider.product_id IS NOT NULL AND NOT ${memberHoursCoverSql('taken', member, availability)}) OR ${memberAwaySql('taken', member, `${booking}.id`)}
      ${handovers ? `OR EXISTS (SELECT 1 FROM ${handovers} peer
        WHERE peer.organization_id = ${booking}.organization_id AND peer.assigned_member_id = ${booking}.assigned_member_id
          AND peer.recipient = ${member} AND peer.product_session_id <> taken.id
          AND peer.starts_at < taken.ends_at AND peer.ends_at > taken.starts_at)` : ''}))`
