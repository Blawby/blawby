<template>
  <CatalogScreenPage id="product-guest-safety-section" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const screen = useListingScreen(`guest-safety/${useRoute().params.section}`)
</script>
