<template>
  <DashboardLeafPanel
    id="product-location"
    :title="location?.title ?? ''"
    :lead="legal ? $t('cms.choose_whether_this_offering_is_visible_and_available_at_this_office_edit') : $t('cms.choose_whether_this_location_shows_it_and_takes_orders_or_bookings_for')"
    :saving="p.saving.value"
    :disabled="p.saveDisabled.value"
    :save-label="p.saveLabel.value"
    :error="p.loadError.value || p.saveError.value || ''"
    @cancel="p.revert"
    @save="p.save(level.to.value ?? undefined)"
  >
    <template v-if="p.product.value && entry">
      <SettingRow v-model="entry.published" :label="legal ? $t('cms.show_at_this_office') : $t('cms.show_at_this_location')" />
      <SettingRow v-model="entry.active" :label="legal ? $t('cms.available_at_this_office') : $t('cms.accept_at_this_location')" />
    </template>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import SettingRow from '~/components/dashboard/SettingRow.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const route = useRoute()
const level = useRouteLevel()
const legal = computed(() => p.product.value?.kind === 'service')
const locationId = computed(() => String(route.params.location_id))
const location = computed(() => p.allOrganizationLocations.value.find(entry => entry.id === locationId.value && (entry.status === 'active' || p.product.value?.locations.some(placement => placement.location_id === entry.id))) ?? null)
// A location the product is not offered at starts off on both switches; saving
// is what offers it there.
watchEffect(() => {
  if (p.product.value && location.value && !p.form.locations[locationId.value]) p.form.locations[locationId.value] = { active: false, published: false }
})
const entry = computed(() => (location.value ? p.form.locations[locationId.value] ?? null : null))

// A location this organization does not have is not a page.
watchEffect(() => {
  if (level.mode.value === 'yield' || !p.product.value || p.loadError.value || p.organizationLocationsError.value) return
  if (p.allOrganizationLocations.value.length && !location.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.location_not_found') } }))
})
</script>
