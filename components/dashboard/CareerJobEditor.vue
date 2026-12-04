<template>
  <DashboardEmptyState v-if="loadError" :failure="loadError" title="Job could not be loaded" :description="loadError" />
  <form v-else class="space-y-5" @submit.prevent="save">
    <UAlert v-if="saveError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="saveError" />
    <fieldset :disabled="saving && !jobId" class="min-w-0 space-y-5">
      <p class="text-sm leading-6 text-muted">Create a clear role listing. Applicants will contact your team through the existing inbox.</p>
      <label class="block space-y-1.5">
        <span class="text-sm font-medium text-highlighted">Job title</span>
        <UInput v-model.trim="form.title" required maxlength="150" placeholder="Associate Attorney" class="w-full" />
      </label>
      <label class="block space-y-1.5">
        <span class="text-sm font-medium text-highlighted">URL slug</span>
        <UInput v-model.trim="form.slug" required :maxlength="CAREER_JOB_SLUG_MAX_LENGTH" placeholder="associate-attorney" class="w-full" />
        <span class="text-xs text-muted">Your public listing will be at /careers/{{ form.slug || 'job-title' }}.</span>
      </label>
      <label class="block space-y-1.5">
        <span class="text-sm font-medium text-highlighted">Summary</span>
        <UTextarea v-model.trim="form.summary" maxlength="500" :rows="3" class="w-full" />
      </label>
      <label class="block space-y-1.5">
        <span class="text-sm font-medium text-highlighted">Location</span>
        <UInput v-model.trim="form.location" maxlength="200" placeholder="Raleigh, NC" class="w-full" />
      </label>
      <div class="grid gap-5 sm:grid-cols-2">
        <label class="block space-y-1.5">
          <span class="text-sm font-medium text-highlighted">Employment type</span>
          <USelect v-model="form.employment_type" :items="employmentTypes" class="w-full" />
        </label>
        <label class="block space-y-1.5">
          <span class="text-sm font-medium text-highlighted">Workplace</span>
          <USelect v-model="form.workplace_type" :items="workplaceTypes" class="w-full" />
        </label>
      </div>
      <label class="block space-y-1.5">
        <span class="text-sm font-medium text-highlighted">Job description</span>
        <UTextarea v-model.trim="form.description" required maxlength="30000" :rows="12" class="w-full" />
      </label>
      <div class="flex flex-wrap items-center gap-3 border-t border-default pt-5">
        <UButton type="submit" color="primary" :loading="saving" :disabled="saving">{{ jobId ? 'Save changes' : 'Save draft' }}</UButton>
        <UButton v-if="job" type="button" color="neutral" variant="soft" :disabled="saving || !job.slug" @click="changeStatus(job.status === 'published' ? 'closed' : 'published')">
          {{ job.status === 'published' ? 'Close listing' : job.status === 'closed' ? 'Reopen listing' : 'Publish listing' }}
        </UButton>
        <UButton v-if="job?.status === 'published'" type="button" color="neutral" variant="outline" :to="localePath(careerJobPath(job.slug))" target="_blank">View public listing</UButton>
        <span v-if="job" class="text-sm text-muted">Status: {{ job.status }}</span>
      </div>
    </fieldset>
  </form>
</template>

<script setup lang="ts">
import { isRecord } from '~/utils/api-clients'
import { getErrorMessage } from '~/utils/errors'
import { CAREER_JOB_SLUG_MAX_LENGTH, careerJobPath, type CareerJob, type CareerJobInput, type CareerJobStatus } from '~/shared/career-jobs'

type CareerJobDraft = Omit<CareerJobInput, 'summary' | 'location'> & { summary: string; location: string }

const props = defineProps<{ jobId?: string }>()
const route = useRoute()
const api = useDashboardApi()
const organizationId = useDashboardOrganizationId()
const { localePath } = useI18n()
const jobId = computed(() => props.jobId || '')
const jobDataKey = computed(() => `career-job:${organizationId}:${jobId.value || 'new'}`)
const isJobResponse = (value: unknown): value is { success: true; job: CareerJob } =>
  isRecord(value) && value.success === true && isRecord(value.job) && typeof value.job.id === 'string'
const { data, error: loadFailure } = await useAsyncData(jobDataKey, () =>
  jobId.value ? api(`/api/dashboard/career-jobs/${encodeURIComponent(jobId.value)}`, { validate: isJobResponse }) : Promise.resolve(null),
  { dedupe: 'defer' })
const job = ref<CareerJob | null>(null)
const loadError = computed(() => loadFailure.value ? getErrorMessage(loadFailure.value, 'Job could not be loaded') : null)
const saving = ref(false)
const saveError = ref('')
const emptyJobDraft: CareerJobDraft = {
  slug: '', title: '', summary: '', location: '',
  employment_type: 'full_time', workplace_type: 'on_site', description: '',
}
const form = reactive<CareerJobDraft>({ ...emptyJobDraft })
const formJobId = ref<string | null>(null)
const employmentTypes = [
  { label: 'Full time', value: 'full_time' }, { label: 'Part time', value: 'part_time' },
  { label: 'Contract', value: 'contract' }, { label: 'Temporary', value: 'temporary' },
  { label: 'Internship', value: 'internship' },
]
const workplaceTypes = [
  { label: 'On-site', value: 'on_site' }, { label: 'Hybrid', value: 'hybrid' }, { label: 'Remote', value: 'remote' },
]

watch(data, (value) => {
  const loadedJob = value?.job ?? null
  if (!loadedJob) {
    if (!jobId.value) {
      job.value = null
      formJobId.value = null
      Object.assign(form, emptyJobDraft)
    }
    return
  }
  if (loadedJob.id === formJobId.value) return
  job.value = loadedJob
  formJobId.value = loadedJob.id
  Object.assign(form, {
    slug: loadedJob.slug, title: loadedJob.title, summary: loadedJob.summary ?? '', location: loadedJob.location ?? '',
    employment_type: loadedJob.employment_type, workplace_type: loadedJob.workplace_type, description: loadedJob.description,
  })
}, { immediate: true })

async function save() {
  if (saving.value) return
  saving.value = true
  saveError.value = ''
  try {
    if (job.value) {
      const saved = await api(`/api/dashboard/career-jobs/${encodeURIComponent(job.value.id)}`, {
        method: 'PATCH', body: { job: { ...form }, updated_at: job.value.updated_at }, validate: isJobResponse,
      })
      job.value = saved.job
    } else {
      const saved = await api('/api/dashboard/career-jobs', { method: 'POST', body: { job: { ...form } }, validate: isJobResponse })
      job.value = saved.job
      await navigateTo(`/dashboard/${encodeURIComponent(String(route.params.org_slug))}/website/careers/${encodeURIComponent(saved.job.id)}`)
    }
  } catch (error) {
    saveError.value = getErrorMessage(error, 'The job could not be saved')
  } finally {
    saving.value = false
  }
}

async function changeStatus(status: Extract<CareerJobStatus, 'published' | 'closed'>) {
  if (!job.value || saving.value) return
  saving.value = true
  saveError.value = ''
  try {
    const saved = await api(`/api/dashboard/career-jobs/${encodeURIComponent(job.value.id)}/status`, {
      method: 'PATCH', body: { updated_at: job.value.updated_at, status }, validate: isJobResponse,
    })
    job.value = saved.job
  } catch (error) {
    saveError.value = getErrorMessage(error, 'The listing status could not be changed')
  } finally {
    saving.value = false
  }
}
</script>
