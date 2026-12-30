import { platformText } from '~/shared/platform-locales'
import { conversationDeliveryFailed } from '~/shared/messages-contract'
import { bound, type BatchQuery } from '~/server/db'
import type { ConversationDetails, ConversationViewerRole } from '~/shared/messages-contract'
import { messagePhotoLinks, messagePhotoRowsSql, type MessagePhotoRow } from './attachments'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import type { HistoryDelivery } from './deliveries'
import { resolveGuestThreadMailbox } from './mailbox'
import { participantLabel, type GuestRequest } from '~/server/domain/requests'
import { providerTimestamp } from '~/server/integrations/channex/messages'
import { conversationAccessDenied, conversationAccessQuery, guestVisibleSql, isEventMessage, MIRRORED_EVENT, unreadSql, AIRBNB_SUPPORT_CONVERSATION_SQL, type ConversationRow, type MessageRow } from '~/server/domain/conversations'
import { firstName, providerInstant } from './presentation'

export function conversationGuestName(thread: GuestRequest, support: boolean, airbnb: boolean): string {
  if (support) return 'Airbnb Support'
  const name = thread.payload.guest.name
  return airbnb && name ? firstName(name) : participantLabel(thread)
}

const RECEIPT_RANK = ['pending', 'sending', 'accepted', 'sent', 'delivered', 'read'] as const

/** Reply delivery facts already recorded for the message, preferring real providers over local logs. */
export function conversationReplyDeliveries<T extends Pick<HistoryDelivery, 'purpose' | 'provider' | 'status'>>(deliveries: readonly T[]): T[] {
  const attempts = deliveries.filter(delivery => delivery.purpose === 'member_reply' || delivery.purpose === 'scheduled_message')
  const providerReplies = attempts.filter(delivery => delivery.provider !== 'log_only')
  return providerReplies.length ? providerReplies : attempts
}

/** What became of a reply, said once under the newest one as Airbnb says it. */
export function conversationDeliveryReceipt(deliveries: readonly Pick<HistoryDelivery, 'purpose' | 'provider' | 'status' | 'error'>[], guestName: string, locale: string = 'en'): string | null {
  const replies = conversationReplyDeliveries(deliveries)
  if (!replies.length) return null
  if (conversationDeliveryFailed(replies)) return replies.find(delivery => delivery.provider === 'meta' && delivery.purpose === 'scheduled_message' && delivery.status === 'failed')?.error
    ?? platformText(locale, 'cms_metadata.messages.not_delivered')
  const best = replies.reduce((top, delivery) => RECEIPT_RANK.indexOf(delivery.status as typeof RECEIPT_RANK[number]) > RECEIPT_RANK.indexOf(top.status as typeof RECEIPT_RANK[number]) ? delivery : top)
  // An email that was only logged reached nobody, so nothing is said of its delivery.
  if (best.provider === 'log_only') return null
  switch (best.status) {
    case 'read': return platformText(locale, 'cms_metadata.messages.read_by_guest', { guest: guestName })
    case 'delivered': return platformText(locale, 'cms_metadata.messages.delivered')
    case 'accepted': case 'sent': return platformText(locale, 'cms_metadata.messages.sent')
    default: return platformText(locale, 'cms_metadata.messages.sending')
  }
}

type ConversationDetailsPhoto = MessagePhotoRow & Pick<MessageRow, 'author_kind' | 'event_name' | 'occurred_at'> & { provider_time: string | null }
type ConversationDetailsRow = {
  conversation_kind: ConversationRow['kind']; viewer_role: ConversationViewerRole; support: number; someone_else_wrote: number;
  blocked_at: string | null; archived_at: string | null; muted_at: string | null; last_message_at: string; ends_at: string | null;
} & (ConversationDetailsPhoto | { id: null })

/** "In this conversation": its visible photos and the viewer's mailbox actions from one access snapshot. */
export function prepareConversationDetails(conversationId: string, userId: string | BatchQuery, now = new Date()) {
  const user = bound(userId)
  const access = conversationAccessQuery({ query: '(SELECT user_id FROM viewer)' }, conversationId)
  // Message sequences start at 1, so this checks for any message eligible for Mark as unread.
  const markUnread = unreadSql('c', { sql: 'viewer.user_id' }, 0)
  const photoQuery = messagePhotoRowsSql(
    `m.conversation_id = (SELECT id FROM authorized) AND mp.owner_type = 'message'
      AND (c.viewer_role = 'member' OR ${guestVisibleSql('m', 'c.user_id = viewer.user_id')})`,
    `JOIN messages m ON m.id = mp.owner_id AND m.organization_id = mp.organization_id
      JOIN authorized c ON c.id = m.conversation_id AND c.organization_id = m.organization_id
      CROSS JOIN viewer`,
    `, m.author_kind, m.event_name, m.occurred_at, m.sequence AS message_sequence, mp.sort_order,
      CASE WHEN m.event_name = '${MIRRORED_EVENT}' THEN json_extract(m.payload_json, '$.provider_inserted_at') END AS provider_time`,
    'm.sequence, mp.sort_order',
  )
  const queries: BatchQuery[] = [{
    query: `WITH viewer AS MATERIALIZED (SELECT ${user.query} AS user_id),
      authorized AS MATERIALIZED (${access.query}),
      facts AS MATERIALIZED (
        SELECT c.kind AS conversation_kind, c.viewer_role, c.blocked_at, c.last_message_at, seat.archived_at, seat.muted_at,
          COALESCE(b.ends_at, s.ends_at) AS ends_at, ${AIRBNB_SUPPORT_CONVERSATION_SQL('c')} AS support, ${markUnread.sql} AS someone_else_wrote
        FROM authorized c CROSS JOIN viewer
        LEFT JOIN conversation_participants seat ON seat.conversation_id = c.id AND seat.organization_id = c.organization_id AND seat.user_id = viewer.user_id
        LEFT JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
        LEFT JOIN product_sessions s ON c.kind = 'session' AND s.id = c.product_session_id AND s.organization_id = c.organization_id
      )
      SELECT facts.*, photos.* FROM facts LEFT JOIN (${photoQuery}) photos ON 1
      ORDER BY photos.message_sequence, photos.sort_order`,
    params: [...user.params, ...access.params ?? [], ...markUnread.params],
  }]
  return { queries, read }

  async function read(env: MediaLinkEnv, [result]: D1Result[]): Promise<ConversationDetails> {
    const rows = result!.results as ConversationDetailsRow[]
    const facts = rows[0]
    if (!facts) conversationAccessDenied()
    const photoRows = rows.filter(row => row.id !== null).filter(row => !isEventMessage(row))
    const photos = (await Promise.all(photoRows.map(async row => {
      const links = await messagePhotoLinks(env, row)
      return {
        id: row.id, url: links.url, thumbnail_url: links.thumbnail_url ?? links.url, width: row.width, height: row.height,
        sent_at: row.event_name === MIRRORED_EVENT ? providerInstant(providerTimestamp(row.provider_time, `message:${row.owner_id}`, 'provider_inserted_at')) : row.occurred_at,
      }
    }))).sort((a, b) => b.sent_at.localeCompare(a.sent_at))
    const member = facts.viewer_role === 'member'
    const mailbox = resolveGuestThreadMailbox(facts, facts.ends_at === null ? null : { ends_at: facts.ends_at }, now.toISOString(), { lastMessageAt: facts.last_message_at }, member ? 'member' : 'buyer')
    const canModerate = member && (facts.conversation_kind === 'contact' || facts.conversation_kind === 'booking') && !facts.support
    return {
      photos,
      muted_at: facts.muted_at,
      actions: {
        mark_unread: facts.someone_else_wrote === 1,
        mute: member,
        archive: mailbox.canArchive,
        unarchive: mailbox.canUnarchive,
        report: canModerate,
        block: canModerate && mailbox.mailbox !== 'blocked',
        unblock: canModerate && mailbox.mailbox === 'blocked',
      },
    }
  }
}
