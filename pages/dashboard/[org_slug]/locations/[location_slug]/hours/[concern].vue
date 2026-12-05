<template>
  <CatalogScreenPage id="location-hours-leaf" :endpoint="locationsScreenEndpoint(slug, `hours/${String(route.params.concern)}`, { location_slug })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { locationsScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const location_slug = String(route.params.location_slug)
</script>
