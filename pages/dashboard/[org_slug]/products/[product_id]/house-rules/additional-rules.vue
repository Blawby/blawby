<template>
  <CatalogScreenPage id="product-additional-rules" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen('additional-rules')
</script>
