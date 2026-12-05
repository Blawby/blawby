<template>
  <DashboardIndexPanel :id="panelId" :title="screen?.title ?? ''" :fill="Boolean($slots.operation)" :column="control?.day ? 'leaf' : undefined">
    <template v-if="screen?.back_to" #leading><DashboardNavbarLeading :to="screen.back_to" /></template>
    <div :class="$slots.operation ? ['flex min-h-0 flex-1 flex-col py-4 sm:py-6', dashboardGutterClass] : undefined">
      <DashboardContentLoading v-if="pending && !screen" :label="$t('cms.loading_calendar')" />
      <UAlert v-if="error" color="error" variant="soft" :description="getErrorMessage(error, $t('cms.the_calendar_could_not_be_loaded'))" />
      <template v-if="screen && control">
        <!-- The controls, grid and rows are the Expo catalog screen; a host's own grid (the operation) follows it. -->
        <div :class="$slots.operation ? undefined : 'flex min-h-0 flex-1 flex-col'">
          <ExpoScreenEntry :key="screen.business_calendar.view" screen="catalog" :document-path="endpoint" :document="screen" @changed="refresh()" />
        </div>
        <slot name="operation" />
      </template>
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import { dashboardGutterClass } from '~/lib/components/workspace/dashboard/dashboardPanelContext'
import ExpoScreenEntry from './ExpoScreenEntry.vue'
import type { BusinessCalendarScreen, CatalogScreenDocument } from '~/shared/catalog-screen'
import { getErrorMessage } from '~/utils/errors'

type Screen = CatalogScreenDocument & { business_calendar: BusinessCalendarScreen }
const props = defineProps<{
  panelId: string
  screen?: Screen
  endpoint: string
  pending: boolean
  error?: unknown
  refresh: () => Promise<void>
}>()
// A change made on the screen re-reads the calendar the page decides from.
const control = computed(() => props.screen?.business_calendar)
</script>
