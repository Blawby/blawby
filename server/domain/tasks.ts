import { CHECK_IN_MESSAGE_TITLE } from '~/server/domain/guest-message-schedule'
import { platformText } from '~/shared/platform-locales'
import { PLATFORM_MESSAGE_AUTHOR_KIND, PLATFORM_MESSAGE_AUTHOR_KINDS_SQL } from '~/shared/messages-contract'
import { listingGrantSql, staffAccessWritesEnabled } from '~/server/domain/listing-access'
import { bookingAssignedMemberSql, taskBookingIdSql } from '~/server/utils/provider-allocation'
import { assignedOperationsRoles, isOrganizationRole, organizationRoleDefinitions, roleMatchesSql, rolesAllowing, rolesForVertical, workspaceManagementRoles, workspaceOperationsRoles } from '~/utils/organization-access'
import { PAYMENT_TASK_KIND } from '~/server/domain/unpaid'
import { publishChangedJobs } from '~/server/events'
import { HTTPError } from 'nitro'
import type { ProductKind } from '~/shared/product-details'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { d1JsonStringSet, d1JsonValue, execute, executeBatch, mergeStatements, tableColumnsSql, withCte, queryAll, queryAllPages, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { tasks } from '~/server/db/schema'
import { guestFirstNameSql, searchFieldsMatchSql } from '~/server/domain/search'
import { assertRoleAllows, BATCH_VIEWER, bookingListingScopeSql, conversationBookingDetailsSql, isOrganizationWideRole, locationMemberSql, membershipByIdQuery, organizationOwnerSql, roleAllows, withViewer, type MemberAccessPrincipal, type ViewerTerms } from '~/server/utils/member-access'
import { creationDedupeKey, creationRecordOf, creationRecordQuery, creationRequestHash, organizationEventQuery, readCreationRecord } from '~/server/utils/organization-events'
import { publishBusinessInvalidation, publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'
import { AIRBNB_SUPPORT_CONVERSATION_SQL, conversationMemberSql, guestConversationSql, messageQueries, participantGuard } from '~/server/domain/conversations'
import { firstName, jobTitle } from '~/server/domain/guest-threads/presentation'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import { discardMessagePhotos, groupMessagePhotos, MAX_MESSAGE_PHOTOS, messagePhotoPlacements, messagePhotoRowsSql, MessagePhotoRejection, uploadMessagePhotos, type MessagePhoto, type MessagePhotoRow } from '~/server/domain/guest-threads/attachments'
import { bookingEditorPath, guestConversationPath } from '~/server/utils/dashboard-links'
import { applicationLocale } from '~/server/utils/localization'
import { buildMediaPlacementInsertQuery, groupMediaPlacements, mediaPlacementsQuery, productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { viewerClock } from '~/server/utils/request-scope'
import { addLocalDays, endOfLocalDay, formatCalendarDate, formatCalendarRange, formatTimestamp, formatTimestampWithZone, isValidCalendarDate, isValidInstant, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import type { CloudflareEnv } from '~/server/utils/auth'
import { BOOKING_RECORDS_SQL, bookingDay, bookingReadWindow, type BookedRecord } from '~/server/domain/requests'
import { guestGroup, type TodayItem } from '~/shared/dashboard-today'
import { checkedSubmission, checklistColumnsSql, checklistOf, lapsedTurnoverSql, resolveTaskChecklist, submissionBody, WITHOUT_CHECKLIST, type ChecklistColumns } from '~/server/domain/turnover-checklists'
import type { ChecklistSubmission, HomeTurnoverChecklist, TaskChecklist } from '~/shared/turnover-checklist'

/*
  A turnover or failed scheduled message follows changes to its subject.
  People create custom tasks and maintenance jobs, a maintenance job from a
  guest's message when one reported the problem. People assign, reschedule,
  complete, skip and reopen them here, from the dashboard, MCP and the app alike.
*/

export const TASK_KINDS = ['turnover', 'message_delivery', 'booking_review', 'booking_change', 'custom', 'maintenance', 'order_fulfillment'] as const
export const SUPPORTED_TASK_KINDS = d1JsonStringSet(TASK_KINDS)
export type TaskKind = typeof TASK_KINDS[number]
export type TaskStatus = 'open' | 'done' | 'skipped' | 'cancelled'

export interface TaskRow {
  id: string; organization_id: string; kind: TaskKind
  subject_type: 'scheduled_guest_message' | 'booking' | 'message' | 'order' | null; subject_id: string | null
  product_id: string | null; location_id: string | null
  title: string | null; notes: string | null
  assigned_member_id: string | null
  claim_role?: string | null
  /** Who accepted the job: confirmed while it is the assignee (#2091). */
  accepted_member_id?: string | null
  accepted_at?: string | null
  starts_at: string | null; due_at: string | null; timezone: string
  status: TaskStatus; closed_at: string | null; closed_by_user_id: string | null
  dedupe_key: string; version: number; created_by_user_id: string | null; created_at: string; updated_at: string
}

function fail(statusCode: number, code: string, message: string, field?: string): never {
  throw new HTTPError({ statusCode, message, data: { code, ...(field ? { field } : {}) } })
}

// ---------------------------------------------------------------------------
// Cleaning jobs: a turnover, or the job to get a home ready for a guest who
// was moved there. A job given to a member is talked about in the
// stay's team conversation (server/domain/cleaner-jobs.ts): the job, its
// reminders and its changes are automatic messages there, and the person
// closes it with their own message. A job an owner or admin gives themselves
// keeps the task alert instead.
// ---------------------------------------------------------------------------

export function isJobTask(row: Pick<TaskRow, 'kind'>): boolean {
  return row.kind === 'turnover' || row.kind === 'maintenance'
}

export const jobBookingIdSql = (alias: string) => `CASE WHEN ${alias}.subject_type = 'booking' THEN ${alias}.subject_id END`

/** What a team conversation is tied to: a booking's nights or slot, or, for maintenance, the place being repaired. */
export type JobSubject = { id: string; unit: 'slot' | 'nights' | 'location' }

/** The booking or place a job is about, which its conversation is tied to. */
export function jobSubject(row: Pick<TaskRow, 'dedupe_key' | 'kind' | 'subject_type' | 'subject_id' | 'location_id'>): JobSubject {
  if (row.kind === 'maintenance') {
    if (!row.location_id) throw new Error(`Maintenance job ${row.dedupe_key} names no location`)
    return { id: row.location_id, unit: 'location' }
  }
  if (!row.subject_id || row.subject_type !== 'booking') throw new Error(`Job task ${row.dedupe_key} names no booking`)
  return { id: row.subject_id, unit: 'nights' }
}

/** The key of a job's post in its team conversation (messages.payload_json $.key): the one place it is built. */
const JOB_POST_PREFIX = 'job:'
const JOB_END_STATES = ['released', 'cancelled', 'closed'] as const
export const jobKey = (task: Pick<TaskRow, 'id' | 'product_id'>, after?: string) => `${JOB_POST_PREFIX}${task.id}:${task.product_id}${after ? `:after:${after}` : ''}`
/** A reminder posted under its job's card: the card names the job, so it says only when the job is. `at` is null for a job with no clock time. */
export interface JobReminder { day: 'today' | 'tomorrow'; at: string | null; timezone: string }
export const jobReminderText = (reminder: JobReminder, locale: string) => platformText(locale, 'cms.reminder_value_1', {
  value_1: [platformText(locale, `cms_metadata.today.${reminder.day}`), reminder.at && formatTimestamp(reminder.at, locale, reminder.timezone, { hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(', ') })
/** An assignment post still carries the job only while no later release ended it. */
export function jobPostMatchSql(task: string, message: string): string {
  const key = `json_extract(${message}.payload_json, '$.key')`
  const base = `('${JOB_POST_PREFIX}' || ${task}.id || ':' || COALESCE(${task}.product_id, 'null'))`
  const ended = `json_extract(job_end.payload_json, '$.key')`
  return `(${key} = ${base} OR instr(${key}, ${base} || ':after:') = 1)
    AND NOT EXISTS (SELECT 1 FROM messages job_end WHERE job_end.conversation_id = ${message}.conversation_id
      AND job_end.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND job_end.sequence > ${message}.sequence
      AND (${JOB_END_STATES.map(state => `(${ended} = ('${state}:' || ${task}.id) OR instr(${ended}, '${state}:' || ${task}.id || ':') = 1)`).join(' OR ')}))`
}
export const jobEndKeys = (taskId: string) => JOB_END_STATES.map(state => `${state}:${taskId}`)

export const jobAssigneeSeatedSql = (task: string, conversation: string) => `EXISTS (
  SELECT 1 FROM conversation_participants seat
  JOIN member assigned ON assigned.organizationId = seat.organization_id AND assigned.userId = seat.user_id
  WHERE seat.conversation_id = ${conversation}.id AND seat.role = 'member' AND assigned.id = ${task}.assigned_member_id)`

/** An older post belongs to its seated cleaner, even when a host also sits in that conversation. */
export const jobPostAssigneeSql = (task: string, message: string) => `(json_extract(${message}.payload_json, '$.member_id') = ${task}.assigned_member_id
  OR (json_extract(${message}.payload_json, '$.member_id') IS NULL AND NOT EXISTS (
    SELECT 1 FROM conversation_participants seat
    JOIN member cleaner ON cleaner.organizationId = seat.organization_id AND cleaner.userId = seat.user_id
    WHERE seat.conversation_id = ${message}.conversation_id AND seat.organization_id = ${task}.organization_id
      AND seat.role = 'member' AND cleaner.id <> ${task}.assigned_member_id AND NOT ${roleMatchesSql('cleaner.role', workspaceManagementRoles)})))`

export const turnoverGuestSql = (conversation: string) => `(SELECT json_extract(stay.payload_json, '$.guest.name') FROM conversations stay
  WHERE stay.organization_id = ${conversation}.organization_id AND stay.booking_id = ${conversation}.booking_id AND stay.kind = 'booking')`

export const TURNOVER_TITLE_MARKERS = ['\uE000', '\uE001'] as const

/** Localized title templates, indexed by whether the guest is named and whether they are a group. */
export function turnoverTitleForms(locale: string) {
  const [name, count] = TURNOVER_TITLE_MARKERS
  return [
    { named: 0, many: 0, group: platformText(locale, 'cms_metadata.today.a_guest') },
    { named: 0, many: 1, group: platformText(locale, 'cms_metadata.today.a_group_of_count', { count }) },
    { named: 1, many: 0, group: name },
    { named: 1, many: 1, group: platformText(locale, 'cms_metadata.today.name_s_group_of_count', { name, count }) },
  ].map(form => ({ ...form, title: platformText(locale, 'cms_metadata.today.clean_up_after_group', { group: form.group }) }))
}

export const turnoverTitleFormSql = (name: string, party: string) => `(2 * (NULLIF(${name}, '') IS NOT NULL) + (${party} > 1))`

/** The active team conversation. A reader must sit in it with the current assignee. */
export function jobConversationSql(task: string, reader: { booking: string; user: string; requireCurrentPost?: boolean; existsOnly?: boolean }): string {
  return `SELECT ${reader.existsOnly ? '1' : 'c.id'} FROM conversations c
    JOIN messages m ON m.conversation_id = c.id AND m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
    WHERE c.organization_id = ${task}.organization_id AND c.kind = 'team'
      AND c.booking_id IS ${reader.booking}
      AND (${task}.kind = 'maintenance' OR (c.booking_id IS NOT NULL AND ${task}.kind = 'turnover'))
      AND ${conversationMemberSql('c', reader.user, 'team')}
      AND ${jobAssigneeSeatedSql(task, 'c')}
      ${reader.requireCurrentPost ? `AND ${jobPostAssigneeSql(task, 'm')}` : ''}
      AND ${jobPostMatchSql(task, 'm')}
    ${reader.existsOnly ? '' : 'ORDER BY m.created_at DESC, m.id DESC LIMIT 1'}`
}

/**
 * Who a job is given when it is written: the offering's or home's member, else
 * the organization's owner (the first, by when they joined). A job is never
 * stored with nobody; the one place the fallback is written.
 */
export const jobAssigneeSql = (organizationSql: string, memberSql: string) => `COALESCE(${memberSql}, ${organizationOwnerSql(organizationSql)})`
/** A clean its home's own host holds, not one on offer to the cleaners: theirs to do, with nothing to accept or hand back. */
export const hostHoldsCleanSql = (task: string) => `(${task}.kind = 'turnover' AND ${task}.claim_role IS NULL AND ${task}.assigned_member_id = (
  SELECT ${jobAssigneeSql('host_home.organization_id', 'host_home.assigned_member_id')} FROM product_booking_configs host_home
  WHERE host_home.organization_id = ${task}.organization_id AND host_home.product_id = ${task}.product_id))`

function confirmedTurnover(task: TaskRow): boolean {
  return task.kind === 'turnover' && Boolean(task.accepted_member_id) && task.accepted_member_id === task.assigned_member_id
}

/** A cleaner's outcome belongs after the post assigning the turnover to them. */
function closeRequiresAssignmentPost(task: TaskRow, viewer: TaskViewer, hostHeld: boolean): boolean {
  return task.kind === 'turnover' && task.assigned_member_id === viewer.memberId
    && (confirmedTurnover(task) || (!viewer.manage && task.claim_role === null && !hostHeld))
}

// ---------------------------------------------------------------------------
// Subject writes. Each returns statements for the batch that changes the
// subject, so the task and its subject commit together.
// ---------------------------------------------------------------------------

/** A stay as one write leaves it: the turnover window is computed for this state. */
export interface StayWindow { id: string; product_id: string; status: 'pending' | 'confirmed' | 'cancelled'; check_in_date: string; check_out_date: string }

export interface TurnoverHome {
  product_id: string
  location_id: string
  timezone: string
  check_in_time: string | null
  check_out_time: string | null
  assigned_member_id: string | null
  /** 'cleaner' when the home offers its cleans to all its cleaners. */
  claim_role: string | null
}

type StoredStay = { id: string; product_id: string; status: StayWindow['status']; starts_at: string; ends_at: string; actual_check_out_date: string | null; timezone: string }
const stayWindowOf = (row: StoredStay): StayWindow => ({ id: row.id, product_id: row.product_id, status: row.status,
  check_in_date: bookingDay(row.starts_at, row.timezone), check_out_date: row.actual_check_out_date ?? bookingDay(row.ends_at, row.timezone) })

/** A stored end on this local day: the day alone, or an instant within it. */
function storedOn(column: string, date: string, timezone: string): BatchQuery {
  return { query: `(${column} = ? OR (length(${column}) > 10 AND ${column} >= ? AND ${column} < ?))`,
    params: [date, localDateTimeToInstant(date, '00:00', timezone, 'earlier').toISOString(), localDateTimeToInstant(addLocalDays(date, 1), '00:00', timezone, 'earlier').toISOString()] }
}

/** The batch guard: the turnover statements apply only if the booking is what they were computed for, its ends on these days in its home's clock. */
function stayIs(organizationId: string, stay: StayWindow, timezone: string): BatchQuery {
  const starts = storedOn('starts_at', stay.check_in_date, timezone), ends = storedOn('COALESCE(actual_check_out_date, ends_at)', stay.check_out_date, timezone)
  return { query: `EXISTS (SELECT 1 FROM bookings WHERE organization_id = ? AND id = ? AND product_id = ? AND status = ? AND product_session_id IS NULL AND ${starts.query} AND ${ends.query})`,
    params: [organizationId, stay.id, stay.product_id, stay.status, ...starts.params!, ...ends.params!] }
}

/**
 * A home's cleaners, first first (#2091): its team members with the cleaner role and task access,
 * in the order the host set, then in the order they joined the home. `home` names a product_stay_configs row.
 */
/** A home's cleaners as rows of `listing_message_members g`, first first; `homes` is a condition on g.listing_id. */
export const homeCleanerRowsSql = (organization: string, homes: string, columns = 'g.member_id') => `SELECT ${columns} FROM listing_message_members g
  JOIN member cm ON cm.id = g.member_id AND cm.organizationId = g.organization_id
  WHERE g.organization_id = ${organization} AND g.listing_id ${homes} AND g.access IN ('tasks', 'operations')
    AND ${roleMatchesSql('cm.role', ['cleaner'])}
  ORDER BY g.listing_id, g.cleaning_order IS NULL, g.cleaning_order, g.created_at, g.member_id`
export const homeCleanersSql = (organization: string, product: string) => homeCleanerRowsSql(organization, `= ${product}`)

/**
 * Who a home's new clean goes to: its first cleaner, or, when the home offers cleans to all its
 * cleaners or has none, its host (who holds it until a cleaner accepts). `home` and `booking` name
 * its product_stay_configs and product_booking_configs rows.
 */
export const turnoverAssigneeSql = (home: string, booking: string) => `CASE WHEN ${home}.offer_cleans_to_all = 1 THEN ${booking}.assigned_member_id
  ELSE COALESCE((${homeCleanersSql(`${home}.organization_id`, `${home}.product_id`)} LIMIT 1), ${booking}.assigned_member_id) END`
/** 'cleaner' while a clean is offered to all the home's cleaners, first to accept takes it. */
export const turnoverOfferSql = (home: string) => `CASE WHEN ${home}.offer_cleans_to_all = 1 AND EXISTS (${homeCleanersSql(`${home}.organization_id`, `${home}.product_id`)}) THEN 'cleaner' END`

const declineMessagesSql = (task: string, message: string) => `${message}.organization_id = ${task}.organization_id
  AND ${message}.dedupe_key >= 'task-response:' || ${task}.id || ':' AND ${message}.dedupe_key < 'task-response:' || ${task}.id || ';'
  AND json_extract(${message}.payload_json, '$.task_response') = 'declined'`

const turnoverDeclinedSql = (task: string, member?: string) => `EXISTS (SELECT 1 FROM messages declined
  WHERE ${declineMessagesSql(task, 'declined')}${member ? ` AND json_extract(declined.payload_json, '$.member_id') = ${member}` : ''})`

/**
 * The home's open cleans that have not started, moved to whoever its cleaning now goes to, after
 * its team, its cleaners' order or its offer setting changed. A clean the assignee accepted stays
 * with them while they are still one of the home's cleaners.
 */
export function rehomeTurnoversQuery(organizationId: string, productId: string, now: string): BatchQuery {
  const home = `(SELECT %s FROM product_stay_configs c JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
    WHERE c.organization_id = tasks.organization_id AND c.product_id = tasks.product_id)`
  const declined = `(c.offer_cleans_on_decline = 1 OR c.offer_cleans_to_all = 1) AND ${turnoverDeclinedSql('tasks')}`
  const eligible = `EXISTS (SELECT 1 FROM (${homeCleanersSql('c.organization_id', 'c.product_id')}) cleaner
    WHERE NOT ${turnoverDeclinedSql('tasks', 'cleaner.member_id')})`
  const assignee = home.replace('%s', jobAssigneeSql('c.organization_id', `CASE WHEN ${declined} THEN b.assigned_member_id ELSE ${turnoverAssigneeSql('c', 'b')} END`))
  const offer = home.replace('%s', `CASE WHEN ${declined} THEN CASE WHEN ${eligible} THEN 'cleaner' END ELSE ${turnoverOfferSql('c')} END`)
  return {
    query: `UPDATE tasks SET assigned_member_id = ${assignee}, claim_role = ${offer}, accepted_member_id = NULL, accepted_at = NULL, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND product_id = ? AND kind = 'turnover' AND status = 'open' AND (starts_at IS NULL OR starts_at > ?)
        AND (assigned_member_id IS NOT ${assignee} OR claim_role IS NOT ${offer})
        AND NOT (accepted_member_id IS NOT NULL AND accepted_member_id = assigned_member_id AND assigned_member_id IN (${homeCleanersSql('tasks.organization_id', 'tasks.product_id')}))
      RETURNING id AS changed_task_id`,
    params: [now, organizationId, productId, now],
  }
}

export const TURNOVER_HOME_FROM = `product_stay_configs c
  JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id
  JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id`

const TURNOVER_HOME_CLOCK_COLUMNS = 'c.product_id, c.location_id, l.timezone, b.check_in_time, b.check_out_time'

type TurnoverChange = {
  organizationId: string
  before: Pick<StayWindow, 'product_id' | 'check_out_date'> & { actual_check_out_date?: string | null } | null
  after: StayWindow
  now: string
  move_date?: string
}

export type TurnoverHomeClock = TurnoverHome & { arrival_days: string; previous_arrivals: string }

const previousNightSql = `LEFT JOIN stay_nights prior ON prior.booking_id = n.booking_id AND prior.date = date(n.date, '-1 day')`
const firstNightAtHomeSql = `prior.product_id IS NOT n.product_id`

const confirmedBookingNightSql = `CROSS JOIN bookings b ON b.id = n.booking_id AND b.organization_id = n.organization_id AND b.status = 'confirmed'`

export function turnoverHomeClockProjection(now: string, checkout?: string, previous = { query: 'NULL', params: [] as unknown[] }): BatchQuery {
  // A new move-out can start today in any home timezone.
  const earliestMove = addLocalDays(now.slice(0, 10), -1)
  const earliestNewClean = checkout !== undefined && checkout < earliestMove ? checkout : earliestMove
  return { query: `${TURNOVER_HOME_CLOCK_COLUMNS},
    ${turnoverAssigneeSql('c', 'b')} AS assigned_member_id, ${turnoverOfferSql('c')} AS claim_role,
    (SELECT json_group_array(DISTINCT n.date)
      FROM stay_nights n INDEXED BY stay_nights_home_date_idx ${previousNightSql}
      WHERE n.organization_id = c.organization_id AND n.product_id = c.product_id AND ${firstNightAtHomeSql}
        AND n.date >= min(?, COALESCE((SELECT MIN(${turnoverDepartureSql('t')}) FROM tasks t
          WHERE t.organization_id = c.organization_id AND t.product_id = c.product_id AND t.kind = 'turnover' AND t.status = 'open'), ?))) AS arrival_days,
    (SELECT json_group_array(n.date) FROM stay_nights n INDEXED BY sqlite_autoindex_stay_nights_1
      ${confirmedBookingNightSql} ${previousNightSql}
      WHERE n.organization_id = c.organization_id AND n.product_id = c.product_id AND n.booking_id = ${previous.query}
        AND ${firstNightAtHomeSql}) AS previous_arrivals`,
    params: [earliestNewClean, earliestNewClean, ...previous.params] }
}

function readTurnoverHomes(db: DbClient, { before, after, now, organizationId }: TurnoverChange): Promise<TurnoverHomeClock[]> {
  const clock = turnoverHomeClockProjection(now, after.check_out_date, { query: '?', params: [before ? after.id : null] })
  return queryAll<TurnoverHomeClock>(db, `SELECT ${clock.query} FROM ${TURNOVER_HOME_FROM}
    WHERE c.organization_id = ? AND c.product_id IN (
      SELECT ? UNION SELECT ? UNION SELECT product_id FROM stay_nights WHERE booking_id = ? AND organization_id = ?
    )`, [...clock.params!, organizationId, after.product_id, before?.product_id ?? null, after.id, organizationId])
}

type TurnoverBatchQuery = BatchQuery & { refreshTurnoverDeadline?: () => Promise<BatchQuery> }

/** A concurrent booking can add an arrival day after the clock read. D1 rolls back that batch. */
export async function executeTurnoverBatch(db: DbClient, queries: TurnoverBatchQuery[], options: { operation: string }) {
  try {
    return await executeBatch(db, queries, options)
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('TURNOVER_ARRIVAL_CHANGED')) throw turnoverClockWriteError(error)
    const refreshed = await Promise.all(queries.map(query => query.refreshTurnoverDeadline?.() ?? query))
    return executeBatch(db, refreshed, options).catch(cause => { throw turnoverClockWriteError(cause) })
  }
}

function turnoverTimes(home: Pick<TurnoverHome, 'check_in_time' | 'check_out_time' | 'timezone'>, day: string, boundary: 'check_in_time' | 'check_out_time') {
  const clock = home[boundary]
  return clock === null ? null : localDateTimeToInstant(day, clock, home.timezone, 'compatible').toISOString()
}

export type TurnoverTiming = Pick<TaskRow, 'starts_at' | 'due_at' | 'timezone'>

/** The checkout day comes from the stay only when the clean has no start time. */
export function turnoverStartDay({ starts_at, timezone }: Pick<TurnoverTiming, 'starts_at' | 'timezone'>, checkoutDay: string | null): string {
  if (starts_at !== null) return bookingDay(starts_at, timezone)
  if (checkoutDay === null) throw new Error('Untimed turnover has no checkout day')
  return checkoutDay
}

/** Format each boundary from its own instant, in the task's timezone. */
export function turnoverWindow(task: TurnoverTiming, checkoutDay: string | null, locale: string) {
  const { starts_at, due_at, timezone } = task
  const startDay = turnoverStartDay(task, checkoutDay)
  const deadlineDay = due_at === null ? null : bookingDay(due_at, timezone)
  const spansDays = deadlineDay !== null && deadlineDay !== startDay
  const date = (day: string) => formatCalendarDate(day, locale, { weekday: 'short', month: 'short', day: 'numeric' })
  const clock = (instant: string) => (spansDays ? formatTimestampWithZone : formatTimestamp)(instant, locale, timezone, { hour: 'numeric', minute: '2-digit' })
  const start = starts_at === null ? null : clock(starts_at)
  const end = due_at === null ? null : clock(due_at)
  const endLabel = end !== null && deadlineDay !== null && spansDays ? `${date(deadlineDay)}, ${end}` : end
  const deadline = endLabel !== null && spansDays ? platformText(locale, 'cms.due_value_1', { value_1: endLabel }) : null
  const when = deadline ? [start, deadline].filter(Boolean).join(' · ')
    : start && end ? `${start} – ${end}` : start
  return { startDay, date: date(startDay), start, endLabel, deadline, when }
}

export function turnoverDetail(window: ReturnType<typeof turnoverWindow>, home: string, guest: string, locale: string): string {
  const detail = platformText(locale, 'cms.task_clean_home_after_guest_checks_out', { home, guest, when: [window.date, window.start].filter(Boolean).join(', ') })
  return window.deadline ? `${detail} ${window.deadline}.` : detail
}

/** A clean can wait after checkout while its next arrival is still ahead. */
export function turnoverCarryover(dueAt: string | null, now: Date, date: string, locale: string) {
  const late = dueAt === null || dueAt <= now.toISOString()
  const key = late ? 'overdue_since_date' : 'cleaning_pending_since_date'
  return { late, label: platformText(locale, `cms_metadata.today.${key}`, { date }) }
}

const ordinaryTurnoverSql = (task: string) => `${task}.dedupe_key = 'turnover:' || ${task}.subject_id`

/** The night after the ordinary stay ends, or the day a guest left this home mid-stay. */
const turnoverDepartureSql = (task: string) => `CASE WHEN ${ordinaryTurnoverSql(task)}
  THEN (SELECT date(last.date, '+1 day') FROM stay_nights last WHERE last.booking_id = ${task}.subject_id ORDER BY last.date DESC LIMIT 1)
  ELSE substr(${task}.dedupe_key, -10) END`

const arrivalNightsSql = `stay_nights n INDEXED BY stay_nights_home_date_idx
  ${confirmedBookingNightSql}
  ${previousNightSql}`

/** A home needs one reverse seek, even when several cleans have no next arrival. */
function latestHomeArrivalSql(organization: string, product: string) {
  return `(SELECT n.date FROM ${arrivalNightsSql}
    WHERE n.organization_id = ${organization} AND n.product_id = ${product} AND ${firstNightAtHomeSql}
    ORDER BY n.date DESC, n.booking_id DESC LIMIT 1)`
}

const turnoverCanFollowSql = (task: string, booking: string) => `(NOT (${ordinaryTurnoverSql(task)}) OR ${booking} <> ${task}.subject_id)`

function turnoverArrivalSql(task: string, projection: string, latest: string, departure = turnoverDepartureSql(task)) {
  return `(SELECT ${projection} FROM ${arrivalNightsSql}
    WHERE n.organization_id = ${task}.organization_id AND n.product_id = ${task}.product_id AND ${turnoverCanFollowSql(task, 'n.booking_id')}
      AND n.date BETWEEN ${departure} AND ${latest} AND ${firstNightAtHomeSql}
    ORDER BY n.date, n.booking_id LIMIT 1)`
}

// Task edits record the before and after values in the same batch as the task.
const manualTurnoverClockSql = (task: string, field: 'due_at' | 'starts_at' = 'due_at') => `EXISTS (
  SELECT 1 FROM activity_entries a WHERE a.organization_id = ${task}.organization_id AND a.created_at >= ${task}.created_at
    AND a.event_name IN ('task.updated', 'task.assigned') AND json_extract(a.payload_json, '$.entityType') = 'task'
    AND json_extract(a.payload_json, '$.entityId') = ${task}.id
    AND json_extract(a.payload_json, '$.beforeState.${field}') IS NOT json_extract(a.payload_json, '$.afterState.${field}')
)`

export interface TurnoverProductClock { productId: string; checkIn?: string | null; checkOut?: string | null; homeName?: string }
type TurnoverClockChange = TurnoverProductClock | { locationId: string; timezone: string; productClock?: TurnoverProductClock }

type TurnoverClockRow = Pick<TaskRow, 'id' | 'organization_id' | 'kind' | 'subject_type' | 'subject_id' | 'dedupe_key' | 'location_id' | 'starts_at' | 'due_at' | 'timezone' | 'version'> & {
  product_id: string; home_timezone: string; check_in_time: string | null; check_out_time: string | null
  departure_day: string; arrival_day: string | null; home_name: string; conversation_id: string | null; ordinary: number; manual_start: number
}

/** Read the same reservation-night arrival as booking writes, then guard the schedule against edits before this batch. */
export async function planTurnoverClockChange(db: DbClient, organizationId: string, change: TurnoverClockChange, now: string) {
  const departure = turnoverDepartureSql('t')
  const clocks = `WITH homes AS MATERIALIZED (
    SELECT ${TURNOVER_HOME_CLOCK_COLUMNS}, COALESCE(c.internal_name, p.name) AS home_name,
      ${latestHomeArrivalSql('c.organization_id', 'c.product_id')} AS latest_arrival
    FROM ${TURNOVER_HOME_FROM} JOIN products p ON p.id = c.product_id AND p.organization_id = c.organization_id
    WHERE c.organization_id = ? AND ${'productId' in change ? 'c.product_id' : 'c.location_id'} = ?
  ) SELECT t.id, t.organization_id, t.kind, t.subject_type, t.subject_id, t.dedupe_key, t.product_id, t.location_id,
      t.starts_at, t.due_at, t.timezone, t.version, home.timezone AS home_timezone, home.check_in_time, home.check_out_time,
      home.home_name, ${departure} AS departure_day, ${ordinaryTurnoverSql('t')} AS ordinary,
      ${manualTurnoverClockSql('t', 'starts_at')} AS manual_start,
      ${turnoverArrivalSql('t', 'n.date', 'home.latest_arrival', departure)} AS arrival_day,
      (${jobConversationSql('t', { booking: 't.subject_id',
        user: '(SELECT userId FROM member WHERE id = t.assigned_member_id AND organizationId = t.organization_id)', requireCurrentPost: true })}) AS conversation_id
    FROM homes home JOIN tasks t ON t.organization_id = ? AND t.product_id = home.product_id
    WHERE t.kind = 'turnover' AND t.status = 'open' AND NOT ${manualTurnoverClockSql('t')}`
  const params = [organizationId, 'productId' in change ? change.productId : change.locationId, organizationId]
  const rows = await queryAll<TurnoverClockRow>(db, clocks, params)
  const productClock = 'productId' in change ? change : change.productClock
  const projected = rows.map(row => {
    const product = productClock?.productId === row.product_id ? productClock : undefined
    return {
      ...row,
      home_timezone: 'timezone' in change ? change.timezone : row.home_timezone,
      home_name: product?.homeName ?? row.home_name,
      check_in_time: product?.checkIn !== undefined ? product.checkIn : row.check_in_time,
      check_out_time: product?.checkOut !== undefined ? product.checkOut : row.check_out_time,
    }
  })
  const tasks = projected.flatMap((row, index) => {
    const clock = { ...row, timezone: row.home_timezone }
    const previous = rows[index]!
    // A move-out starts when the guest moved. Only a changed checkout clock moves an automatic checkout start.
    const checkoutClockChanged = row.home_timezone !== previous.home_timezone || row.check_out_time !== previous.check_out_time
    const starts_at = row.ordinary && !row.manual_start && checkoutClockChanged ? turnoverTimes(clock, row.departure_day, 'check_out_time') : row.starts_at
    const arrival = row.arrival_day === null ? null : turnoverTimes(clock, row.arrival_day, 'check_in_time')
    const due_at = arrival !== null && starts_at !== null && arrival < starts_at ? starts_at : arrival
    return starts_at === row.starts_at && due_at === row.due_at && clock.timezone === row.timezone
      ? [] : [{ ...clock, starts_at, due_at }]
  })
  // The schedule inputs this plan read and the start it may replace: a start a manager moves before this batch commits refuses it.
  // A reassignment in the same operation bumps the clean's version, so its warnings are skipped here and its repost schedules them.
  const before = d1JsonValue(projected.map(row => [row.id, row.starts_at, row.arrival_day, row.departure_day, row.home_timezone, row.check_in_time, row.check_out_time, row.home_name]))
  const queries: BatchQuery[] = [{
    query: `WITH live AS MATERIALIZED (SELECT json_array(id, starts_at, arrival_day, departure_day, home_timezone, check_in_time, check_out_time, home_name) AS value
        FROM (${clocks})), prepared AS MATERIALIZED (SELECT value FROM json_each(?))
      SELECT CASE WHEN EXISTS (SELECT value FROM live EXCEPT SELECT value FROM prepared)
        OR EXISTS (SELECT value FROM prepared EXCEPT SELECT value FROM live)
      THEN json_extract('{}', 'TURNOVER_CLOCK_CONFLICT') END`,
    params: [...params, before],
  }]
  if (tasks.length) queries.push({
    query: `UPDATE tasks SET starts_at = changed.value ->> 'starts_at', due_at = changed.value ->> 'due_at',
      timezone = changed.value ->> 'timezone', version = version + 1, updated_at = ?
      FROM json_each(?) changed WHERE tasks.organization_id = ? AND tasks.id = changed.value ->> 'id'
      RETURNING id AS changed_task_id`,
    params: [now, d1JsonValue(tasks.map(({ id, starts_at, due_at, timezone }) => ({ id, starts_at, due_at, timezone }))), organizationId],
  })
  return { queries, tasks }
}

export function turnoverClockWriteError(error: unknown): unknown {
  if (!(error instanceof Error) || !error.message.includes('TURNOVER_CLOCK_CONFLICT')) return error
  return new HTTPError({ statusCode: 409, statusMessage: 'The cleaning schedule changed while you were editing. Reload the home and try again.',
    data: { code: 'TURNOVER_CLOCK_CONFLICT' }, cause: error })
}

export async function turnoverTaskQueries(db: DbClient, input: TurnoverChange, preparedHomes?: TurnoverHomeClock[]) {
  const { organizationId, before, after, now, move_date } = input
  const homes = preparedHomes ?? await readTurnoverHomes(db, input)
  const afterHome = homes.find(home => home.product_id === after.product_id)
  if (!afterHome) throw new Error(`Home ${after.product_id} has no stay settings`)
  const guard = stayIs(organizationId, after, afterHome.timezone)
  const key = `turnover:${after.id}`
  const taskId = crypto.randomUUID()
  const checkoutChanged = before !== null
    && (before.product_id !== after.product_id || (before.actual_check_out_date ?? before.check_out_date) !== after.check_out_date)
  const moveKey = move_date && before ? `${key}:${before.product_id}:${move_date}` : null
  // A settings edit may commit after this booking prepared the home's clock.
  // Refuse that stale booking batch before it can overwrite the new schedule.
  const queries: TurnoverBatchQuery[] = [{
    query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM json_each(?) prepared WHERE NOT EXISTS (
        SELECT 1 FROM ${TURNOVER_HOME_FROM}
        WHERE c.organization_id = ? AND c.product_id = prepared.value ->> 'product_id'
          AND l.timezone = prepared.value ->> 'timezone'
          AND b.check_in_time IS prepared.value ->> 'check_in_time'
          AND b.check_out_time IS prepared.value ->> 'check_out_time'
      )) THEN json_extract('{}', 'TURNOVER_CLOCK_CONFLICT') END`,
    params: [d1JsonValue(homes.map(({ product_id, timezone, check_in_time, check_out_time }) => ({ product_id, timezone, check_in_time, check_out_time }))), organizationId],
  }]
  if (after.status === 'confirmed') {
    const startsAt = turnoverTimes(afterHome, after.check_out_date, 'check_out_time')
    if (after.check_out_date >= localDateAt(new Date(now), afterHome.timezone)) {
      queries.push({
        query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, assigned_member_id, claim_role,
            starts_at, timezone, status, dedupe_key, version, created_at, updated_at)
          SELECT ?, ?, 'turnover', 'booking', ?, ?, ?, ${jobAssigneeSql('?', '?')}, ?, ?, ?, 'open', ?, 1, ?, ? WHERE (${guard.query})
          ON CONFLICT (dedupe_key) DO NOTHING RETURNING id AS changed_task_id`,
        params: [taskId, organizationId, after.id, afterHome.product_id, afterHome.location_id, afterHome.assigned_member_id, organizationId,
          afterHome.claim_role, startsAt, afterHome.timezone, key, now, now, ...guard.params!],
      })
    }
    if (checkoutChanged) queries.push({
      // Keep the manager's scheduled window if the new checkout is after its deadline.
      query: `UPDATE tasks SET product_id = ?, location_id = ?, timezone = ?,
          starts_at = CASE WHEN ? > due_at AND ${manualTurnoverClockSql('tasks')} THEN starts_at ELSE ? END,
          due_at = CASE WHEN ${manualTurnoverClockSql('tasks')} THEN due_at END,
          assigned_member_id = CASE WHEN product_id IS ? AND assigned_member_id IS NOT NULL THEN assigned_member_id ELSE ${jobAssigneeSql('organization_id', '?')} END,
          version = version + 1, updated_at = ?
        WHERE dedupe_key = ? AND status = 'open' AND (${guard.query}) RETURNING id AS changed_task_id`,
      params: [afterHome.product_id, afterHome.location_id, afterHome.timezone, startsAt, startsAt, afterHome.product_id, afterHome.assigned_member_id, now, key, ...guard.params!],
    })
  } else {
    queries.push({
      query: `UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
        WHERE dedupe_key = ? AND status = 'open' AND (${guard.query}) RETURNING id AS changed_task_id`,
      params: [now, now, key, ...guard.params!],
    })
  }
  // A move-out holds while the stay still leaves this home on that day and stays on.
  queries.push({
    query: `UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND dedupe_key >= ? AND dedupe_key < ? AND status = 'open' AND (${guard.query})
        AND NOT (EXISTS (SELECT 1 FROM stay_nights n WHERE n.booking_id = tasks.subject_id AND n.product_id = tasks.product_id AND n.date = date(substr(tasks.dedupe_key, -10), '-1 day'))
          AND NOT EXISTS (SELECT 1 FROM stay_nights n WHERE n.booking_id = tasks.subject_id AND n.product_id = tasks.product_id AND n.date = substr(tasks.dedupe_key, -10))
          AND EXISTS (SELECT 1 FROM stay_nights n WHERE n.booking_id = tasks.subject_id AND n.date = substr(tasks.dedupe_key, -10)))
      RETURNING id AS changed_task_id`,
    params: [now, now, organizationId, `turnover:${after.id}:`, `turnover:${after.id};`, ...guard.params!],
  })

  const own = { query: `(t.id = ? OR t.dedupe_key = ? OR (t.dedupe_key = ? AND t.updated_at = ?))`,
    params: [taskId, checkoutChanged ? key : null, moveKey, now] }
  const refreshTurnoverDeadline = async () => turnoverDeadlineQuery(input, await readTurnoverHomes(db, input), guard, own)
  queries.push({ ...turnoverDeadlineQuery(input, homes, guard, own), refreshTurnoverDeadline })
  return { queries, homes }
}

function turnoverDeadlineQuery({ organizationId, before, after, now }: TurnoverChange, homes: TurnoverHomeClock[], guard: BatchQuery, own: BatchQuery): BatchQuery {
  // D1 has no IANA timezone conversion. Convert these civil dates in the home’s
  // clock, then select the real arrival against committed nights inside the write batch.
  const todayAtAffectedHomes = homes.map(home => localDateAt(new Date(now), home.timezone))
  const clocks = homes.map(home => {
    const previous = JSON.parse(home.previous_arrivals) as string[]
    if (home.check_in_time === null) return { product_id: home.product_id, previous, clock: null }
    const days = new Set(JSON.parse(home.arrival_days) as string[])
    // A move can start today, and a late extension can fill the first night after an earlier checkout.
    days.add(after.check_in_date)
    if (before) days.add(before.actual_check_out_date ?? before.check_out_date)
    for (const day of todayAtAffectedHomes) days.add(day)
    return { product_id: home.product_id, previous, clock: Object.fromEntries([...days].map(day => [day, turnoverTimes(home, day, 'check_in_time')])) }
  })
  // Compare only the changed booking's arrival boundaries. Other bookings may have committed since preparation;
  // the new timeline, including the first arrival after each departure, is read inside this batch.
  return {
    query: `WITH scope(organization_id, booking_id) AS (VALUES (?, ?)),
    home_clocks AS MATERIALIZED (
      SELECT scope.*, home.value ->> 'product_id' AS product_id, home.value -> 'previous' AS previous,
        home.value ->> 'clock' AS clock
      FROM scope CROSS JOIN json_each(?) home
    ), previous_arrivals AS MATERIALIZED (
      SELECT home.product_id, day.value AS date FROM home_clocks home CROSS JOIN json_each(home.previous) day
    ), current_arrivals AS MATERIALIZED (
      SELECT n.product_id, n.date FROM scope
      CROSS JOIN stay_nights n INDEXED BY sqlite_autoindex_stay_nights_1 ON n.booking_id = scope.booking_id AND n.organization_id = scope.organization_id
      ${confirmedBookingNightSql} ${previousNightSql}
      WHERE ${firstNightAtHomeSql}
    ), changes AS MATERIALIZED (
      SELECT p.product_id, p.date FROM previous_arrivals p
      WHERE NOT EXISTS (SELECT 1 FROM current_arrivals c WHERE c.product_id = p.product_id AND c.date = p.date)
      UNION ALL
      SELECT c.product_id, c.date FROM current_arrivals c
      WHERE NOT EXISTS (SELECT 1 FROM previous_arrivals p WHERE p.product_id = c.product_id AND p.date = c.date)
    ), homes AS MATERIALIZED (
      SELECT home.*, ${latestHomeArrivalSql('home.organization_id', 'home.product_id')} AS latest_arrival
      FROM home_clocks home
    ), cleans AS MATERIALIZED (
      SELECT t.id, t.organization_id, t.product_id, t.subject_id, t.dedupe_key, t.starts_at, t.created_at,
        home.clock, home.latest_arrival, home.booking_id AS changed_booking,
        ${turnoverDepartureSql('t')} AS departure_day, ${own.query} AS own_window
      FROM homes home JOIN tasks t ON t.organization_id = home.organization_id AND t.product_id = home.product_id
      WHERE t.status = 'open' AND t.kind = 'turnover' AND (${guard.query})
    ), arrivals AS MATERIALIZED (
      SELECT t.*, ${turnoverArrivalSql('t', 'json_array(n.date, n.booking_id)', 't.latest_arrival', 't.departure_day')} AS arrival
      FROM cleans t WHERE t.own_window OR (${turnoverCanFollowSql('t', 't.changed_booking')}
        AND EXISTS (SELECT 1 FROM changes c WHERE c.product_id = t.product_id AND c.date >= t.departure_day))
    ), deadlines AS MATERIALIZED (
      SELECT t.id, t.starts_at, CASE WHEN t.arrival IS NOT NULL AND t.clock IS NOT NULL THEN
        COALESCE(json_extract(t.clock, '$."' || (t.arrival ->> 0) || '"'), json_extract('{}', 'TURNOVER_ARRIVAL_CHANGED'))
      END AS due_at FROM arrivals t
      WHERE (t.own_window OR EXISTS (SELECT 1 FROM changes c WHERE c.product_id = t.product_id AND c.date >= t.departure_day
        AND (t.arrival IS NULL OR (c.date, t.changed_booking) <= (t.arrival ->> 0, t.arrival ->> 1))))
        AND NOT ${manualTurnoverClockSql('t')}
    ), windows AS (
      SELECT id, CASE WHEN due_at < starts_at THEN starts_at ELSE due_at END AS due_at FROM deadlines
    )
    UPDATE tasks SET due_at = windows.due_at, version = tasks.version + 1, updated_at = ?
      FROM windows WHERE tasks.id = windows.id AND tasks.due_at IS NOT windows.due_at
      RETURNING id AS changed_task_id`,
    params: [organizationId, after.id, JSON.stringify(clocks), ...own.params!, ...guard.params!, now],
  }
}

/** Redelivery finds both its own clean and the cleans affected by the committed arrival or cancellation. */
export function turnoverTaskIdsQuery(organizationId: string, stay: Pick<StayWindow, 'id' | 'product_id'>, cancelledAt?: string | null): BatchQuery {
  const latest = `(SELECT latest_arrival FROM home)`
  const affected = cancelledAt === undefined
    ? { query: `t.status = 'open' AND t.product_id = ? AND ${turnoverArrivalSql('t', 'n.booking_id', latest)} = ?`, params: [stay.product_id, stay.id] }
    : { query: 't.updated_at = ?', params: [cancelledAt] }
  const home = cancelledAt === undefined
    ? { query: `WITH home AS MATERIALIZED (SELECT ${latestHomeArrivalSql('?', '?')} AS latest_arrival)`, params: [organizationId, stay.product_id] }
    : { query: '', params: [] }
  return {
    query: `${home.query} SELECT t.id AS changed_task_id FROM tasks t WHERE t.organization_id = ? AND t.kind = 'turnover'
      AND (t.dedupe_key = ? OR (${affected.query}))`,
    params: [...home.params, organizationId, `turnover:${stay.id}`, ...affected.params],
  }
}

/**
 * A guest moved partway through a stay leaves the home they slept at on the move date: that home's turnover, the
 * stay's own at that home on that date (`turnover:<stay>:<home>:<date>`), starts at the move and is due by its next
 * arrival. The stay's checkout turnover is at the home it ends at, as turnoverTaskQueries keeps it. Moving out again the
 * same day reopens a job the system cancelled on the move back, never one a person closed.
 */
export function moveOutTurnoverQueries(input: { organizationId: string; stayId: string; home: TurnoverHome; moveDate: string; now: string; guard: BatchQuery }): BatchQuery[] {
  const { organizationId, stayId, home, moveDate, now, guard } = input
  return [{
    query: `WITH move(organization_id, product_id, subject_id, dedupe_key, starts_at) AS (VALUES (?, ?, ?, ?, ?))
      INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, assigned_member_id, claim_role,
        starts_at, due_at, timezone, status, dedupe_key, version, created_at, updated_at)
      SELECT ?, move.organization_id, 'turnover', 'booking', move.subject_id, move.product_id, ?, ${jobAssigneeSql('move.organization_id', '?')}, ?,
        move.starts_at, NULL, ?, 'open', move.dedupe_key, 1, ?, ? FROM move WHERE (${guard.query})
        -- Only a home the guest slept at the night before: the nights are written earlier in the batch.
        AND EXISTS (SELECT 1 FROM stay_nights WHERE booking_id = ? AND product_id = ? AND date = date(?, '-1 day'))
      ON CONFLICT (dedupe_key) DO UPDATE SET status = 'open', closed_at = NULL, closed_by_user_id = NULL,
        starts_at = CASE WHEN excluded.starts_at > tasks.due_at AND ${manualTurnoverClockSql('tasks')} THEN tasks.starts_at ELSE excluded.starts_at END,
        due_at = CASE WHEN ${manualTurnoverClockSql('tasks')} THEN tasks.due_at END,
        version = tasks.version + 1, updated_at = excluded.updated_at
      WHERE tasks.status = 'cancelled'
      RETURNING id AS changed_task_id`,
    params: [organizationId, home.product_id, stayId, `turnover:${stayId}:${home.product_id}:${moveDate}`, now,
      crypto.randomUUID(), home.location_id, home.assigned_member_id, home.claim_role, home.timezone, now, now, ...guard.params!, stayId, home.product_id, moveDate],
  }]
}

/**
 * An automatic message that failed is someone's work while the visit is actionable.
 * A member's own send-later reply that failed is shown to its author in its conversation instead.
 */
export function messageDeliveryTaskQueries(messageId: string, now: string, stay?: Pick<BookedRecord, 'organization_id' | 'timezone' | 'ends_at' | 'actual_check_out_date' | 'status'>): BatchQuery[] {
  const deadline = stay ? stayDeliveryDeadline(stay) : null
  return [{
    // The place is the booked record's (none for an online consultation).
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, timezone, status, dedupe_key, version, created_at, updated_at)
      SELECT ?, m.organization_id, 'message_delivery', 'scheduled_guest_message', m.id, m.product_id,
          (SELECT b.location_id FROM bookings b WHERE b.organization_id = m.organization_id AND b.id = m.booking_id),
          m.timezone, 'open', 'message_delivery:' || m.id, 1, ?, ?
        FROM scheduled_guest_messages m
       WHERE m.id = ? AND m.status = 'failed' AND m.author_user_id IS NULL AND (? IS NULL OR ? > ?)
      ON CONFLICT (dedupe_key) DO UPDATE SET status = 'open', closed_at = NULL, closed_by_user_id = NULL, version = tasks.version + 1, updated_at = excluded.updated_at
        WHERE ? IS NOT NULL AND tasks.status IN ('open', 'cancelled')`,
    params: [crypto.randomUUID(), now, now, messageId, deadline, deadline, now, deadline],
    ...(stay && deadline && deadline > now ? { event: { type: 'business.wake', organization_id: stay.organization_id, kind: 'delivery_expiry', due_at: Date.parse(deadline) } } : {}),
  }, {
    query: `UPDATE tasks SET status = CASE WHEN (SELECT status FROM scheduled_guest_messages WHERE id = tasks.subject_id) = 'sent' THEN 'done' ELSE 'cancelled' END,
        closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
      WHERE dedupe_key = 'message_delivery:' || ? AND status = 'open'
        AND ((SELECT status FROM scheduled_guest_messages WHERE id = ?) IN ('sent', 'cancelled', 'skipped') OR ? <= ?)`,
    params: [now, now, messageId, messageId, deadline, now],
  }]
}

/** The key of the task that asks for a stay's guest's email, for as long as nothing can reach them. */
export const guestContactKey = (bookingId: string) => `guest_contact:${bookingId}`

/**
 * A stay whose guest cannot be reached is the business's work while it has something to send them: `message` names the first of it.
 * It is done once they can be reached, and withdrawn when nothing is left to send. One a person dismissed stays dismissed.
 */
export function guestContactTaskQueries(stay: BookedRecord, input: { message: string | null; reachable: boolean; now: string }): BatchQuery[] {
  const { message, reachable, now } = input
  const deadline = stayDeliveryDeadline(stay)
  if (reachable || message === null || deadline <= now) return [{
    query: `UPDATE tasks SET status = ?, closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND dedupe_key = ? AND status = 'open'`,
    params: [reachable ? 'done' : 'cancelled', now, now, stay.organization_id, guestContactKey(stay.id)],
  }]
  return [{
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, title, timezone, status, dedupe_key, version, created_at, updated_at)
      VALUES (?, ?, 'message_delivery', 'booking', ?, ?, ?, ?, ?, 'open', ?, 1, ?, ?)
      ON CONFLICT (dedupe_key) DO UPDATE SET status = 'open', closed_at = NULL, closed_by_user_id = NULL, title = excluded.title,
        product_id = excluded.product_id, location_id = excluded.location_id, version = tasks.version + 1, updated_at = excluded.updated_at
        WHERE tasks.status IN ('done', 'cancelled') OR (tasks.status = 'open' AND (tasks.title IS NOT excluded.title OR tasks.product_id IS NOT excluded.product_id))`,
    params: [crypto.randomUUID(), stay.organization_id, stay.id, stay.product_id, stay.location_id, message, stay.timezone, guestContactKey(stay.id), now, now],
    event: { type: 'business.wake', organization_id: stay.organization_id, kind: 'delivery_expiry', due_at: Date.parse(deadline) },
  }]
}

/** Open delivery tasks for a stay have the lifetime of that reservation. */
const stayDeliveryTasksSql = `FROM tasks t
  LEFT JOIN scheduled_guest_messages m ON t.subject_type = 'scheduled_guest_message' AND m.organization_id = t.organization_id AND m.id = t.subject_id
  JOIN bookings b ON b.organization_id = t.organization_id AND b.id = COALESCE(m.booking_id, t.subject_id)
  WHERE t.kind = 'message_delivery' AND t.status = 'open' AND b.product_session_id IS NULL`

export function stayDeliveryDeadline(stay: Pick<BookedRecord, 'timezone' | 'ends_at' | 'actual_check_out_date' | 'status'>): string {
  // Releasing nights records that the guest has already left.
  if (stay.status === 'cancelled' || stay.actual_check_out_date) return '0000-01-01'
  return stay.ends_at.length === 10
    ? localDateTimeToInstant(addLocalDays(stay.ends_at, 1), '00:00', stay.timezone, 'compatible').toISOString()
    : stay.ends_at
}

/**
 * Close the open work whose time has passed, and say when the next falls due: a stay's undelivered messages end with the reservation, and a
 * change the business proposed (its `starts_at` is when it expires) leaves it nothing to do once the guest can no longer answer.
 */
export async function expireDueTasks(db: DbClient, organizationId: string, now: string): Promise<{ next: string | null; changed: boolean }> {
  const lapsed = await execute(db, `UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
    WHERE organization_id = ? AND kind = 'booking_change' AND status = 'open' AND starts_at <= ?`, [now, now, organizationId, now])
  const proposal = await queryFirst<{ next: string | null }>(db, `SELECT MIN(starts_at) AS next FROM tasks
    WHERE organization_id = ? AND kind = 'booking_change' AND status = 'open'`, [organizationId])
  const rows = await queryAllPages<{
    id: string; version: number; booking_id: string; booking_version: number; timezone: string; ends_at: string
    actual_check_out_date: string | null; status: BookedRecord['status']
  }>(db, `SELECT t.id, t.version, b.id AS booking_id, b.version AS booking_version, b.timezone, b.ends_at,
      b.actual_check_out_date, b.status ${stayDeliveryTasksSql} AND t.organization_id = ? ORDER BY t.id`, [organizationId])
  const expired = []
  let next = proposal?.next ?? null
  for (const row of rows) {
    const end = stayDeliveryDeadline(row)
    if (row.status === 'cancelled' || end <= now) expired.push(row)
    else if (next === null || end < next) next = end
  }
  if (!expired.length) return { next, changed: lapsed.meta.changes > 0 }
  const result = await execute(db, `WITH expired AS (
      SELECT json_extract(value, '$.id') AS id, json_extract(value, '$.version') AS version,
        json_extract(value, '$.booking_id') AS booking_id, json_extract(value, '$.booking_version') AS booking_version
      FROM json_each(?)
    )
    UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ?
    WHERE organization_id = ? AND status = 'open' AND id IN (
      SELECT expired.id FROM expired JOIN bookings b ON b.id = expired.booking_id AND b.version = expired.booking_version
      JOIN tasks t ON t.id = expired.id AND t.version = expired.version
    )`, [JSON.stringify(expired), now, now, organizationId])
  return { next, changed: result.meta.changes + lapsed.meta.changes > 0 }
}

// ---------------------------------------------------------------------------
// Who may see and act on a task.
// ---------------------------------------------------------------------------

export interface TaskViewer { principal: MemberAccessPrincipal; manage: boolean; memberId: string }

export async function taskViewer(principal: MemberAccessPrincipal): Promise<TaskViewer> {
  await assertRoleAllows({ ...principal, permissions: { task: ['read'] } })
  return { principal, manage: await roleAllows({ ...principal, permissions: { task: ['assign'] } }), memberId: principal.memberId }
}

/**
 * A member reads the tasks given to them, every task at an offering or location
 * they are responsible for except its maintenance, and every request at a
 * listing they operate (one whose bookings they only read is not theirs to
 * answer); an owner, admin or manager reads every task. The member row is matched in the same statement.
 */
const claimRoles = rolesAllowing({ task: ['claim'] })
export function taskClaimRoleChoices(vertical: string | null, locale = 'en') {
  const definitions = organizationRoleDefinitions(locale, vertical)
  return rolesForVertical(vertical)
    .filter(role => claimRoles.includes(role) && definitions[role].access.includes('tasks'))
    .map(value => ({ value, label: definitions[value].label }))
}

/** A clean offered to a home's cleaners that nobody has accepted: its host holds it, any of them may take it. */
const OFFERED_SQL = (task: string) => `OR (${task}.kind = 'turnover' AND ${task}.status = 'open' AND ${task}.accepted_member_id IS NULL)`

function claimAudienceSql(task: string, member: string, role: string, eligible = roleMatchesSql(role, claimRoles), roles = `',' || replace(${role}, ' ', '') || ','`) {
  // Work someone added, or a home's clean offered to all its cleaners (#2091).
  return `${task}.kind IN ('custom', 'turnover') AND ${task}.claim_role IS NOT NULL
    AND ${eligible}
    AND instr(${roles}, ',' || ${task}.claim_role || ',') > 0
    AND ${listingGrantSql(`${task}.organization_id`, `${task}.product_id`, member, 'task')}
    AND (${task}.kind <> 'turnover' OR NOT ${turnoverDeclinedSql(task, member)})`
}

function taskMemberScopeSql(alias: string, assign: string, maintenance: string, assignedOperations: string, claimAudience: string, operationsRole: string): string {
  const responsibility = `(${alias}.assigned_member_id = m.id
    OR EXISTS (SELECT 1 FROM product_booking_configs c WHERE c.organization_id = ${alias}.organization_id
      AND c.product_id = ${alias}.product_id AND c.assigned_member_id = m.id)
    OR (${alias}.product_id IS NULL AND ${alias}.location_id IS NOT NULL AND ${locationMemberSql(`${alias}.organization_id`, `${alias}.location_id`, 'm.userId')}))`
  const offeringResponsibility = `CASE WHEN ${responsibility} THEN m.id END`
  const bookedResponsibility = `(SELECT CASE WHEN ${alias}.kind = 'booking_review' AND b.id IS NULL THEN 0
    ELSE ${alias}.assigned_member_id IS m.id OR ${bookingAssignedMemberSql('b', offeringResponsibility)} IS m.id END
    FROM (SELECT ${taskBookingIdSql(alias)} AS id) subject
    LEFT JOIN bookings b ON b.id = subject.id AND b.organization_id = ${alias}.organization_id AND b.product_session_id IS NOT NULL)`
  return `(${assign} = 1
      OR (${alias}.claim_role IS NULL AND ${alias}.assigned_member_id = m.id
        AND ${alias}.kind NOT IN ('message_delivery', 'booking_change', 'booking_review')
        AND (${alias}.kind <> 'maintenance' OR ${maintenance}))
      OR ((${alias}.assigned_member_id = m.id OR (${alias}.assigned_member_id IS NULL AND ${alias}.status = 'open') ${OFFERED_SQL(alias)})
        AND ${claimAudience})
      OR (${alias}.kind = 'booking_review' AND ${listingGrantSql(`${alias}.organization_id`, `${alias}.product_id`, 'm.id', 'update', operationsRole)})
      OR (${alias}.claim_role IS NULL AND ${alias}.kind <> 'maintenance' AND ${assignedOperations}
        AND (CASE WHEN ${alias}.kind IN ('booking_review', 'booking_change', 'message_delivery')
          THEN ${bookedResponsibility}
        ELSE ${responsibility} END)))`
}

export function taskScopeSql(alias: string, who: () => ViewerTerms): string {
  return `${alias}.kind IN (SELECT value FROM json_each('${SUPPORTED_TASK_KINDS}')) AND EXISTS (
    SELECT 1 FROM member m WHERE m.id = ${who().member} AND m.organizationId = ${who().organization} AND m.userId = ${who().user}
    AND ${taskMemberScopeSql(alias, who().organizationWide, roleMatchesSql('m.role', ['maintenance']), roleMatchesSql('m.role', assignedOperationsRoles), claimAudienceSql(alias, 'm.id', 'm.role'), 'm.role')})`
}

/** `taskScopeSql` for a resolved viewer: every term is bound, in the order the SQL reads it. */
export function scopeSql(viewer: TaskViewer, alias = 't'): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  const { organizationId, userId } = viewer.principal
  const bind = (value: unknown) => { params.push(value); return '?' }
  // Each term is read once per call, so a call binds exactly the term it places.
  const terms = { get organization() { return bind(organizationId) }, get user() { return bind(userId) }, get member() { return bind(viewer.memberId) }, organizationWide: viewer.manage ? '1' : '0' }
  return { sql: taskScopeSql(alias, () => terms), params }
}

async function readTaskRow(db: DbClient, viewer: TaskViewer, taskId: string): Promise<TaskRow> {
  const scope = scopeSql(viewer)
  const row = await queryFirst<TaskRow>(db, `SELECT t.* FROM tasks t WHERE t.organization_id = ? AND t.id = ? AND ${scope.sql}`, [viewer.principal.organizationId, taskId, ...scope.params])
  if (!row) fail(404, 'TASK_NOT_FOUND', 'Task not found')
  return row
}

// ---------------------------------------------------------------------------
// The view model every client renders as is.
// ---------------------------------------------------------------------------

export interface TaskPerson { type: 'member'; id: string; name: string; initial: string; you: boolean }
interface TaskSheetSide { label: 'Checkout' | 'Check-in'; time: string; guest: string | null }
interface TaskPhoto { id: string; url: string; thumbnail_url: string; preview_url?: string }
/**
 * A task as its API, MCP, its alert and its job posts read it, every string
 * formatted here. Today draws its own cards (shared/dashboard-today.ts).
 */
/** What a card about a task says to do next, on Today and in Tasks alike. */
export type TaskNextStep = TodayItem['action']
type TaskNextStepFacts = { manage: boolean; assignee: { name: string | null; you: boolean } | null; service: boolean } & (
  | { kind: 'turnover'; claimable: boolean; offered: boolean; confirmed: boolean; /** Its home's host has it: nobody accepts it. */ host_held: boolean; /** The card opens the job's conversation, not its record. */ conversation: boolean }
  | { kind: 'custom'; claimable: boolean; closable: boolean; notes: string | null }
  | { kind: 'maintenance'; notes: string | null }
  | { kind: 'booking_review' }
  | { kind: 'booking_change'; proposal: 'waiting' | 'expired' | null }
  | { kind: 'message_delivery'; conversation: boolean; /** The message a guest with no email will not get. */ unreached: string | null }
  | { kind: 'order_fulfillment' })

/** The glyph a card about each kind of work ends in, where its action is not a message, an edit or the work's own Done. */
export const TASK_GLYPHS: Record<TaskKind, TaskNextStep['icon']> = { turnover: 'i-lucide-brush-cleaning', maintenance: 'i-lucide-wrench', custom: 'i-lucide-list-checks', order_fulfillment: 'i-lucide-package',
  booking_review: 'i-lucide-calendar-check', booking_change: 'i-lucide-calendar-check', message_delivery: 'i-lucide-messages-square' }

/** `detail` is a second line only for a fact the card does not show: what the person who gave the work wrote, or the message a guest is missing. */
export function taskNextStep(task: TaskNextStepFacts, locale: string): TaskNextStep {
  const tx = (key: string, values?: Record<string, string>) => platformText(locale, `cms_metadata.today.${key}`, values)
  const ct = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const other = task.assignee && !task.assignee.you ? task.assignee.name?.trim().split(/\s+/)[0] || tx('a_teammate') : null
  const step = (title: string, detail: string | null = null, icon = TASK_GLYPHS[task.kind]): TaskNextStep => ({ title, detail: detail ?? '', icon })
  switch (task.kind) {
    case 'turnover':
      if (task.claimable) return step(tx('available_to_accept'))
      // Nobody holds it yet, so there is nothing for a reader who cannot take it to finish.
      if (task.offered) return step(ct('task_offered_to_the_home_s_cleaners'))
      if (other && task.host_held) return step(tx('name_has_it', { name: other }))
      if (other) return step(ct(task.confirmed ? 'task_name_accepted' : 'task_waiting_for_name_to_accept', { name: other }))
      if (!task.manage && !task.confirmed && !task.host_held) return step(tx('accept_or_hand_it_back'))
      // The host's own job has nobody to message: it opens the job, where its Done is.
      return task.manage || task.host_held || !task.conversation ? step(tx('open_the_job')) : step(tx('message_the_host'), null, 'i-lucide-messages-square')
    case 'custom':
      if (task.claimable) return step(tx('available_to_claim'))
      if (other) return step(tx('name_has_it', { name: other }))
      return task.closable ? step(tx('mark_as_done'), task.notes, 'i-lucide-circle-check') : step(ct('details'))
    case 'maintenance': return other ? step(tx('name_has_it', { name: other })) : step(tx('mark_as_done'), task.notes, 'i-lucide-circle-check')
    case 'booking_review': return step(tx('review_the_request'))
    // The business has nothing to answer in a change it proposed itself.
    case 'booking_change': return step(task.proposal ? changeStatus(task.proposal, task.service, locale) : tx('review_the_change'))
    case 'message_delivery': return task.unreached ? step(tx('add_email'), task.unreached, 'i-lucide-pencil')
      : task.conversation ? step(ct('open_conversation')) : step(tx(task.service ? 'open_the_consultation' : 'open_booking'), null, 'i-lucide-calendar-check')
    case 'order_fulfillment': return step(tx('open_order'))
  }
}

/** The work a guest's conversation can owe its business: an open one puts the conversation in Priority and shows its card there, as Airbnb's host inbox. */
export const PRIORITY_TASK_KINDS = ['booking_review', 'booking_change', 'message_delivery', 'order_fulfillment'] as const satisfies readonly TaskKind[]
export type PriorityTaskKind = (typeof PRIORITY_TASK_KINDS)[number]
/** `owedTaskSql`'s task: its kind and start. */
export type OwedTask = [kind: PriorityTaskKind, startsAt: string | null]

/** What is owed, said as Today's card says it: "Review the request", "Add Diana’s email", "Open order". */
export function owedWork([kind, startsAt]: OwedTask, guest: string | null, service: boolean, locale: string, now: Date): string {
  const facts = { manage: true, assignee: null, service }
  if (kind === 'message_delivery') return addEmailTitle(guest, service, locale)
  if (kind === 'booking_change') return taskNextStep({ ...facts, kind, proposal: changeProposal(startsAt, now) }, locale).title
  return taskNextStep({ ...facts, kind }, locale).title
}

/** "Add Diana’s email": what a stay needs before its guest can be sent anything. */
export const addEmailTitle = (guest: string | null, service: boolean, locale: string) => guest ? platformText(locale, 'cms_metadata.today.add_guest_s_email', { guest })
  : platformText(locale, service ? 'cms_metadata.today.add_the_client_s_email' : 'cms_metadata.today.add_the_guest_s_email')

/** A planned message by its title: the home's own check-in instructions are named in the reader's language, a template as its owner titled it. */
export const plannedMessageName = (title: string, locale: string) => title === CHECK_IN_MESSAGE_TITLE ? platformText(locale, 'cms.check_in_instructions') : title

/** A change task that has a start is the business's own proposal, which lapses then; one the guest asked for has none. */
export const changeProposal = (startsAt: string | null, now: Date) => startsAt === null ? null : startsAt > now.toISOString() ? 'waiting' as const : 'expired' as const

const changeStatus = (proposal: 'waiting' | 'expired' | null, service: boolean, locale: string) => platformText(locale,
  proposal === null ? 'cms.task_change_requested' : proposal === 'expired' ? 'cms.task_change_proposal_expired' : service ? 'cms.task_change_proposal_waiting_client' : 'cms.task_change_proposal_waiting')

/** The sentence naming a change: who asked for it, or whom the business proposed it to. `group` is `guestGroup`'s. */
export function changeTitle(group: string, { proposed, service, nights }: { proposed: boolean; service: boolean; nights: boolean }, locale: string): string {
  return platformText(locale, `cms_metadata.today.${proposed ? 'change_proposed_to_group' : service ? 'group_asked_to_change_their_consultation' : nights ? 'group_asked_to_change_their_stay' : 'group_asked_to_change_their_booking'}`,
    { group: proposed ? group : group.charAt(0).toUpperCase() + group.slice(1) })
}

export interface TaskView {
  id: string
  kind: TaskKind
  status: TaskStatus
  version: number
  face: 'photo' | 'compact'
  tag: string | null
  avatar: { initial: string; tone: 'warm' | 'cool' } | null
  /** The offering's or home's picture. */
  image_url: string | null
  /** The state beside the place: "Arriving today", "Waiting for your approval", "Done at 11:48 AM", "Done Tue, Dec 22"; `place` says where. */
  status_line: string | null
  /** What the work is, in the sentence Today's card uses: "Clean up after Parity’s group of 2", "Check-in instructions to Parity didn’t send", or the task's own title. */
  title: string
  /** The listing or location the work is at: "Ocean Avenue Studio", "Raleigh office". */
  place: string | null
  /** The stored window: "11:00 AM – 3:00 PM", "11:00 AM". */
  when: string | null
  /** Open work carried over from an earlier day. For a clean, the date names checkout, with the deadline still ahead or already passed. */
  overdue: string | null
  /** One sentence of context. */
  detail: string | null
  /** Its card's action, and what stands beside the place: "Confirmed by you", "Maintenance", "Ship to Thailand", "Assigned to Sam". Null once closed. */
  card: TaskNextStep & { state: string | null } | null
  /** What our record says went wrong: "Check-in instructions didn’t send". */
  error: string | null
  note: string | null
  /** The assignee while open, the person who closed it after. */
  person: TaskPerson | null
  assignee: TaskPerson | null
  /** Done, a pill that opens the subject, or the check that undoes a close. */
  action: { type: 'complete'; label: 'Done' } | { type: 'open'; label: string; path: string } | { type: 'reopen'; label: 'Undo Done' | 'Undo' } | null
  claim?: { label: 'Claim'; path: string; version: number }
  /** How a job post names it: "Turnover", "Ocean Avenue Studio", "Sat, Nov 7". */
  sheet: { heading: string; title: string; date: string | null; checkout: TaskSheetSide | null; checkin: TaskSheetSide | null }
  starts_at: string | null
  due_at: string | null
  timezone: string
  /** The owner's instructions. */
  notes: string | null
  outcome: { note: string | null; photos: TaskPhoto[]; closed_at: string; closed_by: string | null } | null
  /** A turnover at a home with a checklist: what Done asks for, with counts for a same-day arrival. */
  checklist: TaskChecklist | null
  /**
   * An open clean: whether its cleaner has accepted it, and who could not do it and why (#2091).
   * "Confirmed by Ann", "Not confirmed yet", "Offered to the home's cleaners".
   */
  confirmation: { state: 'confirmed' | 'not_confirmed' | 'offered'; label: string; declined: Array<{ name: string; reason: string | null }> } | null
  /** The dashboard page of the task's subject, when it has one. */
  path: string | null
  product_id: string | null
  location_id: string | null
  booking_id: string | null
  conversation_id: string | null
  can: { complete: boolean; skip: boolean; reopen: boolean; assign: boolean; edit: boolean; accept: boolean; decline: boolean }
  /** How an open task is set aside. */
  dismiss: { label: 'Skip' | 'Dismiss' } | null
}

/** A run of cards: Today's open work has no header; "Done"; Upcoming's "Tomorrow" with "Sat, Nov 7" in grey. */
export interface TaskSection { id: string; title: string | null; subtitle: string | null; tasks: TaskView[] }

interface StayFacts { id: string; product_id: string; guest_name: string | null; adults: number; children: number; starts_at: string; ends_at: string; timezone: string; check_in_date: string; check_out_date: string; conversation_id: string }
type StayRow = Omit<StayFacts, 'check_in_date' | 'check_out_date'> & StoredStay
/** A nights booking with its guest as their conversation names them; `s` is the booking, `r` its guest conversation. */
const STAY_FACTS = `s.id, s.product_id, s.status, json_extract(r.payload_json, '$.guest.name') AS guest_name, s.adults, s.children, s.starts_at, s.ends_at, s.actual_check_out_date, s.timezone, r.id AS conversation_id`
function stayFacts(row: StayRow): StayFacts {
  if (row.adults === null || row.children === null) throw new Error(`Stay ${row.id} has no party breakdown`)
  return { ...row, ...stayWindowOf(row) }
}
type BookedRow = { id: string; conversation_id: string | null; starts_at: string; ends_at: string; timezone: string; product_kind: ProductKind; unit: 'slot' | 'nights'; party_size: number }
type DeliveryTaskMessage = { id: string; template_title: string; conversation_id: string | null; booking_id: string }

interface Context {
  slug: string
  vertical: string
  people: Map<string, { name: string; userId: string }>
  users: Map<string, string>
  /** An offering by id; a task's offering without a name is a broken record. */
  product: (id: string) => { name: string; kind: ProductKind; imageUrl: string | null; checklist: HomeTurnoverChecklist['items'] } | null
  locations: Map<string, string>
  stay: (id: string) => StayFacts | null
  arrival: (taskId: string) => StayFacts | null
  requests: Map<string, { guest_name: string | null; participant: string | null }>
  messages: Map<string, DeliveryTaskMessage>
  /** A booking's conversation, when it is and what was booked. */
  records: Map<string, BookedRow>
  outcomes: Map<string, { note: string | null; photos: TaskPhoto[] }>
  /** The guest message a maintenance job was reported in, by message id. */
  reports: Map<string, { conversation_id: string; guest_name: string | null; participant: string | null; body: string | null }>
  /** Who could not do each listed clean and why, in the order they said so. */
  declines: Map<string, Array<{ name: string; reason: string | null }>>
  claimable: Set<string>
  hostHeld: Set<string>
  /** An order to send, by order id: its number, buyer, items and conversation. */
  orders: Map<string, { number: number; conversation_id: string | null; guest_name: string | null; delivery_method: string; items: string; first_product_id: string | null; country: string | null }>
}

/**
 * Everything the listed tasks' cards show, in one statement. A task list also reads its rows from the same selected IDs.
 * Each part, including pictures and closing reports, is a column of that statement.
 */
function taskContextQueries(organizationId: string | { sql: string }, listedTasks: { sql: string; params: unknown[] }, userId: string | { sql: string },
  list?: BatchQuery & { order: string }) {
  // D1 plans a CTE's definition again at every reference, and these sets nest, so each is named once: the tasks, then the bookings, stays and
  // products their cards name, each a column added to the one row before it, and every part reads the last row's columns.
  const organization = typeof organizationId === 'string' ? { sql: '?', params: [organizationId] } : { ...organizationId, params: [] }
  const user = typeof userId === 'string' ? { sql: '?', params: [userId] } : { ...userId, params: [] }
  const ids = (query: string) => `(SELECT json_group_array(id) FROM (${query}))`
  const sets: BatchQuery[] = [
    { query: `listed_set AS MATERIALIZED (SELECT ${organization.sql} AS organization_id, ${user.sql} AS user_id, ${ids(`SELECT id FROM (${listedTasks.sql})`)} AS tasks)`,
      params: [...organization.params, ...user.params, ...listedTasks.params] },
    { query: `listed_homes AS MATERIALIZED (
      SELECT t.product_id, ${latestHomeArrivalSql('listed_set.organization_id', 't.product_id')} AS latest_arrival
      FROM listed_set CROSS JOIN json_each(listed_set.tasks) named CROSS JOIN tasks t ON t.id = named.value
      WHERE t.kind = 'turnover' GROUP BY listed_set.organization_id, t.product_id
    )` },
    { query: `booking_set AS MATERIALIZED (SELECT listed_set.*, ${ids(contextIdSets('listed_set').bookings)} AS bookings,
      (SELECT json_group_object(task.id, json(${turnoverArrivalSql('task', 'json_array(n.booking_id, n.date)', 'home.latest_arrival')}))
        FROM ${listedTasksOf('listed_set')} task JOIN listed_homes home ON home.product_id = task.product_id WHERE task.kind = 'turnover') AS turnover_arrivals
      FROM listed_set)` },
    { query: `stay_set AS MATERIALIZED (SELECT booking_set.*, ${ids(contextIdSets('booking_set').stays)} AS stays FROM booking_set)` },
    { query: `context AS MATERIALIZED (SELECT stay_set.*, ${ids(contextIdSets('stay_set').products)} AS products FROM stay_set)` },
  ]
  const merged = mergeStatements(null, [...list ? [list] : [], ...taskContextParts()], sets, ['context'])
  return { queries: [merged.query], read: ([combined]: D1Result[]): D1Result[] => merged.read(combined!) }
}

/** The listed tasks, from the row that carries their ids. */
const listedTasksOf = (row: string) => `(SELECT t.* FROM json_each(${row}.tasks) named CROSS JOIN tasks t ON t.id = named.value)`

/**
 * The bookings, stays and products the listed tasks name, as `id`s, from the row that carries the sets before each. Each lookup starts from the
 * listed tasks (CROSS JOIN keeps that order) and reads its table by key: filtered by business alone, D1 walked every stay, scheduled message or
 * order line the business has.
 */
function contextIdSets(row: string) {
  const listed = listedTasksOf(row)
  // The bookings the cards show: a booking task's own and a failed message's.
  const bookings = `SELECT subject_id AS id FROM ${listed} WHERE subject_type = 'booking' AND kind <> 'turnover'
    UNION SELECT m.booking_id FROM ${listed} task CROSS JOIN scheduled_guest_messages m ON m.id = task.subject_id AND m.organization_id = task.organization_id
      WHERE task.subject_type = 'scheduled_guest_message'`
  const stays = `SELECT subject_id AS id FROM ${listed} WHERE kind = 'turnover'
    UNION SELECT value FROM json_each(${row}.bookings)
    UNION SELECT value ->> 0 FROM json_each(${row}.turnover_arrivals) WHERE value IS NOT NULL`
  const products = `SELECT product_id AS id FROM ${listed} WHERE product_id IS NOT NULL
    UNION SELECT stay.product_id FROM json_each(${row}.stays) named CROSS JOIN bookings stay ON stay.organization_id = ${row}.organization_id AND stay.id = named.value WHERE stay.product_session_id IS NULL
    UNION SELECT line.product_id FROM ${listed} task CROSS JOIN order_lines line ON line.order_id = task.subject_id AND line.sort_order = 0 AND line.organization_id = task.organization_id
      WHERE task.subject_type = 'order'`
  return { bookings, stays, products }
}

function taskContextParts(): BatchQuery[] {
  const org = 'context.organization_id'
  const listed = listedTasksOf('context')
  const query = (query: string): BatchQuery => ({ query })
  const bookingIds = '(SELECT value FROM json_each(context.bookings))'
  const productIds = 'SELECT value FROM json_each(context.products)'
  // Only the photo a card shows, as Today's: the cover, or the first of the gallery.
  const pictures = mediaPlacementsQuery({ organizationId: { sql: org }, ownerType: 'product',
    owners: { placementIds: `SELECT ${productCoverPlacementIdSql(org, 'shown.value')} AS id FROM json_each(context.products) shown`, driveFromIds: true } })
  const closure = `SELECT t.id AS task_id, m.id AS message_id, m.body FROM ${listed} t
      CROSS JOIN messages m ON m.organization_id = t.organization_id AND m.dedupe_key = 'task-closed:' || t.id || ':' || t.version
      CROSS JOIN conversations c ON c.organization_id = m.organization_id AND c.id = m.conversation_id
      WHERE t.closed_at IS NOT NULL AND ${conversationMemberSql('c', 'context.user_id', 'team')}
        AND json_extract(m.payload_json, '$.task_outcome') = 1`
  const outcomePhotos = messagePhotoRowsSql(`mp.organization_id = ${org} AND mp.owner_type = 'message' AND mp.owner_id IN (SELECT message_id FROM closure)`, '', ', mp.sort_order, ma.mime_type')
  return [
    query(`SELECT slug, vertical, context.turnover_arrivals AS turnover_arrivals FROM organization WHERE id = ${org}`),
    query(`SELECT l.id, l.title FROM (SELECT DISTINCT location_id FROM ${listed} WHERE kind <> 'turnover') place
      CROSS JOIN business_locations l ON l.id = place.location_id AND l.organization_id = ${org}`),
    query(`SELECT m.id, m.booking_id, m.template_title,
      (SELECT c.id FROM conversations c WHERE c.organization_id = m.organization_id AND c.booking_id = m.booking_id AND c.kind = 'booking') AS conversation_id
      FROM ${listed} task CROSS JOIN scheduled_guest_messages m ON m.id = task.subject_id AND m.organization_id = task.organization_id
      WHERE task.subject_type = 'scheduled_guest_message'`),
    query(`SELECT br.id, br.starts_at, br.ends_at, br.timezone, br.product_kind, br.unit, br.conversation_id, br.party_size FROM ${BOOKING_RECORDS_SQL} br
      WHERE br.organization_id = ${org} AND br.id IN ${bookingIds}`),
    query(`SELECT ${STAY_FACTS} FROM json_each(context.stays) selected
      CROSS JOIN bookings s ON s.id = selected.value
      JOIN conversations r ON r.organization_id = s.organization_id AND r.booking_id = s.id AND r.kind = 'booking'
      WHERE s.organization_id = ${org} AND s.product_session_id IS NULL`),
    query(`SELECT id, json_extract(payload_json, '$.guest.name') AS guest_name, json_extract(payload_json, '$.participant.title') AS participant
      FROM conversations WHERE organization_id = ${org} AND kind = 'booking' AND booking_id IN ${bookingIds}`),
    query(`SELECT p.id, p.kind, COALESCE(c.internal_name, p.name) AS name, ${checklistColumnsSql('c')}
      FROM products p LEFT JOIN product_stay_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id
      WHERE p.organization_id = ${org} AND p.id IN (${productIds})`),
    pictures,
    query(`SELECT o.id, o.number, o.delivery_method, json_extract(o.shipping_details, '$.address.country') AS country,
        json_extract(c.payload_json, '$.guest.name') AS guest_name, o.conversation_id,
        (SELECT group_concat(l.title || CASE WHEN l.variant_title IS NULL THEN '' ELSE ' (' || l.variant_title || ')' END || ' × ' || l.quantity, ', ') FROM order_lines l WHERE l.organization_id = o.organization_id AND l.order_id = o.id) AS items,
        (SELECT l.product_id FROM order_lines l WHERE l.organization_id = o.organization_id AND l.order_id = o.id AND l.sort_order = 0) AS first_product_id
      FROM ${listed} task CROSS JOIN orders o ON o.id = task.subject_id AND o.organization_id = task.organization_id
        LEFT JOIN conversations c ON c.organization_id = o.organization_id AND c.id = o.conversation_id
      WHERE task.subject_type = 'order'`),
    query(`SELECT m.id, m.userId, u.name FROM (SELECT assigned_member_id AS id FROM ${listed}
        UNION SELECT closer.id FROM ${listed} task CROSS JOIN member closer ON closer.organizationId = ${org} AND closer.userId = task.closed_by_user_id) person
      CROSS JOIN member m ON m.id = person.id AND m.organizationId = ${org} JOIN user u ON u.id = m.userId`),
    query(`SELECT m.id, m.body, m.conversation_id, json_extract(c.payload_json, '$.guest.name') AS guest_name, json_extract(c.payload_json, '$.participant.title') AS participant
      FROM (SELECT DISTINCT subject_id FROM ${listed} WHERE subject_type = 'message') report
      CROSS JOIN messages m ON m.id = report.subject_id AND m.organization_id = ${org}
      JOIN conversations c ON c.organization_id = m.organization_id AND c.id = m.conversation_id`),
    query(`WITH closure AS MATERIALIZED (${closure})
      SELECT closure.task_id, closure.message_id, closure.body, photos.owner_id, photos.id, photos.kind, photos.provider, photos.cloudflare_image_id,
        photos.public_url, photos.thumbnail_url, photos.alt_text, photos.width, photos.height, photos.mime_type, photos.sort_order
      FROM closure LEFT JOIN (${outcomePhotos}) photos ON photos.owner_id = closure.message_id
      ORDER BY closure.task_id, photos.sort_order`),
    // Each clean's Can't do it lines, by their keys (tasks.ts declineTask).
    query(`SELECT json_extract(m.payload_json, '$.task_id') AS task_id, json_extract(m.payload_json, '$.name') AS name, json_extract(m.payload_json, '$.reason') AS reason
      FROM ${listed} t CROSS JOIN messages m INDEXED BY messages_dedupe_key_unique
        ON ${declineMessagesSql('t', 'm')}
      WHERE t.kind = 'turnover' ORDER BY m.occurred_at`),
    query(`SELECT t.id FROM ${listed} t WHERE t.status = 'open' AND EXISTS (SELECT 1 FROM member claimant
      WHERE claimant.organizationId = t.organization_id AND claimant.userId = context.user_id AND ${claimAudienceSql('t', 'claimant.id', 'claimant.role')})`),
    query(`SELECT t.id FROM ${listed} t WHERE t.status = 'open' AND ${hostHoldsCleanSql('t')}`),
  ]
}

async function taskContext(env: MediaLinkEnv, organizationId: string, rows: TaskRow[], results: Array<{ results: unknown[] }>): Promise<Context> {
  const [organizations, locations, messages, booked, stayRows, requests, products, pictures, orderRows,
    members, reportRows, closureRows, declineRows, claimableRows, hostHeldRows]
    = results.map(result => result.results) as [
      Array<{ slug: string; vertical: string; turnover_arrivals: string }>, Array<{ id: string; title: string }>,
      DeliveryTaskMessage[], BookedRow[], StayRow[], Array<{ id: string; guest_name: string | null; participant: string | null }>,
      Array<{ id: string; name: string | null; kind: ProductKind } & { [K in keyof ChecklistColumns]?: ChecklistColumns[K] | null }>, unknown[],
      Array<{ id: string; number: number; conversation_id: string | null; guest_name: string | null; delivery_method: string; items: string; first_product_id: string | null; country: string | null }>,
      Array<{ id: string; userId: string; name: string }>,
      Array<{ id: string; conversation_id: string; guest_name: string | null; participant: string | null; body: string | null }>,
      Array<{ task_id: string; message_id: string; body: string | null } & (MessagePhotoRow | { owner_id: null })>,
      Array<{ task_id: string; name: string; reason: string | null }>,
      Array<{ id: string }>, Array<{ id: string }>,
    ]
  const organization = organizations[0]
  if (!organization) throw new Error(`Organization ${organizationId} is missing`)
  const placements = groupMediaPlacements(pictures)
  const offerings = new Map(products.map(product => [product.id, product]))
  // Each home's checklist with its reference photos linked for this reader, made once for the tasks that name it.
  const checklists = new Map(await Promise.all(products.filter(product => product.turnover_checklist != null)
    .map(async product => [product.id, await checklistOf(env, { turnover_checklist: product.turnover_checklist!, turnover_references: product.turnover_references! }, product.id)] as const)))
  const stays = new Map(stayRows.map(stay => [stay.id, stay]))
  const turnoverArrivals = JSON.parse(organization.turnover_arrivals) as Record<string, [id: string, date: string] | null>
  const stay = (id: string) => { const row = stays.get(id); return row ? stayFacts(row) : null }
  const records = booked.filter(record => record.unit === 'slot' || rows.some(row => row.kind === 'booking_review' && row.subject_id === record.id))
  const photoRows = closureRows.filter((row): row is typeof row & MessagePhotoRow => row.owner_id !== null)
  const photos = await groupMessagePhotos(env, photoRows, () => true)
  return {
    slug: organization.slug,
    vertical: organization.vertical,
    people: new Map(members.map(member => [member.id, { name: member.name, userId: member.userId }])),
    users: new Map(members.map(member => [member.userId, member.name])),
    product: (id) => {
      const product = offerings.get(id)
      if (!product) return null
      if (!product.name?.trim()) throw new Error(`Product ${product.id} has no name for this task`)
      return { name: product.name, kind: product.kind, imageUrl: mediaStillUrl(placements.get(id)?.[0]) ?? null,
        checklist: checklists.get(product.id) ?? [] }
    },
    locations: new Map(locations.map(location => [location.id, location.title])),
    stay,
    arrival: (taskId) => {
      const arrival = turnoverArrivals[taskId]
      if (arrival === null) return null
      if (!arrival) throw new Error(`Turnover ${taskId} is missing its arrival lookup`)
      const next = stay(arrival[0])
      if (!next) throw new Error(`Turnover ${taskId} has no arriving stay ${arrival[0]}`)
      return { ...next, check_in_date: arrival[1] }
    },
    requests: new Map(requests.map(request => [request.id, request])),
    messages: new Map(messages.map(message => [message.id, message])),
    records: new Map(records.map(record => [record.id, record])),
    outcomes: new Map(closureRows.map(row => [row.task_id, { note: row.body, photos: (photos.get(row.message_id) ?? [])
      .map(photo => ({ id: photo.id, url: photo.url, thumbnail_url: photo.thumbnailUrl, ...(photo.previewUrl ? { preview_url: photo.previewUrl } : {}) })) }])),
    reports: new Map(reportRows.map(({ id, ...report }) => [id, report])),
    orders: new Map(orderRows.map(({ id, ...order }) => [id, order])),
    declines: declineRows.reduce((byTask, { task_id, ...decline }) => byTask.set(task_id, [...byTask.get(task_id) ?? [], decline]), new Map<string, Array<{ name: string; reason: string | null }>>()),
    claimable: new Set(claimableRows.map(row => row.id)),
    hostHeld: new Set(hostHeldRows.map(row => row.id)),
  }
}

/** The tasks named, as `taskContextQueries` lists them. */
const namedTasks = (organizationId: string, rows: TaskRow[]) => ({ sql: 'SELECT * FROM tasks WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))', params: [organizationId, d1JsonStringSet(rows.map(row => row.id))] })

/** The context of tasks already read, in one batch. */
async function loadContext(db: DbClient, viewer: TaskViewer, rows: TaskRow[]): Promise<Context> {
  const organizationId = viewer.principal.organizationId
  const context = taskContextQueries(organizationId, namedTasks(organizationId, rows), viewer.principal.userId)
  return await taskContext(viewer.principal.env, organizationId, rows, context.read(await executeBatch(db, context.queries)))
}

const initialOf = (name: string) => name.trim().charAt(0).toUpperCase()

type TaskPresentationRow = TaskRow & { awaiting_first_post?: number | null }

function present(row: TaskPresentationRow, viewer: TaskViewer, context: Context, now: Date, locale = 'en'): { view: TaskView; late: boolean } {
  const zone = row.timezone
  const tx = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms_metadata.today.${key}`, values)
  const ct = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
  // A law firm's work is about a client and a consultation, everyone else's about a guest and a reservation.
  const service = context.vertical === 'service'
  const asking = (name: string | null, participant: string | null, party: number) => name ? guestGroup(name, party, locale) : participant ?? guestGroup(null, party, locale, service)
  // A person's request, as Today's card names it: "Parity’s group of 2 wants to book".
  const group = (name: string | null, participant: string | null, party: number) => capital(asking(name, participant, party))
  const today = localDateAt(now, zone)
  const time = (instant: string) => formatTimestamp(instant, locale, zone, { hour: 'numeric', minute: '2-digit' })
  const day = (instant: string) => formatTimestamp(instant, locale, zone, { weekday: 'short', month: 'short', day: 'numeric' })
  const calendarDay = (date: string) => formatCalendarDate(date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
  // Work about a booking names the home the booking is at now, as Today does; a clean is of the home it was made for.
  const about = row.subject_type === 'scheduled_guest_message' ? context.messages.get(row.subject_id!)?.booking_id : row.kind === 'message_delivery' || row.kind === 'booking_review' || row.kind === 'booking_change' ? row.subject_id : null
  const product_id = (about && context.stay(about)?.product_id) || row.product_id
  const product = product_id ? context.product(product_id) : null
  const place = product?.name ?? (row.location_id ? context.locations.get(row.location_id) ?? null : null)
  const member = row.assigned_member_id ? context.people.get(row.assigned_member_id) : null
  const assignee: TaskPerson | null = row.assigned_member_id && member ? { type: 'member', id: row.assigned_member_id, name: member.userId === viewer.principal.userId ? ct('you_08b041') : member.name, initial: initialOf(member.name), you: member.userId === viewer.principal.userId } : null
  const closedByViewer = row.closed_by_user_id !== null && row.closed_by_user_id === viewer.principal.userId
  const closerName = row.closed_by_user_id === null ? null : closedByViewer ? ct('you_08b041') : context.users.get(row.closed_by_user_id) ?? ct('task_a_former_member')
  const closer: TaskPerson | null = closerName === null ? null : { type: 'member', id: row.closed_by_user_id!, name: closerName, initial: initialOf(closedByViewer ? context.users.get(row.closed_by_user_id!) ?? closerName : closerName), you: closedByViewer }
  const conversation = (conversation_id: string | null) => conversation_id ? guestConversationPath(context.slug, conversation_id) : null
  const bookingPath = (bookingId: string) => bookingEditorPath(context.slug, bookingId)
  const who = (name: string | null) => name ? firstName(name) : service ? platformText(locale, 'cms_metadata.stay.client') : ct('guest')
  let status_line: string | null = null, title = '', when: string | null = null, detail: string | null = null, error: string | null = null, path: string | null = null
  let booking_id = row.subject_type === 'booking' ? row.subject_id : null
  let conversation_id: string | null = null
  let action: TaskView['action'] = { type: 'complete', label: 'Done' }
  let sheet: Omit<TaskView['sheet'], 'checkout' | 'checkin'> = { heading: ct('task_task'), title: '', date: null }
  let checkoutSide: TaskSheetSide | null = null, checkinSide: TaskSheetSide | null = null
  let face: TaskView['face'] = product ? 'photo' : 'compact'
  let image: string | null = product?.imageUrl ?? null
  let avatar: TaskView['avatar'] = null
  let checklist: TaskChecklist | null = null
  let workDay: string | null = null
  // What only some kinds' next step depends on.
  let unreached: string | null = null
  switch (row.kind) {
    case 'turnover': {
      const stay = context.stay(row.subject_id!)
      if (!stay || !product) throw new Error(`Turnover ${row.id} has no stay or home`)
      booking_id = stay.id
      title = jobTitle({ kind: 'turnover', title: row.title, guest: stay.guest_name, party: stay.adults + stay.children }, locale)
      const window = turnoverWindow(row, stay.check_out_date, locale)
      checkoutSide = { label: 'Checkout', time: window.start ?? tx('time_not_set'), guest: who(stay.guest_name) }
      const next = context.arrival(row.id)
      workDay = window.startDay
      const arrival = next?.check_in_date === workDay ? { guests: next.adults + next.children, check_in_date: next.check_in_date } : null
      checklist = resolveTaskChecklist(product.checklist, arrival, isOrganizationWideRole(viewer.principal.role))
      if (next) {
        const party = next.adults + next.children
        const untimed = tx('time_not_set')
        checkinSide = { label: 'Check-in', time: window.endLabel ?? (next.check_in_date === workDay ? untimed : `${calendarDay(next.check_in_date)}, ${untimed}`),
          guest: `${who(next.guest_name)} · ${platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count: party, value: party })}` }
      }
      when = window.when
      // The job as its team reads it: "Clean Ocean Avenue Studio after Parity checks out, Sun Nov 15, 11:00 AM."
      detail = turnoverDetail(window, product.name, who(stay.guest_name), locale)
      path = viewer.manage ? bookingPath(stay.id) : null
      sheet = { heading: ct('task_turnover'), title: product.name, date: window.date }
      break
    }
    case 'message_delivery': {
      if (row.subject_type === 'booking') {
        const stay = context.stay(row.subject_id!)
        if (!stay || !row.title) throw new Error(`Guest contact task ${row.id} has no stay or message`)
        conversation_id = stay.conversation_id
        const guest = stay.guest_name ? firstName(stay.guest_name) : null
        title = addEmailTitle(guest, service, locale)
        status_line = formatCalendarRange(stay.check_in_date, stay.check_out_date, locale)
        unreached = detail = plannedMessageName(row.title, locale)
        path = `${bookingPath(stay.id)}/guest`
        action = { type: 'open', label: 'Add email', path }
        sheet = { heading: ct('guest'), title: who(stay.guest_name), date: null }
        face = 'compact'
        avatar = guest ? { initial: initialOf(guest), tone: 'cool' } : null
        break
      }
      const message = context.messages.get(row.subject_id!)
      if (!message) throw new Error(`Delivery task ${row.id} has no scheduled message`)
      conversation_id = message.conversation_id
      booking_id = message.booking_id
      // Only what our own record knows: the message, and that it did not send.
      error = ct('task_message_didn_t_send', { message: message.template_title })
      detail = ct('task_send_it_yourself_from_the_conversation')
      const stay = context.stay(message.booking_id)
      // Who it was for, by first name: the sheet's short name for the subject.
      let subject = who(null)
      if (stay) {
        subject = who(stay.guest_name)
        const arrival = stay.check_in_date > today
          ? ct('arriving_value_1', { value_1: stay.check_in_date === addLocalDays(today, 1) ? tx('tomorrow') : calendarDay(stay.check_in_date) })
          : stay.check_in_date === today ? ct('arriving_value_1', { value_1: tx('today') }) : stay.check_out_date > today ? ct('task_staying_now') : ct('task_checked_out_date', { date: calendarDay(stay.check_out_date) })
        status_line = arrival
        title = tx('message_to_guest_didn_t_send', { message: message.template_title, guest: stay.guest_name ? firstName(stay.guest_name) : tx('the_guest') })
        avatar = stay.guest_name ? { initial: initialOf(stay.guest_name), tone: 'cool' } : null
        path = conversation(message.conversation_id) ?? bookingPath(message.booking_id)
        action = { type: 'open', label: message.conversation_id ? 'Open conversation' : 'Open stay', path }
      } else {
        // A consultation, class or table: its time and place, and its conversation when it has one.
        const record = context.records.get(message.booking_id)
        if (!record) throw new Error(`Delivery task ${row.id} has no booking`)
        const request = record.conversation_id ? context.requests.get(record.conversation_id) : undefined
        const guest = request?.guest_name ? firstName(request.guest_name) : request?.participant ?? null
        subject = guest ?? subject
        title = tx('message_to_guest_didn_t_send', { message: message.template_title, guest: guest ?? tx(service ? 'the_client' : 'the_guest') })
        avatar = guest ? { initial: initialOf(guest), tone: 'cool' } : null
        status_line = `${day(record.starts_at)}, ${time(record.starts_at)}`
        path = conversation(message.conversation_id)
        action = path ? { type: 'open', label: 'Open conversation', path } : { type: 'complete', label: 'Done' }
      }
      sheet = { heading: ct('message'), title: subject, date: null }
      face = 'compact'
      break
    }
    case 'booking_review': {
      const record = context.records.get(row.subject_id!)
      const request = record?.conversation_id ? context.requests.get(record.conversation_id) : undefined
      if (!record?.conversation_id || !request) throw new Error(`Review task ${row.id} has no booking conversation`)
      conversation_id = record.conversation_id
      const nights = record.unit === 'nights'
      title = tx('group_wants_to_book', { group: group(request.guest_name, request.participant, record.party_size) })
      status_line = ct('task_waiting_for_your_approval')
      const checkin = nights ? bookingDay(record.starts_at, record.timezone) : null
      const checkout = nights ? bookingDay(record.ends_at, record.timezone) : null
      detail = checkin && checkout ? `${calendarDay(checkin)} – ${calendarDay(checkout)}` : `${day(record.starts_at)}, ${time(record.starts_at)}`
      path = bookingPath(record.id)
      action = { type: 'open', label: 'Review', path }
      sheet = { heading: ct(nights ? 'task_stay_request' : record.product_kind === 'service' ? 'task_consultation_request' : 'task_booking_request'), title: request.guest_name ? firstName(request.guest_name) : request.participant ?? who(null), date: checkin ? calendarDay(checkin) : day(record.starts_at) }
      face = 'compact'
      avatar = request.guest_name ?? request.participant ? { initial: initialOf(request.guest_name ?? request.participant!), tone: 'warm' } : null
      break
    }
    case 'booking_change': {
      const stay = context.stay(row.subject_id!)
      const record = stay ? null : context.records.get(row.subject_id!)
      conversation_id = stay?.conversation_id ?? record?.conversation_id ?? null
      const request = conversation_id ? context.requests.get(conversation_id) : undefined
      if (!conversation_id || !request) throw new Error(`Change task ${row.id} has no booking conversation`)
      booking_id = stay?.id ?? (record ? row.subject_id : null)
      title = changeTitle(asking(request.guest_name, request.participant, stay ? stay.adults + stay.children : record!.party_size), { proposed: row.starts_at !== null, service, nights: stay !== null }, locale)
      status_line = changeStatus(changeProposal(row.starts_at, now), service, locale)
      detail = record ? `${day(record.starts_at)}, ${time(record.starts_at)}` : `${calendarDay(stay!.check_in_date)} – ${calendarDay(stay!.check_out_date)}`
      path = booking_id ? bookingPath(booking_id) : null
      // A change closes when it is answered or proposed again.
      action = { type: 'open', label: 'Review', path: path! }
      sheet = { heading: ct('change'), title: request.guest_name ? firstName(request.guest_name) : request.participant ?? who(null), date: null }
      face = 'compact'
      avatar = request.guest_name ?? request.participant ? { initial: initialOf(request.guest_name ?? request.participant!), tone: 'cool' } : null
      break
    }
    case 'maintenance': {
      // The guest's words are context: a job whose report left with its conversation is still the job.
      const report = row.subject_type === 'message' ? context.reports.get(row.subject_id!) : undefined
      title = row.title!
      status_line = platformText(locale, 'cms_metadata.registry.maintenance_17ccfa')
      // What the guest said, by first name: the job's people read it without the guest's conversation.
      if (report?.body) {
        const words = report.body.length > REPORT_QUOTE_MAX ? `${report.body.slice(0, REPORT_QUOTE_MAX - 1).trimEnd()}…` : report.body
        detail = ct('task_name_wrote_words', { name: report.guest_name ? firstName(report.guest_name) : report.participant ?? capital(tx(service ? 'the_client' : 'the_guest')), words })
      }
      // The guest's conversation opens for the people who manage the business.
      conversation_id = viewer.manage && report ? report.conversation_id : null
      path = conversation(conversation_id)
      sheet = { heading: platformText(locale, 'cms_metadata.registry.maintenance_17ccfa'), title, date: row.due_at ? day(row.due_at) : null }
      break
    }
    case 'order_fulfillment': {
      // Shopify's unfulfilled order: what to send, to whom, by when, and the buyer's conversation.
      const order = context.orders.get(row.subject_id!)
      if (!order) throw new Error(`Order task ${row.id} has no order`)
      const shipping = order.delivery_method === 'shipping'
      const buyer = order.guest_name ? firstName(order.guest_name) : tx('the_buyer')
      title = shipping ? tx('ship_order_number_to_buyer', { number: order.number, buyer }) : tx('order_number_for_pickup_by_buyer', { number: order.number, buyer })
      status_line = shipping ? order.country ? ct('task_ship_to_country', { country: order.country }) : ct('ship_to') : ct('pickup')
      detail = order.items
      when = shipping && row.due_at ? tx('ship_by_date', { date: day(row.due_at) }) : null
      conversation_id = order.conversation_id
      path = conversation(conversation_id)
      action = path ? { type: 'open', label: shipping ? 'Ship' : 'Collected', path } : null
      sheet = { heading: ct('task_order'), title: platformText(locale, 'order.number', { number: order.number }), date: row.due_at ? day(row.due_at) : null }
      const picture = order.first_product_id ? context.product(order.first_product_id) : null
      face = picture ? 'photo' : 'compact'
      image = picture?.imageUrl ?? null
      break
    }
    case 'custom':
      title = row.title!
      detail = row.notes
      sheet = { heading: ct('task_task'), title, date: row.due_at ? day(row.due_at) : null }
      face = 'compact'
      break
  }
  // Its next guests have arrived: the clean can still be closed late, but it is no longer today's work.
  if (row.kind === 'turnover' && row.status === 'open' && row.due_at !== null && row.due_at <= now.toISOString()) status_line = ct('task_not_marked_done')
  // Carryover names a clean's checkout day or the due day of other work.
  workDay ??= (PERSON_WORK.has(row.kind) || row.kind === 'order_fulfillment') && row.due_at !== null ? localDateAt(new Date(row.due_at), zone) : null
  const carryover = row.status === 'open' && workDay !== null && workDay < today
    ? row.kind === 'turnover' ? turnoverCarryover(row.due_at, now, calendarDay(workDay), locale) : { late: true, label: tx('overdue_since_date', { date: calendarDay(workDay) }) }
    : null
  if (row.status !== 'open') {
    face = 'compact'
    when = null
    error = null
    const status = ct(taskStatusLabelKey(row))
    // A time alone is read against the day beside it, so a task closed on a later day than its own says the day it closed.
    const closedDay = localDateAt(new Date(row.closed_at!), zone)
    status_line = closedDay === today && (workDay === null || workDay === closedDay) ? ct('task_status_at_time', { status, time: viewerClock(viewer.principal.event, locale)(row.closed_at!, zone) }) : ct('task_status_on_date', { status, date: day(row.closed_at!) })
    detail = null
  }
  // A clean offered to the home's cleaners is held by its host until one of them accepts it.
  const offered = row.kind === 'turnover' && row.status === 'open' && Boolean(row.claim_role) && !row.accepted_member_id
  const available = context.claimable.has(row.id) && (offered || (!viewer.manage && row.assigned_member_id === null))
  if (available) {
    status_line = null
    if (!assignee?.you) detail = null
    action = null
  }
  const mine = assignee?.you ?? false
  const reachable = viewer.manage || mine || PERSON_WORK.has(row.kind) || row.kind === 'booking_change'
  const personClosed = (row.status === 'done' || row.status === 'skipped') && row.closed_by_user_id !== null
  const confirmed = confirmedTurnover(row)
  const awaitingPost = Boolean(row.awaiting_first_post) && !available
  const host_held = context.hostHeld.has(row.id)
  const closePending = awaitingPost && closeRequiresAssignmentPost(row, viewer, host_held)
  const confirmation: TaskView['confirmation'] = row.kind !== 'turnover' || row.status !== 'open' ? null : {
    state: confirmed || host_held ? 'confirmed' : offered ? 'offered' : 'not_confirmed',
    label: host_held ? ct('assigned_to_value_1', { value_1: member ? firstName(member.name) : ct('task_a_former_member') }) : confirmed ? assignee?.you ? ct('task_confirmed_by_you') : ct('task_confirmed_by_name', { name: member ? firstName(member.name) : ct('task_a_former_member') }) : offered ? ct('task_offered_to_the_home_s_cleaners') : ct('not_confirmed_yet'),
    declined: context.declines.get(row.id) ?? [],
  }
  const can = {
    accept: row.kind === 'turnover' && row.status === 'open' && !awaitingPost && !confirmed && !host_held && (offered ? available : mine),
    decline: row.kind === 'turnover' && row.status === 'open' && !awaitingPost && mine && !offered && !host_held,
    complete: row.status === 'open' && action?.type === 'complete' && reachable && !closePending,
    skip: row.status === 'open' && reachable && !available && !closePending,
    reopen: personClosed && (viewer.manage || row.closed_by_user_id === viewer.principal.userId),
    assign: viewer.manage && row.status === 'open',
    edit: viewer.manage && row.status === 'open',
  }
  const person = member ? { name: member.name, you: mine } : null
  const facts = { manage: viewer.manage, assignee: person, service }
  const step = (): TaskNextStep => {
    switch (row.kind) {
      case 'turnover': return taskNextStep({ ...facts, kind: row.kind, claimable: available, offered, confirmed, host_held, conversation: false }, locale)
      case 'custom': return taskNextStep({ ...facts, kind: row.kind, claimable: available, closable: can.complete, notes: row.notes }, locale)
      case 'maintenance': return taskNextStep({ ...facts, kind: row.kind, notes: row.notes }, locale)
      case 'booking_review': return taskNextStep({ ...facts, kind: row.kind }, locale)
      case 'booking_change': return taskNextStep({ ...facts, kind: row.kind, proposal: changeProposal(row.starts_at, now) }, locale)
      case 'message_delivery': return taskNextStep({ ...facts, kind: row.kind, unreached, conversation: conversation_id !== null }, locale)
      case 'order_fulfillment': return taskNextStep({ ...facts, kind: row.kind }, locale)
    }
  }
  // What the action does not say: a clean the reader accepted, a repair's kind, how an order goes, and whose the rest is.
  const standing = row.kind === 'turnover' ? confirmed && !host_held && mine && confirmation ? confirmation.label : null
    : row.kind === 'maintenance' ? status_line
      : row.kind === 'custom' ? null
        : [row.kind === 'order_fulfillment' ? status_line : null, person && !mine ? ct('assigned_to_value_1', { value_1: firstName(person.name) }) : null].filter(Boolean).join(' · ') || null
  const card = row.status === 'open' ? { ...step(), state: standing } : null
  if (row.status !== 'open') action = can.reopen ? { type: 'reopen', label: row.status === 'done' ? 'Undo Done' : 'Undo' } : null
  else if (action?.type === 'complete' && !can.complete) action = null
  const authored = context.outcomes.get(row.id)
  const outcome = row.closed_at === null ? null : { note: authored?.note ?? null, photos: authored?.photos ?? [], closed_at: row.closed_at, closed_by: closerName }
  const view: TaskView = {
    id: row.id, kind: row.kind, status: row.status, version: row.version,
    face, tag: row.status !== 'open' ? null : row.kind === 'turnover' ? 'Turnover' : row.kind === 'maintenance' ? 'Maintenance' : row.kind === 'order_fulfillment' ? 'Order' : null, avatar,
    image_url: image, status_line, title, place, when, overdue: carryover?.label ?? null, detail, card, error, note: outcome?.note ? `“${outcome.note}”` : null,
    person: row.status === 'open' ? assignee : closer, assignee, action, sheet: { ...sheet, checkout: checkoutSide, checkin: checkinSide },
    ...(available ? { claim: { label: 'Claim', path: taskUpdatePath(row.organization_id, row.id), version: row.version } } : {}),
    starts_at: row.starts_at, due_at: row.due_at, timezone: zone, notes: available && !mine ? null : row.notes,
    outcome, checklist: row.status === 'open' ? checklist : null, confirmation,
    path, product_id: row.product_id, location_id: row.location_id, booking_id, conversation_id, can,
    dismiss: can.skip ? { label: PERSON_WORK.has(row.kind) ? 'Skip' : 'Dismiss' } : null,
  }
  return { view, late: carryover?.late ?? false }
}

// ---------------------------------------------------------------------------
// Reads.
// ---------------------------------------------------------------------------

export interface TaskListQuery {
  range: 'today' | 'upcoming' | 'history'; assignee: string; location_id?: string; status?: TaskStatus
  /** A single task kind or a comma-separated list, in URL order. */
  kind?: string
  q?: string
  after?: string
}

const STATUSES: readonly TaskStatus[] = ['open', 'done', 'skipped', 'cancelled']
const TASK_HISTORY_PAGE_SIZE = 25

function taskHistoryCursor(cursor: string): [string, string] {
  const delimiter = cursor.indexOf('|')
  const closedAt = cursor.slice(0, delimiter), id = cursor.slice(delimiter + 1)
  if (delimiter < 0 || !isValidInstant(closedAt) || new Date(closedAt).toISOString() !== closedAt || !id) {
    fail(400, 'INVALID_TASK_QUERY', 'Choose a valid task history cursor', 'after')
  }
  return [closedAt, id]
}

export function parseTaskListQuery(query: Record<string, unknown>, defaults: Partial<TaskListQuery> = {}): TaskListQuery {
  const read = (key: string) => typeof query[key] === 'string' && query[key] !== '' ? String(query[key]) : undefined
  const range = read('range') ?? defaults.range ?? 'today'
  if (range !== 'today' && range !== 'upcoming' && range !== 'history') fail(400, 'INVALID_TASK_QUERY', 'range must be today, upcoming or history', 'range')
  const after = range === 'history' ? read('after') : undefined
  if (after) taskHistoryCursor(after)
  const status = read('status')
  if (status !== undefined && !STATUSES.includes(status as TaskStatus)) fail(400, 'INVALID_TASK_QUERY', 'status must be open, done, skipped or cancelled', 'status')
  const kinds = read('kind')?.split(',').map(kind => kind.trim())
  if ((query.kind !== undefined && typeof query.kind !== 'string') || kinds?.some(kind => !(TASK_KINDS as readonly string[]).includes(kind))) {
    fail(400, 'INVALID_TASK_QUERY', `kind must contain only ${TASK_KINDS.join(', ')}`, 'kind')
  }
  const q = read('q')?.trim()
  return { range, assignee: read('assignee') ?? defaults.assignee ?? 'all', location_id: read('location_id'), status: status as TaskStatus | undefined, kind: kinds?.join(','), ...(q ? { q } : {}), ...(after ? { after } : {}) }
}

/** Work a person does and closes themselves: they Skip it, and say what they found when they finish. Everything else is Dismissed. */
const PERSON_WORK: ReadonlySet<TaskKind> = new Set(['turnover', 'custom', 'maintenance'])
export function taskStatusLabelKey(task: Pick<TaskRow, 'kind' | 'status'>) {
  return task.status === 'skipped' && !PERSON_WORK.has(task.kind) ? 'dismissed' : task.status
}
/** Today's open work in the owner's order: overdue work, failed deliveries, turnovers, then everything else. */
const TODAY_ORDER: Record<TaskKind, number> = { message_delivery: 0, turnover: 1, maintenance: 1, booking_review: 2, booking_change: 2, custom: 3, order_fulfillment: 2 }

/** Notes shown on both Today and Full Tasks cards belong to the viewer's open work. */
const taskCardNotesSql = (member: string) => `CASE WHEN t.status = 'open' AND t.kind IN ('custom', 'maintenance') AND t.assigned_member_id = ${member} THEN t.notes END`

function taskSearch(q: string, locale: string) {
  const name = "json_extract(r.payload_json, '$.guest.name')"
  const [nameMarker, countMarker] = TURNOVER_TITLE_MARKERS
  const template = `json_extract(?, '$[' || ${turnoverTitleFormSql('first_name', 'b.party_size')} || ']')`
  const turnoverTitle = `(SELECT replace(replace(${template}, '${countMarker}', b.party_size), '${nameMarker}', COALESCE(first_name, ''))
    FROM (SELECT ${guestFirstNameSql(name)} AS first_name) WHERE r.id IS NOT NULL)`
  const guest = `CASE
    WHEN ${guestConversationSql('r')} AND (
      ${conversationMemberSql('r', 'm.userId')}
      OR (b.id IS NOT NULL AND NOT ${AIRBNB_SUPPORT_CONVERSATION_SQL('r')} AND ${conversationBookingDetailsSql('b', 'm.id', 'm.role')})
    ) THEN ${name}
    WHEN t.kind <> 'maintenance' OR (t.status = 'open' AND report.body <> '') THEN ${guestFirstNameSql(name)}
    END`
  const fields = {
    title: `CASE WHEN t.kind = 'turnover' THEN ${turnoverTitle} ELSE t.title END`,
    notes: taskCardNotesSql('m.id'),
    template_title: 'message.template_title',
    order_number: 'CAST(o.number AS TEXT)',
    place_name: 'COALESCE(home.internal_name, p.name, place.title)',
    guest_name: guest,
    participant_name: `CASE WHEN ${name} IS NULL AND (t.kind IN ('booking_review', 'booking_change')
      OR (t.kind = 'message_delivery' AND b.product_session_id IS NOT NULL)
      OR (t.kind = 'maintenance' AND t.status = 'open' AND report.body <> ''))
      THEN json_extract(r.payload_json, '$.participant.title') END`,
    assignee_name: 'assignee.name',
  }
  const match = searchFieldsMatchSql(q, Object.keys(fields))
  if (!match) return null
  return { ...match, titleForms: JSON.stringify(turnoverTitleForms(locale).map(form => form.title)),
    columns: Object.entries(fields).map(([column, value]) => `${value} AS ${column}`).join(', '), joins: `
    LEFT JOIN scheduled_guest_messages message ON t.subject_type = 'scheduled_guest_message' AND message.organization_id = t.organization_id AND message.id = t.subject_id
    LEFT JOIN bookings b ON b.organization_id = t.organization_id AND b.id = COALESCE(${jobBookingIdSql('t')}, message.booking_id)
    LEFT JOIN messages report ON t.subject_type = 'message' AND report.organization_id = t.organization_id AND report.id = t.subject_id
    LEFT JOIN orders o ON t.subject_type = 'order' AND o.organization_id = t.organization_id AND o.id = t.subject_id
    LEFT JOIN conversations r ON r.organization_id = t.organization_id AND r.id = COALESCE(report.conversation_id, o.conversation_id,
      (SELECT booking_thread.id FROM conversations booking_thread
        WHERE booking_thread.organization_id = t.organization_id AND booking_thread.booking_id = b.id AND booking_thread.kind = 'booking'))
    LEFT JOIN products p ON p.organization_id = t.organization_id AND p.id = COALESCE(
      CASE WHEN t.kind IN ('booking_review', 'booking_change', 'message_delivery') AND b.product_session_id IS NULL AND r.id IS NOT NULL THEN b.product_id END, t.product_id)
    LEFT JOIN product_stay_configs home ON home.organization_id = p.organization_id AND home.product_id = p.id
    LEFT JOIN business_locations place ON t.kind <> 'turnover' AND place.organization_id = t.organization_id AND place.id = t.location_id
    LEFT JOIN member assigned ON assigned.organizationId = t.organization_id AND assigned.id = t.assigned_member_id
    LEFT JOIN user assignee ON assignee.id = assigned.userId` }
}

/** Today and Upcoming show the work ahead. History shows persisted task closures in reverse order. */
export async function listTasks(db: DbClient, viewer: TaskViewer, query: TaskListQuery, now = new Date()): Promise<{ sections: TaskSection[]; resolved_at: string; next_cursor?: string | null }> {
  const plan = prepareTaskList(query, now)
  const member = membershipByIdQuery(viewer.principal.organizationId, viewer.principal.userId)
  return plan.read(await executeBatch(db, plan.queries.map(statement => withViewer(member, statement)), { operation: 'List tasks' }), viewer)
}

/** The IDs selected by Tasks, including its search and member scope. */
export function taskListIdsQuery(query: TaskListQuery, now: Date, locale: string, agenda?: { wideFrom: string; wideTo: string }) {
  const history = query.range === 'history'
  const filters: string[] = []
  const params: unknown[] = []
  if (query.assignee === 'me') filters.push(`t.assigned_member_id = ${BATCH_VIEWER.member}`)
  else if (query.assignee !== 'all') { filters.push('t.assigned_member_id = ?'); params.push(query.assignee) }
  if (query.location_id) { filters.push('t.location_id = ?'); params.push(query.location_id) }
  if (query.kind) { filters.push('t.kind IN (SELECT value FROM json_each(?))'); params.push(d1JsonStringSet(query.kind.split(','))) }
  const closedSince = new Date(now.getTime() - 2 * 86_400_000).toISOString()
  const open = `t.status = 'open' AND NOT ${lapsedTurnoverSql('t', '?')}`
  const statusSql = agenda ? open : query.status ? 't.status = ?' : history ? "t.status IN ('done', 'skipped', 'cancelled')"
    : `((${open}) OR (? = 'today' AND t.status IN ('done', 'skipped') AND t.closed_at >= ?))`
  const statusParams = agenda ? [now.toISOString()] : query.status ? [query.status] : history ? [] : [now.toISOString(), query.range, closedSince]
  if (agenda) {
    // Today includes overdue and undated work. Upcoming has a lower bound as well.
    if (query.range === 'upcoming') { filters.push(`${WORK_AT_SQL} BETWEEN ? AND ?`); params.push(agenda.wideFrom, agenda.wideTo) }
    else { filters.push(`COALESCE(${WORK_AT_SQL}, '') <= ?`); params.push(agenda.wideTo) }
  }
  if (history) {
    filters.push('t.closed_at IS NOT NULL')
    if (query.after) {
      filters.push('(t.closed_at, t.id) < (?, ?)')
      params.push(...taskHistoryCursor(query.after))
    }
  }
  const search = query.q ? taskSearch(query.q, locale) : null
  const access = `WITH task_access AS MATERIALIZED (
      SELECT organization_id, member_id AS id, user_id AS userId,
        ${roleMatchesSql('role', rolesAllowing({ task: ['assign'] }))} AS can_assign,
        ${roleMatchesSql('role', ['maintenance'])} AS maintenance,
        ${roleMatchesSql('role', assignedOperationsRoles)} AS assigned_operations,
        role, ${roleMatchesSql('role', claimRoles)} AS can_claim, ',' || replace(role, ' ', '') || ',' AS claim_roles
      FROM viewer
    )`
  const candidates = `SELECT t.id${search ? `, t.closed_at, ${search.columns}` : ''}
    FROM task_access m CROSS JOIN tasks t ON t.organization_id = m.organization_id${search?.joins ?? ''}
    WHERE t.kind IN (SELECT value FROM json_each('${SUPPORTED_TASK_KINDS}'))
      AND ${taskMemberScopeSql('t', 'm.can_assign', 'm.maintenance', 'm.assigned_operations', claimAudienceSql('t', 'm.id', 'm.role', 'm.can_claim', 'm.claim_roles'), 'm.role')}
      AND ${statusSql}${filters.map(sql => ` AND ${sql}`).join('')}`
  // Stop D1 from expanding guest visibility checks into the Unicode folding expression.
  const selection = search
    ? `${access}, task_search AS MATERIALIZED (${candidates}) SELECT t.id FROM task_search t WHERE ${search.sql}`
    : `${access} ${candidates}`
  return {
    query: `${selection}${history ? ' ORDER BY t.closed_at DESC, t.id DESC LIMIT ?' : ''}`,
    params: [...search ? [search.titleForms] : [], ...statusParams, ...params, ...search?.params ?? [], ...history ? [TASK_HISTORY_PAGE_SIZE + 1] : []],
  }
}

/** Task cards can be included in the screen's authorization and data batch. */
export function prepareTaskList(query: TaskListQuery, now = new Date(), locale = 'en') {
  const listed = taskListIdsQuery(query, now, locale)
  const context = taskContextQueries({ sql: BATCH_VIEWER.organization }, { sql: listed.query, params: listed.params }, { sql: BATCH_VIEWER.user }, {
    query: `SELECT ${tableColumnsSql(tasks, 't')}, COALESCE(s.actual_check_out_date, s.ends_at) AS checkout_at, s.timezone AS checkout_timezone,
        ${awaitingTurnoverPostSql} AS awaiting_first_post
      FROM ${listedTasksOf('context')} t
      LEFT JOIN bookings s ON t.kind = 'turnover' AND t.starts_at IS NULL AND s.organization_id = t.organization_id AND s.id = t.subject_id`,
    order: query.range === 'history' ? 'closed_at DESC, id DESC' : 'COALESCE(starts_at, due_at, created_at), id',
  })
  return { queries: context.queries, read: (rows: D1Result[], viewer: TaskViewer) => presentTaskList(context.read(rows), viewer, query, now, locale) }
}

const awaitingTurnoverPostSql = `CASE WHEN t.status = 'open' AND t.kind = 'turnover' AND t.assigned_member_id = ${BATCH_VIEWER.member}
  THEN NOT EXISTS (${jobConversationSql('t', { booking: jobBookingIdSql('t'), user: BATCH_VIEWER.user, requireCurrentPost: true, existsOnly: true })}) END`

/** One task in the viewer's authorization and data batch, scoped as the list is. */
export function prepareTask(taskId: string, { view = 'screen', now = new Date(), locale = 'en' }: { view?: 'screen' | 'edit' | 'json'; now?: Date; locale?: string } = {}) {
  const listed = { sql: `SELECT t.* FROM tasks t WHERE t.organization_id = ${BATCH_VIEWER.organization} AND t.id = ?
    AND ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['read'] }))}
    AND ${taskScopeSql('t', () => ({ ...BATCH_VIEWER, organizationWide: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['assign'] })) }))}`, params: [taskId] }
  const context = taskContextQueries({ sql: BATCH_VIEWER.organization }, listed, { sql: BATCH_VIEWER.user })
  const currentPost = { booking: jobBookingIdSql('t'), user: BATCH_VIEWER.user, requireCurrentPost: true }
  const queries = [{
    query: view === 'screen' ? `SELECT t.*,
      CASE WHEN t.status = 'open' AND t.kind IN ('turnover', 'maintenance') AND t.assigned_member_id IS NOT NULL
        THEN CASE
          WHEN t.assigned_member_id = ${BATCH_VIEWER.member} THEN t.outcome_conversation_id IS NULL
          WHEN ${roleMatchesSql(BATCH_VIEWER.role!, workspaceManagementRoles)} THEN NOT EXISTS (${jobConversationSql('t', {
            booking: jobBookingIdSql('t'),
            user: '(SELECT userId FROM member WHERE organizationId = t.organization_id AND id = t.assigned_member_id)',
            requireCurrentPost: true,
          })})
        END END AS awaiting_first_post
      FROM (SELECT t.*, CASE WHEN t.status = 'open'
        THEN (${jobConversationSql('t', currentPost)})
        WHEN t.closed_at IS NOT NULL THEN (
          SELECT c.id FROM messages m JOIN conversations c ON c.organization_id = m.organization_id AND c.id = m.conversation_id
          WHERE m.organization_id = t.organization_id AND m.dedupe_key = 'task-closed:' || t.id || ':' || t.version
            AND ${conversationMemberSql('c', BATCH_VIEWER.user, 'team')}
        ) END AS outcome_conversation_id
        FROM (${listed.sql}) t) t` : view === 'json' ? `SELECT t.*, ${awaitingTurnoverPostSql} AS awaiting_first_post FROM (${listed.sql}) t` : listed.sql,
    params: listed.params,
  }, ...context.queries]
  return {
    queries,
    jobConversation: ([read]: D1Result[]) => {
      const row = read!.results[0] as { outcome_conversation_id?: string | null; awaiting_first_post?: number | null }
      return { outcomeConversationId: row.outcome_conversation_id ?? null, awaitingFirstPost: Boolean(row.awaiting_first_post) }
    },
    read: async ([read, ...rows]: D1Result[], viewer: TaskViewer): Promise<TaskView> => {
      const related = context.read(rows)
      const row = read!.results[0] as TaskPresentationRow | undefined
      if (!row) fail(404, 'TASK_NOT_FOUND', 'Task not found')
      return present(row, viewer, await taskContext(viewer.principal.env, viewer.principal.organizationId, [row], related), now, locale).view
    },
  }
}

async function presentTaskList([read, ...related]: D1Result[], viewer: TaskViewer, query: TaskListQuery, now: Date, locale: string): Promise<{ sections: TaskSection[]; resolved_at: string; next_cursor?: string | null }> {
  const organizationId = viewer.principal.organizationId
  if (query.assignee !== 'all' && query.assignee !== 'me' && !viewer.manage && query.assignee !== viewer.memberId) fail(403, 'TASK_SCOPE_DENIED', 'You can list your own tasks only', 'assignee')
  const rows = read!.results as Array<TaskPresentationRow & { checkout_at: string | null; checkout_timezone: string | null }>
  const resolved_at = now.toISOString()
  if (query.range === 'history') {
    if (!rows.length) return { resolved_at, sections: [], next_cursor: null }
    const page = rows.slice(0, TASK_HISTORY_PAGE_SIZE)
    const context = await taskContext(viewer.principal.env, organizationId, page, related)
    const last = page.at(-1)!
    return {
      resolved_at,
      sections: [{ id: 'history', title: null, subtitle: null, tasks: page.map(row => present(row, viewer, context, now, locale).view) }],
      next_cursor: rows.length > page.length ? `${last.closed_at!}|${last.id}` : null,
    }
  }
  const today = (row: TaskRow) => localDateAt(now, row.timezone)
  const dayOf = (instant: string | null, row: TaskRow) => instant === null ? null : localDateAt(new Date(instant), row.timezone)
  const startsOn = (row: typeof rows[number]) => {
    if (row.kind !== 'turnover') return dayOf(row.starts_at, row)
    return turnoverStartDay(row, row.checkout_at !== null && row.checkout_timezone !== null ? bookingDay(row.checkout_at, row.checkout_timezone) : null)
  }
  const isToday = (row: typeof rows[number]) => {
    if (row.status !== 'open') return dayOf(row.closed_at, row) === today(row)
    const start = startsOn(row), due = dayOf(row.due_at, row)
    if (start === null && due === null) return true
    return (start !== null && start <= today(row)) || (due !== null && due <= today(row))
  }
  const shown = rows.filter(row => query.range === 'today' ? isToday(row) : row.status === 'open' && !isToday(row))
  if (!shown.length) return { resolved_at: now.toISOString(), sections: [] }
  const context = await taskContext(viewer.principal.env, organizationId, rows, related)
  const views = shown.map(row => ({ row, ...present(row, viewer, context, now, locale) }))
  if (query.range === 'today') {
    const open = views.filter(item => item.row.status === 'open').sort((a, b) => Number(b.late) - Number(a.late) || TODAY_ORDER[a.row.kind] - TODAY_ORDER[b.row.kind]).map(item => item.view)
    const closed = views.filter(item => item.row.status !== 'open').sort((a, b) => b.row.closed_at!.localeCompare(a.row.closed_at!)).map(item => item.view)
    return { resolved_at, sections: [
      ...(open.length ? [{ id: 'open', title: null, subtitle: null, tasks: open }] : []),
      ...(closed.length ? [{ id: 'done', title: 'Done', subtitle: null, tasks: closed }] : []),
    ] }
  }
  const byDay = new Map<string, TaskSection>()
  for (const { row, view } of views) {
    const date = startsOn(row) ?? dayOf(row.due_at, row)!
    const tomorrow = date === addLocalDays(today(row), 1)
    const section = byDay.get(date) ?? {
      id: date,
      title: tomorrow ? 'Tomorrow' : formatCalendarDate(date, 'en', { weekday: 'long' }),
      subtitle: formatCalendarDate(date, 'en', tomorrow ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' }),
      tasks: [],
    }
    section.tasks.push(view)
    byDay.set(date, section)
  }
  return { resolved_at, sections: [...byDay.values()].sort((a, b) => a.id.localeCompare(b.id)) }
}

/** An open task as Today reads it: what it is about, who has it, and the conversation it is done in. */
export interface OpenWorkRow {
  id: string; kind: TaskKind; version: number; subject_type: TaskRow['subject_type']
  product_id: string | null; location_id: string | null; title: string | null; timezone: string; starts_at: string | null; due_at: string | null
  claim_role: string | null; notes: string | null; assigned_member_id: string | null; accepted_member_id: string | null; assignee_name: string | null; assigned_to_viewer: number
  can_claim: number
  /** 1 when it is this viewer's to do (`viewerDoesSql`). */
  viewer_does: number
  /** When it falls (`WORK_AT_SQL`): an instant, a bare day, or null for work that is today's from the moment it opens. */
  work_at: string | null
  host_held: number
  show_cleaning_assignment: number | null
  /** Who added a task by hand; 1 when it was the viewer. */
  creator_name: string | null; created_by_viewer: number
  booking_id: string | null; booking_starts_at: string | null; booking_ends_at: string | null; booking_timezone: string | null; booking_unit: 'slot' | 'nights' | null
  party_size: number | null; guest_name: string | null
  /** The guest's account picture, for a card about them. */
  guest_image_url: string | null; product_kind: ProductKind | null; product_name: string | null; location_title: string | null
  guest_conversation_id: string | null; viewer_seated: number; viewer_can_read_booking: number
  /** The team conversation this job was posted in, when the viewer sits in it. */
  team_conversation_id: string | null
  /** A failed message's template title. */
  message_title: string | null
  /** An order waiting to be sent or collected: its number, conversation, how it goes and who bought it. */
  order_number: number | null; order_conversation_id: string | null; order_delivery_method: 'shipping' | 'pickup' | null; order_guest_name: string | null
}

/**
 * The viewer's open work that Today shows beside its bookings, as one statement:
 * jobs (a turnover, a home to get ready, a repair),
 * a message that did not send, a guest nothing can reach, a change waiting on the business and a task
 * someone added, starting or due on or before `to` (an untimed turnover by its
 * checkout, an untimed make-ready by the arrival; a message, a change or an
 * undated task whenever), and the requests the viewer may answer, each drawn
 * from its pending booking.
 */
/** A request whose dates have passed can no longer be answered. A stay ends on a bare day, a visit at an instant. */
const answerableReviewSql = (t: string, now: string) => `(${t}.kind <> 'booking_review' OR EXISTS (SELECT 1 FROM bookings b
  WHERE b.organization_id = ${t}.organization_id AND b.id = ${t}.subject_id AND b.ends_at >= substr(${now}, 1, length(b.ends_at))))`

/**
 * The work a guest's conversation `c` owes its business, as `[kind, starts_at]` of the oldest open task about its booking or order that `visible` lets
 * its viewer see, as Airbnb's Priority. It reads `now` from a `clock` CTE. A request past its dates is not owed, nor a change the business
 * proposed, which waits on its guest until it expires. A class date's conversation owes none: no work is about a class date.
 */
export const owedTaskSql = (c: string, visible: string) => `CASE WHEN ${c}.kind NOT IN ('team', 'session') THEN (SELECT json_array(t.kind, t.starts_at) FROM tasks t
  WHERE t.subject_type = CASE WHEN ${c}.booking_id IS NOT NULL THEN 'booking' ELSE 'order' END
    AND t.subject_id = COALESCE(${c}.booking_id, (SELECT ord.id FROM orders ord WHERE ord.organization_id = ${c}.organization_id AND ord.conversation_id = ${c}.id))
    AND t.organization_id = ${c}.organization_id AND t.status = 'open' AND t.kind IN (${PRIORITY_TASK_KINDS.map(kind => `'${kind}'`).join(', ')})
    AND ${answerableReviewSql('t', '(SELECT now FROM clock)')}
    AND (t.kind <> 'booking_change' OR t.starts_at IS NULL)
    AND ${visible}
  ORDER BY COALESCE(t.due_at, t.starts_at, t.created_at), t.id LIMIT 1) END`

/** The clock `owedTaskSql` reads, ahead of `statement`. */
export const withClock = (now: Date, statement: BatchQuery): BatchQuery => withCte('clock', { query: 'SELECT ? AS now', params: [now.toISOString()] }, statement)

/** The viewer terms open work is read by; `join` as ViewerTerms describes it. */
type WorkViewer = ViewerTerms & { role: string }

const openTaskSql = (viewer: WorkViewer) => `t.organization_id = ${viewer.organization} AND t.status = 'open'`

/** What a booking still has to pay is read only by the people who manage the business, as its payments are. */
const paymentWorkScopeSql = (viewer: WorkViewer) => `t.kind = '${PAYMENT_TASK_KIND}' AND ${roleMatchesSql(viewer.role, workspaceManagementRoles)}`

/** The other kinds a viewer reads as work, for `now` bound twice. */
const nonPaymentWorkScopeSql = (viewer: WorkViewer) => `t.kind IN ('turnover', 'message_delivery', 'booking_change', 'booking_review', 'custom', 'maintenance', 'order_fulfillment')
          -- A turnover whose next guests have arrived is no longer open work (Not marked done).
          AND NOT ${lapsedTurnoverSql('t', '?')}
          AND ${answerableReviewSql('t', '?')}
          AND ${taskScopeSql('t', () => viewer)}`

/** Whether open work is the viewer's to do, so Today gives it a card of its own: theirs, theirs to take, or nobody's for a manager. Another person's job is not. */
const viewerDoesSql = (viewer: WorkViewer, t = 't', canClaim = claimAudienceSql(t, viewer.member, viewer.role)) => `CASE ${t}.kind
  WHEN 'turnover' THEN ${t}.assigned_member_id IS ${viewer.member} OR (${t}.claim_role IS NOT NULL AND (${t}.accepted_member_id IS NULL OR ${t}.accepted_member_id IS NOT ${t}.assigned_member_id) AND ${canClaim})
  WHEN 'custom' THEN ${t}.assigned_member_id IS ${viewer.member} OR (${t}.assigned_member_id IS NULL AND (${viewer.organizationWide} = 1 OR ${t}.claim_role IS NOT NULL))
  WHEN 'maintenance' THEN ${t}.assigned_member_id IS ${viewer.member} OR ${viewer.organizationWide} = 1
  WHEN 'order_fulfillment' THEN ${t}.assigned_member_id IS ${viewer.member} OR ${viewer.organizationWide} = 1
  WHEN 'booking_review' THEN ${viewer.organizationWide} = 1 OR EXISTS (SELECT 1 FROM bookings b WHERE b.organization_id = ${t}.organization_id AND b.id = ${t}.subject_id
    AND ${bookingListingScopeSql('b.organization_id', 'b.product_id', viewer.member, viewer.role, 'update', 'b')})
  ELSE 1 END`

/** When open work falls. An untimed clean still starts on its checkout day. */
const WORK_AT_SQL = `CASE WHEN t.kind NOT IN ('message_delivery', 'booking_change', 'booking_review', 'order_fulfillment')
  THEN COALESCE(t.starts_at, CASE WHEN t.kind <> 'turnover' THEN t.due_at END,
    (SELECT CASE WHEN t.kind = 'turnover' THEN COALESCE(b.actual_check_out_date, b.ends_at) ELSE b.ends_at END
      FROM bookings b WHERE b.organization_id = t.organization_id AND b.id = ${jobBookingIdSql('t')})) END`

type WorkTime = { work_at: string | null; timezone: string }

/** The day open work falls on, on its own clock. */
export const workDay = ({ work_at, timezone }: WorkTime) => work_at === null ? null : bookingDay(work_at, timezone)

/** Whether open work is Today's: undated, overdue or due today. Today draws a card by it and the dot counts by it. */
export function isTodaysWork(work: WorkTime, now: Date): boolean {
  const day = workDay(work)
  return day === null || day <= localDateAt(now, work.timezone)
}

/**
 * The businesses where a person has a task due today or earlier: the dot on the Today tab. It counts tasks, which close when they are done, and
 * not a guest arriving, leaving or to be reviewed, which is information and would keep it on every day. Today's task cards list them by the same
 * scopes, the same rule of whose it is (`viewerDoesSql`) and the same day (`isTodaysWork`). `members` is SQL over the member
 * row `worker`.
 */
export function prepareTodayWork(members: BatchQuery, now: Date) {
  const instant = now.toISOString()
  const day = instant.slice(0, 10)
  const { wideTo } = bookingReadWindow(day, day)
  const viewer = { organization: 'worker.organizationId', user: 'worker.userId', member: 'worker.id', role: 'worker.role', organizationWide: roleMatchesSql('worker.role', workspaceOperationsRoles) }
  return {
    // The earliest of each kind of time a business's work has: none, a bare day, an instant.
    query: { query: `SELECT organization_id, timezone, MIN(work_at) AS work_at FROM (
        SELECT worker.organizationId AS organization_id, t.timezone, ${WORK_AT_SQL} AS work_at
        FROM member worker JOIN tasks t ON ${openTaskSql(viewer)}
          AND COALESCE(${WORK_AT_SQL}, '') <= ?
          AND ((${nonPaymentWorkScopeSql(viewer)}) OR (${paymentWorkScopeSql(viewer)})) AND ${viewerDoesSql(viewer)}
        WHERE ${members.query})
      GROUP BY organization_id, timezone, length(work_at)`, params: [wideTo, instant, instant, ...members.params ?? []] } satisfies BatchQuery,
    /** The ids of those businesses. */
    read: (result: D1Result) => new Set((result.results as Array<WorkTime & { organization_id: string }>)
      .filter(work => isTodaysWork(work, now)).map(work => work.organization_id)),
  }
}

export type PaymentWorkRow = WorkTime & { booking_id: string | null; dedupe_key: string }

export function paymentWorkQuery(viewer: WorkViewer, wideTo: string): BatchQuery {
  return {
    query: `SELECT timezone, work_at, booking_id, dedupe_key FROM (
      SELECT t.timezone, ${WORK_AT_SQL} AS work_at, t.id, t.starts_at, t.due_at, t.dedupe_key, ${jobBookingIdSql('t')} AS booking_id
      FROM ${viewer.join ?? ''}tasks t WHERE ${openTaskSql(viewer)} AND ${paymentWorkScopeSql(viewer)})
      WHERE COALESCE(work_at, '') <= ? ORDER BY COALESCE(starts_at, due_at, work_at), id`,
    params: [wideTo],
  }
}

export function openWorkQuery(viewer: WorkViewer, { wideFrom, wideTo }: { wideFrom?: string; wideTo: string }, now: string): BatchQuery {
  const guestCard = `x.kind IN ('message_delivery', 'booking_change')`
  return {
    query: `SELECT x.*, b.starts_at AS booking_starts_at, b.ends_at AS booking_ends_at, b.timezone AS booking_timezone,
        CASE WHEN b.id IS NULL THEN NULL WHEN b.product_session_id IS NULL THEN 'nights' ELSE 'slot' END AS booking_unit, b.party_size,
        json_extract(r.payload_json, '$.guest.name') AS guest_name,
        CASE WHEN ${guestCard} THEN (SELECT u.image FROM user u WHERE u.id = r.user_id) END AS guest_image_url,
        p.kind AS product_kind, COALESCE(sc.internal_name, p.name) AS product_name, l.title AS location_title,
        r.id AS guest_conversation_id, sc.offer_cleans_on_decline OR sc.offer_cleans_to_all AS show_cleaning_assignment,
        CASE WHEN ${guestCard} THEN ${conversationMemberSql('r', viewer.user, 'booking')} ELSE 0 END AS viewer_seated,
        CASE WHEN ${guestCard} AND b.id IS NOT NULL THEN ${conversationBookingDetailsSql('b', viewer.member, viewer.role!)} ELSE 0 END AS viewer_can_read_booking,
        ${viewerDoesSql(viewer, 'x', 'x.can_claim')} AS viewer_does,
        CASE WHEN x.kind IN ('maintenance', 'turnover') THEN (
          SELECT c.id FROM conversations c JOIN conversation_participants seat ON seat.conversation_id = c.id AND seat.user_id = ${viewer.user} AND seat.role = 'member'
          WHERE c.organization_id = x.organization_id AND c.kind = 'team' AND c.booking_id IS x.booking_id
            AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND instr(json_extract(m.payload_json, '$.key'), 'job:' || x.id || ':') = 1)
          ORDER BY c.created_at DESC, c.id LIMIT 1) END AS team_conversation_id
      FROM ${viewer.join ?? ''}(-- LIMIT keeps SQLite from flattening this work into the query around it, which would plan each column again at every place it is read.
        SELECT t.id, t.organization_id, t.kind, t.version, t.subject_type, t.subject_id, t.product_id, t.location_id, t.title, t.timezone, t.starts_at, t.due_at, ${WORK_AT_SQL} AS work_at, t.claim_role, t.assigned_member_id, t.accepted_member_id,
          ${claimAudienceSql('t', viewer.member, viewer.role)} AS can_claim, ${hostHoldsCleanSql('t')} AS host_held,
          ${taskCardNotesSql(viewer.member)} AS notes,
          (SELECT u.name FROM member am JOIN user u ON u.id = am.userId WHERE am.id = t.assigned_member_id AND am.organizationId = t.organization_id) AS assignee_name,
          t.assigned_member_id IS NOT NULL AND t.assigned_member_id = ${viewer.member} AS assigned_to_viewer,
          (SELECT u.name FROM user u WHERE u.id = t.created_by_user_id) AS creator_name, COALESCE(t.created_by_user_id = ${viewer.user}, 0) AS created_by_viewer,
          CASE t.kind WHEN 'message_delivery' THEN CASE t.subject_type WHEN 'booking' THEN t.subject_id ELSE g.booking_id END
            WHEN 'booking_change' THEN t.subject_id ELSE ${jobBookingIdSql('t')} END AS booking_id,
          g.template_title AS message_title,
          o.number AS order_number, o.conversation_id AS order_conversation_id, o.delivery_method AS order_delivery_method,
          (SELECT json_extract(oc.payload_json, '$.guest.name') FROM conversations oc WHERE oc.organization_id = o.organization_id AND oc.id = o.conversation_id) AS order_guest_name
        FROM ${viewer.join ?? ''}tasks t
        LEFT JOIN scheduled_guest_messages g ON t.kind = 'message_delivery' AND g.organization_id = t.organization_id AND g.id = t.subject_id
        LEFT JOIN orders o ON t.kind = 'order_fulfillment' AND o.organization_id = t.organization_id AND o.id = t.subject_id
        WHERE ${openTaskSql(viewer)} AND ${nonPaymentWorkScopeSql(viewer)}
          AND ${wideFrom === undefined ? `COALESCE(${WORK_AT_SQL}, '') <= ?` : `${WORK_AT_SQL} BETWEEN ? AND ?`}
        LIMIT -1) x
      LEFT JOIN bookings b ON b.organization_id = x.organization_id AND b.id = x.booking_id
      -- A clean is of the home it was made for: a guest who changed homes leaves one behind.
      LEFT JOIN products p ON p.organization_id = x.organization_id AND p.id = COALESCE(CASE WHEN x.kind = 'turnover' THEN x.product_id END, b.product_id, x.product_id)
      LEFT JOIN product_stay_configs sc ON (b.id IS NULL OR b.product_session_id IS NULL) AND sc.organization_id = x.organization_id AND sc.product_id = COALESCE(CASE WHEN x.kind = 'turnover' THEN x.product_id END, b.product_id, x.product_id)
      LEFT JOIN business_locations l ON l.organization_id = x.organization_id
        AND l.id = COALESCE(b.location_id, CASE WHEN x.kind IN ('maintenance', 'order_fulfillment') THEN x.location_id END, sc.location_id)
      LEFT JOIN conversations r ON r.organization_id = b.organization_id AND r.booking_id = b.id AND r.kind = 'booking'
     ORDER BY COALESCE(x.starts_at, x.due_at, x.work_at), x.id`,
    params: wideFrom === undefined ? [now, now, wideTo] : [now, now, wideFrom, wideTo],
  }
}

/** The members a manager can give work to, as a statement for the caller's batch; `organization` is a bound id or a SQL term (NULL reads nothing). */
export function taskAssigneesQuery(organization: { sql: string; params?: unknown[] }): BatchQuery {
  return { query: `SELECT m.id, m.userId, u.name, m.role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ${organization.sql} ORDER BY u.name, m.id`, params: organization.params ?? [] }
}

/** A listing at one of its locations, or a location by itself. */
export interface MaintenancePlace { product_id: string | null; location_id: string; label: string }

/** What a repair can be sent to, for whoever creates one: where it can be, and who can do it (maintenance members, owners and admins). */
export async function maintenanceOptions(db: DbClient, input: { organizationId: string; userId: string; locale?: string }): Promise<{ places: MaintenancePlace[]; assignees: TaskPerson[] }> {
  // The caller's membership and what it may see, in one round trip; a member who cannot create tasks reads nothing.
  const membership = membershipByIdQuery(input.organizationId, input.userId)
  const organization = { sql: `(SELECT organization_id FROM viewer WHERE organization_wide = 1 OR ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['create'] }))})` }
  const [viewerRows, places, members] = await executeBatch(db, [membership, withViewer(membership, maintenancePlacesQuery(organization)), withViewer(membership, taskAssigneesQuery(organization))],
    { operation: 'Read maintenance options' })
  const viewer = viewerRows!.results[0] as { organization_id: string; role: string } | undefined
  if (!viewer) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied', data: { code: 'ORGANIZATION_NOT_FOUND', field: 'organizationId' } })
  await assertRoleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { task: ['create'] } })
  return { places: places!.results as MaintenancePlace[], assignees: maintenanceAssignees(members!.results, input.userId, input.locale) }
}

/** Where repair work can be: each listing at each of its locations, then each location. */
export function maintenancePlacesQuery(organization: { sql: string; params?: unknown[] }): BatchQuery {
  return { query: `SELECT * FROM (SELECT p.id AS product_id, l.id AS location_id,
      COALESCE(NULLIF(s.internal_name, ''), p.name) || CASE WHEN (SELECT count(*) FROM product_locations other
        WHERE other.organization_id = p.organization_id AND other.product_id = p.id) > 1 THEN ' · ' || l.title ELSE '' END AS label
    FROM products p JOIN product_locations pl ON pl.organization_id = p.organization_id AND pl.product_id = p.id
    JOIN business_locations l ON l.organization_id = pl.organization_id AND l.id = pl.location_id
    LEFT JOIN product_stay_configs s ON s.organization_id = p.organization_id AND s.product_id = p.id
    WHERE p.organization_id = ${organization.sql}
    UNION ALL SELECT NULL, l.id, l.title FROM business_locations l WHERE l.organization_id = ${organization.sql})
    ORDER BY product_id IS NULL, lower(label), product_id, location_id`, params: [...organization.params ?? [], ...organization.params ?? []] }
}

export function maintenanceAssignees(rows: unknown[], userId: string, locale = 'en'): TaskPerson[] {
  return taskAssignees((rows as Array<{ role: string }>).filter(member => doesMaintenance(member.role)), userId, locale)
}

/** `taskAssigneesQuery`'s rows as people, the viewer as "You". */
export function taskAssignees(rows: unknown[], userId: string, locale: string = 'en'): TaskPerson[] {
  return (rows as Array<{ id: string; userId: string; name: string }>).map(member => ({ type: 'member' as const, id: member.id, name: member.userId === userId ? platformText(locale, 'cms.you_08b041') : member.name, initial: member.name.trim().charAt(0).toUpperCase(), you: member.userId === userId }))
}

/** The members a manager can give work to; empty for anyone who cannot assign. */
export async function listTaskAssignees(db: DbClient, viewer: TaskViewer): Promise<TaskPerson[]> {
  if (!viewer.manage) return []
  const query = taskAssigneesQuery({ sql: '?', params: [viewer.principal.organizationId] })
  return taskAssignees(await queryAll(db, query.query, query.params), viewer.principal.userId)
}

/** A task as an alert to one of its people tells it: the member projection, with no guest's full name or contact. */
export async function describeTaskForAlert(db: DbClient, env: MediaLinkEnv, organizationId: string, taskId: string, recipientUserId: string): Promise<{ eyebrow: string; title: string; detail: string | null; locationId: string | null; page: string }> {
  const view = await taskViewForUser(db, env, organizationId, taskId, recipientUserId)
  return { eyebrow: [view.status_line, view.place, view.when].filter(Boolean).join(' · '), title: view.title, detail: view.detail, locationId: view.location_id, page: `/tasks/${encodeURIComponent(view.id)}` }
}

/** A task as one member sees it, from a server path with no caller: the member projection, with no guest's full name or contact. */
export async function taskViewForUser(db: DbClient, env: MediaLinkEnv, organizationId: string, taskId: string, userId: string | null, now = new Date()): Promise<TaskView> {
  const row = await queryFirst<TaskRow>(db, `SELECT * FROM tasks WHERE organization_id = ? AND id = ? AND kind IN (SELECT value FROM json_each(?))`, [organizationId, taskId, SUPPORTED_TASK_KINDS])
  if (!row) throw new Error(`Task ${taskId} is not in organization ${organizationId}`)
  // The recipient's own membership answers what they may read; a view for nobody (a job with no people yet) reads as a member with no role.
  const member = userId === null ? null : await queryFirst<{ id: string; role: string }>(db, 'SELECT id, role FROM member WHERE organizationId = ? AND userId = ?', [organizationId, userId])
  if (userId !== null && !member) throw new Error(`User ${userId} is not a member of organization ${organizationId}`)
  const viewer = { principal: { env, organizationId, userId: userId ?? '', role: member?.role ?? '' } as MemberAccessPrincipal, manage: false, memberId: member?.id ?? '' }
  return present(row, viewer, await loadContext(db, viewer, [row]), now).view
}

export async function getTask(db: DbClient, viewer: TaskViewer, taskId: string, now = new Date()): Promise<TaskView> {
  const plan = prepareTask(taskId, { view: 'json', now })
  const member = membershipByIdQuery(viewer.principal.organizationId, viewer.principal.userId)
  return plan.read(await executeBatch(db, plan.queries.map(statement => withViewer(member, statement)), { operation: 'Read task detail' }), viewer)
}

// ---------------------------------------------------------------------------
// What people do to tasks.
// ---------------------------------------------------------------------------

/**
 * A job's instructions are posted in its conversation with its heading and, for
 * a repair, the guest's words; they are kept short enough that the whole post
 * fits a message (team-messages MAX_BODY).
 */
export const JOB_NOTES_MAX = 3000
export const TASK_NOTES_MAX = 5000
/** How much of a guest's report a repair quotes; the whole message stays in their conversation. */
const REPORT_QUOTE_MAX = 1000

function text(value: unknown, field: string, max: number, required = false): string | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim() && !required)) {
    if (required) fail(422, 'INVALID_TASK_FIELD', `${field} is required`, field)
    return null
  }
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(422, 'INVALID_TASK_FIELD', `${field} must be 1 to ${max} characters`, field)
  return value.trim()
}

function instant(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (!isValidInstant(value)) fail(422, 'INVALID_TASK_FIELD', `${field} must be an instant with a timezone offset`, field)
  return new Date(value as string).toISOString()
}

/** When a task is due, as sent: a calendar date, due by the end of it where the task is, or an instant, which is what the released iOS apps send. */
function dueInput(value: unknown): string | null {
  if (typeof value !== 'string' || isValidInstant(value)) return instant(value, 'due_at')
  return isValidCalendarDate(value) ? value : fail(422, 'INVALID_TASK_FIELD', 'Enter the due date as year-month-day, such as 2026-12-31', 'due_at')
}
function dueInstant(due: string | null, startsAt: string | null, timezone: string): string | null {
  const dueAt = due !== null && isValidCalendarDate(due) ? endOfLocalDay(due, timezone) : due
  if (startsAt && dueAt && startsAt > dueAt) fail(422, 'INVALID_TASK_FIELD', 'starts_at must not be after due_at', 'starts_at')
  return dueAt
}

/** Repair work goes to a maintenance member, or to an owner or admin. */
const doesMaintenance = (role: string) => role.split(',').some(value => value.trim() === 'maintenance') || isOrganizationWideRole(role)

/** The member asked for, as a statement for the caller's batch; NULL reads nothing. */
const assigneeQuery = (organizationId: string, memberId: string | null): BatchQuery =>
  ({ query: 'SELECT role FROM member WHERE organizationId = ? AND id = ?', params: [organizationId, memberId] })

/** `assigned_member_id` before any read: a member id or nobody. */
function requestedAssignee(input: { assigned_member_id?: unknown }): string | null {
  const member = input.assigned_member_id ?? null
  if (member !== null && typeof member !== 'string') fail(422, 'INVALID_RESPONSIBILITY', 'The member must belong to this organization', 'assigned_member_id')
  return member
}

/** The requested assignee checked against their member row: theirs, and someone who does repairs for a repair. */
function checkedAssignee(member: string | null, row: { role: string } | undefined, maintenance: boolean): string | null {
  if (member === null) {
    // A repair is someone's from the start: whoever creates or reassigns it says whose.
    if (maintenance) fail(422, 'JOB_ASSIGNEE_REQUIRED', 'Choose who does the repair: a maintenance member, an owner or an admin', 'assigned_member_id')
    return null
  }
  if (!row) fail(422, 'INVALID_RESPONSIBILITY', 'The member must belong to this organization', 'assigned_member_id')
  if (maintenance && !doesMaintenance(row.role)) fail(422, 'INVALID_RESPONSIBILITY', 'Maintenance goes to a maintenance member, an owner or an admin', 'assigned_member_id')
  return member
}

export async function readTaskAssignee(db: DbClient, organizationId: string, input: { assigned_member_id?: unknown }, maintenance = false): Promise<string | null> {
  const member = requestedAssignee(input)
  if (member === null) return checkedAssignee(null, undefined, maintenance)
  const query = assigneeQuery(organizationId, member)
  return checkedAssignee(member, await queryFirst<{ role: string }>(db, query.query, query.params) ?? undefined, maintenance)
}

function taskEventQuery(viewer: TaskViewer, row: Pick<TaskRow, 'id' | 'kind' | 'location_id'>, eventType: 'task.assigned' | 'task.updated' | 'task.completed' | 'task.skipped' | 'task.reopened', state: { before?: unknown; after?: unknown }, guarded = true): BatchQuery {
  return organizationEventQuery({ organizationId: viewer.principal.organizationId, locationId: row.location_id, actorId: viewer.principal.userId, eventType,
    entityType: 'task', entityId: row.id, metadata: { kind: row.kind }, beforeState: state.before, afterState: state.after, onlyIfPreviousChangedOneRow: guarded })
}

/** The assigned member's user, who should hear about a change. */
async function assigneeUsers(db: DbClient, organizationId: string, memberId: string): Promise<string[]> {
  return (await queryAll<{ userId: string }>(db, 'SELECT userId FROM member WHERE organizationId = ? AND id = ?', [organizationId, memberId])).map(row => row.userId)
}

async function afterWrite(db: DbClient, viewer: TaskViewer, taskId: string, assigned?: string): Promise<TaskView> {
  const env = viewer.principal.env as CloudflareEnv
  if (assigned) {
    const row = await queryFirst<Pick<TaskRow, 'kind' | 'dedupe_key'>>(db, 'SELECT kind, dedupe_key FROM tasks WHERE organization_id = ? AND id = ?', [viewer.principal.organizationId, taskId])
    if (!row) throw new Error(`Task ${taskId} disappeared after its write`)
    // A job is told in its conversation; any other task by the task alert.
    const recipients = isJobTask(row) ? []
      : (await assigneeUsers(db, viewer.principal.organizationId, assigned)).filter(userId => userId !== viewer.principal.userId)
    if (recipients.length) {
      const { notifyTaskAssigned } = await import('~/server/utils/notifications')
      await notifyTaskAssigned(env, db, { organizationId: viewer.principal.organizationId, taskId, actorUserId: viewer.principal.userId, recipientUserIds: recipients })
    }
  }
  await publishChangedJobs(env, viewer.principal.organizationId, [taskId])
  await publishBusinessInvalidation(env, viewer.principal.organizationId)
  return getTask(db, viewer, taskId)
}

export async function createTask(db: DbClient, viewer: TaskViewer, body: Record<string, unknown>): Promise<{ task: TaskView; created: boolean }> {
  await assertRoleAllows({ ...viewer.principal, permissions: { task: ['create'] } })
  const organizationId = viewer.principal.organizationId
  const kind = body.kind ?? 'custom'
  if (kind !== 'custom' && kind !== 'maintenance') fail(422, 'INVALID_TASK_FIELD', 'kind must be custom or maintenance', 'kind')
  const maintenance = kind === 'maintenance'
  const key = text(body.idempotency_key, 'idempotency_key', 200, true)!
  const title = text(body.title, 'title', 200, true)!
  const notes = text(body.notes, 'notes', maintenance ? JOB_NOTES_MAX : TASK_NOTES_MAX)
  const startsAt = instant(body.starts_at, 'starts_at'), due = dueInput(body.due_at)
  const actorId = viewer.principal.userId
  const productId = body.product_id ?? null, locationId = body.location_id ?? null
  const assignedMemberId = body.assigned_member_id ?? null
  const claimRole = body.claim_role ?? null
  const sourceMessageId = body.source_message_id ?? null
  if (!maintenance && sourceMessageId !== null) fail(422, 'INVALID_TASK_FIELD', 'Only a maintenance job is created from a message', 'source_message_id')
  // A repair is always someone's: it is never offered for claiming.
  if (maintenance && claimRole !== null) fail(422, 'INVALID_TASK_CLAIM_ROLE', 'A maintenance job is assigned, not offered for claiming', 'claim_role')
  if (sourceMessageId !== null && typeof sourceMessageId !== 'string') fail(422, 'INVALID_TASK_FIELD', 'The message must be a guest’s message in this organization', 'source_message_id')
  if (claimRole !== null) {
    if (!staffAccessWritesEnabled(viewer.principal.env)) fail(503, 'STAFF_ACCESS_ROLLOUT', 'Offering work for claiming is not available yet')
    if (typeof claimRole !== 'string' || !isOrganizationRole(claimRole) || !claimRoles.includes(claimRole)
      || !organizationRoleDefinitions()[claimRole].access.includes('tasks') || typeof productId !== 'string' || assignedMemberId !== null) {
      fail(422, 'INVALID_TASK_CLAIM_ROLE', 'Choose an eligible role and listing for available work', 'claim_role')
    }
  }
  if ((productId !== null && typeof productId !== 'string') || (locationId !== null && typeof locationId !== 'string')) fail(422, 'INVALID_TASK_FIELD', 'product_id and location_id must name a listing and a location', productId !== null && typeof productId !== 'string' ? 'product_id' : 'location_id')
  const requested = requestedAssignee(body)
  // One namespace per key, whatever the kind: a key reused for another kind replays or conflicts, never makes a second task.
  const dedupeKey = `custom:${organizationId}:${key}`
  const eventKey = creationDedupeKey('task', organizationId, key)
  const requestHash = await creationRequestHash({ actorId, title, notes, startsAt, dueAt: due, productId, locationId, assignedMemberId, ...(claimRole ? { claim_role: claimRole } : {}),
    ...(maintenance ? { kind, source_message_id: sourceMessageId } : {}) })
  const checkReplay = (record: ReturnType<typeof creationRecordOf>): string | null => {
    if (!record) return null
    if (record.requestHash !== requestHash) fail(409, 'IDEMPOTENCY_CONFLICT', 'This key belongs to a different task request', 'idempotency_key')
    return record.entityId
  }
  const readReplay = async () => checkReplay(await readCreationRecord(db, eventKey))

  // Everything the write checks, read in one round trip: a replay, the assignee, the place, the organization, the reported message, the listing offered for claiming.
  type Place = { location_id: string; timezone: string }
  const roleVertical = typeof claimRole === 'string' && isOrganizationRole(claimRole) ? organizationRoleDefinitions()[claimRole].vertical ?? null : null
  const [replayRows, assigneeRows, placeRows, organizationRows, reportRows, listingRows] = (await executeBatch(db, [
    creationRecordQuery(eventKey),
    assigneeQuery(organizationId, requested),
    productId !== null
      ? { query: `SELECT pl.location_id, l.timezone FROM product_locations pl
          JOIN business_locations l ON l.organization_id = pl.organization_id AND l.id = pl.location_id
          WHERE pl.organization_id = ? AND pl.product_id = ? AND (? IS NULL OR pl.location_id = ?) LIMIT 2`, params: [organizationId, productId, locationId, locationId] }
      : { query: 'SELECT id AS location_id, timezone FROM business_locations WHERE organization_id = ? AND id = ?', params: [organizationId, locationId] },
    { query: 'SELECT timezone FROM organization WHERE id = ?', params: [organizationId] },
    { query: `SELECT 1 FROM messages m JOIN conversations c ON c.organization_id = m.organization_id AND c.id = m.conversation_id AND c.kind IN ('contact', 'booking')
      WHERE m.organization_id = ? AND m.id = ? AND m.author_kind = 'guest' AND ${conversationMemberSql('c', '?')}`, params: [organizationId, sourceMessageId, actorId] },
    { query: `SELECT 1 FROM products p JOIN organization o ON o.id = p.organization_id
      WHERE ? IS NOT NULL AND p.organization_id = ? AND p.id = ? AND p.kind IN ('stay', 'table', 'service', 'experience') AND (? IS NULL OR o.vertical = ?)`,
    params: [claimRole, organizationId, productId, roleVertical, roleVertical] },
  ], { operation: 'Read a task to create' })).map(result => result.results)
  if (sourceMessageId !== null && !reportRows!.length) fail(422, 'INVALID_TASK_FIELD', 'The message must be a guest’s message in this organization', 'source_message_id')
  if (claimRole !== null && !listingRows!.length) fail(422, 'INVALID_TASK_CLAIM_ROLE', 'Choose an eligible role and listing for available work', 'claim_role')
  const replayId = checkReplay(creationRecordOf(replayRows![0] as { payload_json: string } | undefined, eventKey))
  if (replayId) return { task: await afterWrite(db, viewer, replayId), created: false }

  const assigned = checkedAssignee(requested, assigneeRows![0] as { role: string } | undefined, maintenance)
  const places = productId !== null || locationId !== null ? placeRows as Place[] : []
  if (places.length > 1 && !claimRole) fail(422, 'TASK_LOCATION_REQUIRED', 'Choose a location for a product linked to multiple locations', 'location_id')
  const place = places.length === 1 ? places[0] : undefined
  if (maintenance && productId === null && locationId === null) fail(422, 'TASK_LOCATION_REQUIRED', 'Choose the listing or location that needs the repair', 'location_id')
  if ((locationId !== null || (productId !== null && !claimRole)) && !place) fail(422, 'INVALID_TASK_FIELD', productId !== null ? 'The offering is not at that location in this organization' : 'The location is not in this organization', productId !== null ? 'product_id' : 'location_id')
  const organization = organizationRows![0] as { timezone: string } | undefined
  if (!organization) throw new Error(`Organization ${organizationId} is missing`)
  const id = crypto.randomUUID(), now = new Date().toISOString()
  const resolvedLocationId = place?.location_id ?? null
  const timezone = place?.timezone ?? organization.timezone, dueAt = dueInstant(due, startsAt, timezone)
  const results = await executeBatch(db, [{
    query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, product_id, location_id, title, notes, assigned_member_id, claim_role, starts_at, due_at, timezone, status, dedupe_key, version, created_by_user_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, 1, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
    params: [id, organizationId, kind, sourceMessageId === null ? null : 'message', sourceMessageId, productId, resolvedLocationId, title, notes, assigned, claimRole, startsAt, dueAt, timezone, dedupeKey, actorId, now, now],
  }, organizationEventQuery({ organizationId, locationId: resolvedLocationId, actorId, eventType: 'task.created', entityType: 'task', entityId: id,
    dedupeKey: eventKey, metadata: { kind, request_hash: requestHash }, onlyIfPreviousChangedOneRow: true,
    afterState: { title, assigned_member_id: assigned, starts_at: startsAt, due_at: dueAt },
  })], { operation: 'Create task' })
  if (results[0]?.meta.changes !== 1) {
    const winnerId = await readReplay()
    if (!winnerId) fail(409, 'IDEMPOTENCY_CONFLICT', 'This key already belongs to a task whose original request could not be verified. Read your tasks before creating another.', 'idempotency_key')
    return { task: await afterWrite(db, viewer, winnerId), created: false }
  }
  return { task: await afterWrite(db, viewer, id, assigned ?? undefined), created: true }
}

export const taskUpdatePath = (organizationId: string, taskId: string) =>
  `/api/organizations/${encodeURIComponent(organizationId)}/tasks/${encodeURIComponent(taskId)}`

async function claimTask(db: DbClient, viewer: TaskViewer, taskId: string, version: unknown): Promise<TaskView> {
  await assertRoleAllows({ ...viewer.principal, permissions: { task: ['claim'] } })
  const audience = `EXISTS (SELECT 1 FROM member m WHERE m.id = ? AND m.organizationId = t.organization_id
    AND m.userId = ? AND ${claimAudienceSql('t', 'm.id', 'm.role')})`
  const key = [viewer.principal.organizationId, taskId, viewer.memberId, viewer.principal.userId]
  const current = await queryFirst<TaskRow>(db, `SELECT t.* FROM tasks t WHERE t.organization_id = ? AND t.id = ? AND ${audience}`, key)
  // A clean offered to the home's cleaners is held by its host until one of them accepts it: taking it is accepting it.
  const offered = current?.kind === 'turnover'
  const open = offered ? current!.accepted_member_id === null && current!.claim_role !== null : current?.assigned_member_id === null
  if (!current || current.status !== 'open' || !open || current.version !== version) {
    fail(409, 'TASK_CLAIM_UNAVAILABLE', 'This task is no longer available to claim', 'version')
  }
  const now = new Date().toISOString()
  const entry = offered && current.assigned_member_id === viewer.memberId
    ? await jobEntryQueries(db, viewer, current, acceptedCleanLine(await memberFirstName(db, viewer)), { task_response: 'accepted' }, now, { allowUnposted: true })
    : []
  const [result] = await executeBatch(db, [{
    query: `UPDATE tasks AS t SET assigned_member_id = ?, ${offered ? 'accepted_member_id = ?, accepted_at = ?, claim_role = NULL, ' : ''}version = version + 1, updated_at = ?
      WHERE t.organization_id = ? AND t.id = ? AND ${audience} AND t.status = 'open' AND ${offered ? 't.accepted_member_id IS NULL AND t.claim_role IS NOT NULL' : 't.assigned_member_id IS NULL'} AND t.version = ?
      RETURNING id AS changed_task_id`,
    params: [viewer.memberId, ...(offered ? [viewer.memberId, now] : []), now, ...key, version],
  }, { query: "SELECT CASE WHEN changes() = 1 THEN NULL ELSE json('TASK_CLAIM_UNAVAILABLE') END" },
  taskEventQuery(viewer, current, 'task.assigned', {
    before: { assigned_member_id: current.assigned_member_id }, after: { assigned_member_id: viewer.memberId },
  }, false), ...entry], { operation: 'Claim task' }).catch((error: unknown) => {
    if (/malformed JSON/.test(error instanceof Error ? error.message : String(error))) fail(409, 'TASK_CLAIM_UNAVAILABLE', 'This task is no longer available to claim', 'version')
    throw error
  })
  if (result?.meta.changes !== 1) fail(409, 'TASK_CLAIM_UNAVAILABLE', 'This task is no longer available to claim', 'version')
  return afterWrite(db, viewer, taskId, viewer.memberId)
}

export async function updateTask(db: DbClient, viewer: TaskViewer, taskId: string, body: Record<string, unknown>): Promise<TaskView> {
  if (body.claim === true) {
    if (Object.keys(body).some(key => key !== 'claim' && key !== 'version')) fail(422, 'INVALID_TASK_FIELD', 'Claim the task before editing it', 'claim')
    return claimTask(db, viewer, taskId, body.version)
  }
  const current = await readTaskRow(db, viewer, taskId)
  const touchesAssignee = body.assigned_member_id !== undefined
  await assertRoleAllows({ ...viewer.principal, permissions: { task: touchesAssignee ? ['assign'] : ['update'] } })
  if (body.version !== current.version) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'version')
  if (current.status !== 'open') fail(409, 'TASK_CLOSED', 'Reopen the task before changing it', 'status')
  const assigned = touchesAssignee ? await readTaskAssignee(db, viewer.principal.organizationId, body, current.kind === 'maintenance') : current.assigned_member_id
  if (assigned === null && isJobTask(current)) fail(422, 'JOB_ASSIGNEE_REQUIRED', 'A job always has someone doing it: choose a member', 'assigned_member_id')
  const startsAt = body.starts_at === undefined ? current.starts_at : instant(body.starts_at, 'starts_at')
  // A change's task carries when the proposal expires, which closes it, so nobody reschedules it.
  if (current.kind === 'booking_change' && startsAt !== current.starts_at) fail(422, 'INVALID_TASK_FIELD', 'This task expires with the change it is about', 'starts_at')
  const dueAt = dueInstant(body.due_at === undefined ? current.due_at : dueInput(body.due_at), startsAt, current.timezone)
  const notes = body.notes === undefined ? current.notes : text(body.notes, 'notes', isJobTask(current) ? JOB_NOTES_MAX : 5000)
  const title = body.title === undefined ? current.title : current.kind === 'custom' || current.kind === 'maintenance' ? text(body.title, 'title', 200, true) : fail(422, 'INVALID_TASK_FIELD', 'This task takes its title from what it is about', 'title')
  const after = { assigned_member_id: assigned, starts_at: startsAt, due_at: dueAt, notes, title }
  const before = { assigned_member_id: current.assigned_member_id, starts_at: current.starts_at, due_at: current.due_at, notes: current.notes, title: current.title }
  if (JSON.stringify(after) === JSON.stringify(before)) fail(422, 'INVALID_TASK_FIELD', 'Provide at least one change', 'task')
  const reassigned = after.assigned_member_id !== before.assigned_member_id
  const results = await executeBatch(db, [{
    // A clean handed to someone by hand is theirs, not offered, and confirmed only once they accept it (#2091).
    query: `UPDATE tasks SET assigned_member_id = ?, starts_at = ?, due_at = ?, notes = ?, title = ?,
        claim_role = CASE WHEN ? = 1 AND kind = 'turnover' THEN NULL ELSE claim_role END,
        accepted_member_id = CASE WHEN ? = 1 AND kind = 'turnover' THEN NULL ELSE accepted_member_id END,
        accepted_at = CASE WHEN ? = 1 AND kind = 'turnover' THEN NULL ELSE accepted_at END,
        version = version + 1, updated_at = ?
      WHERE organization_id = ? AND id = ? AND version = ? AND status = 'open'`,
    params: [after.assigned_member_id, startsAt, dueAt, notes, title, reassigned ? 1 : 0, reassigned ? 1 : 0, reassigned ? 1 : 0, new Date().toISOString(), viewer.principal.organizationId, taskId, current.version],
  }, taskEventQuery(viewer, current, reassigned ? 'task.assigned' : 'task.updated', { before, after })], { operation: 'Update task' })
  if (results[0]?.meta.changes !== 1) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'version')
  return afterWrite(db, viewer, taskId, reassigned && assigned ? assigned : undefined)
}

/**
 * Done or skipped, in one tap. What the person found they say in the job's conversation.
 * A turnover at a home with a checklist is done with `checklist` answers and a photo per item
 * (`checklistPhotos`, by item id), checked against what the job requires now; done without
 * them, the closing message says the checklist was not done.
 */
export async function closeTask(db: DbClient, viewer: TaskViewer, taskId: string, input: { status: 'done' | 'skipped'; env: CloudflareEnv; note?: unknown; photos?: MessagePhoto[]; checklist?: unknown; checklistPhotos?: Map<string, MessagePhoto> }): Promise<TaskView> {
  await assertRoleAllows({ ...viewer.principal, permissions: { task: ['complete'] } })
  const current = await readTaskRow(db, viewer, taskId)
  const context = await loadContext(db, viewer, [current])
  const { view } = present(current, viewer, context, new Date())
  if (current.status !== 'open') fail(409, 'TASK_CLOSED', `This task is already ${current.status}`, 'status')
  if (input.status === 'done' && !view.can.complete) fail(409, 'TASK_CLOSES_WITH_SUBJECT', 'This task is done when its subject is: open it instead', 'status')
  if (input.status === 'skipped' && !view.can.skip) fail(403, 'TASK_SCOPE_DENIED', 'You cannot skip this task', 'status')
  const now = new Date().toISOString()
  const organizationId = viewer.principal.organizationId
  const note = text(input.note, 'note', 5000)
  const itemPhotos = input.checklistPhotos ?? new Map<string, MessagePhoto>()
  if ((input.checklist !== undefined || itemPhotos.size) && (input.status !== 'done' || !view.checklist)) fail(422, 'CHECKLIST_NOT_EXPECTED', 'Only Done on a turnover with a checklist takes checklist answers', 'checklist')
  // The answers as this job requires them now; a refusal names every missing answer and photo.
  const checked = input.checklist === undefined || !view.checklist ? null : checkedSubmission(current.id, view.checklist, input.checklist, new Set(itemPhotos.keys()))
  const skippedChecklist = input.status === 'done' && view.checklist !== null && checked === null
  // Only an owner or admin closes a job past its checklist; every other client, an old app included, is told what to do.
  if (skippedChecklist && !view.checklist!.close_without) fail(422, 'CHECKLIST_REQUIRED', 'This home has a cleaning checklist. Update Blawby to complete it.', 'checklist')
  // An item's photo comes first in the message, in the checklist's order, then the note's own photos.
  const itemOrder = checked ? checked.items.filter(item => itemPhotos.has(item.id)).map(item => item.id) : []
  const photos = [...itemOrder.map(id => itemPhotos.get(id)!), ...input.photos ?? []]
  const authored = note !== null || photos.length > 0 || checked !== null || skippedChecklist
  const requiresAssignmentPost = closeRequiresAssignmentPost(current, viewer, context.hostHeld.has(current.id))
  // A job closes in its conversation too: "Done" is the person's own message there, and nobody is alerted.
  // The conversation that carries this job is the one its automatic post went to, and the closer must still sit in it.
  // A maintenance job's conversation is its place's, with no booking.
  const hasThread = current.kind === 'maintenance' || (view.booking_id && isJobTask(current))
  const thread = hasThread ? await queryFirst<{ id: string | null }>(db, `WITH t(id, product_id, organization_id, booking_id, assigned_member_id, kind, subject_type) AS (VALUES (?, ?, ?, ?, ?, ?, ?))
    SELECT (${jobConversationSql('t', { booking: 't.booking_id', user: '?', requireCurrentPost: requiresAssignmentPost })}) AS id FROM t`,
  [current.id, current.product_id, organizationId, view.booking_id, current.assigned_member_id, current.kind, current.subject_type, viewer.principal.userId]) : null
  const conversationId = thread?.id
  if (authored && !conversationId) fail(422, 'TASK_OUTCOME_REQUIRES_CONVERSATION', 'Notes, photos and a checklist need the job’s team conversation', checked ? 'checklist' : photos.length ? 'photos' : 'note')
  if (!conversationId && requiresAssignmentPost) jobConversationPending(viewer)
  const assetIds = await uploadMessagePhotos(db, input.env, organizationId, photos, { source: 'uploaded', userId: viewer.principal.userId },
    MAX_MESSAGE_PHOTOS + itemOrder.length, 'cloudflare_r2').catch((error: unknown) => {
    if (error instanceof MessagePhotoRejection) throw new HTTPError({ statusCode: 422, message: error.message, data: { code: 'INVALID_PHOTO', field: 'photos' }, cause: error })
    throw error
  })
  // The submission names each item's photo by the asset it became.
  const submission: ChecklistSubmission | null = checked ? { ...checked, note, items: checked.items.map(item => ({ ...item, photo_id: itemOrder.includes(item.id) ? assetIds[itemOrder.indexOf(item.id)]! : null })) } : null
  const body = submission ? submissionBody(submission) : skippedChecklist ? [WITHOUT_CHECKLIST, note].filter(Boolean).join('\n') : authored ? note : input.status === 'done' ? 'Done' : 'Skipped'
  // The person's own message in the job's conversation, written by the one message writer.
  const message = conversationId ? messageQueries({
    conversationId, authorKind: 'member', authorUserId: viewer.principal.userId,
    body, dedupeKey: `task-closed:${taskId}:${current.version + 1}`, occurredAt: now,
    ...(authored ? { payload: {
      task_outcome: true,
      ...(submission ? { checklist: submission, timezone: current.timezone } : {}),
      ...(skippedChecklist ? { checklist_skipped: true } : {}),
    } } : {}),
    guard: participantGuard('c', viewer.principal.userId, 'member'),
  }) : null
  try {
    await executeBatch(db, [{
      query: `UPDATE tasks SET status = ?, closed_at = ?, closed_by_user_id = ?, version = version + 1, updated_at = ?
        WHERE organization_id = ? AND id = ? AND version = ? AND status = 'open'${requiresAssignmentPost ? `
          AND (${jobConversationSql('tasks', { booking: jobBookingIdSql('tasks'), user: '?', requireCurrentPost: true })}) = ?` : ''}`,
      params: [input.status, now, viewer.principal.userId, now, organizationId, taskId, current.version,
        ...requiresAssignmentPost ? [viewer.principal.userId, conversationId] : []],
    },
    // If the task changed or its required assignment was withdrawn, fail before writing the close event or message.
    { query: "SELECT CASE WHEN changes() = 1 THEN NULL ELSE json('TASK_VERSION_CONFLICT') END" },
    taskEventQuery(viewer, current, input.status === 'done' ? 'task.completed' : 'task.skipped', { after: { status: input.status } }),
    ...message?.queries ?? [],
    ...(message ? [
      { query: "SELECT CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id = ?) THEN NULL ELSE json('TASK_THREAD_ACCESS_CHANGED') END", params: [message.id] },
      ...messagePhotoPlacements(organizationId, message.id, assetIds, now),
      ...[...new Set(submission?.items.flatMap(item => item.reference_photo ? [item.reference_photo.id] : []) ?? [])].map((assetId, sortOrder) =>
        buildMediaPlacementInsertQuery({ organizationId, ownerType: 'message', ownerId: message.id, slot: 'checklist_references', assetId, sortOrder, createdAt: now })),
    ] : [])], { operation: input.status === 'done' ? 'Complete task' : 'Skip task' })
  } catch (error) {
    await discardMessagePhotos(db, input.env, organizationId, assetIds, viewer.principal.userId, error)
    if (/malformed JSON/.test(error instanceof Error ? error.message : String(error))) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'task')
    throw error
  }
  if (conversationId) await publishConversationEvent(input.env, db, { conversationId, type: 'MESSAGE_CREATE' })
  return afterWrite(db, viewer, taskId)
}

export async function reopenTask(db: DbClient, viewer: TaskViewer, taskId: string, body: Record<string, unknown>): Promise<TaskView> {
  const current = await readTaskRow(db, viewer, taskId)
  const { view } = present(current, viewer, await loadContext(db, viewer, [current]), new Date())
  if (!view.can.reopen) fail(409, 'TASK_NOT_REOPENABLE', 'Only a task a person closed can be reopened, by them or a manager', 'status')
  if (body.version !== current.version) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'version')
  const now = new Date().toISOString()
  const results = await executeBatch(db, [{
    query: `UPDATE tasks SET status = 'open', closed_at = NULL, closed_by_user_id = NULL, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND id = ? AND version = ? AND status IN ('done', 'skipped')`,
    params: [now, viewer.principal.organizationId, taskId, current.version],
  }, taskEventQuery(viewer, current, 'task.reopened', { before: { status: current.status } })], { operation: 'Reopen task' })
  if (results[0]?.meta.changes !== 1) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'version')
  return afterWrite(db, viewer, taskId)
}


// ---------------------------------------------------------------------------
// A cleaner accepts a clean, or hands it back (#2091 section 8). Turno's
// primaries and backups, with the home's team as the list: Can't do it hands
// the clean to the home's next cleaner, then to its host. A direct answer
// writes one line in the job's conversation with the task.
// ---------------------------------------------------------------------------

const DECLINE_REASON_MAX = 500

export const acceptedCleanLine = (name: string) => `${name} accepted this clean.`

function jobConversationPending(viewer: TaskViewer): never {
  const { event } = viewer.principal
  fail(409, 'JOB_CONVERSATION_PENDING', platformText(event ? applicationLocale(event) : 'en', 'cms.task_conversation_unavailable'), 'task_id')
}

async function memberFirstName(db: DbClient, viewer: TaskViewer): Promise<string> {
  const row = await queryFirst<{ name: string }>(db, 'SELECT u.name FROM user u WHERE u.id = ?', [viewer.principal.userId])
  if (!row) throw new Error(`User ${viewer.principal.userId} is missing`)
  return firstName(row.name)
}

/**
 * The line a job's answer writes into the conversation that carries the job now, for the batch that
 * changes the task, addressed to everyone else in it. Direct answers require a posted assignment. An offer claimed before its
 * assignment is posted is announced by that first post.
 */
async function jobEntryQueries(db: DbClient, viewer: TaskViewer, task: TaskRow, body: string, payload: Record<string, unknown>, now: string, { allowUnposted = false } = {}): Promise<BatchQuery[]> {
  const { organizationId, userId } = viewer.principal
  const reader = { booking: jobBookingIdSql('t'), user: '?', requireCurrentPost: true }
  const conversation: BatchQuery = {
    query: `(SELECT (${jobConversationSql('t', reader)}) FROM tasks t WHERE t.organization_id = ? AND t.id = ?)`,
    params: [userId, organizationId, task.id],
  }
  let conversationId: string | BatchQuery = conversation
  if (!allowUnposted) {
    const thread = await queryFirst<{ id: string | null }>(db, `SELECT ${conversation.query} AS id`, conversation.params)
    if (!thread?.id) jobConversationPending(viewer)
    conversationId = thread.id
  }
  const entry = messageQueries({ conversationId, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: null, body,
    dedupeKey: `task-response:${task.id}:${task.version + 1}`, occurredAt: now,
    payload: { key: `response:${task.id}:${task.version + 1}`, task_id: task.id, member_id: viewer.memberId, ...payload } })
  // Addressed in the same batch: an offer's conversation is only named once the batch runs.
  return [...entry.queries, {
    query: `UPDATE messages SET payload_json = json_set(payload_json, '$.to', json((SELECT json_group_array(seat.user_id) FROM conversation_participants seat
      WHERE seat.conversation_id = messages.conversation_id AND seat.role = 'member' AND seat.user_id IS NOT ?))) WHERE id = ?`,
    params: [userId, entry.id],
  }]
}

/** Accept a clean given to you, or take one offered to the home's cleaners. */
export async function acceptTask(db: DbClient, viewer: TaskViewer, taskId: string, body: Record<string, unknown>): Promise<TaskView> {
  await assertRoleAllows({ ...viewer.principal, permissions: { task: ['complete'] } })
  const current = await readTaskRow(db, viewer, taskId)
  if (current.kind !== 'turnover') fail(422, 'TASK_NOT_ACCEPTABLE', 'Only a clean is accepted', 'task_id')
  if (body.version !== current.version) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'version')
  if (current.status !== 'open') fail(409, 'TASK_CLOSED', `This task is already ${current.status}`, 'status')
  if (current.claim_role !== null && current.accepted_member_id === null) return claimTask(db, viewer, taskId, body.version)
  if (current.accepted_member_id === viewer.memberId) return getTask(db, viewer, taskId)
  if (!present(current, viewer, await loadContext(db, viewer, [current]), new Date()).view.can.accept) fail(403, 'TASK_SCOPE_DENIED', 'This clean is not yours to accept', 'task_id')
  const now = new Date().toISOString()
  const entry = await jobEntryQueries(db, viewer, current, acceptedCleanLine(await memberFirstName(db, viewer)), { task_response: 'accepted' }, now)
  await executeBatch(db, [{
    query: `UPDATE tasks SET accepted_member_id = ?, accepted_at = ?, claim_role = NULL, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND id = ? AND version = ? AND status = 'open' AND assigned_member_id = ?`,
    params: [viewer.memberId, now, now, viewer.principal.organizationId, taskId, current.version, viewer.memberId],
  }, { query: "SELECT CASE WHEN changes() = 1 THEN NULL ELSE json('TASK_VERSION_CONFLICT') END" },
  taskEventQuery(viewer, current, 'task.updated', { after: { accepted_member_id: viewer.memberId } }, false), ...entry], { operation: 'Accept task' }).catch(versionConflict)
  return afterWrite(db, viewer, taskId)
}

function versionConflict(error: unknown): never {
  if (/malformed JSON/.test(error instanceof Error ? error.message : String(error))) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'version')
  throw error
}

/**
 * Can't do it: offer the clean to the other cleaners or hand it to the next one, depending on
 * the home. The host holds it while offered and keeps it when nobody else is eligible.
 */
export async function declineTask(db: DbClient, viewer: TaskViewer, taskId: string, body: Record<string, unknown>): Promise<TaskView> {
  await assertRoleAllows({ ...viewer.principal, permissions: { task: ['complete'] } })
  const current = await readTaskRow(db, viewer, taskId)
  if (current.kind !== 'turnover') fail(422, 'TASK_NOT_ACCEPTABLE', 'Only a clean is handed on', 'task_id')
  if (body.version !== current.version) fail(409, 'TASK_VERSION_CONFLICT', 'This task changed since you opened it; reload it and try again', 'version')
  if (current.status !== 'open') fail(409, 'TASK_CLOSED', `This task is already ${current.status}`, 'status')
  if (current.claim_role !== null && current.accepted_member_id === null) fail(409, 'TASK_CLAIM_UNAVAILABLE', 'This clean is already offered', 'task_id')
  if (!present(current, viewer, await loadContext(db, viewer, [current]), new Date()).view.can.decline) fail(403, 'TASK_SCOPE_DENIED', 'This clean is not yours to hand on', 'task_id')
  const reason = text(body.reason, 'reason', DECLINE_REASON_MAX)
  const organizationId = viewer.principal.organizationId
  const [cleanerRows, hostRows] = (await executeBatch(db, [
    // The home's cleaners in their order.
    { query: `SELECT ordered.member_id, ${turnoverDeclinedSql('t', 'ordered.member_id')} AS declined
      FROM tasks t, (${homeCleanersSql('?', '?')}) ordered
      WHERE t.organization_id = ? AND t.id = ?`, params: [organizationId, current.product_id, organizationId, taskId] },
    { query: `SELECT m.id AS member_id, c.offer_cleans_on_decline OR c.offer_cleans_to_all AS offer
      FROM product_booking_configs b JOIN member m ON m.id = ${jobAssigneeSql('b.organization_id', 'b.assigned_member_id')}
      JOIN product_stay_configs c ON c.organization_id = b.organization_id AND c.product_id = b.product_id
      WHERE b.organization_id = ? AND b.product_id = ?`, params: [organizationId, current.product_id] },
  ], { operation: 'Read who cleans next' })).map(result => result.results)
  const host = hostRows![0] as { member_id: string; offer: number } | undefined
  if (!host) throw new Error(`Home ${current.product_id} has no host`)
  const cleaners = cleanerRows as Array<{ member_id: string; declined: number }>
  const at = cleaners.findIndex(cleaner => cleaner.member_id === viewer.memberId)
  const offered = Boolean(host.offer && cleaners.some(cleaner => cleaner.member_id !== viewer.memberId && !cleaner.declined))
  const next = host.offer ? host : cleaners[at + 1] ?? host
  const now = new Date().toISOString()
  const who = await memberFirstName(db, viewer)
  // Who has it now is the job's next notice in the same conversation.
  const entry = await jobEntryQueries(db, viewer, current, `${who} can’t do it${reason ? `: ${reason}` : ''}.`, { task_response: 'declined', reason, name: who }, now)
  await executeBatch(db, [{
    query: `UPDATE tasks SET assigned_member_id = ?, accepted_member_id = NULL, accepted_at = NULL, claim_role = ?, version = version + 1, updated_at = ?
      WHERE organization_id = ? AND id = ? AND version = ? AND status = 'open' AND assigned_member_id = ? RETURNING id AS changed_task_id`,
    params: [next.member_id, offered ? 'cleaner' : null, now, organizationId, taskId, current.version, viewer.memberId],
  }, { query: "SELECT CASE WHEN changes() = 1 THEN NULL ELSE json('TASK_VERSION_CONFLICT') END" },
  taskEventQuery(viewer, current, 'task.assigned', { before: { assigned_member_id: viewer.memberId }, after: { assigned_member_id: next.member_id, declined: reason } }, false),
  ...entry], { operation: 'Hand on task' }).catch(versionConflict)
  const env = viewer.principal.env as CloudflareEnv
  await publishChangedJobs(env, organizationId, [taskId])
  await publishBusinessInvalidation(env, organizationId)
  // It is no longer theirs to read through their scope: they get it as it now stands, held by someone else.
  return taskViewForUser(db, env, organizationId, taskId, viewer.principal.userId)
}
