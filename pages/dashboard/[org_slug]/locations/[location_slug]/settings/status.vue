<template>
  <DashboardLeafPanel
    id="location-status"
    :title="$t('cms.status')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <URadioGroup v-model="editor.detailsForm.status" :items="STATUS_ITEMS" variant="card" class="w-full" />
    <UAlert v-if="editor.validationMessage.value" class="mt-6" color="error" variant="soft" :description="editor.validationMessage.value" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { useLocationEditor } from '~/lib/components/workspace/settings/LocationSettingsPage.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const dashboardLocation = useDashboardLocation()
const organizationId = useDashboardOrganizationId()
const editor = await useLocationEditor(organizationId, dashboardLocation.currentLocationId, 'status')

const STATUS_ITEMS = [
  { value: 'active', get label() { return t('cms.published') }, get description() { return t('cms.visible_to_guests_on_your_website') } },
  { value: 'inactive', get label() { return t('cms.draft') }, get description() { return t('cms.hidden_from_your_website_only_team_members_can_see_it') } },
]
</script>
