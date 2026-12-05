<template>
  <div ref="surface" v-initial-markup="markup" inert class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" />
  <ClientOnly>
    <ExpoDashboardHost v-if="surface" :screen="screen" :document-path="documentPath" :initial-document="firstRead"
      :mount-target="surface" :refresh-key="refreshKey" @loaded="emit('loaded', $event)" />
  </ClientOnly>
</template>

<script setup lang="ts">
import type { Directive } from 'vue'
import ExpoDashboardHost from './ExpoDashboardHost.client.vue'
import { z } from 'zod'
import { todayScreenResponseSchema } from '~/shared/today-screen'
import { layoutDocumentSchema, type LayoutDocument } from '~/shared/dashboard-layout'

const props = defineProps<{ screen: 'today' | 'layout'; documentPath: string; orgSlug?: string; refreshKey?: number }>()
const emit = defineEmits<{ loaded: [document: Pick<LayoutDocument, 'screen' | 'has_unread'>] }>()
const route = useRoute()
const surface = useTemplateRef('surface')
// Vue owns the container. React owns its children, including the initial HTML.
const vInitialMarkup: Directive<HTMLElement, string> = {
  getSSRProps: ({ value }) => ({ innerHTML: value }),
}
const origin = useRequestURL().origin
const event = useRequestEvent()
const requestedPath = props.documentPath
const initialRoute = route.fullPath
const key = 'expo-dashboard:' + requestedPath
// Keep the initial read tied to this URL and this page navigation; history and workspace
// changes use the authenticated browser host and its current session.
const { data: initial, error } = await useAsyncData(key, async () => {
  const provider = event?.context.dashboardDocumentProvider as { today(slug: string): Promise<unknown> } | undefined
  const value: unknown = import.meta.server && props.screen === 'today' && props.orgSlug && provider ? await provider.today(props.orgSlug)
    : await applicationFetch(requestedPath, { validate: isRecord })
  return (props.screen === 'today' ? todayScreenResponseSchema : layoutDocumentSchema).extend({ session_id: z.string().min(1) }).parse(value)
}, { getCachedData: (id, app) => app.isHydrating ? app.payload.data[id] : undefined })
if (error.value) throw error.value
const firstRead = computed(() => props.documentPath === requestedPath && route.fullPath === initialRoute ? initial.value ?? undefined : undefined)
if (initial.value) emit('loaded', initial.value)
let markup = ''
if (import.meta.server && initial.value) {
  const { renderScreen } = await import('@blawby/dashboard/ssr')
  const { html, sheet } = renderScreen(props.screen, initial.value, origin, requestedPath, initialRoute)
  markup = html
  useHead({ style: [sheet] })
}
</script>
