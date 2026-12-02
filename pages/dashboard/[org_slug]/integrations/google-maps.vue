<template>
  <!--
    Google Maps is per location: each Blawby location is matched to at most
    one Google Maps place, so this is a list of locations, each a leaf.
  -->
  <DashboardIndexPanel id="integration-google-maps" title="Google Maps">
    <template v-if="integrations.failureCause.value">
      <DashboardEmptyState
        v-if="!level.child.value"
        :failure="integrations.failureCause.value"
        title="Google Maps could not be loaded"
        :description="integrations.failure.value"
        :actions="[{ label: 'Try again', color: 'neutral', variant: 'soft', onClick: integrations.refresh }]"
      />
    </template>
    <template v-else>
      <IntegrationPlanLock v-if="lockedPlan && !level.child.value" :name="mapsName" :plan="lockedPlan" />
      <EditorNavigationList v-if="items.length" :groups="[{ id: 'locations', items }]" :active-item="level.child.value" />
      <p v-else-if="!lockedPlan && integrations.summary.value" class="text-sm text-muted">Add a location first, then connect it to its Google Maps place.</p>
    </template>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationItem } from '~/components/dashboard/EditorNavigationList.vue'
import IntegrationPlanLock from '~/components/dashboard/IntegrationPlanLock.vue'
import { integrationDefinition } from '~/shared/integrations'
import { integrationsKey } from '../integrations.vue'

definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const level = useRouteLevel()
const integrations = inject(integrationsKey)!
const mapsName = integrationDefinition('google-maps').name
const lockedPlan = computed(() => integrations.lockedPlan('google-maps'))

// A row reads the way Google Maps shows the place: its picture, its rating, where it is.
const items = computed<EditorNavigationItem[]>(() => (integrations.summary.value?.google_maps ?? [])
  .filter(location => !lockedPlan.value || location.google_place_id)
  .map(location => ({
    id: location.slug,
    label: location.title,
    lead: { image: location.image, icon: 'i-lucide-map-pin' },
    ...(location.google_place_id
      ? {
          status: 'success' as const,
          summary: [
            location.rating === null ? 'No rating yet' : `★ ${location.rating} · ${location.review_count ?? 0} reviews`,
            location.address,
          ].filter(Boolean).join(' · '),
        }
      : { summary: 'Not connected', status: 'neutral' as const }),
    to: `/dashboard/${String(route.params.org_slug)}/integrations/google-maps/${location.slug}`,
  })))
</script>
