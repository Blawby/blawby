<template>
  <CatalogScreenPage id="organization-shipping" index :name="t('cms.shipping_and_pickup')" :endpoint="shippingScreenEndpoint(slug, 'index')" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { shippingScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
// The Catalog's settings: its tab stays lit, and Back returns to it.
definePageMeta({ layout: 'dashboard', tab: 'catalog', back: 'dashboard-org_slug-products' })
useSeoMeta({ title: () => t('cms.shipping_and_pickup_blawby'), robots: 'noindex, nofollow' })
const slug = String(useRoute().params.org_slug)
</script>
