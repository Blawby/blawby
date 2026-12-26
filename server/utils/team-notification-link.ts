import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { queryFirst, type DbClient } from '~/server/db'
import { isTeamNotificationReference } from '~/shared/auth/invitation'
import { conversationMemberSql } from '~/server/domain/conversations'

/** The link hides the existing receipt ID and its recipient. It grants no access. */
export function teamNotificationReference(secret: string, deliveryId: string, userId: string) {
  return symmetricEncrypt({ key: `team-notification:${secret}`, data: JSON.stringify([deliveryId, userId]) })
}

/** The recorded address must still belong to the same verified team member. */
export async function teamNotificationRecipient(db: DbClient, reference: unknown, secret: string) {
  if (!isTeamNotificationReference(reference)) return null
  let decoded: string
  try {
    decoded = await symmetricDecrypt({ key: `team-notification:${secret}`, data: reference })
  } catch (error) {
    // Better Auth's cipher refuses the authentication tag on an edited or obsolete link.
    if (error instanceof Error && error.message === 'invalid tag') return null
    throw error
  }
  const [deliveryId, userId] = JSON.parse(decoded) as [string, string]
  return await queryFirst<{
    email: string; user_id: string; conversation_id: string; organization_id: string; organization_slug: string
  }>(db, `
    SELECT u.email, u.id AS user_id, c.id AS conversation_id, c.organization_id, o.slug AS organization_slug
    FROM guest_thread_deliveries d
    JOIN messages m ON m.id = d.message_id
    JOIN conversations c ON c.id = m.conversation_id AND c.organization_id = m.organization_id
    JOIN organization o ON o.id = c.organization_id
    JOIN user u ON u.id = ? AND u.email = lower(trim(json_extract(d.email_json, '$.message.to')))
    WHERE d.id = ? AND d.purpose = 'owner_alert' AND d.channel = 'email'
      AND d.status IN ('accepted', 'sent', 'delivered', 'read')
      AND u.emailVerified = 1 AND u.isAnonymous = 0
      AND (NOT COALESCE(u.banned, 0) OR u.banExpires <= unixepoch())
      AND ${conversationMemberSql('c', 'u.id', 'team')}
  `, [userId, deliveryId]) ?? null
}
