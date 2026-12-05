<template>
  <CalendarDayPage v-if="sessionProduct" />
  <BusinessCalendarDocument v-else panel-id="calendar-day" :screen="screen" :endpoint="endpoint" :pending="pending" :error="error" :refresh="refresh" />
</template>

<script setup lang="ts">
import BusinessCalendarDocument from '~/components/dashboard/BusinessCalendarDocument.vue'
import CalendarDayPage from '~/components/dashboard/CalendarDayPage.vue'
import { calendarSessionsKey } from '~/components/dashboard/CalendarPage.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const sessionProduct = inject(calendarSessionsKey, null)?.product
const date = computed(() => String(route.params.day))
const { result, document: screen, endpoint } = useBusinessCalendarDocument(date, () => !sessionProduct?.value)
const { pending, error } = await result
async function refresh() {
  await result.refresh()
  if (result.error.value) throw result.error.value
}
const realtime = useDashboardInvalidations()
watch(realtime.event, event => { if (event && !sessionProduct?.value) void result.refresh() })
watch(realtime.reconnectEpoch, epoch => { if (epoch > 0 && !sessionProduct?.value) void result.refresh() })
</script>
