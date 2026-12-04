<template>
  <DashboardDocumentLeaf id="product-location" :document="screen" :failure="failure" :reload-document="p.reload" />
</template>

<script setup lang="ts">
import DashboardDocumentLeaf from '~/components/dashboard/DashboardDocumentLeaf.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const route = useRoute()
const screen = computed(() => p.fieldDocuments.value[`locations/${String(route.params.location_id)}`] ?? null)
const failure = computed(() => p.loadError.value || p.organizationLocationsError.value
  || (p.product.value && !screen.value ? t('cms.location_not_found') : null))
</script>
