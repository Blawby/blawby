<template>
  <CatalogScreenPage id="catalog-menu" index :endpoint="link.document.endpoint" :org-slug="String(route.params.org_slug)" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { catalogMenuLink } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const locationId = useLocationScope()
const link = computed(() => catalogMenuLink(String(route.params.org_slug), locationId.value))
useSeoMeta({ robots: 'noindex, nofollow' })
</script>
