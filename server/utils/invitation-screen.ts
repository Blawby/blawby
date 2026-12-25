import { isAPIError } from 'better-auth/api'
import { HTTPError, type H3Event } from 'nitro'
import { queryFirst } from '~/server/db'
import { cloudflareEnv } from '~/server/utils/api-response'
import { createAuth } from '~/server/utils/auth'
import { applicationLocale } from '~/server/utils/localization'
import { accountAvailabilityPath, ACCOUNT_WORKSPACE_PICKER } from '~/shared/account-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { isOrganizationWideRole, organizationRoleLabel } from '~/utils/organization-access'
import { formatTimestamp } from '~/utils/timezone'

/** A workspace invitation as Better Auth reads it for its recipient, and its two answers, which Better Auth's own endpoints take. */
export async function readInvitationScreen(event: H3Event, invitationId?: string): Promise<CatalogScreenDocument & { organization_name?: string }> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  if (!invitationId) return { title: t('choose_an_invitation'), presentation: dashboardPresentation, fields: [], rows: [] }
  const env = cloudflareEnv(event)
  const [invitation, business] = await Promise.all([createAuth(env).api.getInvitation({ headers: event.req.headers, query: { id: invitationId } }).catch((error: unknown) => {
    if (!isAPIError(error)) throw error
    if (error.statusCode === 403 && error.body?.code === 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION') return null
    throw new HTTPError({ statusCode: error.statusCode, message: error.message, data: error.body, cause: error })
  }), queryFirst<{ timezone: string; vertical: string | null }>(env.DB, 'SELECT o.timezone, o.vertical FROM invitation i JOIN organization o ON o.id = i.organizationId WHERE i.id = ?', [invitationId])])
  if (!invitation) {
    const label = t('use_different_account')
    return {
      title: t('invitation_unavailable'), presentation: dashboardPresentation, fields: [],
      rows: [{
        id: 'switch-account', label,
        action: { kind: 'reauthenticate', label, return_path: '/accept-invitation/' + encodeURIComponent(invitationId) },
      }],
      back_to: ACCOUNT_WORKSPACE_PICKER.to,
    }
  }
  if (!business) throw new Error(`Invitation ${invitation.id} names no business`)
  const role = organizationRoleLabel(invitation.role, locale, business.vertical)
  const expires = formatTimestamp(new Date(invitation.expiresAt).toISOString(), locale, business.timezone, { month: 'long', day: 'numeric', year: 'numeric' })
  // Someone who runs the workspace opens it; a team member opens their own hours for it.
  const destination = isOrganizationWideRole(invitation.role) ? `/dashboard/${encodeURIComponent(invitation.organizationSlug)}` : accountAvailabilityPath(invitation.organizationId)
  const answer = (id: 'accept' | 'decline', label: string, path: string, return_to: string) =>
    ({ id, label, action: { kind: 'request' as const, label, requests: [{ path, method: 'POST' as const, body: { invitationId } }], return_to } })
  return {
    title: t('invitation_join_organization', { organization: invitation.organizationName }), presentation: dashboardPresentation, fields: [],
    organization_name: invitation.organizationName,
    lead: t('invitation_details', { organization: invitation.organizationName, role, email: invitation.email, expires }),
    rows: [
      answer('accept', t('accept_invitation'), '/api/auth/organization/accept-invitation', destination),
      answer('decline', t('decline'), '/api/auth/organization/reject-invitation', ACCOUNT_WORKSPACE_PICKER.to),
    ],
    back_to: ACCOUNT_WORKSPACE_PICKER.to,
  }
}
