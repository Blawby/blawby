<template>
  <CatalogScreenPage id="product-turnover-order" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`turnover-checklist/order/${String(route.params.item_id)}`)
</script>
