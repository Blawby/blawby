<template>
  <DashboardIndexPanel v-if="index && screen" :id="id" :title="screen.title" :auto-open="screen.auto_open">
    <DashboardScreenDocument :document="screen" :active-item="level.child.value" />
  </DashboardIndexPanel>
  <MemberScheduleDocument v-else-if="screen?.device_control === 'member_schedule'" :document="screen" :key="path" @saved="saved" />
  <DashboardLeafPanel v-else
    ref="panel"
    :id="id"
    :title="screen?.title ?? ''"
    :lead="screen?.lead"
    :desktop-cancel="screen?.desktop_cancel"
    :footer="Boolean(screen?.save_label)"
    :save-label="screen?.save_label"
    :cancel-label="screen?.cancel_label"
    :saving="editor?.saving"
    :disabled="!editor?.dirty || !editor.formValid"
    :error="failure || (error ? getErrorMessage(error, 'This screen could not be loaded.') : undefined)"
    @cancel="editor?.cancel()"
    @save="editor?.save()"
  >
    <DashboardScreenDocument v-if="screen" ref="editor" :key="path" :document="screen" :reload-on-save="reloadDocument" @saved="saved" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import MemberScheduleDocument from '~/components/dashboard/MemberScheduleDocument.vue'
import DashboardScreenDocument from '~/components/dashboard/DashboardScreenDocument.vue'
import { isCatalogScreenDocument, type CatalogScreenDocument } from '~/shared/catalog-screen'
import type { DashboardDocumentLink } from '~/shared/dashboard-presentation'
import { catalogScreenCacheKey, loadDashboardCatalogScreen } from '~/composables/useDashboardCatalogScreen'

const props = defineProps<{
  id: string
  index?: boolean
  source?: string
  catalog?: DashboardDocumentLink
  document?: CatalogScreenDocument | null
  failure?: string | null
  reloadDocument?: () => Promise<unknown>
}>()
const emit = defineEmits<{ saved: [] }>()
const scope = useDashboardRouteScope()
const route = useRoute()
const level = useRouteLevel()
const path = computed(() => props.catalog?.document.endpoint ?? props.source ?? route.path)
const locale = useNuxtApp().$appLocale
const preloaded = props.document !== undefined
const calendarReturn = computed(() => path.value.startsWith('/dashboard/account/profile/calendar/')
  && typeof route.query.calendar_return === 'string' ? route.query.calendar_return : undefined)
const { data, error, refresh } = await useAsyncData(
  () => props.catalog ? catalogScreenCacheKey(props.catalog) : `account-document:${path.value}${calendarReturn.value ? ':' + calendarReturn.value : ''}`,
  async (_nuxt, { signal }) => {
    if (preloaded) return null
    const target = path.value
    const document = props.catalog
      ? await loadDashboardCatalogScreen(props.catalog, scope.value?.orgSlug, signal)
      : await applicationFetch('/api/account/screen', { query: { path: target, calendar_return: calendarReturn.value }, validate: isCatalogScreenDocument, signal })
    return { path: target, document }
  },
  { immediate: !preloaded, server: !preloaded, watch: preloaded ? [] : [locale] },
)
const screen = computed(() => preloaded ? props.document : data.value?.path === path.value ? data.value.document : undefined)
const editor = useTemplateRef('editor')
const panel = useTemplateRef('panel')
onBeforeRouteLeave(() => !editor.value?.saving)
onBeforeRouteUpdate(() => !editor.value?.saving)
async function saved(to?: string) {
  emit('saved')
  await nextTick()
  if (to) await navigateTo(to, { replace: true })
  else if (screen.value?.close_on_save) panel.value?.close()
  else await refresh()
}
</script>
