import type { AuthContext } from '@better-auth/core'
import { getOrgAdapter } from 'better-auth/plugins'

/** An invitation link can initiate mailbox verification only while the invitation can still be answered. */
export async function pendingInvitationRecipient(context: AuthContext, id: unknown): Promise<string | null> {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return null
  const adapter = getOrgAdapter(context)
  const invitation = await adapter.findInvitationById(id)
  if (!invitation || invitation.status !== 'pending' || invitation.expiresAt.getTime() <= Date.now()) return null
  const inviter = await adapter.findMemberByOrgId({ organizationId: invitation.organizationId, userId: invitation.inviterId })
  return inviter ? invitation.email.toLowerCase() : null
}
