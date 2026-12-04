<template>
  <TenantPublicPage v-if="data?.kind === 'page'" :path="path" :locale="locale" />
  <main v-else-if="data?.kind === 'index'" class="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:py-16">
    <header class="max-w-3xl">
      <p class="text-sm font-semibold uppercase tracking-widest text-muted">{{ t('site.contact_page.careers') }}</p>
      <h1 class="mt-3 text-4xl font-semibold tracking-tight text-highlighted sm:text-5xl">Join our team</h1>
      <p class="mt-4 text-lg leading-7 text-muted">Explore our open positions and apply to the role that fits you.</p>
    </header>
    <p v-if="!data.jobs.length" class="mt-10 rounded-2xl border border-default p-6 text-muted">There are no open positions right now.</p>
    <div v-else class="mt-10 grid gap-4 sm:grid-cols-2">
      <NuxtLink v-for="job in data.jobs" :key="job.slug" :to="localePath(careerJobPath(job.slug))" class="rounded-2xl border border-default p-6 transition hover:border-muted hover:shadow-sm">
        <h2 class="text-xl font-semibold text-highlighted">{{ job.title }}</h2>
        <p v-if="job.summary" class="mt-2 text-sm leading-6 text-muted">{{ job.summary }}</p>
        <p class="mt-4 text-sm text-muted">{{ job.location || workplaceLabel(job.workplace_type) }} · {{ employmentLabel(job.employment_type) }}</p>
        <span class="mt-5 inline-flex items-center gap-2 text-sm font-medium text-highlighted">View position <UIcon name="i-lucide-arrow-up-right" /></span>
      </NuxtLink>
    </div>
  </main>
  <main v-else-if="data?.kind === 'job' && data.job" class="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:py-16">
    <NuxtLink :to="localePath('/careers')" class="inline-flex items-center gap-2 text-sm font-medium text-muted hover:text-highlighted">
      <UIcon name="i-lucide-arrow-left" /> All open positions
    </NuxtLink>
    <article class="mt-8 grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]">
      <div>
        <p class="text-sm font-semibold uppercase tracking-widest text-muted">{{ t('site.contact_page.careers') }}</p>
        <h1 class="mt-3 text-4xl font-semibold tracking-tight text-highlighted sm:text-5xl">{{ data.job.title }}</h1>
        <p v-if="data.job.summary" class="mt-4 text-lg leading-7 text-muted">{{ data.job.summary }}</p>
        <p class="mt-5 text-sm text-muted">{{ data.job.location || workplaceLabel(data.job.workplace_type) }} · {{ employmentLabel(data.job.employment_type) }}</p>
        <div class="mt-10 whitespace-pre-line text-base leading-7 text-default">{{ data.job.description }}</div>
      </div>
      <aside class="h-fit rounded-2xl border border-default p-6">
        <h2 class="text-xl font-semibold text-highlighted">Apply for this position</h2>
        <p class="mt-2 mb-6 text-sm leading-6 text-muted">Send your application to the team. We’ll follow up using the contact details you provide.</p>
        <TenantInquiryForm :career-job-slug="data.job.slug" />
      </aside>
    </article>
  </main>
</template>

<script setup lang="ts">
import { isRecord } from '~/utils/api-clients'
import { loadPublicResourcePayload } from '~/composables/loadPublicResourcePayload'
import { careerJobPath, type PublicCareerJob } from '~/shared/career-jobs'

type CareersResponse =
  | { success: true; kind: 'page' }
  | { success: true; kind: 'index'; jobs: PublicCareerJob[] }
  | { success: true; kind: 'job'; job: PublicCareerJob }

const props = defineProps<{ path: string; locale?: string | null }>()
const { organization } = useTenantOrganization()
if (!organization.id) throw showNotFound('Organization context is unavailable')
const { locale: currentLocale, localePath, t } = useI18n()
const locale = computed(() => props.locale || currentLocale.value)
const path = computed(() => props.path)
const isCareerJob = (value: unknown): value is PublicCareerJob =>
  isRecord(value)
  && typeof value.slug === 'string'
  && typeof value.title === 'string'
  && typeof value.description === 'string'
  && typeof value.employment_type === 'string'
  && typeof value.workplace_type === 'string'
const validate = (value: unknown): value is CareersResponse => {
  if (!isRecord(value) || value.success !== true) return false
  if (value.kind === 'page') return true
  if (value.kind === 'job') return isCareerJob(value.job)
  return value.kind === 'index' && Array.isArray(value.jobs) && value.jobs.every(isCareerJob)
}

const requestEvent = useRequestEvent()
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

function employmentLabel(type: string) {
  return ({ full_time: 'Full time', part_time: 'Part time', contract: 'Contract', temporary: 'Temporary', internship: 'Internship' } as Record<string, string>)[type] ?? type
}
function workplaceLabel(type: string) {
  return ({ on_site: 'On-site', hybrid: 'Hybrid', remote: 'Remote' } as Record<string, string>)[type] ?? type
}

useHead(() => ({ htmlAttrs: { lang: locale.value } }))
useSocialMetadata(() => {
  if (!data.value || data.value.kind === 'page') return null
  const job = data.value.kind === 'job' ? data.value.job : null
  const title = job ? `${job.title} | Careers` : 'Careers'
  const description = job?.summary || (job ? `${job.title} at ${organization.name}` : `Open positions at ${organization.name}`)
  return { path: localePath(path.value), title, description, socialImage: null }
})
</script>
