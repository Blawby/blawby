import { HTTPError, type H3Event } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { readDashboardMemberResources, type MemberPane } from '~/server/utils/dashboard-context'
import { assertOrganizationWideAccess, assertRoleAllows, BATCH_VIEWER, memberAccessPrincipal, type OrganizationPermissions } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'

const endpointsQuery = {
  query: `SELECT id, url, created_at FROM webhook_endpoints
    WHERE organization_id = ${BATCH_VIEWER.organization} ORDER BY created_at, id`,
}
const permissions: OrganizationPermissions = { settings: ['update'] }

export async function readWebhookSettings(event: H3Event, list = false) {
  const id = getRouterParam(event, 'organization_id')
  if (!id) throw new HTTPError({ statusCode: 400, message: 'Workspace ID required' })
  const resources = await readDashboardMemberResources(event, id, list ? [endpointsQuery] : [])
  const principal = memberAccessPrincipal(resources.organization, { env: resources.env, event })
  await assertRoleAllows({ ...principal, permissions })
  await assertOrganizationWideAccess(resources.db, principal)
  return resources
}

/** The endpoints a workspace sends its booking changes to, and the form that adds one. The signing secret is said once, when its endpoint is added. */
export function webhooksScreenPane(event: H3Event, slug: string): MemberPane<CatalogScreenDocument> {
  const t = (key: string, values?: Record<string, string>) => platformText(applicationLocale(event), `cms.${key}`, values)
  return { slug, statements: [endpointsQuery], read: async ({ db, env, organization, rows }) => {
    const principal = memberAccessPrincipal(organization, { env, event })
    await assertRoleAllows({ ...principal, permissions })
    await assertOrganizationWideAccess(db, principal)
    const path = `/api/organizations/${encodeURIComponent(organization.id)}/integrations/webhooks`
    const remove = t('remove_webhook_endpoint')
    return {
      title: t('reservation_webhooks'), lead: t('reservation_webhooks_lead'), presentation: dashboardPresentation,
      back_to: `/dashboard/${encodeURIComponent(slug)}/integrations`, save_label: t('add_webhook_endpoint'), require_valid_save: true,
      error_messages: { WEBHOOK_URL_INVALID: t('webhook_url_invalid'), WEBHOOK_URL_IN_USE: t('webhook_url_in_use') },
      fields: [{ key: 'url', kind: 'url', label: t('webhook_endpoint_url'), value: '', trim: true, optional: false }],
      groups: [{ id: 'endpoints', label: t('webhook_endpoints'), before_fields: true, empty_label: t('no_webhook_endpoints') }],
      rows: (rows[0]!.results as Array<{ id: string; url: string }>).map(({ id, url }) => ({ id, group: 'endpoints', label: url,
        action: { kind: 'request', label: t('remove'), requests: [{ path: `${path}/${encodeURIComponent(id)}`, method: 'DELETE' }],
          confirm: { title: remove, detail: t('remove_webhook_endpoint_detail', { value_1: url }), confirm_label: remove, cancel_label: t('cancel') } } })),
      commit: { kind: 'submit_request', path, method: 'POST', success_key: 'message' },
    }
  } }
}
