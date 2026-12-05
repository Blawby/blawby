<template>
  <DashboardIndexPanel v-if="index" :id="id" :title="screen?.title ?? ''" :auto-open="autoOpen" :create="screen?.create_open" :column="column ?? 'reading'">
    <template v-if="screen?.back_to" #leading><DashboardNavbarLeading :to="screen.back_to" /></template>
    <template v-if="screen?.header_action?.to" #right>
      <UButton :icon="screen.header_action.icon" color="neutral" variant="soft" square :aria-label="screen.header_action.label" :to="screen.header_action.to" />
    </template>
    <!-- A screen a child route covers reads nothing: the child's query is not this document's. -->
    <ExpoScreenEntry v-if="level.mode.value !== 'yield'" :key="documentPath" screen="catalog" :document-path="documentPath" :org-slug="orgSlug" :name="name" :document="document" :refresh-key="revision" @titled="screen = $event" @changed="changed" />
    <UAlert v-if="mediaFailure" color="error" variant="soft" :description="mediaFailure" />
    <CatalogPreviewDialog v-if="preview && endpoint" :endpoint="endpoint" />
    <DashboardResourceLocalization v-if="screen?.localization" :organization-id="screen.localization.organization_id" :resource-type="screen.localization.resource_type" :row-trigger="screen.localization.row_trigger"
      :resource-id="screen.localization.resource_id" :resource-label="screen.localization.resource_label" :fields="screen.localization.fields" :language-settings-path="screen.localization.settings_path"
      :load-values="screen.localization.resource_type === 'product' ? productLocalization.load : undefined" :save-values="screen.localization.resource_type === 'product' ? productLocalization.save : undefined" />
  </DashboardIndexPanel>
  <DashboardLeafPanel v-else ref="panel" :id="id" :title="screen?.title ?? ''" :lead="screen?.lead" :footer="false">
    <ExpoScreenEntry :key="documentPath" screen="catalog" :document-path="documentPath" :org-slug="orgSlug" :name="name" :document="document" :refresh-key="revision" @titled="screen = $event" @closed="panel?.close()" @changed="changed" />
    <UAlert v-if="mediaFailure" color="error" variant="soft" :description="mediaFailure" />
    <DashboardCoverPhotoField v-if="screen?.media_edit" :organization-id="screen.media_edit.organization_id" :model-value="screen.media_edit.asset_id" :preview-url="screen.media_edit.preview_url"
      :preview-alt="screen.media_edit.preview_alt" :title="screen.media_edit.title" :empty-label="screen.media_edit.upload_label" :change-label="screen.media_edit.upload_label"
      :remove-label="screen.media_edit.remove_label" @update:model-value="saveMedia" />
    <WebsiteLogoEditor v-if="screen?.logo_edit" :edit="screen.logo_edit" @saved="changed" />
    <DashboardResourceLocalization v-if="screen?.localization" :organization-id="screen.localization.organization_id" :resource-type="screen.localization.resource_type" :row-trigger="screen.localization.row_trigger"
      :resource-id="screen.localization.resource_id" :resource-label="screen.localization.resource_label" :fields="screen.localization.fields" :language-settings-path="screen.localization.settings_path"
      :load-values="screen.localization.resource_type === 'product' ? productLocalization.load : undefined" :save-values="screen.localization.resource_type === 'product' ? productLocalization.save : undefined" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import CatalogPreviewDialog from '~/components/dashboard/CatalogPreviewDialog.vue'
import ExpoScreenEntry from '~/components/dashboard/ExpoScreenEntry.vue'
import WebsiteLogoEditor from '~/components/dashboard/WebsiteLogoEditor.vue'
import type { CatalogHead } from '@blawby/dashboard/host'
import { getErrorMessage } from '~/utils/errors'

/**
 * A catalog document — account, catalog, menu, location or calendar settings — rendered by the Expo dashboard inside its Nuxt panel.
 * The cover-photo and translation editors a document names are Vue editors, not catalog controls, so they sit under the screen.
 */
const props = defineProps<{ id: string; index?: boolean; column?: 'reading' | 'record' | 'leaf'; path?: string; endpoint?: string; orgSlug?: string; document?: unknown; preview?: boolean; name?: string; /** Choose the document's default child on arrival only, not again after the reader has been in a child. */ autoOpenOnce?: boolean }>()
const emit = defineEmits<{ saved: [] }>()
const route = useRoute()
const level = useRouteLevel()
const screen = ref<CatalogHead>()
const panel = useTemplateRef('panel')
const mediaFailure = ref('')
const leftIndex = ref(false)
watch(() => level.mode.value, mode => { if (mode !== 'index') leftIndex.value = true }, { immediate: true })
const autoOpen = computed(() => props.autoOpenOnce && leftIndex.value ? null : screen.value?.auto_open)
const productLocalization = useProductLocalization(() => screen.value?.localization)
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
async function saveMedia(assetId: string | null) {
  const action = screen.value?.media_edit
  if (!action) return
  mediaFailure.value = ''
  try {
    if (action.settings_slot) {
      const slot = action.settings_slot
      await applicationFetch(action.path, { method: 'PATCH', body: { media: [{ asset_id: assetId, slot }] },
        validate: (value): value is { success: true } => isRecord(value) && value.success === true && isRecord(value.settings) && Array.isArray(value.settings.media)
          && value.settings.media.some(item => isRecord(item) && item.slot === slot) === Boolean(assetId) })
    } else {
      await applicationFetch(action.path, { method: 'PUT', body: { placement: action.placement, asset_id: assetId },
        validate: (value): value is { asset_ids: string[] } => isRecord(value) && Array.isArray(value.asset_ids)
          && (assetId ? value.asset_ids.length === 1 && value.asset_ids[0] === assetId : value.asset_ids.length === 0) })
    }
    changed()
  } catch (cause) {
    mediaFailure.value = getErrorMessage(cause, 'The photo could not be saved.')
  }
}
</script>
