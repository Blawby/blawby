import { defineHandler, HTTPError } from 'nitro'
import { readValidatedBody } from 'nitro/h3'
import { z } from 'zod'
import { jsonResponse } from '~/server/utils/api-response'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { configureNewsletter, readNewsletterOrganization, activateNewsletter, newsletterDomain, requireNewsletterAccess } from '~/server/domain/newsletter'
import { readNewsletterSettings } from '~/shared/newsletter'
import { getResendClient, resendData } from '~/server/utils/resend'
import { isDemoOrganization } from '~/shared/demo'
import { hasPlatformEventPermission } from '~/server/utils/platform-admin-users'

const inputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('configure'), from_email: z.string().email(), revision: z.string().uuid().nullable() }),
  z.object({ action: z.literal('verify'), revision: z.string().uuid() }),
])
export default defineHandler(async event => {
  const input = await readValidatedBody(event, inputSchema)
  const { env, db, organization } = await getDashboardContext(event)
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['update'], billing: ['update'] } })
  if (isDemoOrganization(organization) && !await hasPlatformEventPermission(event, env, { platform: ['access'] })) throw new HTTPError({ statusCode: 403, message: 'Demo organization is read-only', data: { code: 'DEMO_ORGANIZATION_READ_ONLY' } })
  const saved = await readNewsletterOrganization(db, organization.id, env)
  requireNewsletterAccess(saved, env)
  if (input.action === 'configure') return jsonResponse({ settings: await configureNewsletter(env, db, saved, input) })
  const settings = readNewsletterSettings(saved.newsletter_json)
  if (!settings || settings.revision !== input.revision) throw new HTTPError({ statusCode: 409, message: 'Newsletter settings changed. Reload before verifying.', data: { code: 'NEWSLETTER_CHANGED' } })
  if ((await newsletterDomain(env, settings)).status === 'verified') await activateNewsletter(env, db, saved, settings)
  else await resendData('domains.verify', () => getResendClient(env).domains.verify(settings.domain_id))
  return jsonResponse({ verification_requested: true })
})
