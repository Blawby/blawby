<template>
  <CatalogScreenPage id="organization-website" index :endpoint="screen.endpoint" :org-slug="screen.slug" @saved="screen.saved()" />
</template>

<script setup lang="ts">
import CatalogScreenPage from '~/components/dashboard/CatalogScreenPage.vue'
import { isTenantPageListResponse, websiteSettingsKey, type TenantPageListRow } from '~/composables/useTenantPageDraft'
import { needsWebsiteSettings } from '~/utils/dashboard-document'

definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
const screen = useWebsiteScreen('index')
const route = useRoute()
const dashboardApi = useDashboardApi()

// The website settings the pages, posts and questions below this route read: pages, tasks, source locale and the settings themselves.
const reads = computed(() => needsWebsiteSettings(route.path.replace(/^\/dashboard\/[^/]+/, '')))
await useWebsiteIndexData(() => `${websiteSettingsKey(screen.slug)}${reads.value ? '' : ':closed'}`, () => dashboardApi('/api/dashboard/settings', {
  query: { view: 'website' },
  validate: (value): value is Record<string, unknown> & { pages: TenantPageListRow[] } => isTenantPageListResponse(value) && isRecord((value as Record<string, unknown>).settings) && typeof (value as Record<string, unknown>).source_locale === 'string',
}), { enabled: reads })
</script>
