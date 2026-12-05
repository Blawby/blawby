<template>
  <CatalogScreenPage id="product-location-description" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen(`location/${useRoute().params.field}`)
</script>
