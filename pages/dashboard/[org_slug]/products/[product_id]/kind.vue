<template>
  <DashboardDocumentLeaf id="product-kind" :document="p.fieldDocuments.value['kind'] ?? null" :failure="p.loadError.value" :reload-document="p.reload" />
</template>

<script setup lang="ts">
import DashboardDocumentLeaf from '~/components/dashboard/DashboardDocumentLeaf.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
</script>
