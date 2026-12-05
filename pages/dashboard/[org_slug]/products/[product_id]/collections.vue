<template>
  <CatalogScreenPage id="product-collections" index column="leaf" :endpoint="endpoint" @saved="p.reload()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const endpoint = useProductFieldEndpoint(() => 'collections')
</script>
