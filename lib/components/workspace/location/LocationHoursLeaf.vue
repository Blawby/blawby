<template>
  <!-- One concern of the hours index: the timezone, or one weekday. -->
  <DashboardLeafPanel
    :id="`hours-${concern}`"
    :title="document?.title ?? (day ? day.label : $t('cms.timezone'))"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :back-to="document?.back_to"
    :save-label="document?.save_label ?? editor.saveLabel.value" :cancel-label="document?.cancel_label"
    :error="editor.editorError.value ?? editor.validationMessage.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <LocationTimezoneField v-if="!day" v-model="form.timezone" :items="document?.location_hours?.options" :labels="document?.location_hours?.labels" />
    <LocationHoursDay v-else :key="day.value" v-model:form="form" :day="day.value" :control="document?.location_hours" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import type { useLocationEditor } from '~/lib/components/workspace/settings/LocationSettingsPage.vue'
import LocationHoursDay from './LocationHoursDay.vue'
import LocationTimezoneField from './LocationTimezoneField.vue'
import { WEEK_ROWS } from './hours'
const { t } = useI18n()


const props = defineProps<{
  editor: Awaited<ReturnType<typeof useLocationEditor>>
  /** `timezone`, or a weekday's name. */
  concern: string
  document?: CatalogScreenDocument
}>()

// The editor's own draft of the hours, the one its Save sends.
const form = props.editor.hoursForm
const day = computed(() => WEEK_ROWS.find(row => row.slug === props.concern) ?? null)

// Anything else under Hours is not a page (DESIGN.md).
watchEffect(() => {
  if (props.concern !== 'timezone' && !day.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
})
</script>
