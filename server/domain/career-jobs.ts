import { HTTPError } from 'nitro'
import type { CareerEmploymentType, CareerJob, CareerJobInput, CareerJobStatus, CareerWorkplaceType } from '~/shared/career-jobs'
import { CAREER_EMPLOYMENT_TYPES, CAREER_JOB_SLUG_MAX_LENGTH, CAREER_WORKPLACE_TYPES, careerJobPath } from '~/shared/career-jobs'
import { execute, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'

const conflict = (message: string): never => { throw new HTTPError({ statusCode: 409, statusMessage: message }) }
const invalid = (message: string): never => { throw new HTTPError({ statusCode: 400, statusMessage: message }) }

function text(value: unknown, field: string, maximum: number, required = false): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) invalid(`${field} is required`)
    return null
  }
  const raw = typeof value === 'string' ? value : invalid(`${field} must be text`)
  const normalized = raw.trim()
  if (required && !normalized) invalid(`${field} is required`)
  if (normalized.length > maximum) invalid(`${field} must be ${maximum} characters or fewer`)
  return normalized || null
}

function parseJobInput(input: unknown): CareerJobInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('job must be an object')
  const value = input as Record<string, unknown>
  const unknown = Object.keys(value).find(key => !['slug', 'title', 'summary', 'location', 'applicant_country', 'employment_type', 'workplace_type', 'description'].includes(key))
  if (unknown) invalid(`job.${unknown} is not a job field`)

  const slug = text(value.slug, 'job.slug', CAREER_JOB_SLUG_MAX_LENGTH, true)!
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) invalid('job.slug must use lowercase letters, digits and single hyphens')
  const employmentType = value.employment_type
  if (!CAREER_EMPLOYMENT_TYPES.includes(employmentType as CareerEmploymentType)) invalid('job.employment_type is invalid')
  const workplaceType = value.workplace_type
  if (!CAREER_WORKPLACE_TYPES.includes(workplaceType as CareerWorkplaceType)) invalid('job.workplace_type is invalid')

  return {
    slug,
    title: text(value.title, 'job.title', 150, true)!,
    summary: text(value.summary, 'job.summary', 500),
    location: text(value.location, 'job.location', 200),
    applicant_country: text(value.applicant_country, 'job.applicant_country', 100),
    employment_type: employmentType as CareerEmploymentType,
    workplace_type: workplaceType as CareerWorkplaceType,
    description: text(value.description, 'job.description', 30_000, true)!,
  }
}

async function assertCareerPathAvailable(db: DbClient, organizationId: string, slug: string, excludeJobId?: string) {
  const path = careerJobPath(slug)
  const page = await queryFirst<{ id: string }>(db, `SELECT id FROM content_documents
    WHERE organization_id = ? AND kind = 'page' AND row_role = 'root' AND path IN ('/careers', ?)
    LIMIT 1`, [organizationId, path])
  if (page) conflict('A website page already uses the Careers path; remove or rename it before using Careers')
  const redirect = await queryFirst<{ id: string }>(db, `SELECT id FROM organization_redirects
    WHERE organization_id = ? AND from_path IN ('/careers', ?) LIMIT 1`, [organizationId, path])
  if (redirect) conflict('A website redirect already uses the Careers path; remove it before using Careers')
  if (excludeJobId) {
    const duplicate = await queryFirst<{ id: string }>(db, 'SELECT id FROM career_jobs WHERE organization_id = ? AND slug = ? AND id <> ? LIMIT 1', [organizationId, slug, excludeJobId])
    if (duplicate) conflict(`A job already uses the slug "${slug}"`)
  }
}

const CAREER_JOB_COLUMNS = `id, organization_id, slug, title, summary, location, applicant_country, employment_type, workplace_type, description,
      status, published_at, closed_at, created_at, updated_at`

/** A business's job listings, published first, then drafts, then closed; `organization` is its id or the SQL that reads it in the caller's batch. */
export function careerJobsQuery(organization: string | { sql: string }, options: { publicOnly?: boolean } = {}): BatchQuery {
  return { query: `SELECT ${CAREER_JOB_COLUMNS}
    FROM career_jobs
    WHERE organization_id = ${typeof organization === 'string' ? '?' : organization.sql}${options.publicOnly ? " AND status = 'published'" : ''}
    ORDER BY CASE status WHEN 'published' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, title COLLATE NOCASE, id`, params: typeof organization === 'string' ? [organization] : [] }
}

/** One job listing of a business. */
export function careerJobQuery(organization: string | { sql: string }, jobId: string): BatchQuery {
  return { query: `SELECT ${CAREER_JOB_COLUMNS}
    FROM career_jobs WHERE organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND id = ? LIMIT 1`, params: [...typeof organization === 'string' ? [organization] : [], jobId] }
}

export function listCareerJobs(db: DbClient, organizationId: string, options: { publicOnly?: boolean } = {}): Promise<CareerJob[]> {
  const { query, params } = careerJobsQuery(organizationId, options)
  return queryAll<CareerJob>(db, query, params)
}

export function getCareerJob(db: DbClient, input: { organizationId: string; jobId: string }): Promise<CareerJob | null> {
  const { query, params } = careerJobQuery(input.organizationId, input.jobId)
  return queryFirst<CareerJob>(db, query, params)
}

export function getPublishedCareerJob(db: DbClient, input: { organizationId: string; slug: string }): Promise<CareerJob | null> {
  return queryFirst<CareerJob>(db, `SELECT ${CAREER_JOB_COLUMNS}
    FROM career_jobs WHERE organization_id = ? AND slug = ? AND status = 'published' LIMIT 1`, [input.organizationId, input.slug])
}

export async function createCareerJob(db: DbClient, input: { organizationId: string; job: unknown }): Promise<CareerJob> {
  const job = parseJobInput(input.job)
  await assertCareerPathAvailable(db, input.organizationId, job.slug)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  try {
    await execute(db, `INSERT INTO career_jobs
      (id, organization_id, slug, title, summary, location, applicant_country, employment_type, workplace_type, description, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    [id, input.organizationId, job.slug, job.title, job.summary, job.location, job.applicant_country, job.employment_type, job.workplace_type, job.description, now, now])
  } catch (error) {
    if (/UNIQUE constraint failed: career_jobs\.organization_id, career_jobs\.slug/.test(String(error))) {
      conflict(`A job already uses the slug "${job.slug}"`)
    }
    throw error
  }
  const created = await getCareerJob(db, { organizationId: input.organizationId, jobId: id })
  if (!created) throw new Error('Created job could not be read back')
  return created
}

export async function updateCareerJob(db: DbClient, input: {
  organizationId: string
  jobId: string
  updatedAt: string
  job: unknown
}): Promise<CareerJob> {
  const job = parseJobInput(input.job)
  const current = await getCareerJob(db, { organizationId: input.organizationId, jobId: input.jobId })
  if (!current) throw new HTTPError({ statusCode: 404, statusMessage: 'Job not found' })
  if (current.updated_at !== input.updatedAt) conflict('This job changed since it was read; reload before saving')
  if (current.status === 'published' && job.workplace_type === 'remote' && !job.applicant_country) {
    invalid('job.applicant_country is required for a published remote listing')
  }
  await assertCareerPathAvailable(db, input.organizationId, job.slug, input.jobId)
  const now = new Date().toISOString()
  try {
    const result = await execute(db, `UPDATE career_jobs SET slug = ?, title = ?, summary = ?, location = ?, applicant_country = ?, employment_type = ?, workplace_type = ?,
        description = ?, updated_at = CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') END
      WHERE organization_id = ? AND id = ? AND updated_at = ?`,
    [job.slug, job.title, job.summary, job.location, job.applicant_country, job.employment_type, job.workplace_type, job.description, now, now, input.organizationId, input.jobId, input.updatedAt])
    if (result.meta.changes !== 1) conflict('This job changed while it was being saved')
  } catch (error) {
    if (error instanceof HTTPError) throw error
    if (/UNIQUE constraint failed: career_jobs\.organization_id, career_jobs\.slug/.test(String(error))) {
      conflict(`A job already uses the slug "${job.slug}"`)
    }
    throw error
  }
  const updated = await getCareerJob(db, { organizationId: input.organizationId, jobId: input.jobId })
  if (!updated) throw new Error('Updated job could not be read back')
  return updated
}

export async function setCareerJobStatus(db: DbClient, input: {
  organizationId: string
  jobId: string
  updatedAt: string
  status: Extract<CareerJobStatus, 'published' | 'closed'>
}): Promise<CareerJob> {
  if (input.status !== 'published' && input.status !== 'closed') invalid('status must be published or closed')
  const current = await getCareerJob(db, { organizationId: input.organizationId, jobId: input.jobId })
  if (!current) throw new HTTPError({ statusCode: 404, statusMessage: 'Job not found' })
  if (current.updated_at !== input.updatedAt) conflict('This job changed since it was read; reload before changing its status')
  if (input.status === current.status) return current
  if (input.status === 'closed' && current.status !== 'published') conflict('Only a published job can be closed')
  if (input.status === 'published' && current.workplace_type === 'remote' && !current.applicant_country) {
    invalid('job.applicant_country is required for a remote listing')
  }
  if (input.status === 'published') await assertCareerPathAvailable(db, input.organizationId, current.slug, input.jobId)

  const now = new Date().toISOString()
  const updated = await queryFirst<CareerJob>(db, `UPDATE career_jobs SET status = ?,
      published_at = CASE WHEN ? = 'published' THEN COALESCE(published_at, ?) ELSE published_at END,
      closed_at = CASE WHEN ? = 'closed' THEN ? ELSE NULL END,
      updated_at = CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') END
    WHERE organization_id = ? AND id = ? AND updated_at = ?
    RETURNING *`,
  [input.status, input.status, now, input.status, now, now, now, input.organizationId, input.jobId, input.updatedAt])
  if (updated === null) throw new HTTPError({ statusCode: 409, statusMessage: 'This job changed while its status was being updated' })
  return updated
}
