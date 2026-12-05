<template>
  <CatalogScreenPage id="organization-change-plan" :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { billingScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.change_plan_blawby'), robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const endpoint = billingScreenEndpoint(slug, 'change')
</script>
