<template>
  <DashboardEmptyState v-if="loadError" :failure="loadError" title="Jobs could not be loaded" :description="loadError" />
  <DashboardEmptyState v-else-if="status === 'success' && !jobs.length" illustration="/images/empty-states/pages.webp" title="No jobs yet" description="Create a job listing to show open positions on your website.">
    <template #actions><UButton icon="i-lucide-plus" color="neutral" label="Add a job" :to="`${level.path.value}/new`" /></template>
  </DashboardEmptyState>
  <div v-else class="space-y-3">
    <NuxtLink v-for="job in jobs" :key="job.id" :to="`${level.path.value}/${encodeURIComponent(job.id)}`" class="flex items-start justify-between gap-4 rounded-2xl border border-default p-4 transition hover:border-muted hover:shadow-sm">
      <span class="min-w-0">
        <span class="block truncate font-semibold text-highlighted">{{ job.title }}</span>
        <span class="mt-1 block text-sm text-muted">{{ job.location || workplaceLabel(job.workplace_type) }} · {{ employmentLabel(job.employment_type) }}</span>
      </span>
      <span class="shrink-0 rounded-full bg-muted px-2.5 py-1 text-xs font-medium capitalize text-muted">{{ job.status }}</span>
    </NuxtLink>
  </div>
</template>

<script setup lang="ts">
import { isRecord } from '~/utils/api-clients'
import { getErrorMessage } from '~/utils/errors'
import type { CareerJob } from '~/shared/career-jobs'

const level = useRouteLevel()
const api = useDashboardApi()
const organizationId = useDashboardOrganizationId()
const isResponse = (value: unknown): value is { success: true; jobs: CareerJob[] } =>
  isRecord(value) && value.success === true && Array.isArray(value.jobs)
  && value.jobs.every(job => isRecord(job) && typeof job.id === 'string' && typeof job.title === 'string')
const { data, error, status } = await useAsyncData(`career-jobs:${organizationId}`, () =>
  api('/api/dashboard/career-jobs', { validate: isResponse }), { dedupe: 'defer' })
const jobs = computed(() => data.value?.jobs ?? [])
const loadError = computed(() => error.value ? getErrorMessage(error.value, 'Jobs could not be loaded') : null)
function employmentLabel(type: string) {
  return ({ full_time: 'Full time', part_time: 'Part time', contract: 'Contract', temporary: 'Temporary', internship: 'Internship' } as Record<string, string>)[type] ?? type
}
function workplaceLabel(type: string) {
  return ({ on_site: 'On-site', hybrid: 'Hybrid', remote: 'Remote' } as Record<string, string>)[type] ?? type
}
</script>
