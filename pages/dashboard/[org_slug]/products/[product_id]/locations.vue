<template>
  <CatalogScreenPage id="product-locations" index :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

const endpoint = useProductFieldEndpoint(() => 'locations')
</script>
