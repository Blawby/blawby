<template>
  <UDashboardPanel v-if="scopeError || scopePending" id="calendar-scope">
    <template #header><UDashboardNavbar :title="$t('cms.calendar')" /></template>
    <UAlert v-if="scopeError" class="m-6" color="error" variant="soft" :title="$t('cms.the_calendar_could_not_be_loaded')" :description="scopeError" />
    <DashboardContentLoading v-else :label="$t('cms.loading_calendar')" />
  </UDashboardPanel>
  <StayNightCalendar
    v-else-if="knownHome && homes"
    :key="nightCalendarKey"
    :product-id="productId!"
    :homes="homes.homes"
    :manage="homes.manage"
    :home-error="homesError ? getErrorMessage(homesError, $t('cms.the_places_to_stay_could_not_be_loaded')) : ''"
    :offerings-error="offeringsError"
  />
  <CalendarPage v-else :key="productId ?? 'agenda'" :session-product="scoped?.product" :session-locations="scoped?.locations ?? []" :offerings-error="offeringsError" :can-create-stay="places?.calendar.can_create_stay === true" :has-homes="Boolean(homes?.homes.length)" :has-places="places?.has_places === true" :capabilities="places?.calendar" :calendar-scope="places" />
</template>

<script setup lang="ts">
import { STAY_CALENDAR_DAYS } from '~/shared/bookings'
import { calendarCapabilitiesSchema, type CalendarCapabilities } from '~/shared/calendar-capabilities'
import CalendarPage from '~/components/dashboard/CalendarPage.vue'
import StayNightCalendar from '~/components/dashboard/StayNightCalendar.vue'
import type { StayHome } from '~/server/domain/stays'
import type { Product } from '~/server/types/products'
import type { DashboardLocation } from '~/composables/useDashboardOrganization'
import { authClient } from '~/lib/auth-client'
import type { organizationRoles } from '~/utils/organization-access'
import { getErrorMessage } from '~/utils/errors'
import { parseCalendarEditorHomeIds } from '~/shared/home-calendar-viewport'
import { addLocalDays, isValidCalendarDate, isValidTimezone } from '~/utils/timezone'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard', tab: 'calendar' })

const route = useRoute()
const api = useDashboardApi()
const organizationId = useDashboardOrganizationId()
const dashboard = useDashboardOrganization()
const hasProductScope = computed(() => Object.hasOwn(route.query, 'product_id'))
const productId = computed(() => typeof route.query.product_id === 'string' && route.query.product_id.trim() ? route.query.product_id : null)
const legacySelection = computed(() => !hasProductScope.value
  && (route.query.homes !== undefined || route.query.nights !== undefined)
  && (route.query.view === undefined || route.query.view === 'homes'))
const needsHomes = computed(() => dashboard.hasFeature('stays') && (hasProductScope.value || legacySelection.value))
const nightCalendarKey = computed(() => JSON.stringify([productId.value, route.query.product_ids, route.query.location_id,
  route.query.date, route.query.from, route.query.to]))

const canReadSessions = computed(() => {
  const role = dashboard.organization.value?.role as keyof typeof organizationRoles | undefined
  return Boolean(role && (authClient.organization.checkRolePermission({ role, permissions: { products: ['update'] } }) || authClient.organization.checkRolePermission({ role, permissions: { products: ['assigned'] } })))
})
const isProduct = (value: unknown): value is Product => isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' && typeof value.kind === 'string' && Array.isArray(value.locations) && value.locations.every(entry => isRecord(entry) && typeof entry.location_id === 'string') && (value.booking === null || isRecord(value.booking))
type Homes = { homes: Pick<StayHome, 'product_id' | 'name' | 'internal_name' | 'timezone'>[]; manage: boolean }
const isHomes = (value: unknown): value is Homes => isRecord(value) && typeof value.manage === 'boolean' && Array.isArray(value.homes)
  && value.homes.every(home => isRecord(home) && typeof home.product_id === 'string' && typeof home.internal_name === 'string' && typeof home.timezone === 'string' && isValidTimezone(home.timezone))
// The available views can be decided in parallel.
const [{ data: homes, error: homesError }, { data: places, error: placesError }] = await Promise.all([
  useAsyncData(
    () => `calendar-homes:${String(route.params.org_slug)}:${needsHomes.value}`,
    () => needsHomes.value ? api('/api/dashboard/stay-homes', { query: { view: 'calendar' }, validate: isHomes }) : Promise.resolve(null),
  ),
  useAsyncData(
    () => `calendar-places:${String(route.params.org_slug)}`,
    () => api('/api/dashboard/bookings/calendar', { query: { view: 'scope' }, validate: (value): value is { has_places: boolean; calendar: CalendarCapabilities } => isRecord(value) && typeof value.has_places === 'boolean' && calendarCapabilitiesSchema.safeParse(value.calendar).success }),
  ),
])
const legacyEditorRoute = computed(() => {
  if (!legacySelection.value || (route.query.view === undefined && places.value?.calendar.default_mode !== 'all_homes')) return
  const product_ids = typeof route.query.homes === 'string' ? JSON.stringify(route.query.homes.split(',')) : null
  const ids = parseCalendarEditorHomeIds(product_ids)
  const [from, to, extra] = typeof route.query.nights === 'string' ? route.query.nights.split('..') : []
  if (!ids || !isValidCalendarDate(from) || !isValidCalendarDate(to) || extra !== undefined || to <= from || to > addLocalDays(from, STAY_CALENDAR_DAYS)) {
    throw createError({ statusCode: 400, statusMessage: t('cms.choose_a_valid_calendar_date') })
  }
  return { path: `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/calendar`,
    query: { ...route.query, product_id: ids[0], product_ids, from, to, date: undefined, month: undefined, view: undefined,
      homes: undefined, nights: undefined } }
})
if (legacyEditorRoute.value) await navigateTo(legacyEditorRoute.value, { replace: true })
watch(legacyEditorRoute, to => { if (to) return navigateTo(to, { replace: true }) })
const knownHome = computed(() => homes.value?.homes.find(home => home.product_id === productId.value))
const waitingForHomes = computed(() => needsHomes.value && !homes.value && !homesError.value)
const sessionProductId = computed(() => !waitingForHomes.value && !homesError.value && !knownHome.value && canReadSessions.value ? productId.value : null)
const { data: scoped, error: productError, pending } = await useAsyncData(
  () => `calendar-offering:${organizationId}:${sessionProductId.value ?? ''}`,
  async () => {
    if (!sessionProductId.value) return null
    const response = await api(`/api/editor/organizations/${organizationId}/products/${sessionProductId.value}`, { query: { editor: '1' }, validate: (value): value is { product: Product; locations: DashboardLocation[] } => isRecord(value) && isProduct(value.product) && Array.isArray(value.locations) })
    const product = response.product
    if (product.kind === 'stay') throw new Error(t('cms.that_offering_is_not_available_in_this_organization'))
    if (!['experience', 'service'].includes(product.kind) || !product.booking) throw new Error(t('cms.this_offering_has_no_session_availability_choose_a_configured_experience_or_legal'))
    return { product, locations: response.locations }
  },
)
const scopePending = computed(() => hasProductScope.value && (waitingForHomes.value || pending.value))
const scopeError = computed(() => {
  if (hasProductScope.value && !productId.value) return t('cms.choose_one_offering_with_a_non_empty_product_id')
  if (productId.value && homesError.value) return getErrorMessage(homesError.value, t('cms.the_places_to_stay_could_not_be_loaded'))
  if (productId.value && !waitingForHomes.value && !knownHome.value && !canReadSessions.value) return t('cms.that_offering_is_not_available_in_this_organization')
  if (Object.hasOwn(route.query, 'location_id') && (typeof route.query.location_id !== 'string' || !route.query.location_id.trim())) return t('cms.choose_one_location_with_a_non_empty_location_id')
  return productError.value ? getErrorMessage(productError.value, t('cms.the_offering_could_not_be_loaded')) : ''
})
const offeringsError = computed(() => homesError.value ? getErrorMessage(homesError.value, t('cms.the_places_to_stay_could_not_be_loaded')) : placesError.value ? getErrorMessage(placesError.value, t('cms.the_places_could_not_be_loaded')) : '')
</script>
