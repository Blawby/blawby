<template>
  <CatalogScreenPage id="product-locations" index :endpoint="field.endpoint" :document="field.document" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

const field = useProductField(() => 'locations')
</script>
