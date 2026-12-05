<template>
  <CatalogScreenPage id="integration-google-maps" name="Google Maps" index :endpoint="googleMapsScreenEndpoint(slug)" :org-slug="slug" />
</template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { googleMapsScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const slug = String(useRoute().params.org_slug)
</script>
