<template>
  <DashboardIndexPanel id="product-locations" :title="screen?.title ?? ''">
    <DashboardEmptyState v-if="failure" :failure="failure" :title="$t('cms.locations_could_not_be_loaded')" :description="failure" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const level = useRouteLevel()
const screen = computed(() => p.fieldDocuments.value.locations)
const failure = computed(() => p.loadError.value || p.organizationLocationsError.value)
</script>
