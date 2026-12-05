<template>
  <CatalogScreenPage id="website-onboarding" :endpoint="endpoint" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { ACCOUNT_ONBOARDING_PATH } from '~/shared/account-screen'

// Website setup creates the organization, so it has no tabs. The server's document holds the questions, and its answer to Save & exit names where to go.
definePageMeta({ layout: 'dashboard', tabs: false })
const route = useRoute()
const endpoint = computed(() => '/api/account/screen?' + new URLSearchParams({ path: ACCOUNT_ONBOARDING_PATH, ...typeof route.query.returnTo === 'string' ? { returnTo: route.query.returnTo } : {} }))
</script>
