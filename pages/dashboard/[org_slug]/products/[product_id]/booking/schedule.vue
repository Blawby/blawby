<template>
  <CatalogScreenPage index id="booking-schedule" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(typeof route.query.location_id === 'string' ? `booking/schedule/${route.query.location_id}` : 'booking/schedule')
</script>
