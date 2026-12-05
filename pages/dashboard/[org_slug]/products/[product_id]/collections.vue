<template>
  <CatalogScreenPage id="product-collections" index column="leaf" :endpoint="field.endpoint" :document="field.document" @saved="p.reload()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'

definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const field = useProductField(() => 'collections')
</script>
