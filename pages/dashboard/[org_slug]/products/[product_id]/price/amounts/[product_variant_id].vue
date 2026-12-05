<template>
  <CatalogScreenPage id="product-amount" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`price/amounts/${String(route.params.product_variant_id)}${typeof route.query.location_id === 'string' ? `/${route.query.location_id}` : ''}`)
</script>
