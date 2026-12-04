import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { jsonResponse } from '~/server/utils/api-response'
import { listCareerJobs } from '~/server/domain/career-jobs'

export default defineHandler(async (event) => {
  const query = getQuery(event)
  const slug = typeof query.org === 'string' ? query.org : null
  if (!slug) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a workspace' })
  const { db, organization } = await getDashboardContext(event, { organizationSlug: slug })
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['read'] } })
  return jsonResponse({ success: true, jobs: await listCareerJobs(db, organization.id) }, { headers: { 'cache-control': 'private, no-store' } })
})
