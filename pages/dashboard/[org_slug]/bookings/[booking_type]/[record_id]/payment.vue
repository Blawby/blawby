<template>
  <CatalogScreenPage id="booking-payment" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { bookingScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const endpoint = computed(() => bookingScreenEndpoint(String(route.params.org_slug), String(route.params.record_id), 'payment', route.query))
</script>
