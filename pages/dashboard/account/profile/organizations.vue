<template>
  <DashboardIndexPanel id="account-organizations" :title="screen?.title ?? ''">
    <UAlert v-if="error" color="error" variant="soft" :description="getErrorMessage(error, 'Organization details could not be loaded.')" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { ACCOUNT_WORKSPACES_SCREEN_KEY, ACCOUNT_WORKSPACE_PICKER } from '~/shared/account-screen'
import { isCatalogScreenDocument } from '~/shared/catalog-screen'

definePageMeta({ layout: 'dashboard' })
const locale = useNuxtApp().$appLocale
const { data: screen, error } = await useAsyncData(ACCOUNT_WORKSPACES_SCREEN_KEY, (_nuxt, { signal }) => (
  applicationFetch('/api/account/screen', { query: { path: ACCOUNT_WORKSPACE_PICKER.to }, validate: isCatalogScreenDocument, signal })
), { watch: [locale] })
</script>
