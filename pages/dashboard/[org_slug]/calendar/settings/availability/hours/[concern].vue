<template>
  <LocationHoursLeaf v-if="editor && document?.location_hours" :editor="editor" :concern="String(route.params.concern)" :document="document" />
  <DashboardLeafPanel v-else id="calendar-location-hours" :title="document?.title ?? ''" :back-to="document?.back_to" :footer="false"
    :error="getErrorMessage(read.error.value, 'These location hours could not be loaded.')" />
</template>

<script setup lang="ts">
import LocationHoursLeaf from '~/lib/components/workspace/location/LocationHoursLeaf.vue'
import { useLocationEditor } from '~/lib/components/workspace/settings/LocationSettingsPage.vue'

definePageMeta({ layout: 'dashboard', key: route => [route.path, route.query.settings_location_id ?? route.query.location_id ?? ''].join(':') })
const route = useRoute()
const organizationId = useDashboardOrganizationId()
const { read, document } = useBusinessCalendarSettings()
await read
const locationId = computed(() => document.value?.location_hours?.location_id ?? null)
const resource = shallowRef(read.data.value?.location_editor ?? null)
const editor = resource.value && locationId.value === resource.value.location.location.id
  ? await useLocationEditor(organizationId, locationId, 'hours', '', {
    ready: read,
    key: computed(() => `dashboard-location:${organizationId}:${resource.value?.location.location.slug ?? ''}`),
    resource, error: read.error,
    async refresh() {
      await read.refresh()
      if (read.error.value) throw read.error.value
      resource.value = read.data.value?.location_editor ?? null
    },
  }) : null
</script>
