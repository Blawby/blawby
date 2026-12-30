import type { OrganizationAdapter } from '~/server/utils/member-access'

export const maskedMailbox = (email: string) => `${email[0]}•••@•••`

/** A first sign-in by email code can leave the sender without a profile name. */
export function invitationSender(user: { name: string; email: string }, verifiedRecipient: boolean) {
  return user.name.trim() || (verifiedRecipient ? user.email : maskedMailbox(user.email))
}

/** An invitation link can initiate mailbox verification only while the invitation can still be answered. */
export async function pendingInvitationRecipient(adapter: Pick<OrganizationAdapter, 'findInvitationById' | 'findMemberByOrgId'>, id: unknown) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return null
  const invitation = await adapter.findInvitationById(id)
  if (!invitation || invitation.status !== 'pending' || invitation.expiresAt.getTime() <= Date.now()) return null
  const inviter = await adapter.findMemberByOrgId({ organizationId: invitation.organizationId, userId: invitation.inviterId })
  if (!inviter) return null
  return { email: invitation.email.toLowerCase(), organization_id: invitation.organizationId, inviter: inviter.user }
}
