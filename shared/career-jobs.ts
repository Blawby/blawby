export const CAREER_EMPLOYMENT_TYPES = [
  'full_time',
  'part_time',
  'contract',
  'temporary',
  'internship',
] as const

export const CAREER_WORKPLACE_TYPES = ['on_site', 'hybrid', 'remote'] as const

export const CAREER_JOB_STATUSES = ['draft', 'published', 'closed'] as const
export const CAREERS_PATH = '/careers'
export const CAREER_JOB_SLUG_MAX_LENGTH = 120

export function careerJobPath(slug: string): string {
  return `${CAREERS_PATH}/${slug}`
}

export function isCareerJobPath(path: string): boolean {
  return path === CAREERS_PATH || path.startsWith(`${CAREERS_PATH}/`)
}

export type CareerEmploymentType = typeof CAREER_EMPLOYMENT_TYPES[number]
export type CareerWorkplaceType = typeof CAREER_WORKPLACE_TYPES[number]
export type CareerJobStatus = typeof CAREER_JOB_STATUSES[number]

export interface CareerJob {
  id: string
  organization_id: string
  slug: string
  title: string
  summary: string | null
  location: string | null
  applicant_country: string | null
  employment_type: CareerEmploymentType
  workplace_type: CareerWorkplaceType
  description: string
  status: CareerJobStatus
  published_at: string | null
  closed_at: string | null
  created_at: string
  updated_at: string
}

export interface CareerJobInput {
  slug: string
  title: string
  summary?: string | null
  location?: string | null
  applicant_country?: string | null
  employment_type: CareerEmploymentType
  workplace_type: CareerWorkplaceType
  description: string
}

export type PublicCareerJob = Pick<CareerJob, 'slug' | 'title' | 'summary' | 'location' | 'applicant_country' | 'employment_type' | 'workplace_type' | 'description' | 'published_at' | 'updated_at'>
