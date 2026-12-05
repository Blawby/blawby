<template>
  <GuidedStayHome v-if="guided" />
  <CatalogScreenPage v-else id="product" index :endpoint="endpoint" :preview="route.params.product_id !== 'new'" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import GuidedStayHome from '~/components/dashboard/GuidedStayHome.vue'
import { catalogProductDocument, productCreateEndpoint } from '~/shared/catalog-screen'

const route = useRoute()
const organizationId = useDashboardOrganizationId()
const locationScope = useLocationScope()
const guided = computed(() => route.params.product_id === 'new' && route.query.kind === 'stay' && route.query.setup === 'guided')
const text = (value: unknown) => typeof value === 'string' ? value : undefined
// A new product is the form that creates it; a saved one is its own document, at the location scope and tab the URL names.
const endpoint = computed(() => route.params.product_id === 'new'
  ? productCreateEndpoint(String(route.params.org_slug), { kind: text(route.query.kind), location_id: text(route.query.location_id), collection_id: text(route.query.collection_id) })
  : catalogProductDocument(organizationId, String(route.params.product_id), locationScope.value === 'online' ? null : locationScope.value).endpoint + (route.query.guide === 'arrival' ? '&guide=arrival' : ''))

definePageMeta({
  layout: 'dashboard', dashboardFrame: true,
  key: route => JSON.stringify([route.params.org_slug, route.params.product_id, ...(route.params.product_id === 'new' ? [route.query.kind ?? null, route.query.setup ?? null, route.query.location_id ?? null, route.query.collection_id ?? null] : [])]),
})
</script>
