import { HTTPError, type H3Event } from 'nitro'
import { getPublishedCareerJob, listCareerJobs } from '~/server/domain/career-jobs'
import { cloudflareEnv } from '~/server/utils/api-response'
import { loadPublicBase } from '~/server/utils/public-base'
import { getPublicTenantPageForPath } from '~/server/utils/public-tenant-pages'
import { readPublicSourceLocale, assertPublicOrganizationLanguage } from '~/server/utils/localization'
import { CAREERS_PATH, careerJobPath, type PublicCareerJob } from '~/shared/career-jobs'

export type PublicCareerJobsResponse =
  | { success: true; kind: 'page' }
  | { success: true; kind: 'index'; path: string; jobs: PublicCareerJob[] }
  | { success: true; kind: 'job'; path: string; job: PublicCareerJob }

export async function readPublicCareerJobs(event: H3Event, organizationId: string, query: Record<string, unknown>): Promise<PublicCareerJobsResponse> {
  const env = cloudflareEnv(event)
  const db = env.DB
  if (!db) throw new HTTPError({ statusCode: 503, statusMessage: 'Database unavailable' })
  await loadPublicBase(event, organizationId)

  const path = typeof query.path === 'string' ? query.path : CAREERS_PATH
  const match = path === CAREERS_PATH ? null : /^\/careers\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path)
  if (path !== CAREERS_PATH && !match) throw new HTTPError({ statusCode: 400, statusMessage: 'Invalid Careers path' })
  const source = await readPublicSourceLocale(event, db, organizationId)
  const locale = typeof query.locale === 'string' ? query.locale : source.locale
  await assertPublicOrganizationLanguage(db, organizationId, locale, source)

  const page = await getPublicTenantPageForPath(env, db, organizationId, path, { locale, event })
  if (page) return { success: true, kind: 'page' }

  if (!match) {
    const jobs = await listCareerJobs(db, organizationId, { publicOnly: true })
    const publicJobs: PublicCareerJob[] = jobs.map(({ slug, title, summary, location, applicant_country, employment_type, workplace_type, description, published_at, updated_at }) =>
      ({ slug, title, summary, location, applicant_country, employment_type, workplace_type, description, published_at, updated_at }))
    return { success: true, kind: 'index', path: CAREERS_PATH, jobs: publicJobs }
  }

  const job = await getPublishedCareerJob(db, { organizationId, slug: match[1]! })
  if (!job) throw new HTTPError({ statusCode: 404, statusMessage: 'Career listing not found' })
  const publicJob: PublicCareerJob = {
    slug: job.slug, title: job.title, summary: job.summary, location: job.location, applicant_country: job.applicant_country,
    employment_type: job.employment_type, workplace_type: job.workplace_type,
    description: job.description, published_at: job.published_at, updated_at: job.updated_at,
  }
  return { success: true, kind: 'job', path: careerJobPath(job.slug), job: publicJob }
}
