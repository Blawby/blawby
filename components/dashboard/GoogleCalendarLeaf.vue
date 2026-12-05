<template>
  <DashboardLeafPanel id="google-calendar" icon="i-logos-google-calendar" :title="document.title" :lead="document.lead" :back-to="document.back_to" :footer="false" :error="failure || connection.error.value || calendar?.last_error || ''">
    <!-- The sync is Business. A calendar connected under a lapsed plan can still be disconnected. -->
    <OfferCard v-if="!entitled && !connected" :offer="offer('calendar_sync', registryLocale)" :to="data.billing_to" :can-update-billing="Boolean(data.billing_to)" :owner-message="labels.locked" />
    <template v-else>
      <IntegrationLeaf
        integration="google-calendar"
        :state="connected ? 'connected' : 'not_connected'"
        :connection="connected ? { name: through?.name || through?.email || calendar!.calendar_name, image: through?.image ?? null, connectedAt: calendar!.created_at, through, status: calendar!.status, lastError: calendar!.last_error } : null"
        :connect-label="labels.connect" :connecting="saving || connection.linking.value"
        :disconnecting="saving"
        @connect="connect"
        @disconnect="disconnect"
      >
        <template #connected>
          <EditorNavigationList :groups="[{ id: 'conflicts', label: labels.checking, items: conflictRows }, { id: 'bookings', label: labels.bookings, items: bookingRows }]" />
        </template>
        <template #disconnect>
          <UButton color="neutral" variant="link" :label="labels.disconnect" :loading="saving" @click="disconnect" />
        </template>
      </IntegrationLeaf>
    </template>
    <p v-if="data?.cleanup_pending" class="mt-6 text-sm text-muted">{{ labels.disconnecting }}</p>
    <UButton v-if="calendar?.status === 'error' || data?.cleanup_pending || failure" class="mt-6" color="neutral" variant="soft" :loading="saving" @click="retry">{{ labels.retry }}</UButton>
  </DashboardLeafPanel>
</template>
<script setup lang="ts">
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import IntegrationLeaf from './IntegrationLeaf.vue'
import OfferCard from './OfferCard.vue'
import EditorNavigationList, { type EditorNavigationItem } from '~/components/dashboard/EditorNavigationList.vue'
import DashboardConfirmDialog from './DashboardConfirmDialog.vue'
import { offer } from '~/shared/offers'

const { t, locale: registryLocale } = useI18n()
const props = defineProps<{ document: CatalogScreenDocument; refreshDocument: () => Promise<void> }>()
const data = computed(() => props.document.organization_calendar!)
const labels = computed(() => data.value.labels)
const route = useRoute()
const calendar = computed(() => data.value.calendar)
const connected = computed(() => calendar.value && calendar.value.status !== 'disabled')
const through = computed(() => data.value.connected_through ? { ...data.value.connected_through, image: null } : null)
const entitled = computed(() => data.value.entitled)
const connection = useIntegrationConnection('google', data.value.scopes)
const confirmation = useOverlay().create(DashboardConfirmDialog)
const failure = ref(''), saving = ref(false)

const conflictRows = computed<EditorNavigationItem[]>(() => [{
  id: 'members', icon: 'i-lucide-users', label: labels.value.coverage, summary: labels.value.conflict_detail,
}])
const bookingRows = computed<EditorNavigationItem[]>(() => [{
  id: 'calendar', label: calendar.value?.calendar_name ?? t('cms.blawby'), icon: 'i-lucide-calendar-check',
  summary: labels.value.bookings_detail,
  to: data.value.calendar_link,
}])
const isCalendarMutation = (value: unknown): value is { success: true } => isRecord(value) && value.success === true

async function run(action: () => Promise<void>) {
  saving.value = true
  failure.value = ''
  try {
    await action()
    await props.refreshDocument()
    await refreshNuxtData(`dashboard-integrations:${String(route.params.org_slug)}`)
  } catch (cause) {
    failure.value = getErrorMessage(cause, t('cms.google_calendar_could_not_be_updated'))
  } finally {
    saving.value = false
  }
}

async function finishConnection() {
  await run(async () => {
    await applicationFetch(`${data.value.api_path}/connect`, {
      method: 'POST', body: { account_id: connection.accountId.value }, validate: isCalendarMutation,
    })
    await connection.clear()
  })
}

async function connect() {
  await connection.connect({ access_type: 'offline', prompt: 'consent select_account' })
}

async function disconnect() {
  const label = labels.value.disconnect
  if (!await confirmation.open({ title: label, description: labels.value.disconnect_confirmation, confirmLabel: label, cancelLabel: labels.value.cancel })) return
  await run(async () => { await applicationFetch(`${data.value.api_path}/disconnect`, { method: 'POST', validate: isCalendarMutation }) })
}

async function retry() {
  if (connection.accountId.value) await finishConnection()
  else await run(async () => { await applicationFetch(`${data.value.api_path}/sync`, { method: 'POST', validate: isCalendarMutation }) })
}

onMounted(async () => {
  if (connection.accountId.value) await finishConnection()
})
</script>
