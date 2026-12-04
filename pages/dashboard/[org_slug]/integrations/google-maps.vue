<template>
  <!--
    Google Maps is per location: each Blawby location is matched to at most
    one Google Maps place, so this is a list of locations, each a leaf.
  -->
  <DashboardIndexPanel id="integration-google-maps" :title="$t('cms.google_maps')">
    <template v-if="integrations.failureCause.value">
      <DashboardEmptyState
        v-if="!level.child.value"
        :failure="integrations.failureCause.value"
        :title="$t('cms.value_1_could_not_be_loaded', { value_1: $t('cms.google_maps') })"
        :description="integrations.failure.value"
        :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: integrations.refresh }]"
      />
    </template>
    <template v-else>
      <IntegrationPlanLock v-if="lockedPlan && !level.child.value" :name="mapsName" :plan="lockedPlan" />
      <EditorNavigationList v-if="items.length" :groups="[{ id: 'locations', items }]" :active-item="level.child.value" />
      <p v-else-if="!lockedPlan && integrations.summary.value" class="text-sm text-muted">{{ $t('cms.add_a_location_first_then_connect_it_to_its_google_maps_place') }}</p>
    </template>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationItem } from '~/components/dashboard/EditorNavigationList.vue'
import IntegrationPlanLock from '~/components/dashboard/IntegrationPlanLock.vue'
import { integrationDefinition } from '~/shared/integrations'
import { integrationsKey } from '../integrations.vue'
const { t, locale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const route = useRoute()
const level = useRouteLevel()
const integrations = inject(integrationsKey)!
const mapsName = computed(() => integrationDefinition('google-maps', locale.value).name)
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
            location.rating === null ? t('cms_metadata.menu.no_ratings') : `★ ${location.rating} · ${t('cms.value_1_reviews', { value_1: location.review_count ?? 0 })}`,
            location.address,
          ].filter(Boolean).join(' · '),
        }
      : { get summary() { return t('cms.not_connected') }, status: 'neutral' as const }),
    to: `/dashboard/${String(route.params.org_slug)}/integrations/google-maps/${location.slug}`,
  })))
</script>
