<template>
  <CatalogScreenPage id="earnings-refunds" index :name="t('cms.refunds_and_disputes')" :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { earningsScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const slug = String(route.params.org_slug)
const endpoint = computed(() => earningsScreenEndpoint(slug, 'refunds', Object.fromEntries(Object.entries(route.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))))
</script>
