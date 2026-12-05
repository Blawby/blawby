<template>
  <CatalogScreenPage :id="id" :endpoint="link.document.endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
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
</script>
