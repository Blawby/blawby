<template>
  <CatalogScreenPage id="organization-qa-record" :endpoint="contentScreenEndpoint(slug, 'qa-record', { qa_id: String(route.params.qa_id), location_id: typeof route.query.location_id === 'string' ? route.query.location_id : undefined, page_path: typeof route.query.page_path === 'string' ? route.query.page_path : undefined })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
</script>
