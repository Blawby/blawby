<template>
  <CatalogScreenPage id="product-shipping" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen('shipping')
</script>
