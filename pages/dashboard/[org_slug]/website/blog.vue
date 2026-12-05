<template>
  <CatalogScreenPage id="organization-blog" index :endpoint="contentScreenEndpoint(slug, 'blog', { filter: one(route.query.filter), cursor: one(route.query.cursor) })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

// A row on Website: Website is both its pane and its Back.
definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const one = (value: unknown) => typeof value === 'string' ? value : undefined
</script>
