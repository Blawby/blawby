import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { assertRoleAllows } from '~/server/utils/member-access'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { updateCareerJob } from '~/server/domain/career-jobs'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import type { CareerJobStatus } from '~/shared/career-jobs'

export default defineHandler(async (event) => {
  const query = getQuery(event)
  const slug = typeof query.org === 'string' ? query.org : null
  if (!slug) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a workspace' })
  const { db, env, organization } = await getDashboardContext(event, { organizationSlug: slug })
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['update'] } })
  const body = await readRequiredBody<{ updated_at?: unknown; status?: unknown }>(event)
  if (typeof body.updated_at !== 'string') throw new HTTPError({ statusCode: 400, statusMessage: 'The job version is required' })
  if (body.status !== 'published' && body.status !== 'closed') throw new HTTPError({ statusCode: 400, statusMessage: 'Status must be published or closed' })
  const job = await updateCareerJob(db, {
    organizationId: organization.id, jobId: getRouterParam(event, 'job_id')!,
    updatedAt: body.updated_at, status: body.status as Extract<CareerJobStatus, 'published' | 'closed'>,
  })
  await publishBusinessInvalidation(env, organization.id)
  return jsonResponse({ success: true, job })
})
