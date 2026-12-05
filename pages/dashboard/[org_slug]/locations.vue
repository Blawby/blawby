<template>
  <CatalogScreenPage id="locations" index :endpoint="locationsScreenEndpoint(slug, 'index', {  })" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { locationsScreenEndpoint } from '~/shared/catalog-screen'

// A row on Menu: Menu is both its pane and its Back.
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
</script>
