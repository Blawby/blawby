<template>
  <ClientOnly><ExpoDashboardHost screen="today" :document-path="documentPath" /></ClientOnly>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
const route = useRoute()
const { t, locale } = useI18n()
useSeoMeta({ title: () => t('cms.today_blawby'), robots: 'noindex, nofollow' })
const documentPath = computed(() => '/api/account/today?' + new URLSearchParams({
  document: 'true', range: route.query.range === 'upcoming' ? 'upcoming' : 'today', locale: locale.value,
}))

definePageMeta({ layout: 'dashboard', tab: 'today' })
</script>
