<template>
  <CatalogScreenPage :id="`integration-${key}`" :endpoint="endpoint" :org-slug="slug" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { integrationScreenEndpoint } from '~/shared/catalog-screen'

// Every connection made through a linked account and one chosen item, and Vrbo's homes: one server document each.
const PROVIDERS = ['facebook', 'instagram', 'discord', 'google-analytics', 'google-search-console', 'google-ads', 'meta-ads', 'vrbo', 'youtube']
definePageMeta({ layout: 'dashboard', validate: route => typeof route.params.provider === 'string' && PROVIDERS.includes(route.params.provider) })
const route = useRoute()
const slug = String(route.params.org_slug)
const key = String(route.params.provider)
const endpoint = computed(() => integrationScreenEndpoint(slug, key,
  typeof route.query.account_id === 'string' ? route.query.account_id : null, route.query.service === 'managed-ads'))
</script>
