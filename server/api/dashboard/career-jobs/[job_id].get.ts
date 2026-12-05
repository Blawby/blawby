import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { getCareerJob } from '~/server/domain/career-jobs'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { jsonResponse } from '~/server/utils/api-response'

export default defineHandler(async (event) => {
  const query = getQuery(event)
  const slug = typeof query.org === 'string' ? query.org : null
  if (!slug) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a workspace' })
  const { db, organization } = await getDashboardContext(event, { organizationSlug: slug })
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['read'] } })
  const job = await getCareerJob(db, { organizationId: organization.id, jobId: getRouterParam(event, 'job_id')! })
  if (!job) throw new HTTPError({ statusCode: 404, statusMessage: 'Job not found' })
  return jsonResponse({ success: true, job }, { headers: { 'cache-control': 'private, no-store' } })
})
