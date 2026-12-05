<template>
  <DashboardDocumentLeaf id="product-attribute" :document="screen" :failure="p.loadError.value" :reload-document="p.reload" />
</template>

<script setup lang="ts">
import DashboardDocumentLeaf from '~/components/dashboard/DashboardDocumentLeaf.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
const route = useRoute()
const screen = computed(() => p.fieldDocuments.value[`attributes/${String(route.params.definition_id)}`] ?? null)
</script>
