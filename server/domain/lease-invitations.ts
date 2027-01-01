import { bookingGuestManagerSql } from './conversation-participants'
import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, type DbClient } from '~/server/db'
import { conversationMemberSql } from '~/server/domain/conversations'
import { platformText } from '~/shared/platform-locales'
import { hashIdentifier } from '~/server/utils/hourly-rate-limit'

const currentLease = `SELECT 1 FROM messages m, json_each(m.payload_json, '$.signers') signer
  WHERE m.conversation_id = c.id AND m.organization_id = c.organization_id AND m.event_name = 'agreement.sent'
    AND json_extract(signer.value, '$.invite_id') = i.id
    AND NOT EXISTS (SELECT 1 FROM messages later WHERE later.conversation_id = m.conversation_id AND later.sequence > m.sequence
      AND (later.event_name IN ('agreement.sent', 'agreement.stored')
        OR (later.event_name = 'agreement.cancelled' AND json_extract(later.payload_json, '$.request_id') = m.id)))`

const activeInvite = `i.token_hash = ? AND i.expires_at > ? AND EXISTS (
  SELECT 1 FROM conversations c WHERE c.id = i.conversation_id AND c.organization_id = i.organization_id
    AND c.kind = 'booking' AND c.blocked_at IS NULL AND ${bookingGuestManagerSql('i.inviter_id')} AND EXISTS (${currentLease}))`

export function leaseInvitationUnavailable(locale: string) {
  return new HTTPError({ statusCode: 404, message: platformText(locale, 'cms.lease_invitation_unavailable'), data: { code: 'LEASE_INVITATION_UNAVAILABLE' } })
}

export async function readLeaseInvitation(db: DbClient, token: string, locale: string) {
  if (!/^[0-9a-f-]{72}$/i.test(token)) throw leaseInvitationUnavailable(locale)
  const hash = await hashIdentifier(token)
  const invite = await queryFirst<{ accepted_user_id: string | null; accepted_at: string | null }>(db, `SELECT i.accepted_user_id, i.accepted_at
    FROM conversation_guest_invites i WHERE ${activeInvite}`, [hash, new Date().toISOString()])
  if (!invite || invite.accepted_at !== null && invite.accepted_user_id === null) throw leaseInvitationUnavailable(locale)
  return { hash, accepted_user_id: invite.accepted_user_id }
}

/** A lease invitation proves access to this conversation through the email link. Better Auth owns the recipient's session. */
export async function joinLeaseConversation(db: DbClient, hash: string, userId: string, locale: string) {
  const now = new Date().toISOString()
  const results = await executeBatch(db, [{
    query: `UPDATE conversation_guest_invites AS i SET accepted_at = ?, accepted_user_id = ?
      WHERE ${activeInvite} AND i.accepted_at IS NULL
        AND EXISTS (SELECT 1 FROM user u WHERE u.id = ? AND (u.isAnonymous = 1 OR (u.emailVerified = 1 AND lower(u.email) = i.email)))
        AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = i.conversation_id AND ${conversationMemberSql('c', '?')})
        AND NOT EXISTS (SELECT 1 FROM conversation_participants p WHERE p.conversation_id = i.conversation_id AND p.user_id = ? AND p.role = 'member')`,
    params: [now, userId, hash, now, userId, userId, userId],
  }, {
    query: `INSERT INTO conversation_participants (conversation_id, organization_id, user_id, role, created_at)
      SELECT i.conversation_id, i.organization_id, ?, 'guest', ? FROM conversation_guest_invites i
       WHERE i.token_hash = ? AND changes() = 1
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET role = 'guest', archived_at = NULL
      WHERE conversation_participants.role IS NULL`,
    params: [userId, now, hash],
  }, {
    query: `SELECT i.conversation_id FROM conversation_guest_invites i
      JOIN conversation_participants p ON p.conversation_id = i.conversation_id AND p.organization_id = i.organization_id
       AND p.user_id = i.accepted_user_id AND p.role = 'guest'
      WHERE ${activeInvite} AND i.accepted_user_id = ?`,
    params: [hash, now, userId],
  }], { operation: 'Join a lease conversation' })
  const joined = results[2]?.results[0] as { conversation_id: string } | undefined
  if (!joined) throw leaseInvitationUnavailable(locale)
  return joined
}
