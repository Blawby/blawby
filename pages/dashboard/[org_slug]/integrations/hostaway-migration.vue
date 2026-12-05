<template>
  <CatalogScreenPage id="integration-hostaway-migration" :endpoint="hostawayMigrationEndpoint(slug)" :org-slug="slug" />
</template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { hostawayMigrationEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const slug = String(useRoute().params.org_slug)
</script>
