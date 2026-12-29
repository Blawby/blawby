// Direct dashboard settings update handler.
// Avoids the generic dashboard proxy hop for this request path.
import { jsonResponse, rethrowHttpError } from '~/server/utils/api-response'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { serializeWebsiteSettings, updateOrganizationSettingsFields } from '~/server/utils/organization-settings'
import type { UpdateOrganizationSettingsRequest } from '~/server/types/organization'
import { defineHandler, HTTPError } from 'nitro'
import {  readBody } from 'nitro/h3';
import { assertRoleAllows } from '~/server/utils/member-access'
import { assertDemoWriteAccess } from '~/server/utils/platform-admin-users'
import { isRecord } from '~/server/utils/type-guards'
import { applicationLocale } from '~/server/utils/localization'

export default defineHandler(async (event) => {
  const body = await readBody(event) as UpdateOrganizationSettingsRequest

  if (typeof body !== 'object' || body === null || Object.keys(body).length === 0) {
    return jsonResponse(
      { error: 'No update fields provided' }, { status: 400 }, )
  }

  const { env, db, session, organization } = await getDashboardContext(event)

  try {
    if (body.lodging_booking !== undefined) {
      await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { products: ['update'] } })
    }
    await assertDemoWriteAccess(event, env, organization)

    const result = await updateOrganizationSettingsFields(
      db, env, organization.id, body, session.user.id, applicationLocale(event))

    const { settings } = result.data
    return jsonResponse(settings ? { ...result.data, settings: serializeWebsiteSettings(settings) } : result.data, { status: result.status })
  } catch (error) {
    if (HTTPError.isError(error) && isRecord(error.data) && error.data.code === 'DEMO_ORGANIZATION_READ_ONLY') {
      return jsonResponse({ error: 'Demo organization is read-only', code: error.data.code }, { status: 403 })
    }
    // A refusal the writer explains (a conflict, an invalid question) reaches the caller as itself.
    rethrowHttpError(error)
    console.error('Failed to update organization settings:', error)
    return jsonResponse(
      { error: 'Failed to update organization settings' }, { status: 500 }, )
  }
})
