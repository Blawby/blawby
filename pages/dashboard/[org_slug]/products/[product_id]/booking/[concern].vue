<template>
  <CatalogScreenPage :id="`booking-${route.params.concern}`" :endpoint="screen.endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`booking/${String(route.params.concern)}`)
</script>
