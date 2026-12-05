<template>
  <CatalogScreenPage id="product-description-section" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen(`description/${useRoute().params.section}`)
</script>
