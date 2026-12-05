<template>
  <CatalogScreenPage id="product-location" :endpoint="field.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const field = useProductField(() => `locations/${String(route.params.location_id)}`)
</script>
