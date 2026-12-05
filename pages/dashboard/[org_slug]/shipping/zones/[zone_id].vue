<template>
  <CatalogScreenPage id="shipping-zone" :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { shippingScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.shipping_zone_blawby'), robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const endpoint = shippingScreenEndpoint(slug, 'zone', { zone_id: String(route.params.zone_id), location_id: typeof route.query.location_id === 'string' ? route.query.location_id : undefined })
</script>
