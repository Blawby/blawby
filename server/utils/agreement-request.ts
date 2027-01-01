import { HTTPError, type H3Event } from 'nitro'
import { cloudflareEnv } from '~/server/utils/api-response'
import { requireManager, stayAccessFor } from '~/server/domain/stays'
import { conversationIdParam, conversationRequest, messageSession } from '~/server/utils/conversation-request'
import { assertAssignedBookingAccess, joinedMemberPrincipal } from '~/server/utils/member-access'
import { leaseSignerConversation, type AgreementViewer } from '~/server/domain/agreements'

/** A booking conversation's agreement request: the conversation's own access, and whether the viewer may change the booking's document. */
export async function agreementRequest(event: H3Event) {
  const request = await conversationRequest(event)
  const { db, env, user, conversation, role, membership } = request
  if (conversation.kind !== 'booking' || !conversation.booking_id) throw new HTTPError({ statusCode: 404, message: 'This conversation has no booking', data: { code: 'BOOKING_NOT_FOUND', field: 'conversation_id' } })
  const canManage = role === 'member' && membership
    ? await assertAssignedBookingAccess(db, { ...joinedMemberPrincipal(membership, { env, event }), bookingId: conversation.booking_id, action: 'update' }).then(() => true, (error: unknown) => {
        if (error instanceof HTTPError && error.statusCode === 404) return false
        throw error
      })
    : false
  const viewer: AgreementViewer = { userId: user.id, verifiedEmail: user.emailVerified ? user.email : null, canManage, guest: role === 'guest' }
  return { ...request, viewer, actor: { userId: user.id, name: user.name } }
}

/** Reading and signing the agreement: the conversation's readers, and a co-owner who signs it without a seat in the conversation. */
export async function agreementSignerRequest(event: H3Event) {
  try {
    return await agreementRequest(event)
  } catch (error) {
    if (!(error instanceof HTTPError && error.statusCode === 404)) throw error
    const { env, db, user } = await messageSession(event)
    const verifiedEmail = user.emailVerified ? user.email : null
    const conversation = await leaseSignerConversation(db, conversationIdParam(event), verifiedEmail)
    if (!conversation) throw error
    const viewer: AgreementViewer = { userId: user.id, verifiedEmail, canManage: false, guest: false }
    return { env, conversation, viewer, actor: { userId: user.id, name: user.name } }
  }
}

/** The guided lease setup takes its own operation's rule: whoever manages the stay. */
export async function requireLeaseManager(event: H3Event, membership: Awaited<ReturnType<typeof conversationRequest>>['membership']) {
  if (!membership) throw new HTTPError({ statusCode: 403, message: 'Only workspace owners and admins can set up a lease', data: { code: 'STAY_ROLE_REQUIRED' } })
  requireManager(await stayAccessFor(joinedMemberPrincipal(membership, { env: cloudflareEnv(event), event })))
}

export function requireAgreementManager(viewer: AgreementViewer) {
  if (!viewer.canManage) throw new HTTPError({ statusCode: 403, message: 'Only the business can change this booking’s documents', data: { code: 'FORBIDDEN', field: 'conversation_id' } })
}
