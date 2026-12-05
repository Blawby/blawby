<template>
  <CatalogScreenPage id="integration-airbnb" :endpoint="integrationScreenEndpoint(slug, 'airbnb')" :org-slug="slug" />
</template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { integrationScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const slug = String(useRoute().params.org_slug)
</script>
