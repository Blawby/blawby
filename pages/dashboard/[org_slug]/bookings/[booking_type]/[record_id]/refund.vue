<template>
  <CatalogScreenPage id="booking-refund" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { bookingScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const endpoint = computed(() => bookingScreenEndpoint(String(route.params.org_slug), String(route.params.record_id), 'refund', route.query))
</script>
