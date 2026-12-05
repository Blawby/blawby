<template>
  <BusinessCalendarDocument panel-id="calendar-day" :screen="screen" :endpoint="endpoint" :pending="pending" :error="error" :refresh="refresh" />
</template>

<script setup lang="ts">
import BusinessCalendarDocument from '~/components/dashboard/BusinessCalendarDocument.vue'

definePageMeta({ layout: 'dashboard' })
const route = useRoute()
const date = computed(() => String(route.params.day))
const { result, document: screen, endpoint } = useBusinessCalendarDocument(date)
const { pending, error } = await result
async function refresh() {
  await result.refresh()
  if (result.error.value) throw result.error.value
}
const realtime = useDashboardInvalidations()
watch(realtime.event, event => { if (event) void result.refresh() })
watch(realtime.reconnectEpoch, epoch => { if (epoch > 0) void result.refresh() })
</script>
