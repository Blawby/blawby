<template>
  <CatalogScreenPage id="organization-careers" index :endpoint="contentScreenEndpoint(slug, 'careers')" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const slug = String(useRoute().params.org_slug)
</script>
