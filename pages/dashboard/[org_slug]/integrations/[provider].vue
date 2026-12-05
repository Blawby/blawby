<template>
  <CatalogScreenPage v-if="documented" :id="`integration-${key}`" :endpoint="endpoint" :org-slug="slug" />
  <IntegrationVueLeaf v-else />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import IntegrationVueLeaf from '~/components/dashboard/IntegrationVueLeaf.vue'
import { INTEGRATION_ADAPTERS } from '~/composables/integrationAdapters'
import { integrationScreenEndpoint } from '~/shared/catalog-screen'

// Connections made through a linked account and one chosen item render from a catalog document; Instagram (its account is read in the browser) and Vrbo (Channex's iframe) are still the Vue leaf.
definePageMeta({
  layout: 'dashboard',
  validate: route => typeof route.params.provider === 'string' && route.params.provider in INTEGRATION_ADAPTERS,
})
const route = useRoute()
const slug = String(route.params.org_slug)
const key = String(route.params.provider)
const documented = !['instagram', 'vrbo'].includes(key)
const endpoint = computed(() => integrationScreenEndpoint(slug, key,
  typeof route.query.account_id === 'string' ? route.query.account_id : null, route.query.service === 'managed-ads'))
</script>
