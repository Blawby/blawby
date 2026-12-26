import { isAPIError } from 'better-auth/api'
import { HTTPError, type H3Event } from 'nitro'
import { queryFirst } from '~/server/db'
import { cloudflareEnv } from '~/server/utils/api-response'
import { createAuth, getAuthSession } from '~/server/utils/auth'
import { pendingInvitationRecipient } from '~/server/utils/invitation-recipient'
import { applicationLocale } from '~/server/utils/localization'
import { accountAvailabilityPath, ACCOUNT_WORKSPACE_PICKER } from '~/shared/account-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { InvitationScreen } from '~/shared/auth/invitation'
import { isOrganizationWideRole, organizationRoleLabel } from '~/utils/organization-access'
import { formatTimestamp } from '~/utils/timezone'

/** A workspace invitation as Better Auth reads it for its recipient, and its two answers, which Better Auth's own endpoints take. */
export async function readInvitationScreen(event: H3Event, invitationId?: string): Promise<InvitationScreen> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  if (!invitationId) return { title: t('choose_an_invitation'), presentation: dashboardPresentation, fields: [], rows: [] }
  const env = cloudflareEnv(event)
  const auth = createAuth(env)
  const base = { presentation: dashboardPresentation, fields: [], back_to: ACCOUNT_WORKSPACE_PICKER.to }
  const [email, session] = await Promise.all([
    auth.$context.then(context => pendingInvitationRecipient(context, invitationId)),
    getAuthSession(event, env, { authoritative: true }),
  ])
  if (!email) return { ...base, title: t('invitation_unavailable'), rows: [] }
  if (!session?.user.emailVerified || session.user.email.toLowerCase() !== email) {
    const masked = `${email[0]}•••@•••`
    const url = new URL('/accept-invitation/' + encodeURIComponent(invitationId), env.BETTER_AUTH_URL).href
    const lead = t('invitation_code_offer', { email: masked })
    return {
      ...base,
      title: t('join_workspace'),
      lead,
      rows: [{ id: 'verify-invitation', label: t('continue'), external_url: url }],
      verification: {
        lead,
        sent: t('invitation_code_sent', { email: masked }),
        code_label: t('verification_code'),
        continue_label: t('continue'),
        resend_label: t('resend'),
        send_failed: t('invitation_code_send_failed'),
        confirm_failed: t('invitation_code_confirm_failed'),
      },
    }
  }
  const invitation = await auth.api.getInvitation({ headers: event.req.headers, query: { id: invitationId } }).catch((error: unknown) => {
    if (!isAPIError(error)) throw error
    if (error.body?.code === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION'
      || error.body?.code === 'INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION'
      || (error.statusCode === 400 && error.body?.message === 'Invitation not found!')) return null
    throw new HTTPError({ statusCode: error.statusCode, message: error.message, data: error.body, cause: error })
  })
  if (!invitation) return { ...base, title: t('invitation_unavailable'), rows: [] }
  const business = await queryFirst<{ timezone: string; vertical: string | null }>(env.DB, 'SELECT timezone, vertical FROM organization WHERE id = ?', [invitation.organizationId])
  if (!business) throw new Error('The invitation organization is missing')
  const role = organizationRoleLabel(invitation.role, locale, business.vertical)
  const expires = formatTimestamp(new Date(invitation.expiresAt).toISOString(), locale, business.timezone, { month: 'long', day: 'numeric', year: 'numeric' })
  // Someone who runs the workspace opens it; a team member opens their own hours for it.
  const destination = isOrganizationWideRole(invitation.role) ? `/dashboard/${encodeURIComponent(invitation.organizationSlug)}` : accountAvailabilityPath(invitation.organizationId)
  const answer = (id: 'accept' | 'decline', label: string, path: string, return_to: string) =>
    ({ id, label, action: { kind: 'request' as const, label, requests: [{ path, method: 'POST' as const, body: { invitationId } }], return_to } })
  return {
    ...base,
    title: t('invitation_join_organization', { organization: invitation.organizationName }),
    organization_name: invitation.organizationName,
    lead: t('invitation_details', { organization: invitation.organizationName, role, email: invitation.email, expires }),
    rows: [
      answer('accept', t('accept_invitation'), '/api/auth/organization/accept-invitation', destination),
      answer('decline', t('decline'), '/api/auth/organization/reject-invitation', ACCOUNT_WORKSPACE_PICKER.to),
    ],
    joined: {
      title: t('invitation_joined', { organization: invitation.organizationName }),
      link_label: t('login_security'),
      link_hint: t('invitation_link_options'),
      later_label: t('invitation_later'),
      join_failed: t('invitation_accept_failed_period'),
      decline_failed: t('invitation_decline_failed'),
      open_failed: t('something_went_wrong_please_try_again'),
    },
  }
}
