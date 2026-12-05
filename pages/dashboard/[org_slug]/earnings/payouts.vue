<template>
  <CatalogScreenPage id="earnings-payouts" index column="reading" :name="t('cms.payout_history')" :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { earningsScreenEndpoint } from '~/shared/catalog-screen'

const { t } = useI18n()
definePageMeta({ layout: 'dashboard' })
useSeoMeta({ title: () => t('cms.stripe_payout_history_blawby'), robots: 'noindex, nofollow' })
const route = useRoute()
const slug = String(route.params.org_slug)
const endpoint = computed(() => earningsScreenEndpoint(slug, 'payouts', Object.fromEntries(Object.entries(route.query).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))))
</script>
