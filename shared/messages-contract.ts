import { conversationPath } from './inbox-screen'
import type { DashboardLayoutNode } from './dashboard-layout'
import type { ChecklistSubmissionView } from './turnover-checklist-types'

export type GuestThreadDeliveryChannel = 'email' | 'whatsapp' | 'airbnb' | 'instagram' | 'facebook' | 'push'
export type GuestThreadDeliveryStatus = 'pending' | 'sending' | 'accepted' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped'
export type InboxThreadKind = 'guest' | 'support' | 'team'
/** What Blawby's help page names itself as when it sends a support case. */
export const HELP_FORM_SOURCE = 'help_agent'
/** A `support` conversation with Airbnb's agents, whom nobody can be named behind; any other is a person who wrote from the help page. */
export const isAirbnbSupport = (conversation: Pick<ConversationHeader, 'kind' | 'composer'>) => conversation.kind === 'support' && conversation.composer.channel === 'airbnb'
export interface InboxPhoto {
  id: string
  url: string
  thumbnail_url: string
  preview_url?: string
  width: number | null
  height: number | null
}

/** A document a message carries: a job applicant's résumé or cover letter. `url` is a private link that expires. */
export interface InboxFile {
  id: string
  name: string
  size: number | null
  url: string
}

export const PLATFORM_MESSAGE_AUTHOR_KIND = 'blawby'
export const PLATFORM_MESSAGE_AUTHOR_KINDS = [PLATFORM_MESSAGE_AUTHOR_KIND] as const
export const PLATFORM_MESSAGE_AUTHOR_KINDS_SQL = PLATFORM_MESSAGE_AUTHOR_KINDS.map(value => `'${value}'`).join(', ')

export function isPlatformMessageAuthor(value: string): value is typeof PLATFORM_MESSAGE_AUTHOR_KINDS[number] {
  return PLATFORM_MESSAGE_AUTHOR_KINDS.some(author => author === value)
}

export type ConversationViewerRole = 'guest' | 'member'

export function guestConversationPath(orgSlug: string, conversationId: string): string {
  return conversationPath(orgSlug, conversationId)
}

/** Where a lease signer with no seat in the conversation reads and signs it, in their own account. */
export function leaseSignerPath(conversationId: string): string {
  return `/dashboard/account/leases/${encodeURIComponent(conversationId)}`
}

export function accountReservationPath(conversationId: string): string {
  return conversationReservationPath(guestConversationPath('account', conversationId), null)
}

export function conversationReservationPath(thread: string, bookingId: string | null): string {
  return `${thread}/reservation${bookingId === null ? '' : '/' + encodeURIComponent(bookingId)}`
}

/** A conversation entry can show its reservation beside the thread where there is room. */
export function conversationDestination(thread: string, reservation: string | undefined): string {
  if (!reservation) return thread
  const query = new URL(thread, 'https://dashboard.local').searchParams
  query.set('pane', 'beside')
  return `${reservation}?${query}`
}

export function bookingEditorPath(orgSlug: string, bookingId: string): string {
  return `/dashboard/${encodeURIComponent(orgSlug)}/bookings/${encodeURIComponent(bookingId)}`
}

/** A reservation opened from the Calendar is a screen under it: the Calendar stays the lit tab, and Back and Close return to it. */
export function calendarReservationPath(orgSlug: string, bookingId: string): string {
  return `/dashboard/${encodeURIComponent(orgSlug)}/calendar/reservation/${encodeURIComponent(bookingId)}`
}

/** A scheduling role can read a reservation without having a seat in its conversation. */
export function bookingConversationOrRecordPath(orgSlug: string, bookingId: string, readableConversationId: string | null): string {
  if (readableConversationId === null) return bookingEditorPath(orgSlug, bookingId)
  const thread = guestConversationPath(orgSlug, readableConversationId)
  return conversationDestination(thread, conversationReservationPath(thread, bookingId))
}

export interface MessageLink { label: string; url: string }

export interface ConversationDelivery {
  id: string
  channel: GuestThreadDeliveryChannel
  status: GuestThreadDeliveryStatus
  error: string | null
  updated_at: string
}

/** A delivery to someone failed, or every one was skipped; derived from recorded provider states. */
export function conversationDeliveryFailed(deliveries: readonly Pick<ConversationDelivery, 'status'>[]): boolean {
  return deliveries.some(delivery => delivery.status === 'failed') || (deliveries.length > 0 && deliveries.every(delivery => delivery.status === 'skipped'))
}

/** A message. `checklist` is a turnover checklist submitted with Done, each item as required and answered, flagged first, its photo one of
 * `photos`; such a message always says its own time, the time its photos were taken. */
export type ConversationMessage = ConversationMessageFields & ({ checklist?: undefined; time: string | null } | { checklist: ChecklistSubmissionView; time: string })

interface ConversationMessageFields {
  type: 'message'
  id: string
  sequence: number
  author_user_id: string | null
  /** Who wrote it, as stored: the guest's own words, a member, or Blawby (a booking's opening, a support mirror). `side` is where it is drawn. */
  author_kind: 'guest' | 'member' | typeof PLATFORM_MESSAGE_AUTHOR_KINDS[number]
  side: 'guest' | 'business'
  author: string
  automatic: boolean
  /** Blawby's post of a job: the card the job's Done is on. */
  job: boolean
  job_status?: 'open' | 'done' | 'skipped' | 'cancelled' | null
  /** An open clean: whether its cleaner has accepted it (#2091). */
  job_confirmation?: 'confirmed' | 'not_confirmed' | null
  /** For the business: the cleaner who submitted it, when they are in the conversation to be messaged. */
  assigned_user_id?: string
  /** An Instagram or Facebook comment: what it is, and the post it is under. */
  comment?: { label: string; permalink: string | null }
  /** Blawby's own links in `body`, each written there as `label:` and the address under it: a thread that draws links shows the label alone. */
  links?: MessageLink[]
  sent_at: string
  body: string | null
  photos: InboxPhoto[]
  files: InboxFile[]
  unshown_files: number
  receipt: string | null
  retryable: boolean
  /** A delivery of this message failed and still waits on the business: the "!" under it. */
  not_delivered?: true
  deliveries: ConversationDelivery[]
  actions?: DashboardLayoutNode['options']
}

export type ConversationEntry =
  | { type: 'day'; id: string; label: string }
  /** `agreement` marks the booking's agreement record, which opens the agreement to read or sign. */
  | { type: 'event'; id: string; sequence: number; text: string; sent_at: string; agreement?: true }
  | ConversationMessage

export interface ConversationParticipant {
  id: string | null
  /** The booker manages an invited guest by its conversation-scoped invitation ID. */
  invitation_id?: string
  name: string
  image: string | null
  role: ConversationViewerRole
  /** What the person is here, as the conversation names them: Guest, Host, Co-host or Team. */
  title: string
  can_remove: boolean
}

export interface ConversationHeader {
  id: string
  organization_id: string
  kind: InboxThreadKind
  title: string
  customer_name?: string
  name: string | null
  is_group: boolean
  created_by_user_id: string | null
  booking_id: string | null
  /** The order this buyer's conversation is about, for the business's members. */
  order_id: string | null
  /** The business's slug and vertical: the routes the thread links to and the word it uses for the other party. */
  organization_slug: string
  vertical: string | null
  activity_path: string | null
  /** The booking's existing confirmation or creation, placed in the transcript's order. */
  reservation?: {
    at: string
    summary: string
    day: Extract<ConversationEntry, { type: 'day' }>
    confirmation: { message_id: string | null; text: string } | null
    trip?: { heading: string; location: string | null; status: string; dates: string; name: string; image: string | null }
  }
  participants: ConversationParticipant[]
  composer: { channel: 'airbnb' | 'instagram' | 'facebook' | 'email' | 'team' }
  /** The class or experience date a session's conversation is for; it opens that session. */
  session: { id: string; product_id: string; date: string; when: string } | null
}

export interface ConversationEntriesPage {
  conversation_id: string
  entries: ConversationEntry[]
  page: {
    before: number | null
    oldest: number | null
    newest: number | null
    read_through: number | null
  }
}

export interface ConversationPage extends Omit<ConversationEntriesPage, 'conversation_id'> {
  conversation: ConversationHeader
  viewer_role: ConversationViewerRole
  /** The Inbox shows a delivery failure until it is sent again or dismissed. */
  not_delivered: boolean
  capabilities: {
    can_manage_participants: boolean
    can_invite_guest: boolean
    can_leave: boolean
  }
  /** What the viewer does here: Done for the job this conversation is about, or Review a request or change waiting on them. */
  work: { type: 'done'; task_id: string; version: number } | { type: 'review' } | null
  /** For a member: the work they owe in this conversation, the card only they see at its foot, as Airbnb's suggestion. A booking's opens the reservation; a missing email opens the guest's details. */
  owed?: { kind: 'booking_review' | 'booking_change' | 'message_delivery' | 'order_fulfillment'; text: string; to?: string }
  /** The open task each actionable job message represents, keyed by message ID. */
  job_actions?: Record<string, string>
  /** The job messages whose Done opens the home's turnover checklist. */
  job_checklists?: string[]
  /** The cleans the viewer can accept or hand back, by job message ID: their task and its version. */
  job_responses?: Record<string, { task_id: string; version: number }>
  /** For whoever creates tasks in a guest conversation: where a guest's report is, to make a maintenance job of it. */
  maintenance?: { product_id: string | null; location_id: string | null; guest: string }
  /** For a member: the newest scheduled messages to this conversation that failed before any of it reached the thread, in place at the time they were to go. Each can be sent again. */
  failed_sends?: Array<{ id: string; title: string; reason: string; sent_at: string
    /** The message as its guest would have received it; absent when its booking cannot fill it. */
    body?: string
    /** Absent once someone dismissed the failure. */
    not_delivered?: true }>
  /** When more failed than failed_sends shows: the line that opens the outbox, which lists them all. */
  failed_sends_outbox?: { label: string; to: string }
}

export interface ConversationDetails {
  photos: Array<InboxPhoto & { sent_at: string }>
  /** The viewer's own Mute: no message alerts. */
  muted_at: string | null
  actions: { mark_unread: boolean; mute: boolean; archive: boolean; unarchive: boolean; report: boolean; block: boolean; unblock: boolean }
}
