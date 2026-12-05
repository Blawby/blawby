<template>
  <CatalogScreenPage :id="id" :index="index" :endpoint="bookingScreenEndpoint(orgSlug, bookingId, leaf, route.query)" :column="leaf === 'detail' ? 'record' : undefined" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { bookingScreenEndpoint } from '~/shared/catalog-screen'

/** One screen of a reservation — its detail, a form or a list — read as a catalog document. */
defineProps<{ id: string; leaf: string; index?: boolean }>()
const route = useRoute()
const orgSlug = String(route.params.org_slug)
const bookingId = String(route.params.record_id)
</script>
