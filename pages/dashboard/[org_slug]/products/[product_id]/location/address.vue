<template>
  <LocationAddressEditor
    v-if="p.product.value?.kind === 'stay' && p.product.value.stay?.location_id && !p.loadError.value"
    :organization-id="p.organizationId"
    :location-id="p.product.value.stay.location_id"
    :lead="p.stayLocation.value ? $t('cms.every_place_to_stay_at_value_1_uses_this_address', { value_1: p.stayLocation.value.title }) : undefined"
    :save-to="level.to.value ?? undefined"
  />
  <DashboardLeafPanel v-else id="location-address" :title="$t('cms.address')" :footer="false" :error="p.loadError.value || p.stayLocationError.value || ''">
    <DashboardContentLoading v-if="!p.loadError.value && !p.stayLocationError.value" :label="$t('cms.loading_location')" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import LocationAddressEditor from '~/lib/components/workspace/location/LocationAddressEditor.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
watchEffect(() => {
  if (p.product.value && !p.loadError.value && p.product.value.kind !== 'stay') showNotFound()
})
</script>
