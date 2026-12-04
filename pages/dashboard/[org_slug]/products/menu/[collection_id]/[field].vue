<template>
  <DashboardDocumentLeaf :id="id" :catalog="link" @saved="refreshSection" />
</template>

<script setup lang="ts">
import DashboardDocumentLeaf from '~/components/dashboard/DashboardDocumentLeaf.vue'
import { catalogScreenCacheKey } from '~/composables/useDashboardCatalogScreen'
import { catalogMenuLink } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const locationId = useLocationScope()
const field = computed(() => String(route.params.field))
const id = computed(() => field.value === 'name' ? 'location-product-category-name' : `menu-section-${field.value}`)
const slug = computed(() => String(route.params.org_slug))
const sectionId = computed(() => String(route.params.collection_id))
const noun = computed(() => route.query.kind === 'dish' ? 'section' : 'collection')
const link = computed(() => catalogMenuLink(slug.value, locationId.value, sectionId.value, field.value, noun.value))

function refreshSection() {
  if (sectionId.value === 'new') return
  return refreshNuxtData(catalogScreenCacheKey(catalogMenuLink(slug.value, locationId.value, sectionId.value, undefined, noun.value)))
}
</script>
