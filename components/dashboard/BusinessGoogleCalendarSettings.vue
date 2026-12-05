<template>
  <GoogleCalendarLeaf v-if="document?.organization_calendar" :document="document" :refresh-document="refreshDocument" />
  <DashboardLeafPanel v-else id="google-calendar" :title="document?.title ?? 'Google Calendar sync'" :back-to="document?.back_to" :footer="false"
    :error="document?.issues?.[0]?.detail ?? getErrorMessage(read.error.value, 'Google Calendar could not be loaded.')" />
</template>

<script setup lang="ts">
import GoogleCalendarLeaf from './GoogleCalendarLeaf.vue'
const { read, document } = useBusinessCalendarSettings()
await read
async function refreshDocument() {
  await read.refresh()
  if (read.error.value) throw read.error.value
}
</script>
