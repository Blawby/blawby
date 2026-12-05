<template>
  <CatalogScreenPage id="product-checkout-instruction" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`checkout-instructions/${String(route.params.task)}`)
</script>
