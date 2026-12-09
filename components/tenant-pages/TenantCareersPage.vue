<template>
  <TenantPublicPage v-if="data?.kind === 'page'" :path="path" :locale="locale" />
  <main v-else-if="data?.kind === 'index'" class="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:py-16">
    <header class="max-w-3xl">
      <p class="text-sm font-semibold uppercase tracking-widest text-muted">{{ t('site.contact_page.careers') }}</p>
      <h1 class="mt-3 text-4xl font-semibold tracking-tight text-highlighted sm:text-5xl">{{ t('site.careers.title') }}</h1>
      <p class="mt-4 text-lg leading-7 text-muted">{{ t('site.careers.intro') }}</p>
    </header>
    <p v-if="!data.jobs.length" class="mt-10 rounded-2xl border border-default p-6 text-muted">{{ t('site.careers.no_openings') }}</p>
    <div v-else class="mt-10 grid gap-4 sm:grid-cols-2">
      <NuxtLink v-for="job in data.jobs" :key="job.slug" :to="localePath(careerJobPath(job.slug))" class="rounded-2xl border border-default p-6 transition hover:border-muted hover:shadow-sm">
        <h2 class="text-xl font-semibold text-highlighted">{{ job.title }}</h2>
        <p v-if="job.summary" class="mt-2 text-sm leading-6 text-muted">{{ job.summary }}</p>
        <p class="mt-4 text-sm text-muted">{{ jobLocationLabel(job) }} · {{ employmentLabel(job.employment_type) }}</p>
        <span class="mt-5 inline-flex items-center gap-2 text-sm font-medium text-highlighted">{{ t('site.careers.view_position') }} <UIcon name="i-lucide-arrow-up-right" /></span>
      </NuxtLink>
    </div>
  </main>
  <main v-else-if="data?.kind === 'job' && data.job" class="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:py-16">
    <NuxtLink :to="localePath('/careers')" class="inline-flex items-center gap-2 text-sm font-medium text-muted hover:text-highlighted">
      <UIcon name="i-lucide-arrow-left" /> {{ t('site.careers.all_openings') }}
    </NuxtLink>
    <article class="mt-8 grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]">
      <div>
        <p class="text-sm font-semibold uppercase tracking-widest text-muted">{{ t('site.contact_page.careers') }}</p>
        <h1 class="mt-3 text-4xl font-semibold tracking-tight text-highlighted sm:text-5xl">{{ data.job.title }}</h1>
        <p v-if="data.job.summary" class="mt-4 text-lg leading-7 text-muted">{{ data.job.summary }}</p>
        <p class="mt-5 text-sm text-muted">{{ jobLocationLabel(data.job) }} · {{ employmentLabel(data.job.employment_type) }}</p>
        <div class="mt-10 whitespace-pre-line text-base leading-7 text-default">{{ data.job.description }}</div>
      </div>
      <aside class="h-fit rounded-2xl border border-default p-6">
        <h2 class="text-xl font-semibold text-highlighted">{{ t('site.careers.apply_title') }}</h2>
        <p class="mt-2 mb-6 text-sm leading-6 text-muted">{{ t('site.careers.apply_instructions') }}</p>
        <TenantInquiryForm :career-job-slug="data.job.slug" />
      </aside>
    </article>
  </main>
</template>

<script setup lang="ts">
import { isRecord } from '~/utils/api-clients'
import { loadPublicResourcePayload } from '~/composables/loadPublicResourcePayload'
import {
  careerJobPath,
  type CareerEmploymentType,
  type CareerWorkplaceType,
  type PublicCareerJob,
} from '~/shared/career-jobs'

type CareersResponse =
  | { success: true; kind: 'page' }
  | { success: true; kind: 'index'; jobs: PublicCareerJob[] }
  | { success: true; kind: 'job'; job: PublicCareerJob }

const props = defineProps<{ path: string; locale?: string | null }>()
const { organization } = useTenantOrganization()
if (!organization.id) throw showNotFound('Organization context is unavailable')
const { locale: currentLocale, localePath, t } = useI18n()
const employmentLabelKeys = {
  full_time: 'site.careers.employment.full_time',
  part_time: 'site.careers.employment.part_time',
  contract: 'site.careers.employment.contract',
  temporary: 'site.careers.employment.temporary',
  internship: 'site.careers.employment.internship',
} as const
const workplaceLabelKeys = {
  on_site: 'site.careers.workplace.on_site',
  hybrid: 'site.careers.workplace.hybrid',
  remote: 'site.careers.workplace.remote',
} as const
const locale = computed(() => props.locale || currentLocale.value)
const path = computed(() => props.path)
const isCareerJob = (value: unknown): value is PublicCareerJob =>
  isRecord(value)
  && typeof value.slug === 'string'
  && typeof value.title === 'string'
  && typeof value.description === 'string'
  && typeof value.employment_type === 'string'
  && typeof value.workplace_type === 'string'
  && (value.applicant_country === null || typeof value.applicant_country === 'string')
const validate = (value: unknown): value is CareersResponse => {
  if (!isRecord(value) || value.success !== true) return false
  if (value.kind === 'page') return true
  if (value.kind === 'job') return isCareerJob(value.job)
  return value.kind === 'index' && Array.isArray(value.jobs) && value.jobs.every(isCareerJob)
}

const requestEvent = useRequestEvent()
const requestURL = useRequestURL()
const key = computed(() => `tenant-careers-${organization.id}-${locale.value}-${path.value}`)
const { data, error, status, execute } = await useAsyncData(key, (_app, { signal }) => {
  const query = { path: path.value, locale: locale.value }
  return loadPublicResourcePayload({
    organizationId: organization.id!, resourceKind: 'careers', url: `/api/public/career-jobs?${new URLSearchParams(query)}`,
    key: key.value, query, validate, failureMessage: 'Careers page failed', signal, requestEvent,
  })
}, { dedupe: 'defer' })
if (status.value === 'idle' || status.value === 'pending') await execute({ dedupe: 'defer' })
if (error.value) {
  if (import.meta.server) throw error.value
  throw showError(error.value)
}
if (!data.value && status.value === 'success') throw createError({ statusCode: 500, statusMessage: 'Careers data was not returned' })

function employmentLabel(type: CareerEmploymentType) {
  return t(employmentLabelKeys[type])
}
function workplaceLabel(type: CareerWorkplaceType) {
  return t(workplaceLabelKeys[type])
}

function jobLocationLabel(job: PublicCareerJob) {
  const location = job.location || workplaceLabel(job.workplace_type)
  if (job.workplace_type !== 'remote' || !job.applicant_country) return location
  if (job.location?.toLowerCase() === job.applicant_country.toLowerCase()) {
    return `${workplaceLabel(job.workplace_type)} · ${job.applicant_country}`
  }
  return `${location} · ${job.applicant_country}`
}

const jobPostingSchema = computed(() => {
  const job = data.value?.kind === 'job' ? data.value.job : null
  if (!job || job.workplace_type !== 'remote' || !job.applicant_country || !job.published_at) return []

  const pageUrl = new URL(localePath(path.value), requestURL.origin).href
  const organizationId = `${requestURL.origin.replace(/\/$/, '')}/#organization`
  const employmentTypes: Record<CareerEmploymentType, string> = {
    full_time: 'FULL_TIME',
    part_time: 'PART_TIME',
    contract: 'CONTRACTOR',
    temporary: 'TEMPORARY',
    internship: 'INTERN',
  }
  return [{
    '@type': 'JobPosting',
    '@id': `${pageUrl}#job-posting`,
    title: job.title,
    description: job.description,
    datePosted: job.published_at,
    employmentType: employmentTypes[job.employment_type],
    hiringOrganization: { '@id': organizationId },
    jobLocationType: 'TELECOMMUTE',
    applicantLocationRequirements: { '@type': 'Country', name: job.applicant_country },
    mainEntityOfPage: { '@id': `${pageUrl}#webpage` },
  }]
})

useHead(() => ({ htmlAttrs: { lang: locale.value } }))
useSocialMetadata(() => {
  if (!data.value || data.value.kind === 'page') return null
  const job = data.value.kind === 'job' ? data.value.job : null
  const title = job ? t('site.careers.seo_job_title', { title: job.title }) : t('site.contact_page.careers')
  const description = job?.summary || (job ? t('site.careers.seo_job_description', { title: job.title }) : t('site.careers.seo_index_description'))
  return { path: localePath(path.value), title, description, socialImage: null, schemaNodes: jobPostingSchema.value }
})
</script>
