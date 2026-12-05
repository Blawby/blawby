<template>
  <DashboardDocumentLeaf id="product-order-url" :document="p.fieldDocuments.value['order-url'] ?? null" :failure="p.loadError.value" :reload-document="p.reload" />
</template>

<script setup lang="ts">
import DashboardDocumentLeaf from '~/components/dashboard/DashboardDocumentLeaf.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })

const p = inject(productEditorKey)!
</script>
