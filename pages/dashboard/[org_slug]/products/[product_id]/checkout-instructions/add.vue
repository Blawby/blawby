<template>
  <CatalogScreenPage index id="product-checkout-instruction-choices" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen('checkout-instructions/add')
</script>
