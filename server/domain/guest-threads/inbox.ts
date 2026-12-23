import { platformText } from '~/shared/platform-locales'
import { conversationDeliveryFailed } from '~/shared/messages-contract'
import { executeBatch, type DbClient } from '~/server/db'
import type { ConversationDetails, ConversationViewerRole } from '~/shared/messages-contract'
import { messagePhotoLinks, messagePhotoRowsSql, type MessagePhotoRow } from './attachments'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import type { HistoryDelivery } from './deliveries'
import { resolveGuestThreadMailbox } from './mailbox'
import { participantLabel, type GuestRequest } from '~/server/domain/requests'
import { providerTimestamp } from '~/server/integrations/channex/messages'
import { conversationAccessDenied, fromSomeoneElseSql, guestVisibleSql, isEventMessage, MIRRORED_EVENT, participantGuard, SUPPORT_CONVERSATION_SQL, type ConversationRow, type MessageRow } from '~/server/domain/conversations'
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
export function conversationDeliveryReceipt(deliveries: readonly Pick<HistoryDelivery, 'purpose' | 'provider' | 'status'>[], guestName: string, locale: string = 'en'): string | null {
  const replies = conversationReplyDeliveries(deliveries)
  if (!replies.length) return null
  if (conversationDeliveryFailed(replies)) return platformText(locale, 'cms_metadata.messages.not_delivered')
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

/**
 * "In this conversation": its visible photos and the viewer's mailbox actions.
 * Everyone uses the roster already loaded with the conversation.
 */
export async function getConversationDetails(db: DbClient, env: MediaLinkEnv, conversation: ConversationRow, userId: string, role: ConversationViewerRole, now = new Date()): Promise<ConversationDetails> {
  const { id, organization_id: organizationId } = conversation
  const guard = participantGuard('c', userId, role)
  const [factsResult, photosResult] = await executeBatch(db, [
    { query: `SELECT c.blocked_at, c.last_message_at, seat.archived_at, seat.muted_at, seat.starred_at, COALESCE(b.ends_at, s.ends_at) AS ends_at, ${SUPPORT_CONVERSATION_SQL('c')} AS support,
        EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND ${fromSomeoneElseSql('m', 'c')}) AS someone_else_wrote
        FROM conversations c
        LEFT JOIN conversation_participants seat ON seat.conversation_id = c.id AND seat.organization_id = c.organization_id AND seat.user_id = ?
        LEFT JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
        LEFT JOIN product_sessions s ON c.kind = 'session' AND s.id = c.product_session_id AND s.organization_id = c.organization_id
        WHERE c.id = ? AND c.organization_id = ? AND ${guard.sql}`, params: [userId, userId, userId, userId, id, organizationId, ...guard.params] },
    { query: messagePhotoRowsSql(
      `mp.owner_type = 'message' AND m.conversation_id = ? AND mp.organization_id = ? AND ${guard.sql}
        ${role === 'guest' ? `AND ${guestVisibleSql('m', 'c.user_id = ?')}` : ''}`,
      'JOIN messages m ON m.id = mp.owner_id AND m.organization_id = mp.organization_id JOIN conversations c ON c.id = m.conversation_id',
      `, m.author_kind, m.event_name, m.occurred_at,
       CASE WHEN m.event_name = '${MIRRORED_EVENT}' THEN json_extract(m.payload_json, '$.provider_inserted_at') END AS provider_time`,
      'm.sequence, mp.sort_order',
    ), params: [id, organizationId, ...guard.params, ...(role === 'guest' ? [userId] : [])] },
  ], { operation: 'Read conversation details' })
  const facts = factsResult!.results[0] as { support: number; blocked_at: string | null; archived_at: string | null; muted_at: string | null; starred_at: string | null; someone_else_wrote: number; last_message_at: string; ends_at: string | null } | undefined
  if (!facts) conversationAccessDenied()
  const photoRows = photosResult!.results as (MessagePhotoRow & Pick<MessageRow, 'author_kind' | 'event_name' | 'occurred_at'> & { provider_time: string | null })[]
  const photos = (await Promise.all(photoRows.filter(row => !isEventMessage(row)).map(async row => {
    const links = await messagePhotoLinks(env, row)
    return {
      id: row.id, url: links.url, thumbnail_url: links.thumbnail_url ?? links.url, width: row.width, height: row.height,
      sent_at: row.event_name === MIRRORED_EVENT ? providerInstant(providerTimestamp(row.provider_time, `message:${row.owner_id}`, 'provider_inserted_at')) : row.occurred_at,
    }
  }))).sort((a, b) => b.sent_at.localeCompare(a.sent_at))
  const mailbox = resolveGuestThreadMailbox(facts, facts.ends_at === null ? null : { ends_at: facts.ends_at }, now.toISOString(), { lastMessageAt: facts.last_message_at }, role === 'member' ? 'member' : 'buyer')
  // A guest is reported or blocked from their own conversation, not from a session's that others share.
  const canModerate = role === 'member' && (conversation.kind === 'contact' || conversation.kind === 'booking') && !facts.support
  return {
    photos,
    // A member's own Mute and Star; a guest's seat has neither.
    muted_at: facts.muted_at,
    starred_at: facts.starred_at,
    actions: {
      // Mark as unread needs a message from someone else to mark.
      mark_unread: facts.someone_else_wrote === 1,
      mute: role === 'member',
      star: role === 'member',
      archive: mailbox.canArchive,
      unarchive: mailbox.canUnarchive,
      report: canModerate,
      block: canModerate && mailbox.mailbox !== 'blocked',
      unblock: canModerate && mailbox.mailbox === 'blocked',
    },
  }
}
