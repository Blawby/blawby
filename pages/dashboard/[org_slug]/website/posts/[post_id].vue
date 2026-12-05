<template>
  <CatalogScreenPage id="post-editor" :endpoint="contentScreenEndpoint(slug, 'post', { post_id: String(route.params.post_id), location_id: one(route.query.location_id) })" :org-slug="slug" />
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
