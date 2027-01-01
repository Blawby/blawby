import { applicationLocale } from '~/server/utils/localization'
import { defineHandler } from 'nitro'
import { joinLeaseConversation, leaseInvitationUnavailable, readLeaseInvitation } from '~/server/domain/lease-invitations'
import { cloudflareEnv, jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { ensureInteractionUser, getAuthSession } from '~/server/utils/auth'
import { requireFinancialBrowserOrigin } from '~/server/utils/financial-browser'
import { guestConversationPath } from '~/shared/messages-contract'

export default defineHandler(async event => {
  requireFinancialBrowserOrigin(event)
  const env = cloudflareEnv(event)
  const locale = applicationLocale(event)
  const { token } = await readStrictBody<{ token?: string }>(event, { token: 'string' })
  const invite = await readLeaseInvitation(env.DB, token ?? '', locale)
  const session = await getAuthSession(event, env)
  if (invite.accepted_user_id !== null && session?.user.id !== invite.accepted_user_id) throw leaseInvitationUnavailable(locale)
  const user = session?.user ?? await ensureInteractionUser(event, env)
  const joined = await joinLeaseConversation(env.DB, invite.hash, user.id, locale)
  return jsonResponse({ to: guestConversationPath('account', joined.conversation_id) }, { headers: { 'cache-control': 'private, no-store' } })
})
