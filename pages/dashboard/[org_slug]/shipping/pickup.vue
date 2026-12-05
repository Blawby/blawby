<template>
  <CatalogScreenPage id="shipping-pickup" :endpoint="shippingScreenEndpoint(slug, 'pickup')" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { shippingScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.local_pickup_blawby'), robots: 'noindex, nofollow' })
const slug = String(useRoute().params.org_slug)
</script>
