<template>
  <DashboardIndexPanel :id="id" :title="document?.title ?? ''" :auto-open="document?.auto_open">
    <template v-if="document?.back_to" #leading><DashboardNavbarLeading :to="document.back_to" /></template>
    <UAlert v-if="read.error.value || unavailable" color="error" variant="soft" :description="getErrorMessage(read.error.value, 'These calendar settings could not be loaded.')" />
    <DashboardScreenDocument v-else-if="document" :document="document" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from './DashboardScreenDocument.vue'

defineProps<{ id: string }>()
const { read, document, level } = useBusinessCalendarSettings()
await read
const unavailable = computed(() => !document.value && Boolean(read.data.value))
</script>
