<template>
  <DashboardIndexPanel id="platform-reports" :title="$t('cms.platform_reports')" column="reading">
    <div class="space-y-6">
      <p class="text-sm text-muted"> {{ $t('cms.what_members_reported_about_guests_and_teammates_and_the_guests_they_blocked') }} </p>

      <div class="flex gap-2">
        <UButton v-for="option in statuses" :key="option.value" size="sm" class="rounded-full" :color="status === option.value ? 'primary' : 'neutral'" :variant="status === option.value ? 'solid' : 'soft'" @click="status = option.value">
          {{ option.label }}
        </UButton>
      </div>

      <UAlert v-if="actionError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="actionError" />
      <UAlert v-if="loadError" color="error" variant="soft" :title="$t('cms.could_not_load_reports')" :description="getErrorMessage(loadError, $t('cms.failed_to_load_reports'))" />

      <ul v-else>
        <li v-for="report in reports" :key="report.id" class="space-y-3 border-b border-default py-6 last:border-b-0" :data-report="report.id">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <p class="text-base text-highlighted">
              {{ report.subject === 'conversation' ? (report.blocked ? $t('cms.guest_blocked') : $t('cms.guest_conversation')) : $t('cms.team_message') }}
              <span class="text-muted">· {{ report.organization_name }}</span>
            </p>
            <p class="text-sm text-muted">{{ $t('cms.value_1_utc', { value_1: formatTimestamp(report.created_at, interfaceLocale, 'UTC') }) }}</p>
          </div>
          <p class="text-sm text-muted"> {{ $t('cms.reported_by_value_1', { value_1: report.reporter ? `${report.reporter.name} (${report.reporter.email})` : $t('cms.a_deleted_account') }) }}<span v-if="report.author"> {{ $t('cms.written_by_value_1_value_2', { value_1: report.author.name, value_2: report.author.email }) }}<span v-if="report.author.banned"> {{ $t('cms.banned') }}</span></span>
          </p>
          <p class="text-sm"><span class="font-medium">{{ $t('cms.reason_3425d1') }}</span> {{ report.reason }}</p>
          <p class="whitespace-pre-wrap break-words rounded-2xl bg-elevated px-4 py-3 text-sm">{{ report.excerpt }}</p>
          <div v-if="report.status === 'open'" class="flex gap-2">
            <UButton size="sm" color="error" class="rounded-full" :loading="deciding === `${report.id}:remove`" :disabled="deciding !== null" @click="decide(report.id, 'remove')">{{ $t('cms.remove_and_ban') }}</UButton>
            <UButton size="sm" color="neutral" variant="soft" class="rounded-full" :loading="deciding === `${report.id}:dismiss`" :disabled="deciding !== null" @click="decide(report.id, 'dismiss')">{{ $t('cms.dismiss') }}</UButton>
          </div>
        </li>
        <li v-if="!reports.length"><DashboardEmptyState illustration="/images/empty-states/reports.webp" :title="$t('cms.no_value_1_reports', { value_1: status })" /></li>
      </ul>
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import type { ContentReport } from '~/server/domain/content-reports'
import { authClient } from '~/lib/auth-client'
import { canOpenPlatformReports } from '~/utils/platform-admin-access'
import { isRecord } from '~/utils/api-clients'
import { formatTimestamp } from '~/utils/timezone'
const { t, locale: interfaceLocale } = useI18n()


// Content reports from every business, decided by Blawby staff. Like
// Platform accounts it exists only inside Blawby's own organization and only
// for a Better Auth admin who may ban users; the server enforces both again.
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })

const dashboard = useDashboardOrganization()
const session = authClient.useSession()
if (session.value.isPending) await session.value.refetch()
if (session.value.error) throw createError({ statusCode: session.value.error.status || 503, statusMessage: getErrorMessage(session.value.error, t('cms.your_session_could_not_be_loaded')) })
if (!dashboard.organization.value || !canOpenPlatformReports(dashboard.organization.value, (session.value.data?.user as { role?: string | null } | undefined)?.role)) {
  throw createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } })
}

useSeoMeta({ title: () => t('cms.platform_reports_blawby_dashboard'), robots: 'noindex, nofollow' })

const statuses = [
  { value: 'open', get label() { return t('cms_semantics.report_open') } },
  { value: 'removed', get label() { return t('cms.removed') } },
  { value: 'dismissed', get label() { return t('cms.dismissed') } },
] as const
const status = ref<ContentReport['status']>('open')
const api = useDashboardApi()

function isReport(value: unknown): value is ContentReport {
  return isRecord(value) && typeof value.id === 'string' && typeof value.organization_name === 'string'
    && (value.subject === 'conversation' || value.subject === 'message')
    && typeof value.reason === 'string' && typeof value.excerpt === 'string' && typeof value.blocked === 'boolean'
    && (value.status === 'open' || value.status === 'removed' || value.status === 'dismissed') && typeof value.created_at === 'string'
}

const { data, error: loadError, refresh } = await useAsyncData(() => `platform-reports:${status.value}`, () =>
  api('/api/dashboard/platform-reports', {
    query: { status: status.value },
    validate: (value: unknown): value is { reports: ContentReport[] } => isRecord(value) && Array.isArray(value.reports) && value.reports.every(isReport),
  }))
const reports = computed(() => data.value?.reports ?? [])

const deciding = ref<string | null>(null)
const actionError = ref<string | null>(null)
async function decide(reportId: string, decision: 'remove' | 'dismiss') {
  deciding.value = `${reportId}:${decision}`
  actionError.value = null
  try {
    await api(`/api/dashboard/platform-reports/${encodeURIComponent(reportId)}/resolve`, {
      method: 'POST', body: { decision }, validate: (value: unknown): value is { report: ContentReport } => isRecord(value) && isReport(value.report),
    })
    await refresh()
  } catch (error) {
    actionError.value = getErrorMessage(error, t('cms.the_report_could_not_be_decided'))
  } finally {
    deciding.value = null
  }
}
</script>
