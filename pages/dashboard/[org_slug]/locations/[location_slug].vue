<template>
  <!--
    The location: one card per thing a guest sees on its page, in the order the
    page shows it, each stating what it holds now. Every card is a level below
    this one; the gear opens the settings that a guest never sees.
  -->
  <DashboardIndexPanel id="location-index" :title="isNew ? newLocation.title.value : location?.title || $t('cms.location')" :auto-open="navigationGroups[0]?.items[0]?.to ?? null" :create="newLocation.firstStep.value">
    <template v-if="!isNew" #right>
      <UButton
        :to="`${level.path.value}/settings`"
        icon="i-lucide-settings"
        color="neutral"
        variant="soft"
        square
        :aria-label="overview?.settings.label ?? $t('cms.location_settings')"
      />
    </template>

    <!--
      The location before it exists: the sections creating it will not go
      without, walked in order.
    -->
    <template v-if="isNew">
      <UAlert v-if="newLocation.createError.value" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="newLocation.createError.value" />
      <EditorNavigationList :groups="navigationGroups" :active-item="level.child.value" />
    </template>

    <UAlert
      v-else-if="overviewError"
      color="error"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :description="getErrorMessage(overviewError, $t('cms.failed_to_load_location_overview'))"
    />

    <!-- The same rows every other index draws, so a location reads like the rest of the dashboard. -->
    <EditorNavigationList v-else-if="location" :groups="navigationGroups" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { NEW_LOCATION_SECTIONS, useNewLocation } from '~/lib/components/workspace/settings/LocationSettingsPage.vue'
import { timezoneLabel } from '~/utils/timezone'
const { t } = useI18n()


// A location is a tile on Locations, a row on Menu; Locations is its pane and its Back.
definePageMeta({ layout: 'dashboard' })

const dashboardLocation = useDashboardLocation()
// The level runs while setup is still synchronous: it injects the record the
// `<RouterView>` above rendered, and an `await` before it would bind nothing.
const level = useRouteLevel()
const locationPath = level.path

const organizationId = useDashboardOrganizationId()
const newLocation = useNewLocation(organizationId, null)
const isNew = newLocation.isNew

// Only the walk's own sections live under `new`; the rest belong to a location that exists.
watchEffect(() => {
  const child = level.child.value
  if (isNew.value && child && !(NEW_LOCATION_SECTIONS as readonly string[]).includes(child)) {
    showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
  }
})

const location = dashboardLocation.currentLocation
const overview = dashboardLocation.resource
const overviewError = dashboardLocation.error

const navigationGroups = computed<EditorNavigationGroup[]>(() => {
  const draft = newLocation.draft.value
  const rows = isNew.value ? [
    { id: 'name', get label() { return t('cms.name') }, get summary() { return draft.title.trim() || t('cms.not_named_yet') }, to: `${locationPath.value}/name` },
    { id: 'hours', icon: 'i-lucide-clock', get label() { return t('cms.hours') }, get summary() { return draft.hours.timezone ? timezoneLabel(draft.hours.timezone) : t('cms.choose_the_time_zone') }, to: `${locationPath.value}/hours` },
  ] : overview.value?.rows ?? []
  return [{ id: 'location', items: rows.flatMap(item => item.to ? [{ ...item, to: item.to }] : []) }]
})

await dashboardLocation.ready

useSeoMeta({ title: () => `${isNew.value ? newLocation.title.value : location.value?.title || 'Location'} | Blawby`, robots: 'noindex, nofollow' })
</script>
