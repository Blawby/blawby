<template>
  <CatalogScreenPage index id="product-turnover-checklist" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen('turnover-checklist')
</script>
