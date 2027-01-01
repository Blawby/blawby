import type { GuestRequest } from '~/server/domain/requests'
import type { BatchQuery } from '~/server/db'
import type { TodayIcon } from '~/shared/dashboard-today'
import type { GuestThreadMailbox } from './mailbox'
import type { GuestThreadDeliveryChannel, GuestThreadDeliveryStatus, InboxPhoto, InboxThreadKind } from '../../../shared/messages-contract'

export type { GuestThreadDeliveryChannel, GuestThreadDeliveryStatus, InboxPhoto, InboxThreadKind }

/** What the inbox filters by: a team conversation that carries a job is under Jobs, any other under Team. `staff` is both, for the installed apps, which have no Jobs filter. */
export type InboxFilterKind = InboxThreadKind | 'job' | 'staff'
export type GuestThreadSubmissionType = 'contact' | 'booking' | 'stay'
export type GuestThreadDeliveryProvider = 'resend' | 'meta' | 'channex' | 'apns' | 'fcm' | 'web_push' | 'log_only'
export type GuestThreadDeliveryPurpose = 'owner_alert' | 'guest_acknowledgement' | 'member_reply' | 'scheduled_message' | 'status_update'

export type GuestThreadRow = GuestRequest

export interface GuestThreadDeliveryRow {
  id: string
  message_id: string | null
  activity_entry_id: string | null
  task_id: string | null
  channel: GuestThreadDeliveryChannel
  provider: GuestThreadDeliveryProvider
  purpose: GuestThreadDeliveryPurpose
  status: GuestThreadDeliveryStatus
  provider_message_id: string | null
  email_json: string | null
  email_message_id: string | null
  error: string | null
  created_at: string
  updated_at: string
}

export interface GuestThreadPagination {
  limit: number
  offset: number
  has_more: boolean
  next_offset: number | null
}

export interface GuestThreadEntryAttachmentViewModel {
  id: string
  url: string
  /** The small rendition for a gallery tile; an asset with none yet is served at `url`. */
  thumbnailUrl: string
  previewUrl?: string
  alt: string | null
  width: number | null
  height: number | null
}

/** The mark at the corner of the person's circle: Airbnb, or the business's own site and email. */
export type InboxChannel = 'airbnb' | 'instagram' | 'facebook' | 'direct'

/** One row of the list, as Airbnb's hosting inbox draws it. */
export interface InboxRow {
  id: string
  booking_id?: string
  last_message_at?: string
  kind: InboxThreadKind
  title: string
  avatar_initial: string
  /** The listing's cover photo; null when the conversation is about no listing or it has none. */
  image_url: string | null
  /** For a job's conversation: the picture Today's card draws for its kind of work when the home has none. */
  job_icon?: TodayIcon
  channel: InboxChannel
  /** The home or location the conversation is about; null for one with the business itself. */
  home: string | null
  /** "Oct 16 – 23", "In 3 days", "Check out tomorrow"; null when the conversation has no dates. */
  when: string | null
  /** The last message's words, or "Sent a photo"; empty when nobody has written words yet (a booking with no note). */
  preview: string
  /** "You", or the sender's first name; null when there is no preview. */
  preview_from: string | null
  /** The last message is Blawby's own notice (a job, a refund), written by the platform rather than a person or a mirrored Airbnb Support message. */
  preview_notice: boolean
  /** The last message's time in the home's timezone: "2:33 PM", "Yesterday", "Mon", "Nov 2". */
  time: string
  /** When that was, for the dashboard, which says it in the reader's own zone. */
  sent_at?: string
  unread: boolean
  /** Mark as unread has a message from someone else to mark. */
  markable: boolean
  /** When the viewer muted it, for a member's own list; a guest's list has none. */
  muted_at?: string | null
  can_restore?: true
  /** The work the viewer owes here, as Today's card says it ("Review the request"): the row is listed under Priority and says it in place of its preview, as Airbnb's host inbox. */
  owed?: string
  /** A message here was not delivered: the row carries the "!" iOS Messages marks it with until the message is sent again or the mark is dismissed. */
  not_delivered?: true
}

export interface InboxListPage {
  threads: InboxRow[]
  pagination: GuestThreadPagination
  /** The reader's Current mailbox holds an unread conversation, whatever this page's filters. */
  has_unread: boolean
}

export interface ListGuestThreadsOptions {
  locale?: string
  conversationIds?: string[]
  includeSortKey?: boolean
  includeSentAt?: boolean
  includeReservation?: boolean
  buyerAudience?: boolean
  organizationId?: string | null
  locationId?: string | null
  assignedMemberId?: string | null
  userId: string
  type?: GuestThreadSubmissionType | null
  unreadOnly?: boolean
  /** Current or Past, as `resolveGuestThreadMailbox` defines them. Null lists both. */
  mailbox?: GuestThreadMailbox | null
  /** The inbox's kind filter; null lists every kind. */
  kind?: InboxFilterKind | null | { /** The filter the batch reads: a workspace's own, or that of the conversation the list is beside. */ filter: BatchQuery }
  /** Matches the guest's name, the home and the conversation's words. */
  q?: string | null
  limit?: number
  offset?: number
  /** The list is read by a released iPhone app, which draws a dated row without its title. */
  releasedApp?: boolean
  /** The list the installed iPhone and Android apps read. They draw every `support` row as Airbnb's, so a help-page case is a guest's there. */
  installedApp?: boolean
}
