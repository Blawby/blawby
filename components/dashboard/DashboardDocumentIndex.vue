<template>
  <DashboardIndexPanel :id="id" :title="screen?.title ?? ''" :column="column ?? 'reading'">
    <UAlert v-if="error" color="error" variant="soft" :description="getErrorMessage(error, 'This screen could not be loaded.')" />
    <DashboardScreenDocument v-else-if="screen" :document="screen" />
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { isCatalogScreenDocument } from '~/shared/catalog-screen'

const props = defineProps<{ id: string; path?: string; endpoint?: string; column?: 'reading' | 'record' | 'leaf' }>()
const route = useRoute()
const path = computed(() => props.path ?? route.path)
const locale = useNuxtApp().$appLocale
const source = computed(() => JSON.stringify([props.endpoint ?? path.value, locale.value]))
const { data, error, refresh } = await useAsyncData(
  () => `account-document-index:${source.value}`,
  async (_nuxt, { signal }) => {
    const requested = source.value
    const target = path.value
    const headers = import.meta.client ? { 'x-blawby-timezone': Intl.DateTimeFormat().resolvedOptions().timeZone } : undefined
    const document = await applicationFetch(props.endpoint ?? '/api/account/screen', { headers, query: props.endpoint ? undefined : { path: target }, validate: isCatalogScreenDocument, signal })
    return { source: requested, document }
  },
)
const screen = computed(() => data.value?.source === source.value ? data.value.document : undefined)
const refreshIntervalSeconds = computed(() => {
  const document = screen.value
  return document?.filters?.find(filter => filter.value === document.active_filter)?.document?.refresh_interval_seconds
})
const realtime = useDashboardInvalidations()
watch(realtime.event, event => { if (refreshIntervalSeconds.value && event) void refresh() })
watch(realtime.reconnectEpoch, epoch => { if (refreshIntervalSeconds.value && epoch > 0) void refresh() })
useDashboardDocumentRefresh(refreshIntervalSeconds, refresh)
</script>
