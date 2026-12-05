<template>
  <CatalogScreenPage id="platform-reports" index :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { platformReportsEndpoint } from '~/shared/catalog-screen'

// Content reports from every business, decided by Blawby staff; the server answers 404 anywhere but Blawby's own organization.
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
const route = useRoute()
const slug = String(route.params.org_slug)
const endpoint = computed(() => platformReportsEndpoint(slug, typeof route.query.status === 'string' ? route.query.status : 'open'))
</script>
