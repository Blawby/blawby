import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { dashboardOrgQueryParam, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertRoleAllows, roleAllows } from '~/server/utils/member-access'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { newsletterOrganizationQuery, readNewsletterScreen, type NewsletterOrganization } from '~/server/domain/newsletter'
import { preparePublicTenantOrigin } from '~/server/utils/public-base'
import { isDemoOrganization } from '~/shared/demo'
import { hasPlatformEventPermission } from '~/server/utils/platform-admin-users'

export default defineHandler(async event => {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED' } })
  const plan = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  const origin = preparePublicTenantOrigin({ sql: BATCH_VIEWER.organization })
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, [newsletterOrganizationQuery({ sql: BATCH_VIEWER.organization }), plan.query, ...origin.queries])
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['read'] } })
  const saved = { ...rows[0]!.results[0] as Omit<NewsletterOrganization, 'plan' | 'public_url'>, plan: plan.read(rows[1]!, organization.id), public_url: origin.read(rows.slice(2), env) }
  const canConfigure = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['update'], billing: ['update'] } })
    && (!isDemoOrganization(organization) || await hasPlatformEventPermission(event, env, { platform: ['access'] }))
  return jsonResponse({ plan: saved.plan, can_configure: canConfigure, ...await readNewsletterScreen(env, saved) })
})
