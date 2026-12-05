<template>
  <CatalogScreenPage id="product-turnover-copy" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen('turnover-checklist/copy')
</script>
