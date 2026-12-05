<template>
  <CatalogScreenPage id="organization-blog-category" :endpoint="contentScreenEndpoint(slug, 'category', { category_id: String(route.params.category_id), collection: typeof route.query.collection === 'string' ? route.query.collection : undefined })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
</script>
