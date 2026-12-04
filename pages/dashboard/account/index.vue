<template>
  <ExpoScreenEntry screen="today" :document-path="documentPath" />
</template>

<script setup lang="ts">
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
const route = useRoute()
const { t, locale } = useI18n()
useSeoMeta({ title: () => t('cms.today_blawby'), robots: 'noindex, nofollow' })
const documentPath = computed(() => '/api/account/today?' + new URLSearchParams({
  document: 'true', range: route.query.range === 'upcoming' ? 'upcoming' : 'today', locale: locale.value,
}))

definePageMeta({ layout: 'dashboard', tab: 'today' })
</script>
