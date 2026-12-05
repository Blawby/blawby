<template>
  <DashboardIndexPanel id="organization-insights" :title="$t('cms.performance')" fill>
    <ClientOnly>
      <ExpoDashboardHost screen="insights" :document-path="documentPath" class="min-h-0 flex-1" />
      <template #fallback><DashboardContentLoading :label="$t('cms.insights')" /></template>
    </ClientOnly>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import DashboardIndexPanel from '~/lib/components/workspace/dashboard/DashboardIndexPanel.vue'

definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: () => useI18n().t('cms.insights'), robots: 'noindex, nofollow' })

const route = useRoute()
// One screen reads the overview and every metric page; its filters are the URL's.
const documentPath = computed(() => {
  const { section, page, org_slug: org } = route.params
  const query = new URLSearchParams({ org: String(org) })
  for (const name of ['kind', 'location_id', 'currency', 'start_date', 'end_date']) {
    const value = route.query[name]
    if (typeof value === 'string' && value) query.set(name, value)
  }
  return `/api/dashboard/insights/${section && page ? `${String(section)}/${String(page)}` : 'overview'}?${query}`
})
</script>
