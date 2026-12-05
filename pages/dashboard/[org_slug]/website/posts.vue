<template>
  <CatalogScreenPage id="organization-posts" index :endpoint="contentScreenEndpoint(slug, 'posts', { location_id: one(route.query.location_id), status: one(route.query.status), cursor: one(route.query.cursor) })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

// A row on Website: Website is both its pane and its Back. A location's Posts
// row opens this same list, scoped by `?location_id=`.
definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const one = (value: unknown) => typeof value === 'string' ? value : undefined
</script>
