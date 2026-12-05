<template>
  <CatalogScreenPage id="offering-setup" index :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { offeringSetupEndpoint } from '~/shared/catalog-screen'

const route = useRoute()
const endpoint = computed(() => offeringSetupEndpoint(String(route.params.org_slug), route.query, route.params.product_id))

definePageMeta({
  layout: 'dashboard',
  tabs: false,
  dashboardFrame: true,
  key: route => route.fullPath,
})
</script>
