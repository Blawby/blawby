<template>
  <DashboardIndexPanel id="account-profile" :title="screen?.title ?? ACCOUNT_SETTINGS_DESTINATION.label" :auto-open="screen?.auto_open">
    <UAlert v-if="screenError" color="error" title="Account settings could not be loaded" :description="getErrorMessage(screenError, 'Account settings request failed.')" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" :active-item="openRow" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { ACCOUNT_SETTINGS_DESTINATION, ACCOUNT_SETTINGS_SCREEN_KEY } from '~/shared/account-screen'
import { isCatalogScreenDocument } from '~/shared/catalog-screen'

const route = useRoute()
const locale = useNuxtApp().$appLocale
const { data: screen, error: screenError } = await useAsyncData(ACCOUNT_SETTINGS_SCREEN_KEY, (_nuxt, { signal }) => (
  applicationFetch('/api/account/screen', { query: { path: ACCOUNT_SETTINGS_DESTINATION.to }, validate: isCatalogScreenDocument, signal })
), { watch: [locale] })
const openRow = computed(() => screen.value?.rows.find(row => row.to && (route.path === row.to || route.path.startsWith(`${row.to}/`)))?.id ?? null)

useSeoMeta({ title: 'Account settings | Blawby Dashboard', robots: 'noindex, nofollow' })
</script>
