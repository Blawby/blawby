<template>
  <NuxtPage v-if="settingsOpen" />
  <UDashboardPanel v-else-if="screenError || operationalError || !screen || (productOperation && (pending || !matchingOperation))" id="calendar-scope">
    <template #header><UDashboardNavbar :title="screen?.title ?? $t('cms.calendar')" /></template>
    <UAlert v-if="screenError || operationalError" class="m-6" color="error" variant="soft" :title="$t('cms.the_calendar_could_not_be_loaded')"
      :description="getErrorMessage(screenError || operationalError, $t('cms.calendar_request_failed'))" />
    <DashboardContentLoading v-else :label="$t('cms.loading_calendar')" />
  </UDashboardPanel>
  <StayNightCalendar v-else-if="matchingOperation?.kind === 'stay' && productId" :key="productId" :product-id="productId"
    :homes="matchingOperation.homes" :manage="matchingOperation.manage" />
  <CalendarPage v-else-if="matchingOperation?.kind === 'sessions'" :key="matchingOperation.product.id"
    :product="matchingOperation.product" :locations="matchingOperation.locations" :calendar="screen.business_calendar" />
  <DashboardIndexPanel v-else-if="operation?.kind === 'inventory' && operation.mode === 'homes'" id="org-calendar" :title="screen.title" fill owns-header>
    <ClientOnly>
      <ExpoDashboardHost screen="all_homes" :document-path="allHomesPath" :select-calendar-mode="selectCalendarMode" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="$t('cms.loading_calendar')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
  <BusinessCalendarDocument v-else panel-id="org-calendar" :screen="screen" :pending="pendingScreen" :read="readScreen" :refresh="refreshScreen">
    <template v-if="operation?.kind === 'inventory'" #operation>
      <CalendarGrid :endpoint="operation.endpoint" :date="screen.business_calendar.date"
        :list-only="operation.list_only" />
    </template>
  </BusinessCalendarDocument>
</template>

<script setup lang="ts">
import BusinessCalendarDocument from '~/components/dashboard/BusinessCalendarDocument.vue'
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import DashboardIndexPanel from '~/lib/components/workspace/dashboard/DashboardIndexPanel.vue'
import type { DashboardHost } from '@blawby/dashboard/host'
import CalendarPage from '~/components/dashboard/CalendarPage.vue'
import CalendarGrid from '~/components/dashboard/CalendarGrid.vue'
import StayNightCalendar from '~/components/dashboard/StayNightCalendar.vue'
import type { StayHome } from '~/server/domain/stays'
import type { Product } from '~/server/types/products'
import type { DashboardLocation } from '~/composables/useDashboardOrganization'
import { getErrorMessage } from '~/utils/errors'
import { isValidTimezone } from '~/utils/timezone'

definePageMeta({ layout: 'dashboard', tab: 'calendar' })

type Homes = { homes: Pick<StayHome, 'product_id' | 'name' | 'internal_name' | 'timezone'>[]; manage: boolean }
type Offering = { product: Product; locations: DashboardLocation[] }
const isHomes = (value: unknown): value is Homes => isRecord(value) && typeof value.manage === 'boolean' && Array.isArray(value.homes)
  && value.homes.every(home => isRecord(home) && typeof home.product_id === 'string' && typeof home.internal_name === 'string'
    && typeof home.timezone === 'string' && isValidTimezone(home.timezone))
const isOffering = (value: unknown): value is Offering => isRecord(value) && isRecord(value.product) && typeof value.product.id === 'string'
  && typeof value.product.name === 'string' && Array.isArray(value.product.locations) &&
  value.product.locations.every(entry => isRecord(entry) && typeof entry.location_id === 'string') &&
  ['experience', 'service'].includes(String(value.product.kind)) && isRecord(value.product.booking) && Array.isArray(value.locations)

const route = useRoute()
const api = useDashboardApi()
const settingsOpen = computed(() => /^\/dashboard\/[^/]+\/calendar\/settings(?:\/|$)/.test(route.path))
const { result: calendarResult, document: resolved, read: readScreen } = useBusinessCalendarDocument(undefined, () => !settingsOpen.value)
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
const productId = computed(() => operation.value?.product_id)
const productOperation = computed(() => operation.value?.kind === 'sessions' || Boolean(productId.value))

const { data: operational, pending, error: operationalError } = await useAsyncData(
  () => `calendar-operation:${String(route.params.org_slug)}:${operation.value?.kind ?? ''}:${productId.value ?? ''}`,
  async (_app, { signal }) => {
    const action = operation.value
    if (!action) return null
    if (action.kind === 'sessions') {
      const path = new URL(action.endpoint, 'https://calendar.local')
      const value = await api(path.pathname, { query: Object.fromEntries(path.searchParams), validate: isOffering, signal })
      if (value.product.id !== action.product_id) throw new Error('The offering calendar returned a different offering')
      return { kind: 'sessions' as const, ...value }
    }
    if (action.product_id) {
      const value = await api('/api/dashboard/stay-homes', { query: { view: 'calendar' }, validate: isHomes, signal })
      if (!value.homes.some(home => home.product_id === action.product_id)) throw new Error('The homes calendar did not return the requested home')
      return { kind: 'stay' as const, ...value }
    }
    return null
  },
)

const matchingOperation = computed(() => {
  const value = operational.value
  if (value?.kind === 'sessions' && value.product.id === productId.value) return value
  if (value?.kind === 'stay' && value.homes.some(home => home.product_id === productId.value)) return value
  return null
})

// All Homes reads its own window; its mode switcher opens the matching Calendar document view.
const allHomesPath = computed(() => {
  const query = new URLSearchParams({ view: 'scope', org: String(route.params.org_slug) })
  if (typeof route.query.location_id === 'string') query.set('location_id', route.query.location_id)
  const from = typeof route.query.from === 'string' ? route.query.from : typeof route.query.date === 'string' ? route.query.date : undefined
  if (from) query.set('from', from)
  return '/api/dashboard/bookings/calendar?' + query
})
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
