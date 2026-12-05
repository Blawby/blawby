<template>
  <CatalogScreenPage id="organization-qa" index :endpoint="contentScreenEndpoint(slug, 'qa', scope)" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const scope = { location_id: typeof route.query.location_id === 'string' ? route.query.location_id : undefined, page_path: typeof route.query.page_path === 'string' ? route.query.page_path : undefined }
</script>
