<template>
  <CatalogScreenPage id="organization-reviews" index :endpoint="contentScreenEndpoint(slug, 'reviews', { location_id: typeof route.query.location_id === 'string' ? route.query.location_id : undefined })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
</script>
