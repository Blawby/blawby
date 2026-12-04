<template>
  <ClientOnly>
    <ExpoDashboardHost screen="today" :document-path="documentPath" :initial-document="firstRead" />
    <template #fallback>
      <!-- React DOM escapes the document values while rendering the shared Expo layout. -->
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div class="min-w-0 flex-1" v-html="markup" />
    </template>
  </ClientOnly>
</template>

<script setup lang="ts">
import ExpoDashboardHost from './ExpoDashboardHost.client.vue'
import { z } from 'zod'
import { todayScreenResponseSchema, type TodayScreenResponse } from '~/shared/today-screen'

const props = defineProps<{ documentPath: string; orgSlug?: string }>()
const route = useRoute()
const origin = useRequestURL().origin
const event = useRequestEvent()
const requestedPath = props.documentPath
const initialRoute = route.fullPath
const key = 'expo-dashboard:' + requestedPath
// Keep the initial read tied to this URL and this page navigation; history and workspace
// changes use the authenticated browser host and its current session.
const { data: initial, error } = await useAsyncData(key, async () => {
  const provider = event?.context.dashboardDocumentProvider as { today(slug: string): Promise<unknown> } | undefined
  const value: unknown = import.meta.server && props.orgSlug && provider ? await provider.today(props.orgSlug)
    : await applicationFetch(requestedPath, { validate: isRecord })
  return todayScreenResponseSchema.extend({ session_id: z.string().min(1) }).parse(value)
}, { getCachedData: (id, app) => app.isHydrating ? app.payload.data[id] : undefined })
if (error.value) throw error.value
const firstRead = computed(() => props.documentPath === requestedPath && route.fullPath === initialRoute ? initial.value ?? undefined : undefined)
let markup = ''
if (import.meta.server && initial.value) {
  const { renderToday } = await import('@blawby/dashboard/ssr')
  const { html, sheet } = renderToday(initial.value as TodayScreenResponse, origin)
  markup = html
  useHead({ style: [sheet] })
}
</script>
