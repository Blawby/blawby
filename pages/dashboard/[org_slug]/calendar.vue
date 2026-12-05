<template>
  <NuxtPage v-if="settingsOpen" />
  <UDashboardPanel v-else-if="screenError || !screen" id="calendar-scope">
    <template #header><UDashboardNavbar :title="screen?.title ?? $t('cms.calendar')" /></template>
    <UAlert v-if="screenError" class="m-6" color="error" variant="soft" :title="$t('cms.the_calendar_could_not_be_loaded')"
      :description="getErrorMessage(screenError, $t('cms.calendar_request_failed'))" />
    <DashboardContentLoading v-else :label="$t('cms.loading_calendar')" />
  </UDashboardPanel>
  <DashboardIndexPanel v-else-if="operation?.kind === 'inventory' && operation.mode === 'homes'" id="org-calendar" :title="screen.title" fill owns-header>
    <ClientOnly>
      <ExpoDashboardHost screen="all_homes" :document-path="operation.endpoint" :select-calendar-mode="selectCalendarMode" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="$t('cms.loading_calendar')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
  <BusinessCalendarDocument v-else panel-id="org-calendar" :screen="screen" :endpoint="screenEndpoint" :pending="pendingScreen" :refresh="refreshScreen">
    <template v-if="operation?.kind === 'inventory'" #operation>
      <ClientOnly>
        <ExpoDashboardHost screen="places" :document-path="screenEndpoint" class="min-h-0 flex-1" />
        <template #fallback><DashboardContentLoading :label="$t('cms.loading_calendar')" /></template>
      </ClientOnly>
    </template>
  </BusinessCalendarDocument>
</template>

<script setup lang="ts">
import BusinessCalendarDocument from '~/components/dashboard/BusinessCalendarDocument.vue'
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import DashboardIndexPanel from '~/lib/components/workspace/dashboard/DashboardIndexPanel.vue'
import type { DashboardHost } from '@blawby/dashboard/host'
import { getErrorMessage } from '~/utils/errors'

definePageMeta({ layout: 'dashboard', tab: 'calendar' })

const route = useRoute()
const settingsOpen = computed(() => /^\/dashboard\/[^/]+\/calendar\/(?:settings|nights|dates|sessions)(?:\/|$)/.test(route.path))
const { result: calendarResult, document: resolved, endpoint: screenEndpoint } = useBusinessCalendarDocument(undefined, () => !settingsOpen.value)
const { pending: pendingScreen, error: screenError } = await calendarResult
// Keep an admitted inventory or offering mounted as its dates scroll. A scope
// or view change still waits for its own document before it displays controls.
const identity = computed(() => JSON.stringify([
  route.params.org_slug, route.query.product_id, route.query.location_id,
  route.query.product_id ? 'product' : route.query.view ?? 'default',
]))
const retained = shallowRef<{ identity: string; document: NonNullable<typeof resolved.value> }>()
watch(resolved, document => {
  if (document?.business_calendar.operation) retained.value = { identity: identity.value, document }
}, { immediate: true })
const screen = computed(() => resolved.value ?? (!settingsOpen.value && retained.value?.identity === identity.value ? retained.value.document : undefined))
const operation = computed(() => screen.value?.business_calendar.operation)

const router = useRouter()
const selectCalendarMode: NonNullable<DashboardHost['selectCalendarMode']> = async (mode, date) => {
  if (mode === 'all_homes') return
  if (mode === 'homes') {
    await router.push({ path: `/dashboard/${route.params.org_slug}/products`, query: { kind: 'stay', location_id: route.query.location_id } })
    return
  }
  const view = mode === 'bookings' ? 'list' : mode === 'availability' ? 'month' : 'places'
  await router.push({ query: { location_id: route.query.location_id, view, ...(view === 'places' ? { from: date } : { month: date.slice(0, 7) }) } })
}

async function refreshScreen() {
  await calendarResult.refresh()
  if (calendarResult.error.value) throw calendarResult.error.value
}
const realtime = useDashboardInvalidations()
watch(realtime.event, event => { if (event && !operation.value) void calendarResult.refresh() })
watch(realtime.reconnectEpoch, epoch => { if (epoch > 0 && !operation.value) void calendarResult.refresh() })
</script>
