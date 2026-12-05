<template>
  <CatalogScreenPage :id="`booking-schedule-${route.params.weekday}`" :endpoint="screen.endpoint" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const screen = useListingScreen(`booking/schedule/${String(route.query.location_id)}/${String(route.params.weekday)}`)
</script>
