<template>
  <CatalogScreenPage id="organization-upgrade" :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { billingScreenEndpoint } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const slug = String(route.params.org_slug)
const endpoint = billingScreenEndpoint(slug, 'upgrade', { service: typeof route.query.service === 'string' ? route.query.service : undefined, plan: typeof route.query.plan === 'string' ? route.query.plan : undefined })
</script>
