<template>
  <CatalogScreenPage id="new-stay" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { stayNewEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard', tab: 'today', back: 'dashboard-orgSlug', key: route => route.fullPath })
const route = useRoute()
const endpoint = computed(() => stayNewEndpoint(String(route.params.org_slug), route.query))
</script>
