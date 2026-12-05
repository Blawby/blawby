<template>
  <CatalogScreenPage id="organization-page-record" :endpoint="contentScreenEndpoint(slug, 'record', { page_id: String(route.params.variant_id), block_id: String(route.params.block_id), collection: String(route.params.collection), record_index: String(route.params.record_index) })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
</script>
