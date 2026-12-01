<template>
  <!--
    Shopify's Shipping and delivery: the zones each location ships to with the
    rates buyers choose from, and where buyers can collect. A Menu row; each row
    is a leaf beside this column. Zones are records, so none opens on arrival.
  -->
  <DashboardIndexPanel id="organization-shipping" title="Shipping and pickup">
    <DashboardEmptyState v-if="error" :failure="error" title="Shipping could not be loaded" :description="getErrorMessage(error, 'Shipping request failed')" />
    <DashboardContentLoading v-else-if="pending" label="Loading shipping" />
    <DashboardEmptyState v-if="data && !data.zones.length && !error && !pending" illustration="/images/empty-states/orders.webp" title="No shipping zones yet" />
    <EditorNavigationList v-if="data && !error && !pending" :groups="groups" :active-item="level.child.value === 'new' ? `new-${String(route.query.location_id ?? '')}` : level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { formatMinorAmount } from '~/shared/prices'
import { getErrorMessage } from '~/utils/errors'

// The Catalog's settings: its tab stays lit, and Back returns to it.
definePageMeta({ layout: 'dashboard', tab: 'catalog', back: 'dashboard-org_slug-products' })
useSeoMeta({ title: 'Shipping and pickup | Blawby', robots: 'noindex, nofollow' })

const level = useRouteLevel()
const route = useRoute()
const { data, pending, error } = await useShippingSettings()
const to = (leaf: string) => `${level.path.value}/${leaf}`
const rateSummary = (zone: { rates: Array<{ name: string; amount: number; currency?: string }> }) => zone.rates.length
  ? zone.rates.map(rate => `${rate.name} ${rate.currency ? formatMinorAmount(rate.amount, rate.currency) : rate.amount}`).join(' · ') : 'No rates yet'
const groups = computed<EditorNavigationGroup[]>(() => {
  const settings = data.value
  if (!settings) return []
  return [
    ...settings.locations.map(location => ({
      id: `zones-${location.id}`, label: location.title,
      items: [
        ...settings.zones.filter(zone => zone.location_id === location.id).map(zone => ({ id: zone.id, label: zone.name, icon: 'i-lucide-globe', summary: `${zone.countries.join(', ')} · ${rateSummary(zone)}`, to: to(`zones/${zone.id}`) })),
        { id: `new-${location.id}`, label: 'Add zone', icon: 'i-lucide-plus', to: `${to('zones/new')}?location_id=${encodeURIComponent(location.id)}` },
      ],
    })),
    { id: 'pickup', label: 'Pickup', items: [{ id: 'pickup', label: 'Local pickup', icon: 'i-lucide-store',
      summary: settings.locations.filter(location => location.pickup_enabled).map(location => location.title).join(', ') || 'Off', to: to('pickup') }] },
  ]
})
</script>
