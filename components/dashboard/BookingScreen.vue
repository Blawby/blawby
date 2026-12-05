<template>
  <CatalogScreenPage :id="id" :index="index" :endpoint="bookingScreenEndpoint(orgSlug, bookingId, leaf, route.query)" @saved="reread" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { bookingScreenEndpoint } from '~/shared/catalog-screen'

/** One screen of a reservation — a form or a list — read as a catalog document; the reservation behind it is read again once the screen saves. */
defineProps<{ id: string; leaf: string; index?: boolean }>()
const route = useRoute()
const orgSlug = String(route.params.org_slug)
const bookingId = String(route.params.record_id)
const reread = () => refreshNuxtData(dashboardBookingKey(orgSlug, bookingId))
</script>
