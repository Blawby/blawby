<template>
  <CatalogScreenPage id="product-cancellation-policy" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard', validate: route => route.params.period === 'standard' || route.params.period === 'long-term' })
const screen = useListingScreen(`cancellation/${useRoute().params.period}`)
</script>
