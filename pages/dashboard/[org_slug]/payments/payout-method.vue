<template>
  <CatalogScreenPage id="organization-payout-method" :endpoint="paymentsScreenEndpoint(slug, 'payout-method')" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { paymentsScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const slug = String(useRoute().params.org_slug)
</script>
