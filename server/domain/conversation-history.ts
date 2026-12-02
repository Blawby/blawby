import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { platformText } from '~/shared/platform-locales'
import { conversationDeliveryFailed } from '~/shared/messages-contract'
import { workspaceOperationsReadPermission, roleMatchesSql, workspaceOperationsRoles } from '~/utils/organization-access'
import { agreementLabel } from '~/shared/agreements'
import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, type DbClient } from '~/server/db'
import { PLATFORM_MESSAGE_AUTHOR_KINDS_SQL, isPlatformMessageAuthor, type ConversationEntriesPage, type ConversationEntry, type ConversationHeader, type ConversationMessage, type ConversationPage, type ConversationViewerRole } from '~/shared/messages-contract'
import { accountActivityPath } from '~/shared/account-activity'
import { formatFormAnswer } from '~/shared/form-questions'
import type { ProductKind } from '~/shared/product-details'
import { formatCalendarRange, formatTimestamp } from '~/utils/timezone'
import { resolveBookingPresentation } from '~/utils/booking-presentation'
import { assignedMemberSql, bookingOperationsScope, roleAllows } from '~/server/utils/member-access'
import {
  conversationAccessDenied, conversationAccessFromRow, conversationAccessQuery, conversationParticipantsSql, guestVisibleSql, isEventMessage, MEMBER_REPLY_EVENT, messageRole,
  channelSenderName, MIRRORED_EVENT, OPENING_EVENT, parseMessagePayload, participantGuard, SCHEDULED_MESSAGE_EVENT, SUBMISSION_EVENT, SUPPORT_CONVERSATION_SQL,
  type ConversationAccessRow, type ConversationParticipantRow, type ConversationRow, type ConversationWindow, type MessageRow,
} from './conversations'
import { conversationDeliveryReceipt, conversationReplyDeliveries, conversationGuestName } from './guest-threads/inbox'
import { conversationGroupCapabilities } from './team-messages'
import { calendarDate, firstName, providerInstant, transcriptDays } from './guest-threads/presentation'
import { conversationHistorySql, conversationMessage, groupConversationEntries, projectConversationHistory, type ConversationHistory, type HistoryRow } from './conversation-history-data'
import { readConversationEnrichment, threadDeliveriesQuery } from './guest-threads/deliveries'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import { bookingDay, parseGuestRequest, participantLabel } from './requests'
import { jobBookingIdSql, jobPostMatchSql, taskScopeSql } from './tasks'
import { submissionView, submittedReferencePhotos } from './turnover-checklists'
import type { ChecklistPhoto } from '~/shared/turnover-checklist'

type TranscriptViewer = { conversationId: string; userId: string; organizationId?: string; locale?: string }
type MessageContext = Pick<ConversationHistory, 'photos' | 'deliveriesByMessage'>
type HistoryContext = { order_id: string | null; order_number: number | null; vertical: string | null; product_kind: ProductKind | null; organization_name: string; timezone: string; record_title: string | null; session: string | null; session_guests: string | null; place_product_id: string | null; place_location_id: string | null; booking_type: 'booking' | 'stay' | null; booking_assigned: number; support: number; airbnb: number; roster: string | null; jobs: string | null; review: number | null; reservation: string | null }

type ConversationJob = { task_id: string; version: number; message_id: string | null; respond: 0 | 1 }

type ReservationFacts = {
  created_at: string; starts_at: string; ends_at: string; timezone: string; party_size: number; status: string; stay: 0 | 1; product_kind: ProductKind; vertical: string | null
  confirmation: { at: string; message_id: string; event: 'booking.confirm' | 'payment.payment_captured' } | null
}

function reservationInThread(context: HistoryContext, viewer: { conversation: ConversationRow; role: ConversationViewerRole }, now: Date, locale: string): ConversationHeader['reservation'] {
  if (!context.reservation) return undefined
  const facts = JSON.parse(context.reservation) as ReservationFacts
  const { role, conversation } = viewer
  const at = facts.confirmation?.at ?? facts.created_at
  const dayFormat = transcriptDays(context.timezone, now, locale)
  const instant = new Date(at)
  const day = dayFormat.date(instant)
  let confirmation = null
  if (facts.status === 'confirmed' && conversation.kind === 'booking') {
    const from = bookingDay(facts.starts_at, facts.timezone)
    const dates = facts.stay ? formatCalendarRange(from, bookingDay(facts.ends_at, facts.timezone), locale) : calendarDate(from, locale)
    // A stay is a reservation of guests; anything else is named as its business names it: a law firm's consultation of clients.
    const words = facts.stay ? null : resolveBookingPresentation(facts.product_kind, facts.vertical, locale)
    const party = words ? words.formatCount(facts.party_size) : platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count: facts.party_size, value: facts.party_size })
    const booking = words?.noun ?? platformText(locale, 'cms.reservation')
    confirmation = { message_id: facts.confirmation?.event === 'booking.confirm' ? facts.confirmation.message_id : null, text: role === 'guest'
      ? platformText(locale, 'cms_metadata.messages.your_booking_is_confirmed_for_party_on_dates', { booking, party, dates })
      : platformText(locale, 'cms_metadata.messages.booking_confirmed_for_party_on_dates', { booking: words?.label ?? platformText(locale, 'cms_metadata.stay.reservation'), party, dates }) }
  }
  return { at, day: { type: 'day', id: `day:${day.key}`, label: dayFormat.label(instant, day) }, confirmation }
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
  unshownFiles?: number
}, locale: string): ConversationMessage {
  const deliveries = input.viewerRole === 'member' ? context.deliveriesByMessage.get(message.id) : undefined
  const projected = conversationMessage({
    id: message.id, sequence: message.sequence, authorUserId: input.authorUserId, authorKind: message.author_kind, side: input.side, author: input.author,
    automatic: input.automatic, sentAt: input.sentAt, body: input.body, attachments: context.photos.get(message.id) ?? [],
    deliveries: input.showAlerts ? deliveries?.filter(delivery => delivery.purpose === 'owner_alert') : deliveries ? conversationReplyDeliveries(deliveries) : undefined,
    unshownFiles: input.unshownFiles,
  })
  if (deliveries) {
    projected.receipt = conversationDeliveryReceipt(deliveries, input.guestName, locale)
    projected.retryable = conversationDeliveryFailed(projected.deliveries) && message.event_name === MEMBER_REPLY_EVENT
      && !projected.photos.length && Boolean(projected.body?.trim())
  }
  return projected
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
  return presentMessage(message, photosAndDeliveries, {
    author: message.author_user_id === userId ? platformText(locale, 'cms.you_08b041') : senderName, viewerRole: role,
    guestName: conversation.kind === 'session' ? platformText(locale, 'cms_metadata.messages.guests') : role === 'member' && conversation.kind !== 'team' ? participantLabel(parseGuestRequest(conversation)) : senderName,
    authorUserId: message.author_user_id, body: message.body, side: message.author_kind === 'guest' ? 'guest' : 'business',
    sentAt: message.occurred_at, automatic: false, showAlerts: conversation.kind === 'team',
  }, locale)
}

function entryText(value: unknown): string | null {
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
  if (name === 'payment.payment_captured') return buyer ? platformText(locale, 'cms_metadata.messages.payment_received') : platformText(locale, 'cms_metadata.messages.congratulations_business', { business: actor })
  if (name === 'payment.payment_failed') return platformText(locale, 'cms_metadata.registry.payment_failed_17aadc')
  if (name === 'payment.refund_pending') return platformText(locale, 'cms_metadata.messages.refund_pending')
  if (name === 'payment.refund_succeeded') return platformText(locale, 'cms_metadata.messages.refund_processed')
  if (name === 'payment.refund_failed') return platformText(locale, 'cms_metadata.messages.refund_failed')
  if (name === 'payment.refund_canceled') return platformText(locale, 'cms_metadata.messages.refund_canceled')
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
  if (action === 'cancel' || action === 'cancelled') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_canceled_the_consultation', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_canceled_the_reservation', { actor: actor }) : platformText(locale, 'cms_metadata.messages.actor_canceled_the_booking', { actor: actor })
  if (action === 'confirm' || action === 'confirmed') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_confirmed_the_consultation', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_confirmed_the_reservation', { actor: actor }) : platformText(locale, 'cms_metadata.messages.actor_confirmed_the_booking', { actor: actor })
  if (action === 'reject') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_declined_the_consultation', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_declined_the_reservation', { actor: actor }) : platformText(locale, 'cms_metadata.messages.actor_declined_the_booking', { actor: actor })
  if (action === 'no_show') return productKind === 'service' ? platformText(locale, 'cms_metadata.messages.actor_marked_the_consultation_as_a_no_show', { actor }) : reservation ? platformText(locale, 'cms_metadata.messages.actor_marked_the_reservation_as_a_no_show', { actor }) : platformText(locale, 'cms_metadata.messages.actor_marked_the_booking_as_a_no_show', { actor })
  if (name === 'review.requested') return platformText(locale, 'cms_metadata.messages.review_invitation_sent')
  const firstLine = entryText(message.body)?.split('\n')[0]?.trim()
  if (firstLine) return firstLine
  throw new HTTPError({ statusCode: 500, message: `The conversation activity ${name} has nothing to say`, data: { code: 'INVALID_CONVERSATION_EVENT', field: 'event_name', entry_id: message.id } })
}

function presentEntries(
  viewer: { conversation: ConversationRow; userId: string; role: ConversationViewerRole }, history: ConversationHistory,
  context: HistoryContext & { guestName: string; contactAnswers: string[]; references: ReadonlyMap<string, ChecklistPhoto>
    /** A session guest's message is named as its booking names them. */
    sessionGuestName: (message: Pick<MessageRow, 'author_kind' | 'author_user_id' | 'payload_json'>) => string | null }, now: Date, locale: string,
): ConversationEntry[] {
  const { conversation, userId, role } = viewer
  const { guestName, airbnb, contactAnswers } = context
  const guestViewer = role === 'guest'
  const items: Exclude<ConversationEntry, { type: 'day' }>[] = []
  let newestBusiness: ConversationMessage | undefined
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
      const actor = conversationEventActor(message, { userId, primaryGuestId: conversation.user_id, buyer: guestViewer, name, guestName, organizationName: context.organization_name, locale })
      items.push({ type: 'event', id: message.id, sequence: message.sequence, sent_at: message.occurred_at,
        text: conversationEventText(message, actor, guestName, guestViewer, Boolean(airbnb), locale, context.product_kind, context.vertical, context.order_number, mine ? undefined : { userId, booker: guestViewer && conversation.user_id === userId }),
        ...(message.event_name === 'agreement.sent' ? { agreement: true as const } : {}) })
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
    const body = message.event_name === SUBMISSION_EVENT && contactAnswers.length
      ? [entryText(message.body), ...contactAnswers].filter(Boolean).join('\n\n') || null
      : message.body
    if (!entryText(body) && !photos && !unshownFiles) continue
    const sentAt = mirrored && typeof payload.provider_inserted_at === 'string' ? providerInstant(payload.provider_inserted_at) : message.occurred_at
    const projected = presentMessage(message, history, { author, viewerRole: role, guestName, authorUserId, side, sentAt, body,
      automatic, showAlerts: conversation.kind === 'team', unshownFiles }, locale)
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
    }
    if (side === 'business') {
      if (newestBusiness && !conversationDeliveryFailed(newestBusiness.deliveries)) newestBusiness.receipt = null
      newestBusiness = projected
    }
    items.push(projected)
  }
  return groupConversationEntries(items, context.timezone, now, locale)
}

/** One authorization snapshot, indexed window and roster for web, native and MCP. */
export async function loadConversationPage(db: DbClient, env: MediaLinkEnv, viewer: TranscriptViewer, window: ConversationWindow & { before: null }, now?: Date): Promise<ConversationPage>
export async function loadConversationPage(db: DbClient, env: MediaLinkEnv, viewer: TranscriptViewer, window: ConversationWindow & { before: number }, now?: Date): Promise<ConversationEntriesPage>
export async function loadConversationPage(db: DbClient, env: MediaLinkEnv, viewer: TranscriptViewer, window: ConversationWindow, now?: Date): Promise<ConversationPage | ConversationEntriesPage>
export async function loadConversationPage(
  db: DbClient, env: MediaLinkEnv, { conversationId, userId, organizationId, locale = 'en' }: TranscriptViewer, window: ConversationWindow, now = new Date(),
): Promise<ConversationPage | ConversationEntriesPage> {
  const head = window.before === null
  const access = conversationAccessQuery(userId, conversationId, organizationId)
  const historyQuery = conversationHistorySql(window, {
    query: `m.conversation_id = (SELECT id FROM authorized)
      AND ((SELECT viewer_role FROM authorized) = 'member' OR ${guestVisibleSql('m', '(SELECT user_id FROM authorized) = ?')})`,
    params: [userId],
  }, true)
  const [headerRows, messageRows] = await executeBatch(db, [{
    query: `WITH authorized AS MATERIALIZED (${access.query})
      SELECT c.*, (SELECT ord.number FROM orders ord WHERE ord.organization_id = c.organization_id AND ord.conversation_id = c.id) AS order_number, (SELECT booked.kind FROM products booked WHERE booked.id = b.product_id AND booked.organization_id = b.organization_id) AS product_kind, o.vertical, o.name AS organization_name, COALESCE(l.timezone, o.timezone) AS timezone,
        CASE WHEN c.viewer_role = 'member' THEN ${SUPPORT_CONVERSATION_SQL('c')} ELSE 0 END AS support,
        -- The order a buyer's conversation is about, for the people who send it.
        ${head ? `CASE WHEN c.viewer_role = 'member' AND c.kind = 'contact' THEN (SELECT ord.id FROM orders ord WHERE ord.organization_id = c.organization_id AND ord.conversation_id = c.id) END` : 'NULL'} AS order_id,
        CASE WHEN c.viewer_role = 'member' AND c.kind = 'booking'
          THEN EXISTS (SELECT 1 FROM channel_threads t WHERE t.conversation_id = c.id) OR COALESCE(b.owner = 'channel', 0)
          ELSE 0 END AS airbnb,
        ${head ? `CASE WHEN c.viewer_role = 'guest' AND b.owner = 'app' AND b.user_id = ? AND c.user_id = ?
          THEN CASE WHEN b.product_session_id IS NULL THEN 'stay' ELSE 'booking' END END` : 'NULL'} AS booking_type,
        ${head ? `(c.viewer_role = 'member' AND EXISTS (SELECT 1 FROM product_booking_configs cfg
          WHERE cfg.organization_id = b.organization_id AND cfg.product_id = b.product_id AND ${assignedMemberSql('cfg')}))` : '0'} AS booking_assigned,
        ${head ? `(SELECT json_group_array(json_object('id', p.id, 'name', p.name, 'image', p.image, 'role', p.role, 'title', p.title, 'invitation_id', p.invitation_id))
          FROM (${conversationParticipantsSql('c', 'c.viewer_role', locale)}) p)` : 'NULL'} AS roster,
        -- What a conversation about a listing is titled by, as Airbnb heads it and its row in the list reads:
        -- the host's name for the home, the guest the listing's own.
        ${head ? `(SELECT CASE WHEN c.viewer_role = 'guest' THEN p.name ELSE COALESCE(sc.internal_name, p.name) END FROM products p
          LEFT JOIN product_stay_configs sc ON sc.organization_id = p.organization_id AND sc.product_id = p.id
          WHERE p.organization_id = c.organization_id AND p.id = COALESCE(
            (SELECT about.product_id FROM bookings about WHERE about.organization_id = c.organization_id AND about.id = c.booking_id),
            (SELECT ct.product_id FROM channel_threads ct WHERE ct.organization_id = c.organization_id AND ct.conversation_id = c.id),
            (SELECT s.product_id FROM product_sessions s WHERE s.organization_id = c.organization_id AND s.id = c.product_session_id)))` : 'NULL'} AS record_title,
        -- The class or experience date a session's conversation is for.
        ${head ? `(SELECT json_object('id', s.id, 'product_id', s.product_id, 'starts_at', s.starts_at, 'timezone', s.timezone) FROM product_sessions s
          WHERE c.kind = 'session' AND s.organization_id = c.organization_id AND s.id = c.product_session_id)` : 'NULL'} AS session,
        -- Each booking in the session, and the name its guest booked under, to name their messages.
        CASE WHEN c.kind = 'session' THEN (SELECT json_group_array(json_object('booking_id', sb.id, 'user_id', bc.user_id, 'name', NULLIF(TRIM(json_extract(bc.payload_json, '$.guest.name')), '')))
          FROM bookings sb JOIN conversations bc ON bc.organization_id = sb.organization_id AND bc.booking_id = sb.id AND bc.kind = 'booking'
          WHERE sb.organization_id = c.organization_id AND sb.product_session_id = c.product_session_id) END AS session_guests,
        -- A job action belongs to its latest assignment post in the current team's conversation.
        ${head ? `CASE WHEN c.viewer_role = 'member' AND (c.booking_id IS NOT NULL OR (c.kind = 'team' AND c.location_id IS NOT NULL)) THEN (
          SELECT json_group_array(json_object('task_id', job.task_id, 'version', job.version, 'message_id', job.message_id, 'respond', job.respond))
          FROM (
            SELECT t.id AS task_id, t.version,
              t.kind = 'turnover' AND t.assigned_member_id = c.member_id AND t.accepted_member_id IS NOT c.member_id AS respond,
              CASE WHEN c.kind = 'team' AND EXISTS (
              SELECT 1 FROM conversation_participants seat JOIN member assigned
                ON assigned.id = t.assigned_member_id AND assigned.organizationId = seat.organization_id AND assigned.userId = seat.user_id
              WHERE seat.conversation_id = c.id AND seat.role = 'member'
            ) THEN (SELECT m.id FROM messages m WHERE m.conversation_id = c.id AND m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
              AND ${jobPostMatchSql('t', 'm')} ORDER BY m.sequence DESC LIMIT 1) END AS message_id
            FROM tasks t WHERE t.organization_id = c.organization_id AND t.status = 'open'
              -- A booking's jobs, or a repair in its place's team conversation.
              AND ((t.kind IN ('turnover', 'consultation_follow_up', 'consultation_prep') AND (${jobBookingIdSql('t')}) = c.booking_id)
                OR (t.kind = 'maintenance' AND c.kind = 'team' AND c.booking_id IS NULL AND t.location_id = c.location_id))
              AND (c.kind = 'team' OR c.member_id = t.assigned_member_id OR (t.assigned_member_id IS NULL AND c.member_role IN ('owner', 'admin')))
              AND ${taskScopeSql('t', () => ({
                organization: 'c.organization_id', user: '?', member: 'c.member_id', organizationWide: roleMatchesSql('c.member_role', workspaceOperationsRoles),
              }))}
            ORDER BY t.created_at, t.id
          ) job
        ) END` : 'NULL'} AS jobs,
        ${head ? `CASE WHEN c.viewer_role = 'member' AND c.kind = 'booking' THEN COALESCE(b.status = 'pending', 0) OR EXISTS (SELECT 1 FROM tasks ch
          WHERE ch.organization_id = c.organization_id AND ch.kind = 'booking_change' AND ch.status = 'open' AND ch.subject_id = c.booking_id) END` : 'NULL'} AS review,
        ${head ? `CASE WHEN b.id IS NOT NULL THEN json_object(
          'created_at', b.created_at, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'timezone', b.timezone,
          'party_size', b.party_size, 'status', b.status, 'stay', b.product_session_id IS NULL, 'vertical', o.vertical,
          'product_kind', (SELECT booked.kind FROM products booked WHERE booked.id = b.product_id AND booked.organization_id = b.organization_id),
          'confirmation', CASE WHEN c.kind = 'booking' AND b.status = 'confirmed' THEN
            (SELECT json_object('at', m.occurred_at, 'message_id', m.id, 'event', m.event_name) FROM messages m
              WHERE m.organization_id = c.organization_id AND m.conversation_id = c.id AND m.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
                AND m.event_name IN ('booking.confirm', 'payment.payment_captured')
              ORDER BY m.sequence DESC LIMIT 1) END
        ) END` : 'NULL'} AS reservation,
        -- Where a guest's report of something broken is: the booked listing and its location, else the conversation's location.
        ${head ? 'b.product_id' : 'NULL'} AS place_product_id,
        ${head ? `COALESCE(b.location_id, (SELECT sc.location_id FROM product_stay_configs sc WHERE sc.organization_id = b.organization_id AND sc.product_id = b.product_id), c.location_id)` : 'NULL'} AS place_location_id
      FROM authorized c
      JOIN organization o ON o.id = c.organization_id
      LEFT JOIN business_locations l ON l.id = c.location_id AND l.organization_id = c.organization_id
      LEFT JOIN bookings b ON c.kind IN ('booking', 'team') AND b.id = c.booking_id AND b.organization_id = c.organization_id`,
    params: [...(access.params ?? []), ...(head ? [userId, userId, userId, userId, userId, userId, userId] : [])],
  }, {
    query: `WITH authorized AS MATERIALIZED (${access.query}), ${historyQuery.query.slice('WITH '.length)}`,
    params: [...(access.params ?? []), ...(historyQuery.params ?? [])],
  }], { operation: 'Read conversation' })
  const context = headerRows!.results[0] as (ConversationAccessRow & HistoryContext) | undefined
  if (!context) conversationAccessDenied()
  const { conversation, role, readThrough, membership } = conversationAccessFromRow(context, userId)
  const history = await projectConversationHistory(env, messageRows!.results as HistoryRow[], window.limit)
  const thread = conversation.kind === 'team' || conversation.kind === 'session' ? null : parseGuestRequest(conversation)
  const guestName = thread ? conversationGuestName(thread, Boolean(context.support), Boolean(context.airbnb)) : conversation.kind === 'session' ? platformText(locale, 'cms.guest') : context.organization_name
  const sessionGuests = context.session_guests === null ? [] : JSON.parse(context.session_guests) as { booking_id: string; user_id: string | null; name: string | null }[]
  const sessionGuestName = (message: Pick<MessageRow, 'author_kind' | 'author_user_id' | 'payload_json'>) => {
    if (conversation.kind !== 'session' || message.author_kind !== 'guest') return null
    const booking = parseMessagePayload(message).booking_id
    return (sessionGuests.find(guest => guest.booking_id === booking) ?? sessionGuests.find(guest => guest.user_id !== null && guest.user_id === message.author_user_id))?.name ?? null
  }
  const contactAnswers = thread?.kind === 'contact' && history.entries.some(entry => entry.event_name === SUBMISSION_EVENT)
    ? thread.payload.answers.map(answer => `${answer.label} ${formatFormAnswer(answer, { yes: platformText(locale, 'cms.yes'), no: platformText(locale, 'cms.no') })}`) : []
  // A submitted checklist's reference photos are linked for this reader as the page is read.
  const references = await submittedReferencePhotos(db, env, conversation.organization_id, history.entries.map(entry => parseMessagePayload(entry).checklist))
  const result = {
    entries: presentEntries({ conversation, userId, role }, history, { ...context, guestName, contactAnswers, references, sessionGuestName }, now, locale),
    page: { ...history.page, read_through: readThrough },
  }
  if (!head) return { conversation_id: conversation.id, ...result }
  if (context.roster === null) throw new Error('Conversation roster was not read')
  const roster = JSON.parse(context.roster) as ConversationParticipantRow[]
  const jobs = context.jobs === null ? [] : JSON.parse(context.jobs) as ConversationJob[]
  const job = jobs[0]
  const jobActions = Object.fromEntries(jobs.flatMap(({ message_id, task_id }) => message_id === null ? [] : [[message_id, task_id] as const]))
  const jobResponses = Object.fromEntries(jobs.flatMap(({ message_id, task_id, version, respond }) => message_id === null || !respond ? [] : [[message_id, { task_id, version }] as const]))
  const managesBookingGuests = context.booking_type !== null || (role === 'member' && conversation.kind === 'booking' && conversation.booking_id !== null)
  const activityPath = context.booking_type ? accountActivityPath(context.booking_type, conversation.id) : null
  const [groupCapabilities, bookingScope, createsTasks, canReadOrder] = await Promise.all([
    conversationGroupCapabilities(membership, conversation),
    membership && conversation.booking_id ? bookingOperationsScope(membership) : null,
    membership && conversation.kind !== 'team' ? roleAllows({ ...membership, permissions: { task: ['create'] } }) : false,
    membership && context.order_id ? roleAllows({ ...membership, permissions: workspaceOperationsReadPermission }) : false,
  ])
  const canReadBooking = activityPath !== null || bookingScope === 'manage' || (bookingScope === 'assigned' && context.booking_assigned === 1)
  // A team chat keeps the name it was given; a guest conversation is headed by its listing, as Airbnb's are.
  const title = (conversation.kind === 'team' ? conversation.name || context.record_title : context.record_title || conversation.name)
    || (role === 'guest' ? context.organization_name : conversation.kind === 'team' ? null : guestName)
    || roster.filter(person => person.id !== userId).map(person => person.name).join(', ') || platformText(locale, 'cms.you_08b041')
  return {
    conversation: {
      id: conversation.id, organization_id: conversation.organization_id, title, kind: conversation.kind === 'team' ? 'team' : context.support ? 'support' : 'guest',
      name: conversation.name, is_group: conversation.is_group === 1,
      created_by_user_id: role === 'member' ? conversation.created_by_user_id : null,
      booking_id: canReadBooking ? conversation.booking_id : null,
      order_id: canReadOrder ? context.order_id : null,
      activity_path: activityPath,
      reservation: canReadBooking ? reservationInThread(context, { conversation, role }, now, locale) : undefined,
      participants: roster.map(({ invitation_id, ...person }) => {
        const can_remove = managesBookingGuests && person.role === 'guest' && (invitation_id !== null
          || (role === 'member' && person.id !== null && person.id !== conversation.user_id))
        return { ...person, can_remove, ...(can_remove && invitation_id !== null ? { invitation_id } : {}) }
      }),
      composer: { channel: conversation.kind === 'team' ? 'team' : context.airbnb ? 'airbnb' : 'email' },
      session: sessionInThread(context.session, locale),
    },
    ...result, viewer_role: role,
    capabilities: { ...groupCapabilities, can_invite_guest: managesBookingGuests && conversation.blocked_at === null },
    work: job ? { type: 'done' as const, task_id: job.task_id, version: job.version } : context.review ? { type: 'review' as const } : null,
    ...(Object.keys(jobActions).length ? { job_actions: jobActions } : {}),
    ...(Object.keys(jobResponses).length ? { job_responses: jobResponses } : {}),
    // A guest's message can become a maintenance job for whoever creates tasks.
    ...(createsTasks && conversation.kind !== 'session' ? { maintenance: { product_id: context.place_product_id, location_id: context.place_location_id, guest: firstName(guestName) } } : {}),
  }
}
