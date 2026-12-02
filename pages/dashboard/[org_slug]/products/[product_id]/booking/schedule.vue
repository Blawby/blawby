<template>
  <DashboardIndexPanel id="booking-schedule" :title="p.product.value?.kind === 'experience' ? $t('cms.repeating_times') : $t('cms.weekly_schedule')" :auto-open="p.location.value?.status === 'active' && !scopeError ? groups[0]?.items[0]?.to ?? null : null">
    <template v-if="p.locationId.value" #right><UButton :to="chooseLocationPath" :label="legal ? $t('cms.change_office') : $t('cms.change_location')" color="neutral" variant="outline" /></template>
    <UAlert v-if="p.loadError.value || p.organizationLocationsError.value || scopeError" color="error" variant="soft" :description="p.loadError.value || p.organizationLocationsError.value || scopeError || ''" />
    <DashboardContentLoading v-else-if="!p.product.value" :label="$t('cms.loading_offering')" />
    <DashboardEmptyState v-else-if="!groups[0]?.items.length" illustration="/images/empty-states/locations.webp" :title="legal ? $t('cms.no_offices_assigned') : $t('cms.no_physical_locations')" :description="$t('cms.add_this_offering_to_value_1_before_setting_its_weekly_times', { value_1: legal ? $t('cms.an_office') : $t('cms.a_location') })" :actions="[{ label: p.sectionLabels.locations, to: p.sectionPath('locations'), color: 'neutral' }]" />
    <EditorNavigationList v-else :groups="groups" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { formatTime } from '~/utils/timezone'
const { t, locale: interfaceLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const legal = computed(() => p.product.value?.kind === 'service')
const chooseLocationPath = computed(() => router.resolve({ path: level.path.value, query: { ...route.query, location_id: undefined } }).fullPath)
// A table has no weekly times: its location's hours seat it.
watchEffect(() => {
  if (level.mode.value !== 'yield' && p.product.value?.kind === 'table') showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
const scopeError = computed(() => p.locationId.value
  ? p.location.value?.status !== 'active' ? t('cms.choose_an_active_value_1_for_this_weekly_schedule', { value_1: legal.value ? t('cms.office_5cc3f8') : t('cms.location_e6eaea') }) : p.scheduleError.value
  : null)
const groups = computed<EditorNavigationGroup[]>(() => {
  if (route.query.location_id === 'online') {
    const config = p.product.value?.booking
    return [{ id: 'online', items: config?.held_online ? [{
      id: 'hours', get label() { return t('cms.bookable_times') }, icon: 'i-lucide-clock', get summary() { return t('cms.online_value_1_follow_the_value_2_s_working_hours', { value_1: legal.value ? t('cms.consultations') : t('cms.sessions'), value_2: p.bookingCopy.value.assigneeNoun }) },
      to: config.assigned_member_id ? `/dashboard/${route.params.org_slug}/team/${config.assigned_member_id}/hours` : `/dashboard/${route.params.org_slug}/team`,
    }] : [] }]
  }
  if (!p.locationId.value) return [{ id: 'locations', items: (p.product.value?.locations ?? []).map(placement => {
    const location = p.allOrganizationLocations.value.find(entry => entry.id === placement.location_id)
    if (!location) throw new Error(t('cms.a_saved_offering_location_could_not_be_loaded'))
    return {
      id: location.id, label: location.title, icon: 'i-lucide-map-pin',
      summary: [location.status === 'active' ? location.timezone : `${legal.value ? 'Office' : 'Location'} inactive`, placement.published ? `Visible at this ${legal.value ? 'office' : 'location'}` : `Hidden at this ${legal.value ? 'office' : 'location'}`, placement.active ? legal.value ? 'Available at this office' : 'Accepting bookings' : legal.value ? 'Unavailable at this office' : 'Bookings paused'].join(' · '),
      ...(location.status === 'active' ? { to: router.resolve({ path: level.path.value, query: { ...route.query, location_id: location.id } }).fullPath } : {}),
    }
  }) }]
  return [{ id: 'week', items: p.weekdays.map(day => ({
  id: day.label.toLowerCase(), label: day.label,
  get summary() { return p.savedSlotsFor(day.value).length ? p.savedSlotsFor(day.value).map(slot => formatTime(slot.start_time, interfaceLocale.value)).join(', ') : legal.value ? t('cms.no_consultations') : t('cms.no_sessions') },
  to: router.resolve({ path: `${level.path.value}/${day.label.toLowerCase()}`, query: route.query }).fullPath,
  })) }]
})
</script>
