import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { inviteStaffMember } from '~/server/utils/dashboard-members'

export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const body = await readRequiredBody<{ email?: unknown; role?: unknown; listing_access?: unknown }>(event)
  const grants = body.listing_access
  if (typeof body.email !== 'string' || !body.email.trim() || !Array.isArray(body.role) || !body.role.length || body.role.some(role => typeof role !== 'string')
    || (grants !== undefined && (!grants || typeof grants !== 'object' || Array.isArray(grants) || Object.values(grants).some(access => typeof access !== 'string')))) {
    throw new HTTPError({ statusCode: 400, message: 'An email and at least one role are required', data: { code: 'INVALID_INVITATION' } })
  }
  return jsonResponse(await inviteStaffMember(event, env, db, organization, {
    email: body.email.trim(), role: body.role as string[], ...(grants ? { listing_access: grants as Record<string, string> } : {}),
  }))
})
