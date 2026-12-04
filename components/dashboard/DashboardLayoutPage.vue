<template>
  <DashboardIndexPanel :id="id" :title="screen?.title ?? ''" class="dashboard-themed" :style="theme">
    <template #toolbar>
      <DashboardLayoutNode v-if="screen" :node="screen.layout.header" :styles="screen.layout.styles" @action="activate" />
    </template>
    <UAlert v-if="error || actionError" color="error" :description="getErrorMessage(error || actionError, 'The screen could not be loaded')" />
    <DashboardLayoutNode v-if="screen" :node="screen.layout.body" :styles="screen.layout.styles" @action="activate" />
    <UProgress v-if="pending" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardLayoutNode from './DashboardLayoutNode.vue'
import { getErrorMessage } from '~/utils/errors'
import { authClient } from '~/lib/auth-client'
import { dashboardThemeStyle, type DashboardDocumentReference } from '~/shared/dashboard-presentation'
import type { DashboardLayoutAction } from '~/shared/dashboard-layout'

const props = defineProps<{ id: string; reference: DashboardDocumentReference }>()
const user = authClient.useSession()
const { result, screen, perform, actionError, clear } = useDashboardLayoutScreen(computed(() => props.reference), computed(() => user.value.data?.user.id))
const { pending, error, refresh } = result
const theme = computed(() => screen.value && dashboardThemeStyle(screen.value.presentation))
const router = useRouter()
const realtime = useDashboardInvalidations()
watch(realtime.accessEnded, clear, { flush: 'sync' })
watch(realtime.reconnectEpoch, () => { void refresh() })
watch(realtime.event, event => {
  if (event?.type === 'access.changed') { clear(); void refresh() }
})
function activate(action: DashboardLayoutAction) {
  if (action.kind === 'route') return router[action.replace ? 'replace' : 'push'](action.to)
  if (action.kind === 'append' || action.kind === 'submit') return perform(action)
  throw new Error('Unsupported screen action ' + action.kind)
}
await result
</script>
