import { HTTPError, type H3Event } from 'nitro'
import { leaseSignerConversation, readBookingAgreement } from '~/server/domain/agreements'
import { agreementSignScreen } from '~/server/utils/booking-agreement-screen'
import type { CloudflareEnv } from '~/server/utils/auth'
import { applicationLocale } from '~/server/utils/localization'
import { ACCOUNT_ACTIVITY_PATH } from '~/shared/account-activity'
import { platformText } from '~/shared/platform-locales'

/** The signing screen of a lease whose signer has no seat in its conversation. */
export async function accountLeaseSignScreen(event: H3Event, env: CloudflareEnv, user: { id: string; name: string; email: string; emailVerified: boolean }, conversationId: string) {
  const locale = applicationLocale(event)
  const verifiedEmail = user.emailVerified ? user.email : null
  const conversation = await leaseSignerConversation(env.DB, conversationId, verifiedEmail)
  if (!conversation) throw new HTTPError({ statusCode: 404, message: platformText(locale, 'cms.lease_signer_unavailable') })
  const { agreement } = await readBookingAgreement(env, conversation, { userId: user.id, verifiedEmail, canManage: false, guest: false }, { userId: user.id, name: user.name }, locale)
  return agreementSignScreen(locale, { agreement, conversation: conversation.id, back: ACCOUNT_ACTIVITY_PATH })
}
