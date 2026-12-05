<template>
  <CatalogScreenPage id="organization-page-section" index :endpoint="contentScreenEndpoint(slug, 'section', { page_id: String(route.params.variant_id), block_id: String(route.params.block_id), type: one(route.query.type) })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const one = (value: unknown) => typeof value === 'string' ? value : undefined
</script>
