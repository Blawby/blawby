<template>
  <CatalogScreenPage id="product-check-in-instructions" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen('check-in-method/instructions')
</script>
