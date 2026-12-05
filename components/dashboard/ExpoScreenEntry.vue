<template>
  <!-- A catalog screen whose document could not be read says so under the name its page gives it, and reads again on request. -->
  <DashboardEmptyState v-if="error && screen === 'catalog'" :failure="error" :title="$t('cms.value_1_could_not_be_loaded', { value_1: name ?? '' })" :description="getErrorMessage(error, $t('cms.could_not_load_connections'))"
    :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'soft', onClick: () => refresh() }]" />
  <div v-else ref="surface" v-initial-markup="markup" data-expo-surface inert class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" />
  <ClientOnly v-if="!error">
    <ExpoDashboardHost v-if="surface" :screen="screen" :document-path="documentPath" :initial-document="firstRead"
      :mount-target="surface" :refresh-key="refreshKey" @loaded="emit('loaded', $event)" @titled="emit('titled', $event)"
      @closed="emit('closed')" @changed="emit('changed')" />
  </ClientOnly>
</template>

<script setup lang="ts">
import type { Directive } from 'vue'
import ExpoDashboardHost from './ExpoDashboardHost.client.vue'
import type { CatalogHead } from '@blawby/dashboard/host'
import { z } from 'zod'
import { getErrorMessage } from '~/utils/errors'
import { todayScreenResponseSchema } from '~/shared/today-screen'
import { catalogScreenDocumentSchema } from '~/shared/catalog-screen'
import { layoutDocumentSchema, type LayoutDocument } from '~/shared/dashboard-layout'

const props = defineProps<{ screen: 'today' | 'layout' | 'catalog'; documentPath: string; orgSlug?: string; refreshKey?: number; document?: unknown; name?: string }>()
const emit = defineEmits<{ loaded: [document: Pick<LayoutDocument, 'screen' | 'has_unread'>]; titled: [screen: CatalogHead]; closed: []; changed: [] }>()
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
const { data: initial, error, refresh } = await useAsyncData(key, async () => {
  if (props.screen === 'catalog' && props.document !== undefined) return catalogScreenDocumentSchema.parse(props.document)
  const provider = event?.context.dashboardDocumentProvider as { today(slug: string): Promise<unknown>; catalog(slug: string, query: Record<string, string>): Promise<unknown> } | undefined
  const catalog = import.meta.server && props.screen === 'catalog' && props.orgSlug && requestedPath.startsWith('/api/dashboard/catalog?') ? provider : undefined
  const value: unknown = import.meta.server && props.screen === 'today' && props.orgSlug && provider ? await provider.today(props.orgSlug)
    : catalog ? (await catalog.catalog(props.orgSlug!, Object.fromEntries(new URLSearchParams(requestedPath.split('?')[1]))) as { document: unknown }).document
      : await applicationFetch(requestedPath, { validate: isRecord })
  if (props.screen === 'catalog') return catalogScreenDocumentSchema.parse(value)
  return (props.screen === 'today' ? todayScreenResponseSchema : layoutDocumentSchema).extend({ session_id: z.string().min(1) }).parse(value)
}, { getCachedData: (id, app) => app.isHydrating ? app.payload.data[id] : undefined })
// A document the server refuses fails the page with that status; only a read that could not complete shows the retry.
if (error.value && (props.screen !== 'catalog' || import.meta.server || [401, 403, 404].includes(error.value.statusCode))) throw error.value
const firstRead = computed(() => props.documentPath === requestedPath && route.fullPath === initialRoute ? initial.value ?? undefined : undefined)
if (initial.value) {
  if ('rows' in initial.value) emit('titled', initial.value)
  else emit('loaded', initial.value)
}
// A read that succeeds on retry titles the screen the way a first read does.
watch(initial, value => { if (value && 'rows' in value) emit('titled', value) })
let markup = ''
if (import.meta.server && initial.value) {
  const { renderScreen } = await import('@blawby/dashboard/ssr')
  const { html, sheet } = renderScreen(props.screen, initial.value, origin, requestedPath, initialRoute)
  markup = html
  useHead({ style: [sheet] })
}
</script>
