<template>
  <DashboardIndexPanel v-if="index" :id="id" :title="screen?.title ?? ''" :auto-open="autoOpen" :create="screen?.create_open" :column="column ?? 'reading'">
    <template v-if="screen?.back_to" #leading><DashboardNavbarLeading :to="screen.back_to" /></template>
    <template v-if="screen?.header_action?.to || (screen?.palette && openSearch)" #right>
      <UButton v-if="screen?.palette && openSearch" icon="i-lucide-search" :aria-label="screen.palette.title" color="neutral" variant="soft" square data-testid="dashboard-search" @click="openSearch" />
      <NuxtLink v-if="screen?.header_action?.avatar && screen.header_action.to" :to="screen.header_action.to" :aria-label="screen.header_action.label" class="md:hidden">
        <UAvatar :src="screen.header_action.image ?? undefined" :alt="screen.header_action.summary"
          :style="screen.header_action.image_size ? { width: `${screen.header_action.image_size}px`, height: `${screen.header_action.image_size}px` } : undefined" />
      </NuxtLink>
      <UButton v-else-if="screen?.header_action?.to" :icon="screen.header_action.icon" color="neutral" variant="soft" square :aria-label="screen.header_action.label" :to="screen.header_action.to" />
    </template>
    <!-- A screen a child route covers reads nothing: the child's query is not this document's. -->
    <ExpoScreenEntry v-if="level.mode.value !== 'yield'" :key="documentPath" screen="catalog" :document-path="documentPath" :org-slug="orgSlug" :name="name" :document="document" :refresh-key="revision" @titled="screen = $event" @changed="changed" />
    <ClientOnly v-if="preview && endpoint && previewOpen">
      <ExpoDashboardHost screen="preview" :document-path="endpoint" class="absolute size-0 overflow-hidden" />
    </ClientOnly>
  </DashboardIndexPanel>
  <DashboardLeafPanel v-else ref="panel" :id="id" :title="screen?.title ?? ''" :lead="screen?.lead" :footer="false">
    <ExpoScreenEntry :key="documentPath" screen="catalog" :document-path="documentPath" :org-slug="orgSlug" :name="name" :document="document" :refresh-key="revision" @titled="screen = $event" @closed="panel?.close()" @changed="changed" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
import type { CatalogHead } from '@blawby/dashboard/host'
import { dashboardOverlayOpenKey, dashboardSearchOpenKey } from '~/lib/components/workspace/dashboard/dashboardPanelContext'

/**
 * A catalog document — account, catalog, menu, location or calendar settings — rendered by the Expo dashboard inside its Nuxt panel.
 */
const props = defineProps<{ id: string; index?: boolean; column?: 'reading' | 'record' | 'leaf'; path?: string; endpoint?: string; orgSlug?: string; document?: unknown; preview?: boolean; name?: string; /** Choose the document's default child on arrival only, not again after the reader has been in a child. */ autoOpenOnce?: boolean }>()
const emit = defineEmits<{ saved: [] }>()
const route = useRoute()
// Preview is a mode of its editor: the route holds it, so a reload or an MCP link opens the same view.
const previewOpen = computed(() => route.query.editMode === 'preview')
provide(dashboardOverlayOpenKey, previewOpen)
const openSearch = inject(dashboardSearchOpenKey, null)
const level = useRouteLevel()
const screen = ref<CatalogHead>()
const panel = useTemplateRef('panel')
const leftIndex = ref(false)
watch(() => level.mode.value, mode => { if (mode !== 'index') leftIndex.value = true }, { immediate: true })
const autoOpen = computed(() => props.autoOpenOnce && leftIndex.value ? null : screen.value?.auto_open)
// Every catalog screen on the page re-reads once one of them saves.
const revision = useState('catalog-screen-revision', () => 0)
const documentPath = computed(() => props.endpoint ?? '/api/account/screen?' + new URLSearchParams({
  path: props.path ?? route.path,
  ...(props.path === undefined && typeof route.query.calendar_return === 'string' && route.path.startsWith('/dashboard/account/profile/calendar/') ? { calendar_return: route.query.calendar_return } : {}),
}))
// A new document starts without the last document's editors.
watch(documentPath, () => { screen.value = undefined })
function changed() {
  revision.value++
  emit('saved')
}
</script>
