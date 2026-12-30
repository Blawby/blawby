import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { changeMemberRole } from '~/server/utils/dashboard-members'

export default defineHandler(async (event) => {
  const { env, db, organization, userId } = await readDashboardMemberResources(event)
  const body = await readRequiredBody<{ member_id?: unknown; role?: unknown }>(event)
  if (typeof body.member_id !== 'string' || !Array.isArray(body.role) || !body.role.length || body.role.some(role => typeof role !== 'string')) {
    throw new HTTPError({ statusCode: 400, message: 'A member and at least one role are required', data: { code: 'INVALID_MEMBER_ROLE' } })
  }
  return jsonResponse(await changeMemberRole(event, env, db, organization, userId, { member_id: body.member_id, role: body.role as string[] }))
})
