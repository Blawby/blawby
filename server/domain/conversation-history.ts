import { unpostedSendSql, markedUnpostedSendSql, notDeliveredSql } from '~/server/domain/guest-threads/repository'
import { platformText } from '~/shared/platform-locales'
import { bookingEditorPath, conversationDeliveryFailed, guestConversationPath } from '~/shared/messages-contract'
import { workspaceOperationsReadPermission, roleMatchesSql, rolesAllowing, workspaceOperationsRoles } from '~/utils/organization-access'
import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, rowsJson, type BatchQuery, type DbClient } from '~/server/db'
import { PLATFORM_MESSAGE_AUTHOR_KINDS_SQL, isPlatformMessageAuthor, type ConversationEntriesPage, type ConversationEntry, type ConversationHeader, type ConversationMessage, type ConversationPage, type ConversationViewerRole, type MessageLink } from '~/shared/messages-contract'
import { taskReportAction } from '~/server/utils/task-form'
import { guestMessageBookingJoinsSql, guestMessageBookingJsonSql, scheduledGuestMessageText, type GuestMessageBooking } from './guest-message-variables'
import { sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { scheduledMessagesLink } from '~/shared/inbox-screen'
import { accountActivityPath } from '~/shared/account-activity'
import { formatFormAnswer } from '~/shared/form-questions'
import type { BookingStatus } from '~/shared/bookings'
import { mediaStillUrl, type MediaPresentation } from '~/shared/media-placement-contract'
import type { ProductKind } from '~/shared/product-details'
import { dateTimeFormat, formatCalendarRange, formatTimestamp, localDateAt } from '~/utils/timezone'
import { resolveBookingPresentation } from '~/server/utils/booking-presentation'
import { productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { bookingOperationsScope, conversationBookingDetailsSql, conversationGroupCapabilities, ownConversationBookingSql, roleAllows } from '~/server/utils/member-access'
import {
  conversationAccessDenied, conversationAccessFromRow, conversationAccessQuery, conversationParticipantsSql, guestVisibleSql, isEventMessage, MEMBER_REPLY_EVENT, messageRole,
  channelSenderName, MIRRORED_EVENT, OPENING_EVENT, parseMessagePayload, participantGuard, SCHEDULED_MESSAGE_EVENT, SUBMISSION_EVENT, AIRBNB_SUPPORT_CONVERSATION_SQL,
  isHelpFormCase, type ConversationAccessRow, type ConversationParticipantRow, type ConversationRow, type ConversationWindow, type MessageRow,
} from './conversations'
import { conversationDeliveryReceipt, conversationReplyDeliveries, sendFailureSentence, conversationGuestName } from './guest-threads/inbox'
import { calendarDate, conversationEventActor, conversationEventText, entryText, firstName, jobNotice, type JobFacts, messageDayWords, providerInstant, stayWhen } from './guest-threads/presentation'
import { conversationHistorySql, conversationMessage, projectConversationHistory, type ConversationHistory, type HistoryRow } from './conversation-history-data'
import { ONGOING_RENT_SQL } from './payments'
import { groupConversationEntries, messageTimes } from '~/shared/message-times'
import { readConversationEnrichment, threadDeliveriesQuery } from './guest-threads/deliveries'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import { bookingConfirmedAtSql, bookingDay, parseGuestRequest, participantLabel, stayRequestPayBySql, stayRequestProgress, stayRequestRespondBySql } from './requests'
import { hostHoldsCleanSql, jobAssigneeSeatedSql, jobBookingIdSql, jobPostAssigneeSql, jobPostMatchSql, JOB_TASK_KINDS, jobLineText, type JobLine, jobReminderText, OWED_FIRST_SQL, owedTaskSql, owedWork, type OwedTask, PRIORITY_TASK_KINDS, type PriorityTaskKind, taskScopeSql, turnoverDetail, turnoverGuestSql, turnoverWindow, withClock, type JobReminder, type TaskKind, type TurnoverTiming } from './tasks'
import { submissionView, submittedReferencePhotos } from './turnover-checklists'
import type { ChecklistPhoto } from '~/shared/turnover-checklist'

type TranscriptViewer = BatchedViewer & { conversationId: string; userId: string }
/** The reader and conversation as values, or as the SQL that reads them in the batch the page's statements ride in. */
type BatchedViewer = { conversationId: string | BatchQuery; userId: string | BatchQuery; organizationId?: string | BatchQuery; locale?: string
  /** The page the installed iPhone and Android apps read. They title every `support` conversation Airbnb Support, so a help-page case is a guest's there. */
  installedApp?: boolean }
type MessageContext = Pick<ConversationHistory, 'photos' | 'deliveriesByMessage'> & Partial<Pick<ConversationHistory, 'files'>>
/** How many failed scheduled messages a thread shows; the outbox lists every one. */
const FAILED_SENDS_SHOWN = 20

type HistoryContext = { order_id: string | null; order_number: number | null; vertical: string | null; product_kind: ProductKind | null; organization_name: string; organization_slug: string; timezone: string; record_title: string | null; location_title: string | null; session: string | null; session_guests: string | null; place_product_id: string | null; place_location_id: string | null; booking_type: 'booking' | 'stay' | null; can_read_booking: number; support: number; airbnb: number; social: 'instagram' | 'facebook' | null; roster: string | null; readers: string | null; work: string | null; review: number | null; reservation: string | null; failed_sends: string | null; not_delivered: number; source_locales: string | null; manages_messages: number }

type ConversationTurnover = TurnoverTiming & { home: string | null; guest: string | null; checkout_at: string | null; checkout_timezone: string | null }
type ConversationJob = { task_id: string; version: number; post: { id: string; turnover: ConversationTurnover | null } | null; respond: 0 | 1; has_checklist: 0 | 1 }

type ReservationFacts = {
  created_at: string; starts_at: string; ends_at: string; timezone: string; party_size: number; status: BookingStatus; stay: 0 | 1; product_kind: ProductKind; vertical: string | null
  trip: { location: string | null; cover: MediaPresentation | null; actual_check_out_date: string | null; ongoing_rent: 0 | 1; respond_by: string | null; pay_by: string | null } | null
  confirmation: { at: string; message_id: string; event: 'booking.confirm' | 'payment.payment_captured' } | null
  /** Whether the booking was ever confirmed: a cancellation does not unsay it. */
  was_confirmed: 0 | 1
}

function reservationInThread(context: HistoryContext, viewer: { conversation: ConversationRow; role: ConversationViewerRole }, now: Date, locale: string): ConversationHeader['reservation'] {
  if (!context.reservation) return undefined
  const facts = JSON.parse(context.reservation) as ReservationFacts
  const { role, conversation } = viewer
  const at = facts.confirmation?.at ?? facts.created_at
  const from = bookingDay(facts.starts_at, facts.timezone)
  const dates = facts.stay ? formatCalendarRange(from, bookingDay(facts.ends_at, facts.timezone), locale) : calendarDate(from, locale)
  const summary = [context.record_title, dates].filter(Boolean).join(' · ')
  let confirmation = null
  if (facts.was_confirmed === 1 && conversation.kind === 'booking') {
    // A stay is a reservation of guests; anything else is named as its business names it: a law firm's consultation of clients.
    const words = facts.stay ? null : resolveBookingPresentation(facts.product_kind, facts.vertical, locale)
    const party = words ? words.formatCount(facts.party_size) : platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count: facts.party_size, value: facts.party_size })
    const booking = words?.noun ?? platformText(locale, 'cms.reservation')
    confirmation = { message_id: facts.confirmation?.event === 'booking.confirm' ? facts.confirmation.message_id : null, text: role === 'guest'
      ? platformText(locale, 'cms_metadata.messages.your_booking_is_confirmed_for_party_on_dates', { booking, party, dates })
      : platformText(locale, 'cms_metadata.messages.booking_confirmed_for_party_on_dates', { booking: words?.label ?? platformText(locale, 'cms_metadata.stay.reservation'), party, dates }) }
  }
  const reservation: NonNullable<ConversationHeader['reservation']> = {
    at, summary, day: messageTimes(context.timezone, now, locale, messageDayWords(locale)).day(new Date(at)), confirmation,
  }
  if (facts.trip) {
    if (!context.record_title) throw new Error('The reservation has no listing name')
    const { location, cover, actual_check_out_date, ongoing_rent, respond_by, pay_by } = facts.trip
    const checkout = actual_check_out_date ?? bookingDay(facts.ends_at, facts.timezone)
    const today = localDateAt(now, facts.timezone)
    const ongoing = ongoing_rent === 1
    const { request_status } = stayRequestProgress({ status: facts.status, respond_by, pay_by })
    let status: string
    if (facts.status === 'cancelled') status = platformText(locale, 'stay.phase_cancelled')
    else if (facts.status === 'pending') status = platformText(locale, request_status ? `stay.${request_status}` : role === 'member' ? 'stay.phase_pending' : 'cms_metadata.messages.request')
    else if (ongoing) status = platformText(locale, 'cms.rent_month_to_month')
    else if (today > checkout) status = platformText(locale, 'stay.phase_past')
    else status = stayWhen(from, checkout, now, facts.timezone, locale) ?? platformText(locale, 'cms.confirmed')
    const end = ongoing ? from : checkout
    const year = today.slice(0, 4)
    const range = dateTimeFormat(locale, { calendar: 'gregory', timeZone: 'UTC', month: 'short', day: 'numeric',
      ...(!from.startsWith(year) || !end.startsWith(year) ? { year: 'numeric' } : {}) })
    const tripDates = range.formatRange(new Date(from), new Date(end))
    reservation.trip = { heading: platformText(locale, 'cms.trip_details'), location, status, dates: tripDates, name: context.record_title, image: mediaStillUrl(cover) }
  }
  return reservation
}

/** The class or experience date a session's conversation is for, and when it is, in its own clock. */
function sessionInThread(value: string | null, locale: string): ConversationHeader['session'] {
  if (value === null) return null
  const session = JSON.parse(value) as { id: string; product_id: string; starts_at: string; timezone: string }
  return {
    id: session.id, product_id: session.product_id, date: bookingDay(session.starts_at, session.timezone),
    when: formatTimestamp(session.starts_at, locale, session.timezone, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  }
}

function presentMessage(message: Pick<MessageRow, 'id' | 'sequence' | 'event_name' | 'author_kind'>, context: MessageContext, input: {
  author: string; viewerRole: ConversationViewerRole; guestName: string; authorUserId: string | null
  side: ConversationMessage['side']; body: string | null; sentAt: string; automatic: boolean; showAlerts: boolean
  /** The viewer may send this message again: their workspace's reply, or an automatic one they manage. */
  resendable: boolean
  unshownFiles?: number
}, locale: string): ConversationMessage {
  const deliveries = input.viewerRole === 'member' ? context.deliveriesByMessage.get(message.id) : undefined
  const projected = conversationMessage({
    id: message.id, sequence: message.sequence, authorUserId: input.authorUserId, authorKind: message.author_kind, side: input.side, author: input.author,
    automatic: input.automatic, sentAt: input.sentAt, body: input.body, attachments: context.photos.get(message.id) ?? [], files: context.files?.get(message.id) ?? [],
    deliveries: input.showAlerts ? deliveries?.filter(delivery => delivery.purpose === 'owner_alert') : deliveries ? conversationReplyDeliveries(deliveries) : undefined,
    unshownFiles: input.unshownFiles, locale,
  })
  if (deliveries) {
    projected.receipt = conversationDeliveryReceipt(deliveries, input.guestName, locale)
    const replies = conversationReplyDeliveries(deliveries)
    if (replies.some(delivery => delivery.marked === 1)) projected.not_delivered = true
    // Try again stays on whatever still reads Not delivered, dismissed or answered since. It sends the
    // recorded text and photos on the channel the reply was sent through.
    projected.retryable = input.resendable && replies.some(delivery => delivery.status === 'failed' || (delivery.status === 'pending' && Boolean(delivery.error)))
      && Boolean(projected.body?.trim() || projected.photos.length)
  }
  return projected
}

/** What became of a team message, under the sender's newest one: sent, then who has read it. */
function teamReceipt(sequence: number, userId: string, readers: readonly { user_id: string; name: string; sequence: number }[], locale: string): string {
  const read = readers.filter(reader => reader.user_id !== userId && reader.sequence >= sequence).map(reader => firstName(reader.name))
  return read.length ? platformText(locale, 'cms_metadata.messages.read_by_guest', { guest: read.join(', ') }) : platformText(locale, 'cms_metadata.messages.sent')
}

/** Settle the optimistic send from the same projection used by history. */
export async function projectSentConversationMessage(
  db: DbClient,
  env: MediaLinkEnv,
  input: { message: MessageRow; userId: string; role: ConversationViewerRole; conversation: ConversationRow },
  senderName: string,
  locale: string = 'en',
): Promise<ConversationMessage> {
  const { message, conversation, role, userId } = input
  if (message.conversation_id !== conversation.id || message.organization_id !== conversation.organization_id) conversationAccessDenied()
  const guard = participantGuard('c', userId, role)
  const ids = [message.id]
  const [photosAndDeliveries, authorized] = await Promise.all([
    readConversationEnrichment(db, env, ids, [], role === 'member' ? threadDeliveriesQuery(conversation.id, ids) : null),
    queryFirst(db, `SELECT 1 FROM conversations c WHERE c.id = ? AND ${guard.sql}`, [conversation.id, ...guard.params]),
  ])
  if (!authorized) conversationAccessDenied()
  const projected = presentMessage(message, photosAndDeliveries, {
    author: message.author_user_id === userId ? platformText(locale, 'cms.you_08b041') : senderName, viewerRole: role,
    guestName: conversation.kind === 'session' ? platformText(locale, 'cms_metadata.messages.guests') : role === 'member' && conversation.kind !== 'team' ? participantLabel(parseGuestRequest(conversation)) : senderName,
    authorUserId: message.author_user_id, body: message.body, side: message.author_kind === 'guest' ? 'guest' : 'business',
    sentAt: message.occurred_at, automatic: false, showAlerts: conversation.kind === 'team', resendable: message.event_name === MEMBER_REPLY_EVENT,
  }, locale)
  if (conversation.kind === 'team' && message.author_user_id === userId) projected.receipt = teamReceipt(message.sequence, userId, [], locale)
  return projected
}

function presentEntries(
  viewer: { conversation: ConversationRow; userId: string; role: ConversationViewerRole }, history: ConversationHistory,
  context: HistoryContext & { guestName: string; contactAnswers: string[]; references: ReadonlyMap<string, ChecklistPhoto>; turnovers: ReadonlyMap<string, ConversationTurnover>
    /** A session guest's message is named as its booking names them. */
    sessionGuestName: (message: Pick<MessageRow, 'author_kind' | 'author_user_id' | 'payload_json'>) => string | null }, now: Date, locale: string,
): ConversationEntry[] {
  const { conversation, userId, role } = viewer
  const { guestName, airbnb, contactAnswers } = context
  const readers = conversation.kind === 'team' && context.readers !== null ? JSON.parse(context.readers) as { user_id: string; name: string; sequence: number }[] : null
  const guestViewer = role === 'guest'
  const items: Exclude<ConversationEntry, { type: 'day' }>[] = []
  let newestBusiness: ConversationMessage | undefined
  const times = messageTimes(context.timezone, now, locale, messageDayWords(locale))
  for (const message of history.entries) {
    const mirrored = message.event_name === MIRRORED_EVENT
    const scheduled = message.event_name === SCHEDULED_MESSAGE_EVENT
    const automatic = scheduled || (message.event_name === null && isPlatformMessageAuthor(message.author_kind))
    const opening = message.event_name === OPENING_EVENT || message.event_name === SUBMISSION_EVENT
    const authorKind = messageRole(message, conversation.user_id)
    const name = context.sessionGuestName(message) ?? (message.author_user_id === null ? null : history.actors.get(message.author_user_id) ?? null)
    const mine = message.author_user_id === userId
    if (isEventMessage(message)) {
      // Every party to an agreement signs as themselves, so its record names each one.
      const actor = conversationEventActor(message, { userId, primaryGuestId: conversation.user_id, buyer: guestViewer, name, guestName, organizationName: context.organization_name })
      const conditionReport = guestViewer && (message.event_name === 'agreement.signed' || message.event_name === 'agreement.stored')
        && parseMessagePayload(message).condition_report === true
      items.push({ type: 'event', id: message.id, sequence: message.sequence, sent_at: message.occurred_at,
        text: conversationEventText(message, actor, guestName, guestViewer, Boolean(airbnb), locale, context.product_kind, context.vertical, context.order_number, mine ? undefined : { userId, booker: guestViewer && conversation.user_id === userId }),
        ...(message.event_name === 'agreement.sent' ? { agreement: true as const } : {}),
        ...conditionReport ? { link: { label: platformText(locale, 'cms.condition_move_in'), endpoint: `/api/messages/${encodeURIComponent(conversation.id)}/condition-report` } } : {} })
      continue
    }
    const payload = parseMessagePayload(message)
    const support = mirrored && isPlatformMessageAuthor(authorKind)
    const providerName = mirrored ? channelSenderName(payload) : null
    const side = authorKind === 'guest' || opening || support ? 'guest' : 'business'
    const authorUserId = guestViewer && (!mine || authorKind !== 'guest') ? null : message.author_user_id
    const author = support ? providerName || platformText(locale, 'cms.airbnb_support')
      : side === 'guest' ? guestViewer && (mine || opening) ? platformText(locale, 'cms.you_08b041') : providerName || (message.author_user_id !== conversation.user_id && name && (conversation.kind === 'session' && guestViewer ? firstName(name) : name)) || guestName
        : guestViewer ? context.organization_name
          : scheduled ? platformText(locale, 'cms_metadata.messages.automatic')
            : mine ? platformText(locale, 'cms.you_08b041') : mirrored ? providerName || context.organization_name : name ? (conversation.kind === 'team' ? name : firstName(name)) : isPlatformMessageAuthor(message.author_kind) ? platformText(locale, 'cms_metadata.messages.sent_automatically') : platformText(locale, 'cms_metadata.messages.deleted_account')
    const photos = history.photos.get(message.id)?.length ?? 0
    const links = mirrored && Array.isArray(payload.attachments) ? payload.attachments.length : 0
    const unshownFiles = Math.max(links - photos, 0) + (Array.isArray(payload.unshownFiles) ? payload.unshownFiles.length : 0)
    let body = message.event_name === SUBMISSION_EVENT && contactAnswers.length
      ? [entryText(message.body), ...contactAnswers].filter(Boolean).join('\n\n') || null
      : payload.reminder ? jobReminderText(payload.reminder as JobReminder, locale)
      : payload.line ? jobLineText(payload.line as JobLine, message.body ?? '', locale)
        : payload.job && typeof payload.key === 'string' && !payload.key.startsWith('job:') ? jobNotice(payload.job as JobFacts, false, locale) : message.body
    const turnover = context.turnovers.get(message.id)
    if (turnover) {
      if (!turnover.home || !turnover.checkout_timezone || !body) throw new Error('The active turnover card could not be read')
      const checkoutDay = turnover.checkout_at === null ? null : bookingDay(turnover.checkout_at, turnover.checkout_timezone)
      const window = turnoverWindow(turnover, checkoutDay, locale)
      const guest = turnover.guest ? firstName(turnover.guest) : platformText(locale, 'cms.guest')
      // The first line describes the current window. The notes and handover reasons are as posted.
      body = [turnoverDetail(window, turnover.home, guest, locale), ...body.split('\n').slice(1)].join('\n')
    }
    if (!entryText(body) && !photos && !history.files.get(message.id)?.length && !unshownFiles) continue
    const sentAt = mirrored && typeof payload.provider_inserted_at === 'string' ? providerInstant(payload.provider_inserted_at) : message.occurred_at
    const projected = presentMessage(message, history, { author, viewerRole: role, guestName, authorUserId, side, sentAt, body,
      automatic, showAlerts: conversation.kind === 'team', unshownFiles,
      resendable: message.event_name === MEMBER_REPLY_EVENT || (scheduled && context.manages_messages === 1) }, locale)
    projected.job = isPlatformMessageAuthor(message.author_kind) && typeof payload.key === 'string' && payload.key.startsWith('job:')
    if (projected.job) {
      projected.job_status = message.job_status ?? null
      projected.job_confirmation = message.job_confirmation ?? null
    }
    // A turnover checklist submitted with Done is the closer's message with its answers.
    if (payload.checklist !== undefined) {
      const checklist = submissionView(payload.checklist, history.photos.get(message.id) ?? [], context.references)
      if (!checklist) throw new HTTPError({ statusCode: 500, message: `Message ${message.id} carries a checklist that cannot be read`, data: { code: 'INVALID_CHECKLIST_SUBMISSION', entry_id: message.id } })
      projected.checklist = checklist
      // Older submissions without a provable home zone still have their recorded UTC instant.
      const zone = message.checklist_timezone
      projected.time = zone === null
        ? formatTimestamp(message.occurred_at, locale, 'UTC', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
        : formatTimestamp(message.occurred_at, locale, zone, { hour: 'numeric', minute: '2-digit' })
      if (message.assigned_user_id && role === 'member') projected.assigned_user_id = message.assigned_user_id
    }
    // An Instagram or Facebook comment says it is one, and links the post it is under.
    const comment = payload.comment && typeof payload.comment === 'object' ? payload.comment as { permalink?: unknown } : null
    if (comment) projected.comment = { label: platformText(locale, 'cms.commented_on_your_post'), permalink: typeof comment.permalink === 'string' ? comment.permalink : null }
    if (payload.links) projected.links = payload.links as MessageLink[]

    if (readers && mine) projected.receipt = teamReceipt(message.sequence, userId, readers, locale)
    if (side === 'business') {
      if (newestBusiness && !conversationDeliveryFailed(newestBusiness.deliveries)) newestBusiness.receipt = null
      newestBusiness = projected
    }
    items.push(projected)
  }
  return groupConversationEntries(items, times)
}

/** One authorization snapshot, indexed window and roster for web, native and MCP. */
export async function loadConversationPage(db: DbClient, env: MediaLinkEnv, viewer: TranscriptViewer, window: ConversationWindow & { before: null }, now?: Date): Promise<ConversationPage>
export async function loadConversationPage(db: DbClient, env: MediaLinkEnv, viewer: TranscriptViewer, window: ConversationWindow & { before: number }, now?: Date): Promise<ConversationEntriesPage>
export async function loadConversationPage(db: DbClient, env: MediaLinkEnv, viewer: TranscriptViewer, window: ConversationWindow, now?: Date): Promise<ConversationPage | ConversationEntriesPage>
export async function loadConversationPage(
  db: DbClient, env: MediaLinkEnv, viewer: TranscriptViewer, window: ConversationWindow, now = new Date(),
): Promise<ConversationPage | ConversationEntriesPage> {
  const page = prepareConversationPage(viewer, window, now)
  return page.read(db, env, await executeBatch(db, page.queries, { operation: 'Read conversation' }), viewer.userId)
}

/** A conversation page's one statement: the authorized conversation with its window of messages, and how its row reads for the reader. */
export function prepareConversationPage({ conversationId, userId, organizationId, locale = 'en', installedApp }: BatchedViewer, window: ConversationWindow, now = new Date(), messageId?: string) {
  const head = window.before === null
  const workspace = organizationId !== undefined
  const access = conversationAccessQuery(userId, conversationId, organizationId)
  const visible = workspace ? '1' : `(c.viewer_role = 'member' OR ${guestVisibleSql('m', 'c.user_id = c.viewer_user_id')})`
  const historyQuery = conversationHistorySql(window, { query: visible }, 'c')
  // An assignment post can be older than the first page. Read it in the same authorized window without moving the Earlier messages cursor.
  const focused = head && messageId ? conversationHistorySql({ before: null, limit: 1 }, {
    query: `${visible} AND c.kind = 'team' AND m.id = ?`, params: [messageId],
  }, 'c') : null
  const header: BatchQuery = {
    query: `WITH authorized AS MATERIALIZED (${access.query})
      SELECT c.*, ord.number AS order_number, CASE WHEN b.id IS NOT NULL THEN booked.kind END AS product_kind, o.vertical, o.name AS organization_name, o.slug AS organization_slug, COALESCE(l.timezone, b.timezone, o.timezone) AS timezone,
        CASE WHEN c.viewer_role = 'member' THEN ${AIRBNB_SUPPORT_CONVERSATION_SQL('c')} ELSE 0 END AS support,
        -- Who may send an automatic message again: whoever may change them.
        CASE WHEN c.viewer_role = 'member' THEN ${roleMatchesSql('c.member_role', rolesAllowing({ operations: ['update'] }))} ELSE 0 END AS manages_messages,
        -- The order a buyer's conversation is about, for the people who send it.
        ${head ? "CASE WHEN c.viewer_role = 'member' AND c.kind = 'contact' THEN ord.id END" : 'NULL'} AS order_id,
        CASE WHEN c.viewer_role = 'member' AND c.kind = 'booking'
          THEN COALESCE(channel.provider = 'channex', 0) OR COALESCE(b.owner = 'channel', 0)
          ELSE 0 END AS airbnb,
        CASE WHEN c.viewer_role = 'member' AND c.kind = 'booking' AND channel.provider IN ('instagram', 'facebook') THEN channel.provider END AS social,
        ${head && !workspace ? `CASE WHEN c.viewer_role = 'guest' AND ${ownConversationBookingSql('c', 'b', 'c.viewer_user_id')}
          THEN CASE WHEN b.product_session_id IS NULL THEN 'stay' ELSE 'booking' END END` : 'NULL'} AS booking_type,
        ${head ? `(c.viewer_role = 'member' AND b.id IS NOT NULL AND ${conversationBookingDetailsSql('b', 'c.member_id', 'c.member_role')})` : '0'} AS can_read_booking,
        l.title AS location_title,
        ${head ? `(SELECT json_group_array(json_object('id', p.id, 'name', p.name, 'image', p.image, 'role', p.role, 'title', p.title, 'invitation_id', p.invitation_id))
          FROM (${conversationParticipantsSql('c', 'c.viewer_role', locale, 'c.viewer_user_id', 'o.vertical', 'b.product_id')}) p)` : 'NULL'} AS roster,
        -- How far each person in a team conversation has read, for the receipt under the viewer's newest message.
        ${head ? `CASE WHEN c.kind = 'team' THEN (SELECT json_group_array(json_object('user_id', seat.user_id, 'name', reader.name, 'sequence', read_message.sequence))
          FROM conversation_participants seat JOIN messages read_message ON read_message.id = seat.last_read_message_id JOIN user reader ON reader.id = seat.user_id
          WHERE seat.conversation_id = c.id AND seat.role = 'member') END` : 'NULL'} AS readers,
        -- What a conversation about a listing is titled by, as Airbnb heads it and its row in the list reads:
        -- the host's name for the home, the guest the listing's own.
        ${head ? "CASE WHEN c.viewer_role = 'guest' THEN booked.name ELSE COALESCE(home.internal_name, booked.name) END" : 'NULL'} AS record_title,
        -- The class or experience date a session's conversation is for.
        ${head ? "CASE WHEN session.id IS NOT NULL THEN json_object('id', session.id, 'product_id', session.product_id, 'starts_at', session.starts_at, 'timezone', session.timezone) END" : 'NULL'} AS session,
        -- Each booking in the session, and the name its guest booked under, to name their messages.
        CASE WHEN c.kind = 'session' THEN (SELECT json_group_array(json_object('booking_id', sb.id, 'user_id', bc.user_id, 'name', NULLIF(TRIM(json_extract(bc.payload_json, '$.guest.name')), '')))
          FROM bookings sb JOIN conversations bc ON bc.organization_id = sb.organization_id AND bc.booking_id = sb.id AND bc.kind = 'booking'
          WHERE sb.organization_id = c.organization_id AND sb.product_session_id = c.product_session_id) END AS session_guests,
        -- The open work here this member may see, by one read of the task list's rule: its jobs and, on the first page, what the conversation owes.
        -- A job action belongs to its latest assignment post in the current team's conversation.
        CASE WHEN c.viewer_role = 'member'${head ? '' : " AND c.kind = 'team' AND c.booking_id IS NOT NULL"} THEN (
          SELECT json_group_array(json_object('kind', job.kind, 'starts_at', job.starts_at, 'task_id', job.task_id, 'version', job.version, 'post', json(job.post), 'respond', job.respond, 'has_checklist', job.has_checklist))
          FROM (
            SELECT t.kind, t.starts_at, t.id AS task_id, t.version,
              t.kind = 'turnover' AND EXISTS (
                SELECT 1 FROM product_stay_configs home WHERE home.product_id = t.product_id
                  AND home.organization_id = t.organization_id AND json_array_length(home.turnover_checklist) > 0
              ) AS has_checklist,
              -- A clean given to someone answers Accept or Can't do it; the home's host holds his own and only closes it.
              t.kind = 'turnover' AND t.claim_role IS NULL AND t.assigned_member_id = c.member_id AND t.accepted_member_id IS NOT c.member_id
                AND NOT ${hostHoldsCleanSql('t')} AS respond,
              CASE WHEN c.kind = 'team' AND ${jobAssigneeSeatedSql('t', 'c')} THEN (
                SELECT json_object('id', m.id, 'turnover', CASE WHEN t.kind = 'turnover' AND ${jobPostAssigneeSql('t', 'm')} THEN json_object(
                  'starts_at', t.starts_at, 'due_at', t.due_at, 'timezone', t.timezone,
                  'checkout_at', COALESCE(b.actual_check_out_date, b.ends_at), 'checkout_timezone', b.timezone,
                  'home', (SELECT COALESCE(home.internal_name, p.name) FROM product_stay_configs home
                    JOIN products p ON p.organization_id = home.organization_id AND p.id = home.product_id
                    WHERE home.organization_id = t.organization_id AND home.product_id = t.product_id),
                  'guest', ${turnoverGuestSql('c')}) END)
                FROM messages m WHERE m.conversation_id = c.id AND m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
                  AND ${jobPostMatchSql('t', 'm')} ORDER BY m.sequence DESC LIMIT 1) END AS post
            FROM tasks t WHERE t.organization_id = c.organization_id AND t.status = 'open'
              -- A booking's jobs, or a repair in its place's team conversation.
              AND ((((t.kind = 'turnover' AND (${jobBookingIdSql('t')}) = c.booking_id)
                  OR (t.kind = 'maintenance' AND c.kind = 'team' AND c.booking_id IS NULL AND t.location_id = c.location_id))
                AND (c.kind = 'team' OR c.member_id = t.assigned_member_id OR (t.assigned_member_id IS NULL AND c.member_role IN ('owner', 'admin'))))
                ${head ? `OR (${owedTaskSql('c', 'ord.id')})` : ''})
              AND ${taskScopeSql('t', () => ({
                organization: 'c.organization_id', user: 'c.viewer_user_id', member: 'c.member_id', organizationWide: roleMatchesSql('c.member_role', workspaceOperationsRoles),
              }), head ? [...JOB_TASK_KINDS, ...PRIORITY_TASK_KINDS] : JOB_TASK_KINDS)}
            ORDER BY ${head ? `CASE WHEN t.kind IN (${JOB_TASK_KINDS.map(kind => `'${kind}'`).join(', ')}) THEN t.created_at ELSE ${OWED_FIRST_SQL} END` : 't.created_at'}, t.id
          ) job
        ) END AS work,
        ${head ? `CASE WHEN c.viewer_role = 'member' AND c.kind = 'booking' THEN COALESCE(b.status = 'pending', 0) OR EXISTS (SELECT 1 FROM tasks ch
          WHERE ch.organization_id = c.organization_id AND ch.kind = 'booking_change' AND ch.status = 'open' AND ch.subject_id = c.booking_id) END` : 'NULL'} AS review,
        ${head ? `CASE WHEN b.id IS NOT NULL THEN json_object(
          'created_at', b.created_at, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'timezone', b.timezone,
          'party_size', b.party_size, 'status', b.status, 'stay', b.product_session_id IS NULL, 'vertical', o.vertical,
          'product_kind', booked.kind,
          'trip', CASE WHEN c.kind = 'booking' AND o.vertical = 'lodging' AND b.product_session_id IS NULL AND home.product_id IS NOT NULL THEN json_object(
              'location', CASE WHEN c.viewer_role = 'member' OR b.status = 'confirmed' THEN (SELECT NULLIF(TRIM(json_extract(place.address, '$.locality')), '') FROM business_locations place
                WHERE place.organization_id = home.organization_id AND place.id = home.location_id) END,
              'cover', json((SELECT json_object('kind', ma.kind, 'public_url', ma.public_url, 'thumbnail_url', ma.thumbnail_url)
                FROM media_placements mp JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id
                WHERE mp.id = ${productCoverPlacementIdSql('b.organization_id', 'b.product_id')})),
              'actual_check_out_date', b.actual_check_out_date, 'ongoing_rent', ${ONGOING_RENT_SQL},
              'respond_by', CASE WHEN b.status = 'pending' THEN ${stayRequestRespondBySql('b')} END,
              'pay_by', CASE WHEN b.status = 'pending' AND ${stayRequestRespondBySql('b')} IS NOT NULL THEN ${stayRequestPayBySql('c.id')} END) END,
          -- Cancelled after it was confirmed: a stay request was paid for, and nothing records the booking leaving straight from pending.
          'was_confirmed', CASE b.status WHEN 'confirmed' THEN 1 WHEN 'pending' THEN 0 ELSE
            (${stayRequestRespondBySql('b')} IS NULL OR ${bookingConfirmedAtSql('b')} IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM messages left_pending WHERE left_pending.organization_id = c.organization_id AND left_pending.conversation_id = c.id
              AND json_extract(left_pending.payload_json, '$.beforeStatus') = 'pending' AND json_extract(left_pending.payload_json, '$.afterStatus') = 'cancelled') END,
          'confirmation', CASE WHEN c.kind = 'booking' AND b.status <> 'pending' THEN
            (SELECT json_object('at', m.occurred_at, 'message_id', m.id, 'event', m.event_name) FROM messages m
              WHERE m.organization_id = c.organization_id AND m.conversation_id = c.id AND m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
                AND m.event_name IN ('booking.confirm', 'payment.payment_captured')
              ORDER BY m.sequence DESC LIMIT 1) END
        ) END` : 'NULL'} AS reservation,
        ${head ? `CASE WHEN c.viewer_role = 'member' AND c.kind <> 'team' THEN ${notDeliveredSql('c')} ELSE 0 END` : '0'} AS not_delivered,
        -- The newest scheduled messages here that failed before reaching the thread, one more than shown so the rest link to the outbox: a manager's automatic ones, and the viewer's own send-later replies.
        ${head ? `CASE WHEN c.viewer_role = 'member' AND c.kind <> 'team' THEN (SELECT json_group_array(json_object('id', f.id, 'title', f.template_title, 'body', f.body, 'author_user_id', f.author_user_id, 'error_code', f.error_code, 'marked', f.marked, 'at', f.at, 'booking', json(f.booking)))
          FROM (SELECT m.id, m.template_title, m.body, m.author_user_id, m.error_code, ${markedUnpostedSendSql('c', 'm')} AS marked, COALESCE(m.due_at, m.created_at) AS at, ${guestMessageBookingJsonSql('fb')} AS booking FROM scheduled_guest_messages m
              LEFT JOIN bookings fb ON fb.organization_id = m.organization_id AND fb.id = m.booking_id ${guestMessageBookingJoinsSql('fb')}
            WHERE ${unpostedSendSql('c', 'm')} AND (m.status = 'failed' OR (m.status = 'sending' AND m.reason IS NOT NULL))
              AND ((m.author_user_id IS NULL AND ${roleMatchesSql('c.member_role', rolesAllowing({ operations: ['update'] }))}) OR m.author_user_id = c.viewer_user_id)
            ORDER BY at DESC, m.id DESC LIMIT ${FAILED_SENDS_SHOWN + 1}) f) END` : 'NULL'} AS failed_sends,
        ${head ? `(SELECT json_group_array(json_object('locale', source.locale, 'status', source.status)) FROM (${sourceLocaleQuery({ sql: 'c.organization_id' }).query}) source)` : 'NULL'} AS source_locales,
        -- Where a guest's report of something broken is: the booked listing and its location, else the conversation's location.
        ${head ? 'b.product_id' : 'NULL'} AS place_product_id,
        ${head ? 'COALESCE(b.location_id, CASE WHEN b.id IS NOT NULL THEN home.location_id END, c.location_id)' : 'NULL'} AS place_location_id,
        -- The window of messages, read beside the conversation it is authorized for.
        (${rowsJson({ ...historyQuery, order: 'sequence' })}) AS history_rows${focused ? `, (${rowsJson(focused)}) AS focused_row` : ''}
      FROM authorized c
      JOIN organization o ON o.id = c.organization_id
      LEFT JOIN business_locations l ON l.id = c.location_id AND l.organization_id = c.organization_id
      LEFT JOIN bookings b ON c.kind IN ('booking', 'team') AND b.id = c.booking_id AND b.organization_id = c.organization_id
      LEFT JOIN orders ord ON ord.conversation_id = c.id AND ord.organization_id = c.organization_id
      LEFT JOIN channel_threads channel ON channel.conversation_id = c.id AND channel.organization_id = c.organization_id
      ${head ? 'LEFT JOIN product_sessions session ON session.organization_id = c.organization_id AND session.id = c.product_session_id' : ''}
      LEFT JOIN products booked ON booked.organization_id = c.organization_id AND booked.id = ${head ? 'COALESCE(b.product_id, channel.product_id, session.product_id)' : 'b.product_id'}
      ${head ? 'LEFT JOIN product_stay_configs home ON home.organization_id = booked.organization_id AND home.product_id = booked.id' : ''}`,
    params: [...(access.params ?? []), ...(historyQuery.params ?? []), ...(focused?.params ?? [])],
  }
  // The first page reads its owed work against one clock.
  const queries: BatchQuery[] = [head ? withClock(now, header) : header]
  return { queries, read }

  async function read(db: DbClient, env: MediaLinkEnv, [headerRows]: D1Result[], userId: string): Promise<ConversationPage | ConversationEntriesPage> {
    const context = headerRows!.results[0] as (ConversationAccessRow & HistoryContext & { history_rows: string; focused_row?: string }) | undefined
    if (!context) conversationAccessDenied()
    const { conversation, role, readThrough, membership } = conversationAccessFromRow(context, userId)
    const messageRows = JSON.parse(context.history_rows) as HistoryRow[]
    const focus = context.focused_row === undefined ? undefined : (JSON.parse(context.focused_row) as HistoryRow[])[0]
    if (focused && !focus) throw new HTTPError({ statusCode: 404, statusMessage: 'Message not found in this conversation' })
    const history = await projectConversationHistory(env, messageRows, window.limit, focus)
    const helpCase = !installedApp && role === 'member' && conversation.kind === 'contact' && isHelpFormCase(conversation.payload_json)
    const thread = conversation.kind === 'team' || conversation.kind === 'session' ? null : parseGuestRequest(conversation)
    const work = context.work === null ? [] : JSON.parse(context.work) as (ConversationJob & { kind: TaskKind; starts_at: string | null })[]
    const isJob = (kind: TaskKind) => (JOB_TASK_KINDS as readonly TaskKind[]).includes(kind)
    // The card only this member sees, as the inbox's Priority row: the oldest work the conversation owes.
    const first = work.find(task => !isJob(task.kind))
    const owed: OwedTask | null = first ? [first.kind as PriorityTaskKind, first.starts_at] : null
    const consultation = thread?.kind === 'booking' && context.vertical === 'service'
    const participantName = thread ? conversationGuestName(thread, Boolean(context.support), Boolean(context.airbnb)) : conversation.kind === 'session' ? platformText(locale, 'cms.guest') : context.organization_name
    const unnamedClient = consultation && !participantName.trim()
    // Installed clients require a visible message author even when the consultation has no name.
    const guestName = unnamedClient ? platformText(locale, 'cms_metadata.stay.client') : participantName
    const sessionGuests = context.session_guests === null ? [] : JSON.parse(context.session_guests) as { booking_id: string; user_id: string | null; name: string | null }[]
    const sessionGuestName = (message: Pick<MessageRow, 'author_kind' | 'author_user_id' | 'payload_json'>) => {
      if (conversation.kind !== 'session' || message.author_kind !== 'guest') return null
      const booking = parseMessagePayload(message).booking_id
      return (sessionGuests.find(guest => guest.booking_id === booking) ?? sessionGuests.find(guest => guest.user_id !== null && guest.user_id === message.author_user_id))?.name ?? null
    }
    const contactAnswers = thread?.kind === 'contact' && history.entries.some(entry => entry.event_name === SUBMISSION_EVENT)
      ? [
        ...(thread.payload.career_application ? [`Position: ${thread.payload.career_application.title}`] : []),
        ...thread.payload.answers.map(answer => `${answer.label} ${formatFormAnswer(answer, { yes: platformText(locale, 'cms.yes'), no: platformText(locale, 'cms.no') })}`),
      ] : []
    // A submitted checklist's reference photos are linked for this reader as the page is read.
    const references = await submittedReferencePhotos(env, history.entries.map(row => row.reference_assets))
    // Office repairs can come from contact messages. Consultation threads are for client intake and booking activity.
    const reportsMaintenance = role === 'member' && membership && !context.social && !consultation && (conversation.kind === 'contact' || conversation.kind === 'booking')
      && await roleAllows({ ...membership, permissions: { task: ['create'] } })
    const jobs = work.filter(task => isJob(task.kind))
    const turnovers = new Map(jobs.flatMap(({ post }) => post?.turnover ? [[post.id, post.turnover] as const] : []))
    const result = {
      entries: presentEntries({ conversation, userId, role }, history, { ...context, guestName, contactAnswers, references, sessionGuestName, turnovers }, now, locale)
        .map(entry => {
          if (entry.type !== 'message' || entry.author_kind !== 'guest' || role !== 'member') return entry
          const actions = [
            // A comment is answered publicly, under its post, from its own menu; the composer answers it privately.
            ...entry.comment && context.social ? [{ label: platformText(locale, 'cms.reply_publicly'), icon: 'i-lucide-message-circle-reply', symbol: 'arrowshape.turn.up.left',
              action: { kind: 'route' as const, presentation: 'dialog' as const, to: guestConversationPath(context.organization_slug, conversation.id),
                document: { kind: 'catalog_screen' as const, endpoint: `/api/messages/${encodeURIComponent(conversation.id)}/comment-reply?${new URLSearchParams({ message_id: entry.id })}` } } }] : [],
            ...reportsMaintenance ? [taskReportAction(conversation.organization_id, context.organization_slug, conversation.id, entry.id, locale)] : [],
          ]
          return actions.length ? { ...entry, actions } : entry
        }),
      page: { ...history.page, read_through: readThrough },
    }
    if (!head) return { conversation_id: conversation.id, ...result }
    if (context.roster === null) throw new Error('Conversation roster was not read')
    const roster = (JSON.parse(context.roster) as ConversationParticipantRow[]).map(person => ({ ...person, name: person.name ?? guestName }))
    const job = jobs[0]
    const jobActions = Object.fromEntries(jobs.flatMap(({ post, task_id }) => post ? [[post.id, task_id] as const] : []))
    const jobChecklists = jobs.flatMap(({ post, has_checklist }) => post && has_checklist ? [post.id] : [])
    const jobResponses = Object.fromEntries(jobs.flatMap(({ post, task_id, version, respond }) => post?.turnover && respond ? [[post.id, { task_id, version }] as const] : []))
    const managesBookingGuests = context.booking_type !== null || (role === 'member' && conversation.kind === 'booking' && conversation.booking_id !== null)
    const activityPath = context.booking_type ? accountActivityPath(context.booking_type, conversation.id) : null
    const [groupCapabilities, canReadOrder] = await Promise.all([
      conversationGroupCapabilities(membership, conversation),
      membership && context.order_id ? roleAllows({ ...membership, permissions: workspaceOperationsReadPermission }) : false,
    ])
    const failedRows = context.failed_sends === null ? [] : JSON.parse(context.failed_sends) as { id: string; title: string | null; body: string; author_user_id: string | null; error_code: string; marked: number; at: string; booking: GuestMessageBooking | null }[]
    const sourceLocale = () => sourceLocaleFromRows(conversation.organization_id, JSON.parse(context.source_locales!) as unknown[]).locale
    // Read newest first so the limit keeps the latest; the thread places them oldest first.
    const failedSends = failedRows.slice(0, FAILED_SENDS_SHOWN).reverse().map(row => {
      // The message as its guest would have received it; none when its booking cannot fill it.
      const body = scheduledGuestMessageText({ ...row, status: 'failed', sent_body: null }, sourceLocale())
      return { id: row.id, title: row.title ?? platformText(locale, 'cms.your_reply_sent_later'), ...(body === null ? {} : { body }), reason: sendFailureSentence(locale, row.error_code, context.airbnb ? 'airbnb' : context.social), sent_at: row.at, ...(row.marked === 1 ? { not_delivered: true as const } : {}) }
    })
    const canReadBooking = activityPath !== null || context.can_read_booking === 1
    // A team chat keeps the name it was given, or its people's; with no one else in it, its place's. A guest conversation is headed by its listing, as Airbnb's are.
    const title = (conversation.kind === 'team' ? conversation.name || context.record_title : context.record_title || conversation.name)
      || (role === 'guest' ? context.organization_name : conversation.kind === 'team' ? null : guestName)
      || roster.filter(person => person.id !== userId).map(person => person.name).join(', ') || context.location_title || platformText(locale, 'cms.you_08b041')
    return {
      conversation: {
        id: conversation.id, organization_id: conversation.organization_id, title, kind: conversation.kind === 'team' ? 'team' : context.support || helpCase ? 'support' : 'guest',
        name: conversation.name, is_group: conversation.is_group === 1,
        created_by_user_id: role === 'member' ? conversation.created_by_user_id : null,
        booking_id: canReadBooking ? conversation.booking_id : null,
        order_id: canReadOrder ? context.order_id : null,
        organization_slug: context.organization_slug,
        ...(role === 'member' && conversation.kind === 'booking' && !context.support && !unnamedClient ? { customer_name: participantName } : {}),
        vertical: context.vertical,
        activity_path: activityPath,
        reservation: canReadBooking ? reservationInThread(context, { conversation, role }, now, locale) : undefined,
        participants: roster.map(({ invitation_id, ...person }) => {
          const can_remove = managesBookingGuests && person.role === 'guest' && (invitation_id !== null
            || (role === 'member' && person.id !== null && person.id !== conversation.user_id))
          return { ...person, ...(helpCase && person.role === 'guest' ? { title: platformText(locale, 'cms.support') } : {}), can_remove, ...(can_remove && invitation_id !== null ? { invitation_id } : {}) }
        }),
        composer: { channel: conversation.kind === 'team' ? 'team' : context.airbnb ? 'airbnb' : context.social ?? 'email' },
        session: sessionInThread(context.session, locale),
      },
      ...result, viewer_role: role, not_delivered: context.not_delivered === 1,
      capabilities: { ...groupCapabilities, can_invite_guest: managesBookingGuests && conversation.blocked_at === null },
      work: job ? { type: 'done' as const, task_id: job.task_id, version: job.version } : context.review ? { type: 'review' as const } : null,
      ...(jobChecklists.length ? { job_checklists: jobChecklists } : {}),
      ...(owed && role === 'member' ? { owed: {
        kind: owed[0], text: owedWork(owed, !unnamedClient && participantName ? firstName(participantName) : null, context.product_kind === 'service', locale, now),
        ...(owed[0] === 'message_delivery' && conversation.booking_id ? { to: `${bookingEditorPath(context.organization_slug, conversation.booking_id)}/guest` } : {}),
      } } : {}),
      ...(Object.keys(jobActions).length ? { job_actions: jobActions } : {}),
      ...(Object.keys(jobResponses).length ? { job_responses: jobResponses } : {}),
      ...(reportsMaintenance ? { maintenance: { product_id: context.place_product_id, location_id: context.place_location_id, guest: firstName(participantName) } } : {}),
      ...(failedSends.length ? { failed_sends: failedSends } : {}),
      ...(failedRows.length > FAILED_SENDS_SHOWN && membership && await bookingOperationsScope(membership) !== null
        ? { failed_sends_outbox: { label: platformText(locale, 'cms.more_messages_were_not_sent'), to: scheduledMessagesLink(context.organization_slug, new URLSearchParams({ conversation_id: conversation.id })).to } } : {}),
    }
  }
}
