<template>
  <CatalogScreenPage id="product-accessibility-feature" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`accessibility/${String(route.params.feature)}`)
</script>
