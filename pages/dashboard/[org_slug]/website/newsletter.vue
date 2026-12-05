<template>
  <CatalogScreenPage id="newsletter" index :endpoint="contentScreenEndpoint(slug, 'newsletter')" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const slug = String(useRoute().params.org_slug)
</script>
