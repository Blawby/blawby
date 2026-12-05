<template>
  <DashboardIndexPanel id="account-notifications" :title="screen?.title ?? ''" :auto-open="screen?.auto_open">
    <UAlert v-if="error" color="error" variant="soft" :description="getErrorMessage(error, 'Notifications could not be loaded.')" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { ACCOUNT_NOTIFICATIONS_PATH, ACCOUNT_NOTIFICATIONS_SCREEN_KEY } from '~/shared/account-screen'
import { isCatalogScreenDocument } from '~/shared/catalog-screen'

const level = useRouteLevel()
const locale = useNuxtApp().$appLocale
const { data: screen, error } = await useAsyncData(ACCOUNT_NOTIFICATIONS_SCREEN_KEY, (_nuxt, { signal }) => (
  applicationFetch('/api/account/screen', { query: { path: ACCOUNT_NOTIFICATIONS_PATH }, validate: isCatalogScreenDocument, signal })
), { watch: [locale] })
useSeoMeta({ title: 'Notifications | Blawby Dashboard', robots: 'noindex, nofollow' })
</script>
