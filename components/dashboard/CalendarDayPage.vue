<template>
  <DashboardIndexPanel id="calendar-day" :title="title" column="leaf">
    <template #right>
      <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" :to="adjacentDay(-1)" :aria-label="$t('cms.previous_day')" />
      <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" :to="adjacentDay(1)" :aria-label="$t('cms.next_day')" />
      <UButton v-if="!calendar.providerHours.value && calendar.canCreate.value" :label="$t('cms.add_availability')" icon="i-lucide-plus" :to="calendar.addTo(day)" />
      <UButton v-else-if="calendar.providerHours.value && product.booking" :label="$t('cms.bookable_times')" icon="i-lucide-clock"
        :to="product.booking.assigned_member_id ? `/dashboard/${route.params.org_slug}/team/${product.booking.assigned_member_id}/hours` : `/dashboard/${route.params.org_slug}/team`" />
    </template>
    <div class="space-y-6">
      <UAlert v-if="calendar.error.value" color="error" variant="soft" :description="getErrorMessage(calendar.error.value, $t('cms.the_day_could_not_be_loaded'))" />
      <p v-if="calendar.creationUnavailable.value" data-testid="calendar-availability-state" class="text-sm text-muted">
        {{ calendar.creationUnavailable.value.message }}
        <NuxtLink :to="calendar.creationUnavailable.value.to" class="font-medium text-highlighted underline">{{ calendar.creationUnavailable.value.label }}</NuxtLink>
      </p>
      <DashboardContentLoading v-if="calendar.status.value === 'loading'" :label="$t('cms.loading_scheduled_times')" />
      <div v-else-if="items.length" class="divide-y divide-default border-y border-default">
        <AgendaRow v-for="item in items" :key="item.id" :item="item" />
      </div>
      <DashboardEmptyState v-else-if="!calendar.error.value" illustration="/images/empty-states/calendar.webp" :title="$t('cms.nothing_scheduled')" />
    </div>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import AgendaRow from '~/lib/components/workspace/dashboard/AgendaRow.vue'
import { addLocalDays, formatCalendarDate } from '~/utils/timezone'
import { getErrorMessage } from '~/utils/errors'
import { calendarSessionsKey } from './CalendarPage.vue'

const calendar = inject(calendarSessionsKey)
if (!calendar?.product.value) throw createError({ statusCode: 404, statusMessage: 'This session calendar is unavailable' })
const product = calendar.product.value
const route = useRoute()
const { locale } = useI18n()
const day = computed(() => String(route.params.day))
const title = computed(() => formatCalendarDate(day.value, locale.value, { weekday: 'long', month: 'long', day: 'numeric' }))
const items = computed(() => calendar.itemsOn(day.value))
function adjacentDay(offset: number) {
  const date = addLocalDays(day.value, offset)
  return { path: route.path.replace(/[^/]+$/, date), query: { ...route.query, month: date.slice(0, 7) } }
}
</script>
