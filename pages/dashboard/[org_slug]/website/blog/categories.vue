<template>
  <CatalogScreenPage id="organization-blog-categories" index :endpoint="contentScreenEndpoint(slug, 'categories', { collection: typeof route.query.collection === 'string' ? route.query.collection : undefined })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard', key: route => String(route.params.org_slug) })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
</script>
