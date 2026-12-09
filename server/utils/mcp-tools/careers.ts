import { HTTPError } from 'nitro'
import { CAREER_JOB_SLUG_MAX_LENGTH, careerJobPath } from '~/shared/career-jobs'
import { createCareerJob, getCareerJob, listCareerJobs, setCareerJobStatus, updateCareerJob } from '~/server/domain/career-jobs'
import { purgePublicResourceCacheNow } from '~/server/utils/public-resource-cache'
import { renderStructuredResponse } from '~/server/utils/mcp-render'
import type { McpExecutorContext } from './execution'
import { NOT_HANDLED, requiredString } from './execution'
import { organizationTool, type McpToolDefinition } from './shared'

const jobFields = {
  slug: { type: 'string', minLength: 1, maxLength: CAREER_JOB_SLUG_MAX_LENGTH },
  title: { type: 'string', minLength: 1, maxLength: 150 },
  summary: { type: 'string', maxLength: 500 },
  location: { type: 'string', maxLength: 200 },
  applicant_country: { type: 'string', maxLength: 100, description: 'For remote roles, the country where applicants may work (for example, United States). Required before publishing a remote listing.' },
  employment_type: { type: 'string', enum: ['full_time', 'part_time', 'contract', 'temporary', 'internship'] },
  workplace_type: { type: 'string', enum: ['on_site', 'hybrid', 'remote'] },
  description: { type: 'string', minLength: 1, maxLength: 30000 },
} as const
const jobSchema = { type: 'object', properties: jobFields, required: ['slug', 'title', 'employment_type', 'workplace_type', 'description'], additionalProperties: false }
const outputJobSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' }, slug: { type: 'string' }, title: { type: 'string' },
    summary: { type: ['string', 'null'] }, location: { type: ['string', 'null'] }, applicant_country: { type: ['string', 'null'] },
    employment_type: { type: 'string' }, workplace_type: { type: 'string' }, description: { type: 'string' },
    status: { type: 'string', enum: ['draft', 'published', 'closed'] }, published_at: { type: ['string', 'null'] },
    closed_at: { type: ['string', 'null'] }, created_at: { type: 'string' }, updated_at: { type: 'string' },
  },
  required: ['id', 'slug', 'title', 'summary', 'location', 'applicant_country', 'employment_type', 'workplace_type', 'description', 'status', 'published_at', 'closed_at', 'created_at', 'updated_at'],
}

export const CAREERS_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'list_career_jobs', domain: 'careers', minimumRole: 'admin', description: 'List this organization’s career listings, including drafts and closed jobs.',
    inputSchema: {}, required: [], outputSchema: { type: 'object', properties: { success: { const: true }, jobs: { type: 'array', items: outputJobSchema } }, required: ['success', 'jobs'] } }),
  organizationTool({ name: 'get_career_job', domain: 'careers', minimumRole: 'admin', description: 'Read one career listing by its organization-scoped job ID.',
    inputSchema: { job_id: { type: 'string', minLength: 1 } }, required: ['job_id'],
    outputSchema: { type: 'object', properties: { success: { const: true }, job: outputJobSchema, public_path: { type: ['string', 'null'] } }, required: ['success', 'job', 'public_path'] } }),
  organizationTool({ name: 'create_career_job', domain: 'careers', minimumRole: 'admin', description: 'Create a draft career listing for this organization.',
    inputSchema: { job: jobSchema }, required: ['job'],
    outputSchema: { type: 'object', properties: { success: { const: true }, job: outputJobSchema }, required: ['success', 'job'] } }),
  organizationTool({ name: 'update_career_job', domain: 'careers', minimumRole: 'admin', description: 'Update a listing using its last-read updated_at value. Reload after a conflict.',
    inputSchema: { job_id: { type: 'string', minLength: 1 }, updated_at: { type: 'string', minLength: 1 }, job: jobSchema }, required: ['job_id', 'updated_at', 'job'],
    outputSchema: { type: 'object', properties: { success: { const: true }, job: outputJobSchema }, required: ['success', 'job'] } }),
  organizationTool({ name: 'set_career_job_status', domain: 'careers', minimumRole: 'admin', description: 'Publish, close, or reopen a career listing using its last-read updated_at value.',
    inputSchema: { job_id: { type: 'string', minLength: 1 }, updated_at: { type: 'string', minLength: 1 }, status: { type: 'string', enum: ['published', 'closed'] } }, required: ['job_id', 'updated_at', 'status'],
    outputSchema: { type: 'object', properties: { success: { const: true }, job: outputJobSchema }, required: ['success', 'job'] } }),
]

export async function handleCareersTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  const { db, organizationId, env } = organization
  if (toolName === 'list_career_jobs') {
    return renderStructuredResponse({ success: true, jobs: await listCareerJobs(db, organizationId) })
  }
  if (toolName === 'get_career_job') {
    const job = await getCareerJob(db, { organizationId, jobId: requiredString(args, 'job_id') })
    if (!job) throw new HTTPError({ statusCode: 404, message: 'Job not found' })
    return renderStructuredResponse({ success: true, job, public_path: job.status === 'published' ? careerJobPath(job.slug) : null })
  }
  if (toolName === 'create_career_job') {
    return renderStructuredResponse({ success: true, job: await createCareerJob(db, { organizationId, job: args.job }) })
  }
  if (toolName === 'update_career_job') {
    const job = await updateCareerJob(db, { organizationId, jobId: requiredString(args, 'job_id'), updatedAt: requiredString(args, 'updated_at'), job: args.job })
    if (job.status === 'published') await purgePublicResourceCacheNow(env, organizationId)
    return renderStructuredResponse({ success: true, job })
  }
  if (toolName === 'set_career_job_status') {
    const status = requiredString(args, 'status')
    if (status !== 'published' && status !== 'closed') throw new HTTPError({ statusCode: 400, message: 'Status must be published or closed' })
    const job = await setCareerJobStatus(db, { organizationId, jobId: requiredString(args, 'job_id'), updatedAt: requiredString(args, 'updated_at'), status })
    await purgePublicResourceCacheNow(env, organizationId)
    return renderStructuredResponse({ success: true, job })
  }
  return NOT_HANDLED
}
