<template>
  <!--
    What the business is connected to: the syncs that keep two sides in step
    on their own, then the accounts linked once and used from here. Each row
    is one product with its own connection; the two Google products may use
    the same linked Google account, which is not a row. A row the plan lacks
    says which plan includes it; its leaf makes the offer.
  -->
  <DashboardIndexPanel id="organization-integrations" :title="$t('cms.connections')" :auto-open="items[0]?.to ?? null">
    <template v-if="error">
      <DashboardEmptyState
        v-if="level.child.value !== 'google-maps'"
        :failure="error"
        :title="$t('cms.value_1_could_not_be_loaded', { value_1: $t('cms.connections') })"
        :description="failure"
        :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: () => refresh() }]"
      />
    </template>
    <template v-else>
      <p class="mb-6 text-base text-muted">{{ $t('cms.connect_the_accounts_you_already_use_a_sync_keeps_both_sides_in') }}</p>
      <UTabs v-model="plan" :items="planTabs" :content="false" color="neutral" variant="pill" size="sm" class="mb-6" />
      <EditorNavigationList :groups="groups" :active-item="level.child.value" />
    </template>
  </DashboardIndexPanel>
</template>
<script lang="ts">
import type { InjectionKey, Ref } from 'vue'
import { isNewSalePlan, type NewSalePlanId } from '~/shared/billing-model'
import type { IntegrationKey } from '~/shared/integrations'
/** A connected Page, account, property, site or channel, as the settings payload names it. */
export interface ConnectedIntegration {
  account_id: string
  target_id: string
  target_name: string
  measurement_id: string | null
  verified: boolean | null
  status: 'active' | 'disabled' | 'error' | null
  last_error: string | null
  /** The connection's revision: a change or disconnect names it, so it acts on the connection shown. */
  revision: string
  connected_at: string
  /** Whose linked account the connection acts through. */
  connected_through: { email: string | null; name: string | null; image: string | null } | null
}
export interface IntegrationsSummary {
  google_maps: Array<{
    id: string
    slug: string
    title: string
    address: string | null
    phone: string | null
    website_url: string | null
    image: string | null
    google_place_id: string | null
    rating: number | null
    review_count: number | null
    last_synced_at: string | null
  }>
  google_calendar: { account_id: string; calendar_name: string; status: 'active' | 'disabled' | 'error'; last_error: string | null; connected_at: string; connected_through: { email: string | null; name: string | null; image: string | null } | null } | null
  google_analytics: ConnectedIntegration | null
  google_ads: ConnectedIntegration | null
  meta_ads: ConnectedIntegration | null
  google_search_console: ConnectedIntegration | null
  facebook: ConnectedIntegration | null
  instagram: ConnectedIntegration | null
  youtube: ConnectedIntegration | null
  discord: ConnectedIntegration | null
  airbnb: { status: string; connected_at: string | null } | null
}
/** The summary the list shows, and what a leaf refreshes after it changes a connection. */
export const integrationsKey = Symbol('integrations') as InjectionKey<{
  organizationId: string
  summary: Ref<IntegrationsSummary | undefined>
  /** Keep the status as well as the readable message so leaves can show the matching artwork. */
  failureCause: Readonly<Ref<unknown>>
  failure: Readonly<Ref<string>>
  lockedPlan: (integration: IntegrationKey) => NewSalePlanId | null
  refresh: () => Promise<void>
}>
</script>
<script setup lang="ts">
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import type { CatalogRow, CatalogScreen } from '~/shared/catalog-screen'
const { t } = useI18n()

definePageMeta({ layout: 'dashboard', tab: 'menu', back: 'menu' })
useSeoMeta({ title: () => t('cms.connections_blawby_dashboard'), robots: 'noindex, nofollow' })
const route = useRoute()
const level = useRouteLevel()
const dashboardApi = useDashboardApi()
const organizationId = useDashboardOrganizationId()
type ConnectionRow = CatalogRow & { group: 'sync' | 'connection'; plan: string | null; to: string }
const isSummaryResponse = (value: unknown): value is { settings: { integrations: IntegrationsSummary }; connections: ConnectionRow[]; connectionGroups: NonNullable<CatalogScreen['groups']>; connectionFilters: NonNullable<CatalogScreen['filters']> } =>
  isRecord(value) && isRecord(value.settings) && isRecord(value.settings.integrations)
  && Array.isArray(value.settings.integrations.google_maps) && Array.isArray(value.connections)
  && Array.isArray(value.connectionGroups) && Array.isArray(value.connectionFilters)
const { data, error, refresh } = await useLazyAsyncData(
  () => `dashboard-integrations:${String(route.params.org_slug)}`,
  () => dashboardApi('/api/dashboard/settings', { query: { connections: '1' }, validate: isSummaryResponse }),
)
const summary = computed(() => data.value?.settings.integrations)
const failure = computed(() => error.value ? getErrorMessage(error.value, t('cms.could_not_load_connections')) : '')
const plan = ref('all')
const planTabs = computed(() => data.value?.connectionFilters ?? [])
const items = computed(() => (data.value?.connections ?? [])
  .filter(item => item.plan === null || plan.value === 'all' || item.plan === plan.value)
  .map(({ icon, ...item }) => ({ ...item, lead: { icon } })))
const groups = computed(() => (data.value?.connectionGroups ?? [])
  .map(group => ({ ...group, items: items.value.filter(item => item.group === group.id) }))
  .filter(group => group.items.length))

provide(integrationsKey, {
  organizationId,
  summary,
  failureCause: error,
  failure,
  lockedPlan: (integration) => {
    const row = data.value?.connections.find(connection => connection.id === integration)
    return row && row.status === undefined && isNewSalePlan(row.plan) ? row.plan : null
  },
  refresh: async () => { await refresh() },
})
</script>
