<template>
  <DashboardLeafPanel
    id="organization-description"
    :title="$t('cms.description')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <p class="mb-2 text-sm font-semibold text-muted">{{ $t('cms.value_1_500_available', { value_1: editor.descriptionCharactersRemaining.value }) }}</p>
    <UTextarea v-model="editor.form.brand_description" :aria-label="$t('cms.description')" variant="none" :rows="1" autoresize maxlength="500" autofocus class="w-full" />
    <UAlert v-if="editor.validationMessage.value" class="mt-6" color="error" variant="soft" :description="editor.validationMessage.value" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'

definePageMeta({ layout: 'dashboard' })

const editor = inject(organizationSettingsEditorKey)!
</script>
