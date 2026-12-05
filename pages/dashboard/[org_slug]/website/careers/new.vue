<template>
  <CatalogScreenPage id="career-job-editor" :endpoint="contentScreenEndpoint(slug, 'career', { job_id: 'new' })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { contentScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
useSeoMeta({ robots: 'noindex, nofollow' })
const slug = String(useRoute().params.org_slug)
</script>
