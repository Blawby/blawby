<template>
  <CatalogScreenPage :id="`integration-google-maps-${location}`" name="Google Maps" :endpoint="endpoint" :org-slug="slug" />
</template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { googleMapsScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const slug = String(route.params.org_slug)
const location = String(route.params.location_slug)
const endpoint = computed(() => googleMapsScreenEndpoint(slug, location, route.query.search === 'true'))
</script>
