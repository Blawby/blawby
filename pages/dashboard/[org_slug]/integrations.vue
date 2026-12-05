<template>
  <CatalogScreenPage id="organization-integrations" index :name="t('cms.connections')" :endpoint="integrationsListEndpoint(slug)" :org-slug="slug" />
</template>
<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { integrationsListEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: () => t('cms.connections_blawby_dashboard'), robots: 'noindex, nofollow' })
const slug = String(useRoute().params.org_slug)
</script>
