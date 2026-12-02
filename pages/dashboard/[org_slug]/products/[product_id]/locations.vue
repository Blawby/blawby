<template>
  <!--
    Where this product is offered: one row per location, each previewing whether
    it is shown and taking orders or bookings there, each opening its own leaf.
    A location keeps its own address and hours; this edits only the product's
    relationship to it.
  -->
  <DashboardIndexPanel id="product-locations" :title="p.sectionLabels['locations']">
    <DashboardEmptyState v-if="p.organizationLocationsError.value" :failure="p.organizationLocationsError.value" :title="$t('cms.locations_could_not_be_loaded')" :description="p.organizationLocationsError.value" />
    <EditorNavigationList v-else :groups="groups" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const level = useRouteLevel()
const legal = computed(() => p.product.value?.kind === 'service')
const paused = computed(() => legal.value ? 'Unavailable at this office' : p.product.value?.booking || ['experience', 'stay'].includes(p.product.value?.kind ?? '') ? 'Bookings paused' : 'Orders paused')
function summary(locationId: string) {
  const entry = p.product.value?.locations.find(entry => entry.location_id === locationId)
  if (!entry) return t('cms.not_offered_here')
  return [entry.published ? `Visible at this ${legal.value ? 'office' : 'location'}` : `Hidden at this ${legal.value ? 'office' : 'location'}`, ...(entry.active ? [] : [paused.value])].join(' · ')
}
const groups = computed<EditorNavigationGroup[]>(() => [{
  id: 'locations',
  items: p.allOrganizationLocations.value.filter(location => location.status === 'active' || p.product.value?.locations.some(entry => entry.location_id === location.id)).map(location => ({
    id: location.id,
    label: location.title,
    icon: 'i-lucide-map-pin',
    get summary() { return `${location.status === 'active' ? '' : t('cms.value_1_inactive_76760c', { value_1: legal.value ? t('cms.office') : t('cms.location') })}${summary(location.id)}` },
    placeholder: !p.product.value?.locations.some(entry => entry.location_id === location.id),
    to: p.sectionPath(`locations/${encodeURIComponent(location.id)}`),
  })),
}])
</script>
