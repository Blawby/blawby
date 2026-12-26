import type { OrganizationAdapter } from '~/server/utils/member-access'

/** An invitation link can initiate mailbox verification only while the invitation can still be answered. */
export async function pendingInvitationRecipient(adapter: Pick<OrganizationAdapter, 'findInvitationById' | 'findMemberByOrgId'>, id: unknown) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return null
  const invitation = await adapter.findInvitationById(id)
  if (!invitation || invitation.status !== 'pending' || invitation.expiresAt.getTime() <= Date.now()) return null
  const inviter = await adapter.findMemberByOrgId({ organizationId: invitation.organizationId, userId: invitation.inviterId })
  if (!inviter) return null
  return { email: invitation.email.toLowerCase(), organization_id: invitation.organizationId, inviter_name: inviter.user.name }
}
