<template>
  <DashboardSurface v-if="accountId" as="section" :presentation="control.presentation" :style="surfaceStyle"
    class="notification-control mx-auto space-y-(--notification-gap)" aria-labelledby="device-notifications">
    <div class="flex flex-col gap-(--notification-gap)">
      <h2 id="device-notifications" class="font-semibold text-(length:--notification-title)">{{ control.title }}</h2>
      <p class="text-(length:--notification-body) text-muted" role="status">{{ current?.detail }}</p>
    </div>
    <p v-if="state.error" role="alert" class="text-(length:--notification-body) text-error">{{ state.error }}</p>
    <div v-if="actions.length" class="flex flex-wrap items-center gap-(--notification-gap)">
      <UButton v-for="action in actions" :key="action.kind" :label="action.label" :loading="state.preparing"
        :style="buttonStyle" @click="perform(action.kind)" />
    </div>
  </DashboardSurface>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import type { NotificationControl } from '~/shared/device-notifications'

const props = defineProps<{ control: NotificationControl }>()
const surfaceStyle = computed(() => {
  const { max_width, presentation } = props.control
  return {
    maxWidth: `${max_width}px`, '--notification-gap': `${presentation.gap}px`,
    '--notification-title': `${presentation.title_size}px`, '--notification-body': `${presentation.body_size}px`,
  }
})
const buttonStyle = computed(() => {
  const button = props.control.button
  return { borderRadius: `${button.corner_radius}px`, minHeight: `${button.min_height}px`,
    paddingInline: `${button.horizontal_padding}px`, fontSize: `${button.label_size}px` }
})
const { state, accountId, current, actions, perform } = useDashboardDeviceNotifications(() => props.control)
</script>

<style scoped>
.notification-control {
  --ui-text-highlighted: var(--surface-text-light);
  --ui-bg-inverted: var(--surface-text-light);
  --ui-text-inverted: var(--surface-light);
}
:global(.dark .notification-control) {
  --ui-text-highlighted: var(--surface-text-dark);
  --ui-bg-inverted: var(--surface-text-dark);
  --ui-text-inverted: var(--surface-dark);
}
</style>
