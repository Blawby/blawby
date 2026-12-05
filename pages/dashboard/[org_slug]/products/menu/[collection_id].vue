<template>
  <CatalogScreenPage :id="id" index :endpoint="link.document.endpoint" :org-slug="String(route.params.org_slug)" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { catalogMenuLink } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const locationId = useLocationScope()
const id = computed(() => route.params.collection_id === 'new' ? 'menu-section-new' : 'menu-section')
const link = computed(() => catalogMenuLink(String(route.params.org_slug), locationId.value, String(route.params.collection_id),
  undefined, route.query.kind === 'dish' ? 'section' : 'collection'))
</script>
