<template>
  <UModal :open="true" :title="screen?.title" @update:open="open => { if (!open) emit('dismiss') }">
    <template #header>
      <DashboardLayoutNode v-if="screen" :node="screen.layout.header" :styles="screen.layout.styles" @action="activate" />
      <UButton v-if="screen?.dismiss_label" color="neutral" variant="ghost" @click="emit('dismiss')">{{ screen.dismiss_label }}</UButton>
    </template>
    <template #body>
      <UAlert v-if="error || actionError" color="error" :description="getErrorMessage(error || actionError, 'Could not load the screen')" />
      <DashboardLayoutNode v-if="screen" :node="screen.layout.body" :styles="screen.layout.styles" @action="activate" />
      <UProgress v-if="pending" />
    </template>
  </UModal>
</template>

<script setup lang="ts">
import DashboardLayoutNode from './DashboardLayoutNode.vue'
import { getErrorMessage } from '~/utils/errors'
import type { DashboardDocumentReference } from '~/shared/dashboard-presentation'
import type { DashboardLayoutAction } from '~/shared/dashboard-layout'

const props = defineProps<{ reference: DashboardDocumentReference; viewer?: string }>()
const emit = defineEmits<{ dismiss: []; action: [DashboardLayoutAction] }>()
const { result, screen, perform, actionError } = useDashboardLayoutScreen(computed(() => props.reference), computed(() => props.viewer))
const { pending, error } = result
function activate(action: DashboardLayoutAction) {
  if (action.kind === 'submit' || action.kind === 'append') return perform(action)
  emit('action', action)
}
await result
</script>
