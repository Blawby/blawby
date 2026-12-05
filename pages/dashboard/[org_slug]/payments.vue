<template>
  <CatalogScreenPage id="organization-payments" index :name="t('cms.payments')" :endpoint="paymentsScreenEndpoint(slug, 'index')" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { paymentsScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'dashboard-org_slug-earnings' })
useSeoMeta({ title: () => t('cms.payments_blawby'), robots: 'noindex, nofollow' })
const slug = String(useRoute().params.org_slug)
</script>
